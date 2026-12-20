import { cleanup, computed, effect, Scroll, signal, Text, token, untracked, View } from "nsh";
import { Button, type TreeEntry } from "nsh/base";
import { buildPathTree } from "../../git/changes-tree";
import type { GitTransport, GitWorktreeCompare } from "../../git/git-types";
import { scopedGit } from "../../git/scoped-git";
import { monoFont } from "../../shared/fonts";
import { errorMessage, gitStatusColor, pathBasename, slugifyId } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { MaterialFileIcon } from "../../shared/material-icons";
import { Type } from "../../shared/type";
import { VirtualTree } from "../../shared/VirtualTree";

/**
 * Cumulative `vs main` review view inside `ChangesSidebar`: lists commits
 * ahead of the main worktree alongside the combined changed-files tree
 * (committed + working tree + untracked).
 */
export function ChangesCompareSection(props: {
  git?: GitTransport;
  repoRoot: () => string;
  baseRef: () => string;
  baseLabel: () => string;
  refreshTick: () => number;
  onSelectFile: (path: string, baseOid: string) => void;
  onOpenSource: (path: string) => void;
  onSelectCommit: (oid: string) => void;
}) {
  const git = props.git ? scopedGit(props.git) : undefined;
  const data = signal<GitWorktreeCompare | null>(null);
  const loading = signal(true);
  const error = signal("");
  const commitsOpen = signal(true);
  const expanded = signal<string[]>([]);
  const selected = signal<string | null>(null);
  let disposed = false;
  let gen = 0;
  let lastTarget = "";

  cleanup(() => { disposed = true; gen++; });

  effect(() => {
    const root = props.repoRoot();
    const base = props.baseRef();
    props.refreshTick();
    if (!git?.worktreeCompare || !root || !base) {
      untracked(() => {
        loading.set(false);
        data.set(null);
        error.set("");
      });
      return;
    }
    const tokenId = ++gen;
    const target = `${root}\0${base}`;
    untracked(() => {
      if (target !== lastTarget) {
        lastTarget = target;
        loading.set(true);
      }
      void git.worktreeCompare!(root, base).then((res) => {
        if (disposed || tokenId !== gen) return;
        if (res.error) {
          error.set(res.error);
        } else {
          data.set(res);
          error.set("");
          const nextTree = buildPathTree(res.files);
          if (expanded().length === 0 && nextTree.folders.length > 0) {
            expanded.set(nextTree.folders);
          }
        }
      }).catch((err) => {
        if (disposed || tokenId !== gen) return;
        const msg = errorMessage(err, "Could not compare worktree.");
        if (!msg.includes("cancelled")) error.set(msg);
      }).finally(() => {
        if (!disposed && tokenId === gen) loading.set(false);
      });
    });
  });

  const tree = computed(() => buildPathTree(data()?.files ?? []));
  const expandedSet = computed(() => new Set(expanded()));

  const renderFileItem = (entry: TreeEntry) => {
    const testID = `compare-change-${slugifyId(entry.id)}`;
    const visualDepth = Math.min(entry.depth, 6);
    if (entry.folder) {
      const open = () => expandedSet().has(entry.id);
      return <View testID={testID} class="h-(--height-tree-row) w-full flex-row items-center gap-1.5"
        style={{ paddingLeft: 8 + visualDepth * 12, paddingRight: 8 }}>
        <Icon name={open() ? "down" : "chevron"} size={10} color={token("subtle-foreground")} />
        <MaterialFileIcon path={pathBasename(entry.label, entry.label)} folder expanded={open()} size={15} />
        <Type role="body" class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">{entry.label}</Type>
      </View>;
    }
    const item = () => tree().byId.get(entry.id);
    return <View testID={testID} class="h-(--height-tree-row) w-full flex-row items-center gap-1.5"
      style={{ paddingLeft: 8 + visualDepth * 12, paddingRight: 8 }}>
      <View style={{ width: 10 }} />
      <MaterialFileIcon path={item()?.path ?? entry.label} size={15} />
      <Type role="body" class="min-w-0 flex-1" lines={1} overflow="ellipsis">{entry.label}</Type>
      <If when={!!item()}>
        <Text style={{
          width: 12, textAlign: "center", fontFamily: monoFont(),
          fontSize: token("text-caption"), color: gitStatusColor(item()!.status),
        }}>{item()!.status}</Text>
      </If>
    </View>;
  };

  return <View testID="changes-compare-section" class="min-h-0 flex-1 flex-col">
    <If when={loading() && !data()}>
      <View class="flex-1 items-center justify-center px-4">
        <Type role="body" tone="muted-foreground">{`Comparing vs ${props.baseLabel()}…`}</Type>
      </View>
    </If>
    <If when={!!error()}>
      <View class="flex-1 items-center justify-center px-4">
        <Type role="body" tone="muted-foreground" class="text-center">{error()}</Type>
      </View>
    </If>
    <If when={!error() && !!data()}>
      <View class="h-6 shrink-0 flex-row items-center gap-2 border-b border-border px-2.5">
        <Type role="caption" tone="muted-foreground" class="min-w-0 flex-1" lines={1}>
          {`${data()!.files.length} files · ${data()!.commits.length} commits`}
        </Type>
        <If when={data()!.additions > 0 || data()!.deletions > 0}>
          <Text style={{ fontFamily: monoFont(), fontSize: token("text-caption"), color: token("git-added") }}>
            {`+${data()!.additions}`}
          </Text>
          <Text style={{ fontFamily: monoFont(), fontSize: token("text-caption"), color: token("git-deleted") }}>
            {`-${data()!.deletions}`}
          </Text>
        </If>
      </View>

      <If when={data()!.commits.length > 0}>
        <View class="shrink-0 flex-col border-b border-border">
          <Button testID="compare-commits-toggle" onPress={() => commitsOpen.update((v) => !v)}
            class="h-6 flex-row items-center gap-1 px-2 hover:bg-tab-hover">
            <Icon name={commitsOpen() ? "down" : "chevron"} size={9} color={token("subtle-foreground")} />
            <Type role="caption" tone="muted-foreground" class="min-w-0 flex-1">
              {`Commits ahead of ${props.baseLabel()} (${data()!.commits.length})`}
            </Type>
          </Button>
          <If when={commitsOpen()}>
            <Scroll class="max-h-[140px]" contentClass="flex-col pb-1">
              <Each of={data()!.commits} key={(c) => c.oid}>{(c) =>
                <Button testID={`compare-commit-${c().short}`}
                  onPress={() => props.onSelectCommit(c().oid)}
                  class="mx-1 h-6 flex-row items-center gap-1.5 rounded-(--radius-tab) px-2 hover:bg-tab-hover">
                  <Icon name="gitCommit" size={11} color={token("subtle-foreground")} />
                  <Type role="caption" family="mono" tone="subtle-foreground" class="shrink-0">{c().short}</Type>
                  <Type role="caption" tone="foreground" class="min-w-0 flex-1" lines={1} overflow="ellipsis">
                    {c().subject}
                  </Type>
                </Button>
              }</Each>
            </Scroll>
          </If>
        </View>
      </If>

      <If when={data()!.files.length === 0}>
        <View class="flex-1 items-center justify-center gap-2 px-4">
          <Icon name="check" size={18} color={token("group-green")} />
          <Type role="body" tone="muted-foreground">{`No changes vs ${props.baseLabel()}.`}</Type>
        </View>
      </If>
      <If when={data()!.files.length > 0}>
        <VirtualTree class="min-h-0 flex-1" listClass="py-1"
          accessibilityLabel={`Changed files vs ${props.baseLabel()}`}
          items={tree().items} expanded={expanded()} selected={selected()}
          itemClass="mx-1 rounded-(--radius-tab) hover:bg-tab-hover selected:bg-tab-selected"
          renderItem={renderFileItem}
          onExpandedChange={({ expanded: next }) => expanded.set(next)}
          onSelectedChange={({ selected: id }) => {
            const item = tree().byId.get(id);
            if (!item || !data()) return;
            selected.set(id);
            props.onSelectFile(item.path, data()!.baseOid);
          }}
          onAction={({ id }) => {
            const item = tree().byId.get(id);
            if (item) props.onOpenSource(item.path);
          }} />
      </If>
    </If>
  </View>;
}
