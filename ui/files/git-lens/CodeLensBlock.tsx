import { Text, token, View } from "nsh";
import { monoFont } from "../../shared/fonts";
import { Icon } from "../../shared/icons";
import { formatCodeLensText } from "./blame-model";
import type { CodeLensItem } from "./types";

export const CODE_LENS_BLOCK_HEIGHT = 20;
const MAX_CODE_LENS_INDENT_COLUMNS = 40;

/** Computes the leading visual column count of 0-based `line0` in LF-normalized `text`. */
export function lineIndentColumns(text: string, line0: number, tabSize = 4): number {
  if (line0 < 0 || !text) return 0;
  const tab = Math.max(1, Math.min(16, tabSize));
  let curLine = 0;
  let pos = 0;
  while (curLine < line0 && pos < text.length) {
    const nl = text.indexOf("\n", pos);
    if (nl < 0) return 0;
    pos = nl + 1;
    curLine++;
  }
  let cols = 0;
  while (pos < text.length && cols < MAX_CODE_LENS_INDENT_COLUMNS) {
    const ch = text.charCodeAt(pos++);
    if (ch === 32) cols += 1;
    else if (ch === 9) cols += tab - (cols % tab);
    else break;
  }
  return Math.min(cols, MAX_CODE_LENS_INDENT_COLUMNS);
}

/** Compact single-row native `EditorBlock` rendered above files and symbol declarations. */
export function CodeLensBlock(props: {
  item: CodeLensItem;
  indentColumns?: () => number;
  editorFontSize?: () => number | null;
  active: boolean;
  onPress: () => void;
}) {
  const label = formatCodeLensText(props.item.summary);
  const title = props.item.symbolName
    ? `${props.item.symbolName} · ${label}`
    : label;
  const indentText = () => {
    const cols = props.indentColumns?.() ?? 0;
    return cols > 0 ? "\u00A0".repeat(cols) : "";
  };
  const codeFontSize = () => props.editorFontSize?.() ?? token("text-body");

  return <View testID={`gitlens-codelens-${props.item.line}`}
    role="button"
    accessibilityLabel={`Git CodeLens: ${title}`}
    class="h-full w-full flex-row items-center"
    style={{ cursor: "pointer" }}
    onPress={props.onPress}>
    <If when={indentText().length > 0}>
      <Text class="shrink-0" style={{
        fontFamily: monoFont(),
        fontSize: codeFontSize(),
        numberOfLines: 1,
      }}>{indentText()}</Text>
    </If>
    <View class={`flex-row items-center gap-1 rounded-(--radius-control) pl-0 pr-1.5 py-0.5 hover:bg-control-hover ${props.active ? "bg-control-selected" : ""}`}>
      <Icon name="gitCommit" size={11} color={token(props.active ? "primary" : "subtle-foreground")} />
      <Text style={{
        fontFamily: monoFont(),
        fontSize: token("text-caption"),
        color: token(props.active ? "foreground" : "subtle-foreground"),
        numberOfLines: 1,
      }}>{label}</Text>
    </View>
  </View>;
}
