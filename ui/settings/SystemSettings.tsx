import { View, type Signal } from "nsh";
import { SwitchRow } from "../shared/controls";
import { Type } from "../shared/type";

export interface SystemSettingsModel {
  showInMenuBar: Signal<boolean>;
  showSessionCountInMenuBar: Signal<boolean>;
  keepSessionsOnQuit: Signal<boolean>;
  hideFromScreenCapture: Signal<boolean>;
  launchAtLogin: Signal<boolean>;
  launchAtLoginStatus: Signal<string>;
  setLaunchAtLogin: (enabled: boolean) => void;
}

export function SystemSettings(props: {
  system: SystemSettingsModel;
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
        label="Keep sessions running after quitting"
        detail="Closing the window hides it while Termlevel stays in the menu bar. Quitting (⌘Q) exits Termlevel while the built-in termleveld keeps local sessions alive in the background so reopening Termlevel reattaches automatically. Remote host sessions always remain running on their hosts."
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

    <View class="gap-3">
      <Type role="label" tone="muted-foreground">Privacy</Type>
      <SwitchRow
        label="Hide window from screen capture"
        detail="Keep Termlevel out of screenshots, screen recordings, and screen sharing."
        testID="setting-hide-from-screen-capture"
        checked={system.hideFromScreenCapture()}
        onChange={(checked) => system.hideFromScreenCapture.set(checked)} />
    </View>
  </View>;
}
