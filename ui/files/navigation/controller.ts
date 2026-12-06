import { cleanup, computed, effect, signal, untracked, type Signal } from "nsh";
import type { EditorDefinitionRequest, EditorRef } from "nsh/base";
import type { FileSymbolSpan, SearchTransport, SymbolMatch } from "../../search/types";
import type { NotifyFn } from "../../shared/notify";
import type { BufferEntry } from "../editor/buffer-store";
import { createJumpHistory, type JumpLocation } from "./jump-history";
import { extractWordAtRange, resolveDefinitions, type DefinitionCandidate } from "./symbol-nav";
import { extractMarkdownSymbols, isMarkdownOutlinePath } from "./symbol-tree";

export interface EditorNavigationPaneAdapter {
  symbols(): readonly FileSymbolSpan[];
  onDefinitionRequest(ref: EditorRef, req: EditorDefinitionRequest): void;
  onOpenOutline(): void;
  canBack(): boolean;
  canForward(): boolean;
  onBack(): void;
  onForward(): void;
}

/**
 * Coordinates per-file tree-sitter symbols for Breadcrumbs & `⌘⇧O` Symbol Outline,
 * `⌘+Click` / `F12` Go to Definition (same-file + workspace symbols), and the
 * per-scope Back/Forward cursor jump history stack.
 */
export function createEditorNavigation(input: {
  root: () => string;
  fileSymbols?: () => ((root: string, path: string) => Promise<FileSymbolSpan[]>) | undefined;
  searchSymbols?: () => SearchTransport["querySymbolsStream"] | undefined;
  activeEntry: () => BufferEntry | undefined;
  onJumpToLocation: (loc: JumpLocation) => void;
  notify: NotifyFn;
}) {
  const history = createJumpHistory();
  const outlineOpen = signal(false);
  const pickerWord = signal("");
  const pickerCandidates = signal<readonly DefinitionCandidate[]>([]);

  const symbolsByEntry = new WeakMap<BufferEntry, Signal<readonly FileSymbolSpan[]>>();
  const symbolLoadingByEntry = new WeakMap<BufferEntry, Signal<boolean>>();
  const symbolKeyByEntry = new WeakMap<BufferEntry, string>();

  let fetchGen = 0;
  let defGen = 0;
  let disposed = false;
  let activeSymbolStream: { cancel(): void } | null = null;
  cleanup(() => {
    disposed = true;
    fetchGen++;
    defGen++;
    activeSymbolStream?.cancel();
    activeSymbolStream = null;
  });

  function symbolsSig(entry: BufferEntry) {
    let sig = symbolsByEntry.get(entry);
    if (!sig) {
      sig = signal<readonly FileSymbolSpan[]>([]);
      symbolsByEntry.set(entry, sig);
    }
    return sig;
  }

  function loadingSig(entry: BufferEntry) {
    let sig = symbolLoadingByEntry.get(entry);
    if (!sig) {
      sig = signal(false);
      symbolLoadingByEntry.set(entry, sig);
    }
    return sig;
  }

  const markdownSymbolsByEntry = new WeakMap<BufferEntry, () => readonly FileSymbolSpan[]>();

  function markdownSymbolsFor(entry: BufferEntry): () => readonly FileSymbolSpan[] {
    let memo = markdownSymbolsByEntry.get(entry);
    if (!memo) {
      memo = computed(() => {
        if (!entry.isLoaded() || entry.loading() || !!entry.fileNote()) return [];
        return extractMarkdownSymbols(entry.text());
      });
      markdownSymbolsByEntry.set(entry, memo);
    }
    return memo;
  }

  function symbolsForEntry(entry: BufferEntry): readonly FileSymbolSpan[] {
    if (isMarkdownOutlinePath(entry.path)) return markdownSymbolsFor(entry)();
    return symbolsSig(entry)();
  }

  // Load and cache tree-sitter symbols for the active editable buffer.
  effect(() => {
    const fetchFn = input.fileSymbols?.();
    const entry = input.activeEntry();
    const root = input.root();
    if (!fetchFn || !entry || !root || isMarkdownOutlinePath(entry.path) || !entry.isLoaded() || entry.loading() || entry.readOnly() || !!entry.fileNote()) {
      return;
    }
    const version = entry.diskVersion();
    const key = `${root}\0${entry.path}\0${version}`;
    if (symbolKeyByEntry.get(entry) === key) return;

    const tokenId = ++fetchGen;
    const load = loadingSig(entry);
    load.set(true);
    void fetchFn(root, entry.path).then((items) => {
      if (disposed || tokenId !== fetchGen) return;
      symbolKeyByEntry.set(entry, key);
      symbolsSig(entry).set(items);
    }).catch(() => {
      if (disposed || tokenId !== fetchGen) return;
      symbolsSig(entry).set([]);
    }).finally(() => {
      if (!disposed && tokenId === fetchGen) load.set(false);
    });
  });

  function currentLocation(): JumpLocation | null {
    const entry = untracked(input.activeEntry);
    if (!entry) return null;
    const cur = untracked(entry.cursor);
    return { path: entry.path, line: cur.line, column: cur.column };
  }

  function jumpWithHistory(dest: JumpLocation) {
    const origin = currentLocation();
    history.recordJump(origin, dest);
    input.onJumpToLocation(dest);
  }

  function navigateBack() {
    const target = history.back(currentLocation());
    if (target) input.onJumpToLocation(target);
  }

  function navigateForward() {
    const target = history.forward();
    if (target) input.onJumpToLocation(target);
  }

  function queryWorkspaceSymbols(word: string): Promise<SymbolMatch[]> {
    const streamFn = input.searchSymbols?.();
    const root = untracked(input.root);
    if (!streamFn || !root) return Promise.resolve([]);
    return new Promise((resolve) => {
      activeSymbolStream?.cancel();
      let settled = false;
      let latest: SymbolMatch[] = [];
      const finish = (matches: SymbolMatch[]) => {
        if (settled) return;
        settled = true;
        activeSymbolStream = null;
        resolve(matches);
      };
      const timer = setTimeout(() => {
        activeSymbolStream?.cancel();
        finish(latest);
      }, 600);
      const handle = streamFn(root, word, { includeHidden: false, includeIgnored: false, limit: 40 }, {
        onChunk(chunk) {
          latest = chunk.matches;
          if (chunk.done) {
            clearTimeout(timer);
            finish(latest);
          }
        },
        onError() {
          clearTimeout(timer);
          finish(latest);
        },
      });
      activeSymbolStream = handle;
    });
  }

  async function handleDefinitionRequest(entry: BufferEntry, ref: EditorRef, req: EditorDefinitionRequest) {
    const text = untracked(entry.text);
    const word = extractWordAtRange(text, req.range);
    if (!word) {
      if (req.trigger === "hover") ref.hideDefinitionLink();
      return;
    }
    const tokenId = ++defGen;
    const local = untracked(symbolsSig(entry));
    const line1 = req.position.line + 1;

    // Fast path: check local symbols first before hitting workspace index.
    const localHits = resolveDefinitions(word, entry.path, line1, local, []);
    if (req.trigger === "hover" && localHits.length > 0) {
      ref.presentDefinitionLink(req.id, req.range);
      return;
    }

    const wsMatches = await queryWorkspaceSymbols(word);
    if (disposed || tokenId !== defGen) return;
    const candidates = resolveDefinitions(word, entry.path, line1, local, wsMatches);

    if (req.trigger === "hover") {
      if (candidates.length > 0) ref.presentDefinitionLink(req.id, req.range);
      else ref.hideDefinitionLink();
      return;
    }

    if (candidates.length === 0) {
      input.notify("info", "No definition found", `No symbol definition matched "${word}".`);
      return;
    }
    if (candidates.length === 1) {
      const hit = candidates[0];
      jumpWithHistory({ path: hit.path, line: hit.line, column: hit.column });
      return;
    }
    pickerWord.set(word);
    pickerCandidates.set(candidates);
  }

  function paneAdapter(_path: string, entry: BufferEntry): EditorNavigationPaneAdapter {
    return {
      symbols: () => symbolsForEntry(entry),
      onDefinitionRequest: (ref, req) => { void handleDefinitionRequest(entry, ref, req); },
      onOpenOutline: () => outlineOpen.set(true),
      canBack: history.canBack,
      canForward: history.canForward,
      onBack: navigateBack,
      onForward: navigateForward,
    };
  }

  const activeSymbols = () => {
    const entry = input.activeEntry();
    return entry ? symbolsForEntry(entry) : [];
  };

  const activeSymbolsLoading = () => {
    const entry = input.activeEntry();
    if (!entry || isMarkdownOutlinePath(entry.path)) return false;
    return loadingSig(entry)();
  };

  return {
    history,
    outlineOpen,
    openOutline: () => outlineOpen.set(true),
    closeOutline: () => outlineOpen.set(false),
    pickerWord,
    pickerCandidates,
    closePicker: () => { pickerWord.set(""); pickerCandidates.set([]); },
    activeSymbols,
    activeSymbolsLoading,
    jumpWithHistory,
    navigateBack,
    navigateForward,
    paneAdapter,
  };
}
