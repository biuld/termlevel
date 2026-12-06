import { computed, Scroll, signal, token, View } from "nsh";
import { IconButton } from "../shared/controls";
import { Type } from "../shared/type";
import type { PreviewHeading } from "./preview-anchors";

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

  return <If when={props.headings().length >= 2}>
    <View class="absolute left-2 top-2 flex-col items-start gap-1" style={{ zIndex: 9 }}>
      <View class="rounded-(--radius-control) border border-border bg-popover/95 p-0.5"
        style={{ boxShadow: [{ x: 0, y: 2, blur: 8, color: token("panel-shadow") }] }}>
        <IconButton icon="book" label={open() ? "Hide table of contents" : "Table of contents"}
          testID="preview-toc-toggle"
          selected={open()} expanded={open()} hasPopup
          tooltipPlacement="bottom"
          onPress={() => open.update((v) => !v)} />
      </View>
      <If when={open()}>
        <View testID="preview-toc-panel"
          class="w-[228px] max-h-[340px] flex-col overflow-hidden rounded-(--radius-overlay) border border-border bg-popover"
          style={{ boxShadow: [{ x: 0, y: 8, blur: 20, color: token("panel-shadow") }] }}>
          <View class="h-7 shrink-0 flex-row items-center justify-between border-b border-border px-2.5">
            <Type role="label" tone="muted-foreground">Contents</Type>
            <IconButton icon="close" label="Close contents" onPress={() => open.set(false)} />
          </View>
          <Scroll class="min-h-0 flex-1 py-1" scrollbar={true}>
            <Each of={props.headings()}>{(heading, idx) =>
              <View testID={`preview-toc-item-${idx()}`} role="button"
                class="h-6 flex-row items-center rounded-(--radius-control) mx-1 px-2 hover:bg-tab-hover"
                style={{ paddingLeft: 8 + Math.max(0, heading().level - minLevel()) * 10, cursor: "pointer" }}
                onPress={() => props.onSelect(heading().anchor)}>
                <Type role="caption" tone={heading().level <= minLevel() ? "foreground" : "muted-foreground"}
                  class="min-w-0 flex-1" lines={1}>{heading().text}</Type>
              </View>
            }</Each>
          </Scroll>
        </View>
      </If>
    </View>
  </If>;
}
