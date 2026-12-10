import { cleanup, computed, effect, keymap, signal, token, untracked, View, type InputRef } from "nsh";
import { Button, Input } from "nsh/base";
import { Hosts, Sessions } from "termlevel/native";
import { createNativeFileTransport } from "../../files/native-files";
import { Action, AppDialog, DetailHint, DialogActions, Hint } from "../../shared/controls";
import { errorMessage } from "../../shared/format";
import { monoFont } from "../../shared/fonts";
import { hostIconName, LOCAL_HOST_ICON, resolveHostIconId } from "../../shared/host-icons";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { RemoteHostConfig } from "../../state";
import { createPathLookup, type PathFilesTransport } from "../path-lookup";
import {
  buildPathCandidates,
  completeCandidatePath,
  defaultActiveCandidateIndex,
  formatPathForStyle,
  parentHostPath,
  parsePathQuery,
  resolveSubmittedPath,
  type PathCandidate,
} from "../path-matcher";
import type { DaemonGroupMeta, SessionListItem } from "../state";
import { ExistingHostSection } from "./ExistingHostSection";
import { PathMatchList } from "./PathMatchList";

interface HostWorkspaceState {
  hostId: string;
  loading: boolean;
  connected: boolean;
  groups: DaemonGroupMeta[];
  sessions: SessionListItem[];
  error: string | null;
}

const EMPTY_WORKSPACE: HostWorkspaceState = {
  hostId: "local",
  loading: false,
  connected: false,
  groups: [],
  sessions: [],
  error: null,
};

/**
 * Unified folder picker for creating a local or remote tab group, with smart
 * path matching, Tab completion, and optional daemon group/session attach.
 */
export function GroupPathDialog(props: {
  open: boolean;
  preview?: boolean;
  defaultHostId?: string;
  paths?: string[];
  pathsForHost?: (hostId: string) => string[];
  hosts?: RemoteHostConfig[];
  openTabIds?: string[];
  openGroups?: Array<{ hostId: string; daemonGroupId: string }>;
  error: string;
  dismiss: () => void;
  onChoose: (cwd: string, hostId?: string) => void;
  onAttachGroup?: (hostId: string, group: DaemonGroupMeta, sessions: SessionListItem[]) => void;
  onAttachSession?: (session: SessionListItem) => void;
  onHostChanged?: () => void;
  filesForHost?: (hostId: string) => PathFilesTransport | undefined;
}) {
  const selectedHost = signal<string>("local");
  const pathInput = signal("");
  const showHidden = signal(false);
  const manualIndex = signal<number | null>(null);
  const hostWorkspace = signal<HostWorkspaceState>(EMPTY_WORKSPACE);
  const connecting = signal(false);
  const lookup = createPathLookup();
  let inputRef: InputRef | null = null;
  let requestSeq = 0;

  cleanup(() => lookup.dispose());

  function focusInput(caretAt?: number) {
    inputRef?.focus();
    queueMicrotask(() => {
      inputRef?.focus();
      if (caretAt !== undefined) inputRef?.setSelection(caretAt);
    });
  }

  function fetchHostWorkspace(hostId: string) {
    if (props.preview) {
      hostWorkspace.set({ ...EMPTY_WORKSPACE, hostId });
      return;
    }
    const fn = (Sessions as unknown as {
      listHostWorkspace?: (id: string) => Promise<{
        hostId: string;
        connected: boolean;
        groups: DaemonGroupMeta[];
        sessions: SessionListItem[];
      }>;
    }).listHostWorkspace;
    if (typeof fn !== "function") {
      hostWorkspace.set({ ...EMPTY_WORKSPACE, hostId });
      return;
    }
    const seq = ++requestSeq;
    const prev = untracked(() => hostWorkspace());
    hostWorkspace.set({
      hostId,
      loading: true,
      connected: prev.hostId === hostId ? prev.connected : false,
      groups: prev.hostId === hostId ? prev.groups : [],
      sessions: prev.hostId === hostId ? prev.sessions : [],
      error: null,
    });
    void fn(hostId).then(
      (snap) => {
        if (seq !== requestSeq) return;
        hostWorkspace.set({
          hostId,
          loading: false,
          connected: !!snap?.connected,
          groups: Array.isArray(snap?.groups) ? snap.groups : [],
          sessions: Array.isArray(snap?.sessions) ? snap.sessions : [],
          error: null,
        });
      },
      (err: unknown) => {
        if (seq !== requestSeq) return;
        hostWorkspace.set({
          ...EMPTY_WORKSPACE,
          hostId,
          error: errorMessage(err, "Could not query host groups."),
        });
      },
    );
  }

  effect(() => {
    if (props.open) {
      const preferred = props.defaultHostId;
      const valid = preferred && (preferred === "local" || (props.hosts ?? []).some((h) => h.id === preferred));
      selectedHost.set(valid ? preferred : "local");
      pathInput.set("");
      showHidden.set(false);
      manualIndex.set(null);
      connecting.set(false);
      lookup.reset();
      focusInput();
    } else {
      lookup.reset();
    }
  });

  effect(() => {
    const open = props.open;
    const hostId = selectedHost();
    if (!open) return;
    fetchHostWorkspace(hostId);
  });

  const remoteHosts = () => props.hosts ?? [];
  const isRemote = () => selectedHost() !== "local";
  const selectedHostLabel = () => {
    const id = selectedHost();
    if (id === "local") return "This Mac";
    return remoteHosts().find((h) => h.id === id)?.label ?? id;
  };
  const remoteConnected = () => {
    const ws = hostWorkspace();
    return ws.hostId === selectedHost() && ws.connected;
  };
  const liveLookupEnabled = () => !props.preview && (!isRemote() || remoteConnected());

  const activeTransport = computed<PathFilesTransport | undefined>(() => {
    if (props.preview) return undefined;
    const hostId = selectedHost();
    return props.filesForHost ? props.filesForHost(hostId) : createNativeFileTransport(hostId);
  });

  effect(() => {
    lookup.query({
      open: props.open,
      hostId: selectedHost(),
      rawInput: pathInput(),
      liveEnabled: liveLookupEnabled(),
      showHidden: showHidden(),
      transport: activeTransport(),
    });
  });

  const openTabSet = computed(() => new Set(props.openTabIds ?? []));
  const openGroupSet = computed(() => {
    const set = new Set<string>();
    for (const item of props.openGroups ?? []) {
      set.add(`${item.hostId}::${item.daemonGroupId}`);
    }
    return set;
  });

  const daemonGroups = computed(() => {
    const ws = hostWorkspace();
    if (ws.hostId !== selectedHost() || !ws.connected) return [];
    const byGroup = new Map<string, SessionListItem[]>();
    for (const session of ws.sessions) {
      if (!session.groupId) continue;
      const list = byGroup.get(session.groupId);
      if (list) list.push(session);
      else byGroup.set(session.groupId, [session]);
    }
    const openTabs = openTabSet();
    const openGroups = openGroupSet();
    return ws.groups
      .map((group) => {
        const members = byGroup.get(group.id) ?? [];
        const unattachedCount = members.filter((s) => !openTabs.has(s.id)).length;
        const alreadyOpen = openGroups.has(`${ws.hostId}::${group.id}`);
        return { group, members, unattachedCount, alreadyOpen };
      })
      .filter((entry) => isRemote() || !entry.alreadyOpen || entry.unattachedCount > 0);
  });

  const ungroupedSessions = computed(() => {
    const ws = hostWorkspace();
    if (ws.hostId !== selectedHost() || !ws.connected) return [];
    const groupIds = new Set(ws.groups.map((g) => g.id));
    const openTabs = openTabSet();
    return ws.sessions.filter((s) =>
      (!s.groupId || !groupIds.has(s.groupId)) && !openTabs.has(s.id),
    );
  });

  const hasExisting = () => daemonGroups().length > 0 || ungroupedSessions().length > 0;

  const suggestedPaths = computed(() => {
    if (!props.open) return [];
    const hostId = selectedHost();
    const base = props.pathsForHost
      ? props.pathsForHost(hostId)
      : hostId === "local"
        ? (props.paths ?? [])
        : [];
    const ws = hostWorkspace();
    const daemonPaths = ws.hostId === hostId && ws.connected
      ? [
        ...ws.groups.map((g) => g.cwd),
        ...ws.sessions.map((s) => s.currentCwd ?? s.cwd),
      ]
      : [];
    const combined = [...base, ...daemonPaths].filter((p): p is string => !!p && !!p.trim());
    if (combined.length === 0) combined.push("~");
    return combined;
  });

  const parsedQuery = computed(() => parsePathQuery(pathInput(), lookup.state().home));

  const candidates = computed(() => buildPathCandidates({
    rawInput: pathInput(),
    home: lookup.state().home,
    suggestedPaths: suggestedPaths(),
    dirEntries: lookup.state().entries,
    fallbackListings: lookup.state().fallbackListings,
    showHidden: showHidden(),
  }));

  const activeIndex = computed(() => {
    const items = candidates();
    const manual = manualIndex();
    if (manual !== null) {
      if (items.length === 0) return -1;
      return Math.max(-1, Math.min(items.length - 1, manual));
    }
    return defaultActiveCandidateIndex(parsedQuery(), items, lookup.state().liveAvailable);
  });

  const upTarget = computed(() => {
    const parsed = parsedQuery();
    if (!parsed.trimmed || !parsed.parentDir) return null;
    if (parsed.hasTrailingSlash || parsed.mode === "path") return parentHostPath(parsed.parentDir);
    return null;
  });

  function selectHost(hostId: string) {
    if (selectedHost() === hostId) {
      focusInput();
      return;
    }
    selectedHost.set(hostId);
    pathInput.set("");
    manualIndex.set(null);
    showHidden.set(false);
    focusInput();
  }

  function applyCompletedPath(next: string) {
    pathInput.set(next);
    manualIndex.set(null);
    focusInput(next.length);
  }

  function completeCandidate(candidate: PathCandidate) {
    applyCompletedPath(completeCandidatePath(candidate));
  }

  function goUpDirectory() {
    const up = upTarget();
    if (!up) return;
    const formatted = formatPathForStyle(up, parsedQuery().inputStyle, lookup.state().home);
    const next = formatted === "/" ? "/" : `${formatted.replace(/\/+$/, "")}/`;
    applyCompletedPath(next);
  }

  function choosePath(cwd: string) {
    const hostId = selectedHost();
    props.onChoose(cwd, hostId === "local" ? undefined : hostId);
  }

  function submitCurrent() {
    const items = candidates();
    const idx = activeIndex();
    const highlighted = idx >= 0 ? items[idx] : undefined;
    choosePath(resolveSubmittedPath(pathInput(), highlighted));
  }

  function moveSelection(delta: number) {
    const items = candidates();
    if (items.length === 0) return;
    const min = parsedQuery().hasTrailingSlash ? -1 : 0;
    const next = Math.max(min, Math.min(items.length - 1, activeIndex() + delta));
    manualIndex.set(next);
  }

  function handleTabComplete() {
    const items = candidates();
    if (items.length === 0) return;
    const idx = activeIndex();
    const target = idx >= 0 ? items[idx] : items[0];
    if (target) completeCandidate(target);
  }

  effect(() => {
    if (!props.open) return;
    const unbind = [
      keymap.bind("down", () => moveSelection(1), { when: "always", repeat: true }),
      keymap.bind("up", () => moveSelection(-1), { when: "always", repeat: true }),
      keymap.bind("tab", handleTabComplete, { when: "always" }),
    ];
    cleanup(() => { for (const remove of unbind) remove(); });
  });

  async function connectSelectedHost() {
    const hostId = selectedHost();
    if (hostId === "local" || connecting()) return;
    connecting.set(true);
    try {
      await Hosts.connect(hostId);
      props.onHostChanged?.();
      fetchHostWorkspace(hostId);
    } catch (err) {
      hostWorkspace.update((prev) => ({
        ...prev,
        error: errorMessage(err, `Could not connect to ${selectedHostLabel()}.`),
      }));
    } finally {
      connecting.set(false);
    }
  }

  const emptyHint = computed(() => {
    const state = lookup.state();
    if (state.loading) return "Matching folders…";
    if (isRemote() && !remoteConnected() && !hostWorkspace().loading) {
      return `Connect to enable live folder matching on ${selectedHostLabel()}, or enter a path directly.`;
    }
    if (state.unreadable) return `${state.unreadable} Press Return to open this path anyway.`;
    if (pathInput().trim()) return "No matching folders — press Return to open this path.";
    return "Enter a folder path to start a terminal there.";
  });

  return <AppDialog testID="new-group-path" open={props.open} label="New group" title="New group"
    frame="w-[480px]" dismiss={props.dismiss} closeLabel="Cancel new group">
    <If when={remoteHosts().length > 0}>
      <View class="gap-1.5">
        <Type role="caption">Host</Type>
        <View class="flex-row flex-wrap gap-1">
          <Button testID="group-host-local" selected={!isRemote()}
            onPress={() => selectHost("local")}
            class="h-(--height-control) flex-row items-center justify-center gap-1.5 rounded-(--radius-control) border border-border px-2.5 hover:bg-control-hover selected:bg-tab-selected focus-visible:ring-2 ring-sidebar-ring">
            <Icon name={LOCAL_HOST_ICON} size={12} color={token(!isRemote() ? "icon-active" : "icon")} />
            <Type role="caption" tone={!isRemote() ? "foreground" : "muted-foreground"}>This Mac</Type>
          </Button>
          <Each of={remoteHosts()}>{(host) => {
            const active = () => selectedHost() === host().id;
            return <Button testID={`group-host-${host().id}`} selected={active()}
              onPress={() => selectHost(host().id)}
              class="h-(--height-control) flex-row items-center justify-center gap-1.5 rounded-(--radius-control) border border-border px-2.5 hover:bg-control-hover selected:bg-tab-selected focus-visible:ring-2 ring-sidebar-ring">
              <Icon name={hostIconName(resolveHostIconId(host(), remoteHosts()))} size={12} color={token(active() ? "icon-active" : "icon")} />
              <Type role="caption" tone={active() ? "foreground" : "muted-foreground"}>{host().label}</Type>
            </Button>;
          }}</Each>
        </View>
      </View>
    </If>

    <View class="gap-1.5">
      <Type role="caption">Enter a folder path or pick a match. Tab completes folders; Return opens.</Type>
      <View class="h-(--height-input) flex-row items-center gap-1.5 rounded-(--radius-control) border border-sidebar-border bg-sidebar pl-2.5 pr-1">
        <Icon name="folder" size={13} color={token("icon")} />
        <Input ref={(node) => { inputRef = node; }}
          testID="group-path-input"
          accessibilityLabel="Folder path"
          value={pathInput()}
          placeholder="~/Projects/app"
          maxLength={512}
          autoFocus
          submitBehavior="submit"
          onChange={({ value }) => { pathInput.set(value); manualIndex.set(null); }}
          onSubmit={submitCurrent}
          class="h-full min-w-0 flex-1 bg-transparent text-(length:--text-body) text-foreground"
          style={{ fontFamily: monoFont() }} />
        <If when={pathInput().length > 0}>
          <Button testID="group-path-clear" accessibilityLabel="Clear path"
            tooltip={<Hint>Clear</Hint>}
            onPress={() => applyCompletedPath("")}
            class="h-6 w-6 shrink-0 items-center justify-center rounded-(--radius-control) hover:bg-control-hover focus-visible:ring-2 ring-sidebar-ring">
            <Icon name="close" size={11} color={token("icon")} />
          </Button>
        </If>
        <If when={upTarget() !== null}>
          <Button testID="group-path-up" accessibilityLabel="Parent folder"
            tooltip={<Hint>Parent folder</Hint>}
            onPress={goUpDirectory}
            class="h-6 shrink-0 items-center justify-center rounded-(--radius-control) border border-border px-1.5 hover:bg-control-hover focus-visible:ring-2 ring-sidebar-ring">
            <Type role="caption" family="mono" tone="foreground">..</Type>
          </Button>
        </If>
        <If when={lookup.state().liveAvailable}>
          <Button testID="group-path-hidden" accessibilityLabel="Show hidden folders"
            tooltip={<DetailHint
              title="Hidden folders"
              meta={showHidden() ? "Shown" : "Hidden"}
              metaDot={token(showHidden() ? "primary" : "muted-foreground")}
              metaDotHollow={!showHidden()}
              detail={showHidden() ? "Showing dotfiles and hidden folders." : "Dotfiles and hidden folders are hidden."}
            />}
            selected={showHidden()}
            onPress={() => { showHidden.set(!showHidden()); focusInput(); }}
            class="h-6 w-6 shrink-0 items-center justify-center rounded-(--radius-control) border hover:bg-control-hover focus-visible:ring-2 ring-sidebar-ring"
            classList={{
              "border-tab-selected-border bg-tab-selected": showHidden(),
              "border-transparent": !showHidden(),
            }}>
            <Icon name={showHidden() ? "eye" : "eyeOff"} size={13} color={token(showHidden() ? "primary" : "muted-foreground")} />
          </Button>
        </If>
      </View>

      <PathMatchList
        candidates={candidates()}
        activeIndex={activeIndex()}
        emptyHint={emptyHint()}
        onChoose={choosePath}
        onComplete={completeCandidate}
      />

      <If when={lookup.state().loading && candidates().length > 0}>
        <Type role="caption" tone="subtle-foreground">Updating folder matches…</Type>
      </If>
    </View>

    <If when={!props.preview && (isRemote() || hasExisting())}>
      <ExistingHostSection
        hostId={selectedHost()}
        hostLabel={selectedHostLabel()}
        isRemote={isRemote()}
        loading={hostWorkspace().loading}
        connected={remoteConnected()}
        connecting={connecting()}
        error={hostWorkspace().error}
        groups={daemonGroups()}
        ungroupedSessions={ungroupedSessions()}
        onConnect={() => { void connectSelectedHost(); }}
        onAttachGroup={props.onAttachGroup}
        onAttachSession={props.onAttachSession}
      />
    </If>

    <If when={!!props.error}>
      <Type role="caption" tone="destructive">{props.error}</Type>
    </If>

    <DialogActions>
      <Action onPress={props.dismiss}>Cancel</Action>
      <Action primary testID="group-path-create" onPress={submitCurrent}>Open group</Action>
    </DialogActions>
  </AppDialog>;
}
