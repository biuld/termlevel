import { token, View, type InputRef, type Signal } from "nsh";
import { Input } from "nsh/base";
import { DialogKeys, IconButton } from "../shared/controls";
import { interfaceFont } from "../shared/fonts";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";

/** Case-insensitive hits in terminal text, in reading order. */
export function countMatches(text: string, query: string) {
  const needle = query.toLowerCase();
  if (!needle) return 0;
  let count = 0;
  for (const line of text.split("\n")) {
    const hay = line.toLowerCase();
    let from = 0;
    while (from <= hay.length - needle.length) {
      const at = hay.indexOf(needle, from);
      if (at < 0) break;
      count += 1;
      from = at + needle.length;
    }
  }
  return count;
}

export function FindBar(props: {
  paneWidth: number;
  query: Signal<string>;
  count: Signal<number>;
  index: Signal<number>;
  searching?: Signal<boolean>;
  onQuery: (value: string) => void;
  onMove: (delta: number) => void;
  onClose: () => void;
}) {
  let input: InputRef | undefined;
  const canNavigate = () => !!props.query() && !props.searching?.() && props.count() > 0;
  const label = () => {
    if (!props.query()) return "";
    if (props.searching?.()) return "Searching…";
    return props.count() ? `${props.index()} of ${props.count()}` : "No matches";
  };
  function move(delta: number) {
    if (!canNavigate()) return;
    props.onMove(delta);
    input?.focus();
  }

  const inset = token("gap-pane");
  return <View testID="find-in-terminal" role="search" accessibilityLabel="Find in terminal"
    class="absolute h-(--height-toolbar) flex-row items-center gap-0.5 rounded-(--radius-dialog) border border-border bg-popover px-1"
    style={{
      top: inset, right: inset, width: Math.min(token("width-terminal-find"), Math.max(0, props.paneWidth - 2 * inset)), zIndex: 1,
      boxShadow: [{ x: 0, y: 2, blur: 8, color: token("panel-shadow") }],
    }}>
    <DialogKeys dismiss={props.onClose} />
    <View class="h-(--height-control) min-w-0 flex-1 flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-search-field px-2">
      <Icon name="search" size={token("icon-size")} color={token("icon")} />
      <Input ref={node => { input = node; }} testID="find-query" accessibilityLabel="Find in terminal"
        value={props.query()} autoFocus placeholder="Find in terminal" submitBehavior="submit"
        onChange={({ value }) => props.onQuery(value)} onSubmit={() => move(1)}
        class="h-full min-w-0 flex-1 bg-transparent text-(length:--text-body) text-foreground"
        style={{ fontFamily: interfaceFont() }} />
      <If when={label()}><Type testID="find-count" role="caption" class="max-w-[45%] shrink-0" lines={1}>{label()}</Type></If>
    </View>
    <IconButton icon="up" label="Previous match" testID="find-previous" disabled={!canNavigate()} onPress={() => move(-1)} />
    <IconButton icon="down" label="Next match" testID="find-next" disabled={!canNavigate()} onPress={() => move(1)} />
    <View class="h-4 w-px shrink-0 bg-border" />
    <IconButton icon="close" label="Close find" testID="find-close" onPress={props.onClose} />
  </View>;
}
