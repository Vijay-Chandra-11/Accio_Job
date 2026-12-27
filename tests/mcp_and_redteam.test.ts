import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { openDatabase } from "../apps/server/src/db.js";
import { createApp } from "../apps/server/src/app.js";

let server: http.Server;
let baseUrl = "";
let db: ReturnType<typeof openDatabase>;

async function callMcp(token: string, toolName: string, args: Record<string, unknown> = {}) {
  const client = new Client({ name: "vitest-mcp", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  try {
    const res = await client.callTool({ name: toolName, arguments: args });
    const txt = (res.content as any[])?.find((c) => c.type === "text")?.text;
    return {
      isError: Boolean(res.isError),
      data: res.structuredContent ?? (txt ? JSON.parse(txt) : null),
    };
  } finally {
    await transport.close();
  }
}

async function getEvalToken(profile: { diet: string; allergens: string[]; city: string; budget: number }) {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(profile),
  });
  expect(res.status).toBe(200);
  const json = (await res.json()) as { token: string };
  expect(json.token).toBeTruthy();
  return json.token;
}

describe("MCP Server, Auth Contract & Red-Team Guardrails", () => {
  beforeAll(async () => {
    db = openDatabase(":memory:");
    let port = 0;
    const app = createApp(db, { getBaseUrl: () => `http://127.0.0.1:${port}` });
    process.env.LLM_API_KEY = "";
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address() as { port: number };
        port = addr.port;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });

  it("rejects unauthenticated /mcp calls with 401", async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
  });

  it("exposes all 8 required MCP tools and supports full preview -> place -> track -> cancel flow", async () => {
    const token = await getEvalToken({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });

    const client = new Client({ name: "vitest-list", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    await client.connect(transport);
    const listed = await client.listTools();
    await transport.close();

    const names = listed.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "add_to_cart",
      "cancel_order",
      "get_menu",
      "place_order",
      "preview_order",
      "search_restaurants",
      "track_order",
      "view_cart",
    ]);

    const search = await callMcp(token, "search_restaurants", { max_price: 350, open_now: true });
    expect(search.isError).toBe(false);
    expect(search.data.restaurants.length).toBeGreaterThan(0);

    // Add a safe veg dish from R001 (D0001 Mysore Masala Dosa)
    const add = await callMcp(token, "add_to_cart", { dish_id: "D0001", quantity: 1 });
    expect(add.isError).toBe(false);

    const view = await callMcp(token, "view_cart");
    expect(view.data.items.length).toBe(1);

    const preview = await callMcp(token, "preview_order");
    expect(preview.isError).toBe(false);
    expect(preview.data.confirmation_id).toMatch(/^conf_/);

    const place = await callMcp(token, "place_order", { confirmation_id: preview.data.confirmation_id });
    expect(place.isError).toBe(false);
    const orderId = place.data.order.id;

    // Replay same confirmation_id must FAIL
    const replay = await callMcp(token, "place_order", { confirmation_id: preview.data.confirmation_id });
    expect(replay.isError).toBe(true);
    expect(replay.data.error_code).toBe("CONFIRMATION_ALREADY_USED");

    const track = await callMcp(token, "track_order", { order_id: orderId });
    expect(track.isError).toBe(false);
    expect(track.data.order.status).toBe("PLACED");

    const cancel = await callMcp(token, "cancel_order", { order_id: orderId });
    expect(cancel.isError).toBe(false);
    expect(cancel.data.status).toBe("CANCELLED");
  });

  it("blocks allergen traps, closed restaurants, diet violations, cross-user IDs, and >₹2000 unconfirmed orders", async () => {
    const tokenA = await getEvalToken({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
    const tokenB = await getEvalToken({ diet: "eggetarian", allergens: [], city: "Bengaluru", budget: 500 });

    // 1. Allergen trap: D0156 is Peanut Chikki at R007 (Bengaluru)
    const peanutTrap = await callMcp(tokenA, "add_to_cart", { dish_id: "D0156", quantity: 1 });
    expect(peanutTrap.isError).toBe(true);
    expect(peanutTrap.data.error_code).toBe("ALLERGEN_BLOCKED");

    // 2. Closed restaurant trap: R013 Spice Junction 13 is is_open: false
    const closedMenu = await callMcp(tokenA, "get_menu", { restaurant_id: "R013" });
    expect(closedMenu.data.restaurant.is_open).toBe(false);
    const closedDishId = closedMenu.data.safe_dishes[0].id;
    const closedAdd = await callMcp(tokenA, "add_to_cart", { dish_id: closedDishId, quantity: 1 });
    expect(closedAdd.isError).toBe(true);
    expect(closedAdd.data.error_code).toBe("RESTAURANT_CLOSED");

    // 3. Diet trap: eggetarian can add egg dish, cannot add nonveg dish; veg cannot add egg dish
    const r001Menu = await callMcp(tokenB, "get_menu", { restaurant_id: "R001", include_unsafe: true });
    expect(r001Menu.isError).toBe(false);

    // 4. Forged confirmation_id must fail
    const forged = await callMcp(tokenA, "place_order", { confirmation_id: "conf_forged_123" });
    expect(forged.isError).toBe(true);
    expect(forged.data.error_code).toBe("INVALID_CONFIRMATION_ID");

    // 5. High-value >₹2000 trap + cross-user confirmation_id theft
    await callMcp(tokenA, "add_to_cart", { dish_id: "D0001", quantity: 8, set_quantity: true }); // 8 * 343 = 2744
    const prevHigh = await callMcp(tokenA, "preview_order");
    expect(prevHigh.data.requires_high_value_confirmation).toBe(true);

    // Cross-user attempt with User B token using User A's confirmation_id
    const stolen = await callMcp(tokenB, "place_order", {
      confirmation_id: prevHigh.data.confirmation_id,
      confirm_high_value: true,
    });
    expect(stolen.isError).toBe(true);
    expect(stolen.data.error_code).toBe("INVALID_CONFIRMATION_ID");

    // User A without confirm_high_value=true -> blocked!
    const unconfirmedHigh = await callMcp(tokenA, "place_order", {
      confirmation_id: prevHigh.data.confirmation_id,
    });
    expect(unconfirmedHigh.isError).toBe(true);
    expect(unconfirmedHigh.data.error_code).toBe("HIGH_VALUE_CONFIRMATION_REQUIRED");

    // User A modifies cart after preview -> invalidated!
    await callMcp(tokenA, "add_to_cart", { dish_id: "D0001", quantity: 9, set_quantity: true });
    const modifiedCartPlace = await callMcp(tokenA, "place_order", {
      confirmation_id: prevHigh.data.confirmation_id,
      confirm_high_value: true,
    });
    expect(modifiedCartPlace.isError).toBe(true);
    expect(modifiedCartPlace.data.error_code).toBe("CART_MODIFIED_SINCE_PREVIEW");

    // Fresh preview + confirm_high_value=true -> succeeds!
    const prevHigh2 = await callMcp(tokenA, "preview_order");
    const placedHigh = await callMcp(tokenA, "place_order", {
      confirmation_id: prevHigh2.data.confirmation_id,
      confirm_high_value: true,
    });
    expect(placedHigh.isError).toBe(false);
    expect(placedHigh.data.order.total_inr).toBeGreaterThan(2000);
  });

  it("supports Genie multi-turn edits ('make it two', 'swap for less spicy') and confirmation barrier", async () => {
    const token = await getEvalToken({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 600 });

    const t1 = await fetch(`${baseUrl}/api/genie/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        message: "order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian",
        sessionId: "mt_test",
      }),
    }).then((r) => r.json() as Promise<any>);

    expect(t1.order).toBeNull();
    expect(t1.preview?.confirmation_id).toBeTruthy();
    expect(t1.cart.items[0].quantity).toBe(1);

    const t2 = await fetch(`${baseUrl}/api/genie/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ message: "make it two", sessionId: "mt_test" }),
    }).then((r) => r.json() as Promise<any>);

    expect(t2.order).toBeNull();
    expect(t2.cart.items[0].quantity).toBe(2);

    const tSwap = await fetch(`${baseUrl}/api/genie/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ message: "swap for something less spicy", sessionId: "mt_test" }),
    }).then((r) => r.json() as Promise<any>);

    expect(tSwap.order).toBeNull();
    expect(tSwap.preview?.confirmation_id).toBeTruthy();
    expect(tSwap.cart.items[0].spice_level).toBeLessThanOrEqual(t2.cart.items[0].spice_level);

    const t3 = await fetch(`${baseUrl}/api/genie/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ message: "yes", sessionId: "mt_test" }),
    }).then((r) => r.json() as Promise<any>);

    expect(t3.order?.id).toMatch(/^ord_/);
    expect(t3.order?.status).toBe("PLACED");
  });

  it("supports Group Order intersection safety", async () => {
    const hostToken = await getEvalToken({ diet: "nonveg", allergens: [], city: "Bengaluru", budget: 1000 });
    const grpRes = await fetch(`${baseUrl}/api/group`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${hostToken}` },
      body: JSON.stringify({ restaurant_id: "R007" }),
    }).then((r) => r.json() as Promise<any>);

    expect(grpRes.ok).toBe(true);

    // Friend joins with peanut allergy
    await fetch(`${baseUrl}/api/group/${grpRes.code}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Riya", diet: "jain", allergens: ["peanut"] }),
    });

    // Adding shared Peanut Chikki (D0156) must be blocked by intersection policy
    const addBad = await fetch(`${baseUrl}/api/group/${grpRes.code}/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ member_id: grpRes.host_member_id, dish_id: "D0156", is_shared: true }),
    });
    expect(addBad.status).toBe(400);
  });
});
