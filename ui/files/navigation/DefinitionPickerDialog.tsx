import { effect, Scroll, signal, Text, token, View } from "nsh";
import { AppDialog } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { MaterialFileIcon } from "../../shared/material-icons";
import { Type } from "../../shared/type";
import { symbolKindBadge, type DefinitionCandidate } from "./symbol-nav";

/** Disambiguation picker shown when Go to Definition (`⌘+Click` / `F12`) finds multiple candidates. */
export function DefinitionPickerDialog(props: {
  word: () => string;
  candidates: () => readonly DefinitionCandidate[];
  onSelect: (candidate: DefinitionCandidate) => void;
  onClose: () => void;
}) {
  const selectedIndex = signal(0);
  const open = () => props.candidates().length > 0;

  effect(() => {
    if (open()) selectedIndex.set(0);
  });

  const commit = (cand?: DefinitionCandidate) => {
    const target = cand ?? props.candidates()[selectedIndex()];
    if (!target) return;
    props.onSelect(target);
    props.onClose();
  };

  return <AppDialog open={open()} label="Choose definition"
    title={`Definitions of ${props.word()}`}
    frame="w-[540px]" dismiss={props.onClose}>
    <View captureKeys={["up", "down", "enter"]}
      onKeyDown={(event) => {
        const list = props.candidates();
        if (event.key === "ArrowDown" && list.length > 0) {
          selectedIndex.set((selectedIndex() + 1) % list.length);
        } else if (event.key === "ArrowUp" && list.length > 0) {
          selectedIndex.set((selectedIndex() - 1 + list.length) % list.length);
        } else if (event.key === "Enter") {
          commit();
        }
      }}
      class="h-[260px] overflow-hidden rounded-(--radius-control) border border-border bg-sidebar">
      <Scroll testID="definition-picker-list" class="min-h-0 flex-1" scrollbar={true}>
        <Each of={props.candidates()}>{(item, idx) => {
          const badge = () => symbolKindBadge(item().kind);
          return <View testID={`definition-row-${idx()}`} role="button"
            class="h-[32px] flex-row items-center gap-2 px-2.5 hover:bg-tab-hover"
            classList={{ "bg-tab-selected": selectedIndex() === idx() }}
            onPress={() => commit(item())}>
            <MaterialFileIcon path={item().path} size={14} />
            <View class="w-11 shrink-0 items-center justify-center rounded-(--radius-control) bg-chrome px-1.5 py-0.5">
              <Text style={{ fontFamily: monoFont(), fontSize: token("text-caption"), color: token(badge().tone), numberOfLines: 1 }}>
                {badge().short}
              </Text>
            </View>
            <Type role="body" class="shrink-0" lines={1}>{item().name}</Type>
            <Type role="caption" family="mono" tone="muted-foreground" class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">
              {item().path}
            </Type>
            <Text class="shrink-0 tabular-nums" style={{ fontFamily: monoFont(), fontSize: token("text-caption"), color: token("muted-foreground") }}>
              {`:${item().line}`}
            </Text>
          </View>;
        }}</Each>
      </Scroll>
    </View>
  </AppDialog>;
}
