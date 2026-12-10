import { expect, open, test } from "nsh/test";
import { parseSettingsSnapshot, serializeSettingsSnapshot } from "../../ui/state";
import {
  detectPetTrigger,
  resolvePetSignal,
  type PetSessionSample,
  type SessionEdgeSnapshot,
} from "../../ui/workspace/Sidebar";

function sample(id: string, title: string, runtime: PetSessionSample["runtime"], active = false): PetSessionSample {
  return {
    tab: { id, title, groupId: null, pinned: false, cwd: "~" },
    runtime,
    active,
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
    status: { state: "hostError", label: "Terminal failed", pendingCount: 0 },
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
