import { cleanup, effect, signal, Text, token, untracked, View } from "nsh";
import { Button, DiffView, type DiffLayout } from "nsh/base";
import { IconButton } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { errorMessage, gitScopeLabel, gitStatusColor } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { MaterialFileIcon } from "../../shared/material-icons";
import { Type } from "../../shared/type";
import type { GitTransport } from "../../git/git-types";
import { scopedGit } from "../../git/scoped-git";
import type { ChangesState } from "./ChangesSidebar";

/** Right-aligned toolbar buttons rendered in DockArea's tab bar for a Diff tab. */
export function ChangeDiffToolbar(props: {
  layout: () => DiffLayout;
  onLayout: (layout: DiffLayout) => void;
  canOpenSource: () => boolean;
  onOpenSource: () => void;
  preview?: boolean;
  onPin?: () => void;
}) {
  return <>
    <If when={props.canOpenSource()}>
      <IconButton icon="file" label="Open source file" testID="changes-open-file" tooltipPlacement="bottom" onPress={props.onOpenSource} />
    </If>
    <IconButton icon="diffUnified" label="Unified diff" testID="diff-layout-unified" tooltipPlacement="bottom"
      selected={props.layout() === "unified"} onPress={() => props.onLayout("unified")} />
    <IconButton icon="diffSplit" label="Side-by-side diff" testID="diff-layout-split" tooltipPlacement="bottom"
      selected={props.layout() === "split"} onPress={() => props.onLayout("split")} />
    <If when={!!props.preview && !!props.onPin}>
      <IconButton icon="pin" label="Pin diff tab" testID="diff-pin-tab" tooltipPlacement="bottom" onPress={props.onPin!} />
    </If>
  </>;
}

/** Working-tree diff panel for the live preview Diff tab backed by ChangesState. */
export function LiveChangeDiffPane(props: {
  changes: () => ChangesState | null;
  layout?: () => DiffLayout;
}) {
  return <View class="h-full min-h-0 flex-col">
    <If when={!props.changes()}>
      <View class="flex-1 items-center justify-center">
        <Type role="body" tone="muted-foreground">Git is unavailable.</Type>
      </View>
    </If>
    <Each of={props.changes() ? [props.changes()!] : []} key={(state) => state.instanceId}>{(state) => {
      const s = state();
      const layout = () => props.layout ? props.layout() : s.diffLayout();
      return <View class="h-full min-h-0 flex-col">
        <If when={!s.change()}>
          <View class="flex-1 items-center justify-center gap-2 px-6">
            <Icon name="gitBranch" size={18} />
            <Type role="body" tone="muted-foreground">Select a changed file to inspect its diff.</Type>
          </View>
        </If>
        <If when={!!s.change()}>
          <View class="h-7 shrink-0 flex-row items-center gap-2 border-b border-border px-3">
            <MaterialFileIcon path={s.change()!.path} size={14} />
            <Type role="caption" family="mono" tone="muted-foreground" class="min-w-0 flex-1" lines={1}
              overflow="ellipsis-middle">{s.change()!.path}</Type>
            <Text style={{
              fontFamily: monoFont(), fontSize: token("text-caption"),
              color: gitStatusColor(s.change()!.status),
            }}>{s.change()!.status}</Text>
            <If when={s.change()!.staged && s.change()!.unstaged && !s.change()!.untracked}>
              <View class="flex-row rounded-(--radius-tab) bg-chrome p-0.5">
                <Each of={["unstaged", "staged"] as const}>{(mode) =>
                  <Button testID={`diff-scope-${mode()}`} accessibilityLabel={`${mode()} diff`}
                    selected={s.scope() === mode()} onPress={() => s.scope.set(mode())}
                    class="h-5 items-center justify-center rounded-(--radius-control) px-2 focus-visible:ring-2 ring-sidebar-ring"
                    classList={{ "bg-sidebar": s.scope() === mode() }}>
                    <Type role="caption" tone={s.scope() === mode() ? "foreground" : "muted-foreground"}>
                      {mode() === "unstaged" ? "Unstaged" : "Staged"}
                    </Type>
                  </Button>}</Each>
              </View>
            </If>
            <If when={!s.change()!.staged || !s.change()!.unstaged || s.change()!.untracked}>
              <Type role="caption" tone="muted-foreground">{gitScopeLabel(s.change()!)}</Type>
            </If>
          </View>
          <If when={!!s.patchError()}>
            <View class="flex-1 items-center justify-center gap-2 px-6">
              <Icon name="alert" size={18} color={token("destructive")} />
              <Type role="body" tone="muted-foreground" class="text-center">{s.patchError()}</Type>
            </View>
          </If>
          <If when={!s.patchError() && s.patchLoading() && !s.patch()}>
            <View class="flex-1 items-center justify-center">
              <Type role="body" tone="muted-foreground">Loading patch…</Type>
            </View>
          </If>
          <If when={!s.patchError() && !s.patchLoading() && !s.patch()}>
            <View class="flex-1 items-center justify-center">
              <Type role="body" tone="muted-foreground">No text diff for this file.</Type>
            </View>
          </If>
          <If when={!s.patchError() && !!s.patch()}>
            <Each of={[`${s.selected() ?? ""}:${s.scope()}:${layout()}`]} key={(value) => value}>{() =>
              <DiffView testID={`changes-diff-${layout()}`} patch={s.patch()} layout={layout()}
                softWrap contextLines={3}
                fontFamily={monoFont()} fontSize={token("text-body")} lineHeight={token("leading-body") + 4}
                class="min-h-0 flex-1" />
            }</Each>
          </If>
        </If>
      </View>;
    }}</Each>
  </View>;
}

/** Self-contained pinned diff tab for comparing a specific file alongside source or other diffs. */
export function PinnedChangeDiffPane(props: {
  git?: GitTransport;
  repoRoot: string;
  path: string;
  layout: () => DiffLayout;
  mode?: () => "head" | "unstaged" | "staged";
  onMode?: (mode: "head" | "unstaged" | "staged") => void;
  refreshTick: () => number;
  active: () => boolean;
}) {
  const git = props.git ? scopedGit(props.git) : undefined;
  const localMode = signal<"head" | "unstaged" | "staged">("head");
  const mode = () => props.mode ? props.mode() : localMode();
  const setMode = (next: "head" | "unstaged" | "staged") => {
    if (props.onMode) props.onMode(next);
    else localMode.set(next);
  };
  const patch = signal("");
  const loading = signal(true);
  const error = signal("");
  let disposed = false;
  let gen = 0;
  let loadedKey = "";
  cleanup(() => { disposed = true; gen++; });

  effect(() => {
    const currentMode = mode();
    const tick = props.refreshTick();
    const isActive = props.active();
    // Skip periodic background refreshes for inactive pinned diff tabs; catch up once activated.
    if (!isActive && loadedKey !== "") return;
    const nextKey = `${currentMode}:${tick}`;
    if (nextKey === loadedKey) return;
    loadedKey = nextKey;
    if (!git) {
      loading.set(false);
      error.set("Git is unavailable.");
      return;
    }
    const tokenId = ++gen;
    untracked(() => {
      loading.set(true);
      void git.diff(props.repoRoot, props.path, currentMode).then((value) => {
        if (disposed || tokenId !== gen) return;
        patch.set(value);
        error.set("");
      }).catch((err) => {
        if (disposed || tokenId !== gen) return;
        patch.set("");
        error.set(errorMessage(err, "Git diff failed."));
      }).finally(() => {
        if (!disposed && tokenId === gen) loading.set(false);
      });
    });
  });

  return <View class="h-full min-h-0 flex-col">
    <View class="h-7 shrink-0 flex-row items-center gap-2 border-b border-border px-3">
      <MaterialFileIcon path={props.path} size={14} />
      <Type role="caption" family="mono" tone="muted-foreground" class="min-w-0 flex-1" lines={1}
        overflow="ellipsis-middle">{props.path}</Type>
      <View class="flex-row rounded-(--radius-tab) bg-chrome p-0.5">
        <Each of={["head", "unstaged", "staged"] as const}>{(item) =>
          <Button selected={mode() === item()} onPress={() => setMode(item())}
            class="h-5 items-center justify-center rounded-(--radius-control) px-2"
            classList={{ "bg-sidebar": mode() === item() }}>
            <Type role="caption" tone={mode() === item() ? "foreground" : "muted-foreground"}>
              {item() === "head" ? "HEAD" : item() === "unstaged" ? "Unstaged" : "Staged"}
            </Type>
          </Button>}</Each>
      </View>
    </View>
    <If when={!!error()}>
      <View class="flex-1 items-center justify-center px-6">
        <Type role="body" tone="muted-foreground" class="text-center">{error()}</Type>
      </View>
    </If>
    <If when={!error() && loading() && !patch()}>
      <View class="flex-1 items-center justify-center">
        <Type role="body" tone="muted-foreground">Loading patch…</Type>
      </View>
    </If>
    <If when={!error() && !loading() && !patch()}>
      <View class="flex-1 items-center justify-center">
        <Type role="body" tone="muted-foreground">No text diff for this file.</Type>
      </View>
    </If>
    <If when={!error() && !!patch()}>
      <Each of={[`${props.path}:${mode()}:${props.layout()}`]} key={(v) => v}>{() =>
        <DiffView patch={patch()} layout={props.layout()} softWrap contextLines={3}
          fontFamily={monoFont()} fontSize={token("text-body")} lineHeight={token("leading-body") + 4}
          class="min-h-0 flex-1" />
      }</Each>
    </If>
  </View>;
}
