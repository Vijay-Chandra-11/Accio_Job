export interface UserProfile {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  diet: "jain" | "veg" | "eggetarian" | "nonveg";
  allergens: string[];
  defaultBudgetInr: number;
}

export interface McpToolTrace {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  durationMs: number;
  ok: boolean;
  guardrailBlocked?: boolean;
  errorCode?: string;
  summary: string;
  result: unknown;
}

export interface SafetyReceipt {
  allowed: boolean;
  allergenCheck: { status: string; reason: string };
  dietCheck: { status: string; reason: string };
  openCheck: { status: string; reason: string };
  cityCheck: { status: string; reason: string };
  budgetCheck: { status: string; reason: string };
  highValueGate: { required: boolean; thresholdInr: number; totalInr: number; reason: string };
  eta: { distanceKm: number; prepMinutes: number; travelMinutes: number; totalEtaMinutes: number };
  subtotalInr: number;
  deliveryFeeInr: number;
  totalInr: number;
}

export async function apiFetch<T = any>(
  path: string,
  token: string | null,
  init: RequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(init.headers as Record<string, string>),
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(path, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export async function streamGenieChat(
  token: string,
  message: string,
  sessionId: string,
  handlers: {
    onToolStart?: (ev: any) => void;
    onToolEnd?: (ev: McpToolTrace) => void;
    onToken?: (delta: string) => void;
    onOrderPlaced?: (order: any) => void;
    onDone?: (payload: any) => void;
  }
): Promise<void> {
  const res = await fetch("/api/genie/chat?stream=true", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ message, sessionId }),
  });

  if (!res.ok || !res.body) {
    throw new Error(`Chat failed (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";

    for (const frame of frames) {
      let eventName = "message";
      let dataStr = "";
      for (const line of frame.split("\n")) {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
      }
      if (!dataStr) continue;
      const parsed = JSON.parse(dataStr);
      if (eventName === "tool_start") handlers.onToolStart?.(parsed);
      else if (eventName === "tool_end") handlers.onToolEnd?.(parsed);
      else if (eventName === "token") handlers.onToken?.(parsed.delta || "");
      else if (eventName === "order_placed") handlers.onOrderPlaced?.(parsed);
      else if (eventName === "done") handlers.onDone?.(parsed);
      else if (eventName === "error") throw new Error(parsed.message || "Stream error");
    }
  }
}
