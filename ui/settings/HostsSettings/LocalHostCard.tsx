import { signal, token, View } from "nsh";
import { Hosts, type HostStatusInfo } from "termlevel/native";
import { Action } from "../../shared/controls";
import { errorMessage } from "../../shared/format";
import { hostStatusIconColor, LOCAL_HOST_ICON, type HostVisualState } from "../../shared/host-icons";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";

export function LocalHostCard(props: {
  info: HostStatusInfo | undefined;
  preview: boolean;
  onRestarted?: () => void;
}) {
  const restarting = signal(false);
  const note = signal<{ ok: boolean; text: string } | null>(null);

  const connected = () => !props.preview && props.info?.state === "connected";
  const isStale = () => connected() && !!props.info?.daemonStale;
  const isError = () => !props.preview && !restarting() && props.info?.state === "error";

  const visualState = (): HostVisualState => props.preview
    ? "disconnected"
    : restarting() || props.info?.state === "connecting"
      ? "connecting"
      : isError()
        ? "error"
        : connected()
          ? "connected"
          : "disconnected";
  const iconColor = () => hostStatusIconColor(visualState());

  const statusPill = () => {
    if (props.preview) return { label: "Preview", tone: "muted-foreground" as const, dot: token("subtle-foreground") };
    if (restarting() || props.info?.state === "connecting") {
      return { label: "Restarting…", tone: "git-modified" as const, dot: token("git-modified") };
    }
    if (isStale()) return { label: "Update available", tone: "git-modified" as const, dot: token("git-modified") };
    if (isError()) return { label: "Error", tone: "destructive" as const, dot: token("destructive") };
    if (connected()) return { label: "Connected", tone: "git-added" as const, dot: token("notification-success") };
    return { label: "Disconnected", tone: "muted-foreground" as const, dot: token("subtle-foreground") };
  };

  const metadataParts = () => {
    const parts = ["Unix socket"];
    if (props.preview) {
      parts.push("Preview mode");
      return parts;
    }
    if (props.info?.daemonVersion) parts.push(`termleveld v${props.info.daemonVersion}`);
    if (props.info?.daemonPid != null) parts.push(`PID ${props.info.daemonPid}`);
    if (connected()) {
      const count = props.info?.sessionCount ?? 0;
      parts.push(count === 1 ? "1 session" : `${count} sessions`);
    }
    return parts;
  };

  async function restartLocal() {
    if (props.preview || restarting()) return;
    const fn = (Hosts as unknown as { restartLocal?: () => Promise<HostStatusInfo> }).restartLocal;
    if (typeof fn !== "function") return;
    restarting.set(true);
    note.set(null);
    try {
      await fn();
      props.onRestarted?.();
      note.set({ ok: true, text: "Local termleveld restarted." });
    } catch (error) {
      note.set({ ok: false, text: errorMessage(error, "Could not restart local termleveld.") });
    } finally {
      restarting.set(false);
    }
  }

  return <View testID="host-row-local" class="overflow-hidden rounded-(--radius-tab) border border-border bg-chrome">
    <View class="flex-row items-center justify-between gap-2 px-3 py-2.5">
      <View class="min-w-0 flex-1 flex-row items-center gap-2.5">
        <View class="h-8 w-8 shrink-0 items-center justify-center rounded-(--radius-control) border border-border bg-sidebar">
          <Icon name={LOCAL_HOST_ICON} size={15} color={iconColor()} />
        </View>
        <View class="min-w-0 flex-1 gap-0.5">
          <View class="flex-row items-center gap-1.5">
            <Type role="body" class="font-medium" lines={1}>This Mac</Type>
            <View class="h-4 shrink-0 items-center justify-center rounded-(--radius-control) border border-border bg-sidebar px-1.5">
              <Type role="caption" family="mono" tone="muted-foreground" lines={1}>local</Type>
            </View>
          </View>
          <Type role="caption" tone="muted-foreground" lines={1}>
            {metadataParts().join(" · ")}
          </Type>
        </View>
      </View>
      <View class="shrink-0 flex-row items-center gap-1.5">
        <View class="h-5 shrink-0 flex-row items-center gap-1 rounded-full border border-border bg-sidebar px-2">
          <View class="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: statusPill().dot }} />
          <Type role="caption" tone={statusPill().tone} class="font-medium" lines={1}>
            {statusPill().label}
          </Type>
        </View>
        <If when={isStale()}>
          <Action testID="host-restart-local" disabled={restarting()} onPress={() => { void restartLocal(); }}>
            {restarting() ? "Restarting…" : "Restart daemon"}
          </Action>
        </If>
      </View>
    </View>
    <If when={isStale()}>
      <View class="border-t border-sidebar-border/80 bg-sidebar/40 px-3 py-2">
        <Type testID="host-local-stale-note" role="caption" tone="muted-foreground">
          An older background termleveld is running. Restarting loads the latest binary and closes active local sessions.
        </Type>
      </View>
    </If>
    <If when={!!note()}>
      <View class="border-t border-sidebar-border/80 bg-sidebar/40 px-3 py-1.5">
        <Type role="caption" tone={note()!.ok ? "git-added" : "destructive"}>{note()!.text}</Type>
      </View>
    </If>
  </View>;
}
