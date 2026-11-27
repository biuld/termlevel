import { expect, test } from "nsh/test";
import type { DockAreaLayout } from "nsh/base";
import {
  closeGroup,
  groupsOf,
  languageLabel,
  panelsOf,
  splitPane,
  syncLayout,
  tabDisplayNames,
  topRightGroup,
} from "../../ui/files/editor/dock-layout";

test("syncLayout adds, activates, and prunes tabs while collapsing empty splits", () => {
  const empty: DockAreaLayout = { center: { type: "tabs", panels: [] } };
  const one = syncLayout(empty, ["a.ts"], "a.ts", null);
  expect(panelsOf(one)).toEqual(["a.ts"]);

  const two = syncLayout(one, ["a.ts", "b.ts"], "b.ts", "a.ts");
  expect(panelsOf(two)).toEqual(["a.ts", "b.ts"]);
  expect(groupsOf(two.center)[0].activeIndex).toBe(1);

  const split = splitPane(two, "b.ts", "horizontal")!;
  expect(split).not.toBeNull();
  expect(groupsOf(split.center)).toHaveLength(2);
  expect(topRightGroup(split.center)?.panels).toEqual(["b.ts"]);

  // Pruning the sole panel in the right split collapses back to a single tabs node.
  const pruned = syncLayout(split, ["a.ts"], "a.ts", "b.ts");
  expect(pruned.center.type).toBe("tabs");
  expect(panelsOf(pruned)).toEqual(["a.ts"]);
});

test("splitPane and closeGroup rearrange and merge groups cleanly", () => {
  const base: DockAreaLayout = { center: { type: "tabs", panels: ["a.ts", "b.ts", "c.ts"], activeIndex: 1 } };
  expect(splitPane({ center: { type: "tabs", panels: ["a.ts"] } }, "a.ts", "horizontal")).toBeNull();

  const split = splitPane(base, "b.ts", "vertical")!;
  expect(split.center.type).toBe("split");
  expect(groupsOf(split.center).map((g) => g.panels)).toEqual([["a.ts", "c.ts"], ["b.ts"]]);

  const merged = closeGroup(split, "b.ts")!;
  expect(merged.center.type).toBe("tabs");
  expect(panelsOf(merged)).toEqual(["a.ts", "c.ts", "b.ts"]);
});

test("tabDisplayNames disambiguates colliding basenames", () => {
  const names = tabDisplayNames(["src/index.ts", "ui/index.ts", "README.md"]);
  expect(names.get("src/index.ts")).toEqual({ title: "index.ts", detail: "src" });
  expect(names.get("ui/index.ts")).toEqual({ title: "index.ts", detail: "ui" });
  expect(names.get("README.md")).toEqual({ title: "README.md" });
});

test("languageLabel identifies common languages and fallbacks", () => {
  expect(languageLabel("src/app.tsx")).toBe("TSX");
  expect(languageLabel("Cargo.toml")).toBe("TOML");
  expect(languageLabel("src/lib.rs")).toBe("Rust");
  expect(languageLabel("Dockerfile")).toBe("Dockerfile");
  expect(languageLabel("README")).toBe("Plain Text");
  expect(languageLabel(null)).toBe("");
});
