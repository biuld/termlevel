import type { DockAreaLayout, DockNode } from "nsh/base";
import { isRemoteHost, splitHostKey } from "../../../hosts";
import { pathBasename, pathDirname } from "../../../shared/format";

export type DockTabsNode = Extract<DockNode, { type: "tabs" }>;
export type DockSplitNode = Extract<DockNode, { type: "split" }>;

/** All tab groups of `node` in tree order (left to right, top to bottom). */
export function groupsOf(node: DockNode): DockTabsNode[] {
  return node.type === "tabs" ? [node] : node.children.flatMap(groupsOf);
}

/** All panel keys present in `layout`, in tree order. */
export function panelsOf(layout: DockAreaLayout): string[] {
  return groupsOf(layout.center).flatMap((group) => group.panels);
}

/** The tab group currently holding `panel`. */
export function groupOf(layout: DockAreaLayout, panel: string): DockTabsNode | undefined {
  return groupsOf(layout.center).find((group) => group.panels.includes(panel));
}

export function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameNode(a: DockNode | undefined, b: DockNode | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.type !== b.type) return false;
  if (a.type === "tabs" && b.type === "tabs") {
    return (a.activeIndex ?? 0) === (b.activeIndex ?? 0) && sameStringList(a.panels, b.panels);
  }
  if (a.type === "split" && b.type === "split") {
    if (a.axis !== b.axis || a.children.length !== b.children.length) return false;
    const aSizes = a.sizes;
    const bSizes = b.sizes;
    if ((aSizes?.length ?? 0) !== (bSizes?.length ?? 0)) return false;
    if (aSizes && bSizes) {
      for (let i = 0; i < aSizes.length; i++) if (aSizes[i] !== bSizes[i]) return false;
    }
    for (let i = 0; i < a.children.length; i++) {
      if (!sameNode(a.children[i], b.children[i])) return false;
    }
    return true;
  }
  return false;
}

/** Whether two dock layouts have identical structure, sizes and active indices. */
export function sameLayout(a: DockAreaLayout, b: DockAreaLayout): boolean {
  if (a === b) return true;
  return sameNode(a.center, b.center)
    && a.left === b.left
    && a.right === b.right
    && a.bottom === b.bottom;
}

function mapGroups(node: DockNode, fn: (group: DockTabsNode) => DockTabsNode): DockNode {
  return node.type === "tabs" ? fn(node) : { ...node, children: node.children.map((child) => mapGroups(child, fn)) };
}

function dropEmpty(node: DockNode): DockNode | undefined {
  if (node.type === "tabs") return node.panels.length > 0 ? node : undefined;
  const children: DockNode[] = [];
  const sizes: (number | null)[] = [];
  node.children.forEach((child, index) => {
    const kept = dropEmpty(child);
    if (kept) {
      children.push(kept);
      sizes.push(node.sizes?.[index] ?? null);
    }
  });
  if (children.length === 0) return undefined;
  if (children.length === 1) return children[0];
  return { ...node, children, sizes: children.length === node.children.length ? node.sizes : children.map(() => null) };
}

function prune(node: DockNode, keep: Set<string>): DockNode {
  if (node.type === "split") return { ...node, children: node.children.map((child) => prune(child, keep)) };
  const panels = node.panels.filter((panel) => keep.has(panel));
  const shown = node.panels[node.activeIndex ?? 0];
  const at = shown !== undefined ? panels.indexOf(shown) : -1;
  return { ...node, panels, activeIndex: at >= 0 ? at : Math.max(0, Math.min(node.activeIndex ?? 0, panels.length - 1)) };
}

function replaceNode(node: DockNode, target: DockNode, next: DockNode): DockNode {
  if (node === target) return next;
  return node.type === "split" ? { ...node, children: node.children.map((child) => replaceNode(child, target, next)) } : node;
}

function parentOf(node: DockNode, child: DockNode): DockSplitNode | undefined {
  if (node.type !== "split") return undefined;
  if (node.children.includes(child)) return node;
  for (const item of node.children) {
    const found = parentOf(item, child);
    if (found) return found;
  }
  return undefined;
}

/** Keeps pinned tabs grouped at the left of each tab group while preserving relative order. */
export function orderPinnedPanels(layout: DockAreaLayout, pinned: ReadonlySet<string>): DockAreaLayout {
  if (pinned.size === 0) return layout;
  const center = mapGroups(layout.center, (group) => {
    const pinnedList: string[] = [];
    const unpinnedList: string[] = [];
    for (const panel of group.panels) {
      if (pinned.has(panel)) pinnedList.push(panel);
      else unpinnedList.push(panel);
    }
    if (pinnedList.length === 0 || unpinnedList.length === 0) return group;
    const panels = [...pinnedList, ...unpinnedList];
    if (sameStringList(panels, group.panels)) return group;
    const shown = group.panels[group.activeIndex ?? 0];
    const activeIndex = shown !== undefined ? Math.max(0, panels.indexOf(shown)) : 0;
    return { ...group, panels, activeIndex };
  });
  return { ...layout, center };
}

/**
 * Synchronizes a controlled `DockAreaLayout` with the open tab keys and active
 * tab. Closed tabs are pruned and empty splits collapse; new tabs open in the
 * group of `near` (right after it, never before pinned tabs) or the first group;
 * the active tab becomes displayed in its group.
 */
export function syncLayout(
  layout: DockAreaLayout,
  keys: readonly string[],
  active: string | null,
  near?: string | null,
  pinned?: ReadonlySet<string>,
): DockAreaLayout {
  const keep = new Set(keys);
  let center: DockNode = dropEmpty(prune(layout.center, keep)) ?? { type: "tabs", panels: [] };
  const placed = new Set(groupsOf(center).flatMap((group) => group.panels));
  const fresh = keys.filter((key) => !placed.has(key));
  if (fresh.length > 0) {
    const all = groupsOf(center);
    const target = all.find((group) => near != null && group.panels.includes(near))
      ?? all.find((group) => group.panels.length > 0)
      ?? all[0];
    if (!target) {
      center = { type: "tabs", panels: [...fresh], activeIndex: fresh.length - 1 };
    } else {
      center = mapGroups(center, (group) => {
        if (group !== target) return group;
        const at = near != null ? group.panels.indexOf(near) : -1;
        const panels = at >= 0
          ? [...group.panels.slice(0, at + 1), ...fresh, ...group.panels.slice(at + 1)]
          : [...group.panels, ...fresh];
        return { ...group, panels };
      });
    }
  }
  if (active) {
    center = mapGroups(center, (group) => {
      const at = group.panels.indexOf(active);
      return at >= 0 && at !== (group.activeIndex ?? 0) ? { ...group, activeIndex: at } : group;
    });
  }
  const next = { ...layout, center };
  return pinned && pinned.size > 0 ? orderPinnedPanels(next, pinned) : next;
}

/** Moves `panel` out of its tab group into a new sibling group on `axis`. */
export function splitPane(layout: DockAreaLayout, panel: string, axis: "horizontal" | "vertical"): DockAreaLayout | null {
  const group = groupOf(layout, panel);
  if (!group || group.panels.length < 2) return null;
  const remaining = group.panels.filter((item) => item !== panel);
  const shown = group.panels[group.activeIndex ?? 0];
  const at = shown === panel ? Math.min(group.panels.indexOf(panel), remaining.length - 1) : remaining.indexOf(shown);
  const kept: DockTabsNode = { ...group, panels: remaining, activeIndex: Math.max(0, at) };
  const created: DockTabsNode = { type: "tabs", panels: [panel], activeIndex: 0 };
  const parent = parentOf(layout.center, group);
  let center: DockNode;
  if (parent && parent.axis === axis) {
    const index = parent.children.indexOf(group);
    const children = [...parent.children.slice(0, index), kept, created, ...parent.children.slice(index + 1)];
    center = replaceNode(layout.center, parent, { ...parent, children, sizes: children.map(() => null) });
  } else {
    center = replaceNode(layout.center, group, { type: "split", axis, children: [kept, created], sizes: [null, null] });
  }
  return { ...layout, center };
}

/** Merges the tab group holding `panel` into its neighbor group. */
export function closeGroup(layout: DockAreaLayout, panel: string, pinned?: ReadonlySet<string>): DockAreaLayout | null {
  const all = groupsOf(layout.center).filter((group) => group.panels.length > 0);
  const at = all.findIndex((group) => group.panels.includes(panel));
  if (at < 0 || all.length < 2) return null;
  const source = all[at];
  const target = all[at > 0 ? at - 1 : 1];
  const merged = [...target.panels, ...source.panels];
  const next = replaceNode(
    replaceNode(layout.center, source, { ...source, panels: [] }),
    target,
    { ...target, panels: merged, activeIndex: merged.indexOf(panel) },
  );
  const result = { ...layout, center: dropEmpty(next) ?? { type: "tabs", panels: merged, activeIndex: merged.indexOf(panel) } };
  return pinned && pinned.size > 0 ? orderPinnedPanels(result, pinned) : result;
}

/** The group at the top-left corner of the layout (for shared left-side actions). */
export function topLeftGroup(node: DockNode): DockTabsNode | undefined {
  if (node.type === "tabs") return node.panels.length > 0 ? node : undefined;
  for (const child of node.children) {
    const found = topLeftGroup(child);
    if (found) return found;
  }
  return undefined;
}

/** The group at the top-right corner of the layout (for shared right-side actions). */
export function topRightGroup(node: DockNode): DockTabsNode | undefined {
  if (node.type === "tabs") return node.panels.length > 0 ? node : undefined;
  const children = node.axis === "horizontal" ? [...node.children].reverse() : node.children;
  for (const child of children) {
    const found = topRightGroup(child);
    if (found) return found;
  }
  return undefined;
}

/** Labels for open tabs, adding minimal parent folder or host context when basenames collide. */
export function tabDisplayNames(
  paths: readonly string[],
  hostLabel?: (hostId: string) => string | undefined,
): Map<string, { title: string; detail?: string }> {
  const byBase = new Map<string, string[]>();
  for (const path of paths) {
    const raw = splitHostKey(path).raw;
    const base = pathBasename(raw, raw);
    const list = byBase.get(base);
    if (list) list.push(path);
    else byBase.set(base, [path]);
  }
  const labels = new Map<string, { title: string; detail?: string }>();
  for (const path of paths) {
    const { hostId, raw } = splitHostKey(path);
    const title = pathBasename(raw, raw);
    const remoteTag = isRemoteHost(hostId) ? (hostLabel?.(hostId) ?? hostId) : undefined;
    const siblings = byBase.get(title) ?? [];
    if (siblings.length <= 1) {
      labels.set(path, remoteTag ? { title, detail: remoteTag } : { title });
    } else {
      const parent = pathDirname(raw);
      const tail = parent ? pathBasename(parent, parent) : "";
      const folder = tail || parent || "";
      const detail = remoteTag && folder ? `${remoteTag} · ${folder}` : remoteTag || folder || undefined;
      labels.set(path, { title, detail });
    }
  }
  return labels;
}

const LANGUAGES: Record<string, string> = {
  ts: "TypeScript", tsx: "TSX", js: "JavaScript", jsx: "JSX", mjs: "JavaScript", cjs: "JavaScript",
  rs: "Rust", py: "Python", go: "Go", rb: "Ruby", java: "Java", kt: "Kotlin", swift: "Swift",
  c: "C", h: "C", cc: "C++", cpp: "C++", hpp: "C++", cs: "C#", zig: "Zig",
  json: "JSON", jsonc: "JSON", toml: "TOML", yaml: "YAML", yml: "YAML", xml: "XML",
  md: "Markdown", markdown: "Markdown", html: "HTML", htm: "HTML", css: "CSS", scss: "SCSS",
  mmd: "Mermaid", mermaid: "Mermaid",
  sh: "Shell", bash: "Shell", zsh: "Shell", fish: "Fish", sql: "SQL", svg: "SVG", txt: "Plain Text",
};

/** Human-readable language label for the editor status bar. */
export function languageLabel(path: string | null): string {
  if (!path) return "";
  const base = pathBasename(splitHostKey(path).raw).toLowerCase();
  if (base === "dockerfile") return "Dockerfile";
  if (base === "makefile") return "Makefile";
  const dot = base.lastIndexOf(".");
  if (dot < 0 || dot === base.length - 1) return "Plain Text";
  return LANGUAGES[base.slice(dot + 1)] ?? base.slice(dot + 1).toUpperCase();
}
