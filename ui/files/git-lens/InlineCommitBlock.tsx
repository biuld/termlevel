import { cleanup, effect, signal, Text, token, untracked, View } from "nsh";
import { DiffView, type DiffLayout } from "nsh/base";
import type { GitBlameCommit, GitCommitDetail } from "../../git/git-types";
import { Action, IconButton } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { errorMessage } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import { formatCommitDate, formatRelativeAge } from "./blame-model";

export const INLINE_COMMIT_SUMMARY_HEIGHT = 114;
export const INLINE_COMMIT_DIFF_HEIGHT = 304;

/** Native `EditorBlock` (`placement: "below"`) showing line commit details and optional inline DiffView. */
export function InlineCommitBlock(props: {
  line0: number;
  commit: GitBlameCommit;
  showDiff: boolean;
  diffLayout: () => DiffLayout;
  loadCommitDetail: (oid: string) => Promise<GitCommitDetail>;
  loadFileDiff: (oid: string) => Promise<string>;
  onToggleDiff: () => void;
  onOpenCommitTab: (commit: GitBlameCommit) => void;
  onCopySha: (commit: GitBlameCommit) => void;
  onClose: () => void;
}) {
  const detail = signal<GitCommitDetail | null>(null);
  const patch = signal<string | null>(null);
  const loadingPatch = signal(false);
  const patchError = signal("");
  let disposed = false;
  cleanup(() => { disposed = true; });

  effect(() => {
    const commit = props.commit;
    if (commit.uncommitted) {
      detail.set(null);
      return;
    }
    untracked(() => {
      void props.loadCommitDetail(commit.oid).then((loaded) => {
        if (!disposed) detail.set(loaded);
      }).catch(() => {
        // Summary from blame stays visible even if full commit metadata fails.
      });
    });
  });

  effect(() => {
    const commit = props.commit;
    const wantDiff = props.showDiff;
    if (!wantDiff || commit.uncommitted) return;
    if (untracked(patch) !== null) return;
    untracked(() => {
      loadingPatch.set(true);
      patchError.set("");
      void props.loadFileDiff(commit.oid).then((text) => {
        if (!disposed) patch.set(text);
      }).catch((err) => {
        if (!disposed) patchError.set(errorMessage(err, "Could not load file diff."));
      }).finally(() => {
        if (!disposed) loadingPatch.set(false);
      });
    });
  });

  const commit = props.commit;
  const age = commit.uncommitted ? "" : formatRelativeAge(commit.authorTime);
  const exactDate = commit.uncommitted ? "" : formatCommitDate(commit.authorTime);
  const body = () => detail()?.body.trim() ?? "";

  return <View testID={`gitlens-inline-commit-${props.line0}`}
    class="h-full w-full px-2 py-1.5">
    <View class="h-full w-full flex-col gap-1.5 overflow-hidden rounded-(--radius-tab) border border-border bg-git-lens-surface px-3 py-2">
      <View class="shrink-0 flex-row items-center gap-2">
        <Icon name="gitCommit" size={13} color={token("primary")} />
        <If when={!commit.uncommitted}>
          <View class="rounded-(--radius-control) bg-muted px-1.5 py-0.5">
            <Text style={{
              fontFamily: monoFont(),
              fontSize: token("text-caption"),
              color: token("foreground"),
            }}>{commit.short}</Text>
          </View>
        </If>
        <Type role="label" tone="foreground" class="min-w-0 flex-1" lines={1}>
          {commit.uncommitted ? "Working tree (not committed yet)" : (commit.summary || "(no commit message)")}
        </Type>
        <IconButton icon="close" label="Close commit preview" testID="gitlens-inline-close"
          onPress={props.onClose} />
      </View>

      <View class="shrink-0 flex-row items-center gap-2">
        <Type role="caption" tone="muted-foreground" class="min-w-0 shrink" lines={1}>
          {commit.uncommitted
            ? `Line ${props.line0 + 1} has uncommitted local modifications.`
            : [commit.author || "Unknown", age, exactDate].filter(Boolean).join(" · ")}
        </Type>
        <If when={!commit.uncommitted && !!detail() && detail()!.files.length > 0}>
          <Type role="caption" tone="subtle-foreground" lines={1}>
            {`${detail()!.files.length} ${detail()!.files.length === 1 ? "file" : "files"} (+${detail()!.additions ?? 0} -${detail()!.deletions ?? 0})`}
          </Type>
        </If>
      </View>

      <If when={!props.showDiff && !!body()}>
        <Type role="caption" tone="muted-foreground" lines={1}>{body()}</Type>
      </If>

      <View class="shrink-0 flex-row items-center gap-1.5 pt-0.5">
        <If when={!commit.uncommitted}>
          <Action testID="gitlens-inline-toggle-diff" onPress={props.onToggleDiff}>
            {props.showDiff ? "Hide diff" : "Show diff"}
          </Action>
          <Action testID="gitlens-inline-open-commit" onPress={() => props.onOpenCommitTab(commit)}>
            Open commit tab
          </Action>
          <Action testID="gitlens-inline-copy-sha" onPress={() => props.onCopySha(commit)}>
            Copy SHA
          </Action>
        </If>
      </View>

      <If when={props.showDiff && !commit.uncommitted}>
        <View class="min-h-0 flex-1 overflow-hidden rounded-(--radius-control) border border-border bg-terminal-background">
          <If when={loadingPatch()}>
            <View class="flex-1 items-center justify-center">
              <Type role="caption" tone="muted-foreground">Loading diff…</Type>
            </View>
          </If>
          <If when={!loadingPatch() && !!patchError()}>
            <View class="flex-1 items-center justify-center px-3">
              <Type role="caption" tone="destructive" lines={2}>{patchError()}</Type>
            </View>
          </If>
          <If when={!loadingPatch() && !patchError() && patch() !== null}>
            <If when={(patch() ?? "").trim().length > 0} else={
              <View class="flex-1 items-center justify-center">
                <Type role="caption" tone="muted-foreground">No textual diff for this file in the selected commit.</Type>
              </View>
            }>
              <DiffView testID="gitlens-inline-diffview"
                class="min-h-0 flex-1"
                patch={patch()!}
                layout={props.diffLayout()}
                fontFamily={monoFont()}
                fontSize={token("text-caption")}
                lineHeight={token("leading-caption") + 3} />
            </If>
          </If>
        </View>
      </If>
    </View>
  </View>;
}
