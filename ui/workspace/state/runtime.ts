import { signal, untracked, type Signal } from "nsh";
import type { Tab } from "./types";

/**
 * Runtime-only terminal telemetry fields stored per session in dedicated
 * signals so high-frequency OSC updates never clone `tabs()` or trigger
 * workspace persistence serialization.
 */
export type TabRuntime = Pick<
  Tab,
  | "state"
  | "exitCode"
  | "error"
  | "inputWarning"
  | "bell"
  | "progress"
  | "activity"
  | "status"
  | "statusRevision"
  | "shellPhase"
  | "lastCommand"
  | "lastExitCode"
  | "iconName"
  | "context"
  | "comment"
  | "userVars"
  | "mouseShape"
  | "atPrompt"
>;

const RUNTIME_KEYS = new Set<keyof TabRuntime>([
  "state",
  "exitCode",
  "error",
  "inputWarning",
  "bell",
  "progress",
  "activity",
  "status",
  "statusRevision",
  "shellPhase",
  "lastCommand",
  "lastExitCode",
  "iconName",
  "context",
  "comment",
  "userVars",
  "mouseShape",
  "atPrompt",
]);

export function splitTabPatch(patch: Partial<Omit<Tab, "id">>): {
  structural: Partial<Omit<Tab, "id">>;
  runtime: Partial<TabRuntime>;
  hasStructural: boolean;
  hasRuntime: boolean;
} {
  const structural: Record<string, unknown> = {};
  const runtime: Record<string, unknown> = {};
  let hasStructural = false;
  let hasRuntime = false;
  for (const [key, value] of Object.entries(patch)) {
    if (RUNTIME_KEYS.has(key as keyof TabRuntime)) {
      runtime[key] = value;
      hasRuntime = true;
    } else {
      structural[key] = value;
      hasStructural = true;
    }
  }
  return {
    structural: structural as Partial<Omit<Tab, "id">>,
    runtime: runtime as Partial<TabRuntime>,
    hasStructural,
    hasRuntime,
  };
}

export function extractRuntime(tab: Tab): { structural: Tab; runtime: TabRuntime } {
  const { structural, runtime } = splitTabPatch(tab);
  return {
    structural: { ...(structural as Omit<Tab, "id">), id: tab.id },
    runtime,
  };
}

export function createRuntimeRegistry(initial: Map<string, TabRuntime>) {
  const entries = new Map<string, Signal<TabRuntime>>();
  for (const [id, data] of initial) entries.set(id, signal<TabRuntime>(data));

  function ensure(id: string): Signal<TabRuntime> {
    let entry = entries.get(id);
    if (!entry) {
      entry = signal<TabRuntime>({});
      entries.set(id, entry);
    }
    return entry;
  }

  return {
    get(id: string): TabRuntime {
      return ensure(id)();
    },
    peek(id: string): TabRuntime {
      return untracked(() => entries.get(id)?.() ?? {});
    },
    patch(id: string, next: Partial<TabRuntime>) {
      const entry = ensure(id);
      const prev = untracked(() => entry());
      let changed = false;
      for (const [key, value] of Object.entries(next)) {
        if (!Object.is((prev as Record<string, unknown>)[key], value)) {
          changed = true;
          break;
        }
      }
      if (changed) entry.set({ ...prev, ...next });
    },
    seed(id: string, data: TabRuntime) {
      ensure(id).set(data);
    },
    remove(id: string) {
      entries.delete(id);
    },
  };
}

export type RuntimeRegistry = ReturnType<typeof createRuntimeRegistry>;
