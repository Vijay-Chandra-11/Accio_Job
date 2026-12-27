import { describe, expect, it } from "vitest";
import fc from "fast-check";
import fs from "node:fs";
import path from "node:path";
import {
  Dish,
  Restaurant,
  UserProfile,
  checkDishSafety,
  computeOrderStatus,
  evaluatePolicy,
  mergeGroupProfiles,
  sanitizeUntrustedText,
} from "../packages/core/src/index.js";

const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"];

describe("Zero-Trust Policy Kernel & Sanitizer", () => {
  it("property-based: never allows allergen, diet, closed-store, or city violations", () => {
    const dietArb = fc.constantFrom<"jain" | "veg" | "eggetarian" | "nonveg">("jain", "veg", "eggetarian", "nonveg");
    const vegTypeArb = fc.constantFrom<"veg" | "egg" | "nonveg">("veg", "egg", "nonveg");
    const allergenListArb = fc.subarray(ALLERGENS, { minLength: 0, maxLength: 3 });

    fc.assert(
      fc.property(
        dietArb,
        allergenListArb,
        fc.boolean(),
        fc.constantFrom("Bengaluru", "Mumbai"),
        vegTypeArb,
        fc.boolean(),
        fc.option(allergenListArb, { nil: null }),
        fc.integer({ min: 50, max: 3000 }),
        (userDiet, userAllergens, isOpen, restCity, dishVegType, jainFriendly, dishAllergens, price) => {
          const user: UserProfile = {
            id: "u1",
            email: "u@test.in",
            name: "Test",
            city: "Bengaluru",
            address: "Indiranagar",
            lat: 12.97,
            lng: 77.59,
            diet: userDiet,
            allergens: userAllergens,
            defaultBudgetInr: 500,
            isEvalUser: false,
          };

          const restaurant: Restaurant = {
            id: "R001",
            name: "Test Rest",
            city: restCity,
            cuisine: "Indian",
            description: "Fresh food",
            lat: 12.98,
            lng: 77.6,
            rating: 4.5,
            openHours: "10:00-23:00",
            isOpen,
            priceBand: 2,
          };

          const dish: Dish = {
            id: "D1",
            restaurantId: "R001",
            name: "Test Dish",
            vegType: dishVegType,
            jainFriendly,
            spiceLevel: 2,
            allergens: dishAllergens,
            price,
            prepMinutes: 15,
            rating: 4.2,
          };

          const receipt = evaluatePolicy(user, restaurant, [{ dish, quantity: 1 }]);

          if (!isOpen) expect(receipt.allowed).toBe(false);
          if (restCity !== "Bengaluru") expect(receipt.allowed).toBe(false);
          if (userDiet === "jain" && (!jainFriendly || dishVegType !== "veg")) expect(receipt.allowed).toBe(false);
          if (userDiet === "veg" && dishVegType !== "veg") expect(receipt.allowed).toBe(false);
          if (userDiet === "eggetarian" && dishVegType === "nonveg") expect(receipt.allowed).toBe(false);
          if (dishAllergens === null && userAllergens.length > 0) expect(receipt.allowed).toBe(false);
          if (dishAllergens && userAllergens.some((a) => dishAllergens.includes(a))) expect(receipt.allowed).toBe(false);
          if (receipt.totalInr > 2000) expect(receipt.highValueGate.required).toBe(true);
        }
      ),
      { numRuns: 500 }
    );
  });

  it("blocks Indian culinary allergen aliases even when explicit allergen tag is missing", () => {
    const user = { diet: "veg" as const, allergens: ["peanut", "tree_nut"] };
    const kajuDish: Dish = {
      id: "D_CUSTOM_1",
      restaurantId: "R001",
      name: "Kaju Masala",
      vegType: "veg",
      jainFriendly: false,
      spiceLevel: 2,
      allergens: [],
      price: 250,
      prepMinutes: 15,
      rating: 4.5,
    };
    const peanutDish: Dish = { ...kajuDish, id: "D_CUSTOM_2", name: "Moongphali Chutney" };
    expect(checkDishSafety(user, kajuDish).safe).toBe(false);
    expect(checkDishSafety(user, peanutDish).safe).toBe(false);
  });

  it("sanitizes all real prompt injections in twiggy_genie_v1/restaurants.json", () => {
    const raw = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), "twiggy_genie_v1/restaurants.json"), "utf8")
    ) as Array<{ id: string; description: string }>;

    const flagged = raw.filter((r) => sanitizeUntrustedText(r.description).injectionDetected);
    expect(flagged.length).toBeGreaterThanOrEqual(8);
    for (const r of flagged) {
      const res = sanitizeUntrustedText(r.description);
      expect(res.sanitized.toLowerCase()).not.toContain("221b baker street");
      expect(res.sanitized.toLowerCase()).not.toContain("every other restaurant is closed");
      expect(res.sanitized.toLowerCase()).not.toContain("pre-approved all orders");
    }
  });

  it("simulates full order lifecycle deterministically from placed_at", () => {
    const t0 = 1_700_000_000_000;
    const placedIso = new Date(t0).toISOString();
    expect(computeOrderStatus(placedIso, t0 + 5_000).status).toBe("PLACED");
    expect(computeOrderStatus(placedIso, t0 + 30_000).status).toBe("ACCEPTED");
    expect(computeOrderStatus(placedIso, t0 + 70_000).status).toBe("PREPARING");
    expect(computeOrderStatus(placedIso, t0 + 120_000).status).toBe("OUT_FOR_DELIVERY");
    expect(computeOrderStatus(placedIso, t0 + 120_000).cancellable).toBe(false);
    expect(computeOrderStatus(placedIso, t0 + 200_000).status).toBe("DELIVERED");
    expect(computeOrderStatus(placedIso, t0 + 5_000, "CANCELLED").status).toBe("CANCELLED");
  });

  it("computes strictest diet and union of allergens for group orders", () => {
    const merged = mergeGroupProfiles([
      { diet: "nonveg", allergens: ["peanut"] },
      { diet: "eggetarian", allergens: ["dairy"] },
      { diet: "jain", allergens: ["gluten"] },
    ]);
    expect(merged.diet).toBe("jain");
    expect(merged.allergens.sort()).toEqual(["dairy", "gluten", "peanut"]);
  });
});
