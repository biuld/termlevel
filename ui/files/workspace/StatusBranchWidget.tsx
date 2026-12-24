import { computed, effect, List, signal, token, untracked, View } from "nsh";
import { Button, Input, Popover } from "nsh/base";
import { DialogKeys, Hint, IconButton, overlaySurfaceClass } from "../../shared/controls";
import { interfaceFont } from "../../shared/fonts";
import { errorMessage, slugifyId } from "../../shared/format";
import { Icon } from "../../shared/icons";
import type { NotifyFn } from "../../shared/notify";
import { Type } from "../../shared/type";
import type { GitBranch, GitTransport } from "../../git/git-types";
import { gitOperation } from "../../git/operation-gate";
import { scopedGit } from "../../git/scoped-git";

/**
 * JetBrains IDEA-style clickable Git branch widget in `EditorStatusBar`:
 * displays current branch, sync counts (`↑ahead ↓behind`), and active operation
 * (`REBASE`, `MERGE`, etc.), and opens a fast searchable branch switcher +
 * Fetch / Pull / Push / Create Branch / Open History popover.
 */
export function StatusBranchWidget(props: {
  git?: GitTransport;
  preview: boolean;
  repoRoot: () => string | null;
  branch: () => string | null;
  detached: () => boolean;
  ahead: () => number;
  behind: () => number;
  operation: () => string | null;
  notify: NotifyFn;
  onMutated: () => void;
  onOpenHistory?: () => void;
}) {
  const git = props.git ? scopedGit(props.git) : undefined;
  const open = signal(false);
  const query = signal("");
  const branches = signal<GitBranch[]>([]);
  const loading = signal(false);
  const busy = signal(false);
  const error = signal("");
  const smartCheckoutTarget = signal<string | null>(null);
  let loadGen = 0;

  function loadBranches() {
    const root = props.repoRoot();
    if (!git || !root) return;
    const tokenId = ++loadGen;
    loading.set(true);
    error.set("");
    void git.branches(root).then((res) => {
      if (tokenId !== loadGen) return;
      if (res.error) {
        error.set(res.error);
      } else {
        const list = res.branches.filter((b) => b.kind !== "tag");
        list.sort((a, b) => {
          if (a.current !== b.current) return a.current ? -1 : 1;
          if (a.kind !== b.kind) return a.kind === "local" ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
        branches.set(list);
      }
    }).catch((err) => {
      if (tokenId !== loadGen) return;
      error.set(errorMessage(err, "Could not load branches."));
    }).finally(() => {
      if (tokenId === loadGen) loading.set(false);
    });
  }

  effect(() => {
    if (!open()) return;
    untracked(() => {
      query.set("");
      smartCheckoutTarget.set(null);
      loadBranches();
    });
  });

  const filtered = computed(() => {
    const needle = query().trim().toLowerCase();
    if (!needle) return branches();
    return branches().filter((b) =>
      b.name.toLowerCase().includes(needle) || b.fullName.toLowerCase().includes(needle),
    );
  });

  const canCreateFromQuery = computed(() => {
    if (props.preview) return false;
    const name = query().trim();
    if (!name || /\s/.test(name) || name.startsWith("-")) return false;
    return !branches().some((b) => b.kind === "local" && b.name.toLowerCase() === name.toLowerCase());
  });

  async function runAction(
    label: string,
    fn: (root: string) => Promise<string>,
    options?: { closeOnSuccess?: boolean; checkoutBranch?: string },
  ) {
    const root = props.repoRoot();
    if (!git || !root || busy() || props.preview) return;
    busy.set(true);
    error.set("");
    smartCheckoutTarget.set(null);
    try {
      const msg = await gitOperation(root, () => fn(root));
      if (options?.closeOnSuccess) open.set(false);
      props.notify("info", label, msg || `${label} succeeded.`);
      props.onMutated();
      loadBranches();
    } catch (err) {
      const msg = errorMessage(err, `${label} failed.`);
      error.set(msg);
      const lower = msg.toLowerCase();
      if (
        options?.checkoutBranch
        && git.smartCheckout
        && (lower.includes("overwritten by checkout") || lower.includes("commit your changes or stash"))
      ) {
        smartCheckoutTarget.set(options.checkoutBranch);
      }
      props.notify("error", `${label} failed`, msg);
    } finally {
      busy.set(false);
    }
  }

  const branchLabel = () => {
    const b = props.branch();
    if (!b) return "HEAD";
    return props.detached() ? `HEAD@${b}` : b;
  };
  const opBadge = () => {
    const op = props.operation();
    return op ? op.toUpperCase() : null;
  };

  return <If when={!!props.repoRoot() && !!git}>
    <Popover open={open()} onOpenChange={({ open: next }) => open.set(next)}
      placement="top" align="start" offset={6} margin={8}
      popupClass={`w-[296px] ${overlaySurfaceClass}`}
      popupStyle={{ boxShadow: [{ x: 0, y: 8, blur: 24, color: token("panel-shadow") }] }}
      trigger={
        <Button testID="editor-status-branch"
          accessibilityLabel={`Git branch ${branchLabel()}`}
          tooltip={<Hint>{`Git branch: ${branchLabel()} (click to switch)`}</Hint>}
          class="h-[20px] max-w-[220px] shrink-0 flex-row items-center gap-1 rounded-(--radius-control) px-1.5 hover:bg-control-hover active:bg-control-pressed">
          <Icon name="gitBranch" size={11} color={token("primary")} />
          <Type role="caption" family="mono" tone="foreground" class="min-w-0 shrink" lines={1}
            overflow="ellipsis-middle">{branchLabel()}</Type>
          <If when={props.ahead() > 0 || props.behind() > 0}>
            <Type role="caption" family="mono" tone="subtle-foreground" lines={1}>
              {`${props.ahead() > 0 ? `↑${props.ahead()}` : ""}${props.ahead() > 0 && props.behind() > 0 ? " " : ""}${props.behind() > 0 ? `↓${props.behind()}` : ""}`}
            </Type>
          </If>
          <If when={!!opBadge()}>
            <View class="rounded-(--radius-control) bg-notification-warning-muted px-1 py-px">
              <Type role="caption" family="mono" tone="git-modified">{opBadge()!}</Type>
            </View>
          </If>
        </Button>
      }>
      <View testID="status-branch-popover" class="flex-col">
        <DialogKeys dismiss={() => open.set(false)} />
        <View class="flex-row items-center gap-1 border-b border-border px-2.5 py-1.5">
          <Icon name="gitBranch" size={12} color={token("primary")} />
          <Type role="label" family="mono" tone="foreground" class="min-w-0 flex-1" lines={1}
            overflow="ellipsis-middle">{branchLabel()}</Type>
          <IconButton compact icon="gitFetch" label="Fetch" testID="status-branch-fetch"
            disabled={props.preview || busy()}
            onPress={() => { void runAction("Fetch", (root) => git!.fetch(root)); }} />
          <IconButton compact icon="gitPull" label="Pull (fast-forward)" testID="status-branch-pull"
            disabled={props.preview || busy()}
            onPress={() => { void runAction("Pull", (root) => git!.pull(root)); }} />
          <IconButton compact icon="gitPush" label="Push" testID="status-branch-push"
            disabled={props.preview || busy()}
            onPress={() => { void runAction("Push", (root) => git!.push(root)); }} />
          <If when={!!props.onOpenHistory}>
            <IconButton compact icon="history" label="Open Git History" testID="status-branch-history"
              onPress={() => { open.set(false); props.onOpenHistory!(); }} />
          </If>
        </View>

        <View class="border-b border-border p-2">
          <View class="h-7 flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-search-field px-2">
            <Icon name="search" size={12} color={token("search-icon")} />
            <Input testID="status-branch-search"
              accessibilityLabel="Switch or create branch"
              value={query()}
              placeholder="Switch or create branch…"
              autoFocus
              submitBehavior="submit"
              onChange={({ value }) => query.set(value)}
              onSubmit={() => {
                const first = filtered()[0];
                if (first && !first.current && !props.preview) {
                  void runAction("Checkout", (root) => git!.checkout(root, first.name), {
                    closeOnSuccess: true,
                    checkoutBranch: first.name,
                  });
                } else if (canCreateFromQuery()) {
                  const name = query().trim();
                  void runAction("Create branch", (root) => git!.createBranch(root, name, "HEAD", true), {
                    closeOnSuccess: true,
                  });
                }
              }}
              class="h-full min-w-0 flex-1 bg-transparent text-(length:--text-body) text-foreground"
              style={{ fontFamily: interfaceFont() }} />
          </View>
        </View>

        <If when={!!error()}>
          <View class="gap-1.5 border-b border-border bg-notification-error-muted px-2.5 py-1.5">
            <Type role="caption" tone="foreground" lines={2}>{error()}</Type>
            <If when={!!smartCheckoutTarget() && !!git?.smartCheckout}>
              <Button testID="status-branch-smart-checkout"
                disabled={busy()}
                onPress={() => {
                  const target = smartCheckoutTarget();
                  if (!target || !git?.smartCheckout) return;
                  void runAction("Smart checkout", (root) => git.smartCheckout!(root, target), { closeOnSuccess: true });
                }}
                class="h-6 flex-row items-center justify-center rounded-(--radius-control) bg-tab-selected px-2 hover:bg-control-hover">
                <Type role="caption" tone="foreground">{`Smart Checkout ${smartCheckoutTarget()} (Stash & Switch)`}</Type>
              </Button>
            </If>
          </View>
        </If>

        <If when={canCreateFromQuery()}>
          <View class="border-b border-border p-1.5">
            <Button testID="status-branch-create"
              disabled={busy()}
              onPress={() => {
                const name = query().trim();
                open.set(false);
                void runAction("Create branch", (root) => git!.createBranch(root, name, "HEAD", true));
              }}
              class="h-[28px] w-full flex-row items-center gap-2 rounded-(--radius-tab) px-2 hover:bg-control-hover active:bg-control-pressed">
              <Icon name="plus" size={12} color={token("primary")} />
              <Type role="body" tone="foreground" class="min-w-0 flex-1" lines={1}>
                {`Create & checkout "${query().trim()}"`}
              </Type>
            </Button>
          </View>
        </If>

        <If when={loading() && branches().length === 0}>
          <View class="h-20 items-center justify-center">
            <Type role="caption" tone="muted-foreground">Loading branches…</Type>
          </View>
        </If>
        <If when={!loading() && filtered().length === 0 && !canCreateFromQuery()}>
          <View class="h-16 items-center justify-center px-3">
            <Type role="caption" tone="muted-foreground">No matching branches.</Type>
          </View>
        </If>
        <If when={filtered().length > 0}>
          <List each={filtered()} keyExtractor={(item) => item.fullName}
            style={{ height: Math.min(228, filtered().length * 28 + 12) }}
            estimatedItemSize={28} contentClass="p-1.5">
            {(item) =>
              <Button testID={`status-branch-item-${slugifyId(item().fullName)}`}
                selected={item().current}
                disabled={props.preview || busy() || item().current}
                onPress={() => {
                  void runAction("Checkout", (root) => git!.checkout(root, item().name), {
                    closeOnSuccess: true,
                    checkoutBranch: item().name,
                  });
                }}
                class="h-[28px] w-full flex-row items-center gap-2 rounded-(--radius-tab) px-2 hover:bg-control-hover active:bg-control-pressed">
                <Icon name="gitBranch" size={12} color={token(item().current ? "primary" : "icon")} />
                <Type role="body" tone={item().current ? "foreground" : "muted-foreground"}
                  class={`min-w-0 flex-1 ${item().current ? "font-medium" : ""}`}
                  lines={1} overflow="ellipsis-middle">{item().name}</Type>
                <If when={item().kind === "remote"}>
                  <Type role="caption" tone="subtle-foreground">remote</Type>
                </If>
                <If when={item().current}>
                  <Icon name="check" size={11} color={token("primary")} />
                </If>
              </Button>
            }
          </List>
        </If>
      </View>
    </Popover>
  </If>;
}
