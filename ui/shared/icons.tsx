import { Canvas, Path2D, token } from "nsh";

const paths = {
  diffUnified: "M4 4H20V20H4Z M7 8H17 M7 12H17 M7 16H17",
  splitRight: "M4 4H20V20H4Z M12 4V20 M15 12H19 M17 10L19 12L17 14",
  splitDown: "M4 4H20V20H4Z M4 12H20 M12 15V19 M10 17L12 19L14 17",
  maximize: "M9 4H4V9 M15 4H20V9 M4 15V20H9 M20 15V20H15",
  restore: "M4 9H9V4 M15 4V9H20 M4 15H9V20 M15 20V15H20",
  terminal: "M4 5L10 11L4 17 M12 17H20",
  output: "M4 6L8 10L4 14 M11 7H20 M11 12H20 M4 18H20",
  plus: "M12 5V19 M5 12H19",
  minus: "M5 12H19",
  close: "M6 6L18 18 M18 6L6 18",
  chevron: "M9 5L16 12L9 19",
  chevronLeft: "M15 5L8 12L15 19",
  up: "M5 15L12 8L19 15",
  down: "M5 9L12 16L19 9",
  sidebar: "M4 4H20V20H4Z M10 4V20",
  sidebarRight: "M4 4H20V20H4Z M14 4V20",
  folder: "M3 6H10L12 8H21V19H3Z",
  folderPlus: "M3 6H10L12 8H21V19H3Z M12 11V17 M9 14H15",
  finder: "M4 4H20V20H4Z M8.5 9V11 M15.5 9V11 M8.5 14.5C10.5 16.5 13.5 16.5 15.5 14.5",
  files: "M8 7H14L19 12V21H8Z M14 7V12H19 M4 4H13V7 M4 4V16H8",
  more: "M5 11H6V12H5Z M11 11H12V12H11Z M17 11H18V12H17Z",
  settings: "M9 3H15L16 6L19 7L22 12L19 17L16 18L15 21H9L8 18L5 17L2 12L5 7L8 6Z M12 8A4 4 0 1 0 12 16A4 4 0 1 0 12 8",
  pin: "M8 3H16L15 9L18 12V14H6V12L9 9Z M12 14V21",
  search: "M10 3A7 7 0 1 0 10 17A7 7 0 1 0 10 3 M15 15L21 21",
  arrow: "M5 12H19 M13 6L19 12L13 18",
  bell: "M6 10A6 6 0 0 1 18 10V15L20 18H4L6 15Z M10 21H14",
  book: "M4 4H10L12 6L14 4H20V19H14L12 21L10 19H4Z M12 6V21",
  info: "M12 3A9 9 0 1 0 12 21A9 9 0 1 0 12 3 M12 11V17 M12 7V7.5",
  shield: "M12 3L20 6V11C20 16 16 20 12 22C8 20 4 16 4 11V6Z M12 8V13 M12 16V16.5",
  question: "M12 3A9 9 0 1 0 12 21A9 9 0 1 0 12 3 M9 9A3 3 0 0 1 15 9C15 11 12 11 12 14 M12 17V17.5",
  lock: "M6 10H18V21H6Z M8 10V7A4 4 0 0 1 16 7V10 M12 14V17",
  check: "M5 12L10 17L19 7",
  save: "M5 3H17L21 7V21H3V3Z M7 3V9H17V3 M7 21V13H17V21",
  alert: "M12 3A9 9 0 1 0 12 21A9 9 0 1 0 12 3 M12 8V13 M12 16.5V17",
  xCircle: "M12 3A9 9 0 1 0 12 21A9 9 0 1 0 12 3 M9 9L15 15 M15 9L9 15",
  dashboard: "M4 4H10V10H4Z M14 4H20V10H14Z M4 14H10V20H4Z M14 14H20V20H14Z",
  ungrouped: "M5 5H9V9H5Z M15 5H19V9H15Z M5 15H9V19H5Z M15 15H19V19H15Z",
  gitBranch: "M7 5V15 M7 9A4 4 0 0 0 11 13H14A4 4 0 0 1 18 17V20 M7 3A2 2 0 1 0 7 7A2 2 0 1 0 7 3 M18 18A2 2 0 1 0 18 22A2 2 0 1 0 18 18",
  gitCommit: "M12 8A4 4 0 1 0 12 16A4 4 0 1 0 12 8 M12 3V8 M12 16V21",
  gitTag: "M4 4H11L20 13L13 20L4 11Z M8 8V8.5",
  gitWorktree: "M6 4V20 M6 4A2 2 0 1 0 6 8A2 2 0 1 0 6 4 M6 13H13A4 4 0 0 0 17 9V8 M17 8A2 2 0 1 0 17 4A2 2 0 1 0 17 8 M6 16A2 2 0 1 0 6 20A2 2 0 1 0 6 16",
  trash: "M4 7H20 M9 7V4H15V7 M6 7L7 21H17L18 7 M10 11V17 M14 11V17",
  file: "M6 3H14L19 8V21H6Z M14 3V8H19",
  refresh: "M20 11A8 8 0 1 1 17.5 5.5 M20 3V9H14",
  gitFetch: "M12 3V15 M8 11L12 15L16 11 M4 17V20H20V17",
  gitPush: "M6 4V16 M6 4A2 2 0 1 0 6 8A2 2 0 1 0 6 4 M6 16A2 2 0 1 0 6 20A2 2 0 1 0 6 16 M14 18V7 M11 10L14 7L17 10 M14 18H20",
  gitPull: "M6 4V16 M6 4A2 2 0 1 0 6 8A2 2 0 1 0 6 4 M6 16A2 2 0 1 0 6 20A2 2 0 1 0 6 16 M14 5V13 M11 10L14 13L17 10 M14 13V18H20",
  gitCheckout: "M4 12H18 M13 7L18 12L13 17 M4 5V19",
  copy: "M8 8H20V20H8Z M5 16H3V3H16V5",
  export: "M12 15V4 M8 8L12 4L16 8 M4 16V20H20V16",
  eye: "M2 12C4.5 7 8 5 12 5C16 5 19.5 7 22 12C19.5 17 16 19 12 19C8 19 4.5 17 2 12Z M12 9A3 3 0 1 0 12 15A3 3 0 1 0 12 9",
  locate: "M12 3V6 M12 18V21 M3 12H6 M18 12H21 M12 6A6 6 0 1 0 12 18A6 6 0 1 0 12 6 M12 11A1 1 0 1 0 12 13A1 1 0 1 0 12 11",
  hosts: "M12 3.5A2.5 2.5 0 1 0 12 8.5A2.5 2.5 0 1 0 12 3.5 M6 15.5A2.5 2.5 0 1 0 6 20.5A2.5 2.5 0 1 0 6 15.5 M18 15.5A2.5 2.5 0 1 0 18 20.5A2.5 2.5 0 1 0 18 15.5 M12 8.5V12.5 M12 12.5L7.8 16 M12 12.5L16.2 16",
  plug: "M12 21V16 M9 3V8 M15 3V8 M7 8H17V11A5 5 0 0 1 12 16A5 5 0 0 1 7 11Z",
  power: "M12 3V11 M6.5 6.8A7.5 7.5 0 1 0 17.5 6.8",
  detach: "M9 4H5V20H9 M16 16L20 12L16 8 M20 12H9",
} as const;

export type IconName = keyof typeof paths;

const cachedPaths = new Map<IconName, Path2D>();

function iconPath(name: IconName): Path2D {
  let compiled = cachedPaths.get(name);
  if (!compiled) {
    compiled = new Path2D(paths[name]);
    cachedPaths.set(name, compiled);
  }
  return compiled;
}

export function Icon(props: { name: IconName; size?: number; color?: string }) {
  return <Canvas
    style={{ width: props.size ?? 18, height: props.size ?? 18, pointerEvents: "none" }}
    draw={(cx, { width }) => {
      cx.scale(width / 24, width / 24);
      cx.strokeStyle = props.color ?? token("icon");
      cx.lineWidth = 1.65;
      cx.lineCap = "round";
      cx.lineJoin = "round";
      cx.stroke(iconPath(props.name));
    }}
  />;
}
