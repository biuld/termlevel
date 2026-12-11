import { computed, Overlay, signal, token, View, type GestureResponderEvent } from "nsh";
import { DialogKeys, overlaySurfaceClass } from "../shared/controls";
import type { WorkingIndicatorKind } from "../shared/WorkingIndicator";
import {
  clampPanelSize, COMPACT_HEADER_WIDTH_THRESHOLD, DEFAULT_PANEL_HEIGHT, DEFAULT_PANEL_WIDTH,
  rememberedPanelSize, setRememberedPanelSize, type PanelSize,
} from "./panel-size";
import { SearchWorkspace } from "./SearchWorkspace";
import type {
  OutputTransport, RecentFileHit, SearchActionItem, SearchDirectoryScope,
  SearchHandoffState, SearchHistoryStore, SearchHostOption, SearchPreviewTransport,
  SearchTransport, TerminalHit, TerminalStatusInfo,
} from "./types";

type ResizeEdge = "e" | "w" | "s" | "n" | "se" | "sw";

export interface SearchPanelProps {
  /** Modern multi-host props (used by WorkspaceSearch). */
  hosts?: readonly SearchHostOption[];
  initialHostId?: string;
  dirScopesForHost?: (hostId: string) => SearchDirectoryScope[];
  recentFilesForScope?: (hostId: string, scope: SearchDirectoryScope | undefined) => RecentFileHit[];
  transportForHost?: (hostId: string) => SearchTransport | undefined;
  previewForHost?: (hostId: string) => SearchPreviewTransport | undefined;
  outputForHost?: (hostId: string) => OutputTransport | undefined;
  searchTerminalsForHost?: (hostId: string, query: string) => TerminalHit[];
  onConnectHost?: (hostId: string) => void;
  onOpenFile?: (hostId: string, scope: SearchDirectoryScope | undefined, path: string, line: number, column: number) => void;
  onOpenDir?: (hostId: string, scope: SearchDirectoryScope | undefined, path: string) => void;
  onOpenInTab?: (handoff: SearchHandoffState, targetGroupId?: string) => void;

  /** Legacy single-group props (kept for isolated fixtures like MixedSearch.tsx). */
  groupId?: string;
  root?: string;
  groupTitle?: string;
  hostLabel?: string;
  transport?: SearchTransport;
  output?: OutputTransport;
  searchTerminals?: (query: string) => TerminalHit[];
  openResult?: (path: string, line: number, column: number) => void;

  describeTerminal: (id: string) => TerminalHit | undefined;
  terminalStatus?: (id: string) => TerminalStatusInfo | undefined;
  actions?: () => readonly SearchActionItem[];
  history?: SearchHistoryStore;
  windowHeight: number;
  windowWidth: number;
  close: () => void;
  openTerminal: (id: string) => void;
  indicator: WorkingIndicatorKind;
}

export function SearchPanel(props: SearchPanelProps) {
  const customSize = signal<PanelSize | null>(rememberedPanelSize());
  let measuredHeight = 0;
  const composing = signal(false);

  const hosts = (): SearchHostOption[] => {
    if (props.hosts && props.hosts.length > 0) return [...props.hosts];
    return [{
      id: "local",
      label: props.hostLabel || "This Mac",
      isLocal: !props.hostLabel,
      state: "connected",
    }];
  };
  const hasMultipleHosts = computed(() => (props.hosts?.length ?? 0) > 1);

  const defaultScopes = (): SearchDirectoryScope[] => {
    if (!props.groupId || !props.root) return [];
    return [{
      id: `group:${props.groupId}`,
      kind: "group",
      label: props.groupTitle || "Group",
      root: props.root,
      groupId: props.groupId,
    }];
  };

  const size = (): PanelSize => {
    const target = customSize() ?? {
      width: token("width-search-panel") || DEFAULT_PANEL_WIDTH,
      height: DEFAULT_PANEL_HEIGHT,
    };
    return clampPanelSize(target, props.windowWidth, props.windowHeight);
  };

  const panelWidth = () => size().width;
  const fixedHeight = () => customSize() ? size().height : undefined;
  const maxListHeight = () => {
    const custom = fixedHeight();
    if (custom != null) return Math.max(140, custom - 140);
    return undefined;
  };
  // Anchor the top edge from the target/custom panel height so dynamic result
  // growth and shrinkage never jump the input bar vertically while typing.
  const topPosition = () => Math.max(8, Math.round((props.windowHeight - size().height) / 2));
  const listHeightCap = () => {
    if (fixedHeight() != null) return undefined;
    const stackedHeader = panelWidth() < COMPACT_HEADER_WIDTH_THRESHOLD ? 34 : 0;
    const chrome = (hasMultipleHosts() ? 176 : 148) + stackedHeader;
    const available = props.windowHeight - topPosition() - 8 - chrome;
    return Math.min(token("height-search-results-max"), Math.max(120, available));
  };

  function ResizeGrip(gripProps: {
    edge: ResizeEdge;
    testID: string;
    cursor: "ew-resize" | "ns-resize" | "nwse-resize" | "nesw-resize";
    style: Record<string, number>;
  }) {
    let start: { x: number; y: number; width: number; height: number } | null = null;
    const begin = (event: GestureResponderEvent) => {
      const current = size();
      start = {
        x: event.pageX,
        y: event.pageY,
        width: current.width,
        height: fixedHeight() ?? (measuredHeight || current.height),
      };
    };
    const move = (event: GestureResponderEvent) => {
      if (!start) return;
      const dx = event.pageX - start.x;
      const dy = event.pageY - start.y;
      let nextW = start.width;
      let nextH = start.height;
      // Panel is centered, so horizontal drag grows symmetrically (2x delta).
      if (gripProps.edge.includes("e")) nextW = start.width + dx * 2;
      if (gripProps.edge.includes("w")) nextW = start.width - dx * 2;
      if (gripProps.edge.includes("s")) nextH = start.height + dy * 2;
      if (gripProps.edge.includes("n")) nextH = start.height - dy * 2;
      const clamped = clampPanelSize({ width: nextW, height: nextH }, props.windowWidth, props.windowHeight);
      customSize.set(clamped);
      setRememberedPanelSize(clamped);
    };
    const finish = () => { start = null; };
    return <View testID={gripProps.testID}
      style={{ position: "absolute", cursor: gripProps.cursor, zIndex: 30, ...gripProps.style }}
      panActivation={{ activeOffsetX: 1, activeOffsetY: 1 }}
      onTouchStart={begin} onResponderGrant={(e) => { if (!start) begin(e); }}
      onResponderMove={move} onTouchMove={move}
      onResponderRelease={finish} onTouchEnd={finish} onTouchCancel={finish} onResponderTerminate={finish} />;
  }

  return <Overlay testID="search-panel" role="dialog" accessibilityLabel="Search everywhere"
    onPressOutside={props.close} onCancel={() => { if (!composing()) props.close(); }}
    onLayout={({ bounds }) => { if (!fixedHeight()) measuredHeight = bounds.size.height; }}
    class={`relative overflow-hidden ${overlaySurfaceClass}`}
    style={{
      width: panelWidth(),
      height: fixedHeight(),
      left: Math.max(8, Math.round((props.windowWidth - panelWidth()) / 2)),
      top: topPosition(),
      boxShadow: [{ x: 0, y: 12, blur: 32, color: token("panel-shadow") }],
    }}>
    <DialogKeys dismiss={() => { if (!composing()) props.close(); }} />
    <SearchWorkspace mode="floating"
      hosts={hosts()}
      initialHostId={props.initialHostId ?? "local"}
      dirScopesForHost={props.dirScopesForHost ?? defaultScopes}
      recentFilesForScope={props.recentFilesForScope ?? (() => [])}
      transportForHost={props.transportForHost ?? (() => props.transport)}
      previewForHost={props.previewForHost}
      outputForHost={props.outputForHost ?? (() => props.output)}
      searchTerminals={props.searchTerminalsForHost ?? ((_hid, q) => props.searchTerminals?.(q) ?? [])}
      describeTerminal={props.describeTerminal}
      terminalStatus={props.terminalStatus}
      actions={props.actions}
      history={props.history}
      indicator={props.indicator}
      containerWidth={panelWidth()}
      maxListHeight={maxListHeight()}
      listHeightCap={listHeightCap()}
      onConnectHost={props.onConnectHost}
      onOpenTerminal={props.openTerminal}
      onOpenFile={props.onOpenFile ?? ((_hid, _scope, path, line, col) => props.openResult?.(path, line, col))}
      onOpenDir={props.onOpenDir}
      onOpenInTab={props.onOpenInTab}
      onCompositionChange={(active) => composing.set(active)}
      onClose={props.close} />
    <ResizeGrip edge="e" testID="search-resize-e" cursor="ew-resize"
      style={{ right: 0, top: 8, bottom: 12, width: 6 }} />
    <ResizeGrip edge="w" testID="search-resize-w" cursor="ew-resize"
      style={{ left: 0, top: 8, bottom: 12, width: 6 }} />
    <ResizeGrip edge="s" testID="search-resize-s" cursor="ns-resize"
      style={{ left: 12, right: 12, bottom: 0, height: 6 }} />
    <ResizeGrip edge="se" testID="search-resize-se" cursor="nwse-resize"
      style={{ right: 0, bottom: 0, width: 12, height: 12 }} />
    <ResizeGrip edge="sw" testID="search-resize-sw" cursor="nesw-resize"
      style={{ left: 0, bottom: 0, width: 12, height: 12 }} />
  </Overlay>;
}
