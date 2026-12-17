import { Scroll, token, View } from "nsh";
import { Button } from "nsh/base";
import { Icon } from "../../shared/icons";
import { groupColor } from "../../shared/theme";
import { Type } from "../../shared/type";
import type { DaemonGroupMeta, SessionListItem } from "../state";
import { normalizeGroupColor } from "../state";

export interface DaemonGroupEntry {
  group: DaemonGroupMeta;
  members: SessionListItem[];
  unattachedCount: number;
  alreadyOpen: boolean;
}

/** Existing daemon groups and unattached sessions on the selected host. */
export function ExistingHostSection(props: {
  hostId: string;
  hostLabel: string;
  isRemote: boolean;
  loading: boolean;
  connected: boolean;
  connecting: boolean;
  error: string | null;
  groups: readonly DaemonGroupEntry[];
  ungroupedSessions: readonly SessionListItem[];
  onConnect: () => void;
  onAttachGroup?: (hostId: string, group: DaemonGroupMeta, sessions: SessionListItem[]) => void;
  onAttachSession?: (session: SessionListItem) => void;
}) {
  const hasExisting = () => props.groups.length > 0 || props.ungroupedSessions.length > 0;

  return <View testID="group-existing-section" class="gap-1.5 border-t border-border pt-2.5">
    <Type role="caption" tone="muted-foreground">
      {props.isRemote ? `Existing on ${props.hostLabel}` : "Detached on This Mac"}
    </Type>

    <If when={props.loading}>
      <Type role="caption" tone="subtle-foreground">Loading groups and sessions…</Type>
    </If>

    <If when={!props.loading && props.isRemote && !props.connected}>
      <View class="flex-row items-center justify-between gap-2 rounded-(--radius-control) border border-border px-2.5 py-2">
        <Type role="caption" tone="muted-foreground" class="min-w-0 flex-1">
          Connect to match folders and browse existing groups on {props.hostLabel}.
        </Type>
        <Button testID="group-remote-connect" disabled={props.connecting}
          onPress={props.onConnect}
          class="h-(--height-control) shrink-0 items-center justify-center rounded-(--radius-control) border border-border px-2.5 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring">
          <Type role="caption" tone="foreground">{props.connecting ? "Connecting…" : "Connect"}</Type>
        </Button>
      </View>
    </If>

    <If when={!props.loading && props.connected && !hasExisting() && props.isRemote}>
      <Type role="caption" tone="subtle-foreground">No existing groups or unattached sessions on this host.</Type>
    </If>

    <If when={!props.loading && props.connected && hasExisting()}>
      <Scroll class="max-h-[156px]" scrollbar={false} fadingEdgeLength={12}>
        <View class="gap-1">
          <Each of={[...props.groups]} key={(entry) => entry.group.id}>{(entry) => {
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
                onPress={() => props.onAttachGroup?.(props.hostId, entry().group, entry().members)}
                class="h-6 shrink-0 items-center justify-center rounded-(--radius-control) border border-border px-2 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring">
                <Type role="caption" tone="foreground">{actionText()}</Type>
              </Button>
            </View>;
          }}</Each>

          <If when={props.ungroupedSessions.length > 0}>
            <View class="mt-1 gap-1">
              <Type role="caption" tone="subtle-foreground">Ungrouped sessions</Type>
              <Each of={[...props.ungroupedSessions]} key={(item) => item.id}>{(session) =>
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

    <If when={!!props.error}>
      <Type role="caption" tone="destructive">{props.error}</Type>
    </If>
  </View>;
}
