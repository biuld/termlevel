import { batch, cleanup, effect, signal, untracked, type ViewRef } from "nsh";
import type { TreeRef } from "nsh/base";
import { parentDirectories } from "../../shared/format";
import { hasTreeItem, isMarker, rememberExpanded, type FileTree } from "../tree";

interface PendingTreeReveal {
  path: string;
  nonce: number;
  focus: boolean;
}

function hasHiddenSegment(path: string): boolean {
  return path.split("/").some((part) => part.startsWith("."));
}

/**
 * Coordinates automatic (Auto-focus active file) and manual locate/reveal of
 * the active file in the lazy-loaded Files tree: expands missing ancestor
 * folders, waits until their listings populate the tree, and centers the target
 * row vertically in the tree viewport.
 */
export function createTreeRevealController(input: {
  scopeKey: () => string;
  autoFocus: () => boolean;
  treeVisible: () => boolean;
  activeFilePath: () => string | null;
  revealNonce: () => number | undefined;
  expanded: () => readonly string[];
  showHidden: () => boolean;
  tree: () => FileTree;
  hasListing: (directory: string) => boolean;
  treeRef: () => TreeRef | null;
  getRowRef: (path: string) => ViewRef | undefined;
  onShowTree: () => void;
  onExpanded: (paths: string[]) => void;
  onShowHidden: (value: boolean) => void;
  onLoadDirectory: (directory: string) => void;
}) {
  const pending = signal<PendingTreeReveal | null>(null);
  let pendingCenter: { path: string; nonce: number } | null = null;
  let lastCenterNonce = 0;
  let nextNonce = 0;
  let chosenInTree: string | null = null;
  let lastScope = "";
  let lastAutoKey = "";
  let alive = true;
  cleanup(() => { alive = false; pendingCenter = null; });

  function requestReveal(path: string, options: { manual: boolean }) {
    if (!path || isMarker(path)) return;
    if (hasHiddenSegment(path) && !input.showHidden()) {
      if (options.manual) input.onShowHidden(true);
      else return;
    }
    const parents = parentDirectories(path);
    const current = input.expanded();
    const missing = parents.filter((dir) => !current.includes(dir));
    batch(() => {
      if (options.manual) input.onShowTree();
      if (missing.length > 0) {
        const next = rememberExpanded(current, [...current, ...missing]);
        input.onExpanded(next);
      }
      pending.set({ path, nonce: ++nextNonce, focus: options.manual });
    });
    for (const dir of ["", ...parents]) input.onLoadDirectory(dir);
  }

  function revealManual(path: string) {
    untracked(() => requestReveal(path, { manual: true }));
  }

  function noteChosenInTree(path: string) {
    chosenInTree = path;
  }

  function cancelPending() {
    pendingCenter = null;
    if (untracked(pending)) pending.set(null);
  }

  function centerRow(row: ViewRef, nonce: number) {
    lastCenterNonce = nonce;
    row.reveal({ vertical: "center", animated: false });
  }

  function notifyRowMounted(path: string, row: ViewRef) {
    const target = pendingCenter;
    if (!target || target.path !== path) return;
    pendingCenter = null;
    const targetNonce = target.nonce;
    lastCenterNonce = targetNonce;
    queueMicrotask(() => {
      if (!alive || lastCenterNonce !== targetNonce) return;
      if (input.getRowRef(path) !== row) return;
      row.reveal({ vertical: "center", animated: false });
    });
  }

  // Track only navigation/visibility transitions so manually collapsing folders
  // never fights the user by re-expanding them immediately.
  effect(() => {
    const scope = input.scopeKey();
    const auto = input.autoFocus();
    const visible = input.treeVisible();
    const active = input.activeFilePath();
    const externalNonce = input.revealNonce();
    untracked(() => {
      if (scope !== lastScope) {
        lastScope = scope;
        pending.set(null);
        pendingCenter = null;
        chosenInTree = null;
        lastAutoKey = "";
      }
      if (!visible || !active) {
        if (!visible) {
          lastAutoKey = "";
          pendingCenter = null;
        }
        return;
      }
      if (!auto) {
        lastAutoKey = "";
        return;
      }
      const key = `${scope}\0${active}\0${externalNonce ?? ""}`;
      if (chosenInTree === active) {
        chosenInTree = null;
        lastAutoKey = key;
        return;
      }
      if (key === lastAutoKey) return;
      lastAutoKey = key;
      if (pending()?.path === active) return;
      requestReveal(active, { manual: false });
    });
  });

  // Flush the pending reveal once the Tree ref is mounted and the target row
  // exists in `tree().items` (deferring via microtask so prop updates land first).
  effect(() => {
    const request = pending();
    const ref = input.treeRef();
    const visible = input.treeVisible();
    const currentTree = input.tree();
    if (!request || !visible || !ref) return;
    if (hasTreeItem(currentTree.items, request.path)) {
      untracked(() => pending.set(null));
      const targetNonce = request.nonce;
      queueMicrotask(() => {
        if (!alive) return;
        const currentRef = untracked(input.treeRef);
        if (!currentRef || currentRef !== ref) return;
        const newer = untracked(pending);
        if (newer && newer.nonce !== targetNonce) return;
        const existingRow = input.getRowRef(request.path);
        if (existingRow) {
          pendingCenter = null;
          centerRow(existingRow, targetNonce);
        } else {
          pendingCenter = { path: request.path, nonce: targetNonce };
          lastCenterNonce = targetNonce;
          currentRef.revealItem(request.path);
        }
        if (request.focus) currentRef.focus();
      });
      return;
    }
    const required = ["", ...parentDirectories(request.path)];
    if (required.every((dir) => input.hasListing(dir))) {
      untracked(() => pending.set(null));
    }
  });

  return {
    revealManual,
    noteChosenInTree,
    cancelPending,
    notifyRowMounted,
  };
}
