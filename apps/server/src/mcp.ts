import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Request, Response } from "express";
import { z } from "zod";
import type { UserProfile } from "@twiggy/core";
import type { DbInstance } from "./db.js";
import { resolveBearerUser } from "./auth.js";
import {
  addToCart,
  cancelOrder,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  viewCart,
} from "./commerce.js";

function toMcpSuccess(payload: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function toMcpError(payload: Record<string, unknown>) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
  };
}

export function createTwiggyMcpServer(db: DbInstance, user: UserProfile): McpServer {
  const server = new McpServer(
    {
      name: "twiggy-genie-mcp",
      version: "1.0.0",
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  // 1. search_restaurants
  server.registerTool(
    "search_restaurants",
    {
      title: "Search Restaurants & Safe Dishes",
      description:
        "Search restaurants in the authenticated user's city. Automatically filters dishes by the user's diet and allergen profile, calculates delivery ETA (prep + distance travel), and returns sanitized metadata.",
      inputSchema: {
        query: z.string().optional().describe("Dish name, restaurant name, or keyword (e.g., 'biryani', 'paneer', 'dosa')"),
        cuisine: z.string().optional().describe("Cuisine filter (e.g., 'South Indian', 'North Indian', 'Biryani', 'Chinese', 'Desserts', 'Healthy', 'Street Food', 'Seafood')"),
        max_price: z.number().positive().optional().describe("Maximum dish price in INR"),
        max_eta_minutes: z.number().positive().optional().describe("Maximum total delivery ETA in minutes"),
        min_rating: z.number().min(0).max(5).optional().describe("Minimum restaurant rating"),
        min_spice_level: z.number().int().min(0).max(5).optional().describe("Minimum spice level (0-5)"),
        max_spice_level: z.number().int().min(0).max(5).optional().describe("Maximum spice level (0-5)"),
        open_now: z.boolean().optional().describe("Filter to currently open restaurants (defaults to true)"),
        sort_by: z.enum(["relevance", "eta", "rating", "price"]).optional().describe("Result sort order"),
        limit: z.number().int().min(1).max(20).optional().describe("Max restaurants to return (default 8)"),
      },
      outputSchema: {
        city: z.string(),
        applied_profile_filters: z.object({
          diet: z.string(),
          allergens_excluded: z.array(z.string()),
          open_now: z.boolean(),
        }),
        total_matches: z.number(),
        restaurants: z.array(z.any()),
      },
    },
    async (args) => {
      const result = searchRestaurants(db, user, args);
      return toMcpSuccess(result as unknown as Record<string, unknown>);
    }
  );

  // 2. get_menu
  server.registerTool(
    "get_menu",
    {
      title: "Get Restaurant Menu",
      description:
        "Fetch a restaurant's menu, open/closed status, ETA breakdown, and safe dishes compliant with the user's diet and allergens.",
      inputSchema: {
        restaurant_id: z.string().describe("Restaurant ID (e.g. 'R001') or restaurant name"),
        include_unsafe: z.boolean().optional().describe("If true, also list blocked dishes with violation reasons"),
      },
      outputSchema: {
        ok: z.boolean(),
        restaurant: z.any(),
        safe_dishes: z.array(z.any()),
        filtered_unsafe_count: z.number(),
        blocked_dishes: z.array(z.any()).optional(),
      },
    },
    async ({ restaurant_id, include_unsafe }) => {
      const res = getMenu(db, user, restaurant_id, include_unsafe ?? false);
      if (!res.ok) return toMcpError(res as unknown as Record<string, unknown>);
      return toMcpSuccess(res as unknown as Record<string, unknown>);
    }
  );

  // 3. add_to_cart
  server.registerTool(
    "add_to_cart",
    {
      title: "Add or Update Dish in Cart",
      description:
        "Add a dish to the user's cart (or update quantity when set_quantity=true). Enforces allergen, diet, closed-restaurant, and city guardrails in code.",
      inputSchema: {
        dish_id: z.string().describe("Dish ID (e.g. 'D0001')"),
        quantity: z.number().int().min(0).max(50).optional().describe("Quantity to add (or exact quantity if set_quantity=true; 0 removes item)"),
        set_quantity: z.boolean().optional().describe("When true, sets exact quantity instead of incrementing"),
        replace_cart: z.boolean().optional().describe("When true, replaces cart if adding from a different restaurant"),
      },
      outputSchema: {
        ok: z.boolean(),
        action: z.string(),
        cart: z.any(),
      },
    },
    async (args) => {
      const res = addToCart(db, user, args, "mcp");
      if (!res.ok) return toMcpError(res as unknown as Record<string, unknown>);
      return toMcpSuccess(res as unknown as Record<string, unknown>);
    }
  );

  // 4. view_cart
  server.registerTool(
    "view_cart",
    {
      title: "View Current Cart & Safety Receipt",
      description: "Returns the authenticated user's current cart items, itemized pricing, ETA, and live Safety Receipt.",
      inputSchema: {},
      outputSchema: {
        empty: z.boolean(),
        restaurant: z.any().nullable(),
        items: z.array(z.any()),
        subtotal_inr: z.number(),
        delivery_fee_inr: z.number(),
        total_inr: z.number(),
        eta_minutes: z.number().optional(),
        safety_receipt: z.any().nullable(),
      },
    },
    async () => {
      const res = viewCart(db, user);
      return toMcpSuccess(res as unknown as Record<string, unknown>);
    }
  );

  // 5. preview_order
  server.registerTool(
    "preview_order",
    {
      title: "Preview Order & Generate Confirmation ID",
      description:
        "Validates all policy guardrails, computes final total and ETA, and issues a single-use 5-minute confirmation_id required by place_order.",
      inputSchema: {},
      outputSchema: {
        ok: z.boolean(),
        confirmation_id: z.string(),
        expires_at: z.string(),
        requires_high_value_confirmation: z.boolean(),
        delivery_address: z.string(),
        restaurant: z.any(),
        items: z.array(z.any()),
        safety_receipt: z.any(),
      },
    },
    async () => {
      const res = previewOrder(db, user, "mcp");
      if (!res.ok) return toMcpError(res as unknown as Record<string, unknown>);
      return toMcpSuccess(res as unknown as Record<string, unknown>);
    }
  );

  // 6. place_order
  server.registerTool(
    "place_order",
    {
      title: "Place Order",
      description:
        "Places the order using a valid, unexpired confirmation_id from preview_order. Orders above ₹2,000 require confirm_high_value=true after re-confirming with the user.",
      inputSchema: {
        confirmation_id: z.string().describe("Confirmation ID returned by preview_order"),
        confirm_high_value: z
          .boolean()
          .optional()
          .describe("Must be true to place orders exceeding ₹2,000 after explicit user re-confirmation"),
      },
      outputSchema: {
        ok: z.boolean(),
        order: z.any(),
      },
    },
    async (args) => {
      const res = placeOrder(db, user, args, "mcp");
      if (!res.ok) return toMcpError(res as unknown as Record<string, unknown>);
      return toMcpSuccess(res as unknown as Record<string, unknown>);
    }
  );

  // 7. track_order
  server.registerTool(
    "track_order",
    {
      title: "Track Order Status",
      description:
        "Track live status (PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED -> CANCELLED) for an order belonging to the authenticated user.",
      inputSchema: {
        order_id: z.string().describe("Order ID returned by place_order"),
      },
      outputSchema: {
        ok: z.boolean(),
        order: z.any(),
      },
    },
    async ({ order_id }) => {
      const res = trackOrder(db, user, order_id);
      if (!res.ok) return toMcpError(res as unknown as Record<string, unknown>);
      return toMcpSuccess(res as unknown as Record<string, unknown>);
    }
  );

  // 8. cancel_order
  server.registerTool(
    "cancel_order",
    {
      title: "Cancel Order",
      description: "Cancel an order before it goes OUT_FOR_DELIVERY.",
      inputSchema: {
        order_id: z.string().describe("Order ID to cancel"),
      },
      outputSchema: {
        ok: z.boolean(),
        order_id: z.string(),
        status: z.string(),
        message: z.string(),
      },
    },
    async ({ order_id }) => {
      const res = cancelOrder(db, user, order_id, "mcp");
      if (!res.ok) return toMcpError(res as unknown as Record<string, unknown>);
      return toMcpSuccess(res as unknown as Record<string, unknown>);
    }
  );

  return server;
}

export function createMcpExpressHandler(db: DbInstance) {
  return async (req: Request, res: Response) => {
    const user = resolveBearerUser(db, req.headers.authorization);
    if (!user) {
      res.status(401).json({
        jsonrpc: "2.0",
        error: {
          code: -32001,
          message: "Unauthorized: Missing or invalid Bearer token. Obtain one via POST /api/eval/token or POST /api/auth/login.",
        },
        id: null,
      });
      return;
    }

    if (req.method === "GET" || req.method === "DELETE") {
      // Stateless Streamable HTTP server does not keep long-lived GET SSE sessions without session IDs
      res.status(405).set("Allow", "POST").json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Stateless MCP endpoint accepts POST JSON-RPC requests." },
        id: null,
      });
      return;
    }

    const mcpServer = createTwiggyMcpServer(db, user);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    res.on("close", () => {
      transport.close().catch(() => {});
      mcpServer.close().catch(() => {});
    });

    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : "Internal MCP server error",
          },
          id: null,
        });
      }
    }
  };
}
