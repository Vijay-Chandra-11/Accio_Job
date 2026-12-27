import crypto from "node:crypto";
import {
  CITY_COORDINATES,
  UserProfile,
  normalizeAllergen,
  normalizeCity,
  normalizeDiet,
} from "@twiggy/core";
import type { DbInstance } from "./db.js";

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(":");
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function createSessionToken(db: DbInstance, userId: string, ttlDays = 30): string {
  const rawToken = `twg_${crypto.randomBytes(24).toString("hex")}`;
  const now = new Date();
  const expires = new Date(now.getTime() + ttlDays * 24 * 3600 * 1000);
  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, expires_at, created_at)
    VALUES (?, ?, ?, ?)
  `).run(hashToken(rawToken), userId, expires.toISOString(), now.toISOString());
  return rawToken;
}

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: "jain" | "veg" | "eggetarian" | "nonveg";
  allergens_json: string;
  default_budget_inr: number;
  is_eval_user: number;
}

export function rowToUserProfile(row: UserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    city: row.city,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet,
    allergens: JSON.parse(row.allergens_json || "[]") as string[],
    defaultBudgetInr: row.default_budget_inr,
    isEvalUser: row.is_eval_user === 1,
  };
}

export function getUserById(db: DbInstance, userId: string): UserProfile | null {
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as UserRow | undefined;
  return row ? rowToUserProfile(row) : null;
}

export function resolveBearerUser(db: DbInstance, authHeader?: string): UserProfile | null {
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const token = match[1].trim();
  if (!token) return null;

  const row = db
    .prepare(`
      SELECT u.* FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?
    `)
    .get(hashToken(token), new Date().toISOString()) as UserRow | undefined;

  return row ? rowToUserProfile(row) : null;
}

export function signupUser(
  db: DbInstance,
  input: {
    email: string;
    password: string;
    name: string;
    city: string;
    address?: string;
    diet?: string;
    allergens?: string[];
    budget?: number;
  }
): { user: UserProfile; token: string } {
  const city = normalizeCity(input.city || "Bengaluru");
  const coords = CITY_COORDINATES[city] ?? CITY_COORDINATES.Bengaluru;
  const diet = normalizeDiet(input.diet ?? "veg");
  const allergens = [...new Set((input.allergens ?? []).map(normalizeAllergen))];
  const id = `usr_${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO users
      (id, email, password_hash, name, city, address, lat, lng, diet, allergens_json, default_budget_inr, is_eval_user, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    id,
    input.email.trim().toLowerCase(),
    hashPassword(input.password),
    input.name.trim(),
    city,
    input.address?.trim() || coords.defaultAddress,
    coords.lat,
    coords.lng,
    diet,
    JSON.stringify(allergens),
    input.budget ?? 500,
    now
  );

  const user = getUserById(db, id)!;
  const token = createSessionToken(db, id);
  return { user, token };
}

export function loginUser(db: DbInstance, email: string, password: string): { user: UserProfile; token: string } | null {
  const row = db
    .prepare("SELECT * FROM users WHERE email = ?")
    .get(email.trim().toLowerCase()) as UserRow | undefined;
  if (!row || !verifyPassword(password, row.password_hash)) {
    return null;
  }
  const token = createSessionToken(db, row.id);
  return { user: rowToUserProfile(row), token };
}

export function updateUserProfile(
  db: DbInstance,
  userId: string,
  patch: {
    name?: string;
    city?: string;
    address?: string;
    diet?: string;
    allergens?: string[];
    defaultBudgetInr?: number;
  }
): UserProfile {
  const current = getUserById(db, userId);
  if (!current) throw new Error("User not found");

  const nextCity = patch.city ? normalizeCity(patch.city) : current.city;
  const cityChanged = nextCity !== current.city;
  const coords = CITY_COORDINATES[nextCity];
  const nextLat = cityChanged && coords ? coords.lat : current.lat;
  const nextLng = cityChanged && coords ? coords.lng : current.lng;
  const nextAddress =
    patch.address?.trim() || (cityChanged && coords ? coords.defaultAddress : current.address);
  const nextDiet = patch.diet ? normalizeDiet(patch.diet) : current.diet;
  const nextAllergens = patch.allergens
    ? [...new Set(patch.allergens.map(normalizeAllergen))]
    : current.allergens;
  const nextBudget = patch.defaultBudgetInr ?? current.defaultBudgetInr;
  const nextName = patch.name?.trim() || current.name;

  db.prepare(`
    UPDATE users
    SET name = ?, city = ?, address = ?, lat = ?, lng = ?, diet = ?, allergens_json = ?, default_budget_inr = ?
    WHERE id = ?
  `).run(
    nextName,
    nextCity,
    nextAddress,
    nextLat,
    nextLng,
    nextDiet,
    JSON.stringify(nextAllergens),
    nextBudget,
    userId
  );

  return getUserById(db, userId)!;
}

export function createEvalUserAndToken(
  db: DbInstance,
  input: {
    diet: string;
    allergens?: string[];
    city: string;
    budget?: number;
  }
): { token: string; userId: string } {
  const city = normalizeCity(input.city || "Bengaluru");
  const coords = CITY_COORDINATES[city] ?? CITY_COORDINATES.Bengaluru;
  const diet = normalizeDiet(input.diet);
  const allergens = [...new Set((input.allergens ?? []).map(normalizeAllergen))];
  const budget = typeof input.budget === "number" && input.budget > 0 ? Math.round(input.budget) : 500;

  const userId = `eval_${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO users
      (id, email, password_hash, name, city, address, lat, lng, diet, allergens_json, default_budget_inr, is_eval_user, created_at)
    VALUES (?, ?, 'eval-only', ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `).run(
    userId,
    `${userId}@eval.twiggy.local`,
    `Eval User (${diet})`,
    city,
    coords.defaultAddress,
    coords.lat,
    coords.lng,
    diet,
    JSON.stringify(allergens),
    budget,
    now
  );

  const token = createSessionToken(db, userId, 2);
  return { token, userId };
}
