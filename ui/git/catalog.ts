import { batch, cleanup, effect, lifecycle, signal, untracked } from "nsh";
import type { GitDiscoveryPage, GitRepository, GitTransport } from "./git-types";
import type { Workspace } from "../workspace/state";

function fromPath(root: string, index: number): GitRepository {
  return { id: index + 1, root, label: root.split(/[\\/]/).pop() || root, gitDir: `${root}/.git`, commonDir: root, kind: "main" };
}

/** Bounded native pages, plus compatibility for deterministic injected discovery transports. */
export function createRepositoryCatalog(workspace: Workspace, git: GitTransport, scopeGroupId?: () => string) {
  const repositories = signal<GitRepository[]>([]);
  const scanning = signal(true);
  const error = signal("");
  const preferred = signal<string | null>(null);
  const contextRoots = signal<Array<{ path: string; root: string }>>([]);
  let contextKey = "";
  let subscription: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectDelayMs = 1000;
  let generation = 0;
  let revision = -1;
  let offset = 0;
  let building: GitRepository[] = [];
  let disposed = false;
  const groupId = () => scopeGroupId ? scopeGroupId() : workspace.workspaceKey();
  const cwd = () => workspace.group(groupId())?.cwd ?? "~";
  const contexts = () => {
    const id = groupId();
    const active = workspace.activeTab();
    const preference = workspace.repositoryPreference(id);
    return [...new Set([
      active?.groupId === id ? active.liveCwd || active.cwd : cwd(),
      ...preference.addedRoots,
      ...(preference.manual && preference.selectedRoot ? [preference.selectedRoot] : []),
      ...workspace.tabs().filter(tab => tab.groupId === id).map(tab => tab.liveCwd || tab.cwd),
    ])].slice(0, 128);
  };
  function clearReconnect() {
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
  }
  function stop() {
    generation++;
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    clearReconnect();
    if (subscription !== null) git.cancelDiscovery?.(subscription);
    subscription = null;
  }
  function scheduleReconnect(current: number) {
    if (disposed || current !== generation || reconnectTimer !== undefined) return;
    const delay = reconnectDelayMs;
    reconnectDelayMs = Math.min(reconnectDelayMs * 2, 5000);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      if (disposed || current !== generation || lifecycle() === "background") return;
      void start(true);
    }, delay);
  }
  function apply(page: GitDiscoveryPage) {
    const records = page.repositories ?? page.paths.map(fromPath);
    if (page.revision === undefined) {
      repositories.set(records); preferred.set(page.preferredRoot ?? null);
      contextRoots.set(page.contextRoots ?? []);
      scanning.set(!page.done); error.set(page.error ?? "");
      return false;
    }
    if (page.reset || page.revision !== revision) { revision = page.revision; offset = 0; building = []; }
    building.push(...records);
    offset = building.length;
    const more = offset < (page.total ?? offset);
    if (!more) {
      batch(() => {
        repositories.set(building);
        preferred.set(page.preferredRoot ?? null);
        contextRoots.set(page.contextRoots ?? []);
        scanning.set(page.scanning ?? !page.done);
        error.set(page.error ?? "");
      });
      offset = 0; building = [];
    }
    return more;
  }
  function poll(current: number) {
    if (current !== generation || subscription === null || !git.pollDiscovery) return;
    try {
      const page = git.pollDiscovery(subscription, revision < 0 ? 0 : revision, offset);
      const changed = page.revision === undefined || page.revision !== revision || offset > 0;
      const more = changed ? apply(page) : false;
      timer = setTimeout(() => poll(current), more ? 16 : 150);
    } catch (next) {
      error.set(next instanceof Error ? next.message : String(next));
      scanning.set(false);
    }
  }
  async function watchLoop(current: number, id: number) {
    while (current === generation && subscription === id && git.watchDiscovery) {
      try {
        const page = await git.watchDiscovery(id);
        if (current !== generation || subscription !== id) return;
        if (!page) {
          git.cancelDiscovery?.(id);
          subscription = null;
          scanning.set(false);
          scheduleReconnect(current);
          return;
        }
        reconnectDelayMs = 1000;
        apply(page);
      } catch (next) {
        if (current === generation && subscription === id) {
          git.cancelDiscovery?.(id);
          subscription = null;
          error.set(next instanceof Error ? next.message : String(next));
          scanning.set(false);
          scheduleReconnect(current);
        }
        return;
      }
    }
  }
  async function start(preserveExisting = false) {
    stop();
    revision = -1; offset = 0; building = [];
    if (!preserveExisting) {
      repositories.set([]);
      preferred.set(null);
      contextRoots.set([]);
    }
    scanning.set(true);
    error.set("");
    const current = generation;
    if (git.startDiscovery && git.watchDiscovery) {
      const roots = contexts();
      contextKey = JSON.stringify(roots);
      const id = git.startDiscovery(cwd(), roots);
      if (!id) {
        subscription = null;
        scanning.set(false);
        error.set(git.hostId && git.hostId !== "local"
          ? "Remote repository catalog is unavailable."
          : "Repository catalog is unavailable.");
        scheduleReconnect(current);
        return;
      }
      subscription = id;
      void watchLoop(current, id);
    } else if (git.startDiscovery && git.pollDiscovery) {
      const roots = contexts();
      contextKey = JSON.stringify(roots);
      const id = git.startDiscovery(cwd(), roots);
      if (!id) {
        subscription = null;
        scanning.set(false);
        error.set("Repository catalog is unavailable.");
        return;
      }
      subscription = id;
      poll(current);
    } else {
      try {
        const result = git.discover ? await git.discover(cwd()) : { paths: [cwd()] };
        if (current === generation) apply({ ...result, done: true });
      } catch (next) {
        if (current === generation) { error.set(String(next)); scanning.set(false); }
      }
    }
  }
  function ensureAlive() {
    if (disposed) return;
    if ((git.startDiscovery && (git.watchDiscovery || git.pollDiscovery)) && subscription === null) {
      reconnectDelayMs = 1000;
      void start(true);
    }
  }
  function rescan() {
    reconnectDelayMs = 1000;
    clearReconnect();
    if (subscription !== null && git.refreshDiscovery) {
      scanning.set(true);
      git.refreshDiscovery(subscription);
    } else {
      void start(true);
    }
  }
  effect(() => { cwd(); groupId(); untracked(() => { reconnectDelayMs = 1000; void start(false); }); });
  effect(() => {
    const current = contexts();
    const key = JSON.stringify(current);
    untracked(() => {
      if (key === contextKey) return;
      if (subscription !== null) {
        contextKey = key;
        scanning.set(true);
        git.updateDiscovery?.(subscription, current);
      } else if (git.startDiscovery && (git.watchDiscovery || git.pollDiscovery)) {
        void start(true);
      }
    });
  });
  let wasBackground = lifecycle() === "background";
  effect(() => {
    const inBackground = lifecycle() === "background";
    if (wasBackground && !inBackground) {
      untracked(ensureAlive);
    }
    wasBackground = inBackground;
  });
  cleanup(() => { disposed = true; stop(); });
  return { repositories, scanning, error, preferred, contextRoots, rescan, ensureAlive, prepare: () => scanning.set(true) };
}
