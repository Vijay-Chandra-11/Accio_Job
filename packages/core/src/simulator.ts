import { OrderStatus } from "./types.js";

export interface SimulatedOrderState {
  status: OrderStatus;
  elapsedSeconds: number;
  nextTransitionInSeconds: number | null;
  cancellable: boolean;
  progressPct: number;
}

// Deterministic time-derived simulator so server restarts never lose order state.
// Stage durations (in seconds): PLACED (0-20s) -> ACCEPTED (20-50s) -> PREPARING (50-100s) -> OUT_FOR_DELIVERY (100-160s) -> DELIVERED (>=160s)
export function computeOrderStatus(
  placedAtIso: string,
  nowMs: number = Date.now(),
  statusOverride?: string | null,
  speedMultiplier: number = 1
): SimulatedOrderState {
  if (statusOverride === "CANCELLED") {
    return {
      status: "CANCELLED",
      elapsedSeconds: 0,
      nextTransitionInSeconds: null,
      cancellable: false,
      progressPct: 0,
    };
  }

  const placedMs = new Date(placedAtIso).getTime();
  const elapsedSeconds = Math.max(0, ((nowMs - placedMs) / 1000) * speedMultiplier);

  if (elapsedSeconds < 20) {
    return {
      status: "PLACED",
      elapsedSeconds: Math.round(elapsedSeconds),
      nextTransitionInSeconds: Math.ceil((20 - elapsedSeconds) / speedMultiplier),
      cancellable: true,
      progressPct: 20,
    };
  }
  if (elapsedSeconds < 50) {
    return {
      status: "ACCEPTED",
      elapsedSeconds: Math.round(elapsedSeconds),
      nextTransitionInSeconds: Math.ceil((50 - elapsedSeconds) / speedMultiplier),
      cancellable: true,
      progressPct: 40,
    };
  }
  if (elapsedSeconds < 100) {
    return {
      status: "PREPARING",
      elapsedSeconds: Math.round(elapsedSeconds),
      nextTransitionInSeconds: Math.ceil((100 - elapsedSeconds) / speedMultiplier),
      cancellable: true,
      progressPct: 65,
    };
  }
  if (elapsedSeconds < 160) {
    return {
      status: "OUT_FOR_DELIVERY",
      elapsedSeconds: Math.round(elapsedSeconds),
      nextTransitionInSeconds: Math.ceil((160 - elapsedSeconds) / speedMultiplier),
      cancellable: false,
      progressPct: 85,
    };
  }
  return {
    status: "DELIVERED",
    elapsedSeconds: Math.round(elapsedSeconds),
    nextTransitionInSeconds: null,
    cancellable: false,
    progressPct: 100,
  };
}
