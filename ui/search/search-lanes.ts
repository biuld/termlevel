import { computed } from "nsh";
import { errorMessage } from "../shared/format";
import { parseGlobs } from "./open-files";
import { createPathStreamLane, createQueryLane, createStreamLane, createSymbolStreamLane } from "./query-lane";
import { sameTerminalHits } from "./rows";
import type { OutputTransport, SearchOptions, SearchScopeTab, SearchTransport, TerminalHit } from "./types";

export interface SearchLanesConfig {
  mode: "floating" | "tab";
  activeHostId: () => string;
  isRemoteHost: () => boolean;
  activeDirRoot: () => string;
  activeTransport: () => SearchTransport | undefined;
  activeOutput: () => OutputTransport | undefined;
  scope: () => SearchScopeTab;
  query: () => string;
  options: () => SearchOptions;
  includeGlobsText: () => string;
  excludeGlobsText: () => string;
  preferPrefixes: () => string[];
  hasFileSearch: () => boolean;
  hasPathSearch: () => boolean;
  hasSymbolSearch: () => boolean;
  textSkippedShort: () => boolean;
  pauseFileAndOutputLanes?: () => boolean;
  searchTerminals: (hostId: string, query: string) => TerminalHit[];
  describeTerminal: (id: string) => TerminalHit | undefined;
}

/** Wires the five single-flight Search Everywhere lanes (Terminals, Files, Symbols, Text, Output). */
export function createSearchLanes(cfg: SearchLanesConfig) {
  const paused = () => cfg.pauseFileAndOutputLanes?.() === true;
  const filesTabActive = computed(() => !paused() && (cfg.scope() === "all" || cfg.scope() === "files"));
  const symbolsTabActive = computed(() => !paused() && (cfg.scope() === "all" || cfg.scope() === "symbols"));
  const textTabActive = computed(() => !paused() && (cfg.scope() === "all" || cfg.scope() === "text"));
  const outputTabActive = computed(() => !paused() && (cfg.scope() === "all" || cfg.scope() === "output"));

  // Lane 1: Terminals (0ms synchronous, scoped to active host).
  const terminals = computed(() =>
    !paused() && (cfg.scope() === "all" || cfg.scope() === "terminals")
      ? cfg.searchTerminals(cfg.activeHostId(), cfg.query())
      : [],
  { equals: sameTerminalHits });

  // Lane 2: Files & Folders streaming path search.
  const pathLane = createPathStreamLane(() => {
    const text = cfg.query().trim();
    const transport = cfg.activeTransport();
    const root = cfg.activeDirRoot();
    const flags = cfg.options();
    const prefixes = cfg.preferPrefixes();
    if (!text || !filesTabActive() || !cfg.hasPathSearch() || !transport || !root) return;
    const reqOpts = {
      includeHidden: flags.includeHidden,
      includeIgnored: flags.includeIgnored,
      limit: cfg.mode === "tab" ? 150 : 50,
      includeDirs: true,
      ...(prefixes.length ? { preferPrefixes: prefixes } : {}),
    };
    if (transport.queryPathsStream) {
      return { start: (handlers) => transport.queryPathsStream!(root, text, reqOpts, handlers) };
    }
    return {
      start: (handlers) => {
        let cancelled = false;
        const started = transport.queryPathsCancelable
          ? transport.queryPathsCancelable(root, text, reqOpts)
          : { promise: transport.queryPaths!(root, text, reqOpts), cancel: () => {} };
        void started.promise.then((res) => {
          if (!cancelled) handlers.onChunk({ ...res, done: true });
        }).catch((failure: unknown) => {
          if (!cancelled) handlers.onError(errorMessage(failure));
        });
        return { cancel: () => { cancelled = true; started.cancel(); } };
      },
    };
  }, {
    debounceMs: () => cfg.isRemoteHost() ? 120 : 80,
  });

  // Lane 3: Workspace Symbols streaming search (tree-sitter tags).
  const symbolLane = createSymbolStreamLane(() => {
    const text = cfg.query().trim();
    const transport = cfg.activeTransport();
    const root = cfg.activeDirRoot();
    const flags = cfg.options();
    const prefixes = cfg.preferPrefixes();
    if (!text || !symbolsTabActive() || !cfg.hasSymbolSearch() || !transport?.querySymbolsStream || !root) return;
    // Skip single-character symbol sweeps in mixed `All` mode to keep daemon load low.
    if (cfg.scope() === "all" && text.length < 2) return;
    const reqOpts = {
      includeHidden: flags.includeHidden,
      includeIgnored: flags.includeIgnored,
      limit: cfg.mode === "tab" ? 150 : 50,
      ...(prefixes.length ? { preferPrefixes: prefixes } : {}),
    };
    return { start: (handlers) => transport.querySymbolsStream!(root, text, reqOpts, handlers) };
  }, {
    debounceMs: () => cfg.isRemoteHost() ? 140 : 100,
  });

  // Lane 4: Text content search.
  const textLane = createStreamLane(() => {
    const text = cfg.query();
    const transport = cfg.activeTransport();
    const root = cfg.activeDirRoot();
    const flags = cfg.options();
    const inc = parseGlobs(cfg.includeGlobsText());
    const exc = parseGlobs(cfg.excludeGlobsText());
    if (!text.trim() || !textTabActive() || !cfg.hasFileSearch() || !transport || !root || cfg.textSkippedShort()) return;
    const reqOpts: SearchOptions = {
      ...flags,
      includeGlobs: inc.length ? inc : undefined,
      excludeGlobs: exc.length ? exc : undefined,
      maxMatches: cfg.mode === "tab" ? 2000 : 500,
      maxFiles: cfg.mode === "tab" ? 500 : 200,
      timeoutMs: cfg.mode === "tab" ? 60_000 : 15_000,
    };
    if (transport.queryStream) {
      return { start: (handlers) => transport.queryStream!(root, text, reqOpts, handlers) };
    }
    return {
      start: (handlers) => {
        let cancelled = false;
        void transport.query(root, text, reqOpts).then((res) => {
          if (cancelled) return;
          handlers.onChunk({
            matches: res.matches,
            done: true,
            files: res.files,
            truncated: res.truncated,
            timedOut: res.timedOut,
          });
        }).catch((failure: unknown) => {
          if (!cancelled) handlers.onError(errorMessage(failure));
        });
        return { cancel: () => { cancelled = true; } };
      },
    };
  }, {
    debounceMs: () => cfg.isRemoteHost() ? 250 : 150,
  });

  // Lane 5: Terminal Output search.
  const outputLane = createQueryLane(() => {
    const text = cfg.query().trim();
    const transport = cfg.activeOutput();
    const hid = cfg.activeHostId();
    if (!text || !outputTabActive() || !transport) return;
    return () => ({
      promise: transport.query(text, hid),
      cancel: () => transport.cancel(hid),
    });
  }, {
    debounceMs: () => cfg.isRemoteHost() ? 180 : 120,
  });

  const outputHits = computed(() =>
    outputLane.result()?.matches.flatMap((hit) => {
      const terminal = cfg.describeTerminal(hit.sessionId);
      return terminal ? [{ hit, terminal }] : [];
    }) ?? [],
  );

  return {
    filesTabActive,
    symbolsTabActive,
    textTabActive,
    terminals,
    pathLane,
    symbolLane,
    textLane,
    outputLane,
    outputHits,
  };
}
