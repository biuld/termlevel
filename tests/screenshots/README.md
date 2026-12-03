# Screenshot acceptance

Opt-in captures of the real macOS AppKit app, written to `docs/assets/screenshots/`. These files use the `.acceptance.tsx` suffix and are excluded from default headless discovery.

Captures run directly on the current Termlevel repository with privacy guards:

- Real workspace storage (`storage.json`) is never read or written (`persist` stays off).
- Terminals run a temporary `/bin/bash` wrapper in `/tmp` created by `setup.sh` with no personal startup files and a neutral `❯ ` prompt.
- Agent icons, progress and notification captures emit OSC 7501 / OSC 9;4 / OSC 777 sequences directly from the shell; no agent binary, account or private session is launched.
- The sample SSH host entry (`Mac Studio`) is configured in memory without reading `~/.ssh/config` or opening a network connection.

## Capture

```sh
./tests/screenshots/setup.sh
./tests/screenshots/run.sh project
```

`run.sh` copies `Project.acceptance.tsx` into gitignored `artifacts/` (so Git Changes captures never list temporary runner files), unsets `TERMLEVEL_DAEMON_CHILD`, and runs it with `--target macos`. Do not run full headless discovery at the same time.

A native run needs a foreground-capable macOS AppKit session. Review every captured image before committing it.
