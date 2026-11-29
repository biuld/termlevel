import { signal, type Signal } from "nsh";
import type { SearchHandoffState } from "../../search/types";

/** Ephemeral in-memory Search Tab anchored to a group (or "" for Ungrouped). */
export interface SearchTabState {
  open: boolean;
  showing: boolean;
  handoff: SearchHandoffState | null;
  revision: number;
}

export function createSearchTabs() {
  const tabs = signal<Record<string, SearchTabState>>({});
  let revision = 0;

  return {
    tabs: tabs as Signal<Record<string, SearchTabState>>,
    open(key: string, handoff: SearchHandoffState | null = null) {
      tabs.update((all) => ({
        ...all,
        [key]: {
          open: true,
          showing: true,
          handoff: handoff ?? all[key]?.handoff ?? null,
          revision: ++revision,
        },
      }));
    },
    show(key: string) {
      tabs.update((all) => {
        const existing = all[key];
        if (!existing?.open) return all;
        return { ...all, [key]: { ...existing, showing: true } };
      });
    },
    hide(key: string) {
      tabs.update((all) => {
        const existing = all[key];
        if (!existing?.showing) return all;
        return { ...all, [key]: { ...existing, showing: false } };
      });
    },
    hideAll() {
      tabs.update((all) => {
        let changed = false;
        const next: Record<string, SearchTabState> = {};
        for (const [k, v] of Object.entries(all)) {
          if (v.showing) {
            changed = true;
            next[k] = { ...v, showing: false };
          } else {
            next[k] = v;
          }
        }
        return changed ? next : all;
      });
    },
    updateHandoff(key: string, handoff: SearchHandoffState) {
      tabs.update((all) => {
        const existing = all[key];
        if (!existing?.open) return all;
        return { ...all, [key]: { ...existing, handoff } };
      });
    },
    close(key: string) {
      tabs.update((all) => {
        if (!(key in all)) return all;
        const copy = { ...all };
        delete copy[key];
        return copy;
      });
    },
    forget(key: string) {
      tabs.update((all) => {
        if (!(key in all)) return all;
        const copy = { ...all };
        delete copy[key];
        return copy;
      });
    },
  };
}

export type SearchTabsController = ReturnType<typeof createSearchTabs>;
