import type { TabRuntime } from "../../state";
import {
  isOfflineSession,
  type PetSessionSample,
  type PetTrigger,
  type PetTriggerEvent,
  type ResolvedPetSignal,
  type ResolvePetOptions,
} from "./osc";

export interface SessionEdgeSnapshot {
  statusRevision: number;
  statusState: string;
  activityVersion?: number;
  activityUnread?: boolean;
  progressKey?: string;
  bell: boolean;
  shellPhase: string;
  lastExitCode: number | undefined;
  sessionState?: string;
  changeOrder?: number;
  cmdFailOrder?: number | null;
}

export interface PetTracker {
  snapshots: Map<string, SessionEdgeSnapshot>;
  seeded: boolean;
  order: number;
}

export interface PetActivationTarget {
  tabId: string;
  title: string;
  context: string | null;
  cycling: boolean;
  fromTrigger: boolean;
}

export function createPetTracker(): PetTracker {
  return { snapshots: new Map(), seeded: false, order: 0 };
}

function progressFingerprint(runtime: TabRuntime): string {
  const resolved = runtime.status?.progress;
  const raw = runtime.progress;
  return [
    resolved?.state ?? "",
    resolved?.percent ?? "",
    raw?.state ?? "",
    raw?.percent ?? "",
  ].join(":");
}

/**
 * Update per-tab global recency ordering and detect edge-triggered reactions
 * (`done`, `bell`, `cmd_fail`) along with their source tab.
 */
export function advancePetTracker(
  tracker: PetTracker,
  samples: readonly PetSessionSample[],
): PetTriggerEvent | null {
  let fired: PetTriggerEvent | null = null;
  const seen = new Set<string>();

  for (const sample of samples) {
    const { tab, runtime, active } = sample;
    seen.add(tab.id);
    const prev = tracker.snapshots.get(tab.id);
    const statusRevision = runtime.statusRevision ?? 0;
    const statusState = runtime.status?.state ?? "";
    const activityVersion = runtime.activity?.version;
    const activityUnread = runtime.activity ? runtime.activity.unread !== false : false;
    const progressKey = progressFingerprint(runtime);
    const bell = runtime.bell === true;
    const shellPhase = runtime.shellPhase ?? "";
    const lastExitCode = runtime.lastExitCode;
    const sessionState = runtime.state ?? "";

    const telemetryChanged = !prev
      || prev.statusRevision !== statusRevision
      || prev.statusState !== statusState
      || prev.activityVersion !== activityVersion
      || prev.activityUnread !== activityUnread
      || prev.progressKey !== progressKey
      || prev.bell !== bell
      || prev.sessionState !== sessionState;

    const changeOrder = !prev
      ? (tracker.seeded ? ++tracker.order : 0)
      : telemetryChanged
        ? ++tracker.order
        : (prev.changeOrder ?? 0);

    let cmdFailOrder = prev?.cmdFailOrder ?? null;
    if (
      active
      || isOfflineSession(runtime)
      || shellPhase === "output"
      || statusState === "working"
      || statusState === "blocked"
      || statusState === "done"
      || (shellPhase === "commandEnd" && lastExitCode === 0)
    ) {
      cmdFailOrder = null;
    }

    const enteredDone = !!prev
      && statusState === "done"
      && (
        prev.statusState !== "done"
        || (activityVersion !== undefined && activityVersion !== prev.activityVersion)
      );
    const enteredBell = !!prev && !prev.bell && bell;
    const enteredCmdFail = !!prev
      && shellPhase === "commandEnd"
      && prev.shellPhase !== "commandEnd"
      && typeof lastExitCode === "number"
      && lastExitCode !== 0
      && statusState !== "error";

    if (tracker.seeded && enteredCmdFail && !active) {
      cmdFailOrder = ++tracker.order;
    }

    tracker.snapshots.set(tab.id, {
      statusRevision,
      statusState,
      activityVersion,
      activityUnread,
      progressKey,
      bell,
      shellPhase,
      lastExitCode,
      sessionState,
      changeOrder,
      cmdFailOrder,
    });

    if (!tracker.seeded || !prev || isOfflineSession(runtime)) continue;

    const makeEvent = (trigger: PetTrigger): PetTriggerEvent => ({
      trigger,
      sourceTabId: tab.id,
      sourceTitle: tab.title,
      sourceContext: sample.context ?? null,
      order: changeOrder || cmdFailOrder || tracker.order,
    });

    if (enteredBell && fired === null) {
      fired = makeEvent("bell");
    }
    if (enteredDone) {
      fired = makeEvent("done");
    }
    if (enteredCmdFail && fired === null) {
      fired = makeEvent("cmd_fail");
    }
  }

  for (const id of tracker.snapshots.keys()) {
    if (!seen.has(id)) tracker.snapshots.delete(id);
  }
  tracker.seeded = true;
  return fired;
}

/** Extracts global recency and active command-failure maps from a `PetTracker`. */
export function trackerResolveOptions(tracker: PetTracker): ResolvePetOptions {
  const orderByTab = new Map<string, number>();
  const cmdFailByTab = new Map<string, number>();
  for (const [id, snap] of tracker.snapshots) {
    if (snap.changeOrder !== undefined) orderByTab.set(id, snap.changeOrder);
    if (snap.cmdFailOrder != null) cmdFailByTab.set(id, snap.cmdFailOrder);
  }
  return { orderByTab, cmdFailByTab };
}

/**
 * Resolves which tab clicking the Pet should focus:
 * 1. If a recent reaction animation (`done`/`bell`/`cmd_fail`) came from another
 *    live tab and no newer unread-blocked/host-error superseded it, jump there.
 * 2. Otherwise pick the top candidate; if the user is already viewing a tab in
 *    the top priority tier and more targets exist, cycle to the next tab.
 */
export function pickPetActivationTarget(
  resolved: ResolvedPetSignal,
  activeTabId: string | null,
  recentTrigger?: PetTriggerEvent | null,
  liveTabIds?: ReadonlySet<string>,
): PetActivationTarget | null {
  const targets = resolved.targets;
  const top = targets[0] ?? null;

  if (
    recentTrigger
    && recentTrigger.sourceTabId !== activeTabId
    && (!liveTabIds || liveTabIds.has(recentTrigger.sourceTabId))
  ) {
    const superseded = top !== null
      && top.tabId !== recentTrigger.sourceTabId
      && top.rank >= 65
      && top.changeOrder > recentTrigger.order;
    if (!superseded) {
      return {
        tabId: recentTrigger.sourceTabId,
        title: recentTrigger.sourceTitle,
        context: recentTrigger.sourceContext,
        cycling: false,
        fromTrigger: true,
      };
    }
  }

  if (!top) return null;
  if (targets.length === 1) {
    return {
      tabId: top.tabId,
      title: top.title,
      context: top.context,
      cycling: false,
      fromTrigger: false,
    };
  }

  const topTier = targets.filter((item) => item.rank === top.rank);
  if (topTier.length > 1) {
    const tierIdx = topTier.findIndex((item) => item.tabId === activeTabId);
    if (tierIdx >= 0) {
      const next = topTier[(tierIdx + 1) % topTier.length]!;
      return {
        tabId: next.tabId,
        title: next.title,
        context: next.context,
        cycling: true,
        fromTrigger: false,
      };
    }
    return {
      tabId: top.tabId,
      title: top.title,
      context: top.context,
      cycling: false,
      fromTrigger: false,
    };
  }

  if (top.tabId !== activeTabId) {
    return {
      tabId: top.tabId,
      title: top.title,
      context: top.context,
      cycling: false,
      fromTrigger: false,
    };
  }

  const next = targets[1]!;
  return {
    tabId: next.tabId,
    title: next.title,
    context: next.context,
    cycling: true,
    fromTrigger: false,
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
  const tracker: PetTracker = { snapshots: previous, seeded, order: 0 };
  const event = advancePetTracker(tracker, samples);
  return event?.trigger ?? null;
}
