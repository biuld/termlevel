import { signal } from "nsh";
import { remapPathPrefix } from "../editor/buffer-store/eol";

export interface JumpLocation {
  path: string;
  line: number;
  column: number;
}

const MAX_HISTORY = 50;
const MIN_LINE_DELTA = 5;

function sameSpot(a: JumpLocation, b: JumpLocation): boolean {
  return a.path === b.path && Math.abs(a.line - b.line) < MIN_LINE_DELTA;
}

/**
 * Per-scope cursor navigation stack supporting Back (`⌃-`) and Forward (`⌃⇧-`)
 * across files, Go to Definition, Go to Line, and Go to Symbol jumps.
 */
export function createJumpHistory() {
  const entries: JumpLocation[] = [];
  let cursor = -1;
  const canBackSig = signal(false);
  const canForwardSig = signal(false);

  function syncFlags() {
    canBackSig.set(cursor > 0);
    canForwardSig.set(cursor >= 0 && cursor < entries.length - 1);
  }

  function push(loc: JumpLocation) {
    if (!loc.path) return;
    const normalized: JumpLocation = {
      path: loc.path,
      line: Math.max(1, loc.line),
      column: Math.max(1, loc.column),
    };
    const current = cursor >= 0 ? entries[cursor] : undefined;
    if (current && sameSpot(current, normalized)) {
      entries[cursor] = normalized;
      syncFlags();
      return;
    }
    if (cursor < entries.length - 1) {
      entries.splice(cursor + 1);
    }
    entries.push(normalized);
    if (entries.length > MAX_HISTORY) {
      entries.shift();
    }
    cursor = entries.length - 1;
    syncFlags();
  }

  /** Records `origin` (before jumping) and `destination` (after jumping). */
  function recordJump(origin: JumpLocation | null, destination: JumpLocation) {
    if (origin && origin.path) push(origin);
    push(destination);
  }

  function back(current: JumpLocation | null): JumpLocation | null {
    if (current && current.path) {
      const atCursor = cursor >= 0 ? entries[cursor] : undefined;
      if (!atCursor || !sameSpot(atCursor, current)) {
        push(current);
      }
    }
    if (cursor <= 0) return null;
    cursor--;
    syncFlags();
    return entries[cursor] ?? null;
  }

  function forward(): JumpLocation | null {
    if (cursor < 0 || cursor >= entries.length - 1) return null;
    cursor++;
    syncFlags();
    return entries[cursor] ?? null;
  }

  function renamePrefix(from: string, to: string) {
    for (let i = 0; i < entries.length; i++) {
      const mapped = remapPathPrefix(entries[i].path, from, to);
      if (mapped !== entries[i].path) {
        entries[i] = { ...entries[i], path: mapped };
      }
    }
  }

  function clear() {
    entries.length = 0;
    cursor = -1;
    syncFlags();
  }

  return {
    canBack: () => canBackSig(),
    canForward: () => canForwardSig(),
    push,
    recordJump,
    back,
    forward,
    renamePrefix,
    clear,
  };
}

export type JumpHistory = ReturnType<typeof createJumpHistory>;
