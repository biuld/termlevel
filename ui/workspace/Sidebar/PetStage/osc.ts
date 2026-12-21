import { programAppName } from "../../../shared/notify";
import type { Tab, TabRuntime } from "../../state";

export type PetMood = "idle" | "working" | "paused" | "blocked" | "done" | "error";
export type PetTrigger = "done" | "bell" | "cmd_fail" | "poke";
export type PetProgressState = "normal" | "paused" | "error";

export interface PetSessionSample {
  tab: Tab;
  runtime: TabRuntime;
  active: boolean;
  /** Optional workspace/group/directory/host label to disambiguate same-title tabs. */
  context?: string | null;
}

export interface PetTarget {
  tabId: string;
  title: string;
  context: string | null;
  mood: PetMood;
  label: string;
  rank: number;
  changeOrder: number;
  active: boolean;
}

export interface PetTriggerEvent {
  trigger: PetTrigger;
  sourceTabId: string;
  sourceTitle: string;
  sourceContext: string | null;
  order: number;
}

export interface ResolvedPetSignal {
  mood: PetMood;
  /** Tab driving the active alert or activity; null when all sessions are calm/idle. */
  sourceTabId: string | null;
  sourceTitle: string | null;
  sourceContext: string | null;
  label: string;
  detail: string | null;
  progress: number | null;
  progressState: PetProgressState | null;
  pendingCount: number;
  /** Actionable candidate tabs ordered by urgency, global recency, and inactive-first priority. */
  targets: PetTarget[];
  /** Stable fingerprint of the winning session's OSC state; changes reset pet staleness timers. */
  activityKey: string;
}

export interface ResolvePetOptions {
  /** Global monotonic update order per tab (avoids comparing per-session statusRevision). */
  orderByTab?: ReadonlyMap<string, number>;
  /** Tabs with an unacknowledged OSC 133 non-zero exit code and its global order. */
  cmdFailByTab?: ReadonlyMap<string, number>;
}

interface Candidate {
  rank: number;
  changeOrder: number;
  revision: number;
  active: boolean;
  mood: PetMood;
  sourceTabId: string;
  sourceTitle: string;
  sourceContext: string | null;
  label: string;
  detail: string | null;
  progress: number | null;
  progressState: PetProgressState | null;
}

export function isOfflineSession(runtime: TabRuntime): boolean {
  return runtime.state === "disconnected" || runtime.state === "missing";
}

function progressStateFromResolved(state?: string | null): PetProgressState | null {
  switch (state) {
    case "error": return "error";
    case "pause": return "paused";
    case "set": return "normal";
    default: return null;
  }
}

function formatDetail(runtime: TabRuntime): string | null {
  const status = runtime.status;
  const parts: string[] = [];
  const app = programAppName(status?.app);
  if (app) parts.push(app);
  if (status?.detail) parts.push(status.detail);
  else if (runtime.error) parts.push(runtime.error);
  else if (runtime.comment) parts.push(runtime.comment);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function candidateForSession(
  sample: PetSessionSample,
  changeOrder: number,
  cmdFailOrder: number | undefined,
): Candidate | null {
  const { tab, runtime, active } = sample;
  if (isOfflineSession(runtime)) return null;

  const context = sample.context ?? null;
  const status = runtime.status;
  const statusState = status?.state ?? "";
  const revision = runtime.statusRevision ?? 0;
  const resolvedProgress = status?.progress;
  const progress = typeof resolvedProgress?.percent === "number" ? resolvedProgress.percent : null;
  const progressState = progress !== null ? progressStateFromResolved(resolvedProgress?.state) : null;
  const detail = formatDetail(runtime);

  if (runtime.state === "error" || statusState === "hostError" || statusState === "exited") {
    return {
      rank: 70,
      changeOrder,
      revision,
      active,
      mood: "error",
      sourceTabId: tab.id,
      sourceTitle: tab.title,
      sourceContext: context,
      label: status?.label || "Terminal error",
      detail,
      progress: null,
      progressState: null,
    };
  }

  if (statusState === "blocked") {
    const unread = runtime.activity ? runtime.activity.unread !== false : true;
    return {
      rank: unread ? 65 : 55,
      changeOrder,
      revision,
      active,
      mood: "blocked",
      sourceTabId: tab.id,
      sourceTitle: tab.title,
      sourceContext: context,
      label: status?.label || "Needs input",
      detail,
      progress,
      progressState,
    };
  }

  if (statusState === "error") {
    return {
      rank: 50,
      changeOrder,
      revision,
      active,
      mood: "error",
      sourceTabId: tab.id,
      sourceTitle: tab.title,
      sourceContext: context,
      label: status?.label || "Task failed",
      detail,
      progress,
      progressState,
    };
  }

  if (statusState === "working") {
    const paused = resolvedProgress?.state === "pause" || runtime.progress?.state === "pause";
    return {
      rank: 40,
      changeOrder,
      revision,
      active,
      mood: paused ? "paused" : "working",
      sourceTabId: tab.id,
      sourceTitle: tab.title,
      sourceContext: context,
      label: paused ? "Paused" : (status?.label || "Working"),
      detail,
      progress,
      progressState,
    };
  }

  // Standalone OSC 9;4 progress without an active OSC 7501 working/blocked/error state.
  const rawProgress = runtime.progress;
  if (rawProgress && rawProgress.state !== "remove") {
    if (rawProgress.state === "error") {
      return {
        rank: 45,
        changeOrder,
        revision,
        active,
        mood: "error",
        sourceTabId: tab.id,
        sourceTitle: tab.title,
        sourceContext: context,
        label: "Progress error",
        detail,
        progress,
        progressState: progress !== null ? "error" : null,
      };
    }
    if (rawProgress.state === "pause") {
      return {
        rank: 35,
        changeOrder,
        revision,
        active,
        mood: "paused",
        sourceTabId: tab.id,
        sourceTitle: tab.title,
        sourceContext: context,
        label: progress !== null ? `Paused · ${progress}%` : "Paused",
        detail,
        progress,
        progressState: progress !== null ? "paused" : null,
      };
    }
    if (rawProgress.state === "set" || rawProgress.state === "indeterminate") {
      return {
        rank: 35,
        changeOrder,
        revision,
        active,
        mood: "working",
        sourceTabId: tab.id,
        sourceTitle: tab.title,
        sourceContext: context,
        label: progress !== null ? `Progress ${progress}%` : "Working",
        detail,
        progress,
        progressState: progress !== null ? "normal" : null,
      };
    }
  }

  if (statusState === "done") {
    return {
      rank: 20,
      changeOrder,
      revision,
      active,
      mood: "done",
      sourceTabId: tab.id,
      sourceTitle: tab.title,
      sourceContext: context,
      label: status?.label || "Done",
      detail,
      progress: null,
      progressState: null,
    };
  }

  if (cmdFailOrder !== undefined && typeof runtime.lastExitCode === "number" && runtime.lastExitCode !== 0) {
    return {
      rank: 15,
      changeOrder: cmdFailOrder,
      revision,
      active,
      mood: "error",
      sourceTabId: tab.id,
      sourceTitle: tab.title,
      sourceContext: context,
      label: `Command failed (exit ${runtime.lastExitCode})`,
      detail: runtime.lastCommand ? `$ ${runtime.lastCommand}` : detail,
      progress: null,
      progressState: null,
    };
  }

  if (runtime.bell) {
    return {
      rank: 10,
      changeOrder,
      revision,
      active,
      mood: "idle",
      sourceTabId: tab.id,
      sourceTitle: tab.title,
      sourceContext: context,
      label: "Bell",
      detail,
      progress: null,
      progressState: null,
    };
  }

  return null;
}

function compareCandidates(a: Candidate, b: Candidate): number {
  if (a.rank !== b.rank) return b.rank - a.rank;
  if (a.changeOrder !== b.changeOrder) return b.changeOrder - a.changeOrder;
  // Prefer an unfocused tab over the tab the user is already viewing.
  if (a.active !== b.active) return a.active ? 1 : -1;
  return 0;
}

/**
 * Aggregate all candidate sessions' OSC 7501, OSC 9;4, OSC 133 and bell signals
 * into one single-pet state following Termlevel's status priority hierarchy.
 */
export function resolvePetSignal(
  samples: readonly PetSessionSample[],
  options?: ResolvePetOptions,
): ResolvedPetSignal {
  const candidates: Candidate[] = [];
  let pendingCount = 0;

  for (const sample of samples) {
    if (isOfflineSession(sample.runtime)) continue;
    const status = sample.runtime.status;
    if (status?.state === "blocked" || status?.state === "error") {
      pendingCount += 1 + (status.pendingCount ?? 0);
    }
    const changeOrder = options?.orderByTab?.get(sample.tab.id) ?? 0;
    const cmdFailOrder = options?.cmdFailByTab?.get(sample.tab.id);
    const candidate = candidateForSession(sample, changeOrder, cmdFailOrder);
    if (candidate) candidates.push(candidate);
  }

  candidates.sort(compareCandidates);
  const best = candidates[0] ?? null;

  if (!best) {
    return {
      mood: "idle",
      sourceTabId: null,
      sourceTitle: null,
      sourceContext: null,
      label: "Idle",
      detail: null,
      progress: null,
      progressState: null,
      pendingCount: 0,
      targets: [],
      activityKey: "idle",
    };
  }

  const targets: PetTarget[] = candidates.map((item) => ({
    tabId: item.sourceTabId,
    title: item.sourceTitle,
    context: item.sourceContext,
    mood: item.mood,
    label: item.label,
    rank: item.rank,
    changeOrder: item.changeOrder,
    active: item.active,
  }));

  return {
    mood: best.mood,
    sourceTabId: best.sourceTabId,
    sourceTitle: best.sourceTitle,
    sourceContext: best.sourceContext,
    label: best.label,
    detail: best.detail,
    progress: best.progress,
    progressState: best.progressState,
    pendingCount,
    targets,
    activityKey: [
      best.sourceTabId,
      best.mood,
      best.rank,
      best.changeOrder,
      best.revision,
      best.progress ?? "",
      best.progressState ?? "",
      best.detail ?? "",
      pendingCount,
    ].join("|"),
  };
}
