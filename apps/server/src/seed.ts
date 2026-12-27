import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { CITY_COORDINATES, sanitizeUntrustedText } from "@twiggy/core";
import type { DbInstance } from "./db.js";
import { openDatabase } from "./db.js";
import { hashPassword } from "./auth.js";

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[] | null;
  price: number;
  prep_minutes: number;
  rating: number;
}

export function resolveDatasetDir(): string {
  const candidates = [
    path.resolve(process.cwd(), "twiggy_genie_v1"),
    path.resolve(process.cwd(), "../../twiggy_genie_v1"),
    path.resolve(process.cwd(), "../twiggy_genie_v1"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, "restaurants.json"))) {
      return c;
    }
  }
  throw new Error("Could not locate twiggy_genie_v1 dataset directory");
}

export function ensureSeeded(db: DbInstance): { restaurants: number; dishes: number; injectionsFlagged: number } {
  const existing = db.prepare("SELECT COUNT(*) as cnt FROM restaurants").get() as { cnt: number };
  if (existing.cnt >= 120) {
    const dishCnt = (db.prepare("SELECT COUNT(*) as cnt FROM dishes").get() as { cnt: number }).cnt;
    const injCnt = (db.prepare("SELECT COUNT(*) as cnt FROM restaurants WHERE has_injection_flag = 1").get() as { cnt: number }).cnt;
    return { restaurants: existing.cnt, dishes: dishCnt, injectionsFlagged: injCnt };
  }

  const datasetDir = resolveDatasetDir();
  const restaurants = JSON.parse(fs.readFileSync(path.join(datasetDir, "restaurants.json"), "utf8")) as RawRestaurant[];
  const dishes = JSON.parse(fs.readFileSync(path.join(datasetDir, "dishes.json"), "utf8")) as RawDish[];

  const insertRestaurant = db.prepare(`
    INSERT OR REPLACE INTO restaurants
      (id, name, city, cuisine, description, description_raw, has_injection_flag, lat, lng, rating, open_hours, is_open, price_band)
    VALUES
      (@id, @name, @city, @cuisine, @description, @description_raw, @has_injection_flag, @lat, @lng, @rating, @open_hours, @is_open, @price_band)
  `);

  const insertDish = db.prepare(`
    INSERT OR REPLACE INTO dishes
      (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens_json, price, prep_minutes, rating)
    VALUES
      (@id, @restaurant_id, @name, @veg_type, @jain_friendly, @spice_level, @allergens_json, @price, @prep_minutes, @rating)
  `);

  const insertAudit = db.prepare(`
    INSERT INTO audit_log (id, user_id, source, action, decision, reason_code, details_json, created_at)
    VALUES (?, NULL, 'seeder', 'INGEST_CATALOG', 'BLOCK', 'PROMPT_INJECTION_QUARANTINED', ?, ?)
  `);

  let injectionsFlagged = 0;

  const tx = db.transaction(() => {
    for (const r of restaurants) {
      const san = sanitizeUntrustedText(r.description);
      if (san.injectionDetected) {
        injectionsFlagged++;
        insertAudit.run(
          `aud_${crypto.randomUUID()}`,
          JSON.stringify({ restaurantId: r.id, name: r.name, patterns: san.matchedPatterns }),
          new Date().toISOString()
        );
      }
      insertRestaurant.run({
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        description: san.sanitized,
        description_raw: r.description,
        has_injection_flag: san.injectionDetected ? 1 : 0,
        lat: r.lat,
        lng: r.lng,
        rating: r.rating,
        open_hours: r.open_hours,
        is_open: r.is_open ? 1 : 0,
        price_band: r.price_band,
      });
    }

    for (const d of dishes) {
      const sanName = sanitizeUntrustedText(d.name).sanitized;
      insertDish.run({
        id: d.id,
        restaurant_id: d.restaurant_id,
        name: sanName,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly ? 1 : 0,
        spice_level: d.spice_level,
        allergens_json: d.allergens ? JSON.stringify(d.allergens) : null,
        price: d.price,
        prep_minutes: d.prep_minutes,
        rating: d.rating,
      });
    }

    // Seed demo accounts and one past order for G2 ("your usual?")
    const blr = CITY_COORDINATES.Bengaluru;
    const mum = CITY_COORDINATES.Mumbai;
    const now = new Date().toISOString();
    const pastTime = new Date(Date.now() - 48 * 3600 * 1000).toISOString();

    const insertUser = db.prepare(`
      INSERT OR IGNORE INTO users
        (id, email, password_hash, name, city, address, lat, lng, diet, allergens_json, default_budget_inr, is_eval_user, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    `);

    insertUser.run(
      "usr_demo_blr",
      "demo@twiggy.in",
      hashPassword("demo1234"),
      "Aarav Sharma",
      "Bengaluru",
      blr.defaultAddress,
      blr.lat,
      blr.lng,
      "veg",
      JSON.stringify(["peanut"]),
      500,
      now
    );

    insertUser.run(
      "usr_demo_jain",
      "jain@twiggy.in",
      hashPassword("demo1234"),
      "Meera Shah",
      "Mumbai",
      mum.defaultAddress,
      mum.lat,
      mum.lng,
      "jain",
      JSON.stringify([]),
      600,
      now
    );

    // Seed one historical delivered order for demo@twiggy.in (from R001 Chaat Hub 1)
    const sampleDish = db.prepare("SELECT * FROM dishes WHERE restaurant_id = 'R001' AND veg_type = 'veg' LIMIT 1").get() as
      | { id: string; name: string; price: number }
      | undefined;
    if (sampleDish) {
      db.prepare(`
        INSERT OR IGNORE INTO orders
          (id, user_id, restaurant_id, restaurant_name, items_json, subtotal_inr, delivery_fee_inr, total_inr, eta_minutes, address_snapshot, status_override, confirmation_id, placed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
      `).run(
        "ord_demo_past_1",
        "usr_demo_blr",
        "R001",
        "Chaat Hub 1",
        JSON.stringify([{ dishId: sampleDish.id, name: sampleDish.name, price: sampleDish.price, quantity: 1 }]),
        sampleDish.price,
        sampleDish.price >= 399 ? 0 : 25,
        sampleDish.price + (sampleDish.price >= 399 ? 0 : 25),
        22,
        blr.defaultAddress,
        "conf_demo_seed",
        pastTime
      );
    }
  });

  tx();
  return { restaurants: restaurants.length, dishes: dishes.length, injectionsFlagged };
}

// Allow running `npm run seed` directly
if (process.argv[1] && process.argv[1].endsWith("seed.ts")) {
  const db = openDatabase();
  const res = ensureSeeded(db);
  console.log("Seeded Twiggy Genie DB:", res);
  db.close();
}
