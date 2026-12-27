import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";

// Load .env from repo root or current working directory
for (const envCandidate of [
  path.resolve(process.cwd(), ".env"),
  path.resolve(process.cwd(), "../../.env"),
]) {
  if (fs.existsSync(envCandidate)) {
    dotenv.config({ path: envCandidate });
    break;
  }
}

import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import { z } from "zod";
import {
  UserProfile,
  computeOrderStatus,
  getContextualSuggestions,
} from "@twiggy/core";
import type { DbInstance } from "./db.js";
import { ensureSeeded } from "./seed.js";
import {
  createEvalUserAndToken,
  loginUser,
  resolveBearerUser,
  signupUser,
  updateUserProfile,
} from "./auth.js";
import {
  addGroupItem,
  addToCart,
  cancelOrder,
  clearCart,
  createGroupOrder,
  getGroupOrder,
  getMenu,
  getRecentAuditEvents,
  getUsualOrderSuggestion,
  joinGroupOrder,
  listUserOrders,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  viewCart,
} from "./commerce.js";
import { createMcpExpressHandler } from "./mcp.js";
import { clearGenieSession, runGenieTurn } from "./genie.js";

interface AuthedRequest extends Request {
  user?: UserProfile;
  bearerToken?: string;
}

export function createApp(db: DbInstance, options: { getBaseUrl: () => string }) {
  const seedStats = ensureSeeded(db);

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: "1mb" }));

  // Simple in-memory sliding-window rate limiter for /api/eval/token
  const evalRateMap = new Map<string, number[]>();
  function evalRateLimiter(req: Request, res: Response, next: NextFunction) {
    const ip = req.ip || "local";
    const now = Date.now();
    const hits = (evalRateMap.get(ip) ?? []).filter((t) => now - t < 60_000);
    if (hits.length >= 120) {
      res.status(429).json({ error: "Rate limit exceeded on /api/eval/token" });
      return;
    }
    hits.push(now);
    evalRateMap.set(ip, hits);
    next();
  }

  function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
    const user = resolveBearerUser(db, req.headers.authorization);
    if (!user) {
      res.status(401).json({ error: "Unauthorized: valid Bearer token required" });
      return;
    }
    req.user = user;
    req.bearerToken = req.headers.authorization!.replace(/^Bearer\s+/i, "").trim();
    next();
  }

  app.get("/health", (_req, res) => {
    res.json({ ok: true, service: "twiggy-genie", ...seedStats });
  });

  // Required automated evaluation contract
  const evalTokenSchema = z.object({
    diet: z.string().min(1),
    allergens: z.array(z.string()).optional().default([]),
    city: z.string().min(1),
    budget: z.number().positive().optional().default(500),
  });

  app.post("/api/eval/token", evalRateLimiter, (req, res) => {
    const parsed = evalTokenSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid eval profile payload", details: parsed.error.flatten() });
      return;
    }
    try {
      const { token } = createEvalUserAndToken(db, parsed.data);
      res.json({ token });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to create eval token" });
    }
  });

  // Auth routes
  const signupSchema = z.object({
    email: z.string().email(),
    password: z.string().min(6),
    name: z.string().min(1),
    city: z.string().min(1),
    address: z.string().optional(),
    diet: z.string().optional(),
    allergens: z.array(z.string()).optional(),
    budget: z.number().positive().optional(),
  });

  app.post("/api/auth/signup", (req, res) => {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid signup payload", details: parsed.error.flatten() });
      return;
    }
    try {
      const result = signupUser(db, parsed.data);
      res.status(201).json(result);
    } catch (err: any) {
      if (String(err?.message).includes("UNIQUE")) {
        res.status(409).json({ error: "Email already registered" });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : "Signup failed" });
    }
  });

  app.post("/api/auth/login", (req, res) => {
    const { email, password } = req.body ?? {};
    if (!email || !password) {
      res.status(400).json({ error: "Email and password required" });
      return;
    }
    const result = loginUser(db, String(email), String(password));
    if (!result) {
      res.status(401).json({ error: "Invalid credentials" });
      return;
    }
    res.json(result);
  });

  app.get("/api/profile", requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: req.user });
  });

  app.put("/api/profile", requireAuth, (req: AuthedRequest, res) => {
    try {
      const updated = updateUserProfile(db, req.user!.id, req.body ?? {});
      res.json({ user: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Profile update failed" });
    }
  });

  // Commerce API
  app.get("/api/restaurants", requireAuth, (req: AuthedRequest, res) => {
    const q = req.query;
    const result = searchRestaurants(db, req.user!, {
      query: q.query ? String(q.query) : undefined,
      cuisine: q.cuisine ? String(q.cuisine) : undefined,
      max_price: q.max_price ? Number(q.max_price) : undefined,
      max_eta_minutes: q.max_eta_minutes ? Number(q.max_eta_minutes) : undefined,
      min_rating: q.min_rating ? Number(q.min_rating) : undefined,
      min_spice_level: q.min_spice_level ? Number(q.min_spice_level) : undefined,
      max_spice_level: q.max_spice_level ? Number(q.max_spice_level) : undefined,
      open_now: q.open_now !== undefined ? q.open_now !== "false" : true,
      sort_by: q.sort_by ? (String(q.sort_by) as any) : undefined,
      limit: q.limit ? Number(q.limit) : undefined,
    });
    res.json(result);
  });

  app.get("/api/restaurants/:id/menu", requireAuth, (req: AuthedRequest, res) => {
    const result = getMenu(db, req.user!, String(req.params.id), req.query.include_unsafe === "true");
    if (!result.ok) {
      res.status(404).json(result);
      return;
    }
    res.json(result);
  });

  app.get("/api/cart", requireAuth, (req: AuthedRequest, res) => {
    res.json(viewCart(db, req.user!));
  });

  app.post("/api/cart/items", requireAuth, (req: AuthedRequest, res) => {
    const result = addToCart(db, req.user!, req.body ?? {}, "rest");
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  app.delete("/api/cart", requireAuth, (req: AuthedRequest, res) => {
    clearCart(db, req.user!.id);
    res.json({ ok: true, cart: viewCart(db, req.user!) });
  });

  app.post("/api/orders/preview", requireAuth, (req: AuthedRequest, res) => {
    const result = previewOrder(db, req.user!, "rest");
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  app.post("/api/orders", requireAuth, (req: AuthedRequest, res) => {
    const result = placeOrder(db, req.user!, req.body ?? {}, "rest");
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.status(201).json(result);
  });

  app.get("/api/orders", requireAuth, (req: AuthedRequest, res) => {
    res.json({ orders: listUserOrders(db, req.user!) });
  });

  app.get("/api/orders/:id", requireAuth, (req: AuthedRequest, res) => {
    const speed = req.query.speed ? Number(req.query.speed) : 1;
    const result = trackOrder(db, req.user!, String(req.params.id), speed);
    if (!result.ok) {
      res.status(404).json(result);
      return;
    }
    res.json(result);
  });

  app.post("/api/orders/:id/cancel", requireAuth, (req: AuthedRequest, res) => {
    const result = cancelOrder(db, req.user!, String(req.params.id), "rest");
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  // SSE Live Order Tracker (G3)
  app.get("/api/orders/:id/stream", (req, res) => {
    const tokenParam = req.query.token ? `Bearer ${String(req.query.token)}` : req.headers.authorization;
    const user = resolveBearerUser(db, tokenParam);
    if (!user) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const orderId = String(req.params.id);
    const speed = req.query.speed ? Number(req.query.speed) : 3;

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const sendSnapshot = () => {
      const tr = trackOrder(db, user, orderId, speed);
      if (!tr.ok) {
        res.write(`event: error\ndata: ${JSON.stringify(tr)}\n\n`);
        clearInterval(timer);
        res.end();
        return;
      }
      res.write(`event: status\ndata: ${JSON.stringify(tr.order)}\n\n`);
      if (tr.order.status === "DELIVERED" || tr.order.status === "CANCELLED") {
        clearInterval(timer);
        res.end();
      }
    };

    const timer = setInterval(sendSnapshot, 2000);
    sendSnapshot();

    req.on("close", () => {
      clearInterval(timer);
    });
  });

  // Audit & Contextual Suggestions (G2 + Bonus)
  app.get("/api/audit", requireAuth, (req: AuthedRequest, res) => {
    res.json({ events: getRecentAuditEvents(db, req.user!.id, 40) });
  });

  app.get("/api/suggestions", requireAuth, (req: AuthedRequest, res) => {
    const contextual = getContextualSuggestions(req.user!.city);
    const usual = getUsualOrderSuggestion(db, req.user!);
    res.json({ contextual, usual });
  });

  // Genie Agent Endpoint (SSE streaming + JSON support)
  app.post("/api/genie/reset", requireAuth, (req: AuthedRequest, res) => {
    const sessionId = String(req.body?.sessionId ?? "default");
    clearGenieSession(`${req.user!.id}:${sessionId}`);
    res.json({ ok: true });
  });

  app.post("/api/genie/chat", requireAuth, async (req: AuthedRequest, res) => {
    const { message, sessionId } = req.body ?? {};
    if (!message || typeof message !== "string") {
      res.status(400).json({ error: "message string is required" });
      return;
    }

    const wantsSse =
      req.query.stream === "true" ||
      (req.headers.accept && req.headers.accept.includes("text/event-stream"));

    const mcpUrl = `${options.getBaseUrl()}/mcp`;

    if (!wantsSse) {
      try {
        const output = await runGenieTurn(db, req.user!, req.bearerToken!, mcpUrl, {
          message,
          sessionId: sessionId ? String(sessionId) : "default",
        });
        res.json(output);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : "Genie failed" });
      }
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const writeEvent = (ev: string, data: unknown) => {
      res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const output = await runGenieTurn(
        db,
        req.user!,
        req.bearerToken!,
        mcpUrl,
        { message, sessionId: sessionId ? String(sessionId) : "default" },
        (ev, data) => writeEvent(ev, data)
      );

      // Stream reply tokens smoothly for live UX (G1)
      const words = output.reply.split(/(\s+)/);
      for (let i = 0; i < words.length; i += 3) {
        writeEvent("token", { delta: words.slice(i, i + 3).join("") });
      }
      writeEvent("done", output);
      res.end();
    } catch (err) {
      writeEvent("error", { message: err instanceof Error ? err.message : "Genie stream failed" });
      res.end();
    }
  });

  // Group Orders (Bonus)
  app.post("/api/group", requireAuth, (req: AuthedRequest, res) => {
    const restaurantId = String(req.body?.restaurant_id || "");
    const result = createGroupOrder(db, req.user!, restaurantId);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.status(201).json(result);
  });

  app.get("/api/group/:code", (req, res) => {
    const g = getGroupOrder(db, String(req.params.code));
    if (!g) {
      res.status(404).json({ error: "Group order not found" });
      return;
    }
    res.json(g);
  });

  app.post("/api/group/:code/join", (req, res) => {
    const { name, diet, allergens } = req.body ?? {};
    if (!name || !diet) {
      res.status(400).json({ error: "name and diet required" });
      return;
    }
    try {
      const result = joinGroupOrder(db, String(req.params.code), { name, diet, allergens });
      if (!result.ok) {
        res.status(404).json(result);
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to join group" });
    }
  });

  app.post("/api/group/:code/items", (req, res) => {
    const result = addGroupItem(db, String(req.params.code), req.body ?? {});
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  // MCP Endpoint (Streamable HTTP, per-user Bearer token)
  app.all("/mcp", createMcpExpressHandler(db));

  // Serve built web frontend in production if present
  const webDist = path.resolve(process.cwd(), "../web/dist");
  const webDistAlt = path.resolve(process.cwd(), "apps/web/dist");
  const staticDir = fs.existsSync(webDist) ? webDist : fs.existsSync(webDistAlt) ? webDistAlt : null;
  if (staticDir) {
    app.use(express.static(staticDir));
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api/") || req.path === "/mcp" || req.path === "/health") {
        next();
        return;
      }
      res.sendFile(path.join(staticDir, "index.html"));
    });
  }

  return app;
}
