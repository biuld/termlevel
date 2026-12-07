import { effect, signal, Text, token, View, type Signal } from "nsh";
import { Button, Radio, RadioGroup } from "nsh/base";
import { Pets, type PetCatalogItem } from "termlevel/native";
import { SwitchRow } from "../shared/controls";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";

/** Appearance settings section for the sidebar Codex Pet companion. */
export function PetSettings(props: {
  enabled: Signal<boolean>;
  petId: Signal<string | null>;
  open: boolean;
  preview: boolean;
  onPetsChanged?: () => void;
}) {
  const catalog = signal<PetCatalogItem[]>([]);
  const directory = signal(props.preview ? "~/.codex/pets" : Pets.directory());

  function refresh() {
    if (props.preview) {
      catalog.set([]);
      return;
    }
    catalog.set(Pets.list());
    directory.set(Pets.directory());
    props.onPetsChanged?.();
  }

  effect(() => {
    if (!props.open) return;
    if (props.preview) {
      catalog.set([]);
      return;
    }
    catalog.set(Pets.list());
    directory.set(Pets.directory());
  });

  const effectiveId = () => {
    const items = catalog();
    const chosen = props.petId();
    if (chosen && items.some((item) => item.id === chosen)) return chosen;
    return items[0]?.id ?? null;
  };

  return <View class="gap-2">
    <SwitchRow
      label="Sidebar pet"
      detail="Render a locally installed Codex Pet above Hosts in the sidebar. Reacts to OSC 7501 status, OSC 9;4 progress, OSC 133 shell exit, and terminal bells."
      testID="sidebar-pet"
      checked={props.enabled()}
      onChange={(checked) => props.enabled.set(checked)}
    />
    <If when={props.enabled()}>
      <View class="gap-2 rounded-(--radius-tab) bg-chrome px-3 py-2">
        <View class="flex-row items-center justify-between gap-2">
          <Type role="mono" tone="muted-foreground" lines={1} class="min-w-0 flex-1">
            {directory()}
          </Type>
          <View class="flex-row items-center gap-1">
            <Button
              testID="sidebar-pet-refresh"
              accessibilityLabel="Refresh installed pets"
              disabled={props.preview}
              onPress={refresh}
              class="h-6 flex-row items-center gap-1 rounded-(--radius-control) border border-sidebar-border px-2 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring"
              classList={{ "opacity-45": props.preview }}
            >
              <Icon name="refresh" size={11} color={token("icon")} />
              <Type role="caption" tone="foreground">Refresh</Type>
            </Button>
            <Button
              testID="sidebar-pet-open-dir"
              accessibilityLabel="Open pets folder in Finder"
              disabled={props.preview}
              onPress={() => { void Pets.openDirectory().catch(() => {}); }}
              class="h-6 flex-row items-center gap-1 rounded-(--radius-control) border border-sidebar-border px-2 hover:bg-control-hover active:bg-control-pressed focus-visible:ring-2 ring-sidebar-ring"
              classList={{ "opacity-45": props.preview }}
            >
              <Icon name="folder" size={11} color={token("icon")} />
              <Type role="caption" tone="foreground">Open folder</Type>
            </Button>
          </View>
        </View>

        <If when={catalog().length === 0}>
          <Type testID="sidebar-pet-empty" role="caption" tone="muted-foreground">
            {props.preview
              ? "Preview mode does not scan ~/.codex/pets."
              : "No Codex Pets found. Place a pet folder (pet.json + spritesheet.webp or .png) in ~/.codex/pets and click Refresh."}
          </Type>
        </If>

        <If when={catalog().length > 0}>
          <RadioGroup axis="vertical" class="gap-0.5" accessibilityLabel="Installed sidebar pets">
            <Each of={catalog()} key={(item) => item.id}>{(item) => {
              const selected = () => effectiveId() === item().id;
              const versionBadge = () => item().spriteVersion === 2
                ? "v2"
                : item().spriteVersion === 1
                  ? "v1"
                  : "auto";
              return <Radio
                testID={`sidebar-pet-option-${item().id}`}
                accessibilityLabel={`${item().displayName} sidebar pet`}
                checked={selected()}
                onChange={({ checked }) => { if (checked) props.petId.set(item().id); }}
                class="group h-(--height-tab) flex-row items-center gap-2 rounded-(--radius-tab) px-2 checked:bg-tab-selected hover:bg-tab-hover focus-visible:ring-2 ring-sidebar-ring"
              >
                <Text class="font-medium" style={{
                  fontSize: token("text-body"),
                  lineHeight: token("leading-body"),
                  color: token(selected() ? "tab-selected-foreground" : "sidebar-foreground"),
                }}>{item().displayName}</Text>
                <If when={!!item().description}>
                  <Type role="caption" tone="muted-foreground" lines={1} class="min-w-0 flex-1">
                    {item().description!}
                  </Type>
                </If>
                <Text class="ml-auto" style={{
                  fontSize: token("text-caption"),
                  lineHeight: token("leading-caption"),
                  color: token("muted-foreground"),
                }}>{versionBadge()}</Text>
              </Radio>;
            }}</Each>
          </RadioGroup>
        </If>
      </View>
    </If>
  </View>;
}
