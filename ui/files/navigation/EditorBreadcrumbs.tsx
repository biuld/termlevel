import { computed, Text, token, View } from "nsh";
import { splitHostKey } from "../../hosts";
import type { FileSymbolSpan } from "../../search/types";
import { Hint, IconButton } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import { enclosingSymbolAtLine, symbolKindBadge } from "./symbol-nav";

/**
 * Compact 24 pt breadcrumbs strip above a source editor showing clickable path
 * segments, the enclosing tree-sitter symbol at the cursor, and Back/Forward buttons.
 */
export function EditorBreadcrumbs(props: {
  path: string;
  line: () => number;
  symbols?: () => readonly FileSymbolSpan[];
  canBack?: () => boolean;
  canForward?: () => boolean;
  onRevealDirectory?: (dirPath: string) => void;
  onRevealFile?: (path: string) => void;
  onOpenOutline?: () => void;
  onBack?: () => void;
  onForward?: () => void;
}) {
  const raw = () => splitHostKey(props.path).raw;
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
    const syms = props.symbols?.() ?? [];
    if (syms.length === 0) return null;
    return enclosingSymbolAtLine(syms, props.line());
  });
  const hasSymbols = () => (props.symbols?.().length ?? 0) > 0;

  return <View testID="editor-breadcrumbs"
    class="h-6 shrink-0 flex-row items-center gap-1 border-b border-border/70 bg-terminal-background px-2.5">
    <View class="min-w-0 flex-1 flex-row items-center gap-1 overflow-hidden">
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
    <If when={!!props.onBack && !!props.onForward && (props.canBack?.() || props.canForward?.())}>
      <View class="shrink-0 flex-row items-center gap-0.5">
        <IconButton icon="chevronLeft" label="Navigate back (⌃-)" testID="editor-nav-back"
          disabled={!props.canBack?.()} onPress={() => props.onBack?.()} />
        <IconButton icon="chevron" label="Navigate forward (⌃⇧-)" testID="editor-nav-forward"
          disabled={!props.canForward?.()} onPress={() => props.onForward?.()} />
      </View>
    </If>
  </View>;
}
