import { signal, token, View } from "nsh";
import { Button, Input } from "nsh/base";
import { fieldClass, IconButton, SegmentedControl, SwitchRow } from "../shared/controls";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";
import {
  isValidEnvVarName,
  MAX_SESSION_ENV_VARS,
  parseShellArgs,
  type NewTabDirectory,
  type SessionEnvVar,
  type SettingsStore,
} from "../state";

const directoryOptions: readonly {
  value: NewTabDirectory;
  label: string;
  testID: string;
  accessibilityLabel: string;
}[] = [
  { value: "inherit", label: "Active terminal", testID: "new-tab-dir-inherit", accessibilityLabel: "Reuse active terminal directory" },
  { value: "home", label: "Home (~)", testID: "new-tab-dir-home", accessibilityLabel: "Start in home directory" },
  { value: "custom", label: "Custom", testID: "new-tab-dir-custom", accessibilityLabel: "Start in custom directory" },
];

interface EnvRow {
  id: number;
  name: string;
  value: string;
}

/** Settings section for configuring new shells and terminal sessions. */
export function SessionSettings(props: { settings: SettingsStore }) {
  const s = props.settings;
  let nextRowId = 1;
  const rows = signal<EnvRow[]>(
    s.sessionEnv().map((entry) => ({ id: nextRowId++, name: entry.name, value: entry.value })),
  );

  const syncRows = (next: EnvRow[]) => {
    rows.set(next);
    s.sessionEnv.set(next.map(({ name, value }) => ({ name, value })));
  };

  const argsError = () => {
    const raw = s.defaultShellArgs().trim();
    if (!raw) return null;
    return parseShellArgs(raw).error;
  };

  const updateEnv = (id: number, patch: Partial<SessionEnvVar>) => {
    syncRows(rows().map((row) => row.id === id ? { ...row, ...patch } : row));
  };
  const addEnv = () => {
    const current = rows();
    if (current.length >= MAX_SESSION_ENV_VARS) return;
    syncRows([...current, { id: nextRowId++, name: "", value: "" }]);
  };
  const removeEnv = (id: number) => {
    syncRows(rows().filter((row) => row.id !== id));
  };
  const invalidEnvRows = () => rows().flatMap((item, index) => {
    const name = item.name.trim();
    if (!name) return [];
    return isValidEnvVarName(name) ? [] : [index + 1];
  });

  return <View class="gap-3">
    <View class="gap-1">
      <Type role="label" tone="muted-foreground">NEW SESSIONS</Type>
      <Type role="caption">Applied when opening new terminals. Existing sessions keep their current process and environment.</Type>
    </View>

    <View class="gap-1.5">
      <Type role="body">Default shell</Type>
      <Input
        testID="session-default-shell"
        accessibilityLabel="Default shell path"
        value={s.defaultShell()}
        onChange={({ value }) => s.defaultShell.set(value)}
        placeholder="System default ($SHELL)"
        maxLength={512}
        class={fieldClass}
      />
      <Type role="caption">Leave empty to use your login shell. Applies to local sessions; remote hosts use their own default shell.</Type>
    </View>

    <View class="gap-1.5">
      <Type role="body">Shell arguments</Type>
      <Input
        testID="session-shell-args"
        accessibilityLabel="Default shell arguments"
        value={s.defaultShellArgs()}
        onChange={({ value }) => s.defaultShellArgs.set(value)}
        placeholder="For example: --no-rcs"
        maxLength={1024}
        class={fieldClass}
      />
      <If when={argsError() !== null}>
        <Type testID="session-shell-args-error" role="caption" tone="destructive">{argsError()!}</Type>
      </If>
      <If when={argsError() === null}>
        <Type role="caption">Optional extra arguments for local shells, split with POSIX quoting without invoking a shell.</Type>
      </If>
    </View>

    <SwitchRow
      label="Login shell"
      detail="Start interactive shells as login shells (-l) so login profiles are sourced. Turn off for faster non-login startup."
      testID="session-login-shell"
      checked={s.loginShell()}
      onChange={(checked) => s.loginShell.set(checked)}
    />

    <View class="gap-1.5">
      <Type role="body">Starting directory</Type>
      <Type role="caption">Applies to ungrouped terminals. Terminals opened inside a group always use the group's directory.</Type>
      <SegmentedControl
        options={directoryOptions}
        value={s.newTabDirectory()}
        onChange={(mode) => s.newTabDirectory.set(mode)}
      />
      <If when={s.newTabDirectory() === "custom"}>
        <View class="gap-1 pt-1">
          <Input
            testID="session-default-cwd"
            accessibilityLabel="Custom starting directory"
            value={s.defaultWorkingDirectory()}
            onChange={({ value }) => s.defaultWorkingDirectory.set(value)}
            placeholder="~"
            maxLength={512}
            class={fieldClass}
          />
          <Type role="caption">Used for new ungrouped local terminals; remote hosts fall back to ~.</Type>
        </View>
      </If>
    </View>

    <View class="gap-2">
      <View class="gap-1">
        <Type role="body">Environment variables</Type>
        <Type role="caption">Passed to new local and remote sessions on startup. Valid names use letters, digits and underscores.</Type>
        <If when={invalidEnvRows().length > 0}>
          <Type testID="session-env-error" role="caption" tone="destructive">
            Invalid variable name in row {invalidEnvRows().join(", ")}. Invalid entries are ignored.
          </Type>
        </If>
      </View>
      <View class="gap-1.5">
        <Each of={rows()} key={(row) => String(row.id)}>{(entry, index) =>
          <View class="flex-row items-center gap-1.5">
            <Input
              testID={`session-env-name-${index()}`}
              accessibilityLabel={`Environment variable name ${index() + 1}`}
              value={entry().name}
              onChange={({ value }) => updateEnv(entry().id, { name: value })}
              placeholder="NAME"
              maxLength={128}
              class={`${fieldClass} w-[148px]`}
            />
            <Input
              testID={`session-env-value-${index()}`}
              accessibilityLabel={`Environment variable value ${index() + 1}`}
              value={entry().value}
              onChange={({ value }) => updateEnv(entry().id, { value })}
              placeholder="Value"
              maxLength={2048}
              class={`${fieldClass} min-w-0 flex-1`}
            />
            <IconButton
              icon="close"
              label="Remove environment variable"
              testID={`session-env-remove-${index()}`}
              onPress={() => removeEnv(entry().id)}
            />
          </View>
        }</Each>
        <If when={rows().length === 0}>
          <Type role="caption" tone="muted-foreground">No custom environment variables configured.</Type>
        </If>
        <View class="flex-row">
          <If when={rows().length < MAX_SESSION_ENV_VARS}>
            <Button
              testID="session-env-add"
              accessibilityLabel="Add environment variable"
              onPress={addEnv}
              class="h-(--height-action) flex-row items-center gap-1.5 rounded-(--radius-control) px-2 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring"
            >
              <Icon name="plus" size={13} color={token("icon")} />
              <Type role="label">Add variable</Type>
            </Button>
          </If>
        </View>
      </View>
    </View>
  </View>;
}
