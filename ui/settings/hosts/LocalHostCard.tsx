import { signal, token, View } from "nsh";
import { Hosts, type HostStatusInfo } from "termlevel/native";
import { Action } from "../../shared/controls";
import { errorMessage } from "../../shared/format";
import { LOCAL_HOST_ICON } from "../../shared/host-icons";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import { statusHeadline } from "./ssh-helpers";

export function LocalHostCard(props: {
  info: HostStatusInfo | undefined;
  preview: boolean;
  onRestarted?: () => void;
}) {
  const restarting = signal(false);
  const note = signal<{ ok: boolean; text: string } | null>(null);

  const status = () => statusHeadline(props.info, props.preview, restarting());
  const isStale = () => !props.preview && props.info?.state === "connected" && !!props.info?.daemonStale;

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

  return <View testID="host-row-local" class="gap-1.5 rounded-(--radius-tab) bg-chrome px-3 py-2.5">
    <View class="flex-row items-center justify-between gap-2">
      <View class="flex-row items-center gap-2">
        <Icon name={LOCAL_HOST_ICON} size={14}
          color={token(props.preview ? "subtle-foreground" : isStale() ? "git-modified" : "notification-success")} />
        <Type role="body" class="font-medium">This Mac</Type>
      </View>
      <View class="flex-row items-center gap-2">
        <If when={isStale()}>
          <Action testID="host-restart-local" disabled={restarting()} onPress={() => { void restartLocal(); }}>
            {restarting() ? "Restarting…" : "Restart daemon"}
          </Action>
        </If>
        <Type role="mono" tone="muted-foreground">local</Type>
      </View>
    </View>
    <Type role="caption" tone={status().tone}>{status().text}</Type>
    <If when={isStale()}>
      <Type testID="host-local-stale-note" role="caption" tone="muted-foreground">
        An older background termleveld is running. Restarting loads the latest binary and closes active local sessions.
      </Type>
    </If>
    <If when={!!note()}>
      <Type role="caption" tone={note()!.ok ? "git-added" : "destructive"}>{note()!.text}</Type>
    </If>
  </View>;
}
