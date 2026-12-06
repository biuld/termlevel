import { Text, token, View } from "nsh";
import { monoFont } from "../../shared/fonts";
import { Icon } from "../../shared/icons";
import { formatCodeLensText } from "./blame-model";
import type { CodeLensItem } from "./types";

export const CODE_LENS_BLOCK_HEIGHT = 20;

/** Compact single-row native `EditorBlock` rendered above files and symbol declarations. */
export function CodeLensBlock(props: {
  item: CodeLensItem;
  active: boolean;
  onPress: () => void;
}) {
  const label = formatCodeLensText(props.item.summary);
  const title = props.item.symbolName
    ? `${props.item.symbolName} · ${label}`
    : label;

  return <View testID={`gitlens-codelens-${props.item.line}`}
    role="button"
    accessibilityLabel={`Git CodeLens: ${title}`}
    class="h-full w-full flex-row items-center"
    style={{ cursor: "pointer" }}
    onPress={props.onPress}>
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
