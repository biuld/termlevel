import { Clipboard, signal, View } from "nsh";
import { Action } from "../../shared/controls";
import { Type } from "../../shared/type";
import { formatKnownHostsResetCommand, formatSshCopyIdCommand } from "./ssh-helpers";

/**
 * Structured SSH / remote-daemon diagnostic block with one-click recovery
 * actions and expandable raw stderr details.
 */
export function HostErrorCard(props: {
  testID?: string;
  target: string;
  port: number | null;
  code: string | null | undefined;
  summary: string;
  detail: string | null | undefined;
  localIrohId?: string | null;
  onRetry?: () => void;
  onEditPath?: () => void;
}) {
  const showDetails = signal(false);
  const copied = signal<string | null>(null);

  function copyCommand(label: string, text: string) {
    void Clipboard.writeText(text).then(() => {
      copied.set(label);
      setTimeout(() => {
        if (copied() === label) copied.set(null);
      }, 2000);
    });
  }

  const hasExtraDetail = () => !!props.detail && props.detail.trim() !== props.summary.trim();

  return <View testID={props.testID} class="gap-1.5 rounded-(--radius-tab) border border-border bg-sidebar px-2.5 py-2">
    <Type role="caption" tone="destructive">{props.summary}</Type>
    <View class="flex-row flex-wrap items-center gap-1.5">
      <If when={!!props.onRetry}>
        <Action onPress={() => props.onRetry?.()}>Retry</Action>
      </If>
      <If when={props.code === "auth_failed"}>
        <Action onPress={() => copyCommand("ssh-copy-id", formatSshCopyIdCommand(props.target, props.port))}>
          {copied() === "ssh-copy-id" ? "Copied ssh-copy-id" : "Copy ssh-copy-id"}
        </Action>
      </If>
      <If when={props.code === "host_key_changed"}>
        <Action onPress={() => copyCommand("known-hosts", formatKnownHostsResetCommand(props.target, props.port))}>
          {copied() === "known-hosts" ? "Copied command" : "Copy ssh-keygen -R"}
        </Action>
      </If>
      <If when={props.code === "peer_unauthorized" && !!props.localIrohId}>
        <Action onPress={() => copyCommand("iroh-allow", `termleveld iroh allow ${props.localIrohId!}`)}>
          {copied() === "iroh-allow" ? "Copied allow command" : "Copy allow command"}
        </Action>
      </If>
      <If when={props.code === "daemon_not_found" && !!props.onEditPath}>
        <Action onPress={() => props.onEditPath?.()}>Set binary path</Action>
      </If>
      <If when={hasExtraDetail()}>
        <Action onPress={() => showDetails.update((v) => !v)}>
          {showDetails() ? "Hide details" : "Details"}
        </Action>
      </If>
    </View>
    <If when={showDetails() && hasExtraDetail()}>
      <View class="gap-1 rounded-(--radius-control) bg-chrome px-2 py-1.5">
        <Type role="mono" tone="muted-foreground">{props.detail!}</Type>
        <View class="flex-row justify-end">
          <Action onPress={() => copyCommand("detail", props.detail!)}>
            {copied() === "detail" ? "Copied" : "Copy log"}
          </Action>
        </View>
      </View>
    </If>
  </View>;
}
