import { computed, effect, Scroll, signal, Text, token, untracked, View } from "nsh";
import { Button, Input } from "nsh/base";
import { Hosts, Sessions } from "termlevel/native";
import { Action, AppDialog, DialogActions, fieldClass } from "../shared/controls";
import { errorMessage } from "../shared/format";
import { monoFont } from "../shared/fonts";
import { hostIconName, LOCAL_HOST_ICON, resolveHostIconId } from "../shared/host-icons";
import { Icon } from "../shared/icons";
import { groupColor } from "../shared/theme";
import { Type } from "../shared/type";
import type { RemoteHostConfig } from "../state";
import { RemoteFolderBrowser, type RemoteBrowserTransport } from "./RemoteFolderBrowser";
import type { DaemonGroupMeta, SessionListItem } from "./state";
import { normalizeGroupColor } from "./state/daemon-sync";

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

/** Picks the host and folder a new group starts in, or attaches an existing daemon group/session. */
export function GroupPathDialog(props: {
  open: boolean;
  preview?: boolean;
  paths: string[];
  hosts?: RemoteHostConfig[];
  openTabIds?: string[];
  openGroups?: Array<{ hostId: string; daemonGroupId: string }>;
  error: string;
  dismiss: () => void;
  onChoose: (cwd: string, hostId?: string) => void;
  onAttachGroup?: (hostId: string, group: DaemonGroupMeta, sessions: SessionListItem[]) => void;
  onAttachSession?: (session: SessionListItem) => void;
  onHostChanged?: () => void;
  onBrowse: () => void;
  remoteFilesFor?: (hostId: string) => RemoteBrowserTransport;
}) {
  const selectedHost = signal<string>("local");
  const remotePath = signal("~");
  const browsingRemote = signal(false);
  const hostWorkspace = signal<HostWorkspaceState>(EMPTY_WORKSPACE);
  const connecting = signal(false);
  let requestSeq = 0;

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
      selectedHost.set("local");
      remotePath.set("~");
      browsingRemote.set(false);
      connecting.set(false);
    }
  });

  effect(() => {
    const open = props.open;
    const hostId = selectedHost();
    browsingRemote.set(false);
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

  const submitRemote = () => {
    const cwd = remotePath().trim() || "~";
    props.onChoose(cwd, selectedHost());
  };

  return <AppDialog testID="new-group-path" open={props.open} label="New group" title="New group"
    frame="w-[460px]" dismiss={props.dismiss} closeLabel="Cancel new group">
    <If when={remoteHosts().length > 0}>
      <View class="gap-1.5">
        <Type role="caption">Host</Type>
        <View class="flex-row flex-wrap gap-1">
          <Button testID="group-host-local" selected={!isRemote()}
            onPress={() => selectedHost.set("local")}
            class="h-(--height-control) flex-row items-center justify-center gap-1.5 rounded-(--radius-control) border border-border px-2.5 hover:bg-control-hover selected:bg-tab-selected focus-visible:ring-2 ring-sidebar-ring">
            <Icon name={LOCAL_HOST_ICON} size={12} color={token(!isRemote() ? "icon-active" : "icon")} />
            <Type role="caption" tone={!isRemote() ? "foreground" : "muted-foreground"}>This Mac</Type>
          </Button>
          <Each of={remoteHosts()}>{(host) => {
            const active = () => selectedHost() === host().id;
            return <Button testID={`group-host-${host().id}`} selected={active()}
              onPress={() => selectedHost.set(host().id)}
              class="h-(--height-control) flex-row items-center justify-center gap-1.5 rounded-(--radius-control) border border-border px-2.5 hover:bg-control-hover selected:bg-tab-selected focus-visible:ring-2 ring-sidebar-ring">
              <Icon name={hostIconName(resolveHostIconId(host(), remoteHosts()))} size={12} color={token(active() ? "icon-active" : "icon")} />
              <Type role="caption" tone={active() ? "foreground" : "muted-foreground"}>{host().label}</Type>
            </Button>;
          }}</Each>
        </View>
      </View>
    </If>

    <If when={!isRemote()}>
      <Type role="caption">Choose the folder this group starts in. A terminal opens there after you choose.</Type>
      <View class="gap-0.5">
        <Each of={props.paths}>{(cwd, index) =>
          <Button testID={`group-path-${index()}`} accessibilityLabel={cwd()} onPress={() => props.onChoose(cwd())}
            class="h-(--height-tab) items-start justify-center rounded-(--radius-tab) px-2 hover:bg-tab-hover focus-visible:ring-2 ring-sidebar-ring">
            <Text class="text-(length:--text-body) text-foreground" style={{ fontFamily: monoFont(), numberOfLines: 1 }}>{cwd()}</Text>
          </Button>
        }</Each>
      </View>
    </If>

    <If when={isRemote()}>
      <View class="gap-1.5">
        <Type role="caption">Enter or browse the remote folder path on this SSH host. A remote terminal, Files, Git, and Search open there.</Type>
        <View class="flex-row items-center gap-1.5">
          <Input testID="group-remote-path" accessibilityLabel="Remote folder path"
            value={remotePath()} placeholder="~/Projects/app" maxLength={512}
            onChange={({ value }) => remotePath.set(value)}
            onSubmit={submitRemote}
            class={`${fieldClass} min-w-0 flex-1`} style={{ fontFamily: monoFont() }} />
          <If when={!props.preview && hostWorkspace().connected}>
            <Button testID="group-remote-browse" selected={browsingRemote()}
              onPress={() => browsingRemote.set(!browsingRemote())}
              class="h-(--height-control) shrink-0 items-center justify-center rounded-(--radius-control) border border-border px-2.5 hover:bg-control-hover selected:bg-tab-selected focus-visible:ring-2 ring-sidebar-ring">
              <Type role="caption" tone="foreground">{browsingRemote() ? "Hide" : "Browse…"}</Type>
            </Button>
          </If>
        </View>
        <If when={browsingRemote() && !props.preview && hostWorkspace().connected}>
          <RemoteFolderBrowser
            hostId={selectedHost()}
            initialPath={remotePath()}
            transport={props.remoteFilesFor?.(selectedHost())}
            onSelect={(path) => remotePath.set(path)}
            onClose={() => browsingRemote.set(false)}
          />
        </If>
      </View>
    </If>

    <If when={!props.preview && (isRemote() || hasExisting())}>
      <View testID="group-existing-section" class="gap-1.5 border-t border-border pt-2.5">
        <Type role="caption" tone="muted-foreground">
          {isRemote() ? `Existing on ${selectedHostLabel()}` : "Detached on This Mac"}
        </Type>

        <If when={hostWorkspace().loading}>
          <Type role="caption" tone="subtle-foreground">Loading groups and sessions…</Type>
        </If>

        <If when={!hostWorkspace().loading && isRemote() && !hostWorkspace().connected}>
          <View class="flex-row items-center justify-between gap-2 rounded-(--radius-control) border border-border px-2.5 py-2">
            <Type role="caption" tone="muted-foreground" class="min-w-0 flex-1">
              Connect to browse existing groups and sessions on {selectedHostLabel()}.
            </Type>
            <Button testID="group-remote-connect" disabled={connecting()}
              onPress={() => { void connectSelectedHost(); }}
              class="h-(--height-control) shrink-0 items-center justify-center rounded-(--radius-control) border border-border px-2.5 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring">
              <Type role="caption" tone="foreground">{connecting() ? "Connecting…" : "Connect"}</Type>
            </Button>
          </View>
        </If>

        <If when={!hostWorkspace().loading && hostWorkspace().connected && !hasExisting() && isRemote()}>
          <Type role="caption" tone="subtle-foreground">No existing groups or unattached sessions on this host.</Type>
        </If>

        <If when={!hostWorkspace().loading && hostWorkspace().connected && hasExisting()}>
          <Scroll class="max-h-[200px]" scrollbar={false}>
            <View class="gap-1">
              <Each of={daemonGroups()} key={(entry) => entry.group.id}>{(entry) => {
                const actionText = () => entry().alreadyOpen && entry().unattachedCount === 0
                  ? "Open"
                  : entry().alreadyOpen
                    ? `Attach (+${entry().unattachedCount})`
                    : "Attach";
                const countText = () => entry().members.length === 1
                  ? "1 session"
                  : `${entry().members.length} sessions`;
                return <View testID={`remote-group-${entry().group.id}`}
                  class="flex-row items-center gap-2 rounded-(--radius-control) border border-border/70 px-2.5 py-1.5">
                  <View class="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: groupColor(normalizeGroupColor(entry().group.color)) }} />
                  <View class="min-w-0 flex-1">
                    <Type role="body" tone="foreground" lines={1} class="font-medium">{entry().group.title}</Type>
                    <Type role="caption" family="mono" tone="muted-foreground" lines={1}>{entry().group.cwd}</Type>
                  </View>
                  <Type role="caption" tone="subtle-foreground" class="shrink-0 tabular-nums">{countText()}</Type>
                  <Button testID={`attach-remote-group-${entry().group.id}`}
                    onPress={() => props.onAttachGroup?.(selectedHost(), entry().group, entry().members)}
                    class="h-6 shrink-0 items-center justify-center rounded-(--radius-control) border border-border px-2 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring">
                    <Type role="caption" tone="foreground">{actionText()}</Type>
                  </Button>
                </View>;
              }}</Each>

              <If when={ungroupedSessions().length > 0}>
                <View class="mt-1 gap-1">
                  <Type role="caption" tone="subtle-foreground">Ungrouped sessions</Type>
                  <Each of={ungroupedSessions()} key={(item) => item.id}>{(session) =>
                    <View testID={`remote-session-${session().id}`}
                      class="flex-row items-center gap-2 rounded-(--radius-control) border border-border/70 px-2.5 py-1.5">
                      <Icon name="terminal" size={13} color={token("icon")} />
                      <View class="min-w-0 flex-1">
                        <Type role="body" tone="foreground" lines={1}>{session().title || "Terminal"}</Type>
                        <Type role="caption" family="mono" tone="muted-foreground" lines={1}>
                          {session().currentCwd ?? session().cwd}
                        </Type>
                      </View>
                      <Button testID={`attach-remote-session-${session().id}`}
                        onPress={() => props.onAttachSession?.(session())}
                        class="h-6 shrink-0 items-center justify-center rounded-(--radius-control) border border-border px-2 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring">
                        <Type role="caption" tone="foreground">Attach</Type>
                      </Button>
                    </View>
                  }</Each>
                </View>
              </If>
            </View>
          </Scroll>
        </If>

        <If when={!!hostWorkspace().error}>
          <Type role="caption" tone="destructive">{hostWorkspace().error}</Type>
        </If>
      </View>
    </If>

    <If when={!!props.error}>
      <Type role="caption" tone="destructive">{props.error}</Type>
    </If>

    <DialogActions>
      <Action onPress={props.dismiss}>Cancel</Action>
      <If when={!isRemote()}>
        <Action testID="group-path-browse" onPress={props.onBrowse}>Choose another folder…</Action>
      </If>
      <If when={isRemote()}>
        <Action primary testID="group-remote-create" onPress={submitRemote}>Open remote group</Action>
      </If>
    </DialogActions>
  </AppDialog>;
}
