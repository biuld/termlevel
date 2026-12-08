import { Clipboard, signal, token, View, type Signal } from "nsh";
import { Button, Input } from "nsh/base";
import { Action, fieldClass, Hint, SwitchRow } from "../../shared/controls";
import { hostIconPalette, type HostIconId } from "../../shared/host-icons";
import { Icon } from "../../shared/icons";
import { Type } from "../../shared/type";
import { HostErrorCard } from "./HostErrorCard";
import { parseRemoteHostInput } from "./helpers";

export interface HostProbeFailure {
  code: string | null;
  summary: string;
  detail: string | null;
}

export function HostForm(props: {
  mode: string | "new";
  preview: boolean;
  showAdvanced: Signal<boolean>;
  draftLabel: Signal<string>;
  draftTarget: Signal<string>;
  draftRelayUrl: Signal<string>;
  draftIcon: Signal<HostIconId>;
  draftAutoConnect: Signal<boolean>;
  localClientId: Signal<string | null>;
  formError: Signal<string>;
  formProbeFailure: Signal<HostProbeFailure | null>;
  formNotice: Signal<string>;
  testing: Signal<boolean>;
  onTest: () => void;
  onCancel: () => void;
  onSave: () => void;
  onSaveAndConnect: () => void;
}) {
  const copiedClientId = signal(false);
  const parsedTicket = () => {
    const parsed = parseRemoteHostInput(props.draftTarget());
    return !parsed.error && parsed.fromTicket ? parsed : null;
  };

  function copyClientId() {
    const id = props.localClientId();
    if (!id) return;
    void Clipboard.writeText(id).then(() => {
      copiedClientId.set(true);
      setTimeout(() => copiedClientId.set(false), 2000);
    });
  }

  return <View testID="host-form" class="gap-2.5 rounded-(--radius-tab) border border-border bg-chrome p-3">
    <Type role="body" class="font-medium">
      {props.mode === "new" ? "Add remote host" : "Edit remote host"}
    </Type>

    <View class="gap-1">
      <Type role="caption">Pairing ticket or Host ID</Type>
      <Input testID="host-target-input" accessibilityLabel="Pairing ticket or Host ID" value={props.draftTarget()}
        placeholder="Paste termlevel:v1:… ticket or 64-character Host ID" maxLength={2200}
        onChange={({ value }) => {
          props.draftTarget.set(value);
          props.formError.set("");
          props.formProbeFailure.set(null);
          props.formNotice.set("");
          const parsed = parseRemoteHostInput(value);
          if (!parsed.error && parsed.fromTicket) {
            if (!props.draftLabel().trim() && parsed.label) props.draftLabel.set(parsed.label);
            if (!props.draftRelayUrl().trim() && parsed.relayUrl) props.draftRelayUrl.set(parsed.relayUrl);
          }
        }}
        class={fieldClass} />
      <If when={!!parsedTicket()}>
        <Type testID="host-ticket-badge" role="caption" tone="git-added">
          {parsedTicket()!.pairToken
            ? `Pairing ticket detected${parsedTicket()!.directAddrs.length > 0 ? " (direct + relay)" : ""}${parsedTicket()!.relayUrl ? " · custom relay" : ""}. Ready to connect.`
            : `Host ticket detected${parsedTicket()!.directAddrs.length > 0 ? " (direct + relay)" : ""}.`}
        </Type>
      </If>
      <If when={!parsedTicket()}>
        <Hint>
          On the remote machine, run termleveld service install (or termleveld service pair) and paste the printed ticket here.
        </Hint>
      </If>
    </View>

    <View class="gap-1">
      <Type role="caption">Label</Type>
      <Input testID="host-label-input" accessibilityLabel="Host label" value={props.draftLabel()}
        placeholder="Linux Box (auto-filled from ticket if left blank)" maxLength={80}
        onChange={({ value }) => {
          props.draftLabel.set(value);
          props.formError.set("");
        }}
        class={fieldClass} />
    </View>

    <If when={!!props.localClientId()}>
      <View class="gap-1 rounded-(--radius-control) border border-border bg-sidebar px-2.5 py-1.5">
        <View class="flex-row items-center justify-between gap-2">
          <Type role="caption" tone="muted-foreground">This Mac's Client ID</Type>
          <Action testID="copy-client-id" onPress={copyClientId}>
            {copiedClientId() ? "Copied" : "Copy ID"}
          </Action>
        </View>
        <Type role="mono" tone="muted-foreground" lines={1}>{props.localClientId()!}</Type>
      </View>
    </If>

    <View class="gap-1">
      <Type role="caption">Icon</Type>
      <View testID="host-icon-picker" class="flex-row flex-wrap items-center gap-1.5">
        <Each of={hostIconPalette}>{(entry) => {
          const item = entry();
          const selected = () => props.draftIcon() === item.id;
          return <Button
            testID={`host-icon-${item.id}`}
            accessibilityLabel={`Host icon ${item.label}`}
            selected={selected()}
            onPress={() => props.draftIcon.set(item.id)}
            class="h-7 w-7 items-center justify-center rounded-(--radius-control) border border-border bg-sidebar hover:bg-tab-hover selected:border-primary selected:bg-tab-selected focus-visible:ring-2 ring-sidebar-ring"
          >
            <Icon name={item.icon} size={14} color={token(selected() ? "primary" : "foreground")} />
          </Button>;
        }}</Each>
      </View>
    </View>

    <SwitchRow
      testID="host-auto-connect"
      label="Auto-connect on startup"
      detail="Connect to this host automatically when Termlevel launches."
      checked={props.draftAutoConnect()}
      onChange={(checked) => props.draftAutoConnect.set(checked)}
    />

    <View class="flex-row items-center justify-between">
      <Button
        testID="host-advanced-toggle"
        onPress={() => props.showAdvanced.update((v) => !v)}
        class="flex-row items-center gap-1 rounded-(--radius-control) px-1 py-0.5 hover:bg-tab-hover focus-visible:ring-2 ring-sidebar-ring"
      >
        <Icon name={props.showAdvanced() ? "down" : "chevron"} size={12} color={token("muted-foreground")} />
        <Type role="caption" tone="muted-foreground">Advanced</Type>
      </Button>
      <If when={!props.showAdvanced() && !!props.draftRelayUrl().trim()}>
        <Type role="caption" tone="muted-foreground">Custom relay set</Type>
      </If>
    </View>

    <If when={props.showAdvanced()}>
      <View testID="host-advanced-fields" class="gap-2 rounded-(--radius-control) border border-border bg-sidebar p-2.5">
        <View class="gap-1">
          <Type role="caption">Custom relay URL (optional)</Type>
          <Input testID="host-relay-input" accessibilityLabel="Custom relay URL" value={props.draftRelayUrl()}
            placeholder="https://relay.example.com (blank = default)" maxLength={256}
            onChange={({ value }) => {
              props.draftRelayUrl.set(value);
              props.formError.set("");
              props.formProbeFailure.set(null);
            }}
            class={fieldClass} />
          <Hint>
            Leave blank for direct LAN/P2P connections with automatic public relay fallback, or set your own relay URL.
          </Hint>
        </View>
      </View>
    </If>

    <If when={!!props.formError()}>
      <Type testID="host-form-error" role="caption" tone="destructive">{props.formError()}</Type>
    </If>
    <If when={!!props.formProbeFailure()}>
      <HostErrorCard
        testID="host-form-probe-error"
        code={props.formProbeFailure()!.code}
        summary={props.formProbeFailure()!.summary}
        detail={props.formProbeFailure()!.detail}
        localClientId={props.localClientId()}
        onRetry={props.onTest}
      />
    </If>
    <If when={!!props.formNotice()}>
      <Type testID="host-form-notice" role="caption" tone="git-added">{props.formNotice()}</Type>
    </If>

    <View class="flex-row items-center justify-between gap-2 pt-1">
      <Action testID="host-test" disabled={props.testing() || props.preview} onPress={props.onTest}>
        {props.testing() ? "Testing…" : "Test connection"}
      </Action>
      <View class="flex-row items-center gap-2">
        <Action testID="host-cancel" onPress={props.onCancel}>Cancel</Action>
        <Action testID="host-save" onPress={props.onSave}>Save</Action>
        <If when={!props.preview}>
          <Action testID="host-save-connect" primary disabled={props.testing()} onPress={props.onSaveAndConnect}>
            Save & Connect
          </Action>
        </If>
      </View>
    </View>
  </View>;
}
