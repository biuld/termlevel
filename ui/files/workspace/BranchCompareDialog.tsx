import { computed, effect, List, signal, token, untracked, View } from "nsh";
import { Button, Input } from "nsh/base";
import { Action, AppDialog, DialogActions } from "../../shared/controls";
import { interfaceFont } from "../../shared/fonts";
import { errorMessage, pathBasename, slugifyId } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { GitBranch, GitTransport } from "../../git/git-types";
import { scopedGit } from "../../git/scoped-git";

/**
 * Searchable picker dialog for `Compare with Branch or Tag…`, opening a working-tree
 * vs selected branch/tag diff tab inside `DockArea`.
 */
export function BranchCompareDialog(props: {
  open: () => boolean;
  git?: GitTransport;
  repoRoot: () => string;
  gitPath: () => string;
  onChoose: (branch: GitBranch) => void;
  onClose: () => void;
}) {
  const git = props.git ? scopedGit(props.git) : undefined;
  const branches = signal<GitBranch[]>([]);
  const query = signal("");
  const loading = signal(false);
  const error = signal("");
  let loadGen = 0;

  effect(() => {
    const isOpen = props.open();
    const root = props.repoRoot();
    if (!isOpen) return;
    untracked(() => {
      query.set("");
      error.set("");
      if (!git || !root) {
        branches.set([]);
        error.set("Git repository is unavailable.");
        return;
      }
      const tokenId = ++loadGen;
      loading.set(true);
      void git.branches(root).then((res) => {
        if (tokenId !== loadGen) return;
        if (res.error) {
          error.set(res.error);
          branches.set([]);
        } else {
          const kindRank: Record<GitBranch["kind"], number> = { local: 0, remote: 1, tag: 2 };
          const sorted = [...res.branches].sort((a, b) => {
            if (a.current !== b.current) return a.current ? -1 : 1;
            if (kindRank[a.kind] !== kindRank[b.kind]) return kindRank[a.kind] - kindRank[b.kind];
            return a.name.localeCompare(b.name);
          });
          branches.set(sorted);
        }
      }).catch((err) => {
        if (tokenId !== loadGen) return;
        error.set(errorMessage(err, "Could not load branches."));
      }).finally(() => {
        if (tokenId === loadGen) loading.set(false);
      });
    });
  });

  const filtered = computed(() => {
    const needle = query().trim().toLowerCase();
    if (!needle) return branches();
    return branches().filter((b) =>
      b.name.toLowerCase().includes(needle) || b.fullName.toLowerCase().includes(needle),
    );
  });

  const fileName = () => pathBasename(props.gitPath(), props.gitPath());

  return <AppDialog open={props.open()} label="Compare with branch or tag"
    title={`Compare ${fileName()} with branch or tag`}
    frame="w-[440px] max-w-[92%]"
    dismiss={props.onClose}>
    <View class="h-8 flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-search-field px-2.5">
      <Icon name="search" size={13} color={token("search-icon")} />
      <Input testID="branch-compare-search"
        accessibilityLabel="Filter branches and tags"
        value={query()}
        placeholder="Search branches & tags…"
        autoFocus
        submitBehavior="submit"
        onChange={({ value }) => query.set(value)}
        onSubmit={() => {
          const first = filtered()[0];
          if (first) props.onChoose(first);
        }}
        class="h-full min-w-0 flex-1 bg-transparent text-(length:--text-body) text-foreground"
        style={{ fontFamily: interfaceFont() }} />
      <If when={!!query()}>
        <Button accessibilityLabel="Clear search" onPress={() => query.set("")}
          class="h-5 w-5 items-center justify-center rounded-(--radius-control) hover:bg-control-hover">
          <Icon name="close" size={10} color={token("search-icon")} />
        </Button>
      </If>
    </View>
    <View class="h-[260px] overflow-hidden rounded-(--radius-control) border border-border bg-sidebar">
      <If when={loading()}>
        <View class="flex-1 items-center justify-center">
          <Type role="body" tone="muted-foreground">Loading branches…</Type>
        </View>
      </If>
      <If when={!loading() && !!error()}>
        <View class="flex-1 items-center justify-center px-4">
          <Type role="body" tone="muted-foreground" class="text-center">{error()}</Type>
        </View>
      </If>
      <If when={!loading() && !error() && filtered().length === 0}>
        <View class="flex-1 items-center justify-center px-4">
          <Type role="body" tone="muted-foreground">No matching branches or tags.</Type>
        </View>
      </If>
      <If when={!loading() && !error() && filtered().length > 0}>
        <List each={filtered()} keyExtractor={(item) => item.fullName}
          class="min-h-0 flex-1" estimatedItemSize={30} contentClass="p-1.5">
          {(item) =>
            <Button testID={`branch-compare-item-${slugifyId(item().fullName)}`}
              onPress={() => props.onChoose(item())}
              class="h-[30px] w-full flex-row items-center gap-2 rounded-(--radius-tab) px-2.5 hover:bg-control-hover active:bg-control-pressed">
              <Icon name={item().kind === "tag" ? "gitTag" : "gitBranch"} size={12}
                color={token(item().current ? "primary" : "icon")} />
              <Type role="body" tone="foreground" class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">
                {item().name}
              </Type>
              <Type role="caption" tone="subtle-foreground">
                {item().current ? "HEAD" : item().kind}
              </Type>
            </Button>
          }
        </List>
      </If>
    </View>
    <DialogActions>
      <Action onPress={props.onClose}>Cancel</Action>
    </DialogActions>
  </AppDialog>;
}
