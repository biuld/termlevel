import { cleanup, computed, effect, reduceMotion, signal, token, untracked, View, type GestureResponderEvent, type Signal } from "nsh";
import { Menu } from "nsh/desktop";
import { PetStage as NativePetStage, Pets, type PetCatalogItem } from "termlevel/native";
import { resolveTabHostId } from "../../../hosts";
import { DetailHint, resizeHandleClass } from "../../../shared/controls";
import { pathBasename } from "../../../shared/format";
import {
  clampSidebarPetHeight,
  SIDEBAR_PET_HEIGHT_DEFAULT,
} from "../../../state";
import type { Tab, Workspace } from "../../state";
import {
  resolvePetSignal,
  type PetSessionSample,
  type PetTrigger,
  type PetTriggerEvent,
} from "./osc";
import {
  advancePetTracker,
  createPetTracker,
  pickPetActivationTarget,
  trackerResolveOptions,
} from "./targeting";

const RECENT_TRIGGER_WINDOW_MS = 5000;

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

function formatSourceLabel(title: string, context: string | null): string {
  if (!context || title.endsWith(context)) return title;
  return `${title} · ${context}`;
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
  hostLabel?: (hostId: string) => string | undefined;
  onDisable?: () => void;
  refreshTick?: () => number;
  preview: boolean;
}) {
  const catalog = signal<PetCatalogItem[]>([]);
  const trigger = signal<PetTrigger | null>(null);
  const triggerSeq = signal(0);
  const activitySeq = signal(0);
  const recentTrigger = signal<PetTriggerEvent | null>(null);
  const resizing = signal(false);
  const tracker = createPetTracker();
  let lastActivityKey: string | null = null;
  let dragStart: { y: number; height: number } | null = null;
  let recentTriggerTimer: ReturnType<typeof setTimeout> | undefined;

  function clearRecentTrigger() {
    if (recentTriggerTimer !== undefined) {
      clearTimeout(recentTriggerTimer);
      recentTriggerTimer = undefined;
    }
    if (untracked(recentTrigger) !== null) recentTrigger.set(null);
  }
  cleanup(clearRecentTrigger);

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
      clearRecentTrigger();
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

  const activeTabId = computed(() =>
    props.workspace.canvasBlocked() ? null : props.workspace.activeId(),
  );

  function tabContext(tab: Tab): string | null {
    const group = tab.groupId ? props.workspace.group(tab.groupId) : undefined;
    const hostId = resolveTabHostId(tab.id, group);
    const host = hostId !== "local" ? (props.hostLabel?.(hostId) ?? hostId) : "";
    const groupName = tab.groupId ? props.workspace.groupTitle(tab.groupId) : "";
    const dir = pathBasename(tab.liveCwd ?? tab.cwd);
    const cleanDir = dir && dir !== "~" ? dir : "";
    const place = groupName && cleanDir && groupName !== cleanDir
      ? `${groupName} · ${cleanDir}`
      : (groupName || cleanDir);
    const parts = [host, place].filter(Boolean);
    return parts.length > 0 ? parts.join(" · ") : null;
  }

  const samples = computed<PetSessionSample[]>(() => {
    const activeId = activeTabId();
    return props.workspace.tabs().map((tab) => ({
      tab,
      runtime: props.workspace.tabRuntime(tab.id),
      active: tab.id === activeId,
      context: tabContext(tab),
    }));
  });

  const trackedState = computed(() => {
    const currentSamples = samples();
    const fired = advancePetTracker(tracker, currentSamples);
    const signalValue = resolvePetSignal(currentSamples, trackerResolveOptions(tracker));
    return { resolved: signalValue, fired, liveIds: new Set(currentSamples.map((s) => s.tab.id)) };
  });

  const resolved = () => trackedState().resolved;

  const activationTarget = computed(() => {
    const { resolved: sig, liveIds } = trackedState();
    return pickPetActivationTarget(sig, activeTabId(), recentTrigger(), liveIds);
  });

  effect(() => {
    const { resolved: sig, fired } = trackedState();
    const key = sig.activityKey;
    if (lastActivityKey !== null && key !== lastActivityKey) {
      untracked(() => {
        activitySeq.update((n) => n + 1);
      });
    }
    lastActivityKey = key;
    if (fired && untracked(props.expanded)) {
      untracked(() => {
        trigger.set(fired.trigger);
        triggerSeq.update((n) => n + 1);
        if (recentTriggerTimer !== undefined) clearTimeout(recentTriggerTimer);
        recentTrigger.set(fired);
        recentTriggerTimer = setTimeout(() => {
          recentTriggerTimer = undefined;
          recentTrigger.set(null);
        }, RECENT_TRIGGER_WINDOW_MS);
      });
    }
  });

  effect(() => {
    const currentActive = activeTabId();
    const pending = untracked(recentTrigger);
    if (pending && currentActive === pending.sourceTabId) {
      clearRecentTrigger();
    }
  });

  function handleActivate() {
    const target = untracked(activationTarget);
    if (target && props.workspace.tabStructural(target.tabId)) {
      if (target.fromTrigger) clearRecentTrigger();
      props.workspace.select(target.tabId);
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
    const target = activationTarget();
    const metaParts = [sig.label];
    if (sig.progress !== null) metaParts.push(`${Math.round(sig.progress)}%`);
    if (sig.pendingCount > 1) metaParts.push(`${sig.pendingCount} pending`);
    const statusMeta = metaParts.join(" · ");
    const targetLabel = target ? formatSourceLabel(target.title, target.context) : null;
    const footer = targetLabel
      ? (target?.cycling ? `Click to focus next: ${targetLabel}` : `Click to focus ${targetLabel}`)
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
    const target = activationTarget();
    const targetLabel = target ? formatSourceLabel(target.title, target.context) : sig.sourceTitle;
    return [pet?.displayName ?? "Sidebar pet", sig.label, targetLabel].filter(Boolean).join(", ");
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
