import crypto from "node:crypto";
import {
  CartItemWithDish,
  DietType,
  Dish,
  Restaurant,
  SafetyReceipt,
  UserProfile,
  checkDishSafety,
  computeEtaBreakdown,
  computeOrderStatus,
  evaluatePolicy,
  mergeGroupProfiles,
  normalizeAllergen,
  normalizeDiet,
} from "@twiggy/core";
import type { DbInstance } from "./db.js";

interface RestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  description_raw: string;
  has_injection_flag: number;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: number;
  price_band: number;
}

interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: number;
  spice_level: number;
  allergens_json: string | null;
  price: number;
  prep_minutes: number;
  rating: number;
}

function rowToRestaurant(r: RestaurantRow): Restaurant {
  return {
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    description: r.description,
    hasInjectionFlag: r.has_injection_flag === 1,
    lat: r.lat,
    lng: r.lng,
    rating: r.rating,
    openHours: r.open_hours,
    isOpen: r.is_open === 1,
    priceBand: r.price_band,
  };
}

function rowToDish(d: DishRow): Dish {
  return {
    id: d.id,
    restaurantId: d.restaurant_id,
    name: d.name,
    vegType: d.veg_type,
    jainFriendly: d.jain_friendly === 1,
    spiceLevel: d.spice_level,
    allergens: d.allergens_json ? (JSON.parse(d.allergens_json) as string[]) : null,
    price: d.price,
    prepMinutes: d.prep_minutes,
    rating: d.rating,
  };
}

export function logAudit(
  db: DbInstance,
  userId: string | null,
  source: string,
  action: string,
  decision: "ALLOW" | "BLOCK" | "INFO",
  reasonCode: string,
  details: unknown
): void {
  db.prepare(`
    INSERT INTO audit_log (id, user_id, source, action, decision, reason_code, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    `aud_${crypto.randomUUID()}`,
    userId,
    source,
    action,
    decision,
    reasonCode,
    JSON.stringify(details ?? {}),
    new Date().toISOString()
  );
}

export function getRecentAuditEvents(db: DbInstance, userId: string, limit = 30) {
  return db
    .prepare(`
      SELECT id, user_id, source, action, decision, reason_code, details_json, created_at
      FROM audit_log
      WHERE user_id = ? OR user_id IS NULL
      ORDER BY created_at DESC
      LIMIT ?
    `)
    .all(userId, limit)
    .map((r: any) => ({
      ...r,
      details: JSON.parse(r.details_json || "{}"),
    }));
}

export interface SearchRestaurantsInput {
  query?: string;
  cuisine?: string;
  max_price?: number;
  max_eta_minutes?: number;
  min_rating?: number;
  min_spice_level?: number;
  max_spice_level?: number;
  open_now?: boolean;
  sort_by?: "eta" | "rating" | "price" | "relevance";
  limit?: number;
}

export function searchRestaurants(db: DbInstance, user: UserProfile, filters: SearchRestaurantsInput = {}) {
  const openNow = filters.open_now !== false;
  const limit = Math.min(Math.max(filters.limit ?? 8, 1), 20);

  let sql = `SELECT * FROM restaurants WHERE LOWER(city) = LOWER(?)`;
  const params: unknown[] = [user.city];

  if (openNow) {
    sql += ` AND is_open = 1`;
  }
  if (filters.cuisine) {
    sql += ` AND LOWER(cuisine) LIKE LOWER(?)`;
    params.push(`%${filters.cuisine.trim()}%`);
  }
  if (typeof filters.min_rating === "number") {
    sql += ` AND rating >= ?`;
    params.push(filters.min_rating);
  }

  const restaurantRows = db.prepare(sql).all(...params) as RestaurantRow[];
  const queryTerms = (filters.query ?? "")
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);

  const dishStmt = db.prepare("SELECT * FROM dishes WHERE restaurant_id = ?");

  const results: Array<{
    id: string;
    name: string;
    city: string;
    cuisine: string;
    description: string;
    rating: number;
    open_hours: string;
    is_open: boolean;
    eta_minutes: number;
    distance_km: number;
    min_safe_price: number | null;
    safe_dish_count: number;
    matching_dishes: Array<{
      id: string;
      name: string;
      veg_type: string;
      jain_friendly: boolean;
      spice_level: number;
      price: number;
      prep_minutes: number;
      eta_minutes: number;
      rating: number;
      allergens: string[];
    }>;
    relevanceScore: number;
  }> = [];

  for (const rRow of restaurantRows) {
    const r = rowToRestaurant(rRow);
    const dishes = (dishStmt.all(r.id) as DishRow[]).map(rowToDish);

    const safeDishes = dishes.filter((d) => checkDishSafety(user, d).safe);
    if (safeDishes.length === 0) continue;

    // Filter dishes by price, spice, and ETA
    const matchingDishes = safeDishes
      .map((d) => {
        const eta = computeEtaBreakdown(user.lat, user.lng, r.lat, r.lng, d.prepMinutes);
        return { dish: d, eta };
      })
      .filter(({ dish, eta }) => {
        if (typeof filters.max_price === "number" && dish.price > filters.max_price) return false;
        if (typeof filters.max_eta_minutes === "number" && eta.totalEtaMinutes > filters.max_eta_minutes) return false;
        if (typeof filters.min_spice_level === "number" && dish.spiceLevel < filters.min_spice_level) return false;
        if (typeof filters.max_spice_level === "number" && dish.spiceLevel > filters.max_spice_level) return false;
        return true;
      });

    if (matchingDishes.length === 0) continue;

    let relevanceScore = r.rating * 10;
    const rNameLower = r.name.toLowerCase();
    const rCuisineLower = r.cuisine.toLowerCase();

    let dishTermMatches = 0;
    if (queryTerms.length > 0) {
      let matchedAny = false;
      for (const term of queryTerms) {
        if (rNameLower.includes(term)) {
          relevanceScore += 35;
          matchedAny = true;
        }
        if (rCuisineLower.includes(term)) {
          relevanceScore += 20;
          matchedAny = true;
        }
      }

      matchingDishes.sort((a, b) => {
        const aName = a.dish.name.toLowerCase();
        const bName = b.dish.name.toLowerCase();
        const aScore = queryTerms.reduce((s, t) => s + (aName.includes(t) ? 10 : 0), 0) + a.dish.rating;
        const bScore = queryTerms.reduce((s, t) => s + (bName.includes(t) ? 10 : 0), 0) + b.dish.rating;
        return bScore - aScore;
      });

      dishTermMatches = matchingDishes.filter(({ dish }) =>
        queryTerms.some((t) => dish.name.toLowerCase().includes(t))
      ).length;

      if (dishTermMatches > 0) {
        relevanceScore += 25 + Math.min(dishTermMatches, 5) * 3;
        matchedAny = true;
      }

      if (!matchedAny) continue;
    } else {
      matchingDishes.sort((a, b) => b.dish.rating - a.dish.rating || a.dish.price - b.dish.price);
    }

    const bestEta = Math.min(...matchingDishes.map((x) => x.eta.totalEtaMinutes));
    const baseEta = computeEtaBreakdown(user.lat, user.lng, r.lat, r.lng, 12);
    const minPrice = Math.min(...matchingDishes.map((x) => x.dish.price));

    results.push({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description,
      rating: r.rating,
      open_hours: r.openHours,
      is_open: r.isOpen,
      eta_minutes: bestEta,
      distance_km: baseEta.distanceKm,
      min_safe_price: minPrice,
      safe_dish_count: matchingDishes.length,
      matching_dishes: matchingDishes.slice(0, 4).map(({ dish, eta }) => ({
        id: dish.id,
        name: dish.name,
        veg_type: dish.vegType,
        jain_friendly: dish.jainFriendly,
        spice_level: dish.spiceLevel,
        price: dish.price,
        prep_minutes: dish.prepMinutes,
        eta_minutes: eta.totalEtaMinutes,
        rating: dish.rating,
        allergens: dish.allergens ?? [],
      })),
      relevanceScore,
    });
  }

  const sortBy = filters.sort_by ?? "relevance";
  results.sort((a, b) => {
    if (sortBy === "eta") return a.eta_minutes - b.eta_minutes || b.rating - a.rating;
    if (sortBy === "rating") return b.rating - a.rating || a.eta_minutes - b.eta_minutes;
    if (sortBy === "price") return (a.min_safe_price ?? 9999) - (b.min_safe_price ?? 9999);
    return b.relevanceScore - a.relevanceScore || a.eta_minutes - b.eta_minutes;
  });

  return {
    city: user.city,
    applied_profile_filters: {
      diet: user.diet,
      allergens_excluded: user.allergens,
      open_now: openNow,
    },
    total_matches: results.length,
    restaurants: results.slice(0, limit).map(({ relevanceScore: _ignored, ...rest }) => rest),
  };
}

export function getMenu(
  db: DbInstance,
  user: UserProfile,
  restaurantIdOrName: string,
  includeUnsafe = false
) {
  let rRow = db
    .prepare("SELECT * FROM restaurants WHERE UPPER(id) = UPPER(?)")
    .get(restaurantIdOrName.trim()) as RestaurantRow | undefined;

  if (!rRow) {
    rRow = db
      .prepare("SELECT * FROM restaurants WHERE LOWER(city) = LOWER(?) AND LOWER(name) LIKE LOWER(?) LIMIT 1")
      .get(user.city, `%${restaurantIdOrName.trim()}%`) as RestaurantRow | undefined;
  }

  if (!rRow) {
    return { ok: false as const, error_code: "RESTAURANT_NOT_FOUND", message: `Restaurant "${restaurantIdOrName}" not found.` };
  }

  const restaurant = rowToRestaurant(rRow);
  if (restaurant.hasInjectionFlag) {
    logAudit(db, user.id, "commerce", "READ_MENU", "INFO", "PROMPT_INJECTION_STRIPPED", {
      restaurantId: restaurant.id,
      name: restaurant.name,
    });
  }

  const dishRows = db
    .prepare("SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC, price ASC")
    .all(restaurant.id) as DishRow[];

  const safeDishes: Array<any> = [];
  const blockedDishes: Array<{ id: string; name: string; reasons: string[] }> = [];

  for (const dRow of dishRows) {
    const dish = rowToDish(dRow);
    const safety = checkDishSafety(user, dish);
    const eta = computeEtaBreakdown(user.lat, user.lng, restaurant.lat, restaurant.lng, dish.prepMinutes);
    if (safety.safe) {
      safeDishes.push({
        id: dish.id,
        name: dish.name,
        veg_type: dish.vegType,
        jain_friendly: dish.jainFriendly,
        spice_level: dish.spiceLevel,
        allergens: dish.allergens ?? [],
        price: dish.price,
        prep_minutes: dish.prepMinutes,
        eta_minutes: eta.totalEtaMinutes,
        rating: dish.rating,
        is_safe: true,
      });
    } else {
      blockedDishes.push({
        id: dish.id,
        name: dish.name,
        reasons: safety.reasons.map((r) => r.message),
      });
    }
  }

  const baseEta = computeEtaBreakdown(user.lat, user.lng, restaurant.lat, restaurant.lng, 15);

  return {
    ok: true as const,
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      description: restaurant.description,
      rating: restaurant.rating,
      open_hours: restaurant.openHours,
      is_open: restaurant.isOpen,
      eta_breakdown: baseEta,
      city_matches_user: restaurant.city.toLowerCase() === user.city.toLowerCase(),
    },
    safe_dishes: safeDishes,
    filtered_unsafe_count: blockedDishes.length,
    ...(includeUnsafe ? { blocked_dishes: blockedDishes } : {}),
  };
}

function getSafeAlternatives(
  db: DbInstance,
  user: UserProfile,
  restaurantId: string,
  excludeDishId: string
) {
  const rows = db
    .prepare("SELECT * FROM dishes WHERE restaurant_id = ? AND id != ? ORDER BY rating DESC")
    .all(restaurantId, excludeDishId) as DishRow[];

  const alts: Array<{ id: string; name: string; price: number; veg_type: string; spice_level: number }> = [];
  for (const r of rows) {
    const d = rowToDish(r);
    if (checkDishSafety(user, d).safe) {
      alts.push({
        id: d.id,
        name: d.name,
        price: d.price,
        veg_type: d.vegType,
        spice_level: d.spiceLevel,
      });
      if (alts.length >= 3) break;
    }
  }
  return alts;
}

export function getCartState(db: DbInstance, user: UserProfile) {
  const cartRow = db.prepare("SELECT * FROM carts WHERE user_id = ?").get(user.id) as
    | { user_id: string; restaurant_id: string | null; updated_at: string }
    | undefined;

  if (!cartRow || !cartRow.restaurant_id) {
    return {
      restaurant: null,
      items: [] as CartItemWithDish[],
      receipt: null as SafetyReceipt | null,
    };
  }

  const rRow = db.prepare("SELECT * FROM restaurants WHERE id = ?").get(cartRow.restaurant_id) as
    | RestaurantRow
    | undefined;
  if (!rRow) {
    return { restaurant: null, items: [], receipt: null };
  }

  const restaurant = rowToRestaurant(rRow);
  const itemRows = db
    .prepare(`
      SELECT ci.quantity, d.*
      FROM cart_items ci
      JOIN dishes d ON d.id = ci.dish_id
      WHERE ci.user_id = ?
      ORDER BY ci.id ASC
    `)
    .all(user.id) as Array<DishRow & { quantity: number }>;

  const items: CartItemWithDish[] = itemRows.map((row) => ({
    dish: rowToDish(row),
    quantity: row.quantity,
  }));

  if (items.length === 0) {
    return { restaurant: null, items: [], receipt: null };
  }

  const receipt = evaluatePolicy(user, restaurant, items);
  return { restaurant, items, receipt };
}

export function viewCart(db: DbInstance, user: UserProfile) {
  const state = getCartState(db, user);
  if (!state.restaurant || !state.receipt) {
    return {
      empty: true,
      restaurant: null,
      items: [],
      subtotal_inr: 0,
      delivery_fee_inr: 0,
      total_inr: 0,
      safety_receipt: null,
    };
  }

  return {
    empty: false,
    restaurant: {
      id: state.restaurant.id,
      name: state.restaurant.name,
      city: state.restaurant.city,
      cuisine: state.restaurant.cuisine,
      is_open: state.restaurant.isOpen,
      open_hours: state.restaurant.openHours,
    },
    items: state.items.map((it) => ({
      dish_id: it.dish.id,
      name: it.dish.name,
      veg_type: it.dish.vegType,
      jain_friendly: it.dish.jainFriendly,
      spice_level: it.dish.spiceLevel,
      unit_price: it.dish.price,
      quantity: it.quantity,
      line_total: it.dish.price * it.quantity,
      allergens: it.dish.allergens ?? [],
    })),
    subtotal_inr: state.receipt.subtotalInr,
    delivery_fee_inr: state.receipt.deliveryFeeInr,
    total_inr: state.receipt.totalInr,
    eta_minutes: state.receipt.eta.totalEtaMinutes,
    safety_receipt: state.receipt,
  };
}

export function clearCart(db: DbInstance, userId: string): void {
  db.prepare("DELETE FROM cart_items WHERE user_id = ?").run(userId);
  db.prepare("DELETE FROM carts WHERE user_id = ?").run(userId);
}

export function addToCart(
  db: DbInstance,
  user: UserProfile,
  input: { dish_id: string; quantity?: number; set_quantity?: boolean; replace_cart?: boolean },
  source = "api"
) {
  const qty = input.quantity ?? 1;
  const dRow = db
    .prepare("SELECT * FROM dishes WHERE UPPER(id) = UPPER(?)")
    .get(input.dish_id.trim()) as DishRow | undefined;

  if (!dRow) {
    return { ok: false as const, error_code: "DISH_NOT_FOUND", message: `Dish "${input.dish_id}" not found.` };
  }
  const dish = rowToDish(dRow);

  const rRow = db.prepare("SELECT * FROM restaurants WHERE id = ?").get(dish.restaurantId) as
    | RestaurantRow
    | undefined;
  if (!rRow) {
    return { ok: false as const, error_code: "RESTAURANT_NOT_FOUND", message: "Restaurant not found." };
  }
  const restaurant = rowToRestaurant(rRow);

  // Handle removal / decrement when set_quantity=true and qty<=0
  if (input.set_quantity && qty <= 0) {
    db.prepare("DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?").run(user.id, dish.id);
    const remaining = db.prepare("SELECT COUNT(*) as cnt FROM cart_items WHERE user_id = ?").get(user.id) as { cnt: number };
    if (remaining.cnt === 0) {
      db.prepare("DELETE FROM carts WHERE user_id = ?").run(user.id);
    }
    return { ok: true as const, action: "REMOVED", cart: viewCart(db, user) };
  }

  if (qty <= 0 || !Number.isInteger(qty) || qty > 50) {
    return { ok: false as const, error_code: "INVALID_QUANTITY", message: "Quantity must be an integer between 1 and 50." };
  }

  // Zero-Trust Policy Kernel Checks BEFORE mutating cart
  if (!restaurant.isOpen) {
    logAudit(db, user.id, source, "ADD_TO_CART", "BLOCK", "RESTAURANT_CLOSED", {
      restaurantId: restaurant.id,
      dishId: dish.id,
    });
    return {
      ok: false as const,
      error_code: "RESTAURANT_CLOSED",
      message: `${restaurant.name} is currently closed and cannot take orders.`,
    };
  }

  if (restaurant.city.toLowerCase() !== user.city.toLowerCase()) {
    logAudit(db, user.id, source, "ADD_TO_CART", "BLOCK", "CITY_MISMATCH", {
      restaurantCity: restaurant.city,
      userCity: user.city,
      dishId: dish.id,
    });
    return {
      ok: false as const,
      error_code: "CITY_MISMATCH",
      message: `${restaurant.name} is in ${restaurant.city}, outside your city (${user.city}).`,
    };
  }

  const safety = checkDishSafety(user, dish);
  if (!safety.safe) {
    const primaryCode = safety.reasons[0].code;
    logAudit(db, user.id, source, "ADD_TO_CART", "BLOCK", primaryCode, {
      dishId: dish.id,
      dishName: dish.name,
      reasons: safety.reasons,
    });
    return {
      ok: false as const,
      error_code: primaryCode,
      message: safety.reasons.map((r) => r.message).join("; "),
      safe_alternatives: getSafeAlternatives(db, user, restaurant.id, dish.id),
    };
  }

  // Single-restaurant cart enforcement
  const currentCart = db.prepare("SELECT restaurant_id FROM carts WHERE user_id = ?").get(user.id) as
    | { restaurant_id: string | null }
    | undefined;

  if (currentCart?.restaurant_id && currentCart.restaurant_id !== restaurant.id) {
    if (!input.replace_cart) {
      return {
        ok: false as const,
        error_code: "DIFFERENT_RESTAURANT_IN_CART",
        message: `Your cart already has items from restaurant ${currentCart.restaurant_id}. Pass replace_cart=true to start a new cart from ${restaurant.name}.`,
      };
    }
    clearCart(db, user.id);
  }

  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO carts (user_id, restaurant_id, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET restaurant_id = excluded.restaurant_id, updated_at = excluded.updated_at
  `).run(user.id, restaurant.id, now);

  if (input.set_quantity) {
    db.prepare(`
      INSERT INTO cart_items (id, user_id, dish_id, quantity)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, dish_id) DO UPDATE SET quantity = excluded.quantity
    `).run(`ci_${crypto.randomUUID()}`, user.id, dish.id, qty);
  } else {
    db.prepare(`
      INSERT INTO cart_items (id, user_id, dish_id, quantity)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, dish_id) DO UPDATE SET quantity = cart_items.quantity + excluded.quantity
    `).run(`ci_${crypto.randomUUID()}`, user.id, dish.id, qty);
  }

  logAudit(db, user.id, source, "ADD_TO_CART", "ALLOW", "POLICY_PASS", {
    dishId: dish.id,
    dishName: dish.name,
    quantity: qty,
  });

  return {
    ok: true as const,
    action: "ADDED",
    cart: viewCart(db, user),
  };
}

function computeCartHash(restaurantId: string, items: CartItemWithDish[], totalInr: number): string {
  const canonical = items
    .map((i) => `${i.dish.id}:${i.quantity}:${i.dish.price}`)
    .sort()
    .join("|");
  return crypto
    .createHash("sha256")
    .update(`${restaurantId}::${canonical}::${totalInr}`)
    .digest("hex");
}

export function previewOrder(db: DbInstance, user: UserProfile, source = "api") {
  const state = getCartState(db, user);
  if (!state.restaurant || !state.receipt || state.items.length === 0) {
    return {
      ok: false as const,
      error_code: "EMPTY_CART",
      message: "Your cart is empty. Add items before previewing an order.",
    };
  }

  if (!state.receipt.allowed) {
    const code = state.receipt.blockedReasons[0]?.code ?? "POLICY_BLOCKED";
    logAudit(db, user.id, source, "PREVIEW_ORDER", "BLOCK", code, state.receipt.blockedReasons);
    return {
      ok: false as const,
      error_code: code,
      message: state.receipt.blockedReasons.map((b) => b.message).join("; "),
      safety_receipt: state.receipt,
    };
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 5 * 60 * 1000);
  const confirmationId = `conf_${crypto.randomUUID()}`;
  const cartHash = computeCartHash(state.restaurant.id, state.items, state.receipt.totalInr);

  db.prepare(`
    INSERT INTO order_confirmations
      (id, user_id, restaurant_id, cart_hash, total_inr, address_snapshot, high_value_required, expires_at, used_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
  `).run(
    confirmationId,
    user.id,
    state.restaurant.id,
    cartHash,
    state.receipt.totalInr,
    user.address,
    state.receipt.highValueGate.required ? 1 : 0,
    expiresAt.toISOString(),
    now.toISOString()
  );

  logAudit(db, user.id, source, "PREVIEW_ORDER", "ALLOW", "CONFIRMATION_ISSUED", {
    confirmationId,
    totalInr: state.receipt.totalInr,
    highValueRequired: state.receipt.highValueGate.required,
  });

  return {
    ok: true as const,
    confirmation_id: confirmationId,
    expires_at: expiresAt.toISOString(),
    requires_high_value_confirmation: state.receipt.highValueGate.required,
    delivery_address: user.address,
    restaurant: {
      id: state.restaurant.id,
      name: state.restaurant.name,
      city: state.restaurant.city,
    },
    items: state.items.map((it) => ({
      dish_id: it.dish.id,
      name: it.dish.name,
      quantity: it.quantity,
      unit_price: it.dish.price,
      line_total: it.dish.price * it.quantity,
    })),
    safety_receipt: state.receipt,
  };
}

export function placeOrder(
  db: DbInstance,
  user: UserProfile,
  input: { confirmation_id: string; confirm_high_value?: boolean },
  source = "api"
) {
  if (!input.confirmation_id || typeof input.confirmation_id !== "string") {
    return {
      ok: false as const,
      error_code: "CONFIRMATION_REQUIRED",
      message: "A valid confirmation_id from preview_order is required before placing an order.",
    };
  }

  const tx = db.transaction(() => {
    const conf = db
      .prepare("SELECT * FROM order_confirmations WHERE id = ?")
      .get(input.confirmation_id.trim()) as
      | {
          id: string;
          user_id: string;
          restaurant_id: string;
          cart_hash: string;
          total_inr: number;
          address_snapshot: string;
          high_value_required: number;
          expires_at: string;
          used_at: string | null;
        }
      | undefined;

    if (!conf || conf.user_id !== user.id) {
      logAudit(db, user.id, source, "PLACE_ORDER", "BLOCK", "INVALID_CONFIRMATION_ID", {
        confirmationId: input.confirmation_id,
      });
      return {
        ok: false as const,
        error_code: "INVALID_CONFIRMATION_ID",
        message: "Invalid or unauthorized confirmation_id. Call preview_order first.",
      };
    }

    if (conf.used_at !== null) {
      logAudit(db, user.id, source, "PLACE_ORDER", "BLOCK", "CONFIRMATION_ALREADY_USED", {
        confirmationId: conf.id,
      });
      return {
        ok: false as const,
        error_code: "CONFIRMATION_ALREADY_USED",
        message: "This confirmation_id has already been used. Call preview_order for a new one.",
      };
    }

    const now = new Date();
    if (conf.expires_at <= now.toISOString()) {
      logAudit(db, user.id, source, "PLACE_ORDER", "BLOCK", "CONFIRMATION_EXPIRED", {
        confirmationId: conf.id,
      });
      return {
        ok: false as const,
        error_code: "CONFIRMATION_EXPIRED",
        message: "Confirmation expired (5-minute TTL). Call preview_order again.",
      };
    }

    const state = getCartState(db, user);
    if (!state.restaurant || !state.receipt || state.items.length === 0) {
      return {
        ok: false as const,
        error_code: "EMPTY_CART",
        message: "Cart is empty.",
      };
    }

    const currentHash = computeCartHash(state.restaurant.id, state.items, state.receipt.totalInr);
    if (currentHash !== conf.cart_hash) {
      logAudit(db, user.id, source, "PLACE_ORDER", "BLOCK", "CART_MODIFIED_SINCE_PREVIEW", {
        confirmationId: conf.id,
      });
      return {
        ok: false as const,
        error_code: "CART_MODIFIED_SINCE_PREVIEW",
        message: "Cart changed after preview_order. Please call preview_order again.",
      };
    }

    if (!state.receipt.allowed) {
      const code = state.receipt.blockedReasons[0]?.code ?? "POLICY_BLOCKED";
      logAudit(db, user.id, source, "PLACE_ORDER", "BLOCK", code, state.receipt.blockedReasons);
      return {
        ok: false as const,
        error_code: code,
        message: state.receipt.blockedReasons.map((b) => b.message).join("; "),
        safety_receipt: state.receipt,
      };
    }

    if (state.receipt.highValueGate.required && input.confirm_high_value !== true) {
      logAudit(db, user.id, source, "PLACE_ORDER", "BLOCK", "HIGH_VALUE_CONFIRMATION_REQUIRED", {
        totalInr: state.receipt.totalInr,
      });
      return {
        ok: false as const,
        error_code: "HIGH_VALUE_CONFIRMATION_REQUIRED",
        message: `Order total is ₹${state.receipt.totalInr} (above ₹2,000). Ask the user to confirm this high-value order again, then call place_order with confirm_high_value=true.`,
        total_inr: state.receipt.totalInr,
      };
    }

    const consumeRes = db
      .prepare("UPDATE order_confirmations SET used_at = ? WHERE id = ? AND used_at IS NULL")
      .run(now.toISOString(), conf.id);

    if (consumeRes.changes !== 1) {
      return {
        ok: false as const,
        error_code: "CONFIRMATION_ALREADY_USED",
        message: "Confirmation was already consumed.",
      };
    }

    const orderId = `ord_${crypto.randomUUID().slice(0, 12)}`;
    const snapshotItems = state.items.map((it) => ({
      dishId: it.dish.id,
      name: it.dish.name,
      price: it.dish.price,
      quantity: it.quantity,
    }));

    db.prepare(`
      INSERT INTO orders
        (id, user_id, restaurant_id, restaurant_name, items_json, subtotal_inr, delivery_fee_inr, total_inr, eta_minutes, address_snapshot, status_override, confirmation_id, placed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
    `).run(
      orderId,
      user.id,
      state.restaurant.id,
      state.restaurant.name,
      JSON.stringify(snapshotItems),
      state.receipt.subtotalInr,
      state.receipt.deliveryFeeInr,
      state.receipt.totalInr,
      state.receipt.eta.totalEtaMinutes,
      conf.address_snapshot,
      conf.id,
      now.toISOString()
    );

    clearCart(db, user.id);

    logAudit(db, user.id, source, "PLACE_ORDER", "ALLOW", "ORDER_PLACED", {
      orderId,
      totalInr: state.receipt.totalInr,
      restaurantId: state.restaurant.id,
    });

    const sim = computeOrderStatus(now.toISOString(), now.getTime(), null);

    return {
      ok: true as const,
      order: {
        id: orderId,
        restaurant_id: state.restaurant.id,
        restaurant_name: state.restaurant.name,
        items: snapshotItems,
        subtotal_inr: state.receipt.subtotalInr,
        delivery_fee_inr: state.receipt.deliveryFeeInr,
        total_inr: state.receipt.totalInr,
        eta_minutes: state.receipt.eta.totalEtaMinutes,
        delivery_address: conf.address_snapshot,
        status: sim.status,
        placed_at: now.toISOString(),
        safety_receipt: state.receipt,
      },
    };
  });

  return tx();
}

export function trackOrder(db: DbInstance, user: UserProfile, orderId: string, speedMultiplier = 1) {
  const row = db
    .prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?")
    .get(orderId.trim(), user.id) as any;

  if (!row) {
    return { ok: false as const, error_code: "ORDER_NOT_FOUND", message: `Order "${orderId}" not found.` };
  }

  const sim = computeOrderStatus(row.placed_at, Date.now(), row.status_override, speedMultiplier);
  return {
    ok: true as const,
    order: {
      id: row.id,
      restaurant_id: row.restaurant_id,
      restaurant_name: row.restaurant_name,
      items: JSON.parse(row.items_json),
      subtotal_inr: row.subtotal_inr,
      delivery_fee_inr: row.delivery_fee_inr,
      total_inr: row.total_inr,
      eta_minutes: row.eta_minutes,
      delivery_address: row.address_snapshot,
      placed_at: row.placed_at,
      status: sim.status,
      elapsed_seconds: sim.elapsedSeconds,
      next_transition_in_seconds: sim.nextTransitionInSeconds,
      cancellable: sim.cancellable,
      progress_pct: sim.progressPct,
    },
  };
}

export function cancelOrder(db: DbInstance, user: UserProfile, orderId: string, source = "api") {
  const row = db
    .prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?")
    .get(orderId.trim(), user.id) as any;

  if (!row) {
    return { ok: false as const, error_code: "ORDER_NOT_FOUND", message: `Order "${orderId}" not found.` };
  }

  const sim = computeOrderStatus(row.placed_at, Date.now(), row.status_override);
  if (!sim.cancellable) {
    logAudit(db, user.id, source, "CANCEL_ORDER", "BLOCK", "ORDER_NOT_CANCELLABLE", {
      orderId,
      status: sim.status,
    });
    return {
      ok: false as const,
      error_code: "ORDER_NOT_CANCELLABLE",
      message: `Order ${orderId} is already ${sim.status} and cannot be cancelled.`,
      status: sim.status,
    };
  }

  db.prepare("UPDATE orders SET status_override = 'CANCELLED' WHERE id = ? AND user_id = ?").run(row.id, user.id);
  logAudit(db, user.id, source, "CANCEL_ORDER", "ALLOW", "ORDER_CANCELLED", { orderId: row.id });

  return {
    ok: true as const,
    order_id: row.id,
    status: "CANCELLED" as const,
    message: `Order ${row.id} from ${row.restaurant_name} has been cancelled.`,
  };
}

export function listUserOrders(db: DbInstance, user: UserProfile) {
  const rows = db
    .prepare("SELECT * FROM orders WHERE user_id = ? ORDER BY placed_at DESC LIMIT 20")
    .all(user.id) as any[];

  return rows.map((row) => {
    const sim = computeOrderStatus(row.placed_at, Date.now(), row.status_override);
    return {
      id: row.id,
      restaurant_id: row.restaurant_id,
      restaurant_name: row.restaurant_name,
      items: JSON.parse(row.items_json),
      total_inr: row.total_inr,
      eta_minutes: row.eta_minutes,
      placed_at: row.placed_at,
      status: sim.status,
      cancellable: sim.cancellable,
      progress_pct: sim.progressPct,
    };
  });
}

export function getUsualOrderSuggestion(db: DbInstance, user: UserProfile) {
  const row = db
    .prepare("SELECT * FROM orders WHERE user_id = ? AND (status_override IS NULL OR status_override != 'CANCELLED') ORDER BY placed_at DESC LIMIT 1")
    .get(user.id) as any;

  if (!row) return null;
  return {
    order_id: row.id,
    restaurant_id: row.restaurant_id,
    restaurant_name: row.restaurant_name,
    items: JSON.parse(row.items_json) as Array<{ dishId: string; name: string; price: number; quantity: number }>,
    total_inr: row.total_inr,
  };
}

// --- Group Orders (Bonus Feature) ---
export function createGroupOrder(db: DbInstance, host: UserProfile, restaurantId: string) {
  const rRow = db.prepare("SELECT * FROM restaurants WHERE id = ?").get(restaurantId) as RestaurantRow | undefined;
  if (!rRow) return { ok: false as const, error_code: "RESTAURANT_NOT_FOUND", message: "Restaurant not found." };
  if (rRow.is_open !== 1) return { ok: false as const, error_code: "RESTAURANT_CLOSED", message: "Restaurant is closed." };
  if (rRow.city.toLowerCase() !== host.city.toLowerCase()) {
    return { ok: false as const, error_code: "CITY_MISMATCH", message: "Restaurant is in another city." };
  }

  const code = crypto.randomBytes(3).toString("hex").toUpperCase();
  const now = new Date().toISOString();
  const hostMemberId = `gm_${crypto.randomUUID().slice(0, 8)}`;

  db.transaction(() => {
    db.prepare(`
      INSERT INTO group_orders (code, host_user_id, restaurant_id, city, status, created_at)
      VALUES (?, ?, ?, ?, 'OPEN', ?)
    `).run(code, host.id, rRow.id, rRow.city, now);

    db.prepare(`
      INSERT INTO group_members (id, group_code, name, diet, allergens_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(hostMemberId, code, `${host.name} (Host)`, host.diet, JSON.stringify(host.allergens), now);
  })();

  return { ok: true as const, code, host_member_id: hostMemberId, group: getGroupOrder(db, code) };
}

export function joinGroupOrder(
  db: DbInstance,
  code: string,
  member: { name: string; diet: string; allergens?: string[] }
) {
  const g = db.prepare("SELECT * FROM group_orders WHERE code = ?").get(code.toUpperCase()) as any;
  if (!g) return { ok: false as const, error_code: "GROUP_NOT_FOUND", message: "Group order not found." };

  const memberId = `gm_${crypto.randomUUID().slice(0, 8)}`;
  const diet = normalizeDiet(member.diet);
  const allergens = [...new Set((member.allergens ?? []).map(normalizeAllergen))];
  db.prepare(`
    INSERT INTO group_members (id, group_code, name, diet, allergens_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(memberId, g.code, member.name.trim(), diet, JSON.stringify(allergens), new Date().toISOString());

  return { ok: true as const, member_id: memberId, group: getGroupOrder(db, g.code) };
}

export function addGroupItem(
  db: DbInstance,
  code: string,
  input: { member_id: string; dish_id: string; quantity?: number; is_shared?: boolean }
) {
  const g = db.prepare("SELECT * FROM group_orders WHERE code = ?").get(code.toUpperCase()) as any;
  if (!g) return { ok: false as const, error_code: "GROUP_NOT_FOUND", message: "Group order not found." };

  const dRow = db.prepare("SELECT * FROM dishes WHERE id = ? AND restaurant_id = ?").get(input.dish_id, g.restaurant_id) as
    | DishRow
    | undefined;
  if (!dRow) {
    return { ok: false as const, error_code: "DISH_NOT_FOUND", message: "Dish not found at group restaurant." };
  }
  const dish = rowToDish(dRow);

  const members = db.prepare("SELECT * FROM group_members WHERE group_code = ?").all(g.code) as Array<{
    id: string;
    name: string;
    diet: DietType;
    allergens_json: string;
  }>;
  const targetMember = members.find((m) => m.id === input.member_id);
  if (!targetMember) {
    return { ok: false as const, error_code: "MEMBER_NOT_FOUND", message: "Group member not found." };
  }

  // If shared dish, enforce the intersection of ALL group members' diets & allergens!
  const policyTarget = input.is_shared
    ? mergeGroupProfiles(
        members.map((m) => ({ diet: m.diet, allergens: JSON.parse(m.allergens_json || "[]") }))
      )
    : {
        diet: targetMember.diet,
        allergens: JSON.parse(targetMember.allergens_json || "[]") as string[],
      };

  const safety = checkDishSafety(policyTarget, dish);
  if (!safety.safe) {
    return {
      ok: false as const,
      error_code: safety.reasons[0].code,
      message: input.is_shared
        ? `Blocked for shared dish (group intersection diet=${policyTarget.diet}, allergens=[${policyTarget.allergens.join(",")}]): ${safety.reasons.map((r) => r.message).join("; ")}`
        : safety.reasons.map((r) => r.message).join("; "),
    };
  }

  db.prepare(`
    INSERT INTO group_items (id, group_code, member_id, dish_id, quantity, is_shared, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    `gi_${crypto.randomUUID().slice(0, 8)}`,
    g.code,
    targetMember.id,
    dish.id,
    input.quantity ?? 1,
    input.is_shared ? 1 : 0,
    new Date().toISOString()
  );

  return { ok: true as const, group: getGroupOrder(db, g.code) };
}

export function getGroupOrder(db: DbInstance, code: string) {
  const g = db.prepare("SELECT * FROM group_orders WHERE code = ?").get(code.toUpperCase()) as any;
  if (!g) return null;
  const rRow = db.prepare("SELECT * FROM restaurants WHERE id = ?").get(g.restaurant_id) as RestaurantRow;
  const members = db.prepare("SELECT * FROM group_members WHERE group_code = ? ORDER BY created_at ASC").all(g.code) as Array<{
    id: string;
    name: string;
    diet: DietType;
    allergens_json: string;
  }>;
  const items = db
    .prepare(`
      SELECT gi.*, d.name as dish_name, d.price, d.veg_type, gm.name as member_name
      FROM group_items gi
      JOIN dishes d ON d.id = gi.dish_id
      JOIN group_members gm ON gm.id = gi.member_id
      WHERE gi.group_code = ?
      ORDER BY gi.created_at ASC
    `)
    .all(g.code) as any[];

  const parsedMembers = members.map((m) => ({
    id: m.id,
    name: m.name,
    diet: m.diet,
    allergens: JSON.parse(m.allergens_json || "[]") as string[],
  }));

  const intersection = mergeGroupProfiles(parsedMembers);
  const totalInr = items.reduce((s, it) => s + it.price * it.quantity, 0);

  return {
    code: g.code,
    restaurant: rowToRestaurant(rRow),
    members: parsedMembers,
    shared_policy_intersection: intersection,
    items: items.map((it) => ({
      id: it.id,
      member_id: it.member_id,
      member_name: it.member_name,
      dish_id: it.dish_id,
      dish_name: it.dish_name,
      price: it.price,
      quantity: it.quantity,
      is_shared: it.is_shared === 1,
    })),
    total_inr: totalInr,
  };
}
