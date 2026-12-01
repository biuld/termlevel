import { expect, test } from "nsh/test";
import { createRefreshGate } from "../../ui/app/global-refresh";
import { createTrailingDebounce } from "../../ui/shared/async";
import { startAsyncWatch } from "../../ui/shared/watch";

test("createRefreshGate enforces single-flight and cooldown throttling", async () => {
  let clock = 10_000;
  let runs = 0;
  const states: boolean[] = [];
  let release: (() => void) | null = null;

  const gate = createRefreshGate({
    cooldownMs: 1_000,
    now: () => clock,
    onRefreshingChange: (active) => states.push(active),
    run: () => {
      runs++;
      return new Promise<void>((resolve) => { release = resolve; });
    },
  });

  // First trigger runs and blocks concurrent triggers while in flight.
  const first = gate.trigger();
  expect(gate.isRefreshing()).toBe(true);
  expect(await gate.trigger()).toBe(false);
  expect(await gate.trigger({ force: true })).toBe(false);
  expect(runs).toBe(1);

  release!();
  expect(await first).toBe(true);
  expect(gate.isRefreshing()).toBe(false);
  expect(states).toEqual([true, false]);

  // Repeat trigger within cooldown is ignored.
  clock += 500;
  expect(await gate.trigger()).toBe(false);
  expect(runs).toBe(1);

  // Trigger after cooldown succeeds.
  clock += 500;
  const second = gate.trigger();
  expect(runs).toBe(2);
  release!();
  expect(await second).toBe(true);
});

test("createRefreshGate clears refreshing state if the refresh task throws", async () => {
  let clock = 5_000;
  const gate = createRefreshGate({
    cooldownMs: 1_000,
    now: () => clock,
    run: async () => { throw new Error("boom"); },
  });

  let caught = false;
  try {
    await gate.trigger();
  } catch {
    caught = true;
  }
  expect(caught).toBe(true);
  expect(gate.isRefreshing()).toBe(false);

  clock += 1_000;
  let caughtSecond = false;
  try {
    await gate.trigger();
  } catch {
    caughtSecond = true;
  }
  expect(caughtSecond).toBe(true);
});

test("createTrailingDebounce coalesces rapid calls and supports cancel", async () => {
  let calls = 0;
  const debounced = createTrailingDebounce(25, () => { calls++; });

  debounced.trigger();
  debounced.trigger();
  debounced.trigger();
  await new Promise<void>((resolve) => setTimeout(resolve, 60));
  expect(calls).toBe(1);

  debounced.trigger();
  debounced.cancel();
  await new Promise<void>((resolve) => setTimeout(resolve, 60));
  expect(calls).toBe(1);
});

test("startAsyncWatch.ensureAlive leaves healthy streams untouched and reconnects dead streams", async () => {
  let nextId = 0;
  const opened: number[] = [];
  const closed: number[] = [];
  const setCalls: number[] = [];
  const received: string[][] = [];
  const waiters = new Map<number, (items: string[]) => void>();

  const handle = startAsyncWatch({
    open: () => {
      const id = ++nextId;
      opened.push(id);
      return id;
    },
    set: async (id) => {
      setCalls.push(id);
    },
    next: (id) => new Promise<string[]>((resolve) => {
      waiters.set(id, resolve);
    }),
    close: (id) => {
      closed.push(id);
      const resolve = waiters.get(id);
      if (resolve) {
        waiters.delete(id);
        resolve([]);
      }
    },
    key: () => "root\0dir",
    onChanged: (items) => received.push(items),
  });

  await new Promise<void>((resolve) => setTimeout(resolve, 10));
  expect(opened).toEqual([1]);
  expect(setCalls).toEqual([1]);

  // Healthy stream: ensureAlive is a no-op.
  handle.ensureAlive();
  await new Promise<void>((resolve) => setTimeout(resolve, 10));
  expect(opened).toEqual([1]);
  expect(setCalls).toEqual([1]);
  expect(closed).toEqual([]);

  // Simulate remote stream drop (empty EOF from next).
  const drop = waiters.get(1)!;
  waiters.delete(1);
  drop([]);
  await new Promise<void>((resolve) => setTimeout(resolve, 10));

  // ensureAlive closes the dead subscription, opens a fresh one, and re-arms set().
  handle.ensureAlive();
  await new Promise<void>((resolve) => setTimeout(resolve, 10));
  expect(closed).toEqual([1]);
  expect(opened).toEqual([1, 2]);
  expect(setCalls).toEqual([1, 2]);

  // New stream delivers pushed changes.
  const deliver = waiters.get(2)!;
  waiters.delete(2);
  deliver(["src"]);
  await new Promise<void>((resolve) => setTimeout(resolve, 10));
  expect(received).toEqual([["src"]]);

  handle.stop();
  expect(closed).toEqual([1, 2]);
});

test("startAsyncWatch self-heals on unexpected stream EOF when active", async () => {
  let nextId = 0;
  const opened: number[] = [];
  const received: string[][] = [];
  const waiters = new Map<number, (items: string[]) => void>();
  let active = true;

  const handle = startAsyncWatch({
    open: () => {
      const id = ++nextId;
      opened.push(id);
      return id;
    },
    set: async () => {},
    next: (id) => new Promise<string[]>((resolve) => {
      waiters.set(id, resolve);
    }),
    close: (id) => {
      const resolve = waiters.get(id);
      if (resolve) {
        waiters.delete(id);
        resolve([]);
      }
    },
    key: () => "root\0dir",
    active: () => active,
    onChanged: (items) => received.push(items),
  });

  await new Promise<void>((resolve) => setTimeout(resolve, 10));
  expect(opened).toEqual([1]);

  // Drop stream unexpectedly without calling ensureAlive().
  const drop = waiters.get(1)!;
  waiters.delete(1);
  drop([]);

  // Wait past the initial 1 s reconnect backoff so the watch self-heals automatically.
  await new Promise<void>((resolve) => setTimeout(resolve, 1150));
  expect(opened).toEqual([1, 2]);

  const deliver = waiters.get(2)!;
  waiters.delete(2);
  deliver(["docs"]);
  await new Promise<void>((resolve) => setTimeout(resolve, 10));
  expect(received).toEqual([["docs"]]);

  active = false;
  handle.stop();
});
