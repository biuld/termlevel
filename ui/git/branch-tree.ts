import type { TreeItem } from "nsh/base";
import type { GitBranch } from "./git-types";

interface BranchNode {
  name: string;
  prefix: string;
  children: Map<string, BranchNode>;
  branch?: GitBranch;
}

export interface BranchTree {
  items: TreeItem[];
  folders: string[];
}

const SECTIONS: ReadonlyArray<{ id: string; label: string; kind: GitBranch["kind"] }> = [
  { id: "group:local", label: "Local", kind: "local" },
  { id: "group:remote", label: "Remote", kind: "remote" },
  { id: "group:tags", label: "Tags", kind: "tag" },
];

/**
 * Groups Local, Remote, and Tag refs into a slash-hierarchical Tree with
 * single-child prefix folder compaction (e.g. `origin/master` -> `origin` -> `master`,
 * `feature/auth/login` -> `feature/auth` -> `login`).
 */
export function buildBranchTree(branches: readonly GitBranch[]): BranchTree {
  const items: TreeItem[] = [];
  const folders: string[] = [];

  for (const section of SECTIONS) {
    const members = branches.filter((branch) => branch.kind === section.kind);
    if (!members.length) continue;
    folders.push(section.id);

    const root = new Map<string, BranchNode>();
    for (const branch of members) {
      const parts = branch.name.split("/").filter(Boolean);
      const segments = parts.length > 0 ? parts : [branch.name];
      let level = root;
      let prefix = "";
      for (let index = 0; index < segments.length; index++) {
        const segment = segments[index];
        prefix = prefix ? `${prefix}/${segment}` : segment;
        let node = level.get(segment);
        if (!node) {
          node = { name: segment, prefix, children: new Map() };
          level.set(segment, node);
        }
        if (index === segments.length - 1) node.branch = branch;
        level = node.children;
      }
    }

    const compactFolder = (start: BranchNode): { node: BranchNode; label: string } => {
      let current = start;
      let label = start.name;
      while (!current.branch && current.children.size === 1) {
        const only = current.children.values().next().value;
        if (!only || only.children.size === 0 || only.branch) break;
        label = `${label}/${only.name}`;
        current = only;
      }
      return { node: current, label };
    };

    const toItems = (level: Map<string, BranchNode>): TreeItem[] => {
      const entries: Array<{ folder: boolean; current: boolean; node: BranchNode; label: string }> = [];
      for (const raw of level.values()) {
        if (raw.branch) {
          entries.push({ folder: false, current: raw.branch.current, node: raw, label: raw.name });
        }
        if (raw.children.size > 0) {
          const compacted = raw.branch ? { node: raw, label: raw.name } : compactFolder(raw);
          entries.push({ folder: true, current: false, node: compacted.node, label: compacted.label });
        }
      }
      entries.sort((a, b) => {
        if (a.current !== b.current) return a.current ? -1 : 1;
        if (a.folder !== b.folder) return a.folder ? -1 : 1;
        return a.label.localeCompare(b.label);
      });
      return entries.map(({ folder, node, label }) => {
        if (folder) {
          const id = `folder:${section.kind}:${node.prefix}`;
          folders.push(id);
          return { id, label, children: toItems(node.children) };
        }
        return { id: `branch:${node.branch!.fullName}`, label };
      });
    };

    items.push({
      id: section.id,
      label: `${section.label} · ${members.length}`,
      children: toItems(root),
    });
  }

  return { items, folders };
}
