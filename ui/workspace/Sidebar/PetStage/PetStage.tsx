import { computed, effect, reduceMotion, signal, token, untracked, View, type GestureResponderEvent, type Signal } from "nsh";
import { Menu } from "nsh/desktop";
import { PetStage as NativePetStage, Pets, type PetCatalogItem } from "termlevel/native";
import { DetailHint, resizeHandleClass } from "../../../shared/controls";
import {
  clampSidebarPetHeight,
  SIDEBAR_PET_HEIGHT_DEFAULT,
} from "../../../state";
import type { Workspace } from "../../state";
import {
  detectPetTrigger,
  resolvePetSignal,
  type PetSessionSample,
  type PetTrigger,
  type SessionEdgeSnapshot,
} from "./osc";

function moodTone(mood: string): "destructive" | "git-modified" | "git-added" | "muted-foreground" {
  switch (mood) {
    case "error": return "destructive";
    case "blocked": return "git-modified";
    case "done": return "git-added";
    default: return "muted-foreground";
  }
}

function moodDot(mood: string): string | undefined {
  switch (mood) {
    case "error": return token("destructive");
    case "blocked": return token("notification-warning");
    case "done": return token("notification-success");
    case "working": return token("primary");
    default: return undefined;
  }
}

/**
 * Sidebar sprite stage rendering a locally installed Codex Pet (`~/.codex/pets/`)
 * driven by OSC 7501, OSC 9;4, OSC 133, and bell signals across all sessions.
 */
export function SidebarPetStage(props: {
  workspace: Workspace;
  expanded: () => boolean;
  enabled: () => boolean;
  petId: Signal<string | null>;
  petHeight: Signal<number>;
  hasContentBehind?: () => boolean;
  onDisable?: () => void;
  refreshTick?: () => number;
  preview: boolean;
}) {
  const catalog = signal<PetCatalogItem[]>([]);
  const trigger = signal<PetTrigger | null>(null);
  const triggerSeq = signal(0);
  const activitySeq = signal(0);
  const resizing = signal(false);
  const edgeSnapshots = new Map<string, SessionEdgeSnapshot>();
  let seededEdges = false;
  let lastActivityKey: string | null = null;
  let dragStart: { y: number; height: number } | null = null;

  const beginResize = (event: GestureResponderEvent) => {
    if (!props.expanded()) return;
    if (!dragStart) {
      dragStart = { y: event.pageY, height: untracked(props.petHeight) };
      resizing.set(true);
    }
  };
  const moveResize = (event: GestureResponderEvent) => {
    if (!dragStart) return;
    const next = clampSidebarPetHeight(dragStart.height - (event.pageY - dragStart.y));
    if (next !== untracked(props.petHeight)) props.petHeight.set(next);
  };
  const endResize = () => {
    dragStart = null;
    resizing.set(false);
  };

  effect(() => {
    if (!props.expanded()) {
      endResize();
      trigger.set(null);
    }
  });

  function reloadCatalog() {
    if (props.preview || !props.enabled()) {
      catalog.set([]);
      return;
    }
    catalog.set(Pets.list());
  }

  effect(() => {
    props.refreshTick?.();
    props.enabled();
    reloadCatalog();
  });

  const activePet = computed<PetCatalogItem | null>(() => {
    if (props.preview || !props.enabled()) return null;
    const items = catalog();
    if (items.length === 0) return null;
    const chosen = props.petId();
    if (chosen) {
      const match = items.find((item) => item.id === chosen);
      if (match) return match;
    }
    return items[0] ?? null;
  });

  const samples = computed<PetSessionSample[]>(() => {
    const activeId = props.workspace.activeId();
    return props.workspace.tabs().map((tab) => ({
      tab,
      runtime: props.workspace.tabRuntime(tab.id),
      active: tab.id === activeId,
    }));
  });

  const resolved = computed(() => resolvePetSignal(samples()));

  effect(() => {
    const currentSamples = samples();
    const key = resolved().activityKey;
    const fired = detectPetTrigger(edgeSnapshots, currentSamples, seededEdges);
    seededEdges = true;
    if (lastActivityKey !== null && key !== lastActivityKey) {
      untracked(() => {
        activitySeq.update((n) => n + 1);
      });
    }
    lastActivityKey = key;
    if (fired && untracked(props.expanded)) {
      untracked(() => {
        trigger.set(fired);
        triggerSeq.update((n) => n + 1);
      });
    }
  });

  function handleActivate() {
    const targetId = untracked(() => resolved().sourceTabId);
    if (targetId && props.workspace.tabStructural(targetId)) {
      props.workspace.select(targetId);
    }
  }

  function openMenu(position?: { x: number; y: number }) {
    const items = untracked(catalog);
    const current = untracked(activePet);
    const menuItems: Array<
      | { label: string; checked?: boolean; onSelect: () => void }
      | { type: "separator" }
    > = items.map((item) => ({
      label: item.displayName,
      checked: current?.id === item.id,
      onSelect: () => props.petId.set(item.id),
    }));
    if (menuItems.length > 0) menuItems.push({ type: "separator" });
    menuItems.push({
      label: "Refresh ~/.codex/pets",
      onSelect: reloadCatalog,
    });
    menuItems.push({
      label: "Open ~/.codex/pets…",
      onSelect: () => { void Pets.openDirectory().catch(() => {}); },
    });
    if (untracked(props.petHeight) !== SIDEBAR_PET_HEIGHT_DEFAULT) {
      menuItems.push({
        label: "Reset size",
        onSelect: () => props.petHeight.set(SIDEBAR_PET_HEIGHT_DEFAULT),
      });
    }
    if (props.onDisable) {
      menuItems.push({ type: "separator" });
      menuItems.push({
        label: "Hide sidebar pet",
        onSelect: props.onDisable,
      });
    }
    void Menu.popup(menuItems, position);
  }

  const tooltip = () => {
    const pet = activePet();
    const sig = resolved();
    const statusMeta = sig.progress !== null
      ? `${sig.label} · ${Math.round(sig.progress)}%`
      : sig.pendingCount > 1
        ? `${sig.label} · ${sig.pendingCount} pending`
        : sig.label;
    const footer = sig.sourceTitle
      ? `Click to focus ${sig.sourceTitle}`
      : "Right-click to switch or manage pets";
    const detail = sig.detail ? `${sig.detail}\n${footer}` : footer;
    return <DetailHint
      title={pet?.displayName ?? "Sidebar pet"}
      meta={statusMeta}
      metaTone={moodTone(sig.mood)}
      metaDot={moodDot(sig.mood)}
      detail={detail}
      detailLines={3}
    />;
  };

  const accessibilityLabel = () => {
    const pet = activePet();
    const sig = resolved();
    return [pet?.displayName ?? "Sidebar pet", sig.label, sig.sourceTitle].filter(Boolean).join(", ");
  };

  return <If when={props.expanded() && activePet() !== null}>
    <View
      testID="sidebar-pet-stage"
      tooltip={resizing() ? undefined : tooltip()}
      onContextMenu={(event) => openMenu(event.pagePosition)}
      class="relative shrink-0"
      style={{ height: props.petHeight(), cursor: "pointer" }}
    >
      <NativePetStage
        spritesheetPath={activePet()!.spritesheetPath}
        spriteVersion={activePet()!.spriteVersion}
        mood={resolved().mood}
        trigger={trigger()}
        triggerSeq={triggerSeq()}
        activitySeq={activitySeq()}
        expanded={true}
        visible={true}
        reduceMotion={reduceMotion()}
        preview={props.preview}
        progress={resolved().progress}
        progressState={resolved().progressState}
        accessibilityLabel={accessibilityLabel()}
        onActivate={handleActivate}
      />
      <If when={!!props.hasContentBehind?.() && !resizing()}>
        <View
          testID="sidebar-pet-top-border"
          class="absolute left-0 right-0 top-0 h-px bg-sidebar-border"
          style={{ pointerEvents: "none", zIndex: 4 }}
        />
      </If>
      <View
        testID="sidebar-pet-resize"
        role="adjustable"
        accessibilityLabel="Resize sidebar pet"
        class="group absolute left-0 right-0 top-0 h-2 items-start justify-start"
        style={{ cursor: "row-resize", zIndex: 5 }}
        panActivation={{ activeOffsetX: 1, activeOffsetY: 1 }}
        onPress={(event) => {
          if (event.clickCount >= 2) props.petHeight.set(SIDEBAR_PET_HEIGHT_DEFAULT);
        }}
        onTouchStart={beginResize}
        onResponderGrant={beginResize}
        onResponderMove={moveResize}
        onTouchMove={moveResize}
        onResponderRelease={endResize}
        onTouchEnd={endResize}
        onResponderTerminate={endResize}
        onTouchCancel={endResize}
      >
        <View class={resizing() ? "h-0.5 w-full bg-ring" : `h-0.5 w-full ${resizeHandleClass}`} />
      </View>
    </View>
  </If>;
}
