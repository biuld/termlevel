import { effect, List, signal, token, untracked, View } from "nsh";
import { Button, Input, Popover } from "nsh/base";
import type { GitStash, GitTransport } from "../../../git/git-types";
import { DialogKeys, Hint, overlaySurfaceClass } from "../../../shared/controls";
import { interfaceFont } from "../../../shared/fonts";
import { errorMessage } from "../../../shared/format";
import { Icon } from "../../../shared/icons";
import type { NotifyFn } from "../../../shared/notify";
import { Type } from "../../../shared/type";

/** Popover for pushing working-tree changes to Git stash and applying/popping/dropping existing stashes. */
export function StashPopover(props: {
  git?: GitTransport;
  repoRoot: () => string | null;
  hasChanges: () => boolean;
  notify: NotifyFn;
  onMutated: () => void;
}) {
  const open = signal(false);
  const stashes = signal<GitStash[]>([]);
  const loading = signal(false);
  const busy = signal(false);
  const draft = signal("");
  const error = signal("");
  let loadGen = 0;

  const loadStashes = () => {
    const git = props.git;
    const root = props.repoRoot();
    if (!git?.stashes || !root) return;
    const reqId = ++loadGen;
    loading.set(true);
    void git.stashes(root).then((res) => {
      if (reqId !== loadGen) return;
      if (res.error) {
        error.set(res.error);
      } else {
        stashes.set(res.stashes);
        error.set("");
      }
    }).catch((err) => {
      if (reqId !== loadGen) return;
      error.set(errorMessage(err, "Could not list stashes."));
    }).finally(() => {
      if (reqId === loadGen) loading.set(false);
    });
  };

  effect(() => {
    if (!open()) return;
    untracked(() => loadStashes());
  });

  const runStashOp = async (title: string, fn: (root: string) => Promise<string>, clearDraft = false) => {
    const root = untracked(props.repoRoot);
    if (!root || untracked(busy)) return;
    busy.set(true);
    error.set("");
    try {
      const msg = await fn(root);
      if (clearDraft) draft.set("");
      loadStashes();
      props.onMutated();
      props.notify("info", title, msg);
    } catch (err) {
      const msg = errorMessage(err, `${title} failed.`);
      error.set(msg);
      props.notify("error", `${title} failed`, msg);
    } finally {
      busy.set(false);
    }
  };

  return <If when={!!props.git?.stashes && !!props.git?.stashPush}>
    <Popover
      open={open()}
      onOpenChange={({ open: next }) => open.set(next)}
      placement="top"
      align="end"
      offset={6}
      margin={8}
      popupClass={`w-[320px] ${overlaySurfaceClass}`}
      popupStyle={{ boxShadow: [{ x: 0, y: 8, blur: 24, color: token("panel-shadow") }] }}
      trigger={
        <Button
          testID="changes-stash-trigger"
          accessibilityLabel="Git Stash"
          tooltip={<Hint placement="top">Stash changes or restore saved stashes</Hint>}
          class="h-5 shrink-0 flex-row items-center justify-center gap-1 rounded-(--radius-control) border border-border/70 px-1.5 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-ring"
        >
          <Type role="caption" tone="muted-foreground">
            {stashes().length > 0 ? `Stash (${stashes().length})` : "Stash"}
          </Type>
        </Button>
      }
    >
      <View testID="changes-stash-popover" class="flex-col">
        <DialogKeys dismiss={() => open.set(false)} />
        <View class="flex-row items-center gap-1.5 border-b border-border px-2.5 py-2">
          <Input
            testID="changes-stash-message"
            accessibilityLabel="Stash message"
            value={draft()}
            placeholder="Stash message (optional)…"
            submitBehavior="submit"
            onChange={({ value }) => draft.set(value)}
            onSubmit={() => {
              if (props.hasChanges() && !busy()) {
                void runStashOp("Stashed changes", (root) => props.git!.stashPush!(root, draft().trim(), true), true);
              }
            }}
            class="h-7 min-w-0 flex-1 rounded-(--radius-control) border border-border bg-search-field px-2 text-(length:--text-body) text-foreground"
            style={{ fontFamily: interfaceFont() }}
          />
          <Button
            testID="changes-stash-push"
            disabled={busy() || !props.hasChanges()}
            onPress={() => {
              void runStashOp("Stashed changes", (root) => props.git!.stashPush!(root, draft().trim(), true), true);
            }}
            class="h-7 shrink-0 items-center justify-center rounded-(--radius-control) bg-tab-selected px-2.5 focus-visible:ring-2 ring-ring"
            classList={{ "opacity-40": busy() || !props.hasChanges() }}
          >
            <Type role="caption" tone="foreground">Stash</Type>
          </Button>
        </View>

        <If when={!!error()}>
          <View class="border-b border-border bg-notification-error-muted px-2.5 py-1">
            <Type role="caption" tone="foreground" lines={2}>{error()}</Type>
          </View>
        </If>

        <If when={loading() && stashes().length === 0}>
          <View class="h-16 items-center justify-center">
            <Type role="caption" tone="muted-foreground">Loading stashes…</Type>
          </View>
        </If>
        <If when={!loading() && stashes().length === 0}>
          <View class="h-16 items-center justify-center px-3">
            <Type role="caption" tone="muted-foreground">No saved stashes.</Type>
          </View>
        </If>
        <If when={stashes().length > 0}>
          <List
            each={stashes()}
            keyExtractor={(item) => item.reference}
            style={{ height: Math.min(220, stashes().length * 44 + 8) }}
            estimatedItemSize={44}
            contentClass="p-1"
          >
            {(item) =>
              <View testID={`stash-row-${item().index}`}
                class="h-[42px] w-full flex-row items-center gap-1.5 rounded-(--radius-tab) px-2 hover:bg-control-hover">
                <Icon name="files" size={12} color={token("muted-foreground")} />
                <View class="min-w-0 flex-1 flex-col">
                  <Type role="caption" tone="foreground" lines={1} overflow="ellipsis">
                    {item().message || item().reference}
                  </Type>
                  <Type role="caption" family="mono" tone="subtle-foreground" lines={1}>
                    {item().reference}
                  </Type>
                </View>
                <If when={!!props.git?.stashPop}>
                  <Button testID={`stash-pop-${item().index}`} disabled={busy()}
                    onPress={() => { void runStashOp("Popped stash", (root) => props.git!.stashPop!(root, item().index)); }}
                    class="h-5 items-center justify-center rounded-(--radius-control) border border-border px-1.5 hover:bg-tab-selected">
                    <Type role="caption" tone="foreground">Pop</Type>
                  </Button>
                </If>
                <If when={!!props.git?.stashApply}>
                  <Button testID={`stash-apply-${item().index}`} disabled={busy()}
                    onPress={() => { void runStashOp("Applied stash", (root) => props.git!.stashApply!(root, item().index)); }}
                    class="h-5 items-center justify-center rounded-(--radius-control) border border-border px-1.5 hover:bg-tab-selected">
                    <Type role="caption" tone="muted-foreground">Apply</Type>
                  </Button>
                </If>
                <If when={!!props.git?.stashDrop}>
                  <Button testID={`stash-drop-${item().index}`} disabled={busy()}
                    onPress={() => { void runStashOp("Dropped stash", (root) => props.git!.stashDrop!(root, item().index)); }}
                    class="h-5 items-center justify-center rounded-(--radius-control) px-1.5 hover:bg-control-hover">
                    <Type role="caption" tone="destructive">Drop</Type>
                  </Button>
                </If>
              </View>
            }
          </List>
        </If>
      </View>
    </Popover>
  </If>;
}
