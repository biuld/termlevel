import { expect, open, test } from "nsh/test";
import { parseSettingsSnapshot, serializeSettingsSnapshot } from "../../ui/state";
import {
  advancePetTracker,
  createPetTracker,
  detectPetTrigger,
  pickPetActivationTarget,
  resolvePetSignal,
  trackerResolveOptions,
  type PetSessionSample,
  type SessionEdgeSnapshot,
} from "../../ui/workspace/Sidebar";

function sample(
  id: string,
  title: string,
  runtime: PetSessionSample["runtime"],
  active = false,
  context: string | null = null,
): PetSessionSample {
  return {
    tab: { id, title, groupId: null, pinned: false, cwd: "~" },
    runtime,
    active,
    context,
  };
}

test("resolvePetSignal ranks OSC 7501, 9;4, bell and host errors by priority", () => {
  expect(resolvePetSignal([]).mood).toBe("idle");

  const idle = sample("s1", "shell", { status: { state: "idle", label: "Idle", pendingCount: 0 } }, true);
  const working = sample("s2", "build", {
    statusRevision: 3,
    status: {
      state: "working",
      label: "Working",
      app: "codex",
      detail: "Running tests",
      pendingCount: 0,
      progress: { source: "osc9", state: "set", percent: 42, indeterminate: false, animate: false, label: "42%" },
    },
  });
  const blocked = sample("s3", "deploy", {
    statusRevision: 2,
    status: { state: "blocked", label: "Needs approval", app: "claude-code", detail: "Apply patch?", pendingCount: 1 },
  });
  const hostErr = sample("s4", "broken", {
    state: "error",
    error: "PTY closed",
    status: { state: "hostError", label: "Terminal error", pendingCount: 0 },
  });

  const whileWorking = resolvePetSignal([idle, working]);
  expect(whileWorking.mood).toBe("working");
  expect(whileWorking.sourceTabId).toBe("s2");
  expect(whileWorking.progress).toBe(42);
  expect(whileWorking.progressState).toBe("normal");
  const workingProgressed = resolvePetSignal([
    idle,
    sample("s2", "build", {
      statusRevision: 3,
      status: {
        state: "working",
        label: "Working",
        app: "codex",
        detail: "Running tests",
        pendingCount: 0,
        progress: { source: "osc9", state: "set", percent: 65, indeterminate: false, animate: false, label: "65%" },
      },
    }),
  ]);
  expect(workingProgressed.activityKey).not.toBe(whileWorking.activityKey);

  const whileBlocked = resolvePetSignal([idle, working, blocked]);
  expect(whileBlocked.mood).toBe("blocked");
  expect(whileBlocked.sourceTabId).toBe("s3");
  expect(whileBlocked.pendingCount).toBe(2);

  const whileHostErr = resolvePetSignal([idle, working, blocked, hostErr]);
  expect(whileHostErr.mood).toBe("error");
  expect(whileHostErr.sourceTabId).toBe("s4");
});

test("resolvePetSignal maps OSC 9;4 pause and standalone progress states", () => {
  const paused = sample("s1", "cargo", {
    progress: { state: "pause", percent: 60 },
    status: {
      state: "working",
      label: "Working",
      pendingCount: 0,
      progress: { source: "osc9", state: "pause", percent: 60, indeterminate: false, animate: false, label: "Paused 60%" },
    },
  });
  const res = resolvePetSignal([paused]);
  expect(res.mood).toBe("paused");
  expect(res.progress).toBe(60);
  expect(res.progressState).toBe("paused");

  const bellOnly = sample("s2", "ping", { bell: true });
  const bellRes = resolvePetSignal([bellOnly]);
  expect(bellRes.mood).toBe("idle");
  expect(bellRes.sourceTabId).toBe("s2");
  expect(bellRes.label).toBe("Bell");
});

test("detectPetTrigger emits edge-only reactions for done, bell and OSC 133 failures", () => {
  const map = new Map<string, SessionEdgeSnapshot>();
  const initial = [
    sample("s1", "agent", { statusRevision: 1, status: { state: "working", label: "Working", pendingCount: 0 } }),
  ];

  // Initial seed never fires stale triggers.
  expect(detectPetTrigger(map, initial, false)).toBeNull();

  // Same snapshot produces no duplicate trigger.
  expect(detectPetTrigger(map, initial, true)).toBeNull();

  // Transition to OSC 7501 done fires "done" once.
  const doneSnap = [
    sample("s1", "agent", { statusRevision: 2, status: { state: "done", label: "Done", pendingCount: 0 } }),
  ];
  expect(detectPetTrigger(map, doneSnap, true)).toBe("done");
  expect(detectPetTrigger(map, doneSnap, true)).toBeNull();

  // Bell rising edge fires "bell".
  const bellSnap = [
    sample("s1", "agent", { statusRevision: 2, status: { state: "done", label: "Done", pendingCount: 0 }, bell: true }),
  ];
  expect(detectPetTrigger(map, bellSnap, true)).toBe("bell");

  // OSC 133 commandEnd with non-zero exit code fires "cmd_fail".
  const failSnap = [
    sample("s1", "agent", {
      statusRevision: 2,
      status: { state: "idle", label: "Idle", pendingCount: 0 },
      bell: true,
      shellPhase: "commandEnd",
      lastExitCode: 2,
    }),
  ];
  expect(detectPetTrigger(map, failSnap, true)).toBe("cmd_fail");
});

test("multi-agent PetTracker uses global recency instead of per-session statusRevision and cycles blocked tabs", () => {
  const tracker = createPetTracker();

  // Seed: Tab A is an old long-running session (statusRevision=500), Tab B is brand new (statusRevision=1).
  const tabA = sample("s-a", "codex", {
    statusRevision: 500,
    activity: { state: "blocked", id: "", version: 500, unread: true, pendingCount: 0 },
    status: { state: "blocked", label: "Needs approval", app: "codex", detail: "Apply A?", pendingCount: 0 },
  }, false, "project-a");
  const tabBIdle = sample("s-b", "codex", {
    statusRevision: 1,
    status: { state: "working", label: "Working", app: "codex", pendingCount: 0 },
  }, false, "project-b");
  advancePetTracker(tracker, [tabA, tabBIdle]);

  // Tab B now enters blocked with a much smaller per-session revision (3 < 500).
  const tabBBlocked = sample("s-b", "codex", {
    statusRevision: 3,
    activity: { state: "blocked", id: "", version: 3, unread: true, pendingCount: 0 },
    status: { state: "blocked", label: "Needs approval", app: "codex", detail: "Apply B?", pendingCount: 0 },
  }, false, "project-b");
  advancePetTracker(tracker, [tabA, tabBBlocked]);

  const sig1 = resolvePetSignal([tabA, tabBBlocked], trackerResolveOptions(tracker));
  expect(sig1.sourceTabId).toBe("s-b");
  expect(sig1.sourceContext).toBe("project-b");
  expect(sig1.pendingCount).toBe(2);

  // User clicks Pet -> focuses Tab B and acknowledges it (unread becomes false, blocked remains).
  const tabBRead = sample("s-b", "codex", {
    statusRevision: 3,
    activity: { state: "blocked", id: "", version: 3, unread: false, pendingCount: 0 },
    status: { state: "blocked", label: "Needs approval", app: "codex", detail: "Apply B?", pendingCount: 0 },
  }, true, "project-b");
  advancePetTracker(tracker, [tabA, tabBRead]);

  // Unread blocked Tab A immediately takes precedence over acknowledged Tab B.
  const sig2 = resolvePetSignal([tabA, tabBRead], trackerResolveOptions(tracker));
  expect(sig2.sourceTabId).toBe("s-a");
  expect(pickPetActivationTarget(sig2, "s-b")?.tabId).toBe("s-a");

  // Once all three blocked tabs are acknowledged, clicking Pet cycles through all of them.
  const tabARead = sample("s-a", "codex", {
    statusRevision: 500,
    activity: { state: "blocked", id: "", version: 500, unread: false, pendingCount: 0 },
    status: { state: "blocked", label: "Needs approval", app: "codex", detail: "Apply A?", pendingCount: 0 },
  }, false, "project-a");
  const tabCRead = sample("s-c", "claude", {
    statusRevision: 10,
    activity: { state: "blocked", id: "", version: 10, unread: false, pendingCount: 0 },
    status: { state: "blocked", label: "Needs an answer", app: "claude-code", detail: "Pick?", pendingCount: 0 },
  }, false, "project-c");
  advancePetTracker(tracker, [tabARead, tabBRead, tabCRead]);
  const sig3 = resolvePetSignal([tabARead, tabBRead, tabCRead], trackerResolveOptions(tracker));
  const order = sig3.targets.map((t) => t.tabId);
  expect(order.length).toBe(3);

  const firstClick = pickPetActivationTarget(sig3, order[0]!);
  expect(firstClick?.tabId).toBe(order[1]);
  expect(firstClick?.cycling).toBe(true);
  const secondClick = pickPetActivationTarget(sig3, order[1]!);
  expect(secondClick?.tabId).toBe(order[2]);
  const thirdClick = pickPetActivationTarget(sig3, order[2]!);
  expect(thirdClick?.tabId).toBe(order[0]);
});

test("Pet activation follows recent done/cmd_fail triggers and skips offline tabs", () => {
  const tracker = createPetTracker();
  const workingA = sample("s-a", "agent-a", {
    statusRevision: 1,
    activity: { state: "working", id: "", version: 1, unread: true, pendingCount: 0 },
    status: { state: "working", label: "Working", app: "codex", pendingCount: 0 },
  }, false, "repo-a");
  const workingB = sample("s-b", "agent-b", {
    statusRevision: 10,
    activity: { state: "working", id: "", version: 10, unread: true, pendingCount: 0 },
    status: { state: "working", label: "Working", app: "claude-code", pendingCount: 0 },
  }, true, "repo-b");
  const offlineC = sample("s-c", "remote-agent", {
    state: "disconnected",
    statusRevision: 99,
    status: { state: "blocked", label: "Needs approval", app: "codex", pendingCount: 0 },
  }, false, "devbox");
  advancePetTracker(tracker, [workingA, workingB, offlineC]);

  // Offline remote tab is excluded even if stale blocked status remained.
  const whileWorking = resolvePetSignal([workingA, workingB, offlineC], trackerResolveOptions(tracker));
  expect(whileWorking.targets.map((t) => t.tabId)).not.toContain("s-c");
  expect(whileWorking.pendingCount).toBe(0);

  // Tab A finishes while Tab B keeps working: trigger points click to Tab A, not Tab B.
  const doneA = sample("s-a", "agent-a", {
    statusRevision: 2,
    activity: { state: "done", id: "", version: 2, unread: true, pendingCount: 0 },
    status: { state: "done", label: "Done", app: "codex", pendingCount: 0 },
  }, false, "repo-a");
  const triggerEvent = advancePetTracker(tracker, [doneA, workingB, offlineC]);
  expect(triggerEvent?.trigger).toBe("done");
  expect(triggerEvent?.sourceTabId).toBe("s-a");

  const sigAfterDone = resolvePetSignal([doneA, workingB, offlineC], trackerResolveOptions(tracker));
  expect(sigAfterDone.sourceTabId).toBe("s-b");
  const clickTarget = pickPetActivationTarget(sigAfterDone, "s-b", triggerEvent, new Set(["s-a", "s-b", "s-c"]));
  expect(clickTarget?.tabId).toBe("s-a");
  expect(clickTarget?.fromTrigger).toBe(true);

  // Same done version with bumped revision does not re-trigger done celebration.
  const doneAUpdated = sample("s-a", "agent-a", {
    statusRevision: 3,
    activity: { state: "done", id: "", version: 2, unread: true, pendingCount: 0 },
    status: { state: "done", label: "Done", app: "codex", detail: "Updated", pendingCount: 0 },
  }, false, "repo-a");
  expect(advancePetTracker(tracker, [doneAUpdated, workingB, offlineC])).toBeNull();

  // OSC 133 command failure on an idle tab becomes a clickable target and clears once focused.
  const idleD = sample("s-d", "shell-d", {
    statusRevision: 0,
    status: { state: "idle", label: "", pendingCount: 0 },
    shellPhase: "output",
  }, false, "repo-d");
  advancePetTracker(tracker, [idleD]);
  const failedD = sample("s-d", "shell-d", {
    statusRevision: 0,
    status: { state: "idle", label: "", pendingCount: 0 },
    shellPhase: "commandEnd",
    lastExitCode: 2,
    lastCommand: "cargo test",
  }, false, "repo-d");
  const failTrigger = advancePetTracker(tracker, [failedD]);
  expect(failTrigger?.trigger).toBe("cmd_fail");
  expect(failTrigger?.sourceTabId).toBe("s-d");
  const sigFailed = resolvePetSignal([failedD], trackerResolveOptions(tracker));
  expect(sigFailed.sourceTabId).toBe("s-d");
  expect(sigFailed.label).toBe("Command failed (exit 2)");

  // Selecting Tab D clears the transient command failure state.
  const failedDFocused = sample("s-d", "shell-d", failedD.runtime, true, "repo-d");
  advancePetTracker(tracker, [failedDFocused]);
  expect(resolvePetSignal([failedDFocused], trackerResolveOptions(tracker)).mood).toBe("idle");
});

test("sidebarPet, sidebarPetId, and sidebarPetHeight settings persist and default cleanly", async () => {
  const parsed = parseSettingsSnapshot(JSON.stringify({ version: 1 }));
  expect(parsed?.sidebarPet).toBe(true);
  expect(parsed?.sidebarPetId).toBeNull();
  expect(parsed?.sidebarPetHeight).toBe(112);

  const clampedLow = parseSettingsSnapshot(JSON.stringify({ version: 1, sidebarPetHeight: 12 }));
  expect(clampedLow?.sidebarPetHeight).toBe(48);
  const clampedHigh = parseSettingsSnapshot(JSON.stringify({ version: 1, sidebarPetHeight: 999 }));
  expect(clampedHigh?.sidebarPetHeight).toBe(320);

  const roundTrip = parseSettingsSnapshot(serializeSettingsSnapshot({
    ...parsed!,
    sidebarPet: false,
    sidebarPetId: "matrix-max",
    sidebarPetHeight: 168,
  }));
  expect(roundTrip?.sidebarPet).toBe(false);
  expect(roundTrip?.sidebarPetId).toBe("matrix-max");
  expect(roundTrip?.sidebarPetHeight).toBe(168);

  const app = await open("./fixtures/RestoreFixture.tsx", {
    platform: "macos" as const,
    width: 1400,
    height: 900,
    colorScheme: "dark" as const,
    modules: { "termlevel/native": { "Runtime.previewMode": true } },
    storage: { workspace: JSON.stringify({ version: 1 }) },
  });
  try {
    await app.waitFor("id:settings");
    await app.press("id:settings");
    await app.waitFor("id:sidebar-pet");
    // Preview mode never scans ~/.codex/pets and shows the preview notice.
    await app.waitFor("id:sidebar-pet-empty");
    await app.press("id:sidebar-pet");
    await app.waitUntil(() => !!app.storage().settings && JSON.parse(app.storage().settings).sidebarPet === false);
  } finally {
    app.dispose();
  }
});

test("sidebar pet hides when the sidebar is collapsed to the 44 pt rail", async () => {
  const app = await open("./fixtures/RestoreFixture.tsx", {
    platform: "macos" as const,
    width: 1400,
    height: 900,
    colorScheme: "dark" as const,
    modules: {
      "termlevel/native": {
        "Runtime.previewMode": false,
        "Sessions.shutdown": () => {},
        "Sessions.settled": true,
        "Pets.list": [{
          id: "matrix-max",
          displayName: "Matrix Max",
          description: "Test pet",
          spritesheetPath: "/tmp/matrix-max.webp",
          spriteVersion: 2,
        }],
        "Pets.directory": "/Users/test/.codex/pets",
      },
    },
    storage: { workspace: JSON.stringify({ version: 1 }) },
  });
  try {
    await app.waitFor("id:sidebar-pet-stage");
    expect(app.shows("id:sidebar-pet-stage")).toBe(true);
    expect(app.shows("id:sidebar-pet-resize")).toBe(true);

    await app.press("id:toggle-sidebar");
    await app.waitUntil(() => !app.shows("id:sidebar-pet-stage"));
    expect(app.count("id:sidebar-pet-stage")).toBe(0);
    expect(app.count("id:sidebar-pet-resize")).toBe(0);

    await app.press("id:toggle-sidebar");
    await app.waitFor("id:sidebar-pet-stage");
    expect(app.shows("id:sidebar-pet-stage")).toBe(true);
    expect(app.shows("id:sidebar-pet-resize")).toBe(true);
    // With a single tab in a 900 pt window, nothing is hidden behind the pet.
    expect(app.shows("id:sidebar-pet-top-border")).toBe(false);
  } finally {
    app.dispose();
  }
});

test("sidebar pet shows a top border when session content overflows behind it", async () => {
  const manyTabs = Array.from({ length: 18 }, (_, i) => ({
    id: `s-${i + 1}`,
    title: `session-${i + 1}`,
    groupId: null,
    pinned: false,
    cwd: "~",
  }));
  const app = await open("./fixtures/RestoreFixture.tsx", {
    platform: "macos" as const,
    width: 1400,
    height: 520,
    colorScheme: "dark" as const,
    modules: {
      "termlevel/native": {
        "Runtime.previewMode": false,
        "Sessions.shutdown": () => {},
        "Sessions.settled": true,
        "Pets.list": [{
          id: "matrix-max",
          displayName: "Matrix Max",
          description: "Test pet",
          spritesheetPath: "/tmp/matrix-max.webp",
          spriteVersion: 2,
        }],
        "Pets.directory": "/Users/test/.codex/pets",
      },
    },
    storage: {
      workspace: JSON.stringify({
        version: 1,
        groups: [],
        tabs: manyTabs,
        activeId: "s-1",
      }),
    },
  });
  try {
    await app.waitFor("id:sidebar-pet-stage");
    await app.waitFor("id:sidebar-pet-top-border");
    expect(app.shows("id:sidebar-pet-top-border")).toBe(true);
  } finally {
    app.dispose();
  }
});
