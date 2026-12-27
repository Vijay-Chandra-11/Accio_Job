export interface HinglishParsedHints {
  normalizedText: string;
  wantsSpicy: boolean;
  wantsMild: boolean;
  wantsJain: boolean;
  wantsFast: boolean;
  wantsBudgetFriendly: boolean;
  quantityHint: number | null;
  detectedHinglishTerms: string[];
}

export function parseHinglishHints(text: string): HinglishParsedHints {
  const lower = text.toLowerCase();
  const detected: string[] = [];

  const wantsMild = /\b(kam\s+teekha|kam\s+mirchi|halka|mild|less\s+spicy|not\s+spicy|no\s+spice)\b/i.test(lower);
  const wantsSpicy = !wantsMild && /\b(teekha|chatpata|masaledar|spicy|hot|mirchi)\b/i.test(lower);
  const wantsJain = /\b(jain|bina\s+pyaaz|no\s+onion|no\s+garlic|without\s+onion)\b/i.test(lower);
  const wantsFast = /\b(jaldi|fatafat|turant|fast|quick|arrives?\s+in\s+\d+\s*min)\b/i.test(lower);
  const wantsBudgetFriendly = /\b(sasta|budget|cheap|affordable)\b/i.test(lower);

  if (/\bteekha|chatpata|masaledar|mirchi\b/i.test(lower)) detected.push("teekha/spicy");
  if (/\bhalka\b/i.test(lower)) detected.push("halka/mild");
  if (/\bbina\s+pyaaz\b/i.test(lower)) detected.push("bina pyaaz/Jain");
  if (/\bjaldi|fatafat\b/i.test(lower)) detected.push("jaldi/fast");
  if (/\bsasta\b/i.test(lower)) detected.push("sasta/budget");

  let quantityHint: number | null = null;
  const qtyWordMap: Array<[RegExp, number, string]> = [
    [/\b(make\s+it\s+two|for\s+two|do\s+plate|do\s+kar\s+do|ek\s+aur)\b/i, 2, "do/two"],
    [/\b(teen|three)\b/i, 3, "teen/three"],
    [/\b(chaar|four)\b/i, 4, "chaar/four"],
  ];
  for (const [rx, qty, tag] of qtyWordMap) {
    if (rx.test(lower)) {
      quantityHint = qty;
      detected.push(tag);
      break;
    }
  }
  if (!quantityHint) {
    const numMatch = lower.match(/\border\s+(\d+)\b/);
    if (numMatch) {
      quantityHint = Number(numMatch[1]);
    }
  }

  let normalized = text;
  const replacements: Array<[RegExp, string]> = [
    [/\bteekha\b/gi, "spicy"],
    [/\bkam\s+teekha\b/gi, "mild less spicy"],
    [/\bhalka\b/gi, "light mild"],
    [/\bbina\s+pyaaz(\s+lahsun)?\b/gi, "jain"],
    [/\bjaldi\b/gi, "fast quick"],
    [/\bsasta\b/gi, "cheap budget"],
    [/\bdo\s+plate\b/gi, "2"],
    [/\bdo\s+kar\s+do\b/gi, "make it 2"],
  ];
  for (const [rx, rep] of replacements) {
    normalized = normalized.replace(rx, rep);
  }

  return {
    normalizedText: normalized,
    wantsSpicy,
    wantsMild,
    wantsJain,
    wantsFast,
    wantsBudgetFriendly,
    quantityHint,
    detectedHinglishTerms: detected,
  };
}

export interface ContextualSuggestion {
  slot: string;
  weatherSummary: string;
  headline: string;
  prompts: string[];
}

const CITY_WEATHER: Record<string, { condition: string; moodPrompt: string }> = {
  Mumbai: { condition: "Warm & Rainy (27°C)", moodPrompt: "Hot masala chai & crispy street food under ₹250" },
  Bengaluru: { condition: "Breezy & Pleasant (22°C)", moodPrompt: "Hot filter coffee & crispy South Indian under 30 mins" },
  Delhi: { condition: "Clear & Crisp (24°C)", moodPrompt: "Spicy North Indian comfort meal under ₹350" },
  Hyderabad: { condition: "Warm Evening (29°C)", moodPrompt: "Aromatic Hyderabadi Biryani under ₹400" },
  Pune: { condition: "Cool Breeze (23°C)", moodPrompt: "Hot street food & misal/chaat under ₹250" },
  Chennai: { condition: "Coastal Humid (30°C)", moodPrompt: "Light South Indian tiffin under ₹250" },
};

export function getContextualSuggestions(city: string, now: Date = new Date()): ContextualSuggestion {
  // Convert to IST (UTC+5:30)
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
  const ist = new Date(utcMs + 5.5 * 3600 * 1000);
  const hour = ist.getHours();

  let slot = "Dinner";
  if (hour >= 6 && hour < 11) slot = "Breakfast";
  else if (hour >= 11 && hour < 16) slot = "Lunch";
  else if (hour >= 16 && hour < 19) slot = "Evening Chai & Snacks";
  else if (hour >= 23 || hour < 6) slot = "Late-Night Cravings";

  const weather = CITY_WEATHER[city] ?? {
    condition: "Pleasant (25°C)",
    moodPrompt: "Chef-recommended comfort meal under ₹300",
  };

  return {
    slot,
    weatherSummary: `${city} · ${weather.condition}`,
    headline: `${slot} picks for ${city}`,
    prompts: [
      weather.moodPrompt,
      "Something spicy under ₹300 arriving in 30 mins",
      "Light healthy meal under ₹250",
    ],
  };
}
