import { Text, token, View, type JSX } from "nsh";
import { Button } from "nsh/base";
import { Hint } from "../shared/controls";
import { interfaceFont } from "../shared/fonts";
import { Icon, type IconName } from "../shared/icons";
import { Type } from "../shared/type";
import { WorkingIndicator, type WorkingIndicatorKind } from "../shared/WorkingIndicator";
import type { OutputMatch, SearchMatch, SearchRange, TerminalHit } from "./types";

export function ResultSection(props: { label: string; note: string }) {
  return <View class="h-(--height-control) flex-row items-center gap-2 px-3">
    <Type role="label" class="min-w-0 shrink font-semibold" lines={1} overflow="ellipsis-middle">{props.label}</Type>
    <View class="h-px flex-1 bg-border" />
    <Type role="caption" class="max-w-[65%]" lines={1}>{props.note}</Type>
  </View>;
}

function ResultButton(props: {
  testID: string; active: boolean; open: () => void; label?: string; detail?: string; children: JSX.Element;
}) {
  return <Button testID={props.testID} onPress={props.open} accessibilityLabel={props.label}
    selected={props.active}
    tooltip={props.detail ? <View class="max-w-80"><Hint lines={4}>{props.detail}</Hint></View> : undefined}
    class="h-(--height-search-row) w-full flex-row items-center gap-2.5 rounded-(--radius-tab) border px-2.5 focus-visible:ring-1 ring-ring"
    classList={{ "bg-control-selected border-search-selection-border": props.active,
      "border-transparent hover:bg-control-hover": !props.active }}>
    {props.children}
    <View class="h-5 w-6 shrink-0 items-center justify-center rounded-(--radius-control)"
      classList={{ "bg-popover": props.active }}>
      <If when={props.active}><Type role="caption" tone="foreground">↵</Type></If>
    </View>
  </Button>;
}

function terminalVisual(hit: TerminalHit): { icon: IconName; color: string; background: string } {
  switch (hit.status?.state) {
    case "working": return { icon: "terminal", color: token("notification-info"), background: token("notification-info-muted") };
    case "blocked": return { icon: "alert", color: token("notification-warning"), background: token("notification-warning-muted") };
    case "done": return { icon: "check", color: token("notification-success"), background: token("notification-success-muted") };
    case "error": case "hostError": case "exited":
      return { icon: "xCircle", color: token("destructive"), background: token("notification-error-muted") };
    default: return { icon: "terminal", color: hit.accent, background: token("search-surface") };
  }
}

export function TerminalResultRow(props: {
  hit: TerminalHit; active: boolean; query: string; indicator: WorkingIndicatorKind; open: () => void;
}) {
  const status = () => props.hit.status;
  const visual = () => terminalVisual(props.hit);
  const progress = () => status()?.progress;
  const percent = () => progress()?.percent;
  const activity = () => [status()?.label, percent() == null ? "" : `${percent()}%`].filter(Boolean).join(" · ");
  const task = () => {
    const current = status();
    return [current?.app, current?.detail, current?.pendingCount ? `+${current.pendingCount} pending` : ""]
      .filter(Boolean).join(" · ");
  };
  const summary = () => [props.hit.title, props.hit.group, props.hit.cwd, status()?.label, progress()?.label, task()]
    .filter(Boolean);
  return <ResultButton testID={`search-terminal-${props.hit.id}`} open={props.open} active={props.active}
    label={summary().join(", ")} detail={summary().join("\n")}>
    <View class="h-(--height-tab) w-(--height-tab) shrink-0 items-center justify-center rounded-(--radius-tab)"
      style={{ backgroundColor: visual().background }}>
      <If when={status()?.state === "working"}>
        <WorkingIndicator kind={props.indicator} color={visual().color} />
      </If>
      <If when={status()?.state !== "working"}>
        <Icon name={visual().icon} size={token("icon-size")} color={visual().color} />
      </If>
    </View>
    <View class="min-w-0 flex-1 flex-col gap-0.5">
      <Type role="body" class="font-semibold" lines={1}>{markField(props.hit.title, props.query)}</Type>
      <Type role="caption" lines={1} overflow="ellipsis-middle">
        {markField(activity() ? `${props.hit.group} · ${props.hit.cwd}` : props.hit.cwd, props.query)}
      </Type>
    </View>
    <View class="min-w-0 flex-col items-end gap-0.5" style={{ width: "34%", maxWidth: 180 }}>
      <Text class="w-full text-right text-(length:--text-caption) font-semibold"
        style={{ fontFamily: interfaceFont(), lineHeight: token("leading-caption"), numberOfLines: 1, color: activity() && status()?.state !== "idle" ? visual().color : token("muted-foreground") }}>
        {activity() || markField(props.hit.group, props.query)}
      </Text>
      <If when={activity() && task()}>
        <Type role="caption" class="w-full text-right" lines={1}>{task()}</Type>
      </If>
    </View>
  </ResultButton>;
}

function highlight(text: string, ranges: SearchRange[]) {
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

function markField(text: string, query: string) {
  const needle = query.trim();
  if (!needle) return text;
  const escaped = Array.from(needle, char => "\\^$.*+?()[]{}|".includes(char) ? "\\" + char : char).join("");
  const ranges = Array.from(text.matchAll(new RegExp(escaped, "giu")), hit => ({
    start: hit.index, end: hit.index + hit[0].length,
  }));
  return highlight(text, ranges);
}

function matchingExcerpt(text: string, ranges: SearchRange[]) {
  let start = Math.max(0, (ranges[0]?.start ?? 0) - 24);
  if (!start) return highlight(text, ranges);
  const unit = text.charCodeAt(start);
  if (unit >= 0xdc00 && unit <= 0xdfff) start--;
  const head = start >= 24 && !text.startsWith("…") ? Array.from(text).slice(0, 12).join("") : "";
  const prefix = `${head}…`;
  return highlight(prefix + text.slice(start), ranges.map(range => ({
    start: range.start + prefix.length - start, end: range.end + prefix.length - start,
  })));
}

function ContentResult(props: {
  testID: string; icon: IconName; text: string; ranges: SearchRange[]; source: string;
  detail?: string; location?: string; sourceLabel?: string; active: boolean; open: () => void;
}) {
  return <ResultButton testID={props.testID} open={props.open} active={props.active}
    label={[props.text, props.sourceLabel ?? [props.source, props.detail].filter(Boolean).join(", "), props.location].filter(Boolean).join(", ")}>
    <View class="h-(--height-tab) w-(--height-tab) shrink-0 items-center justify-center rounded-(--radius-tab) bg-search-surface">
      <Icon name={props.icon} size={token("icon-size")} color={token("icon")} />
    </View>
    <View class="min-w-0 flex-1 flex-col gap-0.5">
      <Type role="body" family="mono" lines={1}>{matchingExcerpt(props.text, props.ranges)}</Type>
      <If when={props.source}>
        <View class="min-w-0 flex-row items-center gap-1">
          <Type role="caption" class="min-w-0 shrink" lines={1}>{props.source}</Type>
          <If when={props.detail}><Type role="caption" class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">· {props.detail}</Type></If>
        </View>
      </If>
    </View>
    <If when={props.location}><Type role="mono" tone="muted-foreground" class="shrink-0">{props.location}</Type></If>
  </ResultButton>;
}

export function FileResultRow(props: { match: SearchMatch; index: number; grouped: boolean; active: boolean; open: () => void }) {
  const cut = () => props.match.path.lastIndexOf("/");
  const name = () => props.match.path.slice(cut() + 1);
  const directory = () => props.match.path.slice(0, Math.max(0, cut()));
  const lead = () => props.match.text.length - props.match.text.trimStart().length;
  return <ContentResult testID={`search-result-${props.index}`} icon="file" active={props.active} open={props.open}
    source={props.grouped ? "" : name()} detail={directory()} sourceLabel={props.match.path} location={`:${props.match.line}`}
    text={props.match.text.trim()}
    ranges={props.match.ranges.map(({ start, end }) => ({
      start: Math.max(0, start - lead()), end: Math.max(0, end - lead()),
    })).filter(({ start, end }) => end > 0 && start < props.match.text.trim().length)} />;
}

export function OutputResultRow(props: { hit: OutputMatch; terminal: TerminalHit; active: boolean; open: () => void }) {
  return <ContentResult testID={`search-output-${props.hit.id}`} icon="output" active={props.active} open={props.open}
    source={props.terminal.title} detail={props.terminal.group} text={props.hit.text} ranges={props.hit.ranges} />;
}
