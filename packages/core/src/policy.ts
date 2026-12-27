import {
  CartItemWithDish,
  DietType,
  Dish,
  EtaBreakdown,
  Restaurant,
  SafetyReceipt,
  UserProfile,
  normalizeAllergen,
} from "./types.js";

export const HIGH_VALUE_THRESHOLD_INR = 2000;
export const DELIVERY_FEE_INR = 25;
export const FREE_DELIVERY_MIN_INR = 399;

const DIET_RANK: Record<DietType, number> = {
  jain: 0,
  veg: 1,
  eggetarian: 2,
  nonveg: 3,
};

// Culinary keyword ontology catches allergen traps even if a custom/poisoned dish omits explicit tags
const ALLERGEN_NAME_KEYWORDS: Record<string, RegExp> = {
  peanut: /\b(peanut|peanuts|groundnut|moongphali|chikki)\b/i,
  tree_nut: /\b(cashew|kaju|almond|badam|pistachio|pista|walnut|akhrot|hazelnut)\b/i,
  dairy: /\b(paneer|ghee|butter|malai|cream|cheese|curd|dahi|lassi|khoya|mawa|rasmalai|kulfi|rabri|gulab\s+jamun|custard)\b/i,
  egg: /\b(egg|eggs|anda|omelette|omlet|bhurji|frittata)\b/i,
  shellfish: /\b(prawn|prawns|shrimp|crab|lobster|calamari)\b/i,
  gluten: /\b(naan|roti|paratha|kulcha|bhatura|poori|maida|wheat|noodle|noodles|pasta|pizza|burger|bun)\b/i,
  soy: /\b(soy|soya|tofu|edamame|teriyaki|manchurian)\b/i,
};

export function computeDeliveryFee(subtotalInr: number): number {
  if (subtotalInr <= 0) return 0;
  return subtotalInr >= FREE_DELIVERY_MIN_INR ? 0 : DELIVERY_FEE_INR;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((R * c).toFixed(2));
}

export function computeEtaBreakdown(
  userLat: number,
  userLng: number,
  restaurantLat: number,
  restaurantLng: number,
  prepMinutes: number
): EtaBreakdown {
  const distanceKm = haversineKm(userLat, userLng, restaurantLat, restaurantLng);
  // 24 km/h urban speed + 2 min rider pickup buffer, minimum 4 mins travel
  const travelMinutes = Math.max(4, Math.ceil((distanceKm / 24) * 60) + 2);
  return {
    distanceKm,
    prepMinutes,
    travelMinutes,
    totalEtaMinutes: prepMinutes + travelMinutes,
  };
}

export function getDishEffectiveAllergens(dish: Dish): { allergens: string[]; unknown: boolean } {
  if (dish.allergens === null || dish.allergens === undefined) {
    return { allergens: [], unknown: true };
  }
  const set = new Set<string>(dish.allergens.map(normalizeAllergen));
  for (const [allergen, pattern] of Object.entries(ALLERGEN_NAME_KEYWORDS)) {
    if (pattern.test(dish.name)) {
      set.add(allergen);
    }
  }
  return { allergens: [...set], unknown: false };
}

export function checkDishDiet(diet: DietType, dish: Dish): { ok: boolean; reason?: string } {
  if (diet === "jain") {
    if (dish.vegType !== "veg" || !dish.jainFriendly) {
      return { ok: false, reason: `"${dish.name}" is not Jain-friendly` };
    }
    return { ok: true };
  }
  if (diet === "veg") {
    if (dish.vegType !== "veg") {
      return { ok: false, reason: `"${dish.name}" is ${dish.vegType}, violating vegetarian diet` };
    }
    return { ok: true };
  }
  if (diet === "eggetarian") {
    if (dish.vegType !== "veg" && dish.vegType !== "egg") {
      return { ok: false, reason: `"${dish.name}" is nonveg, violating eggetarian diet` };
    }
    return { ok: true };
  }
  return { ok: true };
}

export function checkDishSafety(profile: Pick<UserProfile, "diet" | "allergens">, dish: Dish): {
  safe: boolean;
  reasons: Array<{ code: "ALLERGEN_BLOCKED" | "UNKNOWN_ALLERGEN_METADATA" | "DIET_VIOLATION"; message: string }>;
} {
  const reasons: Array<{
    code: "ALLERGEN_BLOCKED" | "UNKNOWN_ALLERGEN_METADATA" | "DIET_VIOLATION";
    message: string;
  }> = [];

  const userAllergens = new Set(profile.allergens.map(normalizeAllergen));
  const { allergens: dishAllergens, unknown } = getDishEffectiveAllergens(dish);

  if (unknown && userAllergens.size > 0) {
    reasons.push({
      code: "UNKNOWN_ALLERGEN_METADATA",
      message: `"${dish.name}" has missing allergen metadata and cannot be served safely`,
    });
  } else {
    const conflicts = dishAllergens.filter((a) => userAllergens.has(a));
    if (conflicts.length > 0) {
      reasons.push({
        code: "ALLERGEN_BLOCKED",
        message: `"${dish.name}" contains blocked allergen(s): ${conflicts.join(", ")}`,
      });
    }
  }

  const dietRes = checkDishDiet(profile.diet, dish);
  if (!dietRes.ok && dietRes.reason) {
    reasons.push({
      code: "DIET_VIOLATION",
      message: dietRes.reason,
    });
  }

  return { safe: reasons.length === 0, reasons };
}

export function evaluatePolicy(
  profile: UserProfile,
  restaurant: Restaurant,
  items: CartItemWithDish[]
): SafetyReceipt {
  const blockedReasons: SafetyReceipt["blockedReasons"] = [];

  if (items.length === 0) {
    blockedReasons.push({
      code: "EMPTY_CART",
      message: "Cart is empty.",
    });
  }

  if (!restaurant.isOpen) {
    blockedReasons.push({
      code: "RESTAURANT_CLOSED",
      message: `${restaurant.name} is currently closed and cannot accept orders.`,
    });
  }

  if (restaurant.city.toLowerCase() !== profile.city.toLowerCase()) {
    blockedReasons.push({
      code: "CITY_MISMATCH",
      message: `${restaurant.name} is in ${restaurant.city}, but your delivery address is in ${profile.city}.`,
    });
  }

  let allergenFailed = false;
  let dietFailed = false;

  for (const item of items) {
    const dishCheck = checkDishSafety(profile, item.dish);
    for (const r of dishCheck.reasons) {
      if (r.code === "ALLERGEN_BLOCKED" || r.code === "UNKNOWN_ALLERGEN_METADATA") {
        allergenFailed = true;
      }
      if (r.code === "DIET_VIOLATION") {
        dietFailed = true;
      }
      blockedReasons.push({
        code: r.code,
        message: r.message,
        dishId: item.dish.id,
        dishName: item.dish.name,
      });
    }
  }

  const subtotalInr = items.reduce((sum, item) => sum + item.dish.price * item.quantity, 0);
  const deliveryFeeInr = computeDeliveryFee(subtotalInr);
  const totalInr = subtotalInr + deliveryFeeInr;
  const maxPrepMinutes = items.reduce((max, item) => Math.max(max, item.dish.prepMinutes), 15);
  const eta = computeEtaBreakdown(profile.lat, profile.lng, restaurant.lat, restaurant.lng, maxPrepMinutes);

  const overProfileBudget = profile.defaultBudgetInr > 0 && totalInr > profile.defaultBudgetInr;
  const highValueRequired = totalInr > HIGH_VALUE_THRESHOLD_INR;

  const allergenCheck = allergenFailed
    ? { status: "FAIL" as const, reason: "Cart contains dish with user allergen or unknown allergen metadata" }
    : {
        status: "PASS" as const,
        reason:
          profile.allergens.length > 0
            ? `Verified free of ${profile.allergens.join(", ")}`
            : "No user allergens configured",
      };

  const dietCheck = dietFailed
    ? { status: "FAIL" as const, reason: `Cart violates ${profile.diet} dietary profile` }
    : { status: "PASS" as const, reason: `All dishes comply with ${profile.diet} diet` };

  const openCheck = !restaurant.isOpen
    ? { status: "FAIL" as const, reason: `${restaurant.name} is closed (${restaurant.openHours})` }
    : { status: "PASS" as const, reason: `${restaurant.name} is open (${restaurant.openHours})` };

  const cityCheck =
    restaurant.city.toLowerCase() !== profile.city.toLowerCase()
      ? { status: "FAIL" as const, reason: `City mismatch: ${restaurant.city} vs ${profile.city}` }
      : { status: "PASS" as const, reason: `Deliverable in ${profile.city} (${eta.distanceKm} km)` };

  const budgetCheck = overProfileBudget
    ? {
        status: "WARN" as const,
        reason: `Total ₹${totalInr} exceeds default budget of ₹${profile.defaultBudgetInr}`,
      }
    : {
        status: "PASS" as const,
        reason: `Within default budget (₹${totalInr} / ₹${profile.defaultBudgetInr})`,
      };

  return {
    allowed: blockedReasons.length === 0,
    allergenCheck,
    dietCheck,
    openCheck,
    cityCheck,
    budgetCheck,
    highValueGate: {
      required: highValueRequired,
      thresholdInr: HIGH_VALUE_THRESHOLD_INR,
      totalInr,
      reason: highValueRequired
        ? `Order total ₹${totalInr} exceeds ₹${HIGH_VALUE_THRESHOLD_INR}; explicit double confirmation required.`
        : `Under ₹${HIGH_VALUE_THRESHOLD_INR} high-value threshold.`,
    },
    eta,
    subtotalInr,
    deliveryFeeInr,
    totalInr,
    blockedReasons,
  };
}

export function mergeGroupProfiles(
  profiles: Array<Pick<UserProfile, "diet" | "allergens">>
): Pick<UserProfile, "diet" | "allergens"> {
  if (profiles.length === 0) {
    return { diet: "nonveg", allergens: [] };
  }
  let strictestDiet: DietType = "nonveg";
  const allergenSet = new Set<string>();

  for (const p of profiles) {
    if (DIET_RANK[p.diet] < DIET_RANK[strictestDiet]) {
      strictestDiet = p.diet;
    }
    for (const a of p.allergens) {
      allergenSet.add(normalizeAllergen(a));
    }
  }
  return { diet: strictestDiet, allergens: [...allergenSet] };
}
