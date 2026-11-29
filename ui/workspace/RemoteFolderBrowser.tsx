import { computed, effect, Scroll, signal, token, View } from "nsh";
import { Button } from "nsh/base";
import { createNativeFileTransport } from "../files/native-files";
import type { FileEntry, FilesTransport } from "../files/types";
import { errorMessage } from "../shared/format";
import { Icon } from "../shared/icons";
import { Type } from "../shared/type";

export type RemoteBrowserTransport = Pick<FilesTransport, "homeDir" | "listAbsolute">;

export function joinRemotePath(base: string, child: string): string {
  const cleanChild = child.replace(/^\/+/, "");
  if (!base || base === "/") return `/${cleanChild}`;
  return `${base.replace(/\/+$/, "")}/${cleanChild}`;
}

export function parentRemotePath(path: string): string | null {
  const trimmed = path.replace(/\/+$/, "");
  if (!trimmed || trimmed === "/") return null;
  const slash = trimmed.lastIndexOf("/");
  if (slash <= 0) return "/";
  return trimmed.slice(0, slash);
}

export function resolveRemoteBrowsePath(input: string, home: string): string {
  const cleanHome = (home.trim() || "/").replace(/\/+$/, "") || "/";
  const trimmed = input.trim();
  if (!trimmed || trimmed === "~") return cleanHome;
  if (trimmed.startsWith("~/")) return joinRemotePath(cleanHome, trimmed.slice(2));
  if (trimmed.startsWith("/")) return trimmed.replace(/\/+$/, "") || "/";
  return joinRemotePath(cleanHome, trimmed);
}

export function filterRemoteDirectories(entries: FileEntry[], showHidden: boolean): FileEntry[] {
  return entries.filter((entry) =>
    (entry.kind === "directory" || entry.kind === "symlink") && (showHidden || !entry.hidden),
  );
}

/** Inline remote directory browser backed by `FilesService.HomeDir` and `FilesService.ListAbsolute`. */
export function RemoteFolderBrowser(props: {
  hostId: string;
  initialPath: string;
  transport?: RemoteBrowserTransport;
  onSelect: (path: string) => void;
  onClose: () => void;
}) {
  const currentPath = signal("");
  const entries = signal<FileEntry[]>([]);
  const loading = signal(false);
  const error = signal<string | null>(null);
  const showHidden = signal(false);
  let requestSeq = 0;

  const transport = () => props.transport ?? createNativeFileTransport(props.hostId);

  async function loadDirectory(targetPath: string, syncInput: boolean) {
    const seq = ++requestSeq;
    loading.set(true);
    error.set(null);
    try {
      const api = transport();
      if (!api.listAbsolute) throw new Error("Remote folder browsing is unavailable.");
      const listing = await api.listAbsolute(targetPath);
      if (seq !== requestSeq) return;
      if (listing.unreadable) {
        error.set(listing.unreadable);
        entries.set([]);
      } else {
        currentPath.set(targetPath);
        entries.set(listing.entries);
        if (syncInput) props.onSelect(targetPath);
      }
    } catch (err) {
      if (seq !== requestSeq) return;
      error.set(errorMessage(err, "Could not list remote folder."));
      entries.set([]);
    } finally {
      if (seq === requestSeq) loading.set(false);
    }
  }

  effect(() => {
    const hostId = props.hostId;
    const seed = props.initialPath;
    if (!hostId || hostId === "local") return;
    const seq = ++requestSeq;
    loading.set(true);
    error.set(null);
    void (async () => {
      try {
        const api = transport();
        const home = (await api.homeDir?.()) || "/";
        if (seq !== requestSeq) return;
        const resolved = resolveRemoteBrowsePath(seed, home);
        await loadDirectory(resolved, false);
      } catch (err) {
        if (seq !== requestSeq) return;
        error.set(errorMessage(err, "Could not resolve remote home directory."));
        loading.set(false);
      }
    })();
  });

  const visibleDirs = computed(() => filterRemoteDirectories(entries(), showHidden()));
  const parent = () => parentRemotePath(currentPath());

  return <View testID="remote-folder-browser" class="gap-1.5 rounded-(--radius-control) border border-border bg-muted/30 p-2">
    <View class="flex-row items-center gap-1.5">
      <Button testID="remote-browser-up" disabled={loading() || !parent()}
        onPress={() => { const next = parent(); if (next) void loadDirectory(next, true); }}
        class="h-6 shrink-0 items-center justify-center rounded-(--radius-control) border border-border px-2 hover:bg-control-hover disabled:opacity-45 focus-visible:ring-2 ring-sidebar-ring">
        <Type role="caption" tone="foreground">..</Type>
      </Button>
      <Type testID="remote-browser-cwd" role="caption" family="mono" tone="foreground" lines={1} class="min-w-0 flex-1">
        {currentPath() || props.initialPath}
      </Type>
      <Button testID="remote-browser-hidden" selected={showHidden()}
        onPress={() => showHidden.set(!showHidden())}
        class="h-6 shrink-0 items-center justify-center rounded-(--radius-control) border border-border px-1.5 hover:bg-control-hover selected:bg-tab-selected focus-visible:ring-2 ring-sidebar-ring">
        <Type role="caption" tone={showHidden() ? "foreground" : "muted-foreground"}>Hidden</Type>
      </Button>
      <Button testID="remote-browser-use" disabled={!currentPath()}
        onPress={() => { if (currentPath()) props.onSelect(currentPath()); props.onClose(); }}
        class="h-6 shrink-0 items-center justify-center rounded-(--radius-control) border border-border px-2 hover:bg-control-hover focus-visible:ring-2 ring-sidebar-ring">
        <Type role="caption" tone="foreground">Use</Type>
      </Button>
    </View>

    <If when={loading()}>
      <Type role="caption" tone="subtle-foreground">Loading folders…</Type>
    </If>

    <If when={!loading() && !!error()}>
      <Type testID="remote-browser-error" role="caption" tone="destructive">{error()}</Type>
    </If>

    <If when={!loading() && !error() && visibleDirs().length === 0}>
      <Type role="caption" tone="subtle-foreground">No subfolders here.</Type>
    </If>

    <If when={!loading() && !error() && visibleDirs().length > 0}>
      <Scroll class="max-h-[160px]" scrollbar={false}>
        <View class="gap-0.5">
          <Each of={visibleDirs()} key={(entry) => entry.name}>{(entry) =>
            <Button testID={`remote-browser-dir-${entry().name}`}
              onPress={() => { void loadDirectory(joinRemotePath(currentPath(), entry().name), true); }}
              class="h-7 flex-row items-center gap-1.5 rounded-(--radius-control) px-2 hover:bg-tab-hover focus-visible:ring-2 ring-sidebar-ring">
              <Icon name="folder" size={12} color={token("icon")} />
              <Type role="caption" family="mono" tone="foreground" lines={1} class="min-w-0 flex-1">
                {entry().name}
              </Type>
            </Button>
          }</Each>
        </View>
      </Scroll>
    </If>
  </View>;
}
