import { computed, Scroll, signal, token, View } from "nsh";
import { Button } from "nsh/base";
import { Hint, IconButton } from "../../shared/controls";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { PreviewHeading } from "./anchors";

const TOC_ROW_HEIGHT = 24;
const TOC_LIST_PADDING_Y = 8;
const TOC_MAX_LIST_HEIGHT = 312;

/** Collapsible floating Table of Contents overlay anchored at the top-left of Markdown/HTML previews. */
export function PreviewToc(props: {
  headings: () => readonly PreviewHeading[];
  onSelect: (anchor: string) => void;
}) {
  const open = signal(false);
  const minLevel = computed(() => {
    let min = 6;
    for (const h of props.headings()) if (h.level < min) min = h.level;
    return min;
  });
  const listHeight = computed(() =>
    Math.min(TOC_MAX_LIST_HEIGHT, props.headings().length * TOC_ROW_HEIGHT + TOC_LIST_PADDING_Y));

  return <If when={props.headings().length >= 2}>
    <View class="absolute left-2 top-2 flex-col items-start gap-1.5" style={{ zIndex: 9 }}>
      <Button
        testID="preview-toc-toggle"
        accessibilityLabel={open() ? "Hide table of contents" : "Table of contents"}
        selected={open()}
        expanded={open()}
        hasPopup
        tooltip={<Hint placement="bottom">{open() ? "Hide table of contents" : "Table of contents"}</Hint>}
        onPress={() => open.update((v) => !v)}
        class={open()
          ? "h-[28px] w-[28px] shrink-0 items-center justify-center rounded-(--radius-control) border border-search-selection-border bg-control-selected focus-visible:ring-2 ring-ring"
          : "h-[28px] w-[28px] shrink-0 items-center justify-center rounded-(--radius-control) border border-border bg-popover hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-ring"}
        style={{ boxShadow: [{ x: 0, y: 2, blur: 8, color: token("panel-shadow") }] }}>
        <Icon name="book" color={token(open() ? "control-selected-foreground" : "icon")} size={token("icon-size")} />
      </Button>
      <If when={open()}>
        <View testID="preview-toc-panel"
          class="w-[228px] flex-col overflow-hidden rounded-(--radius-dialog) border border-border bg-popover"
          style={{ boxShadow: [{ x: 0, y: 8, blur: 20, color: token("panel-shadow") }] }}>
          <View class="h-7 shrink-0 flex-row items-center justify-between border-b border-border px-2.5">
            <Type role="label" tone="muted-foreground">Contents</Type>
            <IconButton icon="close" label="Close contents" onPress={() => open.set(false)} />
          </View>
          <Scroll testID="preview-toc-scroll" style={{ height: listHeight() }} contentClass="py-1" scrollbar={true}>
            <Each of={props.headings()}>{(heading, idx) =>
              <View testID={`preview-toc-item-${idx()}`} role="button"
                class="mx-1 h-6 shrink-0 flex-row items-center rounded-(--radius-control) pr-2 hover:bg-tab-hover"
                style={{ paddingLeft: 8 + Math.max(0, heading().level - minLevel()) * 10, cursor: "pointer" }}
                onPress={() => props.onSelect(heading().anchor)}>
                <Type role="caption" tone={heading().level <= minLevel() ? "foreground" : "muted-foreground"}
                  class="min-w-0 flex-1" lines={1} overflow="ellipsis">{heading().text}</Type>
              </View>
            }</Each>
          </Scroll>
        </View>
      </If>
    </View>
  </If>;
}
