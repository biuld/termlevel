import { effect, signal, View } from "nsh";
import { Input } from "nsh/base";
import type { SshAuthPrompt } from "termlevel/native";
import { Action, AppDialog, DialogActions, fieldClass } from "../shared/controls";
import { Type } from "../shared/type";

function dialogTitle(prompt: SshAuthPrompt | null): string {
  if (!prompt) return "SSH Authentication";
  switch (prompt.kind) {
    case "host_key":
      return "Verify Host Identity";
    case "passphrase":
      return "Unlock SSH Key";
    case "confirm":
      return `Confirm · ${prompt.hostLabel}`;
    case "info":
      return `SSH Notice · ${prompt.hostLabel}`;
    case "password":
      return `Authenticate to ${prompt.hostLabel}`;
    default:
      return `Authentication Required · ${prompt.hostLabel}`;
  }
}

function dialogDescription(prompt: SshAuthPrompt | null): string | undefined {
  if (!prompt) return undefined;
  switch (prompt.kind) {
    case "host_key":
      return `First time connecting to ${prompt.hostLabel} (${prompt.target}). Verify the server fingerprint before trusting it.`;
    case "passphrase":
      return prompt.keyPath
        ? `Enter the passphrase for ${prompt.keyPath}.`
        : `Enter the SSH key passphrase for ${prompt.target}.`;
    case "password":
      return `Enter password for ${prompt.target}.`;
    case "confirm":
    case "info":
      return undefined;
    default:
      return `${prompt.hostLabel} (${prompt.target})`;
  }
}

function shouldMaskInput(prompt: SshAuthPrompt): boolean {
  if (prompt.kind === "password" || prompt.kind === "passphrase") return true;
  return /pass|secret|pin/i.test(prompt.prompt);
}

/**
 * Global native modal dialog bridging OpenSSH `SSH_ASKPASS` prompts
 * (first-time host key verification, passwords, key passphrases, and 2FA).
 */
export function SshAuthDialog(props: {
  prompt: SshAuthPrompt | null;
  onRespond: (id: string, accepted: boolean, response: string | null) => void;
}) {
  const answer = signal("");
  let lastPromptId = "";

  effect(() => {
    const id = props.prompt?.id ?? "";
    if (id !== lastPromptId) {
      lastPromptId = id;
      answer.set("");
    }
  });

  function cancel() {
    const current = props.prompt;
    if (!current) return;
    answer.set("");
    props.onRespond(current.id, false, null);
  }

  function confirmYes() {
    const current = props.prompt;
    if (!current) return;
    answer.set("");
    props.onRespond(current.id, true, current.kind === "info" ? "" : "yes");
  }

  function submitSecret() {
    const current = props.prompt;
    if (!current) return;
    const value = answer();
    answer.set("");
    props.onRespond(current.id, true, value);
  }

  const kind = () => props.prompt?.kind ?? "password";
  const needsTextInput = () => {
    const k = kind();
    return k === "password" || k === "passphrase" || k === "generic";
  };

  return <AppDialog
    testID="ssh-auth-dialog"
    open={props.prompt !== null}
    role={kind() === "host_key" ? "alertdialog" : "dialog"}
    label={dialogTitle(props.prompt)}
    title={dialogTitle(props.prompt)}
    description={dialogDescription(props.prompt)}
    frame="w-[420px]"
    dismiss={cancel}
  >
    <If when={props.prompt !== null && kind() === "host_key"}>
      <View testID="ssh-auth-hostkey-card" class="gap-1.5 rounded-(--radius-tab) border border-border bg-chrome px-3 py-2.5">
        <If when={!!props.prompt?.fingerprint}>
          <View class="flex-row items-center justify-between gap-2">
            <Type role="caption" tone="muted-foreground">Key fingerprint</Type>
            <If when={!!props.prompt?.keyType}>
              <Type role="mono" tone="muted-foreground">{props.prompt!.keyType!}</Type>
            </If>
          </View>
          <Type testID="ssh-auth-fingerprint" role="mono" tone="foreground">{props.prompt!.fingerprint!}</Type>
        </If>
        <If when={!props.prompt?.fingerprint}>
          <Type role="mono" tone="foreground">{props.prompt?.prompt ?? ""}</Type>
        </If>
      </View>
      <Type role="caption" tone="muted-foreground">
        Trusting this host adds its key to ~/.ssh/known_hosts so future connections verify its identity automatically.
      </Type>
      <DialogActions>
        <Action testID="ssh-auth-cancel" onPress={cancel}>Cancel</Action>
        <Action primary testID="ssh-auth-confirm" onPress={confirmYes}>Trust & Continue</Action>
      </DialogActions>
    </If>

    <If when={props.prompt !== null && (kind() === "confirm" || kind() === "info")}>
      <View class="rounded-(--radius-tab) border border-border bg-chrome px-3 py-2.5">
        <Type role="body" tone="foreground">{props.prompt?.prompt ?? ""}</Type>
      </View>
      <DialogActions>
        <If when={kind() === "confirm"}>
          <Action testID="ssh-auth-cancel" onPress={cancel}>Cancel</Action>
        </If>
        <Action primary testID="ssh-auth-confirm" onPress={confirmYes}>
          {kind() === "info" ? "OK" : "Continue"}
        </Action>
      </DialogActions>
    </If>

    <If when={props.prompt !== null && needsTextInput()}>
      <If when={kind() === "generic" && !!props.prompt?.prompt}>
        <Type role="caption" tone="foreground">{props.prompt!.prompt}</Type>
      </If>
      <If when={(props.prompt?.attempt ?? 1) > 1}>
        <Type testID="ssh-auth-retry-note" role="caption" tone="destructive">
          Previous attempt failed. Please try again.
        </Type>
      </If>
      <Input
        testID="ssh-auth-input"
        accessibilityLabel={kind() === "passphrase" ? "SSH key passphrase" : kind() === "password" ? "SSH password" : "Authentication response"}
        masked={props.prompt ? shouldMaskInput(props.prompt) : true}
        value={answer()}
        onChange={({ value }) => answer.set(value)}
        onSubmit={submitSecret}
        autoFocus
        autoCorrect={false}
        autoCapitalize="none"
        placeholder={kind() === "passphrase" ? "Passphrase" : kind() === "password" ? "Password" : "Response"}
        class={fieldClass}
      />
      <If when={kind() === "password"}>
        <Type role="caption" tone="muted-foreground">
          Passwords are sent directly to ssh and never saved. Set up an SSH key (ssh-copy-id) for automatic login.
        </Type>
      </If>
      <DialogActions>
        <Action testID="ssh-auth-cancel" onPress={cancel}>Cancel</Action>
        <Action primary testID="ssh-auth-submit" onPress={submitSecret}>Authenticate</Action>
      </DialogActions>
    </If>
  </AppDialog>;
}
