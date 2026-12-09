import { effect, signal, token, View } from "nsh";
import { Input } from "nsh/base";
import { Action, fieldClass } from "../shared/controls";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";

/**
 * Full-surface card or non-destructive top banner for shell start and
 * configuration failures, offering an explicit in-place retry without silently
 * spawning a replacement session.
 */
export function SessionFailureOverlay(props: {
  mode: "card" | "banner";
  cwd: string;
  error: string;
  onRetry: (overrides?: { cwd?: string; shell?: string }) => void | Promise<unknown>;
  onClose: () => void;
}) {
  const cwdDraft = signal(props.cwd || "~");
  const shellDraft = signal("");
  const composing = signal(false);
  const retrying = signal(false);

  effect(() => {
    cwdDraft.set(props.cwd || "~");
  });

  const isDirError = () =>
    props.error.includes("Cannot open directory") || props.error.includes("Not a directory");

  const runRetry = (overrides?: { cwd?: string; shell?: string }) => {
    if (retrying()) return;
    retrying.set(true);
    void Promise.resolve(props.onRetry(overrides)).finally(() => {
      retrying.set(false);
    });
  };

  const submitRetry = () => {
    if (composing() || retrying()) return;
    const nextCwd = cwdDraft().trim() || "~";
    const nextShell = shellDraft().trim();
    runRetry({
      cwd: nextCwd,
      ...(nextShell ? { shell: nextShell } : { shell: "" }),
    });
  };

  if (props.mode === "banner") {
    return <View
      testID="session-error-banner"
      class="absolute left-2 right-2 top-2 flex-row items-center justify-between gap-2 rounded-(--radius-control) border border-border bg-popover px-3 py-1.5"
      style={{ zIndex: 15, boxShadow: [{ x: 0, y: 4, blur: 16, color: token("panel-shadow") }] }}
    >
      <View class="min-w-0 flex-1 flex-row items-center gap-2">
        <Icon name="alert" size={13} color={token("destructive")} />
        <Type role="caption" tone="destructive" lines={1} class="min-w-0 flex-1">
          {`Terminal error · ${props.error}`}
        </Type>
      </View>
      <View class="flex-row items-center gap-1.5">
        <Action primary disabled={retrying()} testID="session-retry-submit" onPress={() => runRetry()}>
          {retrying() ? "Retrying…" : "Retry"}
        </Action>
        <Action testID="session-retry-close" onPress={props.onClose}>
          Close
        </Action>
      </View>
    </View>;
  }

  return <View
    testID="session-error-card"
    class="flex-1 items-center justify-center gap-3 bg-terminal-background px-6"
  >
    <View class="h-10 w-10 items-center justify-center rounded-(--radius-panel) border border-border bg-muted">
      <Icon name="alert" size={18} color={token("destructive")} />
    </View>
    <Type role="heading">Terminal could not start</Type>
    <Type testID="session-error-message" role="body" tone="destructive" class="max-w-[440px] text-center" lines={4}>
      {props.error}
    </Type>
    <View class="w-full max-w-[420px] gap-2 pt-1">
      <View class="gap-1">
        <View class="flex-row items-center justify-between">
          <Type role="caption" tone="muted-foreground">Working directory</Type>
          <If when={isDirError() && cwdDraft().trim() !== "~"}>
            <Action testID="session-retry-use-home" onPress={() => { cwdDraft.set("~"); }}>
              Use ~
            </Action>
          </If>
        </View>
        <Input
          testID="session-retry-cwd"
          value={cwdDraft()}
          placeholder="~"
          onCompositionChange={({ composing: c }) => composing.set(c)}
          onChange={({ value }) => cwdDraft.set(value)}
          onSubmit={submitRetry}
          class={fieldClass}
        />
      </View>
      <View class="gap-1">
        <Type role="caption" tone="muted-foreground">Shell (optional)</Type>
        <Input
          testID="session-retry-shell"
          value={shellDraft()}
          placeholder="Default login shell"
          onCompositionChange={({ composing: c }) => composing.set(c)}
          onChange={({ value }) => shellDraft.set(value)}
          onSubmit={submitRetry}
          class={fieldClass}
        />
      </View>
    </View>
    <View class="flex-row items-center gap-2 pt-1">
      <Action primary disabled={retrying()} testID="session-retry-submit" onPress={submitRetry}>
        {retrying() ? "Retrying…" : "Retry"}
      </Action>
      <Action testID="session-retry-close" onPress={props.onClose}>
        Close
      </Action>
    </View>
  </View>;
}
