# Changelog

## 0.8.3

- Edit CLI agent arguments from **Settings → CLI agents**, including adding `--yolo` to OpenCode, and enter arguments when adding a new agent.

[Release notes](docs/releases/v0.8.3.md)

## 0.8.2

- **New terminal** now appears above **Open web** in the desktop sidebar.

- Click file and folder paths in desktop chats and terminals to reveal files or open folders in your system file manager. This works within the active local workspace.

- Open ordinary links from desktop chats, Markdown and terminals in your system browser, including Little Zen when enabled. Choose **Settings → Links → Inside Tote** or right-click a link to override the default once.

- Adjust document and terminal text sizes in **Settings → Behavior** on desktop. Zoom PDFs, images, Markdown, text, code and isolated HTML previews independently in each pane.

- Click “Visualization unavailable on this device.” or **Find chart** in a desktop terminal to find saved HTML charts in the current workspace. The isolated preview supplies basic chart styles and keeps controls local. **Copy request for Codex** helps you ask for an offline copy.

[Release notes](docs/releases/v0.8.2.md)

## 0.8.1

- Share up to 16 Android files to a workspace inbox. Review names and destinations, follow progress and cancel without overwriting files.
- Read PDFs on Android with page navigation and zoom. The phone renders pages in an isolated process.
- Enable private agent alerts from a selected computer for up to an hour while away. Stop from Android or inside Tote.

[Release notes](docs/releases/v0.8.1.md) · [Android guide](mobile/README.md#sharing-files-and-checking-for-alerts)

## 0.8.0

- Add desktop workspace templates for development and research. Save your own groups, layouts, file paths, tools and role names.
- Preview missing tools and documents on the selected host. Choose which panes to add and which terminals to start. Existing sessions keep their identities.
- Review an optional workflow and queue it as unassigned tasks. Sending work always requires approval.

[Release notes](docs/releases/v0.8.0.md) · [Workspace templates](docs/operations.md#workspace-templates)

## 0.7.2

- Update the desktop device connection library to fix two denial-of-service issues in ws.
- Update Electron to 45.8.1 and chokidar to 6.0.1. Check the packaged versions of all three dependencies against the lockfile.
- Keep live sessions on the current background host until all its terminals finish. Reopen the updated viewer to queue the new host runtime.

[Release notes](docs/releases/v0.7.2.md) · [Dependency review](docs/dependencies.md)

## 0.7.1

- Organize Android workspace tools into Work, Terminal and Phone. Find an action across all three with **Find a tool**.
- Add **Alt ↑** and **Alt ↓** for Codex and make all four **Shift** arrows visible without horizontal scrolling. Tap **Keys** beside the message box.
- Route console taps to the draft on Android. Typing and pasting into an unwrapped terminal can no longer send input behind the message box.

## 0.7.0

- Restore desktop windows, workspace selection, groups, panes and supported web conversations. Choose the startup behavior under **Settings → Recovery**.
- Open **Sessions** on desktop and Android to reconnect to live terminals or review interrupted work. Use exact provider IDs to resume several agents in one workspace.
- Protect against duplicate launches, stale workspace or CLI choices and replay of previous input. Keep custom commands manual.
- Refresh the task overview when a queue becomes available again, preserving edits and delivery reviews.

[Session recovery](docs/sessions.md) · [Release notes](docs/releases/v0.7.0.md)

## 0.6.0

- Direct agents across computers in **Inbox**. Name sessions, open a request, reply once and review the result. Local Claude Code and Codex events and generic notifications are optional.
- Plan work with **Tasks**, reusable workflows, reviewed handoffs and earliest start times. Confirm each send and mark each result done.
- Search workspaces, files and terminal history. Review Git changes on desktop and Android.
- Protect document saves, compare external edits, review unsaved work before quitting and hide terminals without stopping them. Optional encrypted draft recovery covers desktop documents and phone terminal messages.
- Keep Android controls above the keyboard. Review reported permission menus separately from draft messages. Improve desktop keyboard access and screen reader support.
- Set full, read-only terminal or blocked access per device. Limit guest permissions and isolate HTML previews. Verify signed desktop release metadata for subsequent updates.

[Operator guide](docs/operations.md) · [Release notes](docs/releases/v0.6.0.md) · [Dependency decisions](docs/dependencies.md)

## 0.5.0 — 2026-11-17

- Releases: align desktop and Android at 0.5.0 with validated metadata, preview packaging and real packaged-PTY checks, production signing configuration, checksums, and draft-only tagged releases.
- Updates: verified, explicit Linux AppImage and Android download/install flows with checksum/signing checks, draft protection and interrupted-download recovery; package-managed installs retain manual guidance.
- Background host: keep real PTY sessions alive across desktop quit/crash/replacement; upgrade the host explicitly after finishing agents.
- Terminals: fix fractional-size scrollbar flicker and scroll resets during redraw, retain 5,000 history lines, launch new Codex profiles in scrollback-preserving mode, and prevent inherited NO_COLOR from suppressing agent colors.

- Diagnostics: desktop Settings and Android show connection/host versions, Tailscale and sharing status, terminal grid/viewport/sizing control, and recent categorized errors. Review and save a bounded JSON report without terminal contents, private paths, device identifiers, tokens or cookies; disconnected hosts use explicitly cached snapshots.

- Devices: detect stalled connections, bound socket/output/call queues, and acknowledge terminal output after parsing on desktop and Android. An overloaded viewer reconnects with a fresh synchronized replay while its PTYs and other viewers continue; input is never retried automatically.
- Android: bound native-to-WebView message queues and outgoing socket buffers, surface disconnect reasons, and retain reconnect backoff for repeatedly overloaded links.
- Shared layouts: save per workspace with host-checked revisions. Keep conflicting local layouts under an explicit choice, protect unsaved document buffers, and bind delayed saves to the device where the edit happened. Older hosts allow temporary local layout changes only.
- Documents: preserve text typed during an asynchronous file refresh and keep responses on their originating device.
- Configuration: flush and atomically replace JSON saves, keep the preceding valid version in a `.bak` file, and recover missing or damaged files with a visible notice. Damaged files are preserved; unrecoverable configuration stops startup instead of silently resetting it.
- Validation: GitHub Actions checks desktop logic on Linux, macOS and Windows, renderer regressions on Linux, and Android native tests, lint and debug APK builds.
- Windows: keep watching workspace roots named `dist` or another ignored cache name when the watcher normalizes path separators.
- Android: preserve ANSI, 256-color and truecolor foreground/background colors, bold and other text styles in the phone-width wrapped view. Attribute-only redraws now update even when the text is unchanged.
- Shared terminals: synchronize the host grid across desktop and Android viewers, including replay and live size changes. Desktop focus/input takes sizing control; background viewers cannot override it through layout updates.
- Queue terminal parsing, resizing and replay in order so concurrent viewers do not wrap cursor-addressed output at different widths. Smaller passive desktop panes can scroll the host grid.

## 0.4.0 — 2026-11-01

### Android companion

- Connect to desktop Tote over Tailscale as a client, with automatic discovery and reconnect.
- Navigate workspaces, groups and terminals through a side panel.
- Read phone-width wrapped terminal output without changing desktop PTY dimensions; switch to the original terminal grid when needed.
- Send terminal input, keep separate drafts, browse files and preview text or images.
- Dictate into an editable draft using the phone’s speech service. Transcription never sends automatically.
- Fix terminal-query handling that froze output and navigation when viewing Codex and other rich terminal applications.
- Fix workspace-switch races, stale group selection and terminal-output isolation between sessions.

### Desktop and devices

- Advertise shared Tote devices directly to same-owner Android peers over Tailscale; wired desktops and phones on different networks are supported.
- Include peer-directory hints so an updated computer can introduce older reachable Tote hosts.
- Keep host authorization and workspace ownership on the computer. Mobile viewing does not save or rearrange desktop layouts.

### Distribution and validation

- Publish Linux x64 AppImage, Debian and Arch packages alongside an Android debug-signed preview APK, all at version 0.4.0.
- Add Android emulator and live-server test tools, terminal-query regressions, drawer navigation tests and wrapped-output tests.
- Verify the installed APK against the actual main PC using native Android taps, live input/output, group/workspace switching and app background/foreground recovery.

The Android preview does not yet support mobile web-provider tabs, file editing/transfers, PDF previews or background audio recording. macOS and Windows remain available as source builds.
