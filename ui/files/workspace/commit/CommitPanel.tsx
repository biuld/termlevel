import { signal, token, untracked, View } from "nsh";
import { Button, Editor, Toggle, type EditorRef } from "nsh/base";
import type { GitChange, GitTransport } from "../../../git/git-types";
import { Hint } from "../../../shared/controls";
import { interfaceFont } from "../../../shared/fonts";
import { errorMessage } from "../../../shared/format";
import { Icon } from "../../../shared/icons";
import type { NotifyFn } from "../../../shared/notify";
import { Type } from "../../../shared/type";
import { StashPopover } from "./StashPopover";

/** IDEA-style docked Commit / Amend / Commit & Push panel inside `ChangesSidebar`. */
export function CommitPanel(props: {
  git?: GitTransport;
  repoRoot: () => string | null;
  changes: () => readonly GitChange[];
  counts: () => { staged: number; changed: number; untracked: number; conflicts: number };
  hasUpstreamOrRemote?: () => boolean;
  notify: NotifyFn;
  onCommitted: (pushed: boolean) => void;
}) {
  const message = signal("");
  const amend = signal(false);
  const busy = signal<"" | "commit" | "push">("");
  let editorRef: EditorRef | null = null;
  let prefillGen = 0;

  const setDraftMessage = (next: string) => {
    message.set(next);
    editorRef?.setValue(next);
  };

  const toggleAmend = () => {
    const next = !untracked(amend);
    amend.set(next);
    if (!next) {
      prefillGen++;
      return;
    }
    const root = untracked(props.repoRoot);
    const git = props.git;
    if (!git || !root || untracked(message).trim().length > 0) return;
    const reqId = ++prefillGen;
    void git.log(root, "HEAD", 1, 0).then(async (log) => {
      if (reqId !== prefillGen || !untracked(amend) || untracked(message).trim().length > 0) return;
      const head = log.commits[0];
      if (!head) return;
      let full = head.subject;
      try {
        const detail = await git.commit(root, head.oid);
        const body = detail.body?.trim();
        if (body) full = `${head.subject}\n\n${body}`;
      } catch {
        // Keep subject if commit detail read fails.
      }
      if (reqId !== prefillGen || !untracked(amend) || untracked(message).trim().length > 0) return;
      setDraftMessage(full);
    }).catch(() => {});
  };

  const canSubmit = () => {
    if (busy() !== "") return false;
    if (!props.git?.commitChanges || !props.repoRoot()) return false;
    if (props.counts().conflicts > 0) return false;
    if (message().trim().length === 0) return false;
    if (amend()) return true;
    const c = props.counts();
    if (c.staged > 0) return true;
    return props.changes().length > 0 && !!props.git.stagePaths;
  };

  const submitLabel = () => {
    if (busy() === "commit") return amend() ? "Amending…" : "Committing…";
    if (amend()) return "Amend";
    const staged = props.counts().staged;
    if (staged > 0) return `Commit (${staged})`;
    const total = props.changes().length;
    return total > 0 ? `Commit All (${total})` : "Commit";
  };

  const summaryText = () => {
    const c = props.counts();
    const total = props.changes().length;
    if (c.conflicts > 0) return `${c.conflicts} ${c.conflicts === 1 ? "conflict" : "conflicts"}`;
    if (c.staged > 0) {
      const rest = total - c.staged;
      return rest > 0 ? `${c.staged} staged · ${rest} unstaged` : `${c.staged} staged`;
    }
    if (total > 0) return `${total} unstaged (auto-stage)`;
    return amend() ? "Amend HEAD message" : "Clean";
  };

  const runCommit = async (andPush: boolean) => {
    const git = props.git;
    const root = untracked(props.repoRoot);
    const text = untracked(message).trim();
    const isAmend = untracked(amend);
    if (!git?.commitChanges || !root || !text || untracked(busy) !== "") return;
    busy.set(andPush ? "push" : "commit");
    try {
      const stagedCount = untracked(props.counts).staged;
      const totalCount = untracked(props.changes).length;
      if (!isAmend && stagedCount === 0 && totalCount > 0) {
        if (!git.stagePaths) throw new Error("Stage at least one file before committing.");
        await git.stagePaths(root, []);
      }
      const commitSummary = await git.commitChanges(root, text, isAmend);
      setDraftMessage("");
      amend.set(false);
      if (andPush) {
        try {
          const pushSummary = await git.push(root);
          props.onCommitted(true);
          props.notify("info", "Committed & pushed", `${commitSummary} · ${pushSummary}`);
        } catch (pushErr) {
          props.onCommitted(false);
          props.notify("error", "Committed, but push failed", errorMessage(pushErr, "Push failed."));
        }
      } else {
        props.onCommitted(false);
        props.notify("info", isAmend ? "Commit amended" : "Changes committed", commitSummary);
      }
    } catch (err) {
      props.notify("error", isAmend ? "Amend failed" : "Commit failed", errorMessage(err, "Git commit failed."));
    } finally {
      busy.set("");
    }
  };

  return <View testID="changes-commit-panel" class="shrink-0 flex-col gap-1.5 border-t border-border bg-chrome/40 px-2.5 py-2">
    <View class="flex-row items-center gap-1.5">
      <Icon name="gitCommit" size={12} color={token("muted-foreground")} />
      <Type role="caption" tone={props.counts().conflicts > 0 ? "destructive" : "muted-foreground"}
        class="min-w-0 flex-1" lines={1}>
        {summaryText()}
      </Type>
      <StashPopover
        git={props.git}
        repoRoot={props.repoRoot}
        hasChanges={() => props.changes().length > 0}
        notify={props.notify}
        onMutated={() => props.onCommitted(false)}
      />
      <Toggle
        testID="changes-commit-amend"
        accessibilityLabel="Amend previous commit"
        pressed={amend()}
        disabled={busy() !== ""}
        tooltip={<Hint placement="top">Amend previous HEAD commit</Hint>}
        onChange={() => toggleAmend()}
        class="h-5 shrink-0 items-center justify-center rounded-(--radius-control) border border-border/70 px-1.5 hover:bg-control-hover aria-pressed:border-primary/60 aria-pressed:bg-control-selected focus-visible:ring-2 ring-ring"
      >
        <Type role="caption" tone={amend() ? "foreground" : "muted-foreground"}>Amend</Type>
      </Toggle>
    </View>

    <View class="overflow-hidden rounded-(--radius-control) border border-sidebar-border bg-sidebar px-2 py-1">
      <Editor
        testID="changes-commit-input"
        accessibilityLabel="Commit message"
        ref={(ref) => { editorRef = ref; }}
        defaultValue=""
        placeholder={amend() ? "Amend commit message…" : "Commit message…"}
        minRows={3}
        maxRows={6}
        lineNumbers={false}
        folding={false}
        activeLine={false}
        indentGuides={false}
        autoClose={false}
        softWrap
        scrollBeyondLastLine={false}
        readOnly={busy() !== ""}
        fontFamily={interfaceFont()}
        fontSize={token("text-body")}
        lineHeight={token("leading-body") + 2}
        onChange={({ value }) => message.set(value)}
      />
    </View>

    <View class="flex-row items-center gap-1.5">
      <Button
        testID="changes-commit-submit"
        disabled={!canSubmit()}
        busy={busy() === "commit"}
        onPress={() => { void runCommit(false); }}
        class="h-(--height-control) flex-1 flex-row items-center justify-center gap-1.5 rounded-(--radius-control) bg-tab-selected px-2.5 focus-visible:ring-2 ring-ring"
        classList={{ "opacity-40": !canSubmit() }}
      >
        <Type role="label" tone="foreground">{submitLabel()}</Type>
      </Button>
      <Button
        testID="changes-commit-push"
        accessibilityLabel="Commit and Push"
        disabled={!canSubmit()}
        busy={busy() === "push"}
        tooltip={<Hint placement="top">Commit and push current branch</Hint>}
        onPress={() => { void runCommit(true); }}
        class="h-(--height-control) shrink-0 flex-row items-center justify-center gap-1 rounded-(--radius-control) border border-border px-2 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-ring"
        classList={{ "opacity-40": !canSubmit() }}
      >
        <Icon name="gitPush" size={13} color={token("icon")} />
        <Type role="caption" tone="foreground">{busy() === "push" ? "Pushing…" : "& Push"}</Type>
      </Button>
    </View>
  </View>;
}
