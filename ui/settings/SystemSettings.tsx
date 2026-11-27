import { View, type Signal } from "nsh";
import { Action, SwitchRow } from "../shared/controls";
import { Type } from "../shared/type";

export interface SystemSettingsModel {
  showInMenuBar: Signal<boolean>;
  showSessionCountInMenuBar: Signal<boolean>;
  keepSessionsOnQuit: Signal<boolean>;
  launchAtLogin: Signal<boolean>;
  launchAtLoginStatus: Signal<string>;
  setLaunchAtLogin: (enabled: boolean) => void;
  closeAllSessions: () => void;
  quitForeground: () => void;
}

export function SystemSettings(props: {
  system: SystemSettingsModel;
  sessionCount: () => number;
  preview: boolean;
  dismiss: () => void;
}) {
  const { system } = props;
  const menuBarOn = () => system.showInMenuBar();

  return <View class="gap-4">
    <View class="gap-3">
      <Type role="label" tone="muted-foreground">Menu bar</Type>
      <SwitchRow
        label="Show in menu bar"
        detail="Show a Termlevel icon in the macOS menu bar while open to quickly jump to sessions, open new terminals, or manage background sessions."
        testID="setting-show-in-menu-bar"
        checked={system.showInMenuBar()}
        onChange={(checked) => system.showInMenuBar.set(checked)} />
      <SwitchRow
        label="Show session count in menu bar"
        detail="Display the number of active terminal sessions beside the menu bar icon."
        testID="setting-menu-bar-count"
        disabled={!menuBarOn()}
        checked={system.showSessionCountInMenuBar()}
        onChange={(checked) => system.showSessionCountInMenuBar.set(checked)} />
    </View>

    <View class="h-px bg-sidebar-border" />

    <View class="gap-3">
      <Type role="label" tone="muted-foreground">Session lifecycle &amp; startup</Type>
      <SwitchRow
        label="Keep sessions running after closing"
        detail="Closing the window or quitting (⌘Q) exits the foreground app while termleveld keeps terminal sessions alive in the background. Reopening Termlevel reattaches automatically."
        testID="setting-keep-sessions-on-quit"
        checked={system.keepSessionsOnQuit()}
        onChange={(checked) => system.keepSessionsOnQuit.set(checked)} />
      <SwitchRow
        label="Launch at login"
        detail="Start Termlevel automatically when you sign in to macOS."
        extra={<If when={system.launchAtLoginStatus() !== ""}>
          <Type role="caption" tone="destructive">{system.launchAtLoginStatus()}</Type>
        </If>}
        testID="setting-launch-at-login"
        checked={system.launchAtLogin()}
        onChange={system.setLaunchAtLogin} />
    </View>

    <View class="h-px bg-sidebar-border" />

    <View class="gap-2">
      <Type role="label" tone="muted-foreground">Session actions</Type>
      <Type role="caption">
        {props.sessionCount() === 0
          ? "No active terminal sessions."
          : `${props.sessionCount()} active terminal ${props.sessionCount() === 1 ? "session" : "sessions"} in this workspace.`}
      </Type>
      <View class="flex-row flex-wrap gap-2">
        <Action testID="action-quit-foreground" disabled={props.preview} onPress={() => {
          props.dismiss();
          system.quitForeground();
        }}>Quit foreground</Action>
        <Action destructive testID="action-close-all-sessions" disabled={props.sessionCount() === 0} onPress={() => {
          system.closeAllSessions();
        }}>Close all sessions</Action>
      </View>
    </View>
  </View>;
}
