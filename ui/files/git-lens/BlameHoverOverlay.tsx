import { Overlay, Text, token, View, type Bounds } from "nsh";
import type { GitBlameCommit } from "../../git/git-types";
import { Action } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import { formatCommitDate, formatRelativeAge } from "./blame-model";

export interface BlameHoverState {
  line0: number;
  commit: GitBlameCommit;
  pageBounds: Bounds;
}

/** Native `<Overlay>` hover card anchored to `Editor`'s `onHover` `pageBounds`. */
export function BlameHoverOverlay(props: {
  hover: () => BlameHoverState | null;
  onCardEnter: () => void;
  onCardLeave: () => void;
  onInspectInline: (line0: number) => void;
  onOpenCommitDiff: (commit: GitBlameCommit) => void;
  onCopySha: (commit: GitBlameCommit) => void;
  onDismiss: () => void;
}) {
  return <If when={!!props.hover()}>
    {() => {
      const current = props.hover();
      if (!current) return null;
      const { commit, line0, pageBounds } = current;
      const age = commit.uncommitted ? "" : formatRelativeAge(commit.authorTime);
      const exactDate = commit.uncommitted ? "" : formatCommitDate(commit.authorTime);

      return <Overlay anchor={pageBounds} placement="top" align="start" offset={6} margin={8}
        onCancel={props.onDismiss} onPressOutside={props.onDismiss}>
        <View testID="gitlens-hover-card"
          class="w-[340px] flex-col gap-2 rounded-(--radius-panel) border border-border bg-popover p-2.5"
          style={{ boxShadow: [{ x: 0, y: 4, blur: 14, color: token("panel-shadow") }] }}
          onMouseEnter={props.onCardEnter}
          onMouseLeave={props.onCardLeave}>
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

          <View class="flex-row items-center gap-1.5 border-t border-border pt-2">
            <Action testID="gitlens-hover-inspect" onPress={() => {
              props.onDismiss();
              props.onInspectInline(line0);
            }}>Inspect inline</Action>
            <If when={!commit.uncommitted}>
              <Action testID="gitlens-hover-open-commit" onPress={() => {
                props.onDismiss();
                props.onOpenCommitDiff(commit);
              }}>Open commit</Action>
              <Action testID="gitlens-hover-copy-sha" onPress={() => {
                props.onCopySha(commit);
                props.onDismiss();
              }}>Copy SHA</Action>
            </If>
          </View>
        </View>
      </Overlay>;
    }}
  </If>;
}
