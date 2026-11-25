import { token, View, Text, type Signal } from "nsh";
import { Button, Input, Radio, RadioGroup, Switch } from "nsh/base";
import { fieldClass, IconButton } from "../shared/controls";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";
import type { LinkEditor, LinkRule } from "../workspace/workspace-snapshot";

const editors: { id: LinkEditor; label: string; detail: string }[] = [
  { id: "system", label: "System default", detail: "Open files with the default app for their type" },
  { id: "files", label: "Termlevel editor", detail: "Open inside the current group's Files view" },
  { id: "zed", label: "Zed", detail: "Open at the file's line and column" },
  { id: "custom", label: "Custom command", detail: "Pass {path}, {line}, {column} or {target} as arguments" },
];

/** The Links settings page: editor choice, detection rules and custom link rules. */
export function LinksSettings(props: {
  openLinkEditor: Signal<LinkEditor>;
  openLinkCommand: Signal<string>;
  linkSchemes: Signal<string>;
  linkUrls: Signal<boolean>;
  linkPaths: Signal<boolean>;
  linkRules: Signal<LinkRule[]>;
}) {
  const updateRule = (index: number, patch: Partial<LinkRule>) => {
    props.linkRules.update((rules) => rules.map((rule, i) => i === index ? { ...rule, ...patch } : rule));
  };
  const addRule = () => props.linkRules.update((rules) => rules.length >= 8 ? rules : [...rules, { pattern: "", template: "" }]);
  const removeRule = (index: number) => props.linkRules.update((rules) => rules.filter((_, i) => i !== index));
  const invalid = () => props.linkRules().flatMap((rule, index) => {
    if (!rule.pattern) return [];
    try { new RegExp(rule.pattern); return []; } catch { return [index + 1]; }
  });
  return <View class="gap-3">
    <View class="gap-2">
      <View class="gap-1">
        <Type role="body">Open files with</Type>
        <Type role="caption">Links to files use this editor; URLs still open in the browser.</Type>
      </View>
      <View class="gap-1">
        <RadioGroup class="gap-1" accessibilityLabel="Open files with">
          <Each of={editors}>{(item) =>
            <Radio testID={`open-link-editor-${item().id}`}
              accessibilityLabel={`${item().label} for file links`}
              checked={props.openLinkEditor() === item().id}
              onChange={({ checked }) => { if (checked) props.openLinkEditor.set(item().id); }}
              class="min-h-[44px] flex-row items-center gap-2 rounded-(--radius-tab) px-2 py-1.5 checked:bg-tab-selected hover:bg-tab-hover focus-visible:ring-2 ring-sidebar-ring">
              <View class="h-4 w-4 shrink-0 items-center justify-center rounded-full border"
                style={{ borderColor: token(props.openLinkEditor() === item().id ? "primary" : "sidebar-border") }}>
                <If when={props.openLinkEditor() === item().id}>
                  <View class="h-2 w-2 rounded-full bg-primary" />
                </If>
              </View>
              <View class="min-w-0 flex-1 gap-0.5">
                <Text class="font-medium" style={{
                  fontSize: token("text-body"), lineHeight: token("leading-body"),
                  color: token(props.openLinkEditor() === item().id ? "tab-selected-foreground" : "sidebar-foreground"),
                }}>{item().label}</Text>
                <Type role="caption" tone="muted-foreground">{item().detail}</Type>
              </View>
            </Radio>
          }</Each>
        </RadioGroup>
      </View>
      <If when={props.openLinkEditor() === "custom"}>
        <View class="gap-1.5 pt-1">
          <Type role="body">Command</Type>
          <Input testID="open-link-command" value={props.openLinkCommand()}
            onChange={({ value }) => props.openLinkCommand.set(value)}
            placeholder="code -g {path}:{line}:{column}" maxLength={1024} class={fieldClass} />
          <Type role="caption">Arguments are passed without a shell. {"{target}"} expands to path[:line[:column]]; missing line or column values become 1.</Type>
        </View>
      </If>
    </View>

    <View class="gap-3">
      <View class="gap-1.5">
        <Type role="body">Allowed URL schemes</Type>
        <Input testID="link-schemes" value={props.linkSchemes()}
          onChange={({ value }) => props.linkSchemes.set(value)}
          placeholder="http, https, mailto, tel" maxLength={512} class={fieldClass} />
        <Type role="caption">Leave empty to allow every scheme NSH considers safe. A list narrows both OSC 8 and plain-text URLs.</Type>
      </View>
      <Toggle label="Detect plain-text URLs" detail="Hovering a URL underlines it and Cmd+click opens it."
        testID="link-detect-urls" checked={props.linkUrls()} onChange={(checked) => props.linkUrls.set(checked)} />
      <Toggle label="Detect local paths" detail="Paths must exist; file:// targets follow the same rule."
        testID="link-detect-paths" checked={props.linkPaths()} onChange={(checked) => props.linkPaths.set(checked)} />
    </View>

    <View class="gap-2">
      <View class="gap-1">
        <Type role="body">Custom link rules</Type>
        <Type role="caption">Each pattern is matched against the token under the pointer. The template uses $0, $1 … captures and must produce a URL or an existing path.</Type>
        <If when={invalid().length > 0}>
          <Type role="caption" tone="destructive">Invalid pattern in rule {invalid().join(", ")}. Invalid rules are ignored.</Type>
        </If>
      </View>
      <View class="gap-2">
        <Each of={props.linkRules()}>{(rule, index) =>
          <View class="gap-1.5 rounded-(--radius-control) border border-sidebar-border bg-sidebar p-2">
            <View class="flex-row items-center gap-2">
              <Input testID={`link-rule-pattern-${index()}`} value={rule().pattern}
                onChange={({ value }) => updateRule(index(), { pattern: value })}
                placeholder="Pattern, for example JIRA-(\\d+)" maxLength={256} class={`${fieldClass} min-w-0 flex-1`} />
              <IconButton icon="close" label="Remove link rule" testID={`link-rule-remove-${index()}`}
                onPress={() => removeRule(index())} />
            </View>
            <Input testID={`link-rule-template-${index()}`} value={rule().template}
              onChange={({ value }) => updateRule(index(), { template: value })}
              placeholder="Template, for example https://jira.example/browse/JIRA-$1" maxLength={512} class={fieldClass} />
          </View>
        }</Each>
        <If when={props.linkRules().length === 0}>
          <Type role="caption" tone="muted-foreground">No custom rules. Built-in URLs and paths are still detected.</Type>
        </If>
        <View class="flex-row">
          <If when={props.linkRules().length < 8}>
            <Button testID="link-rule-add" accessibilityLabel="Add custom link rule" onPress={addRule}
              class="h-(--height-action) flex-row items-center gap-1.5 rounded-(--radius-control) px-2 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring">
              <Icon name="plus" size={13} color={token("icon")} />
              <Type role="label">Add rule</Type>
            </Button>
          </If>
        </View>
      </View>
    </View>

    <Type role="caption" tone="muted-foreground">⌘⇧O opens the link under the pointer. Right-click a link for Open, Copy, Files and Finder actions.</Type>
  </View>;
}

function Toggle(props: {
  label: string;
  detail: string;
  testID: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return <View class="flex-row items-center gap-2">
    <View class="min-w-0 flex-1 gap-0.5">
      <Type role="body">{props.label}</Type>
      <Type role="caption">{props.detail}</Type>
    </View>
    <Switch testID={props.testID} accessibilityLabel={props.label} checked={props.checked}
      onChange={({ checked }) => props.onChange(checked)}
      class="shrink-0" trackClass="h-5 w-8 rounded-full bg-muted p-0.5 checked:bg-primary transition-colors"
      thumbClass="h-4 w-4 rounded-full bg-background checked:translate-x-3 transition-transform" />
  </View>;
}
