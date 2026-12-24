import { token, View } from "nsh";
import { DiffView } from "nsh/base";
import { Action, IconButton } from "../../../shared/controls";
import { monoFont } from "../../../shared/fonts";
import { Type } from "../../../shared/type";
import type { ParsedHunk } from "../hunks";

export function inlineHunkBlockHeight(hunk: ParsedHunk): number {
  const lines = Math.max(1, hunk.removedLines.length + hunk.addedLines.length);
  return Math.min(240, Math.max(108, 52 + lines * 18));
}

/** Native `EditorBlock` (`placement: "below"`) showing an inline preview of a working-tree Git hunk. */
export function InlineHunkBlock(props: {
  hunk: ParsedHunk;
  total: number;
  busy?: boolean;
  onPrev: () => void;
  onNext: () => void;
  onStage?: () => void;
  onRollback?: () => void;
  onOpenFullDiff?: () => void;
  onClose: () => void;
}) {
  const kindLabel = props.hunk.kind === "add" ? "Added" : props.hunk.kind === "delete" ? "Deleted" : "Modified";
  const kindTone = props.hunk.kind === "add"
    ? "git-added"
    : props.hunk.kind === "delete"
      ? "git-deleted"
      : "git-modified";

  return <View testID={`git-hunk-inline-${props.hunk.index}`} class="h-full w-full px-2 py-1">
    <View class="h-full w-full flex-col gap-1 overflow-hidden rounded-(--radius-tab) border border-border bg-git-lens-surface px-2.5 py-1.5">
      <View class="h-6 shrink-0 flex-row items-center gap-1.5">
        <Type role="label" tone={kindTone}>{kindLabel}</Type>
        <Type role="caption" tone="muted-foreground" class="tabular-nums">
          {`Change ${props.hunk.index + 1} of ${props.total}`}
        </Type>
        <View class="flex-1" />
        <If when={props.total > 1}>
          <IconButton icon="up" label="Previous change" testID="git-hunk-prev" onPress={props.onPrev} />
          <IconButton icon="down" label="Next change" testID="git-hunk-next" onPress={props.onNext} />
        </If>
        <If when={!!props.onStage}>
          <Action testID="git-hunk-stage" disabled={props.busy} onPress={props.onStage!}>Stage</Action>
        </If>
        <If when={!!props.onRollback}>
          <Action testID="git-hunk-rollback" disabled={props.busy} onPress={props.onRollback!}>Rollback</Action>
        </If>
        <If when={!!props.onOpenFullDiff}>
          <Action testID="git-hunk-open-diff" onPress={props.onOpenFullDiff!}>Open full diff</Action>
        </If>
        <IconButton icon="close" label="Close change preview" testID="git-hunk-close" onPress={props.onClose} />
      </View>
      <View class="min-h-0 flex-1 overflow-hidden rounded-(--radius-control) border border-border bg-terminal-background">
        <DiffView testID="git-hunk-diffview"
          class="min-h-0 flex-1"
          patch={props.hunk.patch}
          layout="unified"
          fontFamily={monoFont()}
          fontSize={token("text-caption")}
          lineHeight={token("leading-caption") + 3} />
      </View>
    </View>
  </View>;
}
