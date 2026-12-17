import { Scroll, Text, token, View, type JSX } from "nsh";
import { Button } from "nsh/base";
import { Hint } from "../../shared/controls";
import { monoFont } from "../../shared/fonts";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { MatchRange, PathCandidate } from "../path-matcher";

function highlightPath(text: string, ranges: readonly MatchRange[]): string | JSX.Element[] {
  if (ranges.length === 0) return text;
  const parts: JSX.Element[] = [];
  let at = 0;
  for (const range of ranges) {
    const start = Math.min(text.length, range.start);
    const end = Math.min(text.length, range.end);
    if (start > at) parts.push(<Text>{text.slice(at, start)}</Text>);
    if (end > start) {
      parts.push(<Text style={{ backgroundColor: token("search-match") }}>{text.slice(start, end)}</Text>);
    }
    at = Math.max(at, end);
  }
  if (at < text.length) parts.push(<Text>{text.slice(at)}</Text>);
  return parts.length ? parts : text;
}

function sourceTagLabel(source: PathCandidate["source"]): string | null {
  if (source === "home") return "Home";
  if (source === "recent") return "Recent";
  if (source === "symlink") return "Link";
  return null;
}

/** Ranked smart path match list shared by local and remote group creation. */
export function PathMatchList(props: {
  candidates: readonly PathCandidate[];
  activeIndex: number;
  emptyHint: string;
  onChoose: (path: string) => void;
  onComplete: (candidate: PathCandidate) => void;
}) {
  return <View testID="group-path-matches" class="rounded-(--radius-control) border border-border bg-sidebar p-1">
    <If when={props.candidates.length > 0}>
      <Scroll class="max-h-[208px]" scrollbar={false} fadingEdgeLength={12}>
        <View class="gap-0.5">
          <Each of={[...props.candidates]} key={(item) => item.resolvedPath}>{(item, index) => {
            const active = () => props.activeIndex === index();
            const tag = () => sourceTagLabel(item().source);
            return <View
              class="flex-row items-center gap-0.5 rounded-(--radius-tab) border"
              classList={{
                "bg-tab-selected border-tab-selected-border": active(),
                "border-transparent hover:bg-tab-hover": !active(),
              }}>
              <Button testID={`group-path-${index()}`}
                accessibilityLabel={item().displayPath}
                selected={active()}
                onPress={() => props.onChoose(item().path)}
                class="h-8 min-w-0 flex-1 flex-row items-center gap-2 px-2 focus-visible:ring-2 ring-sidebar-ring">
                <Icon name="folder" size={13} color={token(active() ? "icon-active" : "icon")} />
                <Text class="min-w-0 flex-1 text-(length:--text-body) text-foreground"
                  style={{ fontFamily: monoFont(), numberOfLines: 1, textOverflow: "ellipsis-middle" }}>
                  {highlightPath(item().displayPath, item().ranges)}
                </Text>
                <If when={!!tag()}>
                  <Type role="caption" tone="subtle-foreground" class="shrink-0">{tag()!}</Type>
                </If>
                <If when={active()}>
                  <View class="h-5 w-5 shrink-0 items-center justify-center rounded-(--radius-control) border border-border bg-chrome">
                    <Type role="caption" tone="foreground">↵</Type>
                  </View>
                </If>
              </Button>
              <Button testID={`group-path-enter-${index()}`}
                accessibilityLabel={`Browse inside ${item().displayPath}`}
                tooltip={<Hint>Browse subfolders (Tab)</Hint>}
                onPress={() => props.onComplete(item())}
                class="mr-0.5 h-7 w-7 shrink-0 items-center justify-center rounded-(--radius-control) hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring">
                <Icon name="chevron" size={12} color={token("icon")} />
              </Button>
            </View>;
          }}</Each>
        </View>
      </Scroll>
    </If>

    <If when={props.candidates.length === 0}>
      <View class="px-2 py-2.5">
        <Type testID="group-path-empty" role="caption" tone="subtle-foreground">{props.emptyHint}</Type>
      </View>
    </If>
  </View>;
}
