import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { createBufferStore, type BufferIO } from "../../../ui/files/editor";
import { createEditorFind } from "../../../ui/files/editor";
import { MountedEditor } from "../../../ui/files/editor";
import type { EditorScrollOffset } from "../../../ui/state";

const longText = [
  "function foldedBlock() {",
  "  const a = 1;",
  "  const b = 2;",
  "  return a + b;",
  "}",
  ...Array.from({ length: 120 }, (_, i) => `const line${i + 1} = "item-${i + 1}";`),
].join("\n") + "\n";

const io: BufferIO = {
  read: async () => ({ text: longText, binary: false, truncated: false, lossy: false, bytes: longText.length, modifiedMs: 1 }),
  save: async (_path, text) => ({ text, binary: false, truncated: false, lossy: false, bytes: text.length, modifiedMs: 2 }),
};

mount(() => {
  const openTabs = signal<readonly string[]>(["long.ts"]);
  const buffers = createBufferStore({
    scopeKey: () => "/repo",
    openTabs,
    activePath: () => "long.ts",
    reveal: () => null,
    io: () => io,
    notify: () => {},
  });
  const find = createEditorFind();
  const mounted = signal(true);
  const saved = signal<EditorScrollOffset>({ x: 0, y: 0 });
  const observedOffset = signal(-1);
  const observedFolds = signal("");

  return <View class="absolute inset-0 flex-col bg-terminal-background">
    <View class="shrink-0 flex-col gap-1 px-2 py-1">
      <View class="h-7 flex-row items-center gap-2">
        <Button class="h-7 px-2" testID="scroll-down" onPress={() => {
          buffers.entry("long.ts")?.editor()?.setScrollOffset({ x: 0, y: 260 });
        }}>Scroll down</Button>
        <Button class="h-7 px-2" testID="toggle-mount" onPress={() => mounted.update((v) => !v)}>Toggle mount</Button>
        <Button class="h-7 px-2" testID="toggle-find" onPress={() => find.open.update((v) => !v)}>Toggle find</Button>
        <Button class="h-7 px-2" testID="toggle-replace" onPress={() => find.showReplace.update((v) => !v)}>Toggle replace</Button>
        <Button class="h-7 px-2" testID="fold-first" onPress={() => {
          buffers.entry("long.ts")?.editor()?.fold(0);
        }}>Fold first</Button>
        <Button class="h-7 px-2" testID="read-folds" onPress={() => {
          void buffers.entry("long.ts")?.editor()?.folds().then((ranges) => {
            observedFolds.set(ranges.map((r) => `${r.startLine}-${r.endLine}`).join(","));
          });
        }}>Read folds</Button>
        <Button class="h-7 px-2" testID="read-offset" onPress={() => {
          void buffers.entry("long.ts")?.editor()?.scrollOffset().then((offset) => {
            observedOffset.set(Math.round(offset.y));
          });
        }}>Read offset</Button>
      </View>
      <View class="h-5 flex-row items-center gap-3">
        <Text testID="saved-y">{`saved-y:${Math.round(saved().y)}`}</Text>
        <Text testID="observed-y">{`observed-y:${observedOffset()}`}</Text>
        <Text testID="observed-folds">{`observed-folds:${observedFolds()}`}</Text>
      </View>
    </View>
    <If when={mounted() && !!buffers.entry("long.ts")?.isLoaded()}>
      <MountedEditor
        id="long.ts"
        entry={buffers.entry("long.ts")!}
        testID="scroll-editor"
        isActive={() => true}
        find={find}
        getScroll={() => saved()}
        onScrollChange={(offset) => saved.set(offset)}
        onSelect={() => {}} />
    </If>
  </View>;
});
