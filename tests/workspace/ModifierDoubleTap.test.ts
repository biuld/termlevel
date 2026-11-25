import { expect, test } from "nsh/test";
import type { Modifiers } from "nsh";
import { ModifierDoubleTap, modifierName, type ModifierName } from "../../ui/app/modifier-double-tap";

const none: Modifiers = { control: false, alt: false, shift: false, platform: false };
const shiftHeld = { ...none, shift: true };
const controlHeld = { ...none, control: true };
const optionHeld = { ...none, alt: true };
const shiftOptionHeld = { ...none, shift: true, alt: true };
const shiftCommandHeld = { ...none, shift: true, platform: true };

function down(detector: ModifierDoubleTap, modifier: ModifierName, modifiers: Modifiers, at: number) {
  return detector.feed({ kind: "down", modifier, modifiers, at });
}

function up(detector: ModifierDoubleTap, modifier: ModifierName, at: number) {
  return detector.feed({ kind: "up", modifier, modifiers: none, at });
}

/** One press and release; returns what the release fired. */
function tap(detector: ModifierDoubleTap, modifier: ModifierName, modifiers: Modifiers, at: number) {
  expect(down(detector, modifier, modifiers, at)).toBeNull();
  return up(detector, modifier, at + 20);
}

test("two quick taps fire on the second release", () => {
  const detector = new ModifierDoubleTap({ modifier: "shift" });
  expect(tap(detector, "shift", shiftHeld, 0)).toBeNull();
  expect(down(detector, "shift", shiftHeld, 100)).toBeNull();
  expect(up(detector, "shift", 120)).toBe("shift");
});

test("a slow second tap does not fire and the next pair starts fresh", () => {
  const detector = new ModifierDoubleTap({ modifier: "shift" });
  expect(tap(detector, "shift", shiftHeld, 0)).toBeNull();
  expect(down(detector, "shift", shiftHeld, 301)).toBeNull();
  expect(up(detector, "shift", 321)).toBeNull();
  expect(tap(detector, "shift", shiftHeld, 400)).toBeNull();
  expect(down(detector, "shift", shiftHeld, 500)).toBeNull();
  expect(up(detector, "shift", 520)).toBe("shift");
});

test("exactly the window still fires", () => {
  const detector = new ModifierDoubleTap({ modifier: "shift" });
  expect(tap(detector, "shift", shiftHeld, 0)).toBeNull();
  expect(down(detector, "shift", shiftHeld, 300)).toBeNull();
  expect(up(detector, "shift", 320)).toBe("shift");
});

test("another key cancels the gesture", () => {
  const detector = new ModifierDoubleTap({ modifier: "shift" });
  expect(tap(detector, "shift", shiftHeld, 0)).toBeNull();
  expect(detector.feed({ kind: "other", at: 50 })).toBeNull();
  expect(down(detector, "shift", shiftHeld, 100)).toBeNull();
  expect(up(detector, "shift", 120)).toBeNull();
  expect(tap(detector, "shift", shiftHeld, 200)).toBeNull();
  expect(down(detector, "shift", shiftHeld, 240)).toBeNull();
  expect(up(detector, "shift", 260)).toBe("shift");
});

test("a modifier press right after another key is ignored", () => {
  const detector = new ModifierDoubleTap({ modifier: "shift" });
  expect(detector.feed({ kind: "other", at: 0 })).toBeNull();
  expect(down(detector, "shift", shiftHeld, 50)).toBeNull();
  expect(up(detector, "shift", 70)).toBeNull();
  expect(tap(detector, "shift", shiftHeld, 120)).toBeNull();
  expect(down(detector, "shift", shiftHeld, 150)).toBeNull();
  expect(up(detector, "shift", 170)).toBe("shift");
});

test("another modifier cancels the gesture", () => {
  const detector = new ModifierDoubleTap({ modifier: "shift" });
  expect(tap(detector, "shift", shiftHeld, 0)).toBeNull();
  expect(down(detector, "shift", shiftCommandHeld, 100)).toBeNull();
  expect(up(detector, "shift", 120)).toBeNull();
});

test("the detector is generic over the modifier", () => {
  const detector = new ModifierDoubleTap({ modifier: "control" });
  expect(tap(detector, "shift", shiftHeld, 0)).toBeNull();
  expect(tap(detector, "shift", shiftHeld, 50)).toBeNull();
  expect(tap(detector, "control", controlHeld, 200)).toBeNull();
  expect(tap(detector, "control", controlHeld, 250)).toBe("control");
});

test("required modifiers must be held", () => {
  const detector = new ModifierDoubleTap({ modifier: "shift", required: ["option"] });
  expect(tap(detector, "shift", shiftHeld, 0)).toBeNull();
  expect(tap(detector, "shift", shiftHeld, 50)).toBeNull();
  expect(tap(detector, "shift", shiftOptionHeld, 200)).toBeNull();
  expect(tap(detector, "shift", shiftOptionHeld, 250)).toBe("shift");
});

test("required modifier transitions between taps do not reset", () => {
  const detector = new ModifierDoubleTap({ modifier: "shift", required: ["option"] });
  expect(tap(detector, "shift", shiftOptionHeld, 0)).toBeNull();
  expect(up(detector, "option", 40)).toBeNull();
  expect(down(detector, "option", optionHeld, 60)).toBeNull();
  expect(down(detector, "shift", shiftOptionHeld, 100)).toBeNull();
  expect(up(detector, "shift", 120)).toBe("shift");
});

test("a non-required modifier press resets", () => {
  const detector = new ModifierDoubleTap({ modifier: "shift" });
  expect(tap(detector, "shift", shiftHeld, 0)).toBeNull();
  expect(down(detector, "option", optionHeld, 40)).toBeNull();
  expect(down(detector, "shift", shiftHeld, 100)).toBeNull();
  expect(up(detector, "shift", 120)).toBeNull();
});

test("losing focus resets the gesture", () => {
  const detector = new ModifierDoubleTap({ modifier: "shift" });
  expect(tap(detector, "shift", shiftHeld, 0)).toBeNull();
  expect(detector.feed({ kind: "focusLost" })).toBeNull();
  expect(down(detector, "shift", shiftHeld, 100)).toBeNull();
  expect(up(detector, "shift", 120)).toBeNull();
});

test("maps NSH modifier key names", () => {
  expect(modifierName("Shift")).toBe("shift");
  expect(modifierName("Control")).toBe("control");
  expect(modifierName("Alt")).toBe("option");
  expect(modifierName("Meta")).toBe("command");
  expect(modifierName("CapsLock")).toBeNull();
  expect(modifierName("a")).toBeNull();
});
