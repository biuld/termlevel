import { mount, signal, Text, View } from "nsh";
import { Button, type DiffViewRef } from "nsh/base";
import { ChangeDiffPane } from "../../../ui/files/workspace";
import type { GitTransport } from "../../../ui/git/git-types";

const manyLines = Array.from({ length: 80 }, (_, i) => `+const row${i + 1} = ${i + 1};`).join("\n");
const samplePatch = [
  "diff --git a/src/demo.ts b/src/demo.ts",
  "--- a/src/demo.ts",
  "+++ b/src/demo.ts",
  "@@ -1,3 +1,83 @@",
  "-const spaced = 1;",
  "+const   spaced = 1;",
  " const keep = 2;",
  "-const changed = 'old';",
  "+const changed = 'new';",
  manyLines,
  "",
].join("\n");

const pyOld = [
  '"""Module docstring opening on line 1.',
  "Line 2.",
  "Line 3.",
  "Line 4.",
  "Line 5.",
  "Line 6.",
  "Line 7.",
  "Line 8.",
  '"""',
  "",
  "from typing import ClassVar, Protocol",
  "",
  "class View:",
  "    value: int = 1",
  "",
].join("\n");

const pyNew = [
  '"""Module docstring opening on line 1.',
  "Line 2.",
  "Line 3.",
  "Line 4.",
  "Line 5.",
  "Line 6.",
  "Line 7.",
  "Line 8.",
  '"""',
  "",
  "from typing import ClassVar, Literal, Protocol",
  "",
  "class View:",
  "    value: int = 2",
  "",
].join("\n");

const pyPatch = [
  "diff --git a/src/views.py b/src/views.py",
  "--- a/src/views.py",
  "+++ b/src/views.py",
  '@@ -9,6 +9,6 @@',
  ' """',
  " ",
  "-from typing import ClassVar, Protocol",
  "+from typing import ClassVar, Literal, Protocol",
  " ",
  " class View:",
  "-    value: int = 1",
  "+    value: int = 2",
  "",
].join("\n");

const git: GitTransport = {
  status: async () => ({
    repo: true, root: "/repo", branch: "main", detached: false, ahead: 0, behind: 0,
    changes: [], truncated: false,
  }),
  diff: async (_root, path) => (path.endsWith(".py") ? pyPatch : samplePatch),
  diffContent: async (_root, path) => (
    path.endsWith(".py")
      ? { patch: pyPatch, oldText: pyOld, newText: pyNew }
      : { patch: samplePatch, oldText: null, newText: null }
  ),
  log: async () => ({ commits: [], hasMore: false, truncated: false }),
  commit: async () => { throw new Error("unused"); },
  branches: async () => ({ branches: [] }),
  worktrees: async () => ({ worktrees: [] }),
  fetch: async () => "",
  pull: async () => "",
  push: async () => "",
  checkout: async () => "",
  createBranch: async () => "",
  deleteBranch: async () => "",
  addWorktree: async () => "",
  removeWorktree: async () => "",
  lockWorktree: async () => "",
  unlockWorktree: async () => "",
  pruneWorktrees: async () => "",
};

mount(() => {
  const ignoreWhitespace = signal(false);
  const mounted = signal(true);
  const useFullPython = signal(false);
  const savedY = signal(0);
  const observedY = signal(-1);
  const revealRequest = signal<{ line: number; nonce: number } | null>(null);
  const consumedCount = signal(0);
  let revealNonce = 0;
  let diffRef: DiffViewRef | null = null;

  return <View class="absolute inset-0 flex-col bg-terminal-background">
    <View class="h-8 shrink-0 flex-row items-center gap-2 px-2">
      <Button class="h-7 px-2" testID="diff-scroll-down" onPress={() => {
        diffRef?.setScrollOffset({ x: 0, y: 240 });
      }}>Scroll diff</Button>
      <Button class="h-7 px-2" testID="diff-toggle-mount" onPress={() => mounted.update((v) => !v)}>Toggle mount</Button>
      <Button class="h-7 px-2" testID="diff-toggle-python" onPress={() => useFullPython.update((v) => !v)}>Toggle python</Button>
      <Button class="h-7 px-2" testID="diff-reveal-line-0" onPress={() => {
        revealRequest.set({ line: 0, nonce: ++revealNonce });
      }}>Reveal line 0</Button>
      <Button class="h-7 px-2" testID="diff-reveal-line-60" onPress={() => {
        revealRequest.set({ line: 60, nonce: ++revealNonce });
      }}>Reveal line 60</Button>
      <Button class="h-7 px-2" testID="diff-read-offset" onPress={() => {
        void diffRef?.scrollOffset().then((offset) => observedY.set(Math.round(offset.y)));
      }}>Read offset</Button>
    </View>
    <View class="h-6 shrink-0 flex-row items-center gap-3 px-2">
      <Text testID="diff-ws-state">{`ws:${ignoreWhitespace()}`}</Text>
      <Text testID="diff-saved-y">{`saved-y:${Math.round(savedY())}`}</Text>
      <Text testID="diff-observed-y">{`observed-y:${observedY()}`}</Text>
      <Text testID="diff-reveal-consumed">{`reveal-consumed:${consumedCount()}`}</Text>
    </View>
    <If when={mounted()}>
      <Each of={[useFullPython() ? "src/views.py" : "src/demo.ts"]} key={(v) => v}>{(filePath) =>
        <ChangeDiffPane
          git={git}
          repoRoot="/repo"
          path={filePath()}
          layout={() => "unified"}
          ignoreWhitespace={ignoreWhitespace}
          onToggleIgnoreWhitespace={() => ignoreWhitespace.update((v) => !v)}
          getScrollY={() => savedY()}
          onScrollChange={(y) => savedY.set(y)}
          revealLine={revealRequest}
          onConsumeRevealLine={(nonce) => {
            if (revealRequest()?.nonce === nonce) {
              revealRequest.set(null);
              consumedCount.update((n) => n + 1);
            }
          }}
          diffRef={(ref) => { diffRef = ref; }}
          refreshTick={() => 0}
          active={() => true} />
      }</Each>
    </If>
  </View>;
});
