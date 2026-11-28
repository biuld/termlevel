import { computed, Text, token, View } from "nsh";
import { Button, Tree, type TreeEntry } from "nsh/base";
import { Hint, IconButton } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { gitStatusColor, pathBasename, slugifyId } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { MaterialFileIcon } from "../../shared/material-icons";
import { Type } from "../../shared/type";
import type { createChangesState } from "../../git/changes-state";
import { RepositoryPicker } from "../../git/RepositoryPicker";
import type { Workspace } from "../../workspace/state";
import type { GroupGitContext } from "./git-context";

export type ChangesState = ReturnType<typeof createChangesState>;

/** Compact left-sidebar view for Git Changes inside the unified group Editor. */
export function ChangesSidebar(props: {
  workspace: Workspace;
  gitCtx: GroupGitContext;
  changes: () => ChangesState | null;
  preview: boolean;
  onSelectChange: (path: string) => void;
  onOpenSource: (path: string) => void;
}) {
  const ctx = props.gitCtx;
  const showPicker = () =>
    ctx.catalog.scanning()
    || ctx.catalog.repositories().length > 1
    || ctx.preference().manual
    || !!ctx.addError()
    || !!ctx.catalog.error();

  const renderItem = (state: ChangesState, expandedSet: () => ReadonlySet<string>) => (entry: TreeEntry) => {
    const testID = `change-${slugifyId(entry.id)}`;
    const visualDepth = Math.min(entry.depth, 6);
    if (entry.folder) {
      const open = () => expandedSet().has(entry.id);
      const folderPath = entry.id.startsWith("dir:") ? entry.id.slice(4) : entry.label;
      return <View testID={testID} class="h-(--height-tree-row) w-full flex-row items-center gap-1.5"
        style={{ paddingLeft: 8 + visualDepth * 12, paddingRight: 8 }}
        tooltip={<Hint>{folderPath}</Hint>}>
        <Icon name={open() ? "down" : "chevron"} size={10} color={token("subtle-foreground")} />
        <MaterialFileIcon path={pathBasename(entry.label, entry.label)} folder expanded={open()} size={15} />
        <Type role="body" class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">{entry.label}</Type>
      </View>;
    }
    const item = () => state.tree().changes.get(entry.id);
    return <View testID={testID} class="h-(--height-tree-row) w-full flex-row items-center gap-1.5"
      style={{ paddingLeft: 8 + visualDepth * 12, paddingRight: 8 }}
      tooltip={item() ? <Hint>{item()!.path}</Hint> : undefined}
      onPress={(event) => {
        const current = item();
        if (!current) return;
        state.select(entry.id);
        props.onSelectChange(current.path);
        if (event.clickCount >= 2) props.onOpenSource(current.path);
      }}>
      <View style={{ width: 10 }} />
      <MaterialFileIcon path={item()?.path ?? entry.label} size={15} />
      <Type role="body" class="min-w-0 flex-1" lines={1} overflow="ellipsis">{entry.label}</Type>
      <If when={!!item()}>
        <View style={{
          width: 5, height: 5, borderRadius: 2.5,
          backgroundColor: item()?.staged ? token("primary") : "transparent",
        }} />
        <Text style={{
          width: 12, textAlign: "center", fontFamily: monoFont(),
          fontSize: token("text-caption"), color: gitStatusColor(item()!.status),
        }}>{item()!.status}</Text>
      </If>
    </View>;
  };

  return <View testID="changes-sidebar" class="min-h-0 flex-1 flex-col">
    <If when={showPicker()}>
      <RepositoryPicker workspace={props.workspace} repositories={ctx.catalog.repositories} selected={ctx.selected}
        manual={() => ctx.preference().manual} scanning={ctx.catalog.scanning}
        error={() => ctx.addError() || ctx.catalog.error()}
        choose={ctx.choose} follow={ctx.follow} rescan={ctx.rescan} add={ctx.add} />
    </If>
    <If when={!!ctx.fetchError()}>
      <Type role="caption" tone="muted-foreground" class="border-b border-border px-3 py-1">{`Fetch failed: ${ctx.fetchError()}`}</Type>
    </If>
    <If when={!props.changes()}>
      <View class="flex-1 items-center justify-center gap-2 px-4">
        <Icon name="folder" size={18} />
        <Type role="body" tone="muted-foreground" class="text-center">
          {ctx.catalog.scanning()
            ? "Searching for repositories…"
            : ctx.selected()
              ? "Selected repository is unavailable."
              : ctx.catalog.repositories().length > 0
                ? "Select a repository."
                : "No Git repository found."}
        </Type>
        <Button testID="git-empty-rescan" class="h-7 px-3 hover:bg-control-hover" onPress={ctx.rescan}>
          <Type role="label">Rescan</Type>
        </Button>
      </View>
    </If>
    <Each of={props.changes() ? [props.changes()!] : []} key={(state) => state.instanceId}>{(state) => {
      const s = state();
      const expandedSet = computed(() => new Set(s.expanded()));
      return <View class="min-h-0 flex-1 flex-col">
        <View class="h-7 shrink-0 flex-row items-center gap-1.5 border-b border-border px-2.5">
          <Icon name="gitBranch" size={12} color={token("icon")} />
          <If when={!!s.status()?.repo}>
            <Type role="caption" family="mono" tone="foreground" class="min-w-0 flex-1" lines={1}
              overflow="ellipsis-middle"
              tooltip={s.status()?.root ? <Hint>{`Repository: ${s.status()!.root!}`}</Hint> : undefined}>
              {s.status()?.detached ? `HEAD@${s.status()?.branch ?? ""}` : s.status()?.branch ?? "—"}
            </Type>
            <If when={(s.status()?.ahead ?? 0) > 0 || (s.status()?.behind ?? 0) > 0}>
              <Type role="caption" tone="subtle-foreground">{`↑${s.status()?.ahead ?? 0} ↓${s.status()?.behind ?? 0}`}</Type>
            </If>
            <If when={!s.clean()}>
              <Type role="mono" tone="muted-foreground">{`${s.changes().length}`}</Type>
            </If>
          </If>
          <If when={!!s.status() && !s.status()!.repo && !s.failure()}>
            <Type role="caption" tone="muted-foreground" class="min-w-0 flex-1">No Git repository</Type>
          </If>
          <If when={!!s.failure()}>
            <Type role="caption" tone="destructive" class="min-w-0 flex-1">Git unavailable</Type>
          </If>
          <If when={props.preview}>
            <Type role="caption" tone="subtle-foreground">Preview</Type>
          </If>
        </View>

        <If when={!s.status() && s.loading()}>
          <View class="flex-1 items-center justify-center px-4">
            <Type role="body" tone="muted-foreground">Loading changes…</Type>
          </View>
        </If>
        <If when={!!s.failure()}>
          <View class="flex-1 items-center justify-center gap-2 px-4">
            <Icon name="alert" size={18} color={token("destructive")} />
            <Type role="body" tone="muted-foreground" class="text-center">{s.failure()}</Type>
            <IconButton icon="refresh" label="Retry Git" onPress={s.refresh} />
          </View>
        </If>
        <If when={!s.failure() && s.status() && !s.status()!.repo}>
          <View class="flex-1 items-center justify-center gap-2 px-4">
            <Icon name="folder" size={18} />
            <Type role="body" tone="muted-foreground" class="text-center">No Git working tree in this folder.</Type>
          </View>
        </If>
        <If when={!s.failure() && !!s.status()?.repo && s.clean()}>
          <View class="flex-1 items-center justify-center gap-2 px-4">
            <Icon name="check" size={18} color={token("group-green")} />
            <Type role="body" tone="muted-foreground">Working tree clean.</Type>
          </View>
        </If>
        <If when={!s.failure() && !!s.status()?.repo && !s.clean()}>
          <Tree class="min-h-0 flex-1" listClass="py-1"
            accessibilityLabel="Changed files"
            items={s.tree().items} expanded={s.expanded()} selected={s.selected()}
            itemClass="mx-1 rounded-(--radius-tab) hover:bg-tab-hover selected:bg-tab-selected"
            renderItem={renderItem(s, expandedSet)}
            onExpandedChange={({ expanded: next }) => s.expanded.set(next)}
            onSelectedChange={({ selected: id }) => {
              const item = s.tree().changes.get(id);
              if (!item) return;
              s.select(id);
              props.onSelectChange(item.path);
            }}
            onAction={({ id }) => {
              const item = s.tree().changes.get(id);
              if (item) props.onOpenSource(item.path);
            }} />
        </If>
      </View>;
    }}</Each>
  </View>;
}
