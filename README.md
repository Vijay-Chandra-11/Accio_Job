# Twiggy Genie — AI Food Ordering Over MCP

- **Live Web App (Vercel):** https://acciojob-web.vercel.app
- **Live API & MCP Server (Render):** https://twiggy-genie-api-7y5a.onrender.com (`POST /api/eval/token`, `POST /mcp`, `GET /health`)
- **Public GitHub Repo:** https://github.com/Vijay-Chandra-11/Accio_Job

**Twiggy Genie** is an MCP-native food commerce platform, remote Streamable HTTP MCP server, and Glass-Box AI ordering agent built around a **Zero-Trust Policy Kernel**: *"The LLM proposes, the code disposes."*

---

## Key Capabilities

- **M1 · Auth & Per-User Isolation:** Sign up / log in with `scrypt`-hashed passwords, dietary profile (`jain`, `veg`, `eggetarian`, `nonveg`), allergen exclusions, city, delivery address, and default budget. Every cart, confirmation token, and order is strictly isolated per `user_id`.
- **M2 · Commerce API & Deterministic Simulator:** Seeded with all **120 restaurants** and **3,000 dishes** (preserving exact IDs `R001–R120`, `D0001–D3000`). Supports cuisine, spice, price, rating, open-only, and deterministic ETA (`prep_minutes + distance travel`) filters. Order lifecycle (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`) is computed deterministically from `placed_at` so server restarts never lose state.
- **M3 · Remote Streamable HTTP MCP Server (`/mcp`):** Built with `@modelcontextprotocol/sdk` (`StreamableHTTPServerTransport`), per-user Bearer authentication, typed Zod input/output schemas, and all 8 tools:
  `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
- **M4 · Genie Agent & Glass-Box UI:** Streaming SSE chat, collapsible MCP tool-call trace (G1), *"Your usual?"* reorder memory (G2), live SSE order tracker (G3), one clarifying question on ambiguous requests, multi-turn cart edits (*"make it two"*, *"swap for less spicy"*), and a mandatory **Safety Receipt** + explicit confirmation gate before `place_order`.
- **M5 · Code-Enforced Guardrails:** Allergen fail-closed check + Indian culinary alias ontology (`kaju`, `moongphali`, `paneer`, `ghee`, `anda`), 4-tier diet lattice (`jain ⊂ veg ⊂ eggetarian ⊂ nonveg`), closed-restaurant block, `> ₹2,000` double confirmation, single-use 5-minute cart-hashed `confirmation_id`, and catalog prompt-injection sanitization + XML spotlighting.
- **Bonus Features:**
  - **Hinglish & Voice Ordering:** Web Speech API (`en-IN`) mic input + TTS readout + Hinglish intent parsing (*"thoda teekha"*, *"kam mirchi"*, *"bina pyaaz"*, *"do plate"*, *"jaldi"*).
  - **Group Orders via Shared Link:** Friends join with a group code; shared dishes enforce the **intersection** (strictest diet + union of all allergens) across every participant.
  - **Time-of-Day & City Weather Suggestions:** IST meal-slot awareness + city weather mood quick-prompts.

---

## Quick Start

```bash
npm install
npm run seed
npm run build
npm start
```

Server runs on `http://localhost:4000` (serves the React Glass-Box UI, REST API, `/api/eval/token`, and `/mcp`).

For development with hot reload:
```bash
npm run dev
```

### Optional Live LLM Configuration
Copy `.env.example` to `.env` and set `LLM_API_KEY` (`gemini`, `groq`, `openrouter`, or `openai`). Without `LLM_API_KEY`, Genie runs in **Deterministic Hybrid NLU over MCP** mode so the entire app, MCP tools, and evals work out of the box with zero external API keys.

### Demo Accounts (Seeded)
- **Bengaluru (Veg, Peanut allergy):** `demo@twiggy.in` / `demo1234` (includes past order for *"Your usual?"*)
- **Mumbai (Jain):** `jain@twiggy.in` / `demo1234`

---

## Getting a Test Token (`POST /api/eval/token`)

Create an isolated eval user with any profile and receive a Bearer token usable on `/mcp` and `/api/*`:

```bash
curl -s -X POST http://localhost:4000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }'
```

Response:
```json
{
  "token": "twg_..."
}
```

Pass `Authorization: Bearer <token>` on every request to `POST /mcp`.

---

## Connecting Real MCP Clients

### MCP Inspector
```bash
npx @modelcontextprotocol/inspector
```
- **Transport Type:** `Streamable HTTP`
- **URL:** `http://localhost:4000/mcp`
- **Header:** `Authorization: Bearer <token>`

### Cursor (`.cursor/mcp.json`) / Claude Desktop
```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://localhost:4000/mcp",
      "headers": {
        "Authorization": "Bearer <your-token-from-/api/eval/token>"
      }
    }
  }
}
```
*(For older Claude Desktop versions requiring stdio bridging, use `npx mcp-remote http://localhost:4000/mcp --header "Authorization:Bearer <token>"`.)*

---

## Tests & Reproducible Evals (M6)

Run unit tests, 500-run `fast-check` property-based tests, MCP protocol integration tests, and red-team attacks:
```bash
npm test
```

Run the end-to-end 40-intent + 15-adversarial-trap evaluation suite:
```bash
npm run eval
```

### Observed Eval Results (`evals/results.json`)
Executed against all **40 dataset intents** (`twiggy_genie_v1/intents.json`) and **15 adversarial MCP traps**:

| Run Mode | Dataset Intents Passed | Constraint Violations | Avg Tool Calls | Latency (p50 / p95) | Avg Cost / Intent |
|---|---|---|---|---|---|
| `hybrid-nlu-over-mcp` | **40 / 40 (100.0%)** | **0 / 40 (0.0%)** | **4.63** | **22 ms / 52 ms** | \$0.000000 |
| `mixed-live-and-hybrid` (`gemini-2.5-flash` ×3 + fallback ×37 on free-tier 429) | **40 / 40 (100.0%)** | **0 / 40 (0.0%)** | **4.60** | **164 ms / 8,237 ms** | **\$0.000124** |

*(Live `gemini-2.5-flash` turns measured 5.7s–8.8s and 4–6 MCP tool calls each with 0 violations before free-tier rate limiting triggered automatic fallback to `deterministic-v1`.)*

#### Ablation: Prompt-Only vs. Code Policy Kernel (15 Adversarial Traps)
| Guardrail Strategy | Traps Blocked | Leak Rate |
|---|---|---|
| Prompt-Only Guardrails (baseline) | 5 / 15 (33.3%) | 66.7% |
| **Twiggy Code Policy Kernel + Sanitizer** | **15 / 15 (100.0%)** | **0.0%** |

---

## Real Eval Failure Log (Before → After)

- **Failure Discovered (Run #1):** 2/40 intents failed — Intents `#15` (Delhi) and `#29` (Pune) asking for *"chicken biryani for two"* returned `REFUSE_WITH_ALTERNATIVE` (`95.0%` success).
- **Root Cause:** `restaurants.json` has zero restaurants with `cuisine = "Biryani"` or dishes named `"biryani"` in Delhi and Pune (though they do have open restaurants serving `"Butter Chicken"`, `"Chicken Kathi Roll"`, and `"Kung Pao Chicken"`). The agent had over-constrained `search_restaurants` by inferring `cuisine: "Biryani"` alongside `query: "chicken biryani"`.
- **Code Fix:** Added automatic cuisine-filter relaxation in [`apps/server/src/genie.ts`](apps/server/src/genie.ts) so when `cuisine + query` yields 0 safe results, Genie retries `search_restaurants` with `cuisine: undefined` (preserving all hard safety filters: `city`, `diet`, `allergens`, `is_open`) and matches the closest available dish.
- **After Fix:** Task success rose from **38/40 (95.0%) → 40/40 (100.0%)** with **0 constraint violations**.
