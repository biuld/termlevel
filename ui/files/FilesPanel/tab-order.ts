import { computed, effect, signal, untracked } from "nsh";
import { isVirtualTab } from "../editor/tabs";

/**
 * Maintains a single unified tab order combining persisted real file tabs with
 * ephemeral `\0`-prefixed virtual tabs (Diff, Commit, History), preserving the
 * user's interleaved drag order across `DockArea` reorders.
 */
export function createEditorTabOrder(input: {
  realTabs: () => readonly string[];
  selectedReal: () => string | null;
  revealNonce: () => number | undefined;
  onSelectReal: (path: string) => void;
  onCloseReal: (path: string) => void;
  onReorderReal: (paths: string[]) => void;
}) {
  const ordered = signal<string[]>([]);
  const activeVirtual = signal<string | null>(null);

  const virtualTabs = computed(() => ordered().filter(isVirtualTab));
  const activeTabId = computed(() => activeVirtual() ?? input.selectedReal());
  const activeFilePath = computed(() => {
    const id = activeTabId();
    return id && !isVirtualTab(id) ? id : null;
  });

  // Reconcile external real-tab additions/removals while preserving interleaved
  // positions of both surviving real tabs and ephemeral virtual tabs.
  effect(() => {
    const real = input.realTabs();
    untracked(() => {
      const current = ordered();
      const realSet = new Set(real);
      const kept = current.filter((id) => isVirtualTab(id) || realSet.has(id));
      const keptSet = new Set(kept);
      const added = real.filter((id) => !keptSet.has(id));
      const next = added.length > 0 ? [...kept, ...added] : kept;
      if (next.length !== current.length || next.some((id, idx) => id !== current[idx])) {
        ordered.set(next);
      }
    });
  });

  // Selecting or revealing a real file externally (from search, link, or Git) clears
  // activeVirtual, while closing a background file tab leaves the active virtual tab intact.
  let lastSelected = untracked(input.selectedReal);
  let lastRevealNonce = untracked(input.revealNonce);
  effect(() => {
    const selected = input.selectedReal();
    const revealNonce = input.revealNonce();
    const tabs = input.realTabs();
    const revealed = revealNonce !== undefined && revealNonce !== lastRevealNonce;
    const switchedExplicitly = selected !== null
      && selected !== lastSelected
      && (lastSelected === null || tabs.includes(lastSelected));
    lastSelected = selected;
    lastRevealNonce = revealNonce;
    if (revealed || switchedExplicitly) activeVirtual.set(null);
  });

  function openVirtualTab(id: string) {
    if (!untracked(ordered).includes(id)) {
      ordered.update((tabs) => [...tabs, id]);
    }
    activeVirtual.set(id);
  }

  function closeTab(id: string) {
    if (isVirtualTab(id)) {
      const current = untracked(ordered);
      const index = current.indexOf(id);
      if (index < 0) return;
      const next = current.filter((item) => item !== id);
      ordered.set(next);
      if (untracked(activeVirtual) === id) {
        const neighbor = next[Math.min(index, next.length - 1)] ?? null;
        if (neighbor && isVirtualTab(neighbor)) {
          activeVirtual.set(neighbor);
        } else {
          activeVirtual.set(null);
          if (neighbor) input.onSelectReal(neighbor);
        }
      }
      return;
    }
    input.onCloseReal(id);
  }

  function replaceTab(fromId: string, toId: string) {
    ordered.update((tabs) => {
      const without = tabs.filter((item) => item !== toId);
      const index = without.indexOf(fromId);
      if (index < 0) return [...without, toId];
      const copy = [...without];
      copy[index] = toId;
      return copy;
    });
    if (untracked(activeVirtual) === fromId) activeVirtual.set(toId);
  }

  function selectTab(id: string) {
    if (isVirtualTab(id)) {
      activeVirtual.set(id);
    } else {
      activeVirtual.set(null);
      input.onSelectReal(id);
    }
  }

  function reorderTabs(ids: string[]) {
    ordered.set(ids);
    const nextReal = ids.filter((id) => !isVirtualTab(id));
    const currentReal = untracked(input.realTabs);
    if (nextReal.length !== currentReal.length || nextReal.some((id, idx) => id !== currentReal[idx])) {
      input.onReorderReal(nextReal);
    }
  }

  function resetVirtualTabs() {
    ordered.update((tabs) => tabs.filter((id) => !isVirtualTab(id)));
    activeVirtual.set(null);
  }

  return {
    allOpenTabs: ordered,
    virtualTabs,
    activeTabId,
    activeFilePath,
    openVirtualTab,
    closeTab,
    replaceTab,
    selectTab,
    reorderTabs,
    resetVirtualTabs,
    clearActiveVirtual: () => activeVirtual.set(null),
  };
}
