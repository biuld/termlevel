import { batch, cleanup, effect, signal, untracked } from "nsh";
import { parentDirectories } from "../../shared/format";
import type { VirtualTreeRef } from "../../shared/VirtualTree";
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
 * row vertically via `VirtualTreeRef.revealItem`.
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
  treeRef: () => VirtualTreeRef | null;
  onShowTree: () => void;
  onExpanded: (paths: string[]) => void;
  onShowHidden: (value: boolean) => void;
  onLoadDirectory: (directory: string) => void;
}) {
  const pending = signal<PendingTreeReveal | null>(null);
  let nextNonce = 0;
  let chosenInTree: string | null = null;
  let lastScope = "";
  let lastAutoKey = "";
  let lastExternalNonce: number | undefined;
  let alive = true;
  cleanup(() => { alive = false; });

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
    if (untracked(pending)) pending.set(null);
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
        chosenInTree = null;
        lastAutoKey = "";
        lastExternalNonce = undefined;
      }
      const isExplicitReveal = externalNonce !== undefined && externalNonce !== lastExternalNonce;
      if (!visible || !active) {
        if (!visible) lastAutoKey = "";
        if (!auto && !visible) lastExternalNonce = externalNonce;
        return;
      }
      if (isExplicitReveal) {
        lastExternalNonce = externalNonce;
        chosenInTree = null;
        lastAutoKey = `${scope}\0${active}\0${externalNonce}`;
        if (pending()?.path === active) return;
        requestReveal(active, { manual: false });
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
        currentRef.revealItem(request.path, { viewPosition: 0.5, animated: false });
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
  };
}
