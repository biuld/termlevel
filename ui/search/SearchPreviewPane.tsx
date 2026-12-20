import { cleanup, computed, effect, Scroll, signal, token, View } from "nsh";
import { Button } from "nsh/base";
import type { TerminalStatusInfo } from "termlevel/native";
import { Icon } from "../shared/icons";
import { MaterialFileIcon } from "../shared/material-icons";
import { Type } from "../shared/type";
import { scopeDisplayLabel } from "./extra-rows";
import { highlightRanges } from "./result-rows";
import type { Row } from "./rows";
import type { SearchPreviewDirEntry, SearchPreviewSnippet, SearchPreviewTransport } from "./types";

const PREVIEW_CACHE_MAX = 16;

type CachedPreview =
  | { kind: "file"; data: SearchPreviewSnippet }
  | { kind: "dir"; entries: SearchPreviewDirEntry[] };

export function SearchPreviewPane(props: {
  mode: "floating" | "tab";
  row: Row | undefined;
  hostId: string;
  isRemote: boolean;
  root: string;
  preview?: SearchPreviewTransport;
  terminalStatus?: (id: string) => TerminalStatusInfo | undefined;
  onActivate: () => void;
}) {
  const isTab = () => props.mode === "tab";
  const cache = new Map<string, CachedPreview>();
  const loading = signal(false);
  const error = signal("");
  const loaded = signal<CachedPreview | null>(null);
  let disposed = false;
  cleanup(() => { disposed = true; });

  function putCache(key: string, value: CachedPreview) {
    if (cache.has(key)) cache.delete(key);
    cache.set(key, value);
    if (cache.size > PREVIEW_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }

  interface PreviewTarget {
    hostId: string;
    root: string;
    kind: "file" | "dir";
    path: string;
    line?: number;
  }

  const samePreviewTarget = (a: PreviewTarget | null, b: PreviewTarget | null) =>
    a === b || (!!a && !!b && a.hostId === b.hostId && a.root === b.root
      && a.kind === b.kind && a.path === b.path && a.line === b.line);

  // Derive a structurally compared target so 50ms streaming row refreshes do not
  // reset the preview debounce timer or discard in-flight snippet loads.
  const previewTarget = computed<PreviewTarget | null>(() => {
    const row = props.row;
    const root = props.root;
    const hostId = props.hostId;
    if (!row || !root) return null;
    if (row.kind === "file") return { hostId, root, kind: "file", path: row.match.path, line: row.match.line };
    if (row.kind === "symbol") return { hostId, root, kind: "file", path: row.match.path, line: row.match.line };
    if (row.kind === "path") return { hostId, root, kind: row.match.isDir ? "dir" : "file", path: row.match.path };
    if (row.kind === "recent-file") return { hostId, root, kind: "file", path: row.file.path };
    return null;
  }, { equals: samePreviewTarget });

  effect(() => {
    const target = previewTarget();
    const transport = props.preview;
    const delay = props.isRemote ? 120 : 100;

    error.set("");
    if (!target || !transport) {
      loaded.set(null);
      loading.set(false);
      return;
    }

    const cacheKey = `${target.hostId}\0${target.root}\0${target.kind}\0${target.path}\0${target.line ?? ""}`;
    const hit = cache.get(cacheKey);
    if (hit) {
      // Refresh LRU recency on cache hit.
      cache.delete(cacheKey);
      cache.set(cacheKey, hit);
      loaded.set(hit);
      loading.set(false);
      return;
    }

    loaded.set(null);
    loading.set(true);
    let current = true;
    const captured = target;
    const timer = setTimeout(() => {
      if (!current || disposed) return;
      const promise = captured.kind === "dir"
        ? transport.listDir(captured.root, captured.path).then((entries): CachedPreview => ({ kind: "dir", entries }))
        : transport.readSnippet(captured.root, captured.path, captured.line).then((data): CachedPreview => ({ kind: "file", data }));
      void promise.then((value) => {
        if (!current || disposed) return;
        putCache(cacheKey, value);
        loaded.set(value);
      }).catch((failure: unknown) => {
        if (!current || disposed) return;
        error.set(failure instanceof Error ? failure.message : String(failure));
      }).finally(() => {
        if (current && !disposed) loading.set(false);
      });
    }, delay);

    return () => {
      current = false;
      clearTimeout(timer);
    };
  });

  const targetLine = () => {
    const row = props.row;
    if (row?.kind === "file" || row?.kind === "symbol") return row.match.line;
    return undefined;
  };
  const filePreview = () => {
    const current = loaded();
    return current?.kind === "file" ? current.data : null;
  };
  const dirPreview = () => {
    const current = loaded();
    return current?.kind === "dir" ? current.entries : null;
  };
  const filePreviewLines = () => {
    const data = filePreview();
    if (!data || data.binary) return [];
    return data.lines.map((text, idx) => ({ line: data.startLine + idx, text }));
  };

  const headerInfo = () => {
    const row = props.row;
    if (!row) return null;
    if (row.kind === "file") return { title: row.match.path, action: "Open in Editor", isDir: false, path: row.match.path };
    if (row.kind === "symbol") return { title: `${row.match.name} · ${row.match.path}:${row.match.line}`, action: "Open in Editor", isDir: false, path: row.match.path };
    if (row.kind === "path") return {
      title: row.match.isDir ? `${row.match.path}/` : row.match.path,
      action: row.match.isDir ? "Reveal in Files" : "Open in Editor",
      isDir: row.match.isDir,
      path: row.match.path,
    };
    if (row.kind === "recent-file") return { title: row.file.path, action: "Open in Editor", isDir: false, path: row.file.path };
    if (row.kind === "terminal") return { title: row.hit.title, action: "Switch to terminal", isDir: false, path: "" };
    if (row.kind === "output") return { title: row.terminal.title, action: "Reveal output", isDir: false, path: "" };
    if (row.kind === "action") return { title: row.match.action.title, action: "Run action", isDir: false, path: "" };
    if (row.kind === "history") return { title: row.entry.query, action: "Run search", isDir: false, path: "" };
    return null;
  };

  const terminalDetail = () => {
    const row = props.row;
    if (row?.kind !== "terminal") return "";
    const st = props.terminalStatus ? props.terminalStatus(row.hit.id) : row.hit.status;
    return st?.detail ?? "";
  };

  return <View testID="search-preview-pane" class="min-h-0 min-w-0 flex-1 flex-col border-l border-border"
    classList={{
      "bg-terminal-background": isTab(),
      "bg-search-surface": !isTab(),
    }}>
    <If when={!!headerInfo()}>
      <View class="h-(--height-toolbar) shrink-0 flex-row items-center gap-2 border-b border-border px-3"
        classList={{ "bg-editor-tab-bar": isTab() }}>
        <If when={!!headerInfo()?.path}>
          <MaterialFileIcon path={headerInfo()!.path} folder={headerInfo()!.isDir} size={14} />
        </If>
        <If when={!headerInfo()?.path}>
          <Icon name={
            props.row?.kind === "output" ? "output"
              : props.row?.kind === "action" ? (props.row.match.action.icon ?? "arrow")
                : props.row?.kind === "history" ? "history"
                  : "terminal"
          } size={14} color={token(isTab() ? "icon" : "search-icon")} />
        </If>
        <Type role="label" class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">{headerInfo()!.title}</Type>
        <Button testID="search-preview-open" onPress={props.onActivate}
          class="h-6 shrink-0 items-center justify-center rounded-(--radius-control) border border-border px-2"
          classList={{
            "bg-sidebar hover:bg-tab-hover": isTab(),
            "bg-search-icon-tile hover:bg-control-hover": !isTab(),
          }}>
          <Type role="caption" tone="foreground">{headerInfo()!.action}</Type>
        </Button>
      </View>
    </If>

    <If when={!props.row || props.row.kind === "header" || props.row.kind === "more" || props.row.kind === "hint"}>
      <View class="flex-1 items-center justify-center px-6">
        <Type role="caption" tone="muted-foreground">Select a result to preview</Type>
      </View>
    </If>

    <If when={props.row?.kind === "terminal"}>
      <View class="flex-1 gap-2 p-4">
        <Type role="body" class="font-semibold">{props.row?.kind === "terminal" ? props.row.hit.title : ""}</Type>
        <Type role="caption" tone="muted-foreground">
          {props.row?.kind === "terminal"
            ? [props.row.hit.group, props.row.hit.host, props.row.hit.cwd].filter(Boolean).join(" · ")
            : ""}
        </Type>
        <If when={!!terminalDetail()}>
          <View class="rounded-(--radius-tab) border border-border p-2.5"
            classList={{ "bg-sidebar": isTab(), "bg-search-field": !isTab() }}>
            <Type role="caption" tone="foreground">
              {terminalDetail()}
            </Type>
          </View>
        </If>
      </View>
    </If>

    <If when={props.row?.kind === "output"}>
      <Scroll class="min-h-0 flex-1 p-3">
        <View class="gap-2">
          <Type role="caption" tone="muted-foreground">
            {props.row?.kind === "output"
              ? [props.row.terminal.group, props.row.terminal.host, props.row.terminal.cwd].filter(Boolean).join(" · ")
              : ""}
          </Type>
          <View class="rounded-(--radius-tab) border border-border p-3"
            classList={{ "bg-editor-tab-bar": isTab(), "bg-search-field": !isTab() }}>
            <Type role="body" family="mono">
              {props.row?.kind === "output" ? highlightRanges(props.row.hit.text, props.row.hit.ranges) : ""}
            </Type>
          </View>
        </View>
      </Scroll>
    </If>

    <If when={props.row?.kind === "action"}>
      <View class="flex-1 gap-2 p-4">
        <Type role="body" class="font-semibold">{props.row?.kind === "action" ? props.row.match.action.title : ""}</Type>
        <Type role="caption" tone="muted-foreground">
          {props.row?.kind === "action"
            ? [props.row.match.action.category, props.row.match.action.stateLabel, props.row.match.action.shortcut].filter(Boolean).join(" · ")
            : ""}
        </Type>
        <If when={props.row?.kind === "action" && !!props.row.match.action.detail}>
          <View class="rounded-(--radius-tab) border border-border p-2.5"
            classList={{ "bg-sidebar": isTab(), "bg-search-field": !isTab() }}>
            <Type role="caption" tone="foreground">
              {props.row?.kind === "action" ? (props.row.match.action.detail ?? "") : ""}
            </Type>
          </View>
        </If>
      </View>
    </If>

    <If when={props.row?.kind === "history"}>
      <View class="flex-1 gap-2 p-4">
        <Type role="body" class="font-semibold">{props.row?.kind === "history" ? props.row.entry.query : ""}</Type>
        <Type role="caption" tone="muted-foreground">
          {props.row?.kind === "history"
            ? [
              `Scope: ${scopeDisplayLabel(props.row.entry.scope)}`,
              props.row.entry.caseSensitive ? "Match case" : "",
              props.row.entry.regex ? "Regex" : "",
              props.row.entry.wholeWord ? "Whole word" : "",
            ].filter(Boolean).join(" · ")
            : ""}
        </Type>
      </View>
    </If>

    <If when={props.row?.kind === "file" || props.row?.kind === "symbol" || props.row?.kind === "path" || props.row?.kind === "recent-file"}>
      <If when={loading()}>
        <View class="flex-1 items-center justify-center"><Type role="caption" tone="muted-foreground">Loading preview…</Type></View>
      </If>
      <If when={!loading() && !!error()}>
        <View class="flex-1 items-center justify-center px-6">
          <Type role="caption" tone="destructive">{error()}</Type>
        </View>
      </If>
      <If when={!loading() && !error() && !!filePreview()}>
        <Scroll class="min-h-0 flex-1 px-2 py-2">
          <If when={!!filePreview()?.binary}>
            <View class="p-4"><Type role="caption" tone="muted-foreground">Binary file preview is unavailable.</Type></View>
          </If>
          <If when={!filePreview()?.binary}>
            <View class="gap-0.5">
              <Each of={filePreviewLines()} key={(item) => String(item.line)}>{(item) => {
                const isHit = () => targetLine() === item().line;
                return <View class="flex-row items-start gap-2 rounded-(--radius-control) px-2 py-0.5"
                  classList={{ "bg-control-selected": isHit() }}>
                  <Type role="mono" tone="muted-foreground" class="w-9 shrink-0 text-right tabular-nums">
                    {String(item().line)}
                  </Type>
                  <Type role="mono" tone={isHit() ? "foreground" : "muted-foreground"} class="min-w-0 flex-1" lines={1}>
                    {item().text || " "}
                  </Type>
                </View>;
              }}</Each>
            </View>
          </If>
        </Scroll>
      </If>
      <If when={!loading() && !error() && !!dirPreview()}>
        <Scroll class="min-h-0 flex-1 p-2">
          <View class="gap-1">
            <Each of={dirPreview() ?? []} key={(entry) => entry.name}>{(entry) =>
              <View class="h-6 flex-row items-center gap-2 rounded-(--radius-control) px-2">
                <MaterialFileIcon path={entry().name} folder={entry().kind === "directory"} size={14} />
                <Type role="body" class="min-w-0 flex-1" lines={1}>{entry().kind === "directory" ? `${entry().name}/` : entry().name}</Type>
              </View>
            }</Each>
            <If when={(dirPreview()?.length ?? 0) === 0}>
              <View class="p-3"><Type role="caption" tone="muted-foreground">Empty folder.</Type></View>
            </If>
          </View>
        </Scroll>
      </If>
    </If>
  </View>;
}
