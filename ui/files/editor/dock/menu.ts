import type { DockAreaLayout } from "nsh/base";
import { Menu } from "nsh/desktop";
import type { BufferStore } from "../buffer-store";
import { groupsOf } from "./layout";
import { isBufferTab } from "../tabs";

export interface EditorTabMenuInput {
  id: string;
  at?: { x: number; y: number };
  layout: DockAreaLayout;
  openTabs: readonly string[];
  pinned: ReadonlySet<string>;
  multiGroup: boolean;
  buffers: BufferStore;
  onTogglePin: (id: string) => void;
  onRequestCloseTab: (id: string) => void;
  onRequestCloseTabs?: (ids: string[]) => void;
  onRequestCloseOthers?: (keepId: string) => void;
  onSplit: (id: string, axis: "horizontal" | "vertical") => void;
  onSplitClone?: (id: string, axis: "horizontal" | "vertical") => void;
  onOpenSidePreview?: (id: string) => void;
  canSidePreview?: boolean;
  onMergeGroup: (id: string) => void;
  onRevealInFiles?: (id: string) => void;
  onRevealInFinder?: (id: string) => void;
  canRevealInFinder?: (id: string) => boolean;
  onOpenWithDefaultApp?: (id: string) => void;
  canOpenWithDefaultApp?: (id: string) => boolean;
  onDownload?: (id: string) => void;
  canDownload?: (id: string) => boolean;
  onCopyPath?: (id: string) => void;
  onCopyRelativePath?: (id: string) => void;
  onShowGitHistory?: (id: string) => void;
  onCompareWithBranch?: (id: string) => void;
  onRequestReload: (id: string) => void;
}

/** Opens the context menu for an editor tab in `EditorDock`. */
export function openEditorTabMenu(input: EditorTabMenuInput) {
  const { id, at, layout, openTabs, pinned, multiGroup, buffers } = input;
  const group = groupsOf(layout.center).find((g) => g.panels.includes(id));
  const panels = group?.panels ?? openTabs;
  const isPinned = pinned.has(id);
  const index = panels.indexOf(id);
  const leftTabs = (index > 0 ? panels.slice(0, index) : []).filter((panel) => !pinned.has(panel));
  const rightTabs = (index >= 0 && index < panels.length - 1 ? panels.slice(index + 1) : []).filter((panel) => !pinned.has(panel));
  const otherTabs = panels.filter((panel) => panel !== id && !pinned.has(panel));
  const allTabs = panels.filter((panel) => !pinned.has(panel));
  const canSplit = panels.length >= 2;
  const virtual = !isBufferTab(id);
  const entry = virtual ? undefined : buffers.entry(id);
  const canSplitClone = !canSplit && !virtual && !!input.onSplitClone && !!entry && !entry.readOnly();
  void Menu.popup([
    { label: isPinned ? "Unpin tab" : "Pin tab", symbol: isPinned ? "pin.slash" : "pin", onSelect: () => input.onTogglePin(id) },
    { type: "separator" as const },
    { label: "Close tab", symbol: "xmark", onSelect: () => input.onRequestCloseTab(id) },
    ...(input.onRequestCloseTabs ? [
      { label: "Close other tabs", disabled: otherTabs.length === 0, onSelect: () => input.onRequestCloseTabs!(otherTabs) },
      { label: "Close tabs to the left", disabled: leftTabs.length === 0, onSelect: () => input.onRequestCloseTabs!(leftTabs) },
      { label: "Close tabs to the right", disabled: rightTabs.length === 0, onSelect: () => input.onRequestCloseTabs!(rightTabs) },
      { label: "Close all tabs", disabled: allTabs.length === 0, onSelect: () => input.onRequestCloseTabs!(allTabs) },
    ] : input.onRequestCloseOthers && otherTabs.length > 0
      ? [{ label: "Close other tabs", onSelect: () => input.onRequestCloseOthers!(id) }]
      : []),
    { type: "separator" as const },
    {
      label: "Split right",
      symbol: "rectangle.split.2x1",
      disabled: !canSplit && !canSplitClone,
      onSelect: () => { if (canSplit) input.onSplit(id, "horizontal"); else input.onSplitClone?.(id, "horizontal"); },
    },
    {
      label: "Split down",
      symbol: "rectangle.split.1x2",
      disabled: !canSplit && !canSplitClone,
      onSelect: () => { if (canSplit) input.onSplit(id, "vertical"); else input.onSplitClone?.(id, "vertical"); },
    },
    ...(input.canSidePreview && input.onOpenSidePreview
      ? [{ label: "Open preview to the side", symbol: "eye", onSelect: () => input.onOpenSidePreview!(id) }]
      : []),
    ...(multiGroup ? [{ label: "Merge pane", symbol: "rectangle.compress.vertical", onSelect: () => input.onMergeGroup(id) }] : []),
    ...(!virtual ? [
      { type: "separator" as const },
      ...(input.onRevealInFiles ? [{ label: "Reveal in Files", symbol: "list.bullet.rectangle", onSelect: () => input.onRevealInFiles!(id) }] : []),
      ...(input.onShowGitHistory ? [{ label: "Show Git History", symbol: "clock.arrow.circlepath", onSelect: () => input.onShowGitHistory!(id) }] : []),
      ...(input.onCompareWithBranch ? [{ label: "Compare with Branch or Tag…", symbol: "arrow.triangle.branch", onSelect: () => input.onCompareWithBranch!(id) }] : []),
      ...(input.onRevealInFinder && (input.canRevealInFinder?.(id) ?? true)
        ? [{ label: "Reveal in Finder", symbol: "folder", onSelect: () => input.onRevealInFinder!(id) }]
        : []),
      ...(input.onOpenWithDefaultApp && (input.canOpenWithDefaultApp?.(id) ?? true)
        ? [{ label: "Open with default app", symbol: "arrow.up.right.square", onSelect: () => input.onOpenWithDefaultApp!(id) }]
        : []),
      ...(input.onDownload && (input.canDownload?.(id) ?? true)
        ? [{ label: "Download…", symbol: "arrow.down.circle", onSelect: () => input.onDownload!(id) }]
        : []),
      ...(input.onCopyPath ? [{ label: "Copy path", symbol: "doc.on.doc", onSelect: () => input.onCopyPath!(id) }] : []),
      ...(input.onCopyRelativePath ? [{ label: "Copy relative path", symbol: "doc.on.doc", onSelect: () => input.onCopyRelativePath!(id) }] : []),
      { label: "Reload from disk", symbol: "arrow.clockwise", disabled: !entry, onSelect: () => input.onRequestReload(id) },
    ] : []),
  ], at);
}
