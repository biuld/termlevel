import { Text, token, View } from "nsh";
import { Button, DiffView, ResizablePanel, ResizablePanelGroup, Tree, type TreeEntry } from "nsh/base";
import { Hint, IconButton, resizeHandleClass } from "../shared/controls";
import { interfaceFont, monoFont } from "../shared/fonts";
import { gitScopeLabel, gitStatusColor, slugifyId } from "../shared/format";
import { Icon } from "../shared/icons";
import { MaterialFileIcon } from "../shared/material-icons";
import { Type } from "../shared/type";
import { createChangesState, type GitPanelProps } from "./changes-state";

/** Changed files and the selected patch for one group. */
export function GitPanel(props: GitPanelProps) {
  const state = createChangesState(props);
  const {
    store, groupId, status, loading, refreshing, selected, expanded, scope, diffLayout,
    patch, patchError, patchLoading, tree, change, openablePath, changes, failure, counts, clean,
    refresh, select, openSelected,
  } = state;

  const renderItem = (entry: TreeEntry) => {
    const item = () => tree().changes.get(entry.id);
    const open = () => expanded().includes(entry.id);
    const testID = `change-${slugifyId(entry.id)}`;
    return <View testID={testID} class="h-(--height-tab) flex-row items-center gap-1.5"
      style={{ paddingLeft: 6 + entry.depth * 14, paddingRight: 8 }}>
      <If when={entry.folder}>
        <Icon name={open() ? "down" : "chevron"} size={10} color={token("subtle-foreground")} />
        <MaterialFileIcon path={entry.label} folder expanded={open()} size={15} />
      </If>
      <If when={!entry.folder}>
        <View style={{ width: 10 }} />
        <MaterialFileIcon path={item()?.path ?? entry.label} size={15} />
      </If>
      <Type role="body" class="min-w-0 flex-1" lines={1}>{entry.label}</Type>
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

  return <View class="min-h-0 flex-1 flex-col">
    <View class="h-(--height-toolbar) shrink-0 flex-row items-center gap-2 border-b border-border px-3">
      <Icon name="gitBranch" size={14} color={token("icon")} />
      <If when={!!status()?.repo}>
        <Type role="body" family="mono" tone="foreground"
          tooltip={status()?.root ? <Hint>{`Repository: ${status()!.root!}`}</Hint> : undefined}>
          {status()?.detached ? `HEAD@${status()?.branch ?? ""}` : status()?.branch ?? "—"}
        </Type>
        <If when={!!status()?.upstream && store.canvasSize().width >= 760}>
          <Type role="caption" tone="subtle-foreground" class="min-w-0" lines={1}>{status()?.upstream ?? ""}</Type>
        </If>
        <If when={(status()?.ahead ?? 0) > 0 || (status()?.behind ?? 0) > 0}>
          <Type role="caption" tone="subtle-foreground">↑{status()?.ahead ?? 0} ↓{status()?.behind ?? 0}</Type>
        </If>
        <If when={!!status()?.operation}>
          <Text class="text-(length:--text-caption)" style={{ fontFamily: interfaceFont(), lineHeight: token("leading-caption"), color: token("notification-warning") }}>{status()!.operation!.toUpperCase()}</Text>
        </If>
        <View class="h-3 w-px bg-border" />
        <If when={clean()}>
          <Type role="label" tone="muted-foreground">Working tree clean</Type>
        </If>
        <If when={!clean()}>
          <Type role="label" tone="muted-foreground" class="min-w-0" lines={1}>
            {`${counts().staged} staged · ${counts().changed} changed · ${counts().untracked} untracked`}
          </Type>
        </If>
        <If when={counts().conflicts > 0}>
          <Text class="text-(length:--text-label) font-medium" style={{ fontFamily: interfaceFont(), lineHeight: token("leading-label"), color: token("destructive") }}>{`${counts().conflicts} conflicts`}</Text>
        </If>
        <If when={status()?.truncated}>
          <Type role="caption" tone="subtle-foreground">Showing the first changes</Type>
        </If>
      </If>
      <If when={!!status() && !status()!.repo && !failure()}>
        <Type role="label" tone="muted-foreground">No Git repository</Type>
      </If>
      <If when={!!failure()}>
        <Text class="text-(length:--text-label) font-medium" style={{ fontFamily: interfaceFont(), lineHeight: token("leading-label"), color: token("destructive") }}>Git unavailable</Text>
      </If>
      <If when={props.preview}>
        <Type role="caption" tone="subtle-foreground" class="ml-2" tooltip={<Hint>Git is not connected in preview mode.</Hint>}>Preview</Type>
      </If>
      <View class="ml-auto shrink-0 flex-row items-center gap-2">
        <If when={!!change()}>
          <View class="flex-row items-center gap-0.5">
            <IconButton icon="diffUnified" label="Unified diff" testID="diff-layout-unified" selected={diffLayout() === "unified"} onPress={() => diffLayout.set("unified")} />
            <IconButton icon="diffSplit" label="Side-by-side diff" testID="diff-layout-split" selected={diffLayout() === "split"} onPress={() => diffLayout.set("split")} />
          </View>
        </If>
        <View class="relative">
          <IconButton icon="refresh" label={refreshing() ? "Refreshing changes…" : "Refresh changes"} testID="dashboard-refresh" onPress={refresh} />
          <If when={refreshing()}><View testID="changes-refreshing" class="absolute right-0 top-0 h-1.5 w-1.5 rounded-full bg-primary" style={{ pointerEvents: "none" }} /></If>
        </View>
      </View>
    </View>

    <If when={!status() && loading()}>
      <View class="flex-1 items-center justify-center gap-2">
        <Type role="heading">Loading changes…</Type>
        <Type role="body" tone="muted-foreground">Reading this folder with Git.</Type>
      </View>
    </If>
    <If when={!!failure()}>
      <View class="flex-1 items-center justify-center gap-3 px-6">
        <View class="h-10 w-10 items-center justify-center rounded-(--radius-panel) border border-border bg-muted">
          <Icon name="alert" size={18} color={token("destructive")} />
        </View>
        <Type role="heading">Git needs attention.</Type>
        <Type role="body" tone="muted-foreground" class="text-center">{failure()}</Type>
        <IconButton icon="refresh" label="Retry Git" onPress={refresh} />
      </View>
    </If>
    <If when={!failure() && status() && !status()!.repo}>
      <View class="flex-1 items-center justify-center gap-3 px-6">
        <View class="h-10 w-10 items-center justify-center rounded-(--radius-panel) border border-border bg-muted">
          <Icon name="folder" size={18} />
        </View>
        <Type role="heading">No Git repository here.</Type>
        <Type role="body" tone="muted-foreground" class="text-center">No Git working tree was found in this folder.</Type>
        <Type role="body" family="mono" tone="subtle-foreground" lines={1}>{store.group(groupId())?.cwd ?? ""}</Type>
      </View>
    </If>
    <If when={!failure() && !!status()?.repo}>
      <If when={clean()}>
        <View class="flex-1 items-center justify-center gap-3">
          <View class="h-10 w-10 items-center justify-center rounded-(--radius-panel) border border-border bg-muted">
            <Icon name="check" size={18} color={token("group-green")} />
          </View>
          <Type role="heading">Working tree clean.</Type>
          <Type role="body" tone="muted-foreground">There are no changes to review.</Type>
        </View>
      </If>
      <If when={!clean()}>
        <ResizablePanelGroup class="min-h-0 flex-1"
          handleClass={resizeHandleClass}
          handleAccessibilityLabel="Resize changed files and diff">
          <ResizablePanel size={320} minSize={220} maxSize={480}>
            <View class="h-full min-h-0 flex-col border-r border-border">
              <View class="h-(--height-status) shrink-0 flex-row items-center px-3">
                <Type role="label" class="min-w-0 flex-1">Changed files</Type>
                <Type role="mono">{`${changes().length}`}</Type>
              </View>
              <Tree class="min-h-0 flex-1" listClass="py-1"
                accessibilityLabel="Changed files"
                items={tree().items} expanded={expanded()} selected={selected()}
                itemClass="mx-1 rounded-(--radius-tab) hover:bg-tab-hover selected:bg-tab-selected"
                renderItem={renderItem}
                onExpandedChange={({ expanded: next }) => expanded.set(next)}
                onSelectedChange={({ selected: id }) => select(id)}
                onAction={({ id }) => openSelected(id)} />
            </View>
          </ResizablePanel>
          <ResizablePanel minSize={360}>
            <View class="h-full min-h-0 flex-col">
              <If when={!!change()}>
                <View class="h-(--height-status) shrink-0 flex-row items-center gap-2 border-b border-border px-3">
                  <MaterialFileIcon path={change()!.path} size={14} />
                  <Type role="body" family="mono" tone="foreground" class="min-w-0 flex-1" lines={1}>{change()!.path}</Type>
                  <If when={!!openablePath()}>
                    <IconButton icon="files" label="Open in Files" testID="changes-open-file" onPress={() => openSelected()} />
                  </If>
                  <Text style={{
                    fontFamily: monoFont(), fontSize: token("text-caption"),
                    color: gitStatusColor(change()!.status),
                  }}>{change()!.status}</Text>
                  <If when={change()!.staged && change()!.unstaged && !change()!.untracked}>
                    <View class="flex-row rounded-(--radius-tab) bg-chrome p-0.5">
                      <Each of={["unstaged", "staged"] as const}>{(mode) =>
                        <Button testID={`diff-scope-${mode()}`} accessibilityLabel={`${mode()} diff`}
                          selected={scope() === mode()} onPress={() => scope.set(mode())}
                          class="h-(--height-control) items-center justify-center rounded-(--radius-control) px-2 focus-visible:ring-2 ring-sidebar-ring"
                          classList={{ "bg-sidebar": scope() === mode() }}>
                          <Type role="label" tone={scope() === mode() ? "foreground" : "muted-foreground"}>
                            {mode() === "unstaged" ? "Unstaged" : "Staged"}
                          </Type>
                        </Button>}</Each>
                    </View>
                  </If>
                  <If when={!change()!.staged || !change()!.unstaged || change()!.untracked}>
                    <Type role="caption" tone="muted-foreground">{gitScopeLabel(change()!)}</Type>
                  </If>
                </View>
                <If when={!!patchError()}>
                  <View class="flex-1 items-center justify-center gap-3 px-6">
                    <Icon name="alert" size={18} color={token("destructive")} />
                    <Type role="body" tone="muted-foreground" class="text-center">{patchError()}</Type>
                  </View>
                </If>
                <If when={!patchError() && patchLoading() && !patch()}>
                  <View class="flex-1 items-center justify-center">
                    <Type role="body" tone="muted-foreground">Loading patch…</Type>
                  </View>
                </If>
                <If when={!patchError() && !patchLoading() && !patch()}>
                  <View class="flex-1 items-center justify-center gap-2">
                    <Type role="heading">No text diff.</Type>
                    <Type role="body" tone="muted-foreground">Open this path in the terminal to inspect it.</Type>
                  </View>
                </If>
                <If when={!patchError() && !!patch()}>
                  <Each of={[`${selected() ?? ""}:${scope()}:${diffLayout()}`]} key={(value) => value}>{() =>
                    <DiffView testID={`changes-diff-${diffLayout()}`} patch={patch()} layout={diffLayout()}
                      softWrap contextLines={3}
                      fontFamily={monoFont()} fontSize={token("text-body")} lineHeight={token("leading-body") + 4}
                      class="min-h-0 flex-1" />
                  }</Each>
                </If>
              </If>
              <If when={!change()}>
                <View class="flex-1 items-center justify-center gap-3">
                  <View class="h-10 w-10 items-center justify-center rounded-(--radius-panel) border border-border bg-muted">
                    <Icon name="gitBranch" size={18} />
                  </View>
                  <Type role="heading">Select a changed file.</Type>
                  <Type role="body" tone="muted-foreground">Its patch appears here.</Type>
                </View>
              </If>
            </View>
          </ResizablePanel>
        </ResizablePanelGroup>
      </If>
    </If>
  </View>;
}
