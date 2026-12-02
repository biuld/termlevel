import { expect, open, test } from "nsh/test";

test("real shell writes update newly opened standalone Markdown previews without refresh", async () => {
  const app = await open("./fixtures/StandaloneWatchFixture.tsx", {
    platform: "macos", width: 1100, height: 850,
  });
  const root = app.texts().find((text) => text.startsWith("/tmp/termlevel-standalone-watch-"))!;
  const command = async (text: string) => {
    await app.type("id:watch-terminal", text);
    await app.keyboard.press("enter");
  };
  try {
    expect(!!root).toBe(true);
    await command(`mkdir -p '${root}'; printf '# First initial\\n' > '${root}/first.md'; printf '# Second initial\\n' > '${root}/second.md'; printf 'WATCH_%s\\n' READY`);
    await app.waitUntil(() => app.texts().some((text) => text.includes("WATCH_READY")));
    await app.press("id:watch-open-first");
    await app.waitFor("id:standalone-editor");
    await app.press("id:standalone-preview-toggle");
    await app.waitFor("id:file-text-preview >> text:First initial");

    await app.press("id:watch-open-second");
    await app.waitFor("id:standalone-editor");
    await app.press("id:standalone-preview-toggle");
    await app.waitFor("id:file-text-preview >> text:Second initial");
    await command(`printf '# Second changed\\n' > '${root}/second.md'`);
    await app.waitFor("id:file-text-preview >> text:Second changed");
    await command(`printf '# Second atomic\\n' > '${root}/second.tmp' && mv '${root}/second.tmp' '${root}/second.md'`);
    await app.waitFor("id:file-text-preview >> text:Second atomic");

    await app.press("id:watch-open-first");
    await app.waitFor("id:file-text-preview >> text:First initial");
    await command(`printf '# First changed\\n' > '${root}/first.md'`);
    await app.waitFor("id:file-text-preview >> text:First changed");
    await app.press("id:watch-open-second");
    await app.waitFor("id:file-text-preview >> text:Second atomic");

    await app.press("id:watch-toggle-visible");
    await command(`printf '# Changed while hidden\\n' > '${root}/second.md'; printf 'WATCH_%s\\n' HIDDEN`);
    await app.waitUntil(() => app.texts().some((text) => text.includes("WATCH_HIDDEN")));
    await app.press("id:watch-toggle-visible");
    await app.waitFor("id:file-text-preview >> text:Changed while hidden");
  } finally {
    if (root && /^\/tmp\/termlevel-standalone-watch-[a-zA-Z0-9_-]+$/.test(root)) {
      try {
        await command(`rm -f '${root}/first.md' '${root}/second.md' '${root}/second.tmp'; rmdir '${root}'; printf 'WATCH_%s\\n' CLEANED`);
        await app.waitUntil(() => app.texts().some((text) => text.includes("WATCH_CLEANED")));
      } catch { /* The isolated session still closes if the host has already exited. */ }
    }
    app.dispose();
  }
});
