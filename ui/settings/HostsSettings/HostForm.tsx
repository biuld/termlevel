import { Clipboard, signal, token, View, type Signal } from "nsh";
import { Button, Input } from "nsh/base";
import type { SshConfigEntry } from "termlevel/native";
import { Action, fieldClass, Hint, SwitchRow } from "../../shared/controls";
import { hostIconPalette, type HostIconId } from "../../shared/host-icons";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { RemoteHostKind } from "../../state";
import { HostErrorCard } from "./HostErrorCard";
import { parseIrohInput } from "./iroh-helpers";

export interface HostProbeFailure {
  target: string;
  port: number | null;
  code: string | null;
  summary: string;
  detail: string | null;
}

export function HostForm(props: {
  mode: string | "new";
  preview: boolean;
  showAdvanced: Signal<boolean>;
  draftKind: Signal<RemoteHostKind>;
  draftLabel: Signal<string>;
  draftTarget: Signal<string>;
  draftRelayUrl: Signal<string>;
  draftIcon: Signal<HostIconId>;
  draftAutoConnect: Signal<boolean>;
  draftPort: Signal<string>;
  draftBin: Signal<string>;
  draftSocket: Signal<string>;
  localIrohId: Signal<string | null>;
  formError: Signal<string>;
  formProbeFailure: Signal<HostProbeFailure | null>;
  formNotice: Signal<string>;
  testing: Signal<boolean>;
  configSuggestions: () => SshConfigEntry[];
  onSelectKind: (kind: RemoteHostKind) => void;
  onApplyConfig: (entry: SshConfigEntry) => void;
  onTest: () => void;
  onCancel: () => void;
  onSave: () => void;
  onSaveAndConnect: () => void;
}) {
  const copiedClientId = signal(false);
  const isIroh = () => props.draftKind() === "iroh";
  const parsedTicket = () => {
    if (!isIroh()) return null;
    const parsed = parseIrohInput(props.draftTarget());
    return !parsed.error && parsed.fromTicket ? parsed : null;
  };

  function copyClientId() {
    const id = props.localIrohId();
    if (!id) return;
    void Clipboard.writeText(id).then(() => {
      copiedClientId.set(true);
      setTimeout(() => copiedClientId.set(false), 2000);
    });
  }

  return <View testID="host-form" class="gap-2.5 rounded-(--radius-tab) border border-border bg-chrome p-3">
    <View class="flex-row items-center justify-between gap-2">
      <Type role="body" class="font-medium">
        {props.mode === "new"
          ? (isIroh() ? "New Iroh P2P host" : "New SSH host")
          : (isIroh() ? "Edit Iroh P2P host" : "Edit SSH host")}
      </Type>
      <If when={props.mode === "new"}>
        <View class="flex-row items-center gap-1 rounded-(--radius-control) border border-border bg-sidebar p-0.5">
          <Button
            testID="host-kind-ssh"
            selected={!isIroh()}
            onPress={() => props.onSelectKind("ssh")}
            class="rounded-(--radius-control) px-2 py-0.5 hover:bg-tab-hover selected:bg-tab-selected focus-visible:ring-2 ring-sidebar-ring"
          >
            <Type role="caption" tone={!isIroh() ? "foreground" : "muted-foreground"}>SSH</Type>
          </Button>
          <Button
            testID="host-kind-iroh"
            selected={isIroh()}
            onPress={() => props.onSelectKind("iroh")}
            class="rounded-(--radius-control) px-2 py-0.5 hover:bg-tab-hover selected:bg-tab-selected focus-visible:ring-2 ring-sidebar-ring"
          >
            <Type role="caption" tone={isIroh() ? "foreground" : "muted-foreground"}>Iroh (P2P)</Type>
          </Button>
        </View>
      </If>
    </View>

    <If when={!isIroh() && props.mode === "new" && props.configSuggestions().length > 0}>
      <View testID="ssh-config-suggestions" class="gap-1.5">
        <Type role="caption" tone="muted-foreground">From ~/.ssh/config</Type>
        <View class="flex-row flex-wrap gap-1.5">
          <Each of={props.configSuggestions()}>{(entry) => {
            const cfg = entry();
            const subtitle = cfg.user && cfg.hostname
              ? `${cfg.user}@${cfg.hostname}`
              : cfg.hostname ?? cfg.user ?? "";
            return <Button
              testID={`ssh-config-pick-${cfg.alias}`}
              onPress={() => props.onApplyConfig(cfg)}
              class="flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-sidebar px-2 py-1 hover:bg-tab-hover focus-visible:ring-2 ring-sidebar-ring"
            >
              <Type role="mono" tone="foreground">{cfg.alias}</Type>
              <If when={!!subtitle}>
                <Type role="caption" tone="muted-foreground">{subtitle}</Type>
              </If>
            </Button>;
          }}</Each>
        </View>
      </View>
    </If>

    <If when={!isIroh()}>
      <View class="gap-1">
        <Type role="caption">SSH host or command</Type>
        <Input testID="host-target-input" accessibilityLabel="SSH destination" value={props.draftTarget()}
          placeholder="alice@macbookpro.lan, ssh-alias, or ssh user@host" maxLength={256}
          autoCorrect={false} autoCapitalize="none"
          onChange={({ value }) => props.draftTarget.set(value)} class={fieldClass} />
      </View>
    </If>

    <If when={isIroh()}>
      <View class="gap-1">
        <Type role="caption">Pairing ticket or Server Endpoint ID</Type>
        <Input testID="host-target-input" accessibilityLabel="Iroh pairing ticket or Endpoint ID"
          value={props.draftTarget()}
          placeholder="termlevel-iroh:v1:… or 64-char server Endpoint ID" maxLength={2048}
          autoCorrect={false} autoCapitalize="none"
          onChange={({ value }) => props.draftTarget.set(value)} class={fieldClass} />
        <Type role="caption" tone="muted-foreground">
          Run `termleveld daemon --iroh` and `termleveld iroh pair` on the remote host to get a single-use pairing ticket.
        </Type>
      </View>
      <If when={parsedTicket() !== null}>
        <View testID="host-iroh-ticket-badge" class="rounded-(--radius-control) border border-border bg-sidebar px-2.5 py-1.5">
          <Type role="caption" tone="git-added">
            {parsedTicket()!.pairToken
              ? `Pairing ticket detected · server ${parsedTicket()!.endpointId.slice(0, 12)}…${parsedTicket()!.directAddrs.length > 0 ? " (direct + relay)" : ""} · authorizes this Mac on connect`
              : `Iroh ticket detected · server ${parsedTicket()!.endpointId.slice(0, 12)}…`}
          </Type>
        </View>
      </If>
      <If when={!!props.localIrohId()}>
        <View class="flex-row items-center justify-between gap-2 rounded-(--radius-control) border border-border bg-sidebar px-2.5 py-1.5">
          <View class="min-w-0 flex-1 gap-0.5">
            <Type role="caption" tone="muted-foreground">This Mac&apos;s Iroh Client ID (for manual allowlist)</Type>
            <Type role="mono" tone="foreground" lines={1}>{props.localIrohId()!}</Type>
          </View>
          <Action testID="host-iroh-client-id-copy" onPress={copyClientId}>
            {copiedClientId() ? "Copied" : "Copy ID"}
          </Action>
        </View>
      </If>
    </If>

    <View class="gap-1">
      <Type role="caption">Display name (optional)</Type>
      <Input testID="host-label-input" accessibilityLabel="Host display name" value={props.draftLabel()}
        placeholder={isIroh() ? "Linux Server" : "MacBook Pro"} maxLength={80}
        onChange={({ value }) => props.draftLabel.set(value)} class={fieldClass} />
    </View>
    <View class="gap-1.5" role="group" accessibilityLabel="Host icon">
      <Type role="caption">Icon</Type>
      <View class="flex-row flex-wrap gap-1.5">
        <Each of={hostIconPalette}>{(entry) => {
          const selected = () => props.draftIcon() === entry().id;
          return <Button
            testID={`host-icon-${entry().id}`}
            accessibilityLabel={`${entry().label} icon`}
            tooltip={<Hint>{entry().label}</Hint>}
            selected={selected()}
            onPress={() => props.draftIcon.set(entry().id)}
            class="h-7 w-7 items-center justify-center rounded-(--radius-control) border border-border bg-sidebar hover:bg-control-hover selected:border-ring selected:bg-tab-selected focus-visible:ring-2 ring-sidebar-ring"
          >
            <Icon name={entry().icon} size={14} color={token(selected() ? "icon-active" : "icon")} />
          </Button>;
        }}</Each>
      </View>
    </View>

    <SwitchRow
      label="Auto-connect on startup"
      detail="Connect automatically in the background when Termlevel launches."
      testID="host-auto-connect"
      checked={props.draftAutoConnect()}
      onChange={(checked) => props.draftAutoConnect.set(checked)} />

    <View class="flex-row items-center">
      <Button
        testID="host-advanced-toggle"
        onPress={() => props.showAdvanced.update((v) => !v)}
        class="rounded-(--radius-control) px-1.5 py-0.5 hover:bg-tab-hover focus-visible:ring-2 ring-sidebar-ring"
      >
        <Type role="caption" tone="muted-foreground">
          {props.showAdvanced()
            ? "▾ Advanced options"
            : isIroh()
              ? "▸ Advanced options (custom relay URL)"
              : "▸ Advanced options (port, remote binary, socket)"}
        </Type>
      </Button>
    </View>

    <If when={props.showAdvanced() && !isIroh()}>
      <View testID="host-advanced-fields" class="gap-2.5 rounded-(--radius-control) border border-border bg-sidebar p-2.5">
        <View class="flex-row gap-2">
          <View class="w-24 gap-1">
            <Type role="caption">Port</Type>
            <Input testID="host-port-input" accessibilityLabel="SSH port" value={props.draftPort()}
              placeholder="22" maxLength={5}
              onChange={({ value }) => props.draftPort.set(value)} class={fieldClass} />
          </View>
          <View class="min-w-0 flex-1 gap-1">
            <Type role="caption">Remote termleveld or Termlevel.app path</Type>
            <Input testID="host-bin-input" accessibilityLabel="Remote termleveld binary path" value={props.draftBin()}
              placeholder="Auto-detect (Termlevel.app or PATH)" maxLength={512}
              autoCorrect={false} autoCapitalize="none"
              onChange={({ value }) => props.draftBin.set(value)} class={fieldClass} />
          </View>
        </View>
        <Type role="caption" tone="muted-foreground">
          Leave blank to auto-detect Termlevel.app (/Applications or ~/Applications), PATH, Homebrew, ~/.local/bin, and ~/.cargo/bin.
        </Type>
        <View class="gap-1">
          <Type role="caption">Remote socket path (optional)</Type>
          <Input testID="host-socket-input" accessibilityLabel="Remote daemon socket path" value={props.draftSocket()}
            placeholder="Default daemon socket" maxLength={512}
            autoCorrect={false} autoCapitalize="none"
            onChange={({ value }) => props.draftSocket.set(value)} class={fieldClass} />
        </View>
      </View>
    </If>

    <If when={props.showAdvanced() && isIroh()}>
      <View testID="host-advanced-fields" class="gap-2 rounded-(--radius-control) border border-border bg-sidebar p-2.5">
        <View class="gap-1">
          <Type role="caption">Custom relay URL (optional)</Type>
          <Input testID="host-relay-input" accessibilityLabel="Custom Iroh relay URL" value={props.draftRelayUrl()}
            placeholder="Default (iroh n0 public relays)" maxLength={256}
            autoCorrect={false} autoCapitalize="none"
            onChange={({ value }) => props.draftRelayUrl.set(value)} class={fieldClass} />
        </View>
        <Type role="caption" tone="muted-foreground">
          Leave blank to use official iroh n0 relays, or enter your self-hosted iroh-relay URL (e.g. https://relay.example.com).
        </Type>
      </View>
    </If>

    <If when={!!props.formError()}>
      <Type testID="host-form-error" role="caption" tone="destructive">{props.formError()}</Type>
    </If>
    <If when={props.formProbeFailure() !== null}>
      <HostErrorCard
        testID="host-form-error"
        target={props.formProbeFailure()!.target}
        port={props.formProbeFailure()!.port}
        code={props.formProbeFailure()!.code}
        summary={props.formProbeFailure()!.summary}
        detail={props.formProbeFailure()!.detail}
        localIrohId={props.localIrohId()}
        onRetry={props.onTest}
        onEditPath={!isIroh() ? () => props.showAdvanced.set(true) : undefined}
      />
    </If>
    <If when={!!props.formNotice()}>
      <Type testID="host-form-notice" role="caption" tone="git-added">{props.formNotice()}</Type>
    </If>
    <View class="flex-row items-center justify-end gap-2 pt-1">
      <If when={!props.preview}>
        <Action testID="host-test" disabled={props.testing()} onPress={props.onTest}>
          {props.testing() ? "Testing…" : "Test"}
        </Action>
      </If>
      <Action testID="host-cancel" onPress={props.onCancel}>Cancel</Action>
      <If when={props.preview}>
        <Action primary testID="host-save" onPress={props.onSave}>Save host</Action>
      </If>
      <If when={!props.preview}>
        <Action testID="host-save" onPress={props.onSave}>Save</Action>
        <Action primary testID="host-save-connect" onPress={props.onSaveAndConnect}>Save & Connect</Action>
      </If>
    </View>
  </View>;
}
