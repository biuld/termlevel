import { Overlay, Text, token, View, type ViewRef } from "nsh";
import type { GitBlameCommit } from "../../../git/git-types";
import { Action, DialogKeys } from "../../../shared/controls";
import { monoFont } from "../../../shared/fonts";
import { Icon } from "../../../shared/icons";
import { Type } from "../../../shared/type";
import { formatCommitDate, formatRelativeAge } from "./blame-model";

export interface CommitPopoverState {
  id: string;
  commit: GitBlameCommit;
  anchor: ViewRef;
  placement: "top" | "bottom";
  onOpenCommitDiff: () => void;
  onCopySha: () => void;
}

/** Lightweight click-triggered commit popover anchored to a CodeLens pill or status-bar blame chip. */
export function CommitPopover(props: {
  popover: () => CommitPopoverState | null;
  onDismiss: () => void;
}) {
  return <If when={!!props.popover()}>
    {() => {
      const current = props.popover();
      if (!current) return null;
      const { commit, anchor, placement } = current;
      const age = commit.uncommitted ? "" : formatRelativeAge(commit.authorTime);
      const exactDate = commit.uncommitted ? "" : formatCommitDate(commit.authorTime);

      return <Overlay anchor={anchor} placement={placement} align="start" offset={6} margin={8}
        onCancel={props.onDismiss} onPressOutside={props.onDismiss}>
        <DialogKeys dismiss={props.onDismiss} />
        <View testID="gitlens-commit-popover"
          class="w-[320px] flex-col gap-2 rounded-(--radius-dialog) border border-border bg-popover p-2.5"
          style={{ boxShadow: [{ x: 0, y: 6, blur: 18, color: token("panel-shadow") }] }}>
          <View class="flex-row items-center gap-1.5">
            <Icon name="gitCommit" size={13} color={token("primary")} />
            <Type role="label" tone="foreground" class="min-w-0 shrink" lines={1}>
              {commit.uncommitted ? "Not Committed Yet" : (commit.author || "Unknown")}
            </Type>
            <If when={!!age}>
              <Type role="caption" tone="muted-foreground" lines={1}>{age}</Type>
            </If>
            <View class="flex-1" />
            <If when={!commit.uncommitted}>
              <View class="rounded-(--radius-control) bg-muted px-1.5 py-0.5">
                <Text style={{
                  fontFamily: monoFont(),
                  fontSize: token("text-caption"),
                  color: token("muted-foreground"),
                }}>{commit.short}</Text>
              </View>
            </If>
          </View>

          <Type role="body" tone="foreground" lines={2}>
            {commit.uncommitted ? "Working-tree changes not yet committed to Git." : (commit.summary || "(no commit message)")}
          </Type>

          <If when={!!exactDate}>
            <Type role="caption" tone="subtle-foreground" lines={1}>
              {commit.email ? `${commit.email} · ${exactDate}` : exactDate}
            </Type>
          </If>

          <If when={!commit.uncommitted}>
            <View class="flex-row items-center gap-1.5 border-t border-border pt-2">
              <Action testID="gitlens-popover-open-commit" onPress={() => {
                props.onDismiss();
                current.onOpenCommitDiff();
              }}>Open commit diff</Action>
              <Action testID="gitlens-popover-copy-sha" onPress={() => {
                current.onCopySha();
                props.onDismiss();
              }}>Copy SHA</Action>
            </View>
          </If>
        </View>
      </Overlay>;
    }}
  </If>;
}
