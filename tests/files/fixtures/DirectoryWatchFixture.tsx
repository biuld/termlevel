import { cleanup, mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Sessions, SessionTerminal } from "termlevel/native";
import { FilesPanel } from "../../../ui/files/FilesPanel";
import { nativeFileTransport } from "../../../ui/files/native-files";
import type { FilesTransport } from "../../../ui/files/types";
import type { FilesLeave } from "../../../ui/workspace/state/files";

mount(() => {
  const session = Sessions.open({ cwd: "/tmp", shell: "/bin/sh" });
  cleanup(() => Sessions.close(session.id));
  const root = `/tmp/termlevel-directory-watch-${Date.now()}-${session.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  const mounted = signal(false);
  const visible = signal(true);
  const expanded = signal<string[]>([]);
  const openTabs = signal<string[]>([]);
  const selected = signal<string | null>(null);
  const directoryBatches = signal(0);
  const fileBatches = signal(0);
  const childReady = signal(false);
  const fileReady = signal(false);
  const pending = signal(false);
  const observed = signal(false);
  const ready = signal(false);
  let block = true;
  let release = () => {};
  const files: FilesTransport = {
    ...nativeFileTransport,
    watchSet: async (id, path, directories) => {
      if (block && directories.includes("src")) {
        pending.set(true);
        await new Promise<void>((resolve) => { release = resolve; });
        pending.set(false);
      }
      const notes = await nativeFileTransport.watchSet!(id, path, directories);
      ready.set(true);
      if (directories.includes("src")) childReady.set(true);
      return notes;
    },
    fileWatchSet: async (id, path, paths) => {
      await nativeFileTransport.fileWatchSet!(id, path, paths);
      if (paths.length > 0) fileReady.set(true);
    },
    fileWatchNext: async (id) => {
      const paths = await nativeFileTransport.fileWatchNext!(id);
      if (paths.length > 0) fileBatches.update((count) => count + 1);
      return paths;
    },
    watchNext: async (id) => {
      const directories = await nativeFileTransport.watchNext!(id);
      if (directories.length > 0) directoryBatches.update((count) => count + 1);
      if (pending() && directories.includes("\0git")) observed.set(true);
      return directories;
    },
  };
  return <View class="absolute inset-0 flex-col">
    <SessionTerminal testID="directory-shell" sessionId={session.id}
      accessibilityLabel="Directory watch test shell" class="h-40 shrink-0" />
    <View class="h-8 shrink-0 flex-row gap-2">
      <Button class="h-8 px-2" testID="directory-show" onPress={() => mounted.set(true)}>Show files</Button>
      <Button class="h-8 px-2" testID="directory-release" onPress={() => { block = false; release(); }}>Finish subscription</Button>
      <Button class="h-8 px-2" testID="directory-visible" onPress={() => visible.set(!visible())}>Toggle visibility</Button>
    </View>
    <Text>{root}</Text>
    <Text>{`directory-batches:${directoryBatches()}`}</Text>
    <Text>{`file-batches:${fileBatches()}`}</Text>
    <If when={childReady()}><Text testID="directory-child-ready">Expanded directory watch ready</Text></If>
    <If when={fileReady()}><Text testID="directory-file-ready">Open file watch ready</Text></If>
    <If when={ready()}><Text testID="directory-ready">Root watch ready</Text></If>
    <If when={pending()}><Text testID="directory-pending">Subdirectory subscription pending</Text></If>
    <If when={observed()}><Text testID="directory-observed">Creation observed before subscription</Text></If>
    <If when={mounted()}>
      <View class="min-h-0 flex-1" style={{ visibility: visible() ? "visible" : "hidden" }}>
        <FilesPanel root={root} selected={selected()} openTabs={openTabs()} expanded={expanded()} visible={visible()}
          showHidden={false} treeOpen={true} transport={files}
          onShowHidden={() => {}} onTreeOpen={() => {}} onExpanded={expanded.set}
          onOpenTab={(path) => {
            if (!openTabs().includes(path)) openTabs.update((tabs) => [...tabs, path]);
            selected.set(path);
          }} onSelectTab={selected.set} onCloseTab={(path) => {
            openTabs.update((tabs) => tabs.filter((tab) => tab !== path));
            if (selected() === path) selected.set(openTabs()[0] ?? null);
          }} onReorderTabs={openTabs.set}
          onCloseFiles={() => {}} onOpenTerminal={() => {}} notify={() => {}}
          filesUnsaved={signal(false)} filesLeave={signal<FilesLeave | null>(null)} releaseFiles={() => {}} />
      </View>
    </If>
  </View>;
});
