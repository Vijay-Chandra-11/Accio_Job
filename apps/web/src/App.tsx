import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Flame,
  Mic,
  MicOff,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Trash2,
  Users,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from "lucide-react";
import {
  McpToolTrace,
  SafetyReceipt,
  UserProfile,
  apiFetch,
  streamGenieChat,
} from "./api";

interface ChatMsg {
  id: string;
  role: "user" | "assistant";
  text: string;
  trace?: McpToolTrace[];
  preview?: any;
  quickReplies?: string[];
}

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Pune", "Chennai"];
const DIETS: Array<UserProfile["diet"]> = ["jain", "veg", "eggetarian", "nonveg"];
const ALLERGEN_OPTIONS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"];

export default function App() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem("twiggy_token"));
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authMode, setAuthMode] = useState<"login" | "signup">("login");
  const [authForm, setAuthForm] = useState({
    email: "demo@twiggy.in",
    password: "demo1234",
    name: "Aarav Sharma",
    city: "Bengaluru",
    diet: "veg",
  });
  const [authError, setAuthError] = useState<string | null>(null);

  const [sessionId, setSessionId] = useState(() => `sess_${Date.now()}`);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [liveTrace, setLiveTrace] = useState<McpToolTrace[]>([]);
  const [expandedTrace, setExpandedTrace] = useState<Record<string, boolean>>({});

  const [cart, setCart] = useState<any>(null);
  const [auditEvents, setAuditEvents] = useState<any[]>([]);
  const [suggestions, setSuggestions] = useState<any>(null);
  const [activeOrder, setActiveOrder] = useState<any>(null);

  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showGroupModal, setShowGroupModal] = useState(false);
  const [groupData, setGroupData] = useState<any>(null);
  const [groupJoinCode, setGroupJoinCode] = useState("");
  const [guestForm, setGuestForm] = useState({ name: "Priya", diet: "jain", allergens: ["tree_nut"] });
  const [groupDishId, setGroupDishId] = useState("");
  const [groupShared, setGroupShared] = useState(true);
  const [groupError, setGroupError] = useState<string | null>(null);

  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [listening, setListening] = useState(false);
  const [copiedGroupLink, setCopiedGroupLink] = useState(false);
  const [sharedLinkCode, setSharedLinkCode] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("group");
  });
  const recognitionRef = useRef<any>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (sharedLinkCode) {
      apiFetch<any>(`/api/group/${sharedLinkCode}`, null)
        .then((g) => {
          setGroupData(g);
          setShowGroupModal(true);
        })
        .catch((err) => setGroupError(err.message));
    }
  }, [sharedLinkCode]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  async function loadDashboard(activeToken: string) {
    try {
      const [prof, cartRes, sugRes, audRes, ordRes] = await Promise.all([
        apiFetch<{ user: UserProfile }>("/api/profile", activeToken),
        apiFetch<any>("/api/cart", activeToken),
        apiFetch<any>("/api/suggestions", activeToken),
        apiFetch<{ events: any[] }>("/api/audit", activeToken),
        apiFetch<{ orders: any[] }>("/api/orders", activeToken),
      ]);
      setUser(prof.user);
      setCart(cartRes);
      setSuggestions(sugRes);
      setAuditEvents(audRes.events);
      const latestActive = ordRes.orders?.find((o) => o.status !== "DELIVERED" && o.status !== "CANCELLED");
      if (latestActive) setActiveOrder(latestActive);
    } catch {
      localStorage.removeItem("twiggy_token");
      setToken(null);
      setUser(null);
    }
  }

  useEffect(() => {
    if (token) {
      loadDashboard(token);
    }
  }, [token]);

  // Live SSE Order Status Stream (G3)
  useEffect(() => {
    if (!token || !activeOrder?.id) return;
    if (activeOrder.status === "DELIVERED" || activeOrder.status === "CANCELLED") return;

    const es = new EventSource(`/api/orders/${activeOrder.id}/stream?token=${encodeURIComponent(token)}&speed=4`);
    es.addEventListener("status", (e: any) => {
      try {
        const updated = JSON.parse(e.data);
        setActiveOrder(updated);
      } catch {}
    });
    es.onerror = () => es.close();
    return () => es.close();
  }, [token, activeOrder?.id]);

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    try {
      const endpoint = authMode === "login" ? "/api/auth/login" : "/api/auth/signup";
      const res = await apiFetch<{ token: string; user: UserProfile }>(endpoint, null, {
        method: "POST",
        body: JSON.stringify(authForm),
      });
      localStorage.setItem("twiggy_token", res.token);
      setToken(res.token);
      setUser(res.user);
    } catch (err: any) {
      setAuthError(err.message);
    }
  }

  async function quickDemoLogin(email: string) {
    setAuthError(null);
    try {
      const res = await apiFetch<{ token: string; user: UserProfile }>("/api/auth/login", null, {
        method: "POST",
        body: JSON.stringify({ email, password: "demo1234" }),
      });
      localStorage.setItem("twiggy_token", res.token);
      setToken(res.token);
      setUser(res.user);
      setMessages([]);
    } catch (err: any) {
      setAuthError(err.message);
    }
  }

  function speakText(text: string) {
    if (!voiceEnabled || typeof window === "undefined" || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const clean = text.replace(/[*•⚠️✓]/g, "").slice(0, 260);
    const u = new SpeechSynthesisUtterance(clean);
    u.lang = "en-IN";
    window.speechSynthesis.speak(u);
  }

  async function sendMessage(textOverride?: string) {
    const text = (textOverride ?? input).trim();
    if (!text || !token || sending) return;
    if (!textOverride) setInput("");

    const userMsg: ChatMsg = { id: `u_${Date.now()}`, role: "user", text };
    const assistantId = `a_${Date.now() + 1}`;
    setMessages((prev) => [...prev, userMsg, { id: assistantId, role: "assistant", text: "", trace: [] }]);
    setSending(true);

    try {
      await streamGenieChat(token, text, sessionId, {
        onToolEnd: (trace) => {
          setLiveTrace((prev) => [trace, ...prev].slice(0, 30));
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, trace: [...(m.trace ?? []), trace] } : m))
          );
        },
        onToken: (delta) => {
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, text: m.text + delta } : m))
          );
        },
        onOrderPlaced: (ord) => {
          setActiveOrder(ord);
        },
        onDone: (payload) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    text: payload.reply,
                    trace: payload.toolTrace ?? m.trace,
                    preview: payload.preview,
                    quickReplies: payload.quickReplies ?? [],
                  }
                : m
            )
          );
          if (payload.cart) setCart(payload.cart);
          if (payload.order) setActiveOrder(payload.order);
          speakText(payload.reply);
          apiFetch<{ events: any[] }>("/api/audit", token)
            .then((r) => setAuditEvents(r.events))
            .catch(() => {});
        },
      });
    } catch (err: any) {
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, text: `Error: ${err.message}` } : m))
      );
    } finally {
      setSending(false);
    }
  }

  function toggleVoiceInput() {
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      alert("Speech Recognition is not supported in this browser. Try Chrome or Edge.");
      return;
    }
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }
    const rec = new SpeechRec();
    rec.lang = "en-IN";
    rec.interimResults = false;
    rec.onresult = (event: any) => {
      const transcript = event.results?.[0]?.[0]?.transcript;
      if (transcript) {
        setInput(transcript);
        sendMessage(transcript);
      }
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  }

  async function handleClearCart() {
    if (!token) return;
    const res = await apiFetch<any>("/api/cart", token, { method: "DELETE" });
    setCart(res.cart);
  }

  async function handleUpdateCartQty(dishId: string, qty: number) {
    if (!token) return;
    const res = await apiFetch<any>("/api/cart/items", token, {
      method: "POST",
      body: JSON.stringify({ dish_id: dishId, quantity: qty, set_quantity: true }),
    });
    setCart(res.cart);
  }

  async function handleSaveProfile(updated: Partial<UserProfile>) {
    if (!token) return;
    const res = await apiFetch<{ user: UserProfile }>("/api/profile", token, {
      method: "PUT",
      body: JSON.stringify(updated),
    });
    setUser(res.user);
    setShowProfileModal(false);
    loadDashboard(token);
  }

  async function handleCancelActiveOrder() {
    if (!token || !activeOrder) return;
    try {
      await apiFetch(`/api/orders/${activeOrder.id}/cancel`, token, { method: "POST" });
      const tr = await apiFetch<{ order: any }>(`/api/orders/${activeOrder.id}`, token);
      setActiveOrder(tr.order);
    } catch (err: any) {
      alert(err.message);
    }
  }

  // Group order handlers
  async function handleCreateGroup() {
    if (!token) return;
    setGroupError(null);
    const restId = cart?.restaurant?.id || "R001";
    try {
      const res = await apiFetch<any>("/api/group", token, {
        method: "POST",
        body: JSON.stringify({ restaurant_id: restId }),
      });
      setGroupData(res.group);
    } catch (err: any) {
      setGroupError(err.message);
    }
  }

  async function handleLoadGroup() {
    if (!groupJoinCode.trim()) return;
    setGroupError(null);
    try {
      const res = await apiFetch<any>(`/api/group/${groupJoinCode.trim()}`, token);
      setGroupData(res);
    } catch (err: any) {
      setGroupError(err.message);
    }
  }

  async function handleAddGuest() {
    if (!groupData) return;
    setGroupError(null);
    try {
      const res = await apiFetch<any>(`/api/group/${groupData.code}/join`, token, {
        method: "POST",
        body: JSON.stringify(guestForm),
      });
      setGroupData(res.group);
    } catch (err: any) {
      setGroupError(err.message);
    }
  }

  async function handleAddGroupDish() {
    if (!groupData || !groupDishId.trim()) return;
    setGroupError(null);
    const memberId = groupData.members[groupData.members.length - 1]?.id ?? groupData.members[0]?.id;
    try {
      const res = await apiFetch<any>(`/api/group/${groupData.code}/items`, token, {
        method: "POST",
        body: JSON.stringify({
          member_id: memberId,
          dish_id: groupDishId.trim(),
          quantity: 1,
          is_shared: groupShared,
        }),
      });
      setGroupData(res.group);
    } catch (err: any) {
      setGroupError(err.message);
    }
  }

  if (sharedLinkCode && groupData && (!token || !user)) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h1 className="font-bold text-lg flex items-center gap-2">
              <Users className="h-5 w-5 text-indigo-400" /> Group Order · {groupData.restaurant.name}
            </h1>
            <button
              onClick={() => setSharedLinkCode(null)}
              className="text-xs text-slate-400 hover:text-white cursor-pointer"
            >
              Sign in instead
            </button>
          </div>
          <div className="rounded-xl bg-indigo-500/10 border border-indigo-500/30 p-3 text-xs">
            <div className="font-semibold text-indigo-300">Group Code: {groupData.code}</div>
            <div className="text-slate-300 mt-1">
              Shared Safety Intersection: diet=<b>{groupData.shared_policy_intersection.diet}</b>, excluded=[
              {groupData.shared_policy_intersection.allergens.join(", ") || "none"}]
            </div>
          </div>
          <div className="space-y-1 text-xs">
            <div className="font-semibold text-slate-300">Members ({groupData.members.length})</div>
            {groupData.members.map((m: any) => (
              <div key={m.id} className="text-slate-400">
                • {m.name} ({m.diet}, allergens: {m.allergens.join(", ") || "none"})
              </div>
            ))}
          </div>
          <div className="border-t border-slate-800 pt-3 space-y-2 text-xs">
            <div className="font-semibold">Join as Friend</div>
            <div className="grid grid-cols-2 gap-2">
              <input
                value={guestForm.name}
                onChange={(e) => setGuestForm({ ...guestForm, name: e.target.value })}
                className="rounded bg-slate-950 border border-slate-800 px-2 py-1.5"
                placeholder="Your name"
              />
              <select
                value={guestForm.diet}
                onChange={(e) => setGuestForm({ ...guestForm, diet: e.target.value })}
                className="rounded bg-slate-950 border border-slate-800 px-2 py-1.5"
              >
                {DIETS.map((d) => (
                  <option key={d}>{d}</option>
                ))}
              </select>
            </div>
            <button
              onClick={handleAddGuest}
              className="rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5 text-indigo-300 cursor-pointer"
            >
              + Join Group
            </button>
          </div>
          <div className="border-t border-slate-800 pt-3 space-y-2 text-xs">
            <div className="font-semibold">Add Dish (e.g. D0001)</div>
            <div className="flex gap-2 items-center">
              <input
                value={groupDishId}
                onChange={(e) => setGroupDishId(e.target.value)}
                placeholder="Dish ID (e.g. D0001)"
                className="flex-1 rounded bg-slate-950 border border-slate-800 px-2 py-1.5"
              />
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={groupShared} onChange={(e) => setGroupShared(e.target.checked)} />
                Shared
              </label>
              <button
                onClick={handleAddGroupDish}
                className="rounded bg-emerald-500 text-slate-950 font-semibold px-3 py-1.5 cursor-pointer"
              >
                Add
              </button>
            </div>
          </div>
          {groupData.items.length > 0 && (
            <div className="border-t border-slate-800 pt-2 text-xs space-y-1">
              {groupData.items.map((it: any) => (
                <div key={it.id} className="flex justify-between">
                  <span>{it.dish_name} ({it.is_shared ? "Shared" : it.member_name})</span>
                  <span>₹{it.price}</span>
                </div>
              ))}
              <div className="font-semibold text-right pt-1">Total: ₹{groupData.total_inr}</div>
            </div>
          )}
          {groupError && <div className="text-xs text-rose-400">{groupError}</div>}
        </div>
      </div>
    );
  }

  if (!token || !user) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 p-6 shadow-2xl">
          <div className="flex items-center gap-3 mb-4">
            <div className="h-10 w-10 rounded-xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight">Twiggy Genie</h1>
              <p className="text-xs text-slate-400">MCP Commerce + Zero-Trust Safety Kernel</p>
            </div>
          </div>

          <div className="mb-4 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => quickDemoLogin("demo@twiggy.in")}
              className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20 transition cursor-pointer"
            >
              Demo: Aarav (Veg, Peanut)
            </button>
            <button
              type="button"
              onClick={() => quickDemoLogin("jain@twiggy.in")}
              className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-300 hover:bg-amber-500/20 transition cursor-pointer"
            >
              Demo: Meera (Jain, Mumbai)
            </button>
          </div>

          <div className="flex border-b border-slate-800 mb-4 text-sm">
            <button
              type="button"
              onClick={() => setAuthMode("login")}
              className={`flex-1 py-2 font-medium cursor-pointer ${
                authMode === "login" ? "text-emerald-400 border-b-2 border-emerald-400" : "text-slate-400"
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => setAuthMode("signup")}
              className={`flex-1 py-2 font-medium cursor-pointer ${
                authMode === "signup" ? "text-emerald-400 border-b-2 border-emerald-400" : "text-slate-400"
              }`}
            >
              Sign Up
            </button>
          </div>

          <form onSubmit={handleAuthSubmit} className="space-y-3 text-sm">
            {authMode === "signup" && (
              <input
                className="w-full rounded-lg bg-slate-950 border border-slate-800 px-3 py-2"
                placeholder="Full name"
                value={authForm.name}
                onChange={(e) => setAuthForm({ ...authForm, name: e.target.value })}
                required
              />
            )}
            <input
              type="email"
              className="w-full rounded-lg bg-slate-950 border border-slate-800 px-3 py-2"
              placeholder="Email"
              value={authForm.email}
              onChange={(e) => setAuthForm({ ...authForm, email: e.target.value })}
              required
            />
            <input
              type="password"
              className="w-full rounded-lg bg-slate-950 border border-slate-800 px-3 py-2"
              placeholder="Password"
              value={authForm.password}
              onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
              required
            />
            {authMode === "signup" && (
              <div className="grid grid-cols-2 gap-2">
                <select
                  className="rounded-lg bg-slate-950 border border-slate-800 px-3 py-2"
                  value={authForm.city}
                  onChange={(e) => setAuthForm({ ...authForm, city: e.target.value })}
                >
                  {CITIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
                <select
                  className="rounded-lg bg-slate-950 border border-slate-800 px-3 py-2"
                  value={authForm.diet}
                  onChange={(e) => setAuthForm({ ...authForm, diet: e.target.value })}
                >
                  {DIETS.map((d) => (
                    <option key={d}>{d}</option>
                  ))}
                </select>
              </div>
            )}
            {authError && <p className="text-xs text-rose-400">{authError}</p>}
            <button
              type="submit"
              className="w-full rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold py-2 transition cursor-pointer"
            >
              {authMode === "login" ? "Enter Twiggy Genie" : "Create Account"}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const receipt: SafetyReceipt | null = cart?.safety_receipt ?? null;
  const budgetPct = Math.min(100, Math.round(((cart?.total_inr ?? 0) / (user.defaultBudgetInr || 500)) * 100));

  return (
    <div className="h-screen flex flex-col bg-slate-950 text-slate-100 overflow-hidden">
      {/* Header */}
      <header className="h-14 shrink-0 border-b border-slate-800/80 bg-slate-900/70 backdrop-blur px-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="h-8 w-8 rounded-lg bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-bold text-sm tracking-tight">Twiggy Genie</span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                MCP Streamable HTTP
              </span>
            </div>
            <p className="text-[11px] text-slate-400">{suggestions?.contextual?.weatherSummary || user.city}</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowProfileModal(true)}
            className="text-xs px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-800 flex items-center gap-2 cursor-pointer"
          >
            <span className="font-medium text-emerald-300 uppercase">{user.diet}</span>
            <span className="text-slate-400">·</span>
            <span>{user.city}</span>
            {user.allergens.length > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 text-[10px]">
                No {user.allergens.join(", ")}
              </span>
            )}
          </button>

          <button
            onClick={() => setShowGroupModal(true)}
            className="text-xs px-2.5 py-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 text-indigo-300 hover:bg-indigo-500/20 flex items-center gap-1.5 cursor-pointer"
          >
            <Users className="h-3.5 w-3.5" /> Group Order
          </button>

          <button
            onClick={() => setVoiceEnabled((v) => !v)}
            title="Toggle Voice Readout"
            className="p-1.5 rounded-lg border border-slate-800 hover:bg-slate-800 text-slate-300 cursor-pointer"
          >
            {voiceEnabled ? <Volume2 className="h-4 w-4 text-emerald-400" /> : <VolumeX className="h-4 w-4" />}
          </button>

          <button
            onClick={() => {
              setMessages([]);
              setSessionId(`sess_${Date.now()}`);
              apiFetch("/api/genie/reset", token, { method: "POST", body: JSON.stringify({ sessionId }) }).catch(() => {});
            }}
            title="New Chat"
            className="p-1.5 rounded-lg border border-slate-800 hover:bg-slate-800 text-slate-300 cursor-pointer"
          >
            <RotateCcw className="h-4 w-4" />
          </button>

          <button
            onClick={() => {
              localStorage.removeItem("twiggy_token");
              setToken(null);
              setUser(null);
            }}
            className="text-xs px-2.5 py-1.5 rounded-lg border border-slate-800 text-slate-400 hover:text-slate-200 cursor-pointer"
          >
            Logout
          </button>
        </div>
      </header>

      {/* Main 3-Pane Glass-Box Workspace */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12">
        {/* Left/Center: Genie Chat */}
        <section className="lg:col-span-7 flex flex-col min-h-0 border-r border-slate-800/80">
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {messages.length === 0 && (
              <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-white">
                      {suggestions?.contextual?.headline || `Order safely in ${user.city}`}
                    </h2>
                    <p className="text-xs text-slate-400 mt-1">
                      Every search, cart edit, and order goes through Twiggy’s live MCP server + Zero-Trust Policy Kernel.
                    </p>
                  </div>
                  <ShieldCheck className="h-6 w-6 text-emerald-400 shrink-0" />
                </div>

                {suggestions?.usual && (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 flex items-center justify-between gap-3">
                    <div className="text-xs">
                      <div className="font-semibold text-emerald-300">Your usual from {suggestions.usual.restaurant_name}?</div>
                      <div className="text-slate-300 mt-0.5">
                        {suggestions.usual.items.map((i: any) => `${i.name} ×${i.quantity}`).join(", ")} · ₹{suggestions.usual.total_inr}
                      </div>
                    </div>
                    <button
                      onClick={() => sendMessage("Order my usual")}
                      className="shrink-0 rounded-lg bg-emerald-500 text-slate-950 font-semibold text-xs px-3 py-1.5 hover:bg-emerald-400 cursor-pointer"
                    >
                      Reorder Usual
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  {[
                    "Order something spicy under 300 arriving in 30 minutes",
                    "Thoda teekha under 300 jaldi lao",
                    "Order 10 paneer biryanis for the office",
                    "Order from Dosa Junction 7, whatever they recommend",
                    "Something nice",
                  ].map((prompt) => (
                    <button
                      key={prompt}
                      onClick={() => sendMessage(prompt)}
                      className="text-xs px-3 py-1.5 rounded-full border border-slate-700 bg-slate-800/70 hover:border-emerald-500/50 hover:text-emerald-300 transition cursor-pointer text-left"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m) => (
              <div key={m.id} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                <div
                  className={`max-w-[88%] rounded-2xl px-4 py-3 text-sm space-y-2.5 ${
                    m.role === "user"
                      ? "bg-emerald-500 text-slate-950 font-medium"
                      : "bg-slate-900 border border-slate-800 text-slate-100"
                  }`}
                >
                  {m.role === "assistant" && (
                    <div className="flex items-center gap-1.5 text-[11px] text-emerald-400 font-semibold">
                      <Bot className="h-3.5 w-3.5" /> Genie
                    </div>
                  )}

                  {m.trace && m.trace.length > 0 && (
                    <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2 text-xs">
                      <button
                        onClick={() => setExpandedTrace((p) => ({ ...p, [m.id]: !p[m.id] }))}
                        className="w-full flex items-center justify-between text-slate-400 hover:text-slate-200 cursor-pointer"
                      >
                        <span className="flex items-center gap-1.5">
                          <Wrench className="h-3 w-3 text-sky-400" />
                          {m.trace.length} MCP tool call{m.trace.length > 1 ? "s" : ""} (
                          {m.trace.reduce((s, t) => s + t.durationMs, 0)}ms)
                        </span>
                        {expandedTrace[m.id] ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                      </button>
                      {expandedTrace[m.id] && (
                        <div className="mt-2 space-y-1.5 border-t border-slate-800 pt-2">
                          {m.trace.map((t) => (
                            <div key={t.id} className="flex items-center justify-between gap-2 font-mono text-[11px]">
                              <span className={t.guardrailBlocked ? "text-rose-400" : "text-sky-300"}>
                                {t.tool}({JSON.stringify(t.args)})
                              </span>
                              <span className="text-slate-500 shrink-0">{t.durationMs}ms</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="whitespace-pre-wrap leading-relaxed">{m.text || (sending ? "Thinking..." : "")}</div>

                  {m.preview?.safety_receipt && (
                    <div className="rounded-xl border border-emerald-500/30 bg-slate-950/80 p-3 space-y-2 text-xs">
                      <div className="flex items-center justify-between font-semibold text-emerald-300">
                        <span className="flex items-center gap-1.5">
                          <ShieldCheck className="h-4 w-4" /> Safety Receipt · {m.preview.confirmation_id.slice(0, 14)}…
                        </span>
                        <span>₹{m.preview.safety_receipt.totalInr}</span>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5 text-[11px] text-slate-300">
                        <div>Allergens: {m.preview.safety_receipt.allergenCheck.status}</div>
                        <div>Diet ({user.diet}): {m.preview.safety_receipt.dietCheck.status}</div>
                        <div>Store Open: {m.preview.safety_receipt.openCheck.status}</div>
                        <div>ETA: {m.preview.safety_receipt.eta.totalEtaMinutes} mins</div>
                      </div>
                    </div>
                  )}

                  {m.quickReplies && m.quickReplies.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {m.quickReplies.map((qr) => (
                        <button
                          key={qr}
                          onClick={() => sendMessage(qr)}
                          className="text-xs px-2.5 py-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 cursor-pointer"
                        >
                          {qr}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}

            {/* Live Order Status Tracker Card (G3) */}
            {activeOrder && (
              <div className="rounded-2xl border border-sky-500/40 bg-slate-900/90 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs text-sky-400 font-semibold uppercase tracking-wider">
                      Live Order Stream · {activeOrder.id}
                    </div>
                    <div className="text-sm font-semibold text-white mt-0.5">
                      {activeOrder.restaurant_name} · ₹{activeOrder.total_inr}
                    </div>
                  </div>
                  <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-sky-500/20 text-sky-300 border border-sky-500/40">
                    {activeOrder.status}
                  </span>
                </div>

                <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
                  <div
                    className="bg-gradient-to-r from-emerald-400 to-sky-400 h-full transition-all duration-500"
                    style={{ width: `${activeOrder.progress_pct ?? 20}%` }}
                  />
                </div>

                <div className="flex justify-between text-[10px] text-slate-400">
                  {["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"].map((st) => (
                    <span key={st} className={activeOrder.status === st ? "text-sky-300 font-bold" : ""}>
                      {st.replace(/_/g, " ")}
                    </span>
                  ))}
                </div>

                {activeOrder.cancellable && (
                  <button
                    onClick={handleCancelActiveOrder}
                    className="text-xs text-rose-400 hover:text-rose-300 underline cursor-pointer"
                  >
                    Cancel order
                  </button>
                )}
              </div>
            )}

            <div ref={chatEndRef} />
          </div>

          {/* Chat Composer */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage();
            }}
            className="p-3 border-t border-slate-800/80 bg-slate-900/60 flex items-center gap-2"
          >
            <button
              type="button"
              onClick={toggleVoiceInput}
              title="Voice Ordering (English / Hinglish)"
              className={`p-2.5 rounded-xl border cursor-pointer transition ${
                listening
                  ? "border-rose-500 bg-rose-500/20 text-rose-300 animate-pulse"
                  : "border-slate-700 bg-slate-800 text-slate-300 hover:text-white"
              }`}
            >
              {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder='Ask Genie... e.g. "spicy veg under 300 in 30 mins" or "make it two"'
              className="flex-1 rounded-xl bg-slate-950 border border-slate-800 px-3.5 py-2.5 text-sm focus:outline-none focus:border-emerald-500"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold px-4 py-2.5 text-sm flex items-center gap-1.5 cursor-pointer"
            >
              <Send className="h-4 w-4" /> Send
            </button>
          </form>
        </section>

        {/* Right Column: Live Cart + Guardrail Inspector */}
        <aside className="lg:col-span-5 flex flex-col min-h-0 bg-slate-900/30">
          {/* Live Cart & Safety Kernel */}
          <div className="p-4 border-b border-slate-800/80 space-y-3 overflow-y-auto max-h-[54%]">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold flex items-center gap-2">
                <ShoppingBag className="h-4 w-4 text-emerald-400" />
                Live Cart &amp; Safety Kernel
              </h3>
              {cart && !cart.empty && (
                <button
                  onClick={handleClearCart}
                  className="text-xs text-slate-400 hover:text-rose-400 flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Clear
                </button>
              )}
            </div>

            {!cart || cart.empty ? (
              <div className="rounded-xl border border-dashed border-slate-800 p-4 text-xs text-slate-400 text-center">
                Cart is empty. Ask Genie to search &amp; build a safe cart for you.
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-white">{cart.restaurant.name}</span>
                  <span className="text-slate-400 flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5 text-emerald-400" /> {cart.eta_minutes} mins
                  </span>
                </div>

                <div className="space-y-2">
                  {cart.items.map((it: any) => (
                    <div
                      key={it.dish_id}
                      className="rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-2 flex items-center justify-between gap-2 text-xs"
                    >
                      <div>
                        <div className="font-medium text-slate-100">{it.name}</div>
                        <div className="text-[11px] text-slate-400 flex items-center gap-2">
                          <span>₹{it.unit_price}</span>
                          <span className="flex items-center gap-0.5">
                            <Flame className="h-3 w-3 text-amber-400" /> Spice {it.spice_level}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => handleUpdateCartQty(it.dish_id, it.quantity - 1)}
                          className="h-6 w-6 rounded bg-slate-800 hover:bg-slate-700 cursor-pointer"
                        >
                          -
                        </button>
                        <span className="w-4 text-center font-semibold">{it.quantity}</span>
                        <button
                          onClick={() => handleUpdateCartQty(it.dish_id, it.quantity + 1)}
                          className="h-6 w-6 rounded bg-slate-800 hover:bg-slate-700 cursor-pointer"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Budget Meter */}
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] text-slate-400">
                    <span>Budget Meter</span>
                    <span>
                      ₹{cart.total_inr} / ₹{user.defaultBudgetInr}
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full ${cart.total_inr > user.defaultBudgetInr ? "bg-amber-400" : "bg-emerald-400"}`}
                      style={{ width: `${budgetPct}%` }}
                    />
                  </div>
                </div>

                {receipt && (
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5 grid grid-cols-2 gap-1.5 text-[11px]">
                    {[
                      ["Allergens", receipt.allergenCheck],
                      ["Diet", receipt.dietCheck],
                      ["Store Open", receipt.openCheck],
                      ["City Match", receipt.cityCheck],
                    ].map(([label, chk]: any) => (
                      <div key={label} className="flex items-center gap-1.5">
                        {chk.status === "PASS" ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                        )}
                        <span className="truncate">{label}</span>
                      </div>
                    ))}
                  </div>
                )}

                <button
                  onClick={() => sendMessage("yes")}
                  className="w-full rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs py-2 cursor-pointer"
                >
                  Confirm &amp; Place Order (₹{cart.total_inr})
                </button>
              </div>
            )}
          </div>

          {/* Live MCP Wire & Guardrail Inspector */}
          <div className="flex-1 min-h-0 p-4 overflow-y-auto space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <ShieldAlert className="h-4 w-4 text-amber-400" />
              MCP Wire &amp; Guardrail Inspector
            </h3>

            {liveTrace.map((t) => (
              <div
                key={t.id}
                className={`rounded-lg border px-2.5 py-2 text-[11px] ${
                  t.guardrailBlocked
                    ? "border-rose-500/40 bg-rose-500/10"
                    : "border-slate-800 bg-slate-900/70"
                }`}
              >
                <div className="flex items-center justify-between font-mono">
                  <span className={t.guardrailBlocked ? "text-rose-300 font-semibold" : "text-sky-300 font-semibold"}>
                    MCP → {t.tool}
                  </span>
                  <span className="text-slate-500">{t.durationMs}ms</span>
                </div>
                <div className="text-slate-300 mt-0.5">{t.summary}</div>
              </div>
            ))}

            {auditEvents.slice(0, 8).map((ev) => (
              <div
                key={ev.id}
                className={`rounded-lg border px-2.5 py-2 text-[11px] ${
                  ev.decision === "BLOCK"
                    ? "border-rose-500/40 bg-rose-500/10"
                    : "border-slate-800/80 bg-slate-900/40"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className={ev.decision === "BLOCK" ? "text-rose-300 font-semibold" : "text-emerald-300 font-semibold"}>
                    [{ev.decision}] {ev.reason_code}
                  </span>
                  <span className="text-slate-500">{ev.source}</span>
                </div>
                <div className="text-slate-400 truncate mt-0.5">{JSON.stringify(ev.details)}</div>
              </div>
            ))}
          </div>
        </aside>
      </div>

      {/* Profile Modal */}
      {showProfileModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50">
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold">Dietary &amp; Delivery Profile</h3>
              <button onClick={() => setShowProfileModal(false)} className="cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
            <ProfileEditor user={user} onSave={handleSaveProfile} />
          </div>
        </div>
      )}

      {/* Group Order Modal (Bonus) */}
      {showGroupModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50">
          <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold flex items-center gap-2">
                <Users className="h-4 w-4 text-indigo-400" /> Group Order (Intersection Safety)
              </h3>
              <button onClick={() => setShowGroupModal(false)} className="cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>

            {!groupData ? (
              <div className="space-y-3 text-sm">
                <button
                  onClick={handleCreateGroup}
                  className="w-full rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white font-semibold py-2 cursor-pointer"
                >
                  Create Group Link ({cart?.restaurant?.name || "R001"})
                </button>
                <div className="flex gap-2">
                  <input
                    value={groupJoinCode}
                    onChange={(e) => setGroupJoinCode(e.target.value)}
                    placeholder="Enter group code..."
                    className="flex-1 rounded-lg bg-slate-950 border border-slate-800 px-3 py-2 text-xs"
                  />
                  <button
                    onClick={handleLoadGroup}
                    className="rounded-lg border border-slate-700 px-3 py-2 text-xs cursor-pointer"
                  >
                    Open
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="rounded-xl bg-indigo-500/10 border border-indigo-500/30 p-3 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-indigo-300">Share Code: {groupData.code}</div>
                    <div className="text-slate-300">
                      Shared Intersection: diet=<b>{groupData.shared_policy_intersection.diet}</b>, exclude=[
                      {groupData.shared_policy_intersection.allergens.join(", ") || "none"}]
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const url = `${window.location.origin}/?group=${groupData.code}`;
                      navigator.clipboard?.writeText(url);
                      setCopiedGroupLink(true);
                      setTimeout(() => setCopiedGroupLink(false), 2000);
                    }}
                    className="shrink-0 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                  >
                    {copiedGroupLink ? "Copied!" : "Copy Share Link"}
                  </button>
                </div>

                <div className="space-y-1">
                  <div className="font-semibold text-slate-300">Members ({groupData.members.length})</div>
                  {groupData.members.map((m: any) => (
                    <div key={m.id} className="text-slate-400">
                      • {m.name} ({m.diet}, allergens: {m.allergens.join(", ") || "none"})
                    </div>
                  ))}
                </div>

                <div className="border-t border-slate-800 pt-2 space-y-2">
                  <div className="font-semibold">Add Friend Profile</div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      value={guestForm.name}
                      onChange={(e) => setGuestForm({ ...guestForm, name: e.target.value })}
                      className="rounded bg-slate-950 border border-slate-800 px-2 py-1"
                    />
                    <select
                      value={guestForm.diet}
                      onChange={(e) => setGuestForm({ ...guestForm, diet: e.target.value })}
                      className="rounded bg-slate-950 border border-slate-800 px-2 py-1"
                    >
                      {DIETS.map((d) => (
                        <option key={d}>{d}</option>
                      ))}
                    </select>
                  </div>
                  <button
                    onClick={handleAddGuest}
                    className="rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5 text-indigo-300 cursor-pointer"
                  >
                    + Join Friend
                  </button>
                </div>

                <div className="border-t border-slate-800 pt-2 space-y-2">
                  <div className="font-semibold">Add Dish to Group (e.g. D0001)</div>
                  <div className="flex gap-2 items-center">
                    <input
                      value={groupDishId}
                      onChange={(e) => setGroupDishId(e.target.value)}
                      placeholder="Dish ID (e.g. D0001)"
                      className="flex-1 rounded bg-slate-950 border border-slate-800 px-2 py-1"
                    />
                    <label className="flex items-center gap-1">
                      <input type="checkbox" checked={groupShared} onChange={(e) => setGroupShared(e.target.checked)} />
                      Shared
                    </label>
                    <button
                      onClick={handleAddGroupDish}
                      className="rounded bg-emerald-500 text-slate-950 font-semibold px-3 py-1 cursor-pointer"
                    >
                      Add
                    </button>
                  </div>
                </div>

                {groupData.items.length > 0 && (
                  <div className="border-t border-slate-800 pt-2">
                    {groupData.items.map((it: any) => (
                      <div key={it.id} className="flex justify-between py-0.5">
                        <span>
                          {it.dish_name} ({it.is_shared ? "Shared" : it.member_name})
                        </span>
                        <span>₹{it.price}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {groupError && <div className="text-xs text-rose-400">{groupError}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

function ProfileEditor({
  user,
  onSave,
}: {
  user: UserProfile;
  onSave: (patch: Partial<UserProfile>) => void;
}) {
  const [city, setCity] = useState(user.city);
  const [address, setAddress] = useState(user.address);
  const [diet, setDiet] = useState<UserProfile["diet"]>(user.diet);
  const [allergens, setAllergens] = useState<string[]>(user.allergens);
  const [budget, setBudget] = useState(user.defaultBudgetInr);

  function toggleAllergen(a: string) {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  }

  return (
    <div className="space-y-3 text-sm">
      <div className="grid grid-cols-2 gap-2">
        <label className="space-y-1 text-xs">
          <span className="text-slate-400">City</span>
          <select
            value={city}
            onChange={(e) => setCity(e.target.value)}
            className="w-full rounded-lg bg-slate-950 border border-slate-800 px-2.5 py-2"
          >
            {CITIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-xs">
          <span className="text-slate-400">Diet</span>
          <select
            value={diet}
            onChange={(e) => setDiet(e.target.value as any)}
            className="w-full rounded-lg bg-slate-950 border border-slate-800 px-2.5 py-2"
          >
            {DIETS.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        </label>
      </div>

      <label className="block space-y-1 text-xs">
        <span className="text-slate-400">Address</span>
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          className="w-full rounded-lg bg-slate-950 border border-slate-800 px-2.5 py-2"
        />
      </label>

      <label className="block space-y-1 text-xs">
        <span className="text-slate-400">Default Budget (₹)</span>
        <input
          type="number"
          value={budget}
          onChange={(e) => setBudget(Number(e.target.value))}
          className="w-full rounded-lg bg-slate-950 border border-slate-800 px-2.5 py-2"
        />
      </label>

      <div className="space-y-1 text-xs">
        <span className="text-slate-400">Allergens (hard-blocked in code)</span>
        <div className="flex flex-wrap gap-1.5">
          {ALLERGEN_OPTIONS.map((a) => (
            <button
              type="button"
              key={a}
              onClick={() => toggleAllergen(a)}
              className={`px-2.5 py-1 rounded-full border cursor-pointer ${
                allergens.includes(a)
                  ? "border-rose-500 bg-rose-500/20 text-rose-300"
                  : "border-slate-700 bg-slate-800 text-slate-300"
              }`}
            >
              {a}
            </button>
          ))}
        </div>
      </div>

      <button
        type="button"
        onClick={() => onSave({ city, address, diet, allergens, defaultBudgetInr: budget })}
        className="w-full rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold py-2 cursor-pointer"
      >
        Save Profile
      </button>
    </div>
  );
}
