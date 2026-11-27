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
  const toItems = (level: Map<string, TreeNode<T>>): TreeItem[] => [...level.values()]
    .sort((a, b) => {
      const aFolder = a.children.size > 0;
      const bFolder = b.children.size > 0;
      if (aFolder !== bFolder) return aFolder ? -1 : 1;
      return a.name.localeCompare(b.name);
    })
    .map((node) => {
      if (node.children.size > 0) {
        const id = `dir:${node.path}`;
        folders.push(id);
        return { id, label: node.name, children: toItems(node.children) };
      }
      const id = `file:${node.path}`;
      files.push(id);
      if (node.item) byId.set(id, node.item);
      return { id, label: node.name };
    });
  return { items: toItems(root), folders, files, byId };
}

/** Groups working-tree changes into a directory tree. */
export function buildTree(changes: GitChange[]) {
  const tree = buildPathTree(changes);
  return { items: tree.items, folders: tree.folders, files: tree.files, changes: tree.byId };
}
