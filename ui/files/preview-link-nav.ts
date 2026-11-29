import { signal, untracked, type ViewRef } from "nsh";
import { Runtime } from "termlevel/native";
import { isRemoteHost, qualifyHostKey } from "../hosts";
import { errorMessage } from "../shared/format";
import type { BufferStore } from "./editor/buffer-store";
import {
  classifyMarkdownLink,
  lookupAnchorTarget,
  type MarkdownFileOpenRequest,
  type PendingPreviewAnchor,
} from "./preview-links";
import type { FilesTransport } from "./types";

export type LinkNotifyFn = (level: "info" | "error", title: string, body: string) => void;

export interface PendingAnchorTracker {
  set(path: string, anchor: string): void;
  forPath(path: string): { anchor: string; nonce: number } | null;
  consume(path: string, nonce: number): void;
}

/** Tracks a one-shot `#anchor` scroll target when opening another preview tab via a Markdown link. */
export function createPendingAnchorTracker(): PendingAnchorTracker {
  const pending = signal<PendingPreviewAnchor | null>(null);
  let nonce = 0;
  return {
    set(path: string, anchor: string) {
      if (!path || !anchor.trim()) return;
      pending.set({ path, anchor, nonce: ++nonce });
    },
    forPath(path: string) {
      const current = pending();
      if (!current || current.path !== path) return null;
      return { anchor: current.anchor, nonce: current.nonce };
    },
    consume(path: string, id: number) {
      const current = untracked(pending);
      if (current && current.path === path && current.nonce === id) pending.set(null);
    },
  };
}

export interface PreviewAnchorRegistry {
  register(keys: readonly string[], ref: ViewRef): () => void;
  scrollTo(fragment: string, animated?: boolean): Promise<boolean>;
  schedulePending(anchor: string, onDone: () => void): void;
  clearPending(): void;
}

/** Maps rendered heading/footnote anchor markers to their `ViewRef`s and coordinates scrolling. */
export function createPreviewAnchorRegistry(scroll: {
  scrollToTop(animated?: boolean): void;
  scrollToAnchor(target: ViewRef, animated?: boolean): Promise<boolean>;
}): PreviewAnchorRegistry {
  const refs = new Map<string, ViewRef>();
  let waiting: { anchor: string; onDone: () => void } | null = null;

  async function scrollTo(fragment: string, animated = false): Promise<boolean> {
    if (!fragment.trim()) {
      scroll.scrollToTop(animated);
      return true;
    }
    const target = lookupAnchorTarget(fragment, refs);
    if (!target) return false;
    return scroll.scrollToAnchor(target, animated);
  }

  function tryFlushWaiting() {
    if (!waiting) return;
    const current = waiting;
    const target = current.anchor.trim() ? lookupAnchorTarget(current.anchor, refs) : null;
    if (current.anchor.trim() && !target) return;
    waiting = null;
    queueMicrotask(() => {
      if (!current.anchor.trim()) {
        scroll.scrollToTop(false);
        current.onDone();
      } else if (target) {
        void scroll.scrollToAnchor(target, false).finally(current.onDone);
      }
    });
  }

  return {
    register(keys, ref) {
      for (const key of keys) {
        if (key && !refs.has(key)) refs.set(key, ref);
      }
      tryFlushWaiting();
      return () => {
        for (const key of keys) {
          if (refs.get(key) === ref) refs.delete(key);
        }
      };
    },
    scrollTo,
    schedulePending(anchor, onDone) {
      waiting = { anchor, onDone };
      tryFlushWaiting();
    },
    clearPending() {
      waiting = null;
    },
  };
}

/** Dispatches a `TextView` link press across anchors, external URLs, and local files. */
export async function dispatchMarkdownLink(input: {
  rawUrl: string;
  filePath: string;
  linkSchemes?: string;
  anchors: PreviewAnchorRegistry;
  onOpenExternalUrl?: (url: string) => void | Promise<void>;
  onOpenFileLink?: (request: MarkdownFileOpenRequest) => void | Promise<void>;
  onOpenTab?: (path: string) => void;
  onLinkNotice?: (level: "info" | "error", title: string, body: string) => void;
}): Promise<void> {
  const target = classifyMarkdownLink(input.rawUrl, input.filePath);
  if (!target) return;
  switch (target.kind) {
    case "anchor": {
      const ok = await input.anchors.scrollTo(target.anchor, false);
      if (!ok && target.anchor.trim()) {
        input.onLinkNotice?.("info", "Section not found", `#${target.anchor}`);
      }
      return;
    }
    case "external": {
      try {
        if (input.onOpenExternalUrl) {
          await input.onOpenExternalUrl(target.url);
          return;
        }
        await Runtime.openUrl(target.url, input.linkSchemes?.trim() ? input.linkSchemes : null);
      } catch (error) {
        input.onLinkNotice?.("error", "Could not open link", errorMessage(error, "The URL cannot be opened."));
      }
      return;
    }
    case "file-uri": {
      if (input.onOpenFileLink) {
        await input.onOpenFileLink({
          path: target.path,
          absolute: true,
          isDirectoryHint: target.isDirectoryHint,
          line: target.line,
          column: target.column,
          anchor: target.anchor,
        });
      }
      return;
    }
    case "local-file": {
      if (input.onOpenFileLink) {
        await input.onOpenFileLink({
          path: target.path,
          isDirectoryHint: target.isDirectoryHint,
          line: target.line,
          column: target.column,
          anchor: target.anchor,
        });
      } else if (input.onOpenTab && target.path) {
        input.onOpenTab(target.path);
      }
      return;
    }
    case "blocked": {
      input.onLinkNotice?.("info", "Link blocked", target.reason);
      return;
    }
  }
}

function isDocumentPreviewPath(path: string): boolean {
  const lower = path.toLowerCase();
  const ext = lower.slice(lower.lastIndexOf(".") + 1);
  return ["md", "markdown", "mdown", "mkd", "mkdn", "html", "htm"].includes(ext);
}

/** Handles local file and `file://` links clicked inside a group Files Markdown/HTML preview. */
export async function openGroupMarkdownFileLink(input: {
  request: MarkdownFileOpenRequest;
  root: string;
  transport?: FilesTransport;
  buffers: BufferStore;
  anchors: PendingAnchorTracker;
  notify: LinkNotifyFn;
  openTab: (path: string) => void;
  revealFile?: (path: string, line?: number, column?: number) => boolean;
  revealDirectory: (path: string) => void;
  setPreviewMode?: (path: string, enabled: boolean) => void;
  openStandaloneFile?: (path: string, line?: number, column?: number, preview?: boolean) => boolean;
}): Promise<void> {
  const { request, root, transport, buffers, anchors, notify } = input;
  let relativePath = request.path;

  if (request.absolute) {
    if (transport?.remote) {
      notify("info", "Link unavailable", "Local file:// links cannot be opened on a remote host.");
      return;
    }
    let mapped: string | null = null;
    if (transport?.relative && root) {
      try {
        mapped = await transport.relative(root, request.path);
      } catch {
        mapped = null;
      }
    }
    if (mapped === null) {
      if (transport?.statAbsolute) {
        try {
          const stat = await transport.statAbsolute(request.path);
          if (!stat.exists) { notify("info", "Link target not found", request.path); return; }
          if (stat.kind === "directory") { notify("info", "Folder outside group", request.path); return; }
        } catch {
          notify("info", "Link target not found", request.path);
          return;
        }
      } else if (request.isDirectoryHint) {
        notify("info", "Folder outside group", request.path);
        return;
      }
      const keepPreview = request.line == null && isDocumentPreviewPath(request.path);
      if (!input.openStandaloneFile?.(request.path, request.line, request.column, keepPreview)) {
        notify("info", "Link outside group", request.path);
      }
      return;
    }
    relativePath = mapped;
  }

  if (!relativePath) {
    if (request.isDirectoryHint) input.revealDirectory("");
    return;
  }

  if (transport?.stat && root) {
    try {
      const stat = await transport.stat(root, relativePath);
      if (!stat.exists) { notify("info", "Link target not found", relativePath); return; }
      if (stat.kind === "directory") { input.revealDirectory(relativePath); return; }
    } catch {
      notify("info", "Link target not found", relativePath);
      return;
    }
  } else if (request.isDirectoryHint) {
    input.revealDirectory(relativePath);
    return;
  }

  if (request.line != null) {
    if (input.revealFile?.(relativePath, request.line, request.column)) return;
    input.openTab(relativePath);
    return;
  }

  if (isDocumentPreviewPath(relativePath)) {
    input.setPreviewMode?.(relativePath, true);
    buffers.entry(relativePath)?.previewMode.set(true);
    if (request.anchor) anchors.set(relativePath, request.anchor);
  }
  input.openTab(relativePath);
}

/** Handles local file and `file://` links clicked inside the StandaloneEditor Markdown/HTML preview. */
export async function openStandaloneMarkdownFileLink(input: {
  request: MarkdownFileOpenRequest;
  hostId: string;
  transport: FilesTransport;
  buffers: BufferStore;
  anchors: PendingAnchorTracker;
  notify: LinkNotifyFn;
  setPreviewMode: (key: string, enabled: boolean) => void;
  openFile: (path: string, line?: number, column?: number, hostId?: string) => boolean;
}): Promise<void> {
  const { request, hostId, transport, buffers, anchors, notify } = input;
  if (request.absolute && isRemoteHost(hostId)) {
    notify("info", "Link unavailable", "Local file:// links cannot be opened on a remote host.");
    return;
  }
  if (!request.path) return;

  if (transport.statAbsolute) {
    try {
      const stat = await transport.statAbsolute(request.path);
      if (!stat.exists) { notify("info", "Link target not found", request.path); return; }
      if (stat.kind === "directory") { notify("info", "Folder link", request.path); return; }
    } catch {
      notify("info", "Link target not found", request.path);
      return;
    }
  } else if (request.isDirectoryHint) {
    notify("info", "Folder link", request.path);
    return;
  }

  const key = qualifyHostKey(hostId, request.path);
  if (request.line != null) {
    input.openFile(request.path, request.line, request.column, hostId);
    return;
  }
  if (isDocumentPreviewPath(request.path)) {
    input.setPreviewMode(key, true);
    buffers.entry(key)?.previewMode.set(true);
    if (request.anchor) anchors.set(key, request.anchor);
  }
  input.openFile(request.path, undefined, undefined, hostId);
}
