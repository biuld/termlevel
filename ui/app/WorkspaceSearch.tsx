import { token, type ViewRef } from "nsh";
import { OutputSearch } from "termlevel/native";
import { revealInFiles } from "../files/open-at";
import { nativeSearch } from "../search/native-search";
import { SearchPanel } from "../search/SearchPanel";
import type { OutputTransport, SearchTransport, TerminalHit } from "../search/types";
import { groupColor } from "../shared/theme";
import type { WorkingIndicatorKind } from "../shared/WorkingIndicator";
import type { Workspace } from "../workspace/state";

export function WorkspaceSearch(props: {
  store: Workspace;
  anchor: ViewRef;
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
  const describeTerminal = (id: string): TerminalHit | undefined => {
    const tab = store.tab(id);
    if (!tab) return;
    return {
      id, title: tab.title, group: store.groupTitle(tab.groupId), cwd: tab.liveCwd ?? tab.cwd,
      accent: tab.groupId ? groupColor(store.group(tab.groupId)?.color) : token("icon"),
      status: tab.status,
    };
  };
  const terminals = (query: string) => {
    const needle = query.trim().toLowerCase();
    const hits = sessionIds.flatMap(id => describeTerminal(id) ?? []);
    if (!needle) return hits.slice(0, 8);
    return hits.filter(hit => [hit.title, hit.cwd, hit.group].some(field => field.toLowerCase().includes(needle)))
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
  return <SearchPanel anchor={props.anchor} groupId={group()}
    root={store.group(group())?.cwd ?? ""} groupTitle={store.groupTitle(group() || null)}
    transport={props.files ?? (props.preview ? undefined : nativeSearch)}
    output={output} describeTerminal={describeTerminal}
    windowHeight={props.windowHeight} windowWidth={props.windowWidth}
    searchTerminals={terminals} openTerminal={openTerminal} indicator={props.indicator}
    close={props.close} openResult={(path, line, column) => {
      if (!group() || !revealInFiles(store, group(), path, line, column)) {
        props.report("Could not open search result", "Save the file open in Files first, or select a group.");
        return;
      }
      props.close();
    }} />;
}
