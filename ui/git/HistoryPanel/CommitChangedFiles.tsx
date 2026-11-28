import { computed, effect, Scroll, signal, Text, token, View } from "nsh";
import { Button, Tree, type TreeEntry } from "nsh/base";
import { Hint, IconButton } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { pathBasename, slugifyId } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { MaterialFileIcon } from "../../shared/material-icons";
import { Type } from "../../shared/type";
import { buildPathTree } from "../changes-tree";
import type { GitCommitDetail, GitCommitFile } from "../git-types";
import { patchLineStatsByFile, statusColor } from "./common";

export function LineDelta(props: { additions: number; deletions: number; binary?: boolean; testID?: string }) {
  return <View testID={props.testID} class="shrink-0 flex-row items-center gap-1">
    <If when={!!props.binary}>
      <Type role="caption" family="mono" tone="subtle-foreground">bin</Type>
    </If>
    <If when={!props.binary}>
      <Text style={{ fontFamily: monoFont(), fontSize: token("text-caption"), color: token("group-green") }}>
        {`+${props.additions}`}
      </Text>
      <Text style={{ fontFamily: monoFont(), fontSize: token("text-caption"), color: token("destructive") }}>
        {`-${props.deletions}`}
      </Text>
    </If>
  </View>;
}

/**
 * Commit changed-files browser supporting Tree view (default) and Flat list view,
 * shared by LiveCommitDetailPane (`detail-views.tsx`) and `PinnedCommitDetailPane`.
 */
export function CommitChangedFiles(props: {
  detail: () => GitCommitDetail | null;
  selectedFile: () => string | null;
  commitStats: () => { additions: number; deletions: number } | null;
  onSelectFile: (path: string) => void;
  onOpenFile: (path: string) => void;
  onContextMenu?: (file: GitCommitFile, event: { pagePosition: { x: number; y: number } }) => void;
  testPrefix?: string;
}) {
  const prefix = props.testPrefix ?? "history-file";
  const viewMode = signal<"tree" | "list">("tree");
  const expanded = signal<string[]>([]);
  const fileTree = computed(() => buildPathTree(props.detail()?.files ?? []));
  const expandedSet = computed(() => new Set(expanded()));
  const statsByPath = computed(() => {
    const current = props.detail();
    const map = new Map<string, { additions: number; deletions: number; binary: boolean }>();
    if (!current) return map;
    let parsed: Map<string, { additions: number; deletions: number }> | null = null;
    for (const file of current.files) {
      if (file.binary) {
        map.set(file.path, { additions: 0, deletions: 0, binary: true });
      } else if (typeof file.additions === "number" || typeof file.deletions === "number") {
        map.set(file.path, { additions: file.additions ?? 0, deletions: file.deletions ?? 0, binary: false });
      } else {
        if (!parsed) parsed = patchLineStatsByFile(current.patch);
        const found = parsed.get(file.path);
        if (found) map.set(file.path, { ...found, binary: false });
      }
    }
    return map;
  });

  // Auto-expand every directory when switching to a different commit.
  let seenOid = "";
  effect(() => {
    const current = props.detail();
    const oid = current?.commit.oid ?? "";
    if (oid !== seenOid) {
      seenOid = oid;
      expanded.set(fileTree().folders);
    }
  });

  const selectedIndex = computed(() => {
    const current = props.detail();
    const path = props.selectedFile();
    if (!current || !path) return -1;
    return current.files.findIndex((file) => file.path === path);
  });

  function renderTreeItem(entry: TreeEntry) {
    const file = fileTree().byId.get(entry.id);
    const open = () => expandedSet().has(entry.id);
    const guides = Array.from({ length: entry.depth }, (_, idx) => idx);
    if (!file) {
      return <View class="relative h-(--height-tree-row) w-full flex-row items-center gap-1.5"
        style={{ paddingLeft: 8 + entry.depth * 14, paddingRight: 8 }}>
        <Each of={guides}>{(level) =>
          <View class="absolute bottom-0 top-0 w-px bg-sidebar-border/60"
            style={{ left: 12 + level() * 14, pointerEvents: "none" }} />
        }</Each>
        <Icon name={open() ? "down" : "chevron"} size={10} color={token("subtle-foreground")} />
        <MaterialFileIcon path={entry.label} folder expanded={open()} size={15} />
        <Type role="body" class="min-w-0 flex-1" lines={1}>{entry.label}</Type>
      </View>;
    }
    const slug = slugifyId(file.path);
    const active = () => props.selectedFile() === file.path;
    const stats = () => statsByPath().get(file.path) ?? null;
    const displayName = file.oldPath
      ? `${pathBasename(file.oldPath, file.oldPath)} → ${entry.label}`
      : entry.label;
    return <View testID={`${prefix}-${slug}`}
      class="group relative h-(--height-tree-row) w-full flex-row items-center gap-1.5"
      style={{ paddingLeft: 8 + entry.depth * 14, paddingRight: 8 }}
      tooltip={<Hint>{file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}</Hint>}
      onPress={(event) => {
        props.onSelectFile(file.path);
        if (event.clickCount >= 2) props.onOpenFile(file.path);
      }}
      onContextMenu={(event) => props.onContextMenu?.(file, event)}>
      <Each of={guides}>{(level) =>
        <View class="absolute bottom-0 top-0 w-px bg-sidebar-border/60"
          style={{ left: 12 + level() * 14, pointerEvents: "none" }} />
      }</Each>
      <View style={{ width: 10 }} />
      <MaterialFileIcon path={file.path} size={15} />
      <Text style={{
        width: 12, textAlign: "center", fontFamily: monoFont(),
        fontSize: token("text-caption"), color: statusColor(file.status),
      }}>{file.status}</Text>
      <Type role="caption" family="mono" tone={active() ? "foreground" : "muted-foreground"}
        class="min-w-0 flex-1" lines={1}>{displayName}</Type>
      <If when={stats()}>{(s) =>
        <LineDelta testID={`${prefix}-stats-${slug}`}
          additions={s().additions} deletions={s().deletions} binary={s().binary} />
      }</If>
      <View class="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
        style={{ opacity: active() ? 1 : undefined }}>
        <Button testID={`${prefix}-open-${slug}`} accessibilityLabel="Open in Files"
          tooltip={<Hint>Open in Files</Hint>}
          onPress={() => props.onOpenFile(file.path)}
          class="h-5 w-5 shrink-0 items-center justify-center rounded-(--radius-control) hover:bg-control-hover active:bg-control-pressed focus-visible:ring-1 ring-ring">
          <Icon name="files" size={12} color={token("icon")} />
        </Button>
      </View>
    </View>;
  }

  function FlatRow(rowProps: { file: () => GitCommitFile }) {
    const file = rowProps.file;
    const active = () => props.selectedFile() === file().path;
    const slug = () => slugifyId(file().path);
    const stats = () => statsByPath().get(file().path) ?? null;
    return <View class="group w-full" onContextMenu={(event) => props.onContextMenu?.(file(), event)}>
      <View testID={`${prefix}-${slug()}`} role="button"
        accessibilityLabel={file().path} accessibilityState={{ selected: active() }}
        onPress={(event) => {
          props.onSelectFile(file().path);
          if (event.clickCount >= 2) props.onOpenFile(file().path);
        }}
        class="h-6 w-full flex-row items-center gap-1.5 px-3 hover:bg-tab-selected active:bg-control-pressed">
        <MaterialFileIcon path={file().path} size={15} />
        <Text style={{
          width: 12, textAlign: "center", fontFamily: monoFont(),
          fontSize: token("text-caption"), color: statusColor(file().status),
        }}>{file().status}</Text>
        <Type role="caption" family="mono" tone={active() ? "foreground" : "muted-foreground"} class="min-w-0 flex-1" lines={1}>
          {file().oldPath ? `${file().oldPath} → ${file().path}` : file().path}
        </Type>
        <If when={stats()}>{(s) =>
          <LineDelta testID={`${prefix}-stats-${slug()}`}
            additions={s().additions} deletions={s().deletions} binary={s().binary} />
        }</If>
        <View class="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
          style={{ opacity: active() ? 1 : undefined }}>
          <Button testID={`${prefix}-open-${slug()}`} accessibilityLabel="Open in Files"
            tooltip={<Hint>Open in Files</Hint>}
            onPress={() => props.onOpenFile(file().path)}
            class="h-5 w-5 shrink-0 items-center justify-center rounded-(--radius-control) hover:bg-control-hover active:bg-control-pressed focus-visible:ring-1 ring-ring">
            <Icon name="files" size={12} color={token("icon")} />
          </Button>
        </View>
      </View>
    </View>;
  }

  return <If when={props.detail()}>{(item) =>
    <View class="h-full min-h-0 flex-col border-t border-border">
      <View class="h-7 shrink-0 flex-row items-center gap-1.5 border-b border-border/60 px-3">
        <Type role="label" class="min-w-0 flex-1">Changed files</Type>
        <If when={!!props.commitStats()}>
          <LineDelta additions={props.commitStats()!.additions} deletions={props.commitStats()!.deletions} />
        </If>
        <Type role="mono">{`${item().files.length}`}</Type>
        <IconButton
          icon={viewMode() === "tree" ? "listFlat" : "listTree"}
          label={viewMode() === "tree" ? "Switch to flat list" : "Switch to tree view"}
          testID={`${prefix}-view-toggle`}
          onPress={() => viewMode.update((mode) => mode === "tree" ? "list" : "tree")} />
      </View>
      <If when={item().files.length > 0 && viewMode() === "tree"}>
        <Tree class="min-h-0 flex-1" listClass="py-1" accessibilityLabel="Changed files"
          items={fileTree().items} expanded={expanded()}
          selected={props.selectedFile() ? `file:${props.selectedFile()}` : null}
          itemClass="mx-1 rounded-(--radius-tab) hover:bg-tab-hover selected:bg-tab-selected"
          renderItem={renderTreeItem}
          onExpandedChange={({ expanded: next }) => expanded.set(next)}
          onSelectedChange={({ selected }) => {
            const picked = fileTree().byId.get(selected);
            if (picked) props.onSelectFile(picked.path);
          }}
          onAction={({ id }) => {
            const picked = fileTree().byId.get(id);
            if (picked) props.onOpenFile(picked.path);
          }} />
      </If>
      <If when={item().files.length > 0 && viewMode() === "list"}>
        <Scroll class="min-h-0 flex-1" contentClass="flex-col py-1">
          <View class="relative flex-col">
            <Each of={item().files} key={(file) => file.path}>
              {(file) => <FlatRow file={file} />}
            </Each>
            <If when={selectedIndex() >= 0}>
              <View class="absolute left-0 right-0 bg-primary/20"
                style={{ top: selectedIndex() * 24, height: 24, pointerEvents: "none", zIndex: 1 }} />
            </If>
          </View>
        </Scroll>
      </If>
      <If when={item().files.length === 0}>
        <View class="flex-1 items-center justify-center">
          <Type role="caption" tone="subtle-foreground">No changed paths reported.</Type>
        </View>
      </If>
    </View>
  }</If>;
}
