import { effect, signal, token, View, type JSX, type Signal, type ViewStyle } from "nsh";
import { SessionTerminal, Runtime, Transfers, type FileLink, type SessionTerminalRef } from "termlevel/native";
import { monoFont } from "../shared/fonts";
import { errorMessage } from "../shared/format";
import { hostIconName, resolveHostIconId } from "../shared/host-icons";
import { hostCapabilities, resolveTabHostId } from "../hosts";
import type { Workspace } from "../workspace/state";
import type { HostStatusMonitor, HostVisualState } from "../workspace/Sidebar";
import { FindBar } from "./FindBar";
import { RemoteTerminalOverlay } from "./RemoteTerminalOverlay";
import { Type } from "../shared/type";

export type PreviewSurface = (props: { id: string; workspace: Workspace; finding: Signal<boolean>; findQuery: Signal<string> }) => JSX.Element;

export function TerminalSurface(props: {
  id: string;
  workspace: Workspace;
  preview: boolean;
  finding: Signal<boolean>;
  findQuery: Signal<string>;
  hostMonitor?: HostStatusMonitor;
  openFileInFiles?: (link: FileLink) => Promise<boolean>;
  notify?: (level: "info" | "error", title: string, body: string) => void;
  previewSurface?: PreviewSurface;
}) {
  if (props.preview) {
    const Surface = props.previewSurface;
    if (Surface) return <Surface id={props.id} workspace={props.workspace} finding={props.finding} findQuery={props.findQuery} />;
    return <View testID={`terminal-${props.id}`} class="flex-1 items-center justify-center bg-terminal-background">
      <Type role="body" tone="muted-foreground">Terminal sessions are unavailable in preview.</Type>
    </View>;
  }
  const store = props.workspace;
  const id = props.id;
  const tab = () => store.tabStructural(id);
  const rt = () => store.tabRuntime(id);
  const tabHostId = () => {
    const gid = tab()?.groupId;
    return resolveTabHostId(id, gid ? store.group(gid) : undefined);
  };
  const caps = () => hostCapabilities(tabHostId());
  const isRemoteHostTab = () => caps().isRemote;
  const hostRow = () => {
    const hid = tabHostId();
    return hid !== "local" ? props.hostMonitor?.rowById(hid) : undefined;
  };
  const hostConfig = () => {
    const hid = tabHostId();
    return hid !== "local" ? store.settings.hosts().find((h) => h.id === hid) : undefined;
  };
  const hostLabel = () => hostRow()?.label ?? hostConfig()?.label ?? tabHostId();
  const hostIcon = () => hostRow()?.icon ?? hostIconName(resolveHostIconId(hostConfig(), store.settings.hosts()));
  const hostState = (): HostVisualState => {
    if (!isRemoteHostTab()) return "connected";
    const row = hostRow();
    if (row) return row.state;
    return rt().state === "disconnected" ? "disconnected" : "connected";
  };
  const hostConnected = () => !isRemoteHostTab() || hostState() === "connected";
  const isMissing = () => isRemoteHostTab() && rt().state === "missing";
  const hasMountedSession = signal(!isRemoteHostTab() || (hostConnected() && !isMissing() && rt().state !== "disconnected"));
  effect(() => {
    if (!isRemoteHostTab()) {
      hasMountedSession.set(true);
      return;
    }
    if (hostConnected() && !isMissing() && rt().state !== "disconnected") {
      hasMountedSession.set(true);
    }
  });
  const showNativeTerminal = () => !isRemoteHostTab() || (hasMountedSession() && !isMissing());
  const showDisconnectedBanner = () => isRemoteHostTab() && hasMountedSession() && !isMissing() && !hostConnected();
  const showDisconnectedCard = () => isRemoteHostTab() && !hasMountedSession() && !isMissing();
  const reconnectHost = () => {
    const hid = tabHostId();
    if (hid !== "local") void props.hostMonitor?.connectHostById(hid);
  };
  const linkHovered = signal(false);
  const mouseCursor = () => (linkHovered() ? "pointer" : (rt().mouseShape ?? "text")) as ViewStyle["cursor"];
  let session: SessionTerminalRef | undefined;
  const matchCount = signal(0);
  const matchIndex = signal(0);
  const searching = signal(false);
  const showingFind = () => props.finding() && store.activeId() === id;
  effect(() => {
    const query = props.findQuery();
    const open = showingFind();
    const current = session;
    if (!open) {
      current?.clearSearch();
      matchCount.set(0);
      matchIndex.set(0);
      searching.set(false);
      return;
    }
    void (async () => {
      const found = await current?.search(query) ?? 0;
      if (props.findQuery() !== query || !(props.finding() && store.activeId() === id)) return;
      // SearchChange also reports completion after this initial bounded step.
      if (found) { matchCount.set(found); matchIndex.set(1); }
    })();
  });
  const moveMatch = (delta: number) => {
    const current = session;
    void (async () => {
      const next = await current?.searchMove(delta) ?? 0;
      if (next) matchIndex.set(next);
    })();
  };
  const openFileLink = async (link: FileLink) => {
    if (!caps().canOpenLocalEditor) {
      if (link.directory) {
        if (await props.openFileInFiles?.(link)) return;
        props.notify?.("info", "Remote folder", "This folder is outside the active group and local Finder is unavailable for remote SSH hosts.");
        return;
      }
      if (await props.openFileInFiles?.(link)) return;
      props.notify?.("error", "Could not open remote file", "The file could not be opened in Editor.");
      return;
    }
    if (link.directory) {
      void Runtime.openPath(link.path).catch(error => {
        props.notify?.("error", "Could not open folder", errorMessage(error));
      });
      return;
    }
    const useFiles = link.action === "files" || (link.action === "open" && store.openLinkEditor() === "files");
    if (useFiles) {
      if (await props.openFileInFiles?.(link)) return;
      if (link.action === "files") {
        props.notify?.("error", "Could not open in Editor", "The file could not be opened or another editor has unsaved changes.");
        return;
      }
    }
    const editor = link.action === "zed" ? "zed" : store.openLinkEditor();
    try {
      await Runtime.openInEditor(link.path, link.line ?? null, link.column ?? null, editor, store.openLinkCommand() || null);
    } catch (error) {
      props.notify?.("error", "Could not open file", errorMessage(error));
    }
  };
  return <View testID={`surface-${id}`} class="flex-col"
    accessibilityElementsHidden={!store.frameForSession(id)}
    style={{
      position: "absolute", top: 0, right: 0, bottom: 0, left: 0,
      opacity: store.frameForSession(id) ? 1 : 0,
      pointerEvents: store.frameForSession(id) ? "auto" : "none",
    }}>
    <If when={showNativeTerminal()}>
      <SessionTerminal ref={(ref) => { session = ref; }} testID={`terminal-${id}`} sessionId={id}
        active={store.activeId() === id && !store.inputBlocked() && !props.finding() && hostConnected()}
        visible={!!store.frameForSession(id)}
        inputBlocked={store.inputBlocked() || props.finding() || !hostConnected()}
        onFocusRequest={({ acknowledge }) => { if (!store.inputBlocked() && store.frameForSession(id)) store.select(id, acknowledge); }}
        accessibilityLabel={`Terminal ${tab()?.title ?? id}`}
        style={{ cursor: mouseCursor() }}
        linkSettings={store.linkSettingsJson()}
        onLinkHover={({ hovered }) => linkHovered.set(hovered)}
        onFileLink={({ link }) => { void openFileLink(link); }}
        onRemoteFileDrop={({ uris }) => {
          try {
            Transfers.uploadToTerminal(tabHostId(), id, uris);
          } catch (error) {
            props.notify?.("error", "Upload failed", errorMessage(error, "Could not upload dropped files."));
          }
        }}
        fontFamily={monoFont()} fontSize={store.fontSize()} scrollbarWidth={token("width-terminal-scrollbar")} scrollbarInset={token("inset-terminal-scrollbar")}
        lineHeight={store.fontSize() + token("line-gap-terminal")}
        cursorStyle={store.cursorStyle()}
        defaultForeground={token("terminal-foreground")} defaultBackground={token("terminal-background")}
        class="min-h-0 flex-1 bg-terminal-background text-terminal-foreground px-(--padding-terminal) pb-(--padding-terminal)"
        onSearchChange={({ result }) => {
          if (!showingFind() || result.query !== props.findQuery()) return;
          matchCount.set(result.count);
          matchIndex.set(result.index);
          searching.set(result.searching);
        }}
        onBell={() => { if (store.activeId() !== id) store.patchTab(id, { bell: true }); }}
        onStatusChange={({ info }) => {
          if (info.state === "closed") {
            store.closeRemoved(id);
            return;
          }
          if (info.state === "exited" && info.exitCode === 0 && !info.error) {
            store.closeCleanExit(id);
            return;
          }
          store.patchTab(id, {
            state: info.state, exitCode: info.exitCode, error: info.error, inputWarning: info.inputWarning,
            progress: info.progress ?? undefined, activity: info.activity ?? undefined,
            status: info.status, statusRevision: info.statusRevision, shellPhase: info.shellPhase,
            lastCommand: info.lastCommand ?? undefined, lastExitCode: info.lastExitCode ?? undefined,
            liveCwd: info.currentCwd ?? undefined, iconName: info.iconName, context: info.context, comment: info.comment, userVars: info.userVars, mouseShape: info.mouseShape, atPrompt: info.atPrompt,
            ...(!tab()?.customTitle && (info.title || info.iconName) ? { title: info.title || info.iconName } : {}),
          });
        }} />
    </If>
    <If when={showDisconnectedBanner()}>
      <RemoteTerminalOverlay
        mode="banner"
        kind="disconnected"
        hostLabel={hostLabel()}
        hostIcon={hostIcon()}
        hostState={hostState()}
        hostError={hostRow()?.error}
        connectStage={hostRow()?.connectStage}
        onReconnect={reconnectHost}
        onStartNew={() => { store.replaceTabWithNewSession(id); }}
        onClose={() => { store.closeTab(id); }}
      />
    </If>
    <If when={showDisconnectedCard()}>
      <RemoteTerminalOverlay
        mode="card"
        kind="disconnected"
        hostLabel={hostLabel()}
        hostIcon={hostIcon()}
        hostState={hostState()}
        hostError={hostRow()?.error}
        connectStage={hostRow()?.connectStage}
        onReconnect={reconnectHost}
        onStartNew={() => { store.replaceTabWithNewSession(id); }}
        onClose={() => { store.closeTab(id); }}
      />
    </If>
    <If when={isMissing()}>
      <RemoteTerminalOverlay
        mode="card"
        kind="missing"
        hostLabel={hostLabel()}
        hostIcon={hostIcon()}
        hostState={hostState()}
        hostError={hostRow()?.error}
        connectStage={hostRow()?.connectStage}
        onReconnect={reconnectHost}
        onStartNew={() => { store.replaceTabWithNewSession(id); }}
        onClose={() => { store.closeTab(id); }}
      />
    </If>
    <If when={showingFind()}>
      <FindBar paneWidth={store.frameForSession(id)?.width ?? 0} query={props.findQuery} count={matchCount} index={matchIndex} searching={searching}
        onQuery={props.findQuery.set} onMove={moveMatch} onClose={() => props.finding.set(false)} />
    </If>
  </View>;
}
