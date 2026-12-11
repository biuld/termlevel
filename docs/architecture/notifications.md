# Notifications architecture

The title-bar bell opens the in-app notification history and remains available when the sidebar is collapsed. `src/notifications.rs` aggregates the in-memory histories from the local `termleveld` and every connected remote `termleveld` (qualifying remote notice IDs and session IDs with `<host_id>::` so actions and jump-to-tab route to the owning host), independently of session-view mounting and session closure. The history is not written to the workspace document and is cleared when the daemon restarts.

## Limits

- The store keeps at most the latest 100 records.
- Each record carries its source, level, session ID, time and unread state.
- The same content from the same session within two seconds merges into one record with a count and is marked unread again.
- Titles are limited to 160 characters and bodies to 4,096 characters. Control characters are filtered out while newlines and tabs are preserved.

## Sources

| Source | Behavior |
| --- | --- |
| OSC 9 / OSC 777 | The Ghostty safe wrapper registers the official desktop-notification callback, copies owned title and body text, and passes it through a terminal BackendEvent to the Session, which writes the history. These are the notification sequences covered by the libghostty-vt 1.1.0 callback; OSC 99 is assembled by Termlevel's bounded OSC observer and also enters this history. |
| OSC 7501 transitions | Each record entering a blocked / error transition writes an extra notification carrying the record identity and generation. Working, done and OSC 9;4 progress do not enter the history. Transitions are decided per record, not by whether the aggregated icon changes. |
| BEL | The existing sidebar marker is retained, and the terminal bell is also recorded in the history. |
| Application errors | Session start / I/O / encoding errors, input-rejection warnings, non-zero process exits and application folder-dialog errors enter the same history with an `app` source. |
| Fetch / Pull / Push | Completion is written as a `git` success or failure record with its action, group ID, repository label and branch, and shows a toast in the top-right corner for 5 seconds. When system notifications are active, the macOS banner replaces that toast and the history record stays. Switching views during the operation does not lose the result, closing the toast does not remove the history record, and selecting the source returns to that group's Git History view while the group remains open. |
| File transfers | Active and recent uploads, downloads and terminal staging tasks managed by `Transfers` (`src/transfer/`, subscribed via `ui/transfers/`) are unified into the same Notification Center rather than a separate floating corner card. Active tasks render at the top of `NotificationPanel` via `TransferRow` with live progress bars, throughput and Cancel controls, while the title-bar bell displays a compact live progress bar and marks unseen completions with the unread indicator. Finished workspace transfers and transfer failures also surface the transient top-right toast while the panel is closed, and expose Reveal in Finder, Retry and Dismiss actions in the panel. Clearing all notifications clears finished transfers without cancelling in-flight transfers. |

The terminal no longer shows a status bar at the bottom; detailed errors and input rejections appear only in the notification panel. Clearing the history does not clear session errors or end a process. Status semantics, including which transitions produce notifications and what acknowledgement means, belong to [OSC integration and terminal status](../design/osc-status.md).

## System notifications

The persisted `systemNotifications` setting (Settings → Terminal, off by default) mirrors every new history record to macOS through NSH's `Notifications` API (UserNotifications). Every source is included: OSC 9 / OSC 777, BEL, OSC 7501 blocked / error transitions, application errors and fetch / pull results. Banners show even while Termlevel is in front; BEL banners are silent so the terminal bell is not doubled. One record keeps one banner identifier, so a repeated or merged notice replaces its banner instead of stacking. Turning the setting on asks macOS for permission; `denied` and `unavailable` leave it off and explain why. Removing a record or clearing the history closes the matching banners.

The development host (`./scripts/nsh dev` and `./scripts/nsh run`) has no bundle identifier, so macOS reports notifications as `unavailable` and shows nothing. System banners are verified with a packaged `.app` (`./scripts/nsh package --target macos`). Preview and headless hosts never call the system API. Pressing a banner brings Termlevel forward and selects the record's source tab when it is still open; a banner from an earlier launch has no live record and only brings the app forward.

## Push updates

`ui/notifications/notifications.ts` lives at the application root and is woken by `ui/app/daemon-sync.ts` whenever `Hosts.watchNext` signals `notificationsChanged` across local or connected remote hosts (falling back to a 250 ms revision poll only in headless environments without the native Watch binding). It reads bounded low-frequency data only when the revision changes and does not depend on any pane's refresh or event re-delivery, so hidden and remote sessions can still notify. Remote session notices are scoped to sessions mounted in the local workspace (keeping already-received notices visible after a session closes while suppressing noise from unmounted or detached remote sessions), and rows plus macOS banners display the owning remote host's label. The same refresh forwards records with a new ID or a higher repeat count to the system notifier; startup history and each newly connected remote host's initial history snapshot are seeded silently per host so old records are not replayed as banners.

## Panel behavior

`NotificationPanel.tsx` handles anchoring, the measured height of the first three entries (combining transfer tasks and daemon notices) and scrolling. `NotificationRow.tsx` and `TransferRow.tsx` share the same row hierarchy, semantic icons and inline actions; `chrome.tsx` owns the title-bar `NotificationBell` (unread dot and active-transfer progress bar) and transient `NotificationToast`. `NotificationRow.tsx` selects an existing tab through a session-ID callback supplied by the application; it never creates a session.

For OSC 7501 history, the `program` metadata carries `kind`, `app`, `title` and `message` from records sanitized by Rust. The UI consumes the actual message and does not infer a task type from the generated notification title.

Opening the panel marks the history as read. The panel supports removing individual records, clearing the history and returning to the source; if the source has been closed, its content remains but jumping to it is disabled. The history displays at most three entries by content height, limited by the available window height; additional content scrolls with a hint and a divider. While the panel is open it blocks terminal input, and Escape or an outside click closes it and restores input.

The visual treatment of notification rows is described in [UI and theme](../design/ui.md).

## Preview boundary

Product preview does not read or modify the real notification history and never asks for or shows system notifications. Preview Git and terminal sessions show unavailable messages, and no background Git tasks or terminal sessions run, so no new operational notifications are produced.
