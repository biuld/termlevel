import { mount, signal, Text, View } from "nsh";
import { Button, type DiffViewRef } from "nsh/base";
import { ChangeDiffPane } from "../../../ui/files/workspace/ChangeDiffPane";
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

const git: GitTransport = {
  status: async () => ({
    repo: true, root: "/repo", branch: "main", detached: false, ahead: 0, behind: 0,
    changes: [], truncated: false,
  }),
  diff: async () => samplePatch,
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
  const savedY = signal(0);
  const observedY = signal(-1);
  let diffRef: DiffViewRef | null = null;

  return <View class="absolute inset-0 flex-col bg-terminal-background">
    <View class="h-8 shrink-0 flex-row items-center gap-2 px-2">
      <Button class="h-7 px-2" testID="diff-scroll-down" onPress={() => {
        diffRef?.setScrollOffset({ x: 0, y: 240 });
      }}>Scroll diff</Button>
      <Button class="h-7 px-2" testID="diff-toggle-mount" onPress={() => mounted.update((v) => !v)}>Toggle mount</Button>
      <Button class="h-7 px-2" testID="diff-read-offset" onPress={() => {
        void diffRef?.scrollOffset().then((offset) => observedY.set(Math.round(offset.y)));
      }}>Read offset</Button>
      <Text testID="diff-ws-state">{`ws:${ignoreWhitespace()}`}</Text>
      <Text testID="diff-saved-y">{`saved-y:${Math.round(savedY())}`}</Text>
      <Text testID="diff-observed-y">{`observed-y:${observedY()}`}</Text>
    </View>
    <If when={mounted()}>
      <ChangeDiffPane
        git={git}
        repoRoot="/repo"
        path="src/demo.ts"
        layout={() => "unified"}
        ignoreWhitespace={ignoreWhitespace}
        onToggleIgnoreWhitespace={() => ignoreWhitespace.update((v) => !v)}
        getScrollY={() => savedY()}
        onScrollChange={(y) => savedY.set(y)}
        diffRef={(ref) => { diffRef = ref; }}
        refreshTick={() => 0}
        active={() => true} />
    </If>
  </View>;
});
