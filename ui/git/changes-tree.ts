import type { TreeItem } from "nsh/base";
import type { GitChange } from "./git-types";

interface TreeNode<T> {
  name: string;
  path: string;
  children: Map<string, TreeNode<T>>;
  item?: T;
}

export interface PathTree<T> {
  items: TreeItem[];
  folders: string[];
  files: string[];
  byId: Map<string, T>;
}

/** Groups repo-relative path entries into a sorted directory tree. */
export function buildPathTree<T extends { path: string }>(entries: readonly T[]): PathTree<T> {
  const root = new Map<string, TreeNode<T>>();
  for (const entry of entries) {
    const parts = entry.path.split("/");
    let level = root;
    let path = "";
    for (let index = 0; index < parts.length; index++) {
      const name = parts[index];
      path = path ? `${path}/${name}` : name;
      let node = level.get(name);
      if (!node) {
        node = { name, path, children: new Map() };
        level.set(name, node);
      }
      if (index === parts.length - 1) node.item = entry;
      level = node.children;
    }
  }
  const folders: string[] = [];
  const files: string[] = [];
  const byId = new Map<string, T>();
  const compactFolder = (start: TreeNode<T>): { node: TreeNode<T>; label: string } => {
    let current = start;
    let label = start.name;
    // Collapse single-child directory chains (e.g. `src/main/java/com/example/app`)
    // into one compact folder node without swallowing files or nodes with items.
    while (!current.item && current.children.size === 1) {
      const only = current.children.values().next().value;
      if (!only || only.children.size === 0 || only.item) break;
      label = `${label}/${only.name}`;
      current = only;
    }
    return { node: current, label };
  };
  const toItems = (level: Map<string, TreeNode<T>>): TreeItem[] => [...level.values()]
    .map((raw) => {
      if (raw.children.size > 0 && !raw.item) {
        const compacted = compactFolder(raw);
        return { folder: true, node: compacted.node, label: compacted.label };
      }
      return { folder: raw.children.size > 0, node: raw, label: raw.name };
    })
    .sort((a, b) => {
      if (a.folder !== b.folder) return a.folder ? -1 : 1;
      return a.label.localeCompare(b.label);
    })
    .map(({ folder, node, label }) => {
      if (folder) {
        const id = `dir:${node.path}`;
        folders.push(id);
        return { id, label, children: toItems(node.children) };
      }
      const id = `file:${node.path}`;
      files.push(id);
      if (node.item) byId.set(id, node.item);
      return { id, label };
    });
  return { items: toItems(root), folders, files, byId };
}

/** Groups working-tree changes into a directory tree. */
export function buildTree(changes: GitChange[]) {
  const tree = buildPathTree(changes);
  return { items: tree.items, folders: tree.folders, files: tree.files, changes: tree.byId };
}
