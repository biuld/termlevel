import { mount, signal, View } from "nsh";
import { FilesPanel } from "../../../ui/files/FilesPanel";
import { nativeFileTransport } from "../../../ui/files/native-files";
import type { FilesLeave } from "../../../ui/workspace/state/files";

mount(() => {
  const openTabs = signal<string[]>([]);
  const selected = signal<string | null>(null);
  const expanded = signal<string[]>([]);
  const treeOpen = signal(true);
  return <View class="flex-1">
    <FilesPanel root="/tmp/termlevel-file-preview-test" selected={selected()} openTabs={openTabs()}
      expanded={expanded()} showHidden={false} treeOpen={treeOpen()}
      transport={nativeFileTransport} onShowHidden={() => {}} onTreeOpen={treeOpen.set}
      onExpanded={expanded.set}
      onOpenTab={(path) => {
        if (!openTabs().includes(path)) openTabs.update((tabs) => [...tabs, path]);
        selected.set(path);
      }}
      onSelectTab={selected.set}
      onCloseTab={(path) => {
        const next = openTabs().filter((item) => item !== path);
        openTabs.set(next);
        if (selected() === path) selected.set(next[0] ?? null);
      }}
      onReorderTabs={openTabs.set}
      onCloseFiles={() => {}}
      onOpenTerminal={() => {}} notify={() => {}} filesUnsaved={signal(false)}
      filesLeave={signal<FilesLeave | null>(null)} releaseFiles={() => {}} />
  </View>;
});
