import { keymap, Scroll, setColorScheme, signal, Text, token, View, type JSX, type ScrollRef, type Signal } from "nsh";
import { Button, Radio, RadioGroup, Switch, Tab, Tabs, Toggle, ToggleGroup } from "nsh/base";
import { AppDialog } from "../shared/controls";
import { applyFonts, interfaceFont, interfaceFonts, monoFont, monoFonts } from "../shared/fonts";
import { Type } from "../shared/type";
import { WorkingIndicator, type WorkingIndicatorKind } from "../shared/WorkingIndicator";
import { LinksSettings } from "./LinksSettings";

import type { LinkEditor, LinkRule, SidebarPosition, TabDropAction, TerminalIdentity } from "../workspace/workspace-snapshot";

const pages = [
  { id: "appearance", label: "Appearance" },
  { id: "terminal", label: "Terminal" },
  { id: "links", label: "Links" },
  { id: "shortcuts", label: "Shortcuts" },
  { id: "about", label: "About" },
] as const;

type SettingsPage = typeof pages[number]["id"];

const workingIndicators: { id: WorkingIndicatorKind; label: string; detail: string }[] = [
  { id: "bars", label: "Equalizer", detail: "Three bars" },
  { id: "vinyl", label: "Vinyl", detail: "Record" },
  { id: "wave", label: "Wave", detail: "Three dots" },
  { id: "beat", label: "Beat", detail: "Pulse ring" },
];

const shortcuts: { label: string; keys?: string; literal?: string }[] = [
  { label: "New terminal", keys: "mod+t" },
  { label: "Close terminal", keys: "mod+w" },
  { label: "Split right", keys: "mod+d" },
  { label: "Split down", keys: "mod+shift+d" },
  { label: "Focus pane (use any arrow)", keys: "mod+alt+right" },
  { label: "Swap pane (use any arrow)", keys: "mod+alt+shift+right" },
  { label: "Maximize / restore pane", keys: "mod+shift+enter" },
  { label: "New group", keys: "mod+shift+g" },
  { label: "Find terminal", keys: "mod+k" },
  { label: "Find in terminal", keys: "mod+f" },
  { label: "Search everywhere", literal: "Double Shift" },
  { label: "Open link under pointer", keys: "mod+shift+o" },
  { label: "Toggle sidebar", keys: "mod+b" },
  { label: "Next terminal", keys: "ctrl+tab" },
  { label: "Previous terminal", keys: "ctrl+shift+tab" },
  { label: "Switch to terminal 1", keys: "mod+1" },
  { label: "Settings", keys: "mod+," },
] as const;

/** Settings uses the window floor, with the section list beside one inset pane. */
export function SettingsDialog(props: {
  open: boolean;
  dismiss: () => void;
  appearance: Signal<"system" | "light" | "dark">;
  sidebarPosition: Signal<SidebarPosition>;
  fontSize: Signal<number>;
  version: string;
  preview: boolean;
  terminalIdentity: Signal<TerminalIdentity>;
  workingIndicator: Signal<WorkingIndicatorKind>;
  tabDropAction: Signal<TabDropAction>;
  systemNotifications: Signal<boolean>;
  systemNotificationStatus: Signal<string>;
  setSystemNotifications: (on: boolean) => void;
  openLinkEditor: Signal<LinkEditor>;
  openLinkCommand: Signal<string>;
  linkSchemes: Signal<string>;
  linkUrls: Signal<boolean>;
  linkPaths: Signal<boolean>;
  linkRules: Signal<LinkRule[]>;
  scrollback: Signal<number>;
  clipboardRead: Signal<boolean>;
  scrollbackMin: number;
  scrollbackMax: number;
  scrollbackStep: number;
}) {
  const page = signal<SettingsPage>("appearance");
  const content = signal<ScrollRef | null>(null);
  const lineHeight = () => props.fontSize() + token("line-gap-terminal");
  return <AppDialog testID="settings-dialog" open={props.open} label="Settings" title="Settings"
    frame="w-[760px]" dismiss={props.dismiss} closeLabel="Close settings" padded={false}>
    <View class="h-[480px] flex-row px-2 pb-2">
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
      <Scroll ref={(ref) => content.set(ref)} testID="settings-content" class="min-h-0 min-w-0 flex-1 rounded-(--radius-panel) bg-sidebar" scrollbar={true}>
        <View class="gap-4 p-3">
          <If when={page() === "appearance"}>
            <View class="gap-2">
              <Type role="body">Color theme</Type>
              <ToggleGroup class="flex-row rounded-(--radius-tab) bg-chrome p-0.5">
                <Each of={["system", "light", "dark"] as const}>{(mode) =>
                  <Toggle
                    testID={`appearance-${mode()}`}
                    accessibilityLabel={`${mode()} appearance`}
                    pressed={props.appearance() === mode()}
                    onChange={({ pressed }) => { if (pressed) { props.appearance.set(mode()); setColorScheme(mode()); } }}
                    class="h-(--height-tab) flex-1 items-center justify-center rounded-(--radius-control) aria-pressed:bg-sidebar focus-visible:ring-2 ring-sidebar-ring"
                  >
                    <Text class="font-medium" style={{
                      fontSize: token("text-label"),
                      lineHeight: token("leading-label"),
                      color: token(props.appearance() === mode() ? "sidebar-foreground" : "muted-foreground"),
                    }}>{mode() === "system" ? "System" : mode() === "light" ? "Light" : "Dark"}</Text>
                  </Toggle>
                }</Each>
              </ToggleGroup>
              <Type role="caption">Applies immediately. Open terminals stay mounted.</Type>
            </View>
            <View class="gap-2">
              <Type role="body">Sidebar position</Type>
              <ToggleGroup class="flex-row rounded-(--radius-tab) bg-chrome p-0.5">
                <Each of={["left", "right"] as const}>{(side) =>
                  <Toggle testID={`sidebar-position-${side()}`}
                    accessibilityLabel={`Show sidebar on the ${side()}`}
                    pressed={props.sidebarPosition() === side()}
                    onChange={({ pressed }) => { if (pressed) props.sidebarPosition.set(side()); }}
                    class="h-(--height-tab) flex-1 items-center justify-center rounded-(--radius-control) aria-pressed:bg-sidebar focus-visible:ring-2 ring-sidebar-ring">
                    <Type role="label" tone={props.sidebarPosition() === side() ? "foreground" : "muted-foreground"}>{side() === "left" ? "Left" : "Right"}</Type>
                  </Toggle>
                }</Each>
              </ToggleGroup>
            </View>
            <View class="gap-3">
              <View class="gap-1">
                <Type role="body">Working indicator</Type>
                <Type role="caption">Shown whenever a program reports working, including while a progress line is visible. The preview uses the default color; in the sidebar it follows the tab's group color. Reduce Motion shows a still version.</Type>
                <RadioGroup class="gap-0.5" accessibilityLabel="Working indicator">
                  <Each of={workingIndicators}>{(item) =>
                    <Radio testID={`working-indicator-${item().id}`}
                      accessibilityLabel={`${item().label} working indicator`}
                      checked={props.workingIndicator() === item().id}
                      onChange={({ checked }) => { if (checked) props.workingIndicator.set(item().id); }}
                      class="group h-(--height-tab) flex-row items-center gap-2 rounded-(--radius-tab) px-2 checked:bg-tab-selected hover:bg-tab-hover focus-visible:ring-2 ring-sidebar-ring">
                      <WorkingIndicator kind={item().id} size={16} active={props.open} />
                      <Text class="font-medium" style={{
                        fontSize: token("text-body"), lineHeight: token("leading-body"),
                        color: token(props.workingIndicator() === item().id ? "tab-selected-foreground" : "sidebar-foreground"),
                      }}>{item().label}</Text>
                      <Text class="ml-auto" style={{
                        fontSize: token("text-caption"), lineHeight: token("leading-caption"),
                        color: token("muted-foreground"),
                      }}>{item().detail}</Text>
                    </Radio>
                  }</Each>
                </RadioGroup>
              </View>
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
              <ToggleGroup class="flex-row rounded-(--radius-tab) bg-chrome p-0.5">
                <Each of={["group", "split"] as const}>{mode =>
                  <Toggle testID={`tab-drop-${mode()}`} accessibilityLabel={mode() === "group" ? "Group terminals" : "Split terminals"}
                    pressed={props.tabDropAction() === mode()} onChange={({ pressed }) => { if (pressed) props.tabDropAction.set(mode()); }}
                    class="h-(--height-tab) flex-1 items-center justify-center rounded-(--radius-control) aria-pressed:bg-sidebar focus-visible:ring-2 ring-sidebar-ring">
                    <Text class="font-medium" style={{
                      fontSize: token("text-label"), lineHeight: token("leading-label"),
                      color: token(props.tabDropAction() === mode() ? "sidebar-foreground" : "muted-foreground"),
                    }}>{mode() === "group" ? "Group" : "Split pane"}</Text>
                  </Toggle>
                }</Each>
              </ToggleGroup>
            </View>
            <View class="gap-1">
              <View class="flex-row items-center gap-2">
                <View class="min-w-0 flex-1 gap-0.5">
                  <Type role="body">System notifications</Type>
                  <Type role="caption">Show every terminal notification, bell alert, task failure and app error as a macOS notification, even while Termlevel is in front. macOS may ask for permission once.</Type>
                  <If when={props.systemNotificationStatus() !== ""}>
                    <Type role="caption" tone="destructive">{props.systemNotificationStatus()}</Type>
                  </If>
                </View>
                <Switch testID="system-notifications" accessibilityLabel="System notifications"
                  checked={props.systemNotifications()} onChange={({ checked }) => props.setSystemNotifications(checked)}
                  class="shrink-0" trackClass="h-5 w-8 rounded-full bg-muted p-0.5 checked:bg-primary transition-colors"
                  thumbClass="h-4 w-4 rounded-full bg-background checked:translate-x-3 transition-transform" />
              </View>
            </View>
            <View class="gap-3">
              <View class="flex-row items-center gap-2">
                <View class="min-w-0 flex-1 gap-0.5">
                  <Type role="body">Font size</Type>
                  <Type role="caption">Size is the terminal only. The family is shared with the toolbar path, which stays at body size.</Type>
                </View>
                <Step label="Smaller terminal font" onPress={() => props.fontSize.update((n) => Math.max(10, n - 1))}>−</Step>
                <Type role="mono" class="w-12 text-center">{props.fontSize()} pt</Type>
                <Step label="Larger terminal font" onPress={() => props.fontSize.update((n) => Math.min(24, n + 1))}>+</Step>
              </View>
              <View class="flex-row items-center gap-2">
                <View class="min-w-0 flex-1 gap-0.5">
                  <Type role="body">Scrollback</Type>
                  <Type role="caption">Open terminals keep this many lines. Lowering it drops the oldest lines now. The setting is saved with the workspace.</Type>
                </View>
                <Step testID="scrollback-less" label="Fewer scrollback lines" onPress={() => props.scrollback.update((n) => Math.max(props.scrollbackMin, n - props.scrollbackStep))}>−</Step>
                <Type role="mono" class="w-16 text-center">{props.scrollback().toLocaleString("en-US")}</Type>
                <Step testID="scrollback-more" label="More scrollback lines" onPress={() => props.scrollback.update((n) => Math.min(props.scrollbackMax, n + props.scrollbackStep))}>+</Step>
              </View>
              <View class="gap-1">
                <Type role="body">Terminal identity</Type>
                <Type role="caption">Choose how new terminals identify themselves to programs. Saved for the next launch; existing sessions keep their identity.</Type>
                <ToggleGroup class="flex-row rounded-(--radius-tab) bg-chrome p-0.5">
                  <Each of={["termlevel", "ghostty"] as const}>{(identity) =>
                    <Toggle testID={`terminal-identity-${identity()}`}
                      accessibilityLabel={identity() === "termlevel" ? "Termlevel default identity" : "Ghostty compatibility identity"}
                      pressed={props.terminalIdentity() === identity()}
                      onChange={({ pressed }) => { if (pressed) props.terminalIdentity.set(identity()); }}
                      class="h-(--height-tab) flex-1 items-center justify-center rounded-(--radius-control) aria-pressed:bg-sidebar focus-visible:ring-2 ring-sidebar-ring">
                      <Text class="font-medium" style={{
                        fontSize: token("text-label"), lineHeight: token("leading-label"),
                        color: token(props.terminalIdentity() === identity() ? "sidebar-foreground" : "muted-foreground"),
                      }}>{identity() === "termlevel" ? "Termlevel (default)" : "Ghostty compatibility"}</Text>
                    </Toggle>
                  }</Each>
                </ToggleGroup>
                <Type role="mono">TERM_PROGRAM={props.terminalIdentity()}</Type>
                <Type role="caption">Compatibility mode changes the reported identity. Available terminal features are provided by Termlevel.</Type>
              </View>
              <View class="flex-row items-center gap-2">
                <View class="min-w-0 flex-1 gap-0.5">
                  <Type role="body">Clipboard access</Type>
                  <Type role="caption">Terminal programs can copy text. Allow reading to support remote clipboard queries. Resets on restart.</Type>
                  <Type role="caption" tone="muted-foreground">{props.clipboardRead() ? "Read and write" : "Copy only"}</Type>
                </View>
                <Switch testID="clipboard-read" accessibilityLabel="Allow terminal clipboard reads"
                  checked={props.clipboardRead()} onChange={({ checked }) => props.clipboardRead.set(checked)}
                  class="shrink-0" trackClass="h-5 w-8 rounded-full bg-muted p-0.5 checked:bg-primary transition-colors"
                  thumbClass="h-4 w-4 rounded-full bg-background checked:translate-x-3 transition-transform" />
              </View>
              <FontChoices fonts={monoFonts} selected={monoFont} testID="mono-font" onSelect={(id) => { monoFont.set(id); applyFonts(); }} />
              <View class="rounded-(--radius-tab) bg-chrome px-3 py-2">
                <Text style={{ fontFamily: monoFont(), fontSize: props.fontSize(), lineHeight: lineHeight(), color: token("terminal-prompt") }}>~/Projects/termlevel</Text>
                <Text style={{ fontFamily: monoFont(), fontSize: props.fontSize(), lineHeight: lineHeight(), color: token("terminal-foreground") }}>echo typography · 中文 ①②③</Text>
              </View>
            </View>
          </If>
          <If when={page() === "links"}>
            <LinksSettings openLinkEditor={props.openLinkEditor} openLinkCommand={props.openLinkCommand}
              linkSchemes={props.linkSchemes} linkUrls={props.linkUrls} linkPaths={props.linkPaths} linkRules={props.linkRules} />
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
              <Type role="caption">{props.preview ? "Interactive UI preview. No shell is connected. Workspace and settings are not saved in preview." : "Native terminal sessions powered by Ghostty. Closing a terminal ends its processes. The next launch restores the workspace and starts fresh shells in the saved directories."}</Type>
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
  return <RadioGroup class="gap-0.5" accessibilityLabel={props.testID === "ui-font" ? "Interface font" : "Terminal font"}>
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
