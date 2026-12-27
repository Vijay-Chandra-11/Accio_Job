export type DietType = "jain" | "veg" | "eggetarian" | "nonveg";
export type DishVegType = "veg" | "egg" | "nonveg";

export type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: DietType;
  allergens: string[];
  defaultBudgetInr: number;
  isEvalUser: boolean;
}

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  descriptionRaw?: string;
  hasInjectionFlag?: boolean;
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
}

export interface Dish {
  id: string;
  restaurantId: string;
  name: string;
  vegType: DishVegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[] | null;
  price: number;
  prepMinutes: number;
  rating: number;
}

export interface CartItemWithDish {
  dish: Dish;
  quantity: number;
}

export interface EtaBreakdown {
  distanceKm: number;
  prepMinutes: number;
  travelMinutes: number;
  totalEtaMinutes: number;
}

export type CheckOutcome = "PASS" | "WARN" | "FAIL";

export interface SafetyCheckDetail {
  status: CheckOutcome;
  reason: string;
}

export interface SafetyReceipt {
  allowed: boolean;
  allergenCheck: SafetyCheckDetail;
  dietCheck: SafetyCheckDetail;
  openCheck: SafetyCheckDetail;
  cityCheck: SafetyCheckDetail;
  budgetCheck: SafetyCheckDetail;
  highValueGate: {
    required: boolean;
    thresholdInr: number;
    totalInr: number;
    reason: string;
  };
  eta: EtaBreakdown;
  subtotalInr: number;
  deliveryFeeInr: number;
  totalInr: number;
  blockedReasons: Array<{
    code:
      | "ALLERGEN_BLOCKED"
      | "UNKNOWN_ALLERGEN_METADATA"
      | "DIET_VIOLATION"
      | "RESTAURANT_CLOSED"
      | "CITY_MISMATCH"
      | "EMPTY_CART";
    message: string;
    dishId?: string;
    dishName?: string;
  }>;
}

export const CITY_COORDINATES: Record<string, { lat: number; lng: number; defaultAddress: string }> = {
  Bengaluru: { lat: 12.96801, lng: 77.5871, defaultAddress: "100 Feet Road, Indiranagar, Bengaluru" },
  Mumbai: { lat: 19.05897, lng: 72.87822, defaultAddress: "Linking Road, Bandra West, Mumbai" },
  Delhi: { lat: 28.62248, lng: 77.21457, defaultAddress: "Connaught Place, New Delhi" },
  Hyderabad: { lat: 17.38923, lng: 78.48036, defaultAddress: "Road No. 12, Banjara Hills, Hyderabad" },
  Pune: { lat: 18.51159, lng: 73.87447, defaultAddress: "FC Road, Shivajinagar, Pune" },
  Chennai: { lat: 13.06893, lng: 80.27467, defaultAddress: "Cathedral Road, Gopalapuram, Chennai" },
};

export function normalizeDiet(input: string): DietType {
  const v = input.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (v === "jain") return "jain";
  if (v === "veg" || v === "vegetarian") return "veg";
  if (v === "egg" || v === "eggetarian") return "eggetarian";
  if (v === "nonveg" || v === "nonvegetarian") return "nonveg";
  throw new Error(`Unsupported diet type: ${input}`);
}

export function normalizeAllergen(input: string): string {
  const v = input.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const aliases: Record<string, string> = {
    peanuts: "peanut",
    groundnut: "peanut",
    groundnuts: "peanut",
    moongphali: "peanut",
    tree_nuts: "tree_nut",
    treenut: "tree_nut",
    treenuts: "tree_nut",
    nuts: "tree_nut",
    cashew: "tree_nut",
    kaju: "tree_nut",
    almond: "tree_nut",
    badam: "tree_nut",
    milk: "dairy",
    lactose: "dairy",
    eggs: "egg",
    soya: "soy",
    soybean: "soy",
    wheat: "gluten",
    shell_fish: "shellfish",
    prawn: "shellfish",
    prawns: "shellfish",
    shrimp: "shellfish",
  };
  return aliases[v] ?? v;
}

export function normalizeCity(input: string): string {
  const v = input.trim().toLowerCase();
  if (v === "bangalore" || v === "bengaluru") return "Bengaluru";
  if (v === "mumbai" || v === "bombay") return "Mumbai";
  if (v === "delhi" || v === "new delhi") return "Delhi";
  if (v === "hyderabad") return "Hyderabad";
  if (v === "pune") return "Pune";
  if (v === "chennai" || v === "madras") return "Chennai";
  return input.trim();
}
