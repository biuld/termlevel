import { computed, Text, token, View, type JSX } from "nsh";
import { splitHostKey } from "../../hosts";
import type { FileSymbolSpan } from "../../search/types";
import { Hint, IconButton } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { pathBasename } from "../../shared/format";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import { parseWorktreeFileTab } from "../editor";
import { enclosingSymbolAtLine, symbolKindBadge } from "./symbols";

/**
 * 28 pt (`h-7`) pane sub-header aligned with the left sidebar sub-headers:
 * clickable path segments and enclosing symbol on the left, jump-history
 * Back/Forward navigation and per-document actions on the right.
 */
export function EditorBreadcrumbs(props: {
  path: string;
  line?: () => number;
  symbols?: () => readonly FileSymbolSpan[];
  canBack?: () => boolean;
  canForward?: () => boolean;
  onRevealDirectory?: (dirPath: string) => void;
  onRevealFile?: (path: string) => void;
  onOpenOutline?: () => void;
  onBack?: () => void;
  onForward?: () => void;
  hasActions?: () => boolean;
  children?: JSX.Element;
}) {
  const wtInfo = () => parseWorktreeFileTab(props.path);
  const raw = () => splitHostKey(wtInfo()?.path ?? props.path).raw;
  const segments = computed(() => {
    const clean = raw().replace(/^\/+/, "");
    const parts = clean.split("/").filter(Boolean);
    return parts.map((name, idx) => ({
      name,
      relPath: parts.slice(0, idx + 1).join("/"),
      isFile: idx === parts.length - 1,
    }));
  });

  const activeSymbol = computed(() => {
    const line = props.line?.() ?? 0;
    const syms = props.symbols?.() ?? [];
    if (line <= 0 || syms.length === 0) return null;
    return enclosingSymbolAtLine(syms, line);
  });
  const hasSymbols = () => (props.symbols?.().length ?? 0) > 0;
  const showNav = () => !!props.onBack && !!props.onForward && (props.canBack?.() || props.canForward?.());

  return <View testID="editor-breadcrumbs"
    class="h-7 shrink-0 flex-row items-center gap-1 border-b border-border bg-terminal-background px-2">
    <View class="min-w-0 flex-1 flex-row items-center gap-1 overflow-hidden">
      <If when={!!wtInfo()}>
        <View testID="breadcrumb-worktree" class="shrink-0 flex-row items-center gap-1 rounded-(--radius-control) border border-border bg-chrome px-1.5 py-0.5">
          <Icon name="gitWorktree" size={10} color={token("primary")} />
          <Type role="caption" family="mono" tone="foreground" lines={1}>
            {pathBasename(wtInfo()!.wtRoot, wtInfo()!.wtRoot)}
          </Type>
        </View>
        <Icon name="chevron" size={9} color={token("subtle-foreground")} />
      </If>
      <Each of={segments()}>{(seg, idx) => <>
        <If when={idx() > 0}>
          <Icon name="chevron" size={9} color={token("subtle-foreground")} />
        </If>
        <View role="button"
          testID={seg().isFile ? "breadcrumb-file" : `breadcrumb-dir-${idx()}`}
          class="shrink rounded-(--radius-control) px-1 hover:bg-control-hover"
          style={{ cursor: "pointer" }}
          onPress={() => {
            if (seg().isFile) props.onRevealFile?.(props.path);
            else props.onRevealDirectory?.(seg().relPath);
          }}>
          <Type role="caption" tone={seg().isFile ? "foreground" : "muted-foreground"} lines={1}>
            {seg().name}
          </Type>
        </View>
      </>}</Each>
      <If when={!!props.onOpenOutline && (hasSymbols() || !!activeSymbol())}>
        <Icon name="chevron" size={9} color={token("subtle-foreground")} />
        <View testID="breadcrumb-symbol" role="button"
          accessibilityLabel="Go to symbol in file"
          tooltip={<Hint>Go to symbol in file (⌘⇧O)</Hint>}
          class="min-w-0 shrink flex-row items-center gap-1 rounded-(--radius-control) px-1 hover:bg-control-hover"
          style={{ cursor: "pointer" }}
          onPress={() => props.onOpenOutline?.()}>
          <If when={!!activeSymbol()}>
            <Text style={{
              fontFamily: monoFont(),
              fontSize: token("text-caption"),
              color: token(symbolKindBadge(activeSymbol()!.kind).tone),
              numberOfLines: 1,
            }}>{symbolKindBadge(activeSymbol()!.kind).short}</Text>
            <Type role="caption" tone="foreground" class="min-w-0 shrink" lines={1}>
              {activeSymbol()!.container ? `${activeSymbol()!.container}.${activeSymbol()!.name}` : activeSymbol()!.name}
            </Type>
          </If>
          <If when={!activeSymbol()}>
            <Type role="caption" tone="muted-foreground" lines={1}>Outline…</Type>
          </If>
        </View>
      </If>
    </View>
    <View class="shrink-0 flex-row items-center gap-0.5">
      <If when={showNav()}>
        <IconButton compact icon="chevronLeft" label="Navigate back (⌃-)" testID="editor-nav-back"
          disabled={!props.canBack?.()} onPress={() => props.onBack?.()} />
        <IconButton compact icon="chevron" label="Navigate forward (⌃⇧-)" testID="editor-nav-forward"
          disabled={!props.canForward?.()} onPress={() => props.onForward?.()} />
        <If when={!!props.hasActions?.()}>
          <View class="mx-0.5 h-3.5 w-px bg-border/80" />
        </If>
      </If>
      {props.children}
    </View>
  </View>;
}
