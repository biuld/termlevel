import { Text, token, View, type JSX } from "nsh";
import { Button } from "nsh/base";
import type { TerminalStatusInfo } from "termlevel/native";
import { Hint } from "../shared/controls";
import { interfaceFont } from "../shared/fonts";
import { Icon, type IconName } from "../shared/icons";
import { MaterialFileIcon } from "../shared/material-icons";
import { idleTerminalAgent, terminalStatusColor, TerminalStatusIcon } from "../shared/TerminalStatusIcon";
import { Type } from "../shared/type";
import type { WorkingIndicatorKind } from "../shared/WorkingIndicator";
import type { OutputMatch, PathMatch, RecentFileHit, SearchMatch, SearchRange, SearchScopeTab, SymbolMatch, TerminalHit } from "./types";
import type { Row } from "./rows";

export function ResultSection(props: {
  label: string;
  note: string;
  filePath?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return <View class="h-(--height-control) flex-row items-center gap-2 px-3">
    <If when={!!props.filePath}>
      <MaterialFileIcon path={props.filePath!} size={14} />
    </If>
    <Type role="label" class="min-w-0 shrink font-semibold" lines={1} overflow="ellipsis-middle">{props.label}</Type>
    <View class="h-px flex-1 bg-border" />
    <If when={!!props.note}>
      <Type role="caption" class="max-w-[55%] shrink-0" lines={1}>{props.note}</Type>
    </If>
    <If when={!!props.actionLabel && !!props.onAction}>
      <Button onPress={() => props.onAction?.()}
        class="h-5 shrink-0 items-center justify-center rounded-(--radius-control) px-1.5 hover:bg-control-hover">
        <Type role="caption" tone="foreground">{props.actionLabel}</Type>
      </Button>
    </If>
  </View>;
}

function ResultButton(props: {
  testID: string; active: boolean; open: () => void; label?: string; tooltip?: JSX.Element;
  mode?: "floating" | "tab"; children: JSX.Element;
}) {
  const isTab = () => props.mode === "tab";
  return <Button testID={props.testID} onPress={props.open} accessibilityLabel={props.label}
    selected={props.active}
    tooltip={props.tooltip}
    class="h-(--height-search-row) w-full flex-row items-center gap-2.5 rounded-(--radius-tab) border px-2.5 focus-visible:ring-1 ring-ring"
    classList={{
      "bg-control-selected border-search-selection-border": props.active && !isTab(),
      "bg-tab-selected border-tab-selected-border": props.active && isTab(),
      "border-transparent hover:bg-tab-hover": !props.active && isTab(),
      "border-transparent hover:bg-control-hover": !props.active && !isTab(),
    }}>
    {props.children}
    <View class="h-5 w-6 shrink-0 items-center justify-center rounded-(--radius-control)"
      classList={{
        "border border-search-icon-border bg-search-icon-tile": props.active && !isTab(),
        "border border-border bg-sidebar": props.active && isTab(),
      }}>
      <If when={props.active}><Type role="caption" tone="foreground">↵</Type></If>
    </View>
  </Button>;
}

function ResultIconTile(props: { mode?: "floating" | "tab"; children: JSX.Element }) {
  const isTab = () => props.mode === "tab";
  return <View testID="search-result-icon"
    class="h-(--height-tab) w-(--height-tab) shrink-0 items-center justify-center rounded-(--radius-tab) border"
    classList={{
      "border-border bg-editor-tab-bar": isTab(),
      "border-search-icon-border bg-search-icon-tile": !isTab(),
    }}>
    {props.children}
  </View>;
}

function RowTag(props: { label: string; accent?: boolean; mode?: "floating" | "tab" }) {
  const isTab = () => props.mode === "tab";
  return <View class="shrink-0 rounded-(--radius-control) border px-1.5 py-0.5"
    classList={{
      "border-search-selection-border bg-search-scope-selected": !!props.accent && !isTab(),
      "border-tab-selected-border bg-tab-selected": !!props.accent && isTab(),
      "border-border bg-search-icon-tile": !props.accent && !isTab(),
      "border-border bg-editor-tab-bar": !props.accent && isTab(),
    }}>
    <Type role="caption" tone={props.accent ? "foreground" : "muted-foreground"}>{props.label}</Type>
  </View>;
}

export function TerminalResultRow(props: {
  hit: TerminalHit; active: boolean; query: string; badge?: string; indicator: WorkingIndicatorKind;
  terminalStatus?: (id: string) => TerminalStatusInfo | undefined;
  mode?: "floating" | "tab"; open: () => void;
}) {
  const status = () => props.terminalStatus ? props.terminalStatus(props.hit.id) : props.hit.status;
  const progress = () => status()?.progress;
  const percent = () => progress()?.percent;
  const activity = () => [status()?.label, percent() == null ? "" : `${percent()}%`].filter(Boolean).join(" · ");
  const activityColor = () => {
    if (status()?.label) return terminalStatusColor(status()?.state, props.hit.groupColor);
    if (percent() == null) return token("muted-foreground");
    if (progress()?.state === "error") return token("destructive");
    if (progress()?.state === "pause") return token("muted-foreground");
    return terminalStatusColor("working", props.hit.groupColor);
  };
  const task = () => {
    const current = status();
    return [current?.app, current?.detail, current?.pendingCount ? `+${current.pendingCount} pending` : ""]
      .filter(Boolean).join(" · ");
  };
  const groupContext = () => props.hit.host ? `${props.hit.group} · ${props.hit.host}` : props.hit.group;
  const runtime = () => [status()?.label, idleTerminalAgent(status())?.name, progress()?.label, task()]
    .filter(Boolean).join(" · ");
  const summary = () => [props.hit.title, groupContext(), props.hit.cwd, status()?.label, idleTerminalAgent(status())?.name, progress()?.label, task()]
    .filter(Boolean);
  return <ResultButton testID={`search-terminal-${props.hit.id}`} open={props.open} active={props.active} mode={props.mode}
    label={summary().join(", ")}
    tooltip={runtime() ? <Hint lines={1} class="max-w-80">{runtime()}</Hint> : undefined}>
    <ResultIconTile mode={props.mode}>
      <TerminalStatusIcon status={status()} group={props.hit.groupColor} pinned={props.hit.pinned}
        neutralColor={token(props.mode === "tab" ? "icon" : "search-icon")} indicator={props.indicator} />
    </ResultIconTile>
    <View class="min-w-0 flex-1 flex-col gap-0.5">
      <View class="min-w-0 flex-row items-center gap-1.5">
        <Type role="body" class="min-w-0 shrink font-semibold" lines={1}>{markField(props.hit.title, props.query)}</Type>
        <If when={!!props.badge}><RowTag label={props.badge!} accent mode={props.mode} /></If>
      </View>
      <Type role="caption" lines={1} overflow="ellipsis-middle">
        {markField(activity() ? `${groupContext()} · ${props.hit.cwd}` : props.hit.cwd, props.query)}
      </Type>
    </View>
    <View class="min-w-0 flex-col items-end gap-0.5" style={{ width: "32%", maxWidth: 165 }}>
      <Text class="w-full text-right text-(length:--text-caption) font-semibold"
        style={{ fontFamily: interfaceFont(), lineHeight: token("leading-caption"), numberOfLines: 1, color: activityColor() }}>
        {activity() || markField(groupContext(), props.query)}
      </Text>
      <If when={activity() && task()}>
        <Type role="caption" class="w-full text-right" lines={1}>{task()}</Type>
      </If>
    </View>
  </ResultButton>;
}

export function highlightRanges(text: string, ranges: SearchRange[]) {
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
  const escaped = Array.from(needle, (char) => "\\^$.*+?()[]{}|".includes(char) ? "\\" + char : char).join("");
  const ranges = Array.from(text.matchAll(new RegExp(escaped, "giu")), (hit) => ({
    start: hit.index, end: hit.index + hit[0].length,
  }));
  return highlightRanges(text, ranges);
}

function matchingExcerpt(text: string, ranges: SearchRange[]) {
  let start = Math.max(0, (ranges[0]?.start ?? 0) - 24);
  if (!start) return highlightRanges(text, ranges);
  const unit = text.charCodeAt(start);
  if (unit >= 0xdc00 && unit <= 0xdfff) start--;
  const head = start >= 24 && !text.startsWith("…") ? Array.from(text).slice(0, 12).join("") : "";
  const prefix = `${head}…`;
  return highlightRanges(prefix + text.slice(start), ranges.map((range) => ({
    start: range.start + prefix.length - start, end: range.end + prefix.length - start,
  })));
}

function ContentResult(props: {
  testID: string; icon?: IconName; iconElement?: JSX.Element; text: string; ranges: SearchRange[]; source: string;
  detail?: string; location?: string; sourceLabel?: string; active: boolean; mode?: "floating" | "tab"; open: () => void;
}) {
  return <ResultButton testID={props.testID} open={props.open} active={props.active} mode={props.mode}
    label={[props.text, props.sourceLabel ?? [props.source, props.detail].filter(Boolean).join(", "), props.location].filter(Boolean).join(", ")}>
    <ResultIconTile mode={props.mode}>
      {props.iconElement ?? <Icon name={props.icon!} size={token("icon-size")} color={token(props.mode === "tab" ? "icon" : "search-icon")} />}
    </ResultIconTile>
    <View class="min-w-0 flex-1 flex-col gap-0.5">
      <Type role="body" family="mono" lines={1}>{matchingExcerpt(props.text, props.ranges)}</Type>
      <If when={props.source || props.detail}>
        <View class="min-w-0 flex-row items-center gap-1">
          <If when={!!props.source}><Type role="caption" class="min-w-0 shrink" lines={1}>{props.source}</Type></If>
          <If when={!!props.detail}><Type role="caption" class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">{props.source ? `· ${props.detail}` : props.detail}</Type></If>
        </View>
      </If>
    </View>
    <If when={props.location}><Type role="mono" tone="muted-foreground" class="shrink-0">{props.location}</Type></If>
  </ResultButton>;
}

export function FileResultRow(props: {
  match: SearchMatch; index: number; grouped: boolean; active: boolean; mode?: "floating" | "tab"; open: () => void;
}) {
  const cut = () => props.match.path.lastIndexOf("/");
  const name = () => props.match.path.slice(cut() + 1);
  const directory = () => props.match.path.slice(0, Math.max(0, cut()));
  const lead = () => props.match.text.length - props.match.text.trimStart().length;
  return <ContentResult testID={`search-result-${props.index}`}
    iconElement={<MaterialFileIcon path={props.match.path} size={16} />}
    active={props.active} mode={props.mode} open={props.open}
    source={props.grouped ? "" : name()} detail={directory()} sourceLabel={props.match.path} location={`:${props.match.line}`}
    text={props.match.text.trim()}
    ranges={props.match.ranges.map(({ start, end }) => ({
      start: Math.max(0, start - lead()), end: Math.max(0, end - lead()),
    })).filter(({ start, end }) => end > 0 && start < props.match.text.trim().length)} />;
}

export function PathResultRow(props: {
  match: PathMatch; index: number; badge?: string; active: boolean; mode?: "floating" | "tab"; open: () => void;
}) {
  const cut = () => props.match.path.lastIndexOf("/");
  const nameStart = () => cut() + 1;
  const name = () => props.match.path.slice(nameStart());
  const directory = () => props.match.path.slice(0, Math.max(0, cut()));
  const nameRanges = () => props.match.ranges
    .map(({ start, end }) => ({ start: Math.max(0, start - nameStart()), end: Math.max(0, end - nameStart()) }))
    .filter(({ start, end }) => end > start && start < name().length);
  const dirRanges = () => props.match.ranges
    .map(({ start, end }) => ({ start, end: Math.min(end, Math.max(0, cut())) }))
    .filter(({ start, end }) => end > start);
  return <ResultButton testID={`search-path-${props.index}`} open={props.open} active={props.active} mode={props.mode}
    label={props.match.isDir ? `${props.match.path}/ (Folder)` : props.match.path}>
    <ResultIconTile mode={props.mode}>
      <MaterialFileIcon path={props.match.path} folder={props.match.isDir} size={16} />
    </ResultIconTile>
    <View class="min-w-0 flex-1 flex-col gap-0.5">
      <View class="min-w-0 flex-row items-center gap-1.5">
        <Type role="body" class="min-w-0 shrink font-semibold" lines={1}>
          {highlightRanges(props.match.isDir ? `${name()}/` : name(), nameRanges())}
        </Type>
        <If when={!!props.badge}><RowTag label={props.badge!} accent mode={props.mode} /></If>
      </View>
      <If when={!!directory()}>
        <Type role="caption" lines={1} overflow="ellipsis-middle">{highlightRanges(directory(), dirRanges())}</Type>
      </If>
    </View>
    <If when={props.match.isDir}><RowTag label="Folder" mode={props.mode} /></If>
  </ResultButton>;
}

export function RecentFileRow(props: {
  file: RecentFileHit; index: number; active: boolean; mode?: "floating" | "tab"; open: () => void;
}) {
  const cut = () => props.file.path.lastIndexOf("/");
  const name = () => props.file.path.slice(cut() + 1);
  const directory = () => props.file.path.slice(0, Math.max(0, cut()));
  return <ResultButton testID={`search-recent-file-${props.index}`} open={props.open} active={props.active} mode={props.mode}
    label={props.file.path}>
    <ResultIconTile mode={props.mode}>
      <MaterialFileIcon path={props.file.path} size={16} />
    </ResultIconTile>
    <View class="min-w-0 flex-1 flex-col gap-0.5">
      <Type role="body" class="font-semibold" lines={1}>{name()}</Type>
      <If when={!!directory()}>
        <Type role="caption" lines={1} overflow="ellipsis-middle">{directory()}</Type>
      </If>
    </View>
  </ResultButton>;
}

const SYMBOL_GLYPHS: Record<string, string> = {
  function: "fn",
  method: "M",
  class: "C",
  struct: "S",
  enum: "E",
  interface: "I",
  type: "T",
  module: "mod",
  constant: "K",
  macro: "#",
};

export function symbolKindGlyph(kind: string): string {
  return SYMBOL_GLYPHS[kind] ?? "sym";
}

export function SymbolResultRow(props: {
  match: SymbolMatch; index: number; badge?: string; active: boolean; mode?: "floating" | "tab"; open: () => void;
}) {
  const detail = () => props.match.container
    ? `${props.match.container} · ${props.match.path}`
    : props.match.path;
  return <ResultButton testID={`search-symbol-${props.index}`} open={props.open} active={props.active} mode={props.mode}
    label={`${props.match.name} (${props.match.kind}), ${props.match.path}:${props.match.line}`}>
    <ResultIconTile mode={props.mode}>
      <Type role="mono" tone="foreground" class="font-semibold">{symbolKindGlyph(props.match.kind)}</Type>
    </ResultIconTile>
    <View class="min-w-0 flex-1 flex-col gap-0.5">
      <View class="min-w-0 flex-row items-center gap-1.5">
        <Type role="body" family="mono" class="min-w-0 shrink font-semibold" lines={1}>
          {highlightRanges(props.match.name, props.match.ranges)}
        </Type>
        <If when={!!props.badge}><RowTag label={props.badge!} accent mode={props.mode} /></If>
        <RowTag label={props.match.kind} mode={props.mode} />
      </View>
      <Type role="caption" lines={1} overflow="ellipsis-middle">{detail()}</Type>
    </View>
    <Type role="mono" tone="muted-foreground" class="shrink-0">{`:${props.match.line}`}</Type>
  </ResultButton>;
}

export function OutputResultRow(props: {
  hit: OutputMatch; terminal: TerminalHit; active: boolean; mode?: "floating" | "tab"; open: () => void;
}) {
  const detail = () => props.terminal.host ? `${props.terminal.group} · ${props.terminal.host}` : props.terminal.group;
  return <ContentResult testID={`search-output-${props.hit.id}`} icon="output" active={props.active} mode={props.mode} open={props.open}
    source={props.terminal.title} detail={detail()} text={props.hit.text} ranges={props.hit.ranges} />;
}

export function HintRow(props: { text: string }) {
  return <View class="h-(--height-control) flex-row items-center px-3">
    <Type role="caption" tone="muted-foreground" lines={1}>{props.text}</Type>
  </View>;
}

export function SearchRowView(props: {
  mode: "floating" | "tab";
  item: () => Row;
  selectedId: () => string;
  query: () => string;
  indicator: WorkingIndicatorKind;
  terminalStatus?: (id: string) => TerminalStatusInfo | undefined;
  onActivate: (id: string) => void;
  onChooseScope: (scope: SearchScopeTab) => void;
}) {
  const isTab = () => props.mode === "tab";
  const active = () => props.selectedId() === props.item().id;
  const activate = () => props.onActivate(props.item().id);
  const header = () => { const r = props.item(); return r.kind === "header" ? r : undefined; };
  const terminal = () => { const r = props.item(); return r.kind === "terminal" ? r : undefined; };
  const recentFile = () => { const r = props.item(); return r.kind === "recent-file" ? r : undefined; };
  const pathItem = () => { const r = props.item(); return r.kind === "path" ? r : undefined; };
  const symbolItem = () => { const r = props.item(); return r.kind === "symbol" ? r : undefined; };
  const fileItem = () => { const r = props.item(); return r.kind === "file" ? r : undefined; };
  const outputItem = () => { const r = props.item(); return r.kind === "output" ? r : undefined; };
  const more = () => { const r = props.item(); return r.kind === "more" ? r : undefined; };
  const hint = () => { const r = props.item(); return r.kind === "hint" ? r : undefined; };
  return <>
    <If when={header()}>{(value) =>
      <ResultSection label={value().label} note={value().note}
        filePath={value().id.startsWith("path:") ? value().id.slice(5) : undefined}
        actionLabel={value().actionLabel}
        onAction={value().actionScope ? () => props.onChooseScope(value().actionScope!) : undefined} />
    }</If>
    <If when={terminal()}>{(value) =>
      <TerminalResultRow hit={value().hit} active={active()} query={props.query()} badge={value().badge}
        indicator={props.indicator} terminalStatus={props.terminalStatus} mode={props.mode} open={activate} />
    }</If>
    <If when={recentFile()}>{(value) =>
      <RecentFileRow file={value().file} index={value().index} active={active()} mode={props.mode} open={activate} />
    }</If>
    <If when={pathItem()}>{(value) =>
      <PathResultRow match={value().match} index={value().index} badge={value().badge} active={active()} mode={props.mode} open={activate} />
    }</If>
    <If when={symbolItem()}>{(value) =>
      <SymbolResultRow match={value().match} index={value().index} badge={value().badge} active={active()} mode={props.mode} open={activate} />
    }</If>
    <If when={fileItem()}>{(value) =>
      <FileResultRow match={value().match} index={value().index} active={active()} grouped={value().grouped} mode={props.mode} open={activate} />
    }</If>
    <If when={outputItem()}>{(value) =>
      <OutputResultRow hit={value().hit} terminal={value().terminal} active={active()} mode={props.mode} open={activate} />
    }</If>
    <If when={more()}>{(value) =>
      <Button selected={active()} onPress={activate}
        class="h-(--height-control) flex-row items-center rounded-(--radius-tab) px-3"
        classList={{
          "hover:bg-tab-hover": isTab(),
          "hover:bg-control-hover": !isTab(),
          "bg-tab-selected": isTab() && active(),
          "bg-control-selected": !isTab() && active(),
        }}>
        <Type role="label">{value().label}</Type>
      </Button>
    }</If>
    <If when={hint()}>{(value) => <HintRow text={value().text} />}</If>
  </>;
}
