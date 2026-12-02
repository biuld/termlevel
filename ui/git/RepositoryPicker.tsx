import { cleanup, computed, effect, keymap, List, signal, Text, token, View, type InputRef, type JSX, type ListRef } from "nsh";
import { Button, Input, Popover } from "nsh/base";
import { DialogKeys, IconButton, overlaySurfaceClass, RefHint } from "../shared/controls";
import { interfaceFont } from "../shared/fonts";
import { Icon, type IconName } from "../shared/icons";
import { Type } from "../shared/type";
import type { Workspace } from "../workspace/state";
import type { GitRepository } from "./git-types";

function repoIcon(kind: string): IconName {
  if (kind === "linked") return "gitWorktree";
  if (kind === "submodule") return "folder";
  return "gitBranch";
}

function highlightMatch(text: string, query: string): string | JSX.Element[] {
  const needle = query.trim();
  if (!needle) return text;
  const escaped = Array.from(needle, char => "\\^$.*+?()[]{}|".includes(char) ? "\\" + char : char).join("");
  const parts: JSX.Element[] = [];
  let at = 0;
  for (const hit of text.matchAll(new RegExp(escaped, "giu"))) {
    const start = hit.index;
    const end = start + hit[0].length;
    if (start > at) parts.push(<Text>{text.slice(at, start)}</Text>);
    if (end > start) {
      parts.push(<Text style={{ backgroundColor: token("search-match") }}>{text.slice(start, end)}</Text>);
    }
    at = Math.max(at, end);
  }
  if (!parts.length) return text;
  if (at < text.length) parts.push(<Text>{text.slice(at)}</Text>);
  return parts;
}

function RepositoryPickerPopup(props: {
  workspace: Workspace;
  repositories: () => GitRepository[];
  selected: () => string | null;
  manual: () => boolean;
  scanning: () => boolean;
  error: () => string;
  choose: (root: string) => void;
  follow: () => void;
  add: (path: string) => void;
  rescan: () => void;
  close: () => void;
}) {
  const query = signal("");
  const path = signal("");
  const adding = signal(false);
  const activeRoot = signal(props.selected() ?? "");
  let list: ListRef | null = null;
  let searchInput: InputRef | null = null;

  const filtered = computed(() => {
    const text = query().trim().toLowerCase();
    return props.repositories().filter(repo => !text || repo.label.toLowerCase().includes(text) || repo.root.toLowerCase().includes(text));
  });

  effect(() => {
    const items = filtered();
    const current = activeRoot();
    if (current && items.some(repo => repo.root === current)) return;
    const selected = props.selected();
    if (selected && items.some(repo => repo.root === selected)) {
      activeRoot.set(selected);
    } else {
      activeRoot.set(items[0]?.root ?? "");
    }
  });

  function resetActive() {
    activeRoot.set("");
    list?.scrollToOffset({ offset: 0, animated: false });
  }

  function move(delta: number) {
    if (adding()) return;
    const items = filtered();
    if (!items.length) return;
    const current = items.findIndex(repo => repo.root === activeRoot());
    const next = Math.max(0, Math.min(items.length - 1, Math.max(0, current) + delta));
    activeRoot.set(items[next].root);
    list?.scrollToIndex({ index: next, viewPosition: 0.5 });
  }

  function activate(root = activeRoot()) {
    if (!root) return;
    props.choose(root);
    props.close();
  }

  function submitAdd() {
    const trimmed = path().trim();
    if (!trimmed) return;
    props.add(trimmed);
  }

  const unbind = [
    keymap.bind("up", () => move(-1), { when: "always" }),
    keymap.bind("down", () => move(1), { when: "always" }),
    keymap.bind("pageup", () => move(-6), { when: "always" }),
    keymap.bind("pagedown", () => move(6), { when: "always" }),
  ];
  cleanup(() => unbind.forEach(remove => remove()));

  const rowHeight = token("height-search-row");
  const listHeight = () => Math.min(token("height-repository-picker"), Math.max(rowHeight, filtered().length * rowHeight) + 8);
  const sectionNote = () => {
    if (props.scanning()) return "Searching…";
    const total = props.repositories().length;
    const shown = filtered().length;
    return query().trim() && shown !== total ? `${shown} / ${total}` : `${shown}`;
  };

  return <View testID="git-repository-panel" class="flex-col">
    <DialogKeys dismiss={props.close} />
    <View class="border-b border-border px-3 py-2.5">
      <View class="h-(--height-toolbar) flex-row items-center gap-2 rounded-(--radius-tab) border border-border bg-search-field pl-3 pr-1.5">
        <Icon name="search" size={token("icon-size")} color={token("search-icon")} />
        <Input ref={node => { searchInput = node; }} testID="git-repository-search" accessibilityLabel="Search repositories"
          placeholder="Search repositories" value={query()} autoFocus submitBehavior="submit"
          onChange={({ value }) => { query.set(value); resetActive(); }}
          onSubmit={() => activate()}
          class="h-(--height-control) min-w-0 flex-1 bg-transparent px-1 text-(length:--text-body) text-foreground"
          style={{ fontFamily: interfaceFont() }} />
        <IconButton icon="close" label={query() ? "Clear search" : "Close repository picker"}
          color={token("search-icon")} testID="git-repository-close"
          onPress={() => {
            if (query()) {
              query.set("");
              resetActive();
              searchInput?.focus();
            } else {
              props.close();
            }
          }} />
      </View>
    </View>

    <If when={filtered().length > 0}>
      <View class="pt-1.5">
        <View class="h-(--height-control) flex-row items-center gap-2 px-3">
          <Type role="label" class="min-w-0 shrink font-semibold" lines={1}>Repositories</Type>
          <View class="h-px flex-1 bg-border" />
          <Type role="caption" class="shrink-0" lines={1}>{sectionNote()}</Type>
        </View>
        <List testID="git-repositories" accessibilityLabel="Repositories" each={filtered()}
          keyExtractor={repo => repo.root}
          ref={node => { list = node; }}
          style={{ height: listHeight() }}
          estimatedItemSize={rowHeight}
          contentClass="px-2 pb-1.5">
          {(repo) => {
            const isCurrent = () => repo().root === props.selected();
            const isActive = () => repo().root === activeRoot();
            const summary = () => props.workspace.repositorySummaries()[repo().root];
            return <Button testID={`git-repository-${repo().root}`} accessibilityLabel={`Select ${repo().root}`}
              selected={isActive()}
              onPress={() => activate(repo().root)}
              class="h-(--height-search-row) w-full flex-row items-center gap-2.5 rounded-(--radius-tab) border px-2.5 focus-visible:ring-1 ring-ring"
              classList={{
                "bg-control-selected border-search-selection-border": isActive(),
                "border-transparent hover:bg-control-hover": !isActive(),
              }}>
              <View testID="git-repository-icon"
                class="h-(--height-tab) w-(--height-tab) shrink-0 items-center justify-center rounded-(--radius-tab) border border-search-icon-border bg-search-icon-tile">
                <Icon name={repoIcon(repo().kind)} size={token("icon-size")}
                  color={isCurrent() ? token("primary") : token("search-icon")} />
              </View>
              <View class="min-w-0 flex-1 flex-col gap-0.5">
                <View class="w-full flex-row items-center gap-1.5">
                  <Type role="body" class="min-w-0 flex-1 font-semibold" lines={1} overflow="ellipsis-middle">
                    {highlightMatch(repo().label, query())}
                  </Type>
                  <If when={repo().kind === "linked" || repo().kind === "submodule"}>
                    <View class="shrink-0 rounded-(--radius-control) border border-border bg-search-surface px-1.5 py-0.5">
                      <Type role="caption" tone="muted-foreground">
                        {repo().kind === "linked" ? "worktree" : "submodule"}
                      </Type>
                    </View>
                  </If>
                  <If when={isCurrent()}>
                    <Icon name="check" size={13} color={token("primary")} />
                  </If>
                </View>
                <View class="w-full flex-row items-center gap-2">
                  <Type role="caption" class="min-w-0 flex-1" lines={1} overflow="ellipsis-middle">
                    {highlightMatch(repo().root, query())}
                  </Type>
                  <If when={summary()}>{(item) =>
                    <Type role="caption" class="max-w-[45%] shrink-0" lines={1} overflow="ellipsis-middle">
                      {`${item().branch} · ${item().conflicts ? `${item().conflicts} conflicts` : `${item().changes} changes`}`}
                    </Type>
                  }</If>
                </View>
              </View>
              <View class="h-5 w-6 shrink-0 items-center justify-center rounded-(--radius-control)"
                classList={{ "border border-search-icon-border bg-search-icon-tile": isActive() }}>
                <If when={isActive()}><Type role="caption" tone="foreground">↵</Type></If>
              </View>
            </Button>;
          }}
        </List>
      </View>
    </If>

    <If when={filtered().length === 0}>
      <View class="h-(--height-search-empty) items-center justify-center gap-2 px-6">
        <Icon name={props.scanning() ? "refresh" : "search"} size={20} color={token("search-icon")} />
        <Type role="caption" class="text-center">
          {props.scanning() ? "Searching for repositories…" : "No matching repositories."}
        </Type>
      </View>
    </If>

    <If when={adding()}>
      <View class="flex-row items-center gap-2 border-t border-border bg-popover px-3 py-2">
        <View class="h-(--height-input) min-w-0 flex-1 flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-search-field px-2">
          <Icon name="folderPlus" size={token("icon-size")} color={token("search-icon")} />
          <Input testID="git-add-repository-path" accessibilityLabel="Repository folder" placeholder="Add repository folder"
            value={path()} autoFocus submitBehavior="submit"
            onChange={({ value }) => path.set(value)}
            onSubmit={submitAdd}
            class="h-full min-w-0 flex-1 bg-transparent text-(length:--text-body) text-foreground"
            style={{ fontFamily: interfaceFont() }} />
        </View>
        <Button testID="git-add-repository" disabled={!path().trim()} onPress={submitAdd}
          class="h-(--height-control) shrink-0 flex-row items-center justify-center rounded-(--radius-control) bg-tab-selected px-2.5 hover:bg-control-hover"
          classList={{ "opacity-40": !path().trim() }}>
          <Type role="label" tone="foreground">Add</Type>
        </Button>
      </View>
    </If>

    <If when={!!props.error()}>
      <View class="border-t border-border bg-notification-error-muted px-3 py-1.5">
        <Type role="caption" tone="destructive">{props.error()}</Type>
      </View>
    </If>

    <View class="h-(--height-toolbar) flex-row items-center gap-1 border-t border-border bg-search-surface px-2.5">
      <Button testID="git-follow-context" selected={!props.manual()}
        onPress={() => { props.follow(); props.close(); }}
        class="h-(--height-control) flex-row items-center justify-center gap-1.5 rounded-(--radius-control) px-2 hover:bg-control-hover"
        classList={{ "bg-search-scope-selected": !props.manual() }}>
        <Icon name="terminal" size={token("icon-size")} color={token(!props.manual() ? "search-icon" : "muted-foreground")} />
        <Type role="label" tone={!props.manual() ? "foreground" : "muted-foreground"}>
          {props.manual() ? "Follow terminal" : "Following terminal"}
        </Type>
      </Button>
      <View class="flex-1" />
      <Button testID="git-discover-refresh" onPress={props.rescan}
        class="h-(--height-control) flex-row items-center justify-center gap-1.5 rounded-(--radius-control) px-2 hover:bg-control-hover">
        <Icon name="refresh" size={token("icon-size")} color={token("search-icon")} />
        <Type role="label" tone="foreground">Rescan</Type>
      </Button>
      <If when={!adding()}>
        <IconButton icon="plus" label="Add repository" color={token("search-icon")}
          testID="git-add-repository-open" onPress={() => adding.set(true)} />
      </If>
      <If when={adding()}>
        <IconButton icon="close" label="Cancel add repository" color={token("search-icon")}
          testID="git-add-repository-cancel" onPress={() => { adding.set(false); path.set(""); }} />
      </If>
    </View>
  </View>;
}

export function RepositoryPicker(props: {
  workspace: Workspace; repositories: () => GitRepository[]; selected: () => string | null;
  manual: () => boolean; scanning: () => boolean; error: () => string;
  choose: (root: string) => void; follow: () => void; add: (path: string) => void; rescan: () => void;
}) {
  const open = signal(false);
  const current = computed(() => props.repositories().find(repo => repo.root === props.selected()));
  return <View class="shrink-0 flex-row items-center gap-2 border-b border-border px-3 py-1">
    <Type role="label">Repository</Type>
    <Popover open={open()} onOpenChange={({ open: value }) => open.set(value)}
      placement="bottom" align="start" offset={6} margin={8}
      popupClass={`w-(--width-repository-picker) ${overlaySurfaceClass}`}
      popupStyle={{ boxShadow: [{ x: 0, y: 12, blur: 32, color: token("panel-shadow") }] }}
      trigger={<Button testID="git-repository-selector" accessibilityLabel="Select Git repository" hasPopup expanded={open()}
        tooltip={props.selected() ? <RefHint placement="bottom" label={props.selected()!} /> : undefined}
        class="min-w-0 shrink flex-row items-center justify-center gap-1 rounded-(--radius-control) px-2 py-1 hover:bg-control-hover">
        <Type role="label" class="min-w-0" lines={1} overflow="ellipsis-middle">
          {current()?.label || (props.selected() ? "Unavailable repository" : props.scanning() ? "Searching…" : "Select repository")}
        </Type>
        <Icon name="down" size={12} color={token("muted-foreground")} />
      </Button>}>
      <RepositoryPickerPopup
        workspace={props.workspace}
        repositories={props.repositories}
        selected={props.selected}
        manual={props.manual}
        scanning={props.scanning}
        error={props.error}
        choose={props.choose}
        follow={props.follow}
        add={props.add}
        rescan={props.rescan}
        close={() => open.set(false)}
      />
    </Popover>
    <If when={props.scanning()}><Type role="caption">Searching…</Type></If>
  </View>;
}
