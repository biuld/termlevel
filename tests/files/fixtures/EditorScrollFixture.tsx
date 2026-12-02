import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { createBufferStore, type BufferIO } from "../../../ui/files/editor/buffer-store";
import { createEditorFind } from "../../../ui/files/editor/EditorFindBar";
import { MountedEditor } from "../../../ui/files/editor/MountedEditor";
import type { EditorScrollOffset } from "../../../ui/state/session";

const longText = Array.from({ length: 120 }, (_, i) => `const line${i + 1} = "item-${i + 1}";`).join("\n") + "\n";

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

  return <View class="absolute inset-0 flex-col bg-terminal-background">
    <View class="h-8 shrink-0 flex-row items-center gap-2 px-2">
      <Button class="h-7 px-2" testID="scroll-down" onPress={() => {
        buffers.entry("long.ts")?.editor()?.setScrollOffset({ x: 0, y: 260 });
      }}>Scroll down</Button>
      <Button class="h-7 px-2" testID="toggle-mount" onPress={() => mounted.update((v) => !v)}>Toggle mount</Button>
      <Button class="h-7 px-2" testID="toggle-find" onPress={() => find.open.update((v) => !v)}>Toggle find</Button>
      <Button class="h-7 px-2" testID="toggle-replace" onPress={() => find.showReplace.update((v) => !v)}>Toggle replace</Button>
      <Button class="h-7 px-2" testID="read-offset" onPress={() => {
        void buffers.entry("long.ts")?.editor()?.scrollOffset().then((offset) => {
          observedOffset.set(Math.round(offset.y));
        });
      }}>Read offset</Button>
      <Text testID="saved-y">{`saved-y:${Math.round(saved().y)}`}</Text>
      <Text testID="observed-y">{`observed-y:${observedOffset()}`}</Text>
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
