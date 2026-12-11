import { keymap, Scroll, setColorScheme, signal, Text, token, View, type ScrollRef, type Signal } from "nsh";
import { Button, Radio, RadioGroup, Tab, Tabs } from "nsh/base";
import { AppDialog, createScrollTooltipHandler, dismissTooltipsOnScroll, SegmentedControl, SwitchRow } from "../shared/controls";
import { applyFonts, interfaceFont, interfaceFonts, monoFont, monoFonts } from "../shared/fonts";
import { Type } from "../shared/type";
import { WorkingIndicator, type WorkingIndicatorKind } from "../shared/WorkingIndicator";
import { EditorSettings } from "./EditorSettings";
import { HostsSettings } from "./HostsSettings";
import { LinksSettings } from "./LinksSettings";
import { PetSettings } from "./PetSettings";
import { SessionSettings } from "./SessionSettings";
import { SystemSettings, type SystemSettingsModel } from "./SystemSettings";

import type { Appearance, SettingsStore, SidebarPosition, TabDropAction, TerminalCursorStyle, TerminalIdentity, WindowTranslucency } from "../state";

const pages = [
  { id: "appearance", label: "Appearance" },
  { id: "terminal", label: "Terminal" },
  { id: "editor", label: "Editor" },
  { id: "links", label: "Links" },
  { id: "hosts", label: "Hosts" },
  { id: "system", label: "System" },
  { id: "shortcuts", label: "Shortcuts" },
  { id: "about", label: "About" },
] as const;

export type SettingsPage = typeof pages[number]["id"];

const appearanceOptions: readonly { value: Appearance; label: string; testID: string; accessibilityLabel: string }[] = [
  { value: "system", label: "System", testID: "appearance-system", accessibilityLabel: "system appearance" },
  { value: "light", label: "Light", testID: "appearance-light", accessibilityLabel: "light appearance" },
  { value: "dark", label: "Dark", testID: "appearance-dark", accessibilityLabel: "dark appearance" },
];

const sidebarPositionOptions: readonly { value: SidebarPosition; label: string; testID: string; accessibilityLabel: string }[] = [
  { value: "left", label: "Left", testID: "sidebar-position-left", accessibilityLabel: "Show sidebar on the left" },
  { value: "right", label: "Right", testID: "sidebar-position-right", accessibilityLabel: "Show sidebar on the right" },
];

const translucencyOptions: readonly { value: WindowTranslucency; label: string; testID: string; accessibilityLabel: string }[] = [
  { value: "off", label: "Off", testID: "translucency-off", accessibilityLabel: "Opaque window background" },
  { value: "low", label: "Low", testID: "translucency-low", accessibilityLabel: "Low window translucency" },
  { value: "medium", label: "Medium", testID: "translucency-medium", accessibilityLabel: "Medium window translucency" },
  { value: "high", label: "High", testID: "translucency-high", accessibilityLabel: "High window translucency" },
];

const tabDropOptions: readonly { value: TabDropAction; label: string; testID: string; accessibilityLabel: string }[] = [
  { value: "group", label: "Group", testID: "tab-drop-group", accessibilityLabel: "Group terminals" },
  { value: "split", label: "Split pane", testID: "tab-drop-split", accessibilityLabel: "Split terminals" },
];

const terminalIdentityOptions: readonly { value: TerminalIdentity; label: string; testID: string; accessibilityLabel: string }[] = [
  { value: "termlevel", label: "Termlevel (default)", testID: "terminal-identity-termlevel", accessibilityLabel: "Termlevel default identity" },
  { value: "ghostty", label: "Ghostty compatibility", testID: "terminal-identity-ghostty", accessibilityLabel: "Ghostty compatibility identity" },
];

const cursorStyleOptions: readonly { value: TerminalCursorStyle; label: string; testID: string; accessibilityLabel: string }[] = [
  { value: "block", label: "Block", testID: "cursor-style-block", accessibilityLabel: "Block cursor style" },
  { value: "hollow", label: "Hollow", testID: "cursor-style-hollow", accessibilityLabel: "Hollow block cursor style" },
  { value: "underline", label: "Underline", testID: "cursor-style-underline", accessibilityLabel: "Underline cursor style" },
  { value: "bar", label: "Bar", testID: "cursor-style-bar", accessibilityLabel: "Bar cursor style" },
];

const workingIndicators: { id: WorkingIndicatorKind; label: string; detail: string }[] = [
  { id: "bars", label: "Equalizer", detail: "Three bars" },
  { id: "vinyl", label: "Vinyl", detail: "Record" },
  { id: "wave", label: "Wave", detail: "Three dots" },
  { id: "beat", label: "Beat", detail: "Pulse ring" },
];

const shortcuts: { label: string; keys?: string; literal?: string }[] = [
  { label: "New terminal", keys: "mod+t" },
  { label: "Refresh workspace", keys: "mod+r" },
  { label: "Close terminal or editor tab", keys: "mod+w" },
  { label: "Toggle Editor / terminal", keys: "mod+shift+e" },
  { label: "Save file", keys: "mod+s" },
  { label: "Toggle file tree", keys: "mod+\\" },
  { label: "Find and replace in file", keys: "mod+alt+f" },
  { label: "Go to line", keys: "ctrl+g" },
  { label: "Go to symbol in file (editor)", keys: "mod+shift+o" },
  { label: "Go to definition (editor)", literal: "⌘Click / F12" },
  { label: "Navigate back / forward (editor)", literal: "⌃− / ⌃⇧−" },
  { label: "Next / previous Git change (editor)", literal: "⌥F5 / ⇧⌥F5" },
  { label: "Zoom editor font in / out / reset", literal: "⌘+ / ⌘− / ⌘0" },
  { label: "Previous editor tab", keys: "mod+shift+[" },
  { label: "Next editor tab", keys: "mod+shift+]" },
  { label: "Reopen closed editor tab", keys: "mod+shift+t" },
  { label: "Toggle document preview", keys: "mod+shift+v" },
  { label: "Split right", keys: "mod+d" },
  { label: "Split down", keys: "mod+shift+d" },
  { label: "Focus pane (use any arrow)", keys: "mod+alt+right" },
  { label: "Swap pane (use any arrow)", keys: "mod+alt+shift+right" },
  { label: "Maximize / restore pane", keys: "mod+shift+enter" },
  { label: "New group", keys: "mod+shift+g" },
  { label: "Find terminal", keys: "mod+k" },
  { label: "Find in terminal or file", keys: "mod+f" },
  { label: "Search everywhere", literal: "Double Shift" },
  { label: "Open link under pointer", keys: "mod+shift+o" },
  { label: "Toggle sidebar", keys: "mod+b" },
  { label: "Next terminal", keys: "ctrl+tab" },
  { label: "Previous terminal", keys: "ctrl+shift+tab" },
  { label: "Switch to terminal 1", keys: "mod+1" },
  { label: "Settings", keys: "mod+," },
  { label: "Quit and close all sessions", keys: "mod+alt+q" },
] as const;

/** Settings uses the window floor, with the section list beside one inset pane. */
export function SettingsDialog(props: {
  open: boolean;
  page?: Signal<SettingsPage>;
  dismiss: () => void;
  settings: SettingsStore;
  clipboardRead: Signal<boolean>;
  version: string;
  preview: boolean;
  systemNotificationStatus: Signal<string>;
  setSystemNotifications: (on: boolean) => void;
  system: SystemSettingsModel;
  scrollbackMin: number;
  scrollbackMax: number;
  scrollbackStep: number;
  usedHostIds?: () => ReadonlySet<string>;
  hostRefreshTick?: () => number;
  onHostChanged?: () => void;
  onDisconnectHost?: (hostId: string) => void;
  onRemoveHostWorkspace?: (hostId: string) => void;
  activeForwardsForHost?: (hostId: string) => number;
  onPortForwards?: (hostId: string) => void;
  onPetsChanged?: () => void;
}) {
  const s = props.settings;
  const page = props.page ?? signal<SettingsPage>("appearance");
  const content = signal<ScrollRef | null>(null);
  const lineHeight = () => s.fontSize() + token("line-gap-terminal");
  return <AppDialog testID="settings-dialog" open={props.open} label="Settings" title="Settings"
    frame="w-[760px]" dismiss={props.dismiss} closeLabel="Close settings" padded={false}>
    <View class="h-[480px] flex-row gap-2 px-2 pb-2">
      <Tabs class="w-[148px] flex-col gap-0.5 py-1" accessibilityLabel="Settings sections">
        <Each of={pages}>{(item) =>
          <Tab
            testID={`settings-${item().id}`}
            selected={page() === item().id}
            accessibilityLabel={`${item().label} settings`}
            onPress={() => { if (page() !== item().id) { page.set(item().id); content()?.scrollTo({ y: 0, animated: false }); } }}
            class="group h-(--height-tab) flex-row items-center rounded-(--radius-tab) px-2.5 hover:bg-tab-hover focus-visible:ring-2 ring-sidebar-ring selected:bg-tab-selected"
          >
            <Text class="font-medium" style={{
              fontSize: token("text-body"),
              lineHeight: token("leading-body"),
              color: token(page() === item().id ? "tab-selected-foreground" : "sidebar-foreground"),
            }}>{item().label}</Text>
          </Tab>
        }</Each>
      </Tabs>
      <Scroll ref={(ref) => content.set(ref)} testID="settings-content" class="min-h-0 min-w-0 flex-1 rounded-(--radius-panel) bg-sidebar" scrollbar={true}
        onWheel={dismissTooltipsOnScroll} onScroll={createScrollTooltipHandler()}>
        <View class="gap-4 p-3">
          <If when={page() === "appearance"}>
            <View class="gap-2">
              <Type role="body">Color theme</Type>
              <SegmentedControl options={appearanceOptions} value={s.appearance()}
                onChange={(mode) => { s.appearance.set(mode); setColorScheme(mode); }} />
              <Type role="caption">Applies immediately. Open terminals stay mounted.</Type>
            </View>
            <View class="gap-2">
              <Type role="body">Sidebar position</Type>
              <SegmentedControl options={sidebarPositionOptions} value={s.sidebarPosition()}
                onChange={(side) => s.sidebarPosition.set(side)} />
            </View>
            <View class="gap-2">
              <Type role="body">Window translucency</Type>
              <SegmentedControl options={translucencyOptions} value={s.windowTranslucency()}
                onChange={(level) => s.windowTranslucency.set(level)} />
              <Type role="caption">How much of the desktop shows through the frosted window behind the panels. Panels stay opaque. macOS only.</Type>
            </View>
            <View class="gap-3">
              <View class="gap-1">
                <Type role="body">Working indicator</Type>
                <Type role="caption">Shown whenever a program reports working, including while a progress line is visible. The preview uses the default color; in the sidebar it follows the tab's group color. Reduce Motion shows a still version.</Type>
                <RadioGroup axis="vertical" class="gap-0.5" accessibilityLabel="Working indicator">
                  <Each of={workingIndicators}>{(item) =>
                    <Radio testID={`working-indicator-${item().id}`}
                      accessibilityLabel={`${item().label} working indicator`}
                      checked={s.workingIndicator() === item().id}
                      onChange={({ checked }) => { if (checked) s.workingIndicator.set(item().id); }}
                      class="group h-(--height-tab) flex-row items-center gap-2 rounded-(--radius-tab) px-2 checked:bg-tab-selected hover:bg-tab-hover focus-visible:ring-2 ring-sidebar-ring">
                      <WorkingIndicator kind={item().id} size={16} active={props.open} />
                      <Text class="font-medium" style={{
                        fontSize: token("text-body"), lineHeight: token("leading-body"),
                        color: token(s.workingIndicator() === item().id ? "tab-selected-foreground" : "sidebar-foreground"),
                      }}>{item().label}</Text>
                      <Text class="ml-auto" style={{
                        fontSize: token("text-caption"), lineHeight: token("leading-caption"),
                        color: token("muted-foreground"),
                      }}>{item().detail}</Text>
                    </Radio>
                  }</Each>
                </RadioGroup>
              </View>
              <PetSettings
                enabled={s.sidebarPet}
                petId={s.sidebarPetId}
                open={props.open && page() === "appearance"}
                preview={props.preview}
                onPetsChanged={props.onPetsChanged}
              />
              <View class="gap-1">
                <Type role="body">Interface font</Type>
                <Type role="caption">System is the platform font. The toolbar path uses the terminal family at body size, {token("text-body")} pt.</Type>
                <FontChoices fonts={interfaceFonts} selected={interfaceFont} testID="ui-font" onSelect={(id) => { interfaceFont.set(id); applyFonts(); }} />
              </View>
              <View class="gap-1 rounded-(--radius-tab) bg-chrome px-3 py-2">
                <Type role="title">Title {token("text-title")}</Type>
                <Type role="body">Body {token("text-body")} keeps names and settings readable.</Type>
                <Type role="body" family="mono" tone="muted-foreground">~/Projects/termlevel</Type>
                <Type role="label">Label {token("text-label")}</Type>
                <Type role="caption">Caption {token("text-caption")} for counts and hints.</Type>
              </View>
            </View>
          </If>
          <If when={page() === "terminal"}>
            <View class="gap-1">
              <Type role="body">Drop a terminal onto another terminal</Type>
              <Type role="caption">Choose what happens when a tab is dropped onto the middle of another tab.</Type>
              <SegmentedControl options={tabDropOptions} value={s.tabDropAction()}
                onChange={(mode) => s.tabDropAction.set(mode)} />
            </View>
            <SwitchRow
              label="System notifications"
              detail="Show every terminal notification, bell alert, task failure and app error as a macOS notification, even while Termlevel is in front. macOS may ask for permission once."
              extra={<If when={props.systemNotificationStatus() !== ""}>
                <Type role="caption" tone="destructive">{props.systemNotificationStatus()}</Type>
              </If>}
              testID="system-notifications"
              checked={s.systemNotifications()}
              onChange={props.setSystemNotifications} />
            <View class="gap-3">
              <View class="flex-row items-center gap-2">
                <View class="min-w-0 flex-1 gap-0.5">
                  <Type role="body">Font size</Type>
                  <Type role="caption">Size is the terminal only. The family is shared with the toolbar path, which stays at body size.</Type>
                </View>
                <Step label="Smaller terminal font" onPress={() => s.fontSize.update((n) => Math.max(10, n - 1))}>−</Step>
                <Type role="mono" class="w-12 text-center">{s.fontSize()} pt</Type>
                <Step label="Larger terminal font" onPress={() => s.fontSize.update((n) => Math.min(24, n + 1))}>+</Step>
              </View>
              <View class="flex-row items-center gap-2">
                <View class="min-w-0 flex-1 gap-0.5">
                  <Type role="body">Scrollback</Type>
                  <Type role="caption">Open terminals keep this many lines. Lowering it drops the oldest lines now. Saved with application settings.</Type>
                </View>
                <Step testID="scrollback-less" label="Fewer scrollback lines" onPress={() => s.scrollback.update((n) => Math.max(props.scrollbackMin, n - props.scrollbackStep))}>−</Step>
                <Type role="mono" class="w-16 text-center">{s.scrollback().toLocaleString("en-US")}</Type>
                <Step testID="scrollback-more" label="More scrollback lines" onPress={() => s.scrollback.update((n) => Math.min(props.scrollbackMax, n + props.scrollbackStep))}>+</Step>
              </View>
              <View class="gap-1">
                <Type role="body">Cursor style</Type>
                <Type role="caption">Default cursor shape. Programs can still override it with DECSCUSR; unfocused block cursors render hollow.</Type>
                <SegmentedControl options={cursorStyleOptions} value={s.cursorStyle()}
                  onChange={(style) => s.cursorStyle.set(style)} />
              </View>
              <View class="gap-1">
                <Type role="body">Terminal identity</Type>
                <Type role="caption">Choose how new terminals identify themselves to programs. Saved for the next launch; existing sessions keep their identity.</Type>
                <SegmentedControl options={terminalIdentityOptions} value={s.terminalIdentity()}
                  onChange={(identity) => s.terminalIdentity.set(identity)} />
                <Type role="mono">TERM_PROGRAM={s.terminalIdentity()}</Type>
                <Type role="caption">Compatibility mode changes the reported identity. Available terminal features are provided by Termlevel.</Type>
              </View>
              <SwitchRow
                label="Shell integration"
                detail="Automatically inject OSC 133 prompt, command and exit-code hooks plus OSC 7 working-directory tracking into new zsh, bash and fish sessions without editing your shell config files."
                testID="shell-integration"
                checked={s.shellIntegration()}
                onChange={(checked) => s.shellIntegration.set(checked)} />
              <SessionSettings settings={s} />
              <SwitchRow
                label="Double Shift to search everywhere"
                detail="Tap Shift twice to open Search Everywhere. Turn this off if your input method uses Shift to switch languages."
                testID="double-shift-search"
                checked={s.doubleShiftSearch()}
                onChange={(checked) => s.doubleShiftSearch.set(checked)} />
              <SwitchRow
                label="Clipboard access"
                detail="Terminal programs can copy text. Allow reading to support remote clipboard queries. Resets on restart."
                extra={<Type role="caption" tone="muted-foreground">{props.clipboardRead() ? "Read and write" : "Copy only"}</Type>}
                testID="clipboard-read"
                accessibilityLabel="Allow terminal clipboard reads"
                checked={props.clipboardRead()}
                onChange={(checked) => props.clipboardRead.set(checked)} />
              <FontChoices fonts={monoFonts} selected={monoFont} testID="mono-font" onSelect={(id) => { monoFont.set(id); applyFonts(); }} />
              <View class="rounded-(--radius-tab) bg-chrome px-3 py-2">
                <Text style={{ fontFamily: monoFont(), fontSize: s.fontSize(), lineHeight: lineHeight(), color: token("terminal-prompt") }}>~/Projects/termlevel</Text>
                <Text style={{ fontFamily: monoFont(), fontSize: s.fontSize(), lineHeight: lineHeight(), color: token("terminal-foreground") }}>echo typography · 中文 ①②③</Text>
              </View>
            </View>
          </If>
          <If when={page() === "editor"}>
            <EditorSettings settings={s} />
          </If>
          <If when={page() === "links"}>
            <LinksSettings openLinkEditor={s.openLinkEditor} openLinkCommand={s.openLinkCommand}
              linkSchemes={s.linkSchemes} linkUrls={s.linkUrls} linkPaths={s.linkPaths} linkRules={s.linkRules} />
          </If>
          <If when={page() === "hosts"}>
            <HostsSettings hosts={s.hosts} preview={props.preview} usedHostIds={props.usedHostIds}
              refreshTick={props.hostRefreshTick}
              onHostChanged={props.onHostChanged} onDisconnectHost={props.onDisconnectHost}
              onRemoveHostWorkspace={props.onRemoveHostWorkspace}
              activeForwardsForHost={props.activeForwardsForHost}
              onPortForwards={props.onPortForwards} />
          </If>
          <If when={page() === "system"}>
            <SystemSettings system={props.system} />
          </If>
          <If when={page() === "shortcuts"}>
            <View>
              <Each of={shortcuts}>{(shortcut) => {
                const item = shortcut();
                return <View class="h-(--height-tab) flex-row items-center justify-between gap-3">
                  <Type role="body">{item.label}</Type>
                  <Type role="mono">{item.keys ? keymap.label(item.keys) : item.literal}</Type>
                </View>;
              }}</Each>
            </View>
          </If>
          <If when={page() === "about"}>
            <View class="gap-1">
              <Type role="body">Termlevel {props.version}</Type>
              <Type role="caption">{props.preview ? "Interactive UI preview. No shell is connected. Workspace and settings are not saved in preview." : "Native terminal sessions powered by Ghostty and the built-in termleveld daemon. Closing the window hides it while Termlevel stays in the menu bar; quitting detaches without ending running sessions when enabled; closing a terminal ends its processes, and Quit and Close All Sessions ends local daemon sessions while disconnecting remote hosts."}</Type>
              <If when={!props.preview}>
                <Type role="caption">Settings live in ~/Library/Application Support/app.termlevel.desktop/storage.json.</Type>
              </If>
            </View>
          </If>
        </View>
      </Scroll>
    </View>
  </AppDialog>;
}

function Step(props: { label: string; testID?: string; onPress: () => void; children: string }) {
  return <Button
    testID={props.testID}
    accessibilityLabel={props.label}
    onPress={props.onPress}
    class="h-(--height-control) w-(--height-control) items-center justify-center rounded-(--radius-control) hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring"
  >
    <Text class="text-(length:--text-body) text-foreground">{props.children}</Text>
  </Button>;
}

function FontChoices(props: {
  fonts: readonly { id: string; label: string }[];
  selected: Signal<string>;
  testID: string;
  onSelect: (id: string) => void;
}) {
  return <RadioGroup axis="vertical" class="gap-0.5" accessibilityLabel={props.testID === "ui-font" ? "Interface font" : "Terminal font"}>
    <Each of={props.fonts}>{(font) =>
      <Radio
        testID={`${props.testID}-${font().id}`}
        accessibilityLabel={`${font().label} font`}
        checked={props.selected() === font().id}
        onChange={({ checked }) => { if (checked) props.onSelect(font().id); }}
        class="h-(--height-tab) items-start justify-center rounded-(--radius-tab) px-2 checked:bg-tab-selected hover:bg-tab-hover focus-visible:ring-2 ring-sidebar-ring"
      >
        <Text style={{
          fontFamily: font().id,
          fontSize: token("text-body"),
          lineHeight: token("leading-body"),
          color: token(props.selected() === font().id ? "tab-selected-foreground" : "sidebar-foreground"),
        }}>{font().label}</Text>
      </Radio>
    }</Each>
  </RadioGroup>;
}
