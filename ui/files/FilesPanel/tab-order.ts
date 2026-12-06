import { computed, effect, signal, untracked } from "nsh";
import type { TabOrderState } from "../../state/session";
import { isVirtualTab } from "../editor/tabs";

function reconcile(current: readonly string[], real: readonly string[]): string[] {
  const realSet = new Set(real);
  const kept = current.filter((id) => isVirtualTab(id) || realSet.has(id));
  const keptSet = new Set(kept);
  const added = real.filter((id) => !keptSet.has(id));
  return added.length > 0 ? [...kept, ...added] : kept;
}

/**
 * Maintains a single unified tab order combining persisted real file tabs with
 * ephemeral `\0`-prefixed virtual tabs (Diff, Commit, History), preserving the
 * user's interleaved drag order across `DockArea` reorders, view unmounts, and
 * group switches via optional `SessionStore` hooks.
 */
export function createEditorTabOrder(input: {
  scopeKey?: () => string;
  loadScope?: (scope: string) => TabOrderState | undefined;
  saveScope?: (scope: string, state: TabOrderState) => void;
  realTabs: () => readonly string[];
  selectedReal: () => string | null;
  revealNonce: () => number | undefined;
  onSelectReal: (path: string) => void;
  onCloseReal: (path: string) => void;
  onReorderReal: (paths: string[]) => void;
}) {
  function hydrate(scope: string, real: readonly string[]): { ordered: string[]; activeVirtual: string | null } {
    const saved = input.loadScope?.(scope);
    const nextOrdered = reconcile(saved?.ordered ?? [], real);
    const savedActive = saved?.activeVirtual ?? null;
    const nextActive = savedActive && isVirtualTab(savedActive) && nextOrdered.includes(savedActive)
      ? savedActive
      : null;
    return { ordered: nextOrdered, activeVirtual: nextActive };
  }

  let seenScope = untracked(() => input.scopeKey?.() ?? "");
  const initialReveal = untracked(input.revealNonce);
  const initial = untracked(() => hydrate(seenScope, input.realTabs()));
  const initialActive = initialReveal !== undefined ? null : initial.activeVirtual;

  const ordered = signal<string[]>(initial.ordered);
  const activeVirtual = signal<string | null>(initialActive);
  const fileRevealNonce = signal<number | undefined>(initialReveal);

  function persist(nextOrdered = untracked(ordered), nextActive = untracked(activeVirtual)) {
    input.saveScope?.(seenScope, { ordered: nextOrdered, activeVirtual: nextActive });
  }

  if (initialActive !== initial.activeVirtual) {
    persist(initial.ordered, initialActive);
  }

  const virtualTabs = computed(() => ordered().filter(isVirtualTab));
  const activeTabId = computed(() => activeVirtual() ?? input.selectedReal());
  const activeFilePath = computed(() => {
    const id = activeTabId();
    return id && !isVirtualTab(id) ? id : null;
  });

  let lastSelected = untracked(input.selectedReal);
  let lastRevealNonce = initialReveal;

  function syncScope(scope = untracked(() => input.scopeKey?.() ?? ""), real = untracked(input.realTabs)): boolean {
    if (scope === seenScope) return false;
    seenScope = scope;
    const restored = hydrate(scope, real);
    const reveal = untracked(input.revealNonce);
    const revealedOnSwitch = reveal !== undefined && reveal !== lastRevealNonce;
    const nextActive = revealedOnSwitch ? null : restored.activeVirtual;
    lastSelected = untracked(input.selectedReal);
    lastRevealNonce = reveal;
    fileRevealNonce.set(reveal);
    ordered.set(restored.ordered);
    activeVirtual.set(nextActive);
    if (revealedOnSwitch && restored.activeVirtual !== null) {
      persist(restored.ordered, nextActive);
    }
    return true;
  }

  // Reconcile scope switches and external real-tab additions/removals while preserving
  // interleaved positions of both surviving real tabs and ephemeral virtual tabs.
  effect(() => {
    const scope = input.scopeKey?.() ?? "";
    const real = input.realTabs();
    untracked(() => {
      if (syncScope(scope, real)) return;
      const current = ordered();
      const next = reconcile(current, real);
      if (next.length !== current.length || next.some((id, idx) => id !== current[idx])) {
        ordered.set(next);
        persist(next, activeVirtual());
      }
    });
  });

  // Selecting or revealing a real file externally (from search, link, or Git) clears
  // activeVirtual, while closing a background file tab leaves the active virtual tab intact.
  effect(() => {
    const scope = input.scopeKey?.() ?? "";
    const selected = input.selectedReal();
    const revealNonce = input.revealNonce();
    const tabs = input.realTabs();
    untracked(() => {
      if (scope !== seenScope) return;
      const revealed = revealNonce !== undefined && revealNonce !== lastRevealNonce;
      const switchedExplicitly = selected !== null
        && selected !== lastSelected
        && (lastSelected === null || tabs.includes(lastSelected));
      lastSelected = selected;
      lastRevealNonce = revealNonce;
      if (revealNonce !== undefined) fileRevealNonce.set(revealNonce);
      if ((revealed || switchedExplicitly) && activeVirtual() !== null) {
        activeVirtual.set(null);
        persist(ordered(), null);
      }
    });
  });

  function openVirtualTab(id: string, focus = true) {
    syncScope();
    let next = untracked(ordered);
    if (!next.includes(id)) {
      next = [...next, id];
      ordered.set(next);
    }
    if (focus) {
      activeVirtual.set(id);
      persist(next, id);
    } else {
      persist(next, untracked(activeVirtual));
    }
  }

  function closeTab(id: string) {
    if (isVirtualTab(id)) {
      const current = untracked(ordered);
      const index = current.indexOf(id);
      if (index < 0) return;
      const next = current.filter((item) => item !== id);
      ordered.set(next);
      let nextActive = untracked(activeVirtual);
      if (nextActive === id) {
        const neighbor = next[Math.min(index, next.length - 1)] ?? null;
        if (neighbor && isVirtualTab(neighbor)) {
          nextActive = neighbor;
          activeVirtual.set(neighbor);
        } else {
          nextActive = null;
          activeVirtual.set(null);
          if (neighbor) input.onSelectReal(neighbor);
        }
      }
      persist(next, nextActive);
      return;
    }
    input.onCloseReal(id);
  }

  function replaceTab(fromId: string, toId: string) {
    const current = untracked(ordered);
    const without = current.filter((item) => item !== toId);
    const index = without.indexOf(fromId);
    let next: string[];
    if (index < 0) {
      next = [...without, toId];
    } else {
      next = [...without];
      next[index] = toId;
    }
    ordered.set(next);
    let nextActive = untracked(activeVirtual);
    if (nextActive === fromId) {
      nextActive = toId;
      activeVirtual.set(toId);
    }
    persist(next, nextActive);
  }

  function selectTab(id: string) {
    if (isVirtualTab(id)) {
      activeVirtual.set(id);
      persist(untracked(ordered), id);
    } else {
      activeVirtual.set(null);
      persist(untracked(ordered), null);
      input.onSelectReal(id);
    }
  }

  function reorderTabs(ids: string[]) {
    ordered.set(ids);
    persist(ids, untracked(activeVirtual));
    const nextReal = ids.filter((id) => !isVirtualTab(id));
    const currentReal = untracked(input.realTabs);
    if (nextReal.length !== currentReal.length || nextReal.some((id, idx) => id !== currentReal[idx])) {
      input.onReorderReal(nextReal);
    }
  }

  function resetVirtualTabs() {
    const next = untracked(ordered).filter((id) => !isVirtualTab(id));
    ordered.set(next);
    activeVirtual.set(null);
    persist(next, null);
  }

  function clearActiveVirtual() {
    if (untracked(activeVirtual) === null) return;
    activeVirtual.set(null);
    persist(untracked(ordered), null);
  }

  return {
    allOpenTabs: ordered,
    virtualTabs,
    activeTabId,
    activeFilePath,
    fileRevealNonce,
    openVirtualTab,
    closeTab,
    replaceTab,
    selectTab,
    reorderTabs,
    resetVirtualTabs,
    clearActiveVirtual,
  };
}
