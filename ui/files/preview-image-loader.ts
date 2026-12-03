import { batch, cleanup, effect, signal, untracked } from "nsh";
import type { TextViewDocument } from "nsh/base";
import { collectDocumentImages, isLocalImageReference, resolveDocumentImagePath } from "./preview-images";
import type { PreviewKind } from "./preview-kind";

/**
 * Resolves relative local image references in Markdown and HTML previews via
 * `resolvePreviewUrl`, preserving cached URLs across in-memory edits while
 * silently re-validating them when workspace files change, the user refreshes,
 * or the preview tab becomes active again.
 *
 * Updates `resolvedImages` and `failedImages` only for entries whose resolved
 * URL or error state actually changed so unchanged images never flicker.
 */
export function createPreviewImageLoader(input: {
  kind: () => PreviewKind;
  filePath: () => string;
  active: () => boolean;
  document: () => TextViewDocument | null;
  resolvePreviewUrl: () => ((path: string) => Promise<string> | undefined) | undefined;
  refreshKey: () => number;
}) {
  const resolvedImages = signal<ReadonlyMap<string, string>>(new Map());
  const failedImages = signal<ReadonlySet<string>>(new Set());

  let attemptedImages = new Set<string>();
  let imageScope = "";
  let lastRefreshKey: number | null = null;
  let wasInactive = false;
  let pendingRefresh = false;
  let generation = 0;
  let alive = true;
  cleanup(() => { alive = false; generation++; });

  effect(() => {
    const doc = input.document();
    const docPath = input.filePath();
    const resolver = input.resolvePreviewUrl();
    const active = input.active();
    const refreshKey = input.refreshKey();
    const scope = `${input.kind()}\0${docPath}`;

    let forceRevalidate = false;
    if (scope !== imageScope) {
      imageScope = scope;
      lastRefreshKey = refreshKey;
      wasInactive = !active;
      pendingRefresh = false;
      generation++;
      attemptedImages = new Set<string>();
      untracked(() => {
        batch(() => {
          if (resolvedImages().size > 0) resolvedImages.set(new Map());
          if (failedImages().size > 0) failedImages.set(new Set());
        });
      });
    } else {
      if (lastRefreshKey !== null && refreshKey !== lastRefreshKey) {
        lastRefreshKey = refreshKey;
        if (active) forceRevalidate = true;
        else pendingRefresh = true;
      }
      if (!active) {
        wasInactive = true;
      } else if (wasInactive) {
        wasInactive = false;
        pendingRefresh = false;
        forceRevalidate = true;
      } else if (pendingRefresh) {
        pendingRefresh = false;
        forceRevalidate = true;
      }
    }

    if (!doc) return;
    const images = collectDocumentImages(doc);
    const activeSources = new Set(images.map((image) => image.src));

    // Prune image entries removed during edits so caches stay bounded.
    untracked(() => {
      for (const key of attemptedImages) {
        if (!activeSources.has(key)) attemptedImages.delete(key);
      }
      const curResolved = resolvedImages();
      if ([...curResolved.keys()].some((key) => !activeSources.has(key))) {
        const pruned = new Map<string, string>();
        for (const [k, v] of curResolved) if (activeSources.has(k)) pruned.set(k, v);
        resolvedImages.set(pruned);
      }
      const curFailed = failedImages();
      if ([...curFailed].some((key) => !activeSources.has(key))) {
        const pruned = new Set<string>();
        for (const k of curFailed) if (activeSources.has(k)) pruned.add(k);
        failedImages.set(pruned);
      }
    });

    const pendingTargets: Array<{ rawSrc: string; targetPath: string }> = [];
    const immediateFailed: string[] = [];
    const seen = new Set<string>();
    for (const image of images) {
      const rawSrc = image.src;
      if (seen.has(rawSrc) || !isLocalImageReference(rawSrc)) continue;
      seen.add(rawSrc);
      if (!forceRevalidate && attemptedImages.has(rawSrc)) continue;
      attemptedImages.add(rawSrc);
      const targetPath = docPath ? resolveDocumentImagePath(docPath, rawSrc) : null;
      if (!targetPath || !resolver) {
        immediateFailed.push(rawSrc);
        continue;
      }
      pendingTargets.push({ rawSrc, targetPath });
    }

    if (immediateFailed.length > 0) {
      const curFailed = untracked(failedImages);
      if (immediateFailed.some((rawSrc) => !curFailed.has(rawSrc))) {
        failedImages.update((current) => {
          const next = new Set(current);
          for (const rawSrc of immediateFailed) next.add(rawSrc);
          return next;
        });
      }
    }
    if (pendingTargets.length === 0 || !resolver) return;

    const tokenId = forceRevalidate ? ++generation : generation;
    // Resolve local images with bounded concurrency (2) and flush updates in a
    // single batch so multi-image documents do not flood INTERACTIVE_POOL or
    // trigger O(N^2) TextView AST rewrites.
    void (async () => {
      const found = new Map<string, string>();
      const failed: string[] = [];
      let cursor = 0;
      const worker = async () => {
        while (cursor < pendingTargets.length && alive && tokenId === generation) {
          const item = pendingTargets[cursor++];
          try {
            const pending = resolver(item.targetPath);
            const url = pending ? await pending : "";
            if (!alive || tokenId !== generation) return;
            if (url) found.set(item.rawSrc, url);
            else failed.push(item.rawSrc);
          } catch {
            if (!alive || tokenId !== generation) return;
            failed.push(item.rawSrc);
          }
        }
      };
      const workers = Math.min(2, pendingTargets.length);
      await Promise.all(Array.from({ length: workers }, () => worker()));
      if (!alive || tokenId !== generation) return;

      batch(() => {
        const curResolved = untracked(resolvedImages);
        const curFailed = untracked(failedImages);

        let resolvedChanged = false;
        const nextResolved = new Map(curResolved);
        for (const [rawSrc, url] of found) {
          if (!attemptedImages.has(rawSrc)) continue;
          if (nextResolved.get(rawSrc) !== url) {
            nextResolved.set(rawSrc, url);
            resolvedChanged = true;
          }
        }
        for (const rawSrc of failed) {
          if (nextResolved.delete(rawSrc)) resolvedChanged = true;
        }
        if (resolvedChanged) resolvedImages.set(nextResolved);

        let failedChanged = false;
        const nextFailed = new Set(curFailed);
        for (const rawSrc of found.keys()) {
          if (nextFailed.delete(rawSrc)) failedChanged = true;
        }
        for (const rawSrc of failed) {
          if (!attemptedImages.has(rawSrc)) continue;
          if (!nextFailed.has(rawSrc)) {
            nextFailed.add(rawSrc);
            failedChanged = true;
          }
        }
        if (failedChanged) failedImages.set(nextFailed);
      });
    })();
  });

  return { resolvedImages, failedImages };
}
