import { computed, List, signal, token, View, type JSX } from "nsh";
import { Button, Input, Popover } from "nsh/base";
import { DialogKeys, overlaySurfaceClass } from "../../shared/controls";
import { interfaceFont } from "../../shared/fonts";
import { slugifyId } from "../../shared/format";
import { Icon, type IconName } from "../../shared/icons";
import { Type } from "../../shared/type";
import type { GitBranch } from "../../git/git-types";
import type { HistoryActions } from "../../git/HistoryPanel/actions";
import type { HistoryDateFilter, HistoryState } from "../../git/HistoryPanel/state";

const DATE_OPTIONS: ReadonlyArray<{ id: HistoryDateFilter; label: string; short: string }> = [
  { id: "all", label: "Any time", short: "Date" },
  { id: "1d", label: "Last 24 hours", short: "24h" },
  { id: "7d", label: "Last 7 days", short: "7d" },
  { id: "30d", label: "Last 30 days", short: "30d" },
  { id: "90d", label: "Last 90 days", short: "90d" },
];

const POPOVER_ROW_HEIGHT = 28;
const MAX_BRANCH_LIST_HEIGHT = 236;

interface BranchOption {
  key: string;
  testID: string;
  kind: GitBranch["kind"];
  label: string;
  ref: string;
  current: boolean;
}

function FilterChip(props: {
  testID: string;
  label: string;
  accessibilityLabel: string;
  icon?: IconName;
  primary?: boolean;
  active: boolean;
  open?: boolean;
  chevron?: boolean;
  disabled?: boolean;
  onPress?: () => void;
}) {
  const highlighted = () => props.active || !!props.open;
  return <Button testID={props.testID} accessibilityLabel={props.accessibilityLabel}
    selected={props.active}
    disabled={props.disabled}
    onPress={props.onPress}
    class="h-[22px] max-w-[190px] shrink flex-row items-center gap-1 rounded-(--radius-control) border px-2 focus-visible:ring-1 ring-sidebar-ring"
    classList={{
      "border-primary/40 bg-primary/15": props.active,
      "border-border bg-control-hover": !props.active && !!props.open,
      "border-transparent hover:border-border/70 hover:bg-control-hover active:bg-control-pressed": !highlighted(),
      "opacity-40": !!props.disabled,
    }}>
    <If when={!!props.icon}>
      <Icon name={props.icon!} size={11}
        color={token(props.active ? "primary" : props.primary ? "icon-active" : "icon")} />
    </If>
    <Type role="caption"
      tone={props.active || props.primary || props.open ? "foreground" : "muted-foreground"}
      class="min-w-0 shrink font-medium" lines={1} overflow="ellipsis-middle">
      {props.label}
    </Type>
    <If when={props.chevron !== false}>
      <Icon name="down" size={9} color={token(highlighted() ? "foreground" : "subtle-foreground")} />
    </If>
  </Button>;
}

function FilterPopover(props: {
  open: () => boolean;
  setOpen: (open: boolean) => void;
  widthClass: string;
  trigger: JSX.Element;
  children: JSX.Element;
}) {
  return <Popover open={props.open()} onOpenChange={({ open }) => props.setOpen(open)}
    placement="bottom" align="start" offset={5} margin={8}
    popupClass={`${props.widthClass} ${overlaySurfaceClass}`}
    popupStyle={{ boxShadow: [{ x: 0, y: 10, blur: 28, color: token("panel-shadow") }] }}
    trigger={props.trigger}>
    <View class="flex-col">
      <DialogKeys dismiss={() => props.setOpen(false)} />
      {props.children}
    </View>
  </Popover>;
}

function PopoverRow(props: {
  testID: string;
  label: string;
  accessibilityLabel?: string;
  icon?: IconName;
  badge?: string;
  badgeMono?: boolean;
  active: boolean;
  onPress: () => void;
}) {
  return <Button testID={props.testID}
    accessibilityLabel={props.accessibilityLabel ?? props.label}
    selected={props.active}
    onPress={props.onPress}
    class="h-[28px] w-full flex-row items-center gap-2 rounded-(--radius-tab) border px-2 focus-visible:ring-1 ring-ring"
    classList={{
      "bg-control-selected border-search-selection-border": props.active,
      "border-transparent hover:bg-control-hover active:bg-control-pressed": !props.active,
    }}>
    <If when={!!props.icon}>
      <Icon name={props.icon!} size={12} color={token(props.active ? "primary" : "search-icon")} />
    </If>
    <Type role="body" tone={props.active ? "foreground" : "muted-foreground"}
      class={`min-w-0 flex-1 ${props.active ? "font-medium" : ""}`} lines={1} overflow="ellipsis-middle">
      {props.label}
    </Type>
    <If when={!!props.badge}>
      <View class="shrink-0 rounded-(--radius-control) border border-border/80 bg-search-surface px-1.5 py-px">
        <Type role="caption" family={props.badgeMono ? "mono" : "ui"} tone="subtle-foreground">
          {props.badge!}
        </Type>
      </View>
    </If>
    <If when={props.active}>
      <Icon name="check" size={12} color={token("primary")} />
    </If>
  </Button>;
}

/**
 * Compact top filter bar inside the History tab's Commit Graph pane:
 * Branch / ref scope (`All branches` or any branch/tag), Author, Date range,
 * No merges toggle, match count, and Clear filters.
 */
export function HistoryFilterBar(props: {
  state: HistoryState;
  actions: HistoryActions;
  trailing?: () => JSX.Element | null;
}) {
  const {
    branches, commits, scope, scopeLabel,
    authorFilter, dateFilter, noMerges,
    authorOptions, filtered, hasContentFilter, hasAnyFilter,
  } = props.state;
  const { setHistoryScope, clearHistoryFilters } = props.actions;

  const branchOpen = signal(false);
  const authorOpen = signal(false);
  const dateOpen = signal(false);
  const branchQuery = signal("");
  const authorQuery = signal("");

  const showAllBranchesOption = computed(() => {
    const needle = branchQuery().trim().toLowerCase();
    return !needle || "all branches".includes(needle);
  });

  const branchOptions = computed<BranchOption[]>(() => {
    const needle = branchQuery().trim().toLowerCase();
    const list: BranchOption[] = [];
    for (const branch of branches()) {
      if (needle && !branch.name.toLowerCase().includes(needle) && !branch.fullName.toLowerCase().includes(needle)) {
        continue;
      }
      list.push({
        key: branch.fullName,
        testID: `history-scope-${slugifyId(branch.fullName)}`,
        kind: branch.kind,
        label: branch.name,
        ref: branch.fullName,
        current: branch.current,
      });
    }
    // Pin the checked-out current branch first, then local -> remote -> tag.
    const kindRank: Record<GitBranch["kind"], number> = { local: 0, remote: 1, tag: 2 };
    list.sort((a, b) => {
      if (a.current !== b.current) return a.current ? -1 : 1;
      if (kindRank[a.kind] !== kindRank[b.kind]) return kindRank[a.kind] - kindRank[b.kind];
      return a.label.localeCompare(b.label);
    });
    return list;
  });

  const branchListHeight = computed(() =>
    Math.min(MAX_BRANCH_LIST_HEIGHT, branchOptions().length * POPOVER_ROW_HEIGHT + 8),
  );

  const pickBranchScope = (ref: string) => {
    setHistoryScope(ref);
    branchOpen.set(false);
    branchQuery.set("");
  };

  const submitBranchSearch = () => {
    const first = branchOptions()[0];
    if (first) pickBranchScope(first.ref);
    else if (showAllBranchesOption()) pickBranchScope("");
  };

  const showAllAuthorsOption = computed(() => {
    const needle = authorQuery().trim().toLowerCase();
    return !needle || "all authors".includes(needle);
  });

  const filteredAuthorOptions = computed(() => {
    const needle = authorQuery().trim().toLowerCase();
    if (!needle) return authorOptions();
    return authorOptions().filter((item) => item.searchText.includes(needle));
  });

  const authorListHeight = computed(() =>
    Math.min(MAX_BRANCH_LIST_HEIGHT, filteredAuthorOptions().length * POPOVER_ROW_HEIGHT + 8),
  );

  const pickAuthor = (name: string) => {
    authorFilter.set(name);
    authorOpen.set(false);
    authorQuery.set("");
  };

  const submitAuthorSearch = () => {
    const first = filteredAuthorOptions()[0];
    if (first) pickAuthor(first.name);
    else if (showAllAuthorsOption()) pickAuthor("");
  };

  const dateShort = () => DATE_OPTIONS.find((item) => item.id === dateFilter())?.short ?? "Date";

  return <View testID="history-filter-bar"
    class="h-7 shrink-0 flex-row items-center gap-1 border-b border-border bg-sidebar px-2">
    <FilterPopover
      open={branchOpen}
      setOpen={(open) => { branchOpen.set(open); if (!open) branchQuery.set(""); }}
      widthClass="w-[272px]"
      trigger={<FilterChip testID="history-filter-branch" icon="gitBranch" primary
        accessibilityLabel="Filter history by branch or tag"
        label={scope() ? scopeLabel() : "All branches"}
        active={!!scope()}
        open={branchOpen()} />}>
      <View class="border-b border-border px-2 py-2">
        <View class="h-7 flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-search-field px-2">
          <Icon name="search" size={12} color={token("search-icon")} />
          <Input testID="history-filter-branch-search"
            accessibilityLabel="Filter branches and tags"
            value={branchQuery()}
            placeholder="Filter branches & tags…"
            autoFocus
            submitBehavior="submit"
            onChange={({ value }) => branchQuery.set(value)}
            onSubmit={submitBranchSearch}
            class="h-full min-w-0 flex-1 bg-transparent text-(length:--text-body) text-foreground"
            style={{ fontFamily: interfaceFont() }} />
          <If when={!!branchQuery()}>
            <Button accessibilityLabel="Clear branch filter search"
              onPress={() => branchQuery.set("")}
              class="h-5 w-5 shrink-0 items-center justify-center rounded-(--radius-control) hover:bg-control-hover">
              <Icon name="close" size={10} color={token("search-icon")} />
            </Button>
          </If>
        </View>
      </View>

      <If when={showAllBranchesOption()}>
        <View class="px-1.5 pt-1.5" classList={{ "pb-1.5": branchOptions().length === 0 }}>
          <PopoverRow testID="history-scope-all" label="All branches" icon="gitCommit"
            active={!scope()} onPress={() => pickBranchScope("")} />
        </View>
      </If>

      <If when={showAllBranchesOption() && branchOptions().length > 0}>
        <View class="mx-2 my-1 h-px bg-border/80" />
      </If>

      <If when={branchOptions().length > 0}>
        <List each={branchOptions()} keyExtractor={(item) => item.key}
          style={{ height: branchListHeight() }}
          estimatedItemSize={POPOVER_ROW_HEIGHT}
          contentClass={showAllBranchesOption() ? "px-1.5 pb-1.5" : "p-1.5"}>
          {(item) => {
            const badge = item().current
              ? "current"
              : item().kind === "remote"
                ? "remote"
                : item().kind === "tag"
                  ? "tag"
                  : undefined;
            return <PopoverRow
              testID={item().testID}
              label={item().label}
              icon={item().kind === "tag" ? "gitTag" : "gitBranch"}
              badge={badge}
              active={scope() === item().ref}
              onPress={() => pickBranchScope(item().ref)} />;
          }}
        </List>
      </If>

      <If when={!showAllBranchesOption() && branchOptions().length === 0}>
        <View class="h-14 items-center justify-center px-3">
          <Type role="caption" tone="muted-foreground">No matching branches or tags.</Type>
        </View>
      </If>
    </FilterPopover>

    <View class="mx-0.5 h-3.5 w-px bg-border/80" />

    <FilterPopover
      open={authorOpen}
      setOpen={(open) => { authorOpen.set(open); if (!open) authorQuery.set(""); }}
      widthClass="w-[244px]"
      trigger={<FilterChip testID="history-filter-author"
        accessibilityLabel="Filter history by author"
        label={authorFilter() ? authorFilter() : "Author"}
        active={!!authorFilter()}
        open={authorOpen()}
        disabled={authorOptions().length === 0 && !authorFilter()} />}>
      <View class="border-b border-border px-2 py-2">
        <View class="h-7 flex-row items-center gap-1.5 rounded-(--radius-control) border border-border bg-search-field px-2">
          <Icon name="search" size={12} color={token("search-icon")} />
          <Input testID="history-filter-author-search"
            accessibilityLabel="Filter authors"
            value={authorQuery()}
            placeholder="Filter authors…"
            autoFocus
            submitBehavior="submit"
            onChange={({ value }) => authorQuery.set(value)}
            onSubmit={submitAuthorSearch}
            class="h-full min-w-0 flex-1 bg-transparent text-(length:--text-body) text-foreground"
            style={{ fontFamily: interfaceFont() }} />
          <If when={!!authorQuery()}>
            <Button accessibilityLabel="Clear author filter search"
              onPress={() => authorQuery.set("")}
              class="h-5 w-5 shrink-0 items-center justify-center rounded-(--radius-control) hover:bg-control-hover">
              <Icon name="close" size={10} color={token("search-icon")} />
            </Button>
          </If>
        </View>
      </View>

      <If when={showAllAuthorsOption()}>
        <View class="px-1.5 pt-1.5" classList={{ "pb-1.5": filteredAuthorOptions().length === 0 }}>
          <PopoverRow testID="history-author-all" label="All authors"
            active={!authorFilter()} onPress={() => pickAuthor("")} />
        </View>
      </If>

      <If when={showAllAuthorsOption() && filteredAuthorOptions().length > 0}>
        <View class="mx-2 my-1 h-px bg-border/80" />
      </If>

      <If when={filteredAuthorOptions().length > 0}>
        <List each={filteredAuthorOptions()} keyExtractor={(item) => item.name}
          style={{ height: authorListHeight() }}
          estimatedItemSize={POPOVER_ROW_HEIGHT}
          contentClass={showAllAuthorsOption() ? "px-1.5 pb-1.5" : "p-1.5"}>
          {(item) =>
            <PopoverRow
              testID={`history-author-${slugifyId(item().name)}`}
              label={item().name}
              badge={`${item().count}`}
              badgeMono
              active={authorFilter() === item().name}
              onPress={() => pickAuthor(item().name)} />
          }
        </List>
      </If>

      <If when={!showAllAuthorsOption() && filteredAuthorOptions().length === 0}>
        <View class="h-14 items-center justify-center px-3">
          <Type role="caption" tone="muted-foreground">No matching authors.</Type>
        </View>
      </If>
    </FilterPopover>

    <FilterPopover
      open={dateOpen}
      setOpen={(open) => dateOpen.set(open)}
      widthClass="w-[176px]"
      trigger={<FilterChip testID="history-filter-date"
        accessibilityLabel="Filter history by date"
        label={dateShort()}
        active={dateFilter() !== "all"}
        open={dateOpen()} />}>
      <View class="flex-col p-1.5">
        <Each of={DATE_OPTIONS} key={(item) => item.id}>{(item) =>
          <PopoverRow
            testID={`history-date-${item().id}`}
            label={item().label}
            active={dateFilter() === item().id}
            onPress={() => { dateFilter.set(item().id); dateOpen.set(false); }} />
        }</Each>
      </View>
    </FilterPopover>

    <FilterChip testID="history-filter-no-merges"
      accessibilityLabel="Hide merge commits"
      label="No merges"
      active={noMerges()}
      chevron={false}
      onPress={() => noMerges.update((value) => !value)} />

    <View class="flex-1" />

    <If when={hasContentFilter()}>
      <Type testID="history-filter-count" role="caption" family="mono" tone="subtle-foreground" class="shrink-0 px-1">
        {`${filtered().length}/${commits().length}`}
      </Type>
    </If>
    <If when={hasAnyFilter()}>
      <Button testID="history-filter-clear" accessibilityLabel="Clear all history filters"
        onPress={clearHistoryFilters}
        class="h-[22px] shrink-0 flex-row items-center gap-1 rounded-(--radius-control) px-1.5 hover:bg-control-hover active:bg-control-pressed">
        <Icon name="close" size={10} color={token("subtle-foreground")} />
        <Type role="caption" tone="muted-foreground">Clear</Type>
      </Button>
    </If>
    <If when={!!props.trailing}>
      <View class="mx-0.5 h-3.5 w-px bg-border/80" />
      <View class="shrink-0 flex-row items-center gap-0.5">
        {props.trailing?.()}
      </View>
    </If>
  </View>;
}
