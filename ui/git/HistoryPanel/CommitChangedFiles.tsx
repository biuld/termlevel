import { computed, effect, Scroll, signal, Text, token, View } from "nsh";
import { Button, type TreeEntry } from "nsh/base";
import { Hint } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { pathBasename, pathDirname, slugifyId } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { MaterialFileIcon } from "../../shared/material-icons";
import { Type } from "../../shared/type";
import { VirtualTree } from "../../shared/VirtualTree";
import type { ChangedFilesView } from "../../state";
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
 * embedded inside `HistoryTabPane`'s Commit Detail inspector.
 */
export function CommitChangedFiles(props: {
  detail: () => GitCommitDetail | null;
  selectedFile: () => string | null;
  commitStats: () => { additions: number; deletions: number } | null;
  viewMode?: () => ChangedFilesView;
  parentIndex?: () => number;
  onSelectParent?: (index: number) => void;
  loading?: () => boolean;
  onSelectFile: (path: string) => void;
  onOpenDiff?: (path: string) => void;
  onContextMenu?: (file: GitCommitFile, event: { pagePosition: { x: number; y: number } }) => void;
  testPrefix?: string;
}) {
  const prefix = props.testPrefix ?? "history-file";
  const viewMode = (): ChangedFilesView => props.viewMode ? props.viewMode() : "tree";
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

  // Auto-expand every directory when switching to a different commit or merge parent view.
  let seenKey = "";
  effect(() => {
    const current = props.detail();
    const key = `${current?.commit.oid ?? ""}:${props.parentIndex?.() ?? 0}`;
    if (key !== seenKey) {
      seenKey = key;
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
    const visualDepth = Math.min(entry.depth, 6);
    const guides = Array.from({ length: visualDepth }, (_, idx) => idx);
    if (!file) {
      const folderPath = entry.id.startsWith("dir:") ? entry.id.slice(4) : entry.label;
      const leafFolder = pathBasename(entry.label, entry.label);
      return <View testID={`${prefix}-dir-${slugifyId(folderPath)}`}
        class="relative h-(--height-tree-row) w-full flex-row items-center gap-1.5"
        style={{ paddingLeft: 8 + visualDepth * 12, paddingRight: 8 }}>
        <Each of={guides}>{(level) =>
          <View class="absolute bottom-0 top-0 w-px bg-sidebar-border/60"
            style={{ left: 12 + level() * 12, pointerEvents: "none" }} />
        }</Each>
        <Icon name={open() ? "down" : "chevron"} size={10} color={token("subtle-foreground")} />
        <MaterialFileIcon path={leafFolder} folder expanded={open()} size={15} />
        <Type role="body" class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">{entry.label}</Type>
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
      style={{ paddingLeft: 8 + visualDepth * 12 + 16, paddingRight: 8 }}
      onContextMenu={(event) => props.onContextMenu?.(file, event)}>
      <Each of={guides}>{(level) =>
        <View class="absolute bottom-0 top-0 w-px bg-sidebar-border/60"
          style={{ left: 12 + level() * 12, pointerEvents: "none" }} />
      }</Each>
      <MaterialFileIcon path={file.path} size={15} />
      <Text style={{
        width: 12, textAlign: "center", fontFamily: monoFont(),
        fontSize: token("text-caption"), color: statusColor(file.status),
      }}>{file.status}</Text>
      <Type role="caption" family="mono" tone={active() ? "foreground" : "muted-foreground"}
        class="min-w-0 flex-1" lines={1} overflow="ellipsis">{displayName}</Type>
      <If when={stats()}>{(s) =>
        <LineDelta testID={`${prefix}-stats-${slug}`}
          additions={s().additions} deletions={s().deletions} binary={s().binary} />
      }</If>
    </View>;
  }

  function FlatRow(rowProps: { file: () => GitCommitFile }) {
    const file = rowProps.file;
    const active = () => props.selectedFile() === file().path;
    const slug = () => slugifyId(file().path);
    const stats = () => statsByPath().get(file().path) ?? null;
    const fileName = () => {
      const f = file();
      const base = pathBasename(f.path, f.path);
      if (!f.oldPath) return base;
      const oldBase = pathBasename(f.oldPath, f.oldPath);
      return oldBase === base ? base : `${oldBase} → ${base}`;
    };
    const parentLabel = () => {
      const f = file();
      const dir = pathDirname(f.path);
      if (!f.oldPath) return dir;
      const oldDir = pathDirname(f.oldPath);
      return oldDir !== dir ? `${oldDir || "."} → ${dir || "."}` : dir;
    };
    return <View class="group w-full" onContextMenu={(event) => props.onContextMenu?.(file(), event)}>
      <View testID={`${prefix}-${slug()}`} role="button"
        accessibilityLabel={file().path} accessibilityState={{ selected: active() }}
        onPress={(event) => {
          props.onSelectFile(file().path);
          if (event.clickCount >= 2) props.onOpenDiff?.(file().path);
        }}
        class="h-6 w-full flex-row items-center gap-1.5 px-3 hover:bg-tab-selected active:bg-control-pressed">
        <MaterialFileIcon path={file().path} size={15} />
        <Text style={{
          width: 12, textAlign: "center", fontFamily: monoFont(),
          fontSize: token("text-caption"), color: statusColor(file().status),
        }}>{file().status}</Text>
        <View class="min-w-0 flex-1 flex-row items-center gap-1.5 overflow-hidden">
          <Type role="caption" family="mono" tone={active() ? "foreground" : "muted-foreground"}
            class="min-w-0 shrink" lines={1} overflow="ellipsis">{fileName()}</Type>
          <If when={!!parentLabel()}>
            <Type role="caption" family="mono" tone="subtle-foreground"
              class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">{parentLabel()}</Type>
          </If>
        </View>
        <If when={stats()}>{(s) =>
          <LineDelta testID={`${prefix}-stats-${slug()}`}
            additions={s().additions} deletions={s().deletions} binary={s().binary} />
        }</If>
      </View>
    </View>;
  }

  const activeParentIndex = () => props.parentIndex?.() ?? 0;

  return <If when={props.detail()}>{(item) => {
    const isMerge = () => item().commit.parents.length > 1;
    return <View class="h-full min-h-0 flex-col border-t border-border">
      <View class="h-7 shrink-0 flex-row items-center gap-1.5 border-b border-border/60 px-3">
        <Type role="label" class="min-w-0 flex-1">Changed files</Type>
        <If when={!!props.commitStats() && (item().files.length > 0 || !isMerge() || activeParentIndex() > 0)}>
          <LineDelta additions={props.commitStats()!.additions} deletions={props.commitStats()!.deletions} />
        </If>
        <Type role="mono">{`${item().files.length}`}</Type>
      </View>
      <If when={isMerge() && !!props.onSelectParent}>
        <View testID="history-merge-parent-bar"
          class="shrink-0 flex-row flex-wrap items-center gap-1 border-b border-border/60 px-2.5 py-1.5">
          <Button testID="history-merge-parent-0"
            accessibilityLabel="Show merge conflict edits only"
            selected={activeParentIndex() === 0}
            tooltip={<Hint placement="bottom">Conflict resolutions and edits made in this merge commit</Hint>}
            onPress={() => props.onSelectParent!(0)}
            class="h-5 items-center justify-center rounded-(--radius-control) border px-1.5 focus-visible:ring-1 ring-sidebar-ring"
            classList={{
              "border-primary/40 bg-primary/15": activeParentIndex() === 0,
              "border-transparent hover:border-border/70 hover:bg-control-hover": activeParentIndex() !== 0,
            }}>
            <Type role="caption" tone={activeParentIndex() === 0 ? "foreground" : "muted-foreground"}>Merge</Type>
          </Button>
          <Each of={item().commit.parents.map((oid, idx) => ({ oid, index: idx + 1 }))} key={(p) => p.oid}>{(parent) =>
            <Button testID={`history-merge-parent-${parent().index}`}
              accessibilityLabel={`Show all changes vs Parent ${parent().index} (${parent().oid.slice(0, 7)})`}
              selected={activeParentIndex() === parent().index}
              tooltip={<Hint placement="bottom">{`All changes vs Parent ${parent().index} (${parent().oid.slice(0, 7)})`}</Hint>}
              onPress={() => props.onSelectParent!(parent().index)}
              class="h-5 items-center justify-center rounded-(--radius-control) border px-1.5 focus-visible:ring-1 ring-sidebar-ring"
              classList={{
                "border-primary/40 bg-primary/15": activeParentIndex() === parent().index,
                "border-transparent hover:border-border/70 hover:bg-control-hover": activeParentIndex() !== parent().index,
              }}>
              <Type role="caption" family="mono" tone={activeParentIndex() === parent().index ? "foreground" : "muted-foreground"}>
                {`P${parent().index} · ${parent().oid.slice(0, 7)}`}
              </Type>
            </Button>
          }</Each>
        </View>
      </If>
      <If when={item().files.length > 0 && viewMode() === "tree"}>
        <VirtualTree class="min-h-0 flex-1" listClass="py-1" accessibilityLabel="Changed files"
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
            if (!picked) return;
            props.onSelectFile(picked.path);
            props.onOpenDiff?.(picked.path);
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
        <View class="flex-1 items-center justify-center gap-2 px-4">
          <If when={!!props.loading?.()}>
            <Type role="caption" tone="subtle-foreground">Loading changes…</Type>
          </If>
          <If when={!props.loading?.() && isMerge() && activeParentIndex() === 0}>
            <Type role="caption" tone="subtle-foreground" class="text-center">
              Clean merge — no conflict edits.
            </Type>
            <If when={!!props.onSelectParent}>
              <Button testID="history-merge-show-parent-1"
                onPress={() => props.onSelectParent!(1)}
                class="h-6 items-center justify-center rounded-(--radius-control) border border-border px-2.5 hover:bg-control-hover">
                <Type role="caption" tone="foreground">Show changes from Parent 1</Type>
              </Button>
            </If>
          </If>
          <If when={!props.loading?.() && (!isMerge() || activeParentIndex() > 0)}>
            <Type role="caption" tone="subtle-foreground">No changed paths reported.</Type>
          </If>
        </View>
      </If>
    </View>;
  }}</If>;
}
