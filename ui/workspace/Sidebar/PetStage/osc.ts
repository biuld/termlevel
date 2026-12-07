import type { Tab, TabRuntime } from "../../state";

export type PetMood = "idle" | "working" | "paused" | "blocked" | "done" | "error";
export type PetTrigger = "done" | "bell" | "cmd_fail" | "poke";
export type PetProgressState = "normal" | "paused" | "error";

export interface PetSessionSample {
  tab: Tab;
  runtime: TabRuntime;
  active: boolean;
}

export interface ResolvedPetSignal {
  mood: PetMood;
  /** Tab driving the active alert or activity; null when all sessions are calm/idle. */
  sourceTabId: string | null;
  sourceTitle: string | null;
  label: string;
  detail: string | null;
  progress: number | null;
  progressState: PetProgressState | null;
  pendingCount: number;
  /** Stable fingerprint of the winning session's OSC state; changes reset pet staleness timers. */
  activityKey: string;
}

export interface SessionEdgeSnapshot {
  statusRevision: number;
  statusState: string;
  bell: boolean;
  shellPhase: string;
  lastExitCode: number | undefined;
}

interface Candidate {
  rank: number;
  revision: number;
  active: boolean;
  mood: PetMood;
  sourceTabId: string;
  sourceTitle: string;
  label: string;
  detail: string | null;
  progress: number | null;
  progressState: PetProgressState | null;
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
  if (status?.app) parts.push(status.app);
  if (status?.detail) parts.push(status.detail);
  else if (runtime.error) parts.push(runtime.error);
  else if (runtime.comment) parts.push(runtime.comment);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function candidateForSession(sample: PetSessionSample): Candidate | null {
  const { tab, runtime, active } = sample;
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
      revision,
      active,
      mood: "error",
      sourceTabId: tab.id,
      sourceTitle: tab.title,
      label: status?.label || "Terminal failed",
      detail,
      progress: null,
      progressState: null,
    };
  }

  if (statusState === "blocked") {
    return {
      rank: 60,
      revision,
      active,
      mood: "blocked",
      sourceTabId: tab.id,
      sourceTitle: tab.title,
      label: status?.label || "Needs attention",
      detail,
      progress,
      progressState,
    };
  }

  if (statusState === "error") {
    return {
      rank: 50,
      revision,
      active,
      mood: "error",
      sourceTabId: tab.id,
      sourceTitle: tab.title,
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
      revision,
      active,
      mood: paused ? "paused" : "working",
      sourceTabId: tab.id,
      sourceTitle: tab.title,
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
        revision,
        active,
        mood: "error",
        sourceTabId: tab.id,
        sourceTitle: tab.title,
        label: "Progress error",
        detail,
        progress,
        progressState: progress !== null ? "error" : null,
      };
    }
    if (rawProgress.state === "pause") {
      return {
        rank: 35,
        revision,
        active,
        mood: "paused",
        sourceTabId: tab.id,
        sourceTitle: tab.title,
        label: progress !== null ? `Paused · ${progress}%` : "Paused",
        detail,
        progress,
        progressState: progress !== null ? "paused" : null,
      };
    }
    if (rawProgress.state === "set" || rawProgress.state === "indeterminate") {
      return {
        rank: 35,
        revision,
        active,
        mood: "working",
        sourceTabId: tab.id,
        sourceTitle: tab.title,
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
      revision,
      active,
      mood: "done",
      sourceTabId: tab.id,
      sourceTitle: tab.title,
      label: status?.label || "Done",
      detail,
      progress: null,
      progressState: null,
    };
  }

  if (runtime.bell) {
    return {
      rank: 10,
      revision,
      active,
      mood: "idle",
      sourceTabId: tab.id,
      sourceTitle: tab.title,
      label: "Bell",
      detail,
      progress: null,
      progressState: null,
    };
  }

  return null;
}

/**
 * Aggregate all candidate sessions' OSC 7501, OSC 9;4, OSC 133 and bell signals
 * into one single-pet state following Termlevel's status priority hierarchy.
 */
export function resolvePetSignal(samples: readonly PetSessionSample[]): ResolvedPetSignal {
  let best: Candidate | null = null;
  let pendingCount = 0;

  for (const sample of samples) {
    const status = sample.runtime.status;
    if (status?.state === "blocked" || status?.state === "error") {
      pendingCount += 1 + (status.pendingCount ?? 0);
    }
    const candidate = candidateForSession(sample);
    if (!candidate) continue;
    if (
      !best
      || candidate.rank > best.rank
      || (candidate.rank === best.rank && candidate.revision > best.revision)
      || (candidate.rank === best.rank && candidate.revision === best.revision && candidate.active && !best.active)
    ) {
      best = candidate;
    }
  }

  if (!best) {
    return {
      mood: "idle",
      sourceTabId: null,
      sourceTitle: null,
      label: "Idle",
      detail: null,
      progress: null,
      progressState: null,
      pendingCount: 0,
      activityKey: "idle",
    };
  }

  return {
    mood: best.mood,
    sourceTabId: best.sourceTabId,
    sourceTitle: best.sourceTitle,
    label: best.label,
    detail: best.detail,
    progress: best.progress,
    progressState: best.progressState,
    pendingCount,
    activityKey: [
      best.sourceTabId,
      best.mood,
      best.revision,
      best.progress ?? "",
      best.progressState ?? "",
      best.detail ?? "",
      pendingCount,
    ].join("|"),
  };
}

/**
 * Compare current session snapshots against previously observed snapshots to
 * emit edge-triggered reactions (`done`, `bell`, `cmd_fail`) once per transition.
 */
export function detectPetTrigger(
  previous: Map<string, SessionEdgeSnapshot>,
  samples: readonly PetSessionSample[],
  seeded: boolean,
): PetTrigger | null {
  let fired: PetTrigger | null = null;
  const seen = new Set<string>();

  for (const { tab, runtime } of samples) {
    seen.add(tab.id);
    const next: SessionEdgeSnapshot = {
      statusRevision: runtime.statusRevision ?? 0,
      statusState: runtime.status?.state ?? "",
      bell: runtime.bell === true,
      shellPhase: runtime.shellPhase ?? "",
      lastExitCode: runtime.lastExitCode,
    };
    const prev = previous.get(tab.id);
    previous.set(tab.id, next);

    if (!seeded || !prev) continue;

    if (!prev.bell && next.bell) {
      fired = fired ?? "bell";
    }
    if (next.statusRevision !== prev.statusRevision && next.statusState === "done") {
      fired = "done";
    }
    if (
      next.shellPhase === "commandEnd"
      && prev.shellPhase !== "commandEnd"
      && typeof next.lastExitCode === "number"
      && next.lastExitCode !== 0
      && next.statusState !== "error"
      && fired === null
    ) {
      fired = "cmd_fail";
    }
  }

  for (const id of previous.keys()) {
    if (!seen.has(id)) previous.delete(id);
  }

  return fired;
}
