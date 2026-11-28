import { token, type InputRef, type Signal } from "nsh";
import { FloatingFindBar } from "../shared/FindBar";

/** Case-insensitive hits in terminal text, in reading order. */
export function countMatches(text: string, query: string) {
  const needle = query.toLowerCase();
  if (!needle) return 0;
  let count = 0;
  for (const line of text.split("\n")) {
    const hay = line.toLowerCase();
    let from = 0;
    while (from <= hay.length - needle.length) {
      const at = hay.indexOf(needle, from);
      if (at < 0) break;
      count += 1;
      from = at + needle.length;
    }
  }
  return count;
}

const terminalFindTestIDs = {
  root: "find-in-terminal",
  input: "find-query",
  count: "find-count",
  previous: "find-previous",
  next: "find-next",
  close: "find-close",
};

export function FindBar(props: {
  paneWidth: number;
  query: Signal<string>;
  count: Signal<number>;
  index: Signal<number>;
  searching?: Signal<boolean>;
  onQuery: (value: string) => void;
  onMove: (delta: number) => void;
  onClose: () => void;
}) {
  let input: InputRef | null = null;
  const canNavigate = () => !!props.query() && !props.searching?.() && props.count() > 0;
  const label = () => {
    if (!props.query()) return "";
    if (props.searching?.()) return "Searching…";
    return props.count() ? `${props.index()} of ${props.count()}` : "No matches";
  };
  function move(delta: number) {
    if (!canNavigate()) return;
    props.onMove(delta);
    input?.focus();
  }

  return <FloatingFindBar
    paneWidth={props.paneWidth}
    maxWidth={token("width-terminal-find")}
    query={props.query()}
    placeholder="Find in terminal"
    accessibilityLabel="Find in terminal"
    countText={label()}
    noMatches={!!props.query() && !props.searching?.() && props.count() === 0}
    canNavigate={canNavigate()}
    autoFocus={true}
    inputRef={(node) => { input = node; }}
    testIDs={terminalFindTestIDs}
    onQuery={props.onQuery}
    onPrevious={() => move(-1)}
    onNext={() => move(1)}
    onClose={props.onClose} />;
}
