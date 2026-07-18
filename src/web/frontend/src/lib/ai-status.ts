import type { AiStatus, HealthResponse } from "@/api";
import { INFERRA_HEALTH_QUERY_KEY } from "@/lib/inferra-runtime";
import { useApiQuery } from "@/lib/query";

/**
 * Single source of truth for the AI provider state shown across Overview,
 * Control, Settings, and AI Investigator. Combines `/api/health` (`ai_enabled`)
 * with the provider status endpoint `/api/ai/status` so every surface agrees.
 */

export type UnifiedAiState = "loading" | "disabled" | "ready" | "degraded" | "unknown";

export type UnifiedAiStatus = {
  state: UnifiedAiState;
  label: string;
  tone: "success" | "warning" | "secondary";
  enabled: boolean;
  available: boolean;
  provider?: string;
  model?: string;
  baseUrl?: string;
  reason?: string;
  isLoading: boolean;
};

export function deriveAiState(
  health: Pick<HealthResponse, "ai_enabled"> | null,
  status: AiStatus | null,
  isLoading: boolean,
): UnifiedAiState {
  const enabled = status?.enabled ?? health?.ai_enabled;
  if (enabled === false) return "disabled";
  if (status) return status.available ? "ready" : "degraded";
  if (isLoading) return "loading";
  return enabled === true ? "unknown" : "loading";
}

export function aiStateLabel(state: UnifiedAiState): string {
  switch (state) {
    case "ready":
      return "Ready";
    case "degraded":
      return "Degraded";
    case "disabled":
      return "Off";
    case "loading":
      return "Checking";
    default:
      return "Unknown";
  }
}

export function aiStateTone(state: UnifiedAiState): "success" | "warning" | "secondary" {
  if (state === "ready") return "success";
  if (state === "degraded") return "warning";
  return "secondary";
}

export function useAiStatus(): UnifiedAiStatus {
  // Both queries are shared/deduped with the rest of the console via react-query.
  const health = useApiQuery<HealthResponse>(INFERRA_HEALTH_QUERY_KEY, {
    staleTime: 5_000,
    refetchInterval: 15_000,
  });
  const status = useApiQuery<AiStatus>("/api/ai/status", {
    staleTime: 15_000,
    refetchInterval: 30_000,
  });

  const isLoading = (health.isLoading && !health.data) || (status.isLoading && !status.data);
  const state = deriveAiState(health.data, status.data, isLoading);

  return {
    state,
    label: aiStateLabel(state),
    tone: aiStateTone(state),
    enabled: (status.data?.enabled ?? health.data?.ai_enabled) === true,
    available: status.data?.available === true,
    provider: status.data?.provider,
    model: status.data?.resolved_model ?? status.data?.investigate_model ?? status.data?.model,
    baseUrl: status.data?.base_url,
    reason: status.data?.reason ?? status.data?.error ?? undefined,
    isLoading,
  };
}
