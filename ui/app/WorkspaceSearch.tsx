import { OutputSearch } from "termlevel/native";
import { revealInFiles } from "../files/open-at";
import { createNativeSearch, nativeSearch } from "../search/native-search";
import { SearchPanel } from "../search/SearchPanel";
import type { OutputTransport, SearchTransport, TerminalHit } from "../search/types";
import type { WorkingIndicatorKind } from "../shared/WorkingIndicator";
import type { Workspace } from "../workspace/state";

export function WorkspaceSearch(props: {
  store: Workspace;
  preview: boolean;
  files?: SearchTransport;
  windowHeight: number;
  windowWidth: number;
  indicator: WorkingIndicatorKind;
  close: () => void;
  report: (title: string, message: string) => void;
}) {
  const store = props.store;
  // Freeze scan order for this panel. OSC metadata updates do not restart a query.
  const sessionIds = [...new Set([...store.recentTerminals(), ...store.tabs().map(tab => tab.id)])];
  const hostLabelForId = (hostId?: string): string | undefined => {
    if (!hostId || hostId === "local") return undefined;
    return store.settings.hosts().find((host) => host.id === hostId)?.label ?? hostId;
  };
  const terminalHostId = (tabId: string, groupHostId?: string): string | undefined => {
    const sep = tabId.indexOf("::");
    if (sep > 0) return tabId.slice(0, sep);
    return groupHostId && groupHostId !== "local" ? groupHostId : undefined;
  };
  const describeTerminal = (id: string): TerminalHit | undefined => {
    const tab = store.tab(id);
    if (!tab) return;
    const groupObj = tab.groupId ? store.group(tab.groupId) : undefined;
    return {
      id, title: tab.title, group: store.groupTitle(tab.groupId), cwd: tab.liveCwd ?? tab.cwd,
      host: hostLabelForId(terminalHostId(id, groupObj?.hostId)),
      groupColor: tab.groupId ? groupObj?.color ?? "purple" : undefined,
      status: tab.status, pinned: tab.pinned,
    };
  };
  const terminals = (query: string) => {
    const needle = query.trim().toLowerCase();
    const hits = sessionIds.flatMap(id => describeTerminal(id) ?? []);
    if (!needle) return hits.slice(0, 8);
    return hits.filter(hit => [hit.title, hit.cwd, hit.group, hit.host ?? ""].some(field => field.toLowerCase().includes(needle)))
      .sort((a, b) => Number(b.title.toLowerCase() === needle) - Number(a.title.toLowerCase() === needle))
      .slice(0, 20);
  };
  const openTerminal = (id: string) => {
    if (!store.tab(id)) return;
    store.select(id);
    props.close();
  };
  const output: OutputTransport | undefined = props.preview ? undefined : {
    query: (query) => OutputSearch.query(sessionIds, query),
    cancel: OutputSearch.cancel,
    open: async (hit) => {
      if (!store.tab(hit.sessionId)) throw new Error("This terminal is closed.");
      await OutputSearch.reveal(hit.sessionId, hit.id);
    },
  };
  const group = () => store.workspaceKey();
  const groupHostId = () => store.group(group())?.hostId;
  const searchTransport = () => {
    if (props.files) return props.files;
    if (props.preview) return undefined;
    const hid = groupHostId();
    return hid && hid !== "local" ? createNativeSearch(hid) : nativeSearch;
  };
  return <SearchPanel groupId={group()}
    root={store.group(group())?.cwd ?? ""} groupTitle={store.groupTitle(group() || null)}
    hostLabel={hostLabelForId(groupHostId())}
    transport={searchTransport()}
    output={output} describeTerminal={describeTerminal}
    windowHeight={props.windowHeight} windowWidth={props.windowWidth}
    searchTerminals={terminals} openTerminal={openTerminal} indicator={props.indicator}
    close={props.close} openResult={(path, line, column) => {
      if (!group() || !revealInFiles(store, group(), path, line, column)) {
        props.report("Could not open search result", "Select a group to open files in Files.");
        return;
      }
      props.close();
    }} />;
}
