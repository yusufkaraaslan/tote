# Tote for Android

A client-only Android app for Tote's existing device host. The phone never shares a device, starts a local shell, or owns workspace files. It connects to the desktop's v1 JSON WebSocket protocol over Tailscale.

**⋮ → Work → Sessions** opens the selected computer’s running, interrupted and finished
terminals and shared web panes. You can review saved conversation IDs on the
phone before resuming. Each new terminal runs on the computer. Android keeps
its workspace, group and pane choices on the phone. [Recovery guide](../docs/sessions.md)

## Install and connect

1. For a first install, choose the Android APK from the [latest stable release](https://github.com/yusufkaraaslan/tote/releases/latest). Android 13 or later is required. Android may ask for permission to install from the app opening the file. For an existing installation use **Updates** in Tote.
2. Install and connect Tailscale on the phone using the **same owner account** as the computer.
3. On the desktop, review **Settings → Devices → Access to this computer**. Select **Full control** for a trusted phone or **Terminals only** to read terminal output without typing. Enable **Share this computer**. Keep the background host running and the computer awake.
4. Open Tote on the phone and choose your computer. Desktop Tote sends discovery announcements directly to its owner's online Android devices through Tailscale. **No same-network requirement, address entry, QR pairing, API key, or second login.** A wired desktop and a phone on mobile data work through the same path. Both apps need this updated discovery implementation. A first discovery can take a few seconds; verified computers are remembered. Address entry remains an optional troubleshooting fallback under **Connect by address instead**.
5. Choose a request in **Inbox** to open that session, or use **☰** to choose a workspace, group and terminal. Tap the header to reopen the drawer. **⋮** opens workspace tools. Text wraps by default. Use **⋮ → Terminal → Wrap text** to switch to the original grid. Neither mode changes the size of the desktop terminal.
6. Tap the terminal output to focus the message box. Type or dictate a draft, check the session and review the message. Tap the expand button to edit a long message. Only **Send** submits it. If a supported agent reports a permission menu, use **Review choice** to inspect the current selection first.

Read [Using Inbox, Tasks and Changes](../docs/operations.md) for setup, review and handoffs across computers.

The host still enforces its existing same-owner `tailscale whois` authorization. No public server or relay is introduced. Plain WebSocket traffic is carried inside Tailscale's encrypted network; the native host connection only accepts literal addresses in `100.64.0.0/10`, never arbitrary URLs or redirects. The WebView keeps its normal mixed-content policy and a restrictive CSP. Do not publish the desktop port on the internet.

## Build

Build with Node 24.15+ on 24 or Node 26+, JDK 21, Android SDK platform 37.0 and the Android build tools. Android Studio can manage these. Set `JAVA_HOME` to JDK 21 and `ANDROID_HOME` to your SDK (or set `sdk.dir` in untracked `android/local.properties`).

From the repository root:

```sh
npm ci
npm ci --prefix mobile
npm run mobile:apk
```

Or inside `mobile`:

```sh
npm run android  # sync assets and open the native project in Android Studio
npm run apk      # sync and assemble a debug APK
```

Debug APK: `mobile/android/app/build/outputs/apk/debug/app-debug.apk`.

For development, use a disposable emulator or a separate test phone with USB debugging enabled.

```sh
adb install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

Debug builds are for testing on Android 13+ (API 33). Production signing runs through the restricted release workflow. Run `npm run release:preflight` at the repository root to check release configuration. Play Store packaging is outside this workflow.

## Workspace tools

Open **⋮** in the workspace header. **Find a tool** searches all available actions. Try “resize”, “rename” or “Codex”. To search your terminal history or files, choose **Work → Search**.

| Section | What you can do |
| --- | --- |
| **Work** | Open Inbox, Tasks, Sessions, Search, Files, Changes or a web pane. Refresh the view. |
| **Terminal** | Start a terminal, open Keys & arrows, name a session, change wrapping, resize or take control. Manage reminders and hidden terminals. |
| **Phone** | Review drafts, manage notifications, check for updates or export diagnostics. |

### Answer a Codex question

1. Tap **Keys** beside the message field. **⋮ → Terminal → Keys & arrows** opens the same controls.
2. If Codex says “Alt + ↑ to answer”, tap **Alt ↑**. Use the plain arrows to move through choices. Tap **↵** to send Enter when ready. A reported permission menu uses **Review choice** instead.
3. Tap **All keys** if the keyboard leaves little space. Each **Shift** arrow is a single button. You can also use **Alt ↓**, Esc, Tab and Ctrl+C.

A key tap sends just that shortcut. Your draft stays in place. Tapping writable terminal output in either view focuses the draft. Type or paste there, then choose **Send** to submit it.

## Included

- Automatic Tailscale-computer discovery, remembered computers, per-viewer workspaces, persisted desktop groups, terminal/pane selection. Connecting to an updated host also discovers its same-owner Tailscale peers; each candidate must pass a Tote probe before it is saved.
- Real xterm output and PTY input, screen replay, automatic reconnect, and foreground resume. Leaving the app detaches the viewer; host sessions keep running while Tote remains running.
- **Name session** gives a running terminal a label visible to all connected viewers. Duplicate labels get a short identifier. **Hide on phone** keeps the terminal running and **Hidden terminals** reopens it. Use **Stop terminal…** only to end work for everyone. These actions leave desktop layouts alone.
- **Drafts** lists unsent messages, even for a previous run. They stay in memory by default. **Keep terminal drafts for 24 hours** uses an Android Keystore key and encrypted, backup-excluded storage. Restore is manual. A message that may already have reached a terminal needs review before another send. Web fields and terminal output stay out of recovery.
- **Inbox** shows requests first, keeps unavailable computers visible and opens an existing session without input. **Notifications** is optional. You can mute individual sessions and opt into [background checks](#sharing-files-and-checking-for-alerts). Backgrounding detaches the viewer.
- **Tasks** and **Changes** use the connected host. Review the assignment, terminal snapshot and exact prompt before sending. Results and selected snippets can become a follow-up. Scheduling only sets the earliest start. See the [operator guide](../docs/operations.md).
- **Search** finds text already held by the terminal, or files in the selected workspace. File content search is optional on local workspaces.
- Desktop terminal dimensions preserved by default; the phone wraps parsed terminal text to its screen width. Disable **Wrap text** to use the original terminal grid with scrolling. Full-screen apps such as OpenCode use the grid automatically. Disable **Fit grid to width** to pan at normal text size. **Resize terminal** explicitly resizes the shared PTY and affects other viewers.
- Updated hosts send terminal dimensions with replay and live output. Android applies them in parser order and follows desktop size changes without sending a resize back. Colors and styles are preserved in the wrapped reading view. Older hosts retain polling-based dimension updates; update the host and desktop viewers for synchronized sizing.
- New terminals use host CLI profiles. Desktop Tote 0.5.7+ discovers them within a few seconds and places the same session in the workspace’s active desktop group, preserving its size and output. They remain under **Other terminals** while no updated desktop viewer is open. Mobile follows the session when it is placed and never writes `views.json`. Compatible older background hosts can keep running.
- In **Files**, tap a folder to expand it, including nested build folders and hidden files. The phone loads one folder at a time. Large folders have a **Show more** button. Use the refresh arrow to see changes. Tap a file for a source, image or PDF preview, then use **‹ Files** or Android Back to return to the same spot. HTML is shown as source.
- Tap the download arrow beside a file to save any file type, even without a preview. The arrow beside a folder saves a ZIP with subfolders, hidden files and empty folders. Android lets you choose where to save the completed download. ZIPs are built in private temporary storage on the phone. Allow enough space for staging and saving the result. Transfers support up to 2 GiB per file or per folder before compression. ZIPs are limited to 50,000 entries and 8 MiB of entry names. Links, special files and temporary transfer files are excluded.
- **Upload** opens a destination picker. The current workspace or last opened folder is selected. Tap a folder to go inside, or **↑** to go up, then **Choose files** to open Android’s file picker. Existing files are never overwritten.
- Full browsing and folder downloads require the 0.5.21 host or later. Hosts from 0.5.15 through 0.5.20 can transfer individual files using their limited tree. **Download by path** accepts a workspace-relative path such as `Builds/Android/game.apk` even when the file is missing from that list. The desktop updater keeps live terminals on the previous host until they finish.
- Native Android `SpeechRecognizer`: runtime microphone permission, recording popup, Stop, Cancel, service errors, and editable transcription. Uses the phone's current language and configured recognition service, which may require a network connection. A service can finish automatically on silence; this inserts its final transcript without submitting. No audio files are retained by Tote.

Select a web pane in the drawer, or use **⋮ → Work → Open web** to choose a provider from the connected computer. DSH opens a phone-sized browser view on the computer, with its own scrolling and drafts. Other providers show the computer’s live page. Tap to click, swipe to scroll, and use the text field and Enter button for keyboard input. Web sharing needs an updated computer host and an open Tote desktop window. The separate address field opens an Android browser tab with the phone’s own login.

Use the desktop viewer for editing files in place, launching desktop apps and arranging groups. Voice input ends when the app goes into the background.

## Sharing files and checking for alerts

Share-sheet uploads and background checks require full access on a computer running a 0.8.1 or newer host. Updating the desktop viewer leaves a busy host alone. When its sessions have finished the host can switch versions. The existing file picker and foreground alerts remain available with older compatible hosts.

<p>
  <img src="../docs/screenshots/phone-share.png" width="244" alt="Share to Tote with two files selected and a computer and workspace chosen">
  <img src="../docs/screenshots/phone-alerts.png" width="244" alt="Notifications sheet with private alerts, a session mute button and optional one-hour checks">
</p>

### Share into a workspace

1. In Photos, Files or another Android app, select up to 16 files, choose **Share** and tap **Tote**. The sender needs to grant temporary read access. Text-only messages and links are unsupported.
2. Check the filenames. You can rename files here or clear individual checkboxes. Pick the **computer** and **workspace**, even if a terminal is already open.
3. Choose **Upload to inbox**. Check the destination and progress. Each file is saved separately. Canceling or losing the connection keeps completed files. Check the inbox before sharing again. Existing files stay intact.

The limit is 2 GiB per file. When the sending app cannot report a size, Tote measures the file after confirmation in private temporary storage with a 64 MiB limit. An idle share expires after 15 minutes. The phone keeps no permanent file grants.

### Read a PDF

Open **Files** and tap a PDF up to 32 MiB and 1,000 pages. Use **Previous**, **Next**, **Zoom** and **Fit**. The phone renders one page image at a time in an isolated Android process. Scripts and links are inactive. **Back** closes the preview. The download arrow still saves a copy through Android, including documents that cannot be previewed.

### Get private alerts while away

1. Connect to the computer you want to check. Choose **⋮ → Phone → Notifications**, enable **Private agent alerts** and allow notifications in Android.
2. Choose **Check for 1 hour**. One visible notification remains while checks are on. Tap **Stop** there, or **Stop checking** inside Tote, to finish early.
3. Tap an agent notification to open the matching live request or result. You still review and send every response. Project names, messages and file contents stay out of alerts.

While Tote is in the background the phone asks for new events about every 30 seconds. Android power limits, loss of Tailscale connectivity or a closed host can delay or prevent alerts. Swiping away Tote, stopping the service, revoking permission or reaching the time limit ends checks. There is no automatic restart. Open **Inbox** to catch up. If notifications are blocked you can still use Inbox.

## Updates

Use **⋮ → Updates** on the Computers screen or **⋮ → Phone → Updates** inside a workspace, then **Check for updates**. This explicitly contacts GitHub over native HTTPS; normal device sockets remain restricted to Tailscale. Tote shows published stable releases only, verifies downloads and hands installation to Android after you save or clear phone drafts. Older clients use the release-page path. **Review unsent drafts** lets you copy and explicitly discard drafts, including those from removed computers or sessions. Android asks for confirmation before installing; see [In-app updates](#in-app-updates). Desktop/Android share the version in `release.json`; protocol-compatible older hosts remain usable with feature fallbacks and a version notice.

Preview APKs use debug signing. Production APKs use the pinned dedicated identity and approved proof of rotation from 0.4.0 on Android 13+. An unrelated key cannot upgrade an installed app. The API 33/35 emulator migrations preserve app data. The maintainer reported the physical Android app working on 2026-11-17; detailed device-specific checks remain recorded separately in [release readiness](../docs/release-readiness.md). See [identity and key recovery](signing/README.md) and [release setup](../docs/releases.md).

## Diagnostics

Use **⋮ → Phone → Diagnostics** inside a workspace, or **Diagnostics** on the Computers screen. The report includes Android/host versions, connection state, native queue counts, Tailscale installation, host sharing/network status, categorized errors, host terminal dimensions, the local viewport and sizing controller. Opening diagnostics never resizes a terminal or sends input.

Disconnected hosts use a clearly marked cached snapshot if one has been collected. Older hosts without this method show unsupported host diagnostics. Expand **Review JSON report**, then **Save reviewed report** to choose a destination with Android's document picker. Only that snapshot is saved; no upload is performed. Terminal contents, paths, device names/addresses, session IDs, tokens and cookies are excluded. The report holds at most 64 terminal rows and 50 categorized errors and is limited to 64 KiB; errors stay in memory only. Tailscale **installed** does not assert that its VPN is connected.

<img src="../docs/screenshots/diagnostics-android.png" alt="Android diagnostics with simulated host data" width="330">

Renderer tests verify the reviewed export and disconnected snapshots; the APK build and lint check the native save integration. On a physical phone, verify choosing/canceling a document destination, reopening the saved JSON, and collecting diagnostics after switching Tailscale off and on. Those native UI/VPN checks are not covered by the simulated renderer.

## Validation

```sh
npm ci
npm ci --prefix mobile
npm test                         # desktop suite plus mobile protocol/model tests
npm run test:mobile-pty           # phone UI and two local Bash PTYs on Linux
npm run test:operations-ui        # two hosts and a full phone-to-desktop reply
npm run test:mobile-ui            # isolated Electron renderer; fake network/speech only
cd mobile/android
./gradlew testDebugUnitTest lintDebug
```

The mobile protocol tests use the real `DeviceServer` and headless session mirror over loopback. They check reconnect replay, disconnect survival, host allow-list enforcement, parsing acknowledgements, slow-reader overload, pending-call limits, native-send failure and no automatic resize/input retry. UI tests exercise group switching, separate drafts, voice stop/cancel, keyboard focus requests, reconnection, literal file rendering, new terminals and narrow-screen layout. Native Java tests check the Tailscale address boundary and native-to-WebView queue accounting. See [connection limits and recovery](../docs/device-transport.md).

For native sharing, PDF isolation, notification permission, stopping the service and Android Keystore recovery across process death, use a fresh, fully booted disposable emulator. Select it explicitly with the serial shown by `adb devices`. The script refuses installed copies. Its fixture shares only two test bytes, grants notification permission to the debug app and stops that test process between recovery phases. CI builds the instrumentation APK and runs JVM tests. Run this extra check on API 33 and 35.

```sh
npm run mobile:build
(cd mobile/android && ./gradlew :app:assembleDebug :app:assembleDebugAndroidTest)
TOTE_ADB_SERIAL=emulator-5554 node mobile/scripts/verify-companion.mjs
```

Physical-phone checks still matter for Tailscale authorization, microphone service availability, Turkish/other language dictation, soft keyboard resizing, long scrollback, alternate-screen TUIs, and background/foreground recovery. Desktop renderer tests cannot establish these Android-specific behaviors.

## Code map

- `src/inbox.js`, `src/alerts.js` and `src/permissionChoice.js` handle attention, generic notifications and one-time permission reviews.
- `src/draftRecovery.js` and `ToteDraftsPlugin.java` manage protected drafts. `ToteAlertsPlugin.java` owns Android notification permission and tap handling. `ToteAlertService.java`, `AlertProbe.java` and `AttentionLedger.java` handle the temporary checks and deduplication.
- `src/incoming.js` and `ToteSharePlugin.java` review shared files and read granted streams. `src/pdf.js`, `TotePdfPlugin.java` and `PdfPageService.java` render bounded page images.
- `../src/shared/` holds the task board, file review, search and session naming interfaces for both viewers.

- `src/client.js`: transport-independent protocol client.
- `src/model.js`: groups, selection and destination validation.
- `src/discovery.js`: bounded, deduplicated Tailscale probes for discovered computers.
- `android/.../ToteDiscoveryPlugin.java`: receive-only UDP discovery over the Tailscale VPN.
- `src/app.js`: mobile viewer UI; `src/native.js`: Capacitor bridge adapter.
- `android/.../ToteNativePlugin.java`: bounded native WebSocket transport and keyboard request.
- `android/.../ToteSpeechPlugin.java`: microphone permission and speech lifecycle.
- `scripts/build.mjs`: bundle client and reuse the desktop terminal-report filter.

The desktop update sends a small JSON connection announcement every five seconds, only to online same-owner Android peers returned by `tailscale status`. UDP source sockets are bound to the host's Tailscale IPv4; destinations are validated Tailscale IPv4 addresses and fixed UDP port `47822`. No LAN multicast or public registry is used. Sharing off stops announcements. A failed discovery lookup never disables the terminal server.

Android listens for at most 20 seconds while looking for computers and stops on backgrounding or connection. This is a receive-only discovery socket, not a host: there is no file, terminal, or HTTP service on the phone, and packets never receive replies. It rejects non-Tailscale sources, oversized/malformed packets, protocol mismatches and a claimed address different from the packet source. Candidates are deduplicated and bounded, then independently verified by the existing authenticated WebSocket `probe` handshake before listing or saving. `device:peers` also lets a connected host suggest other own devices.

The existing Tailscale app supplies connectivity; Tote does not read its private peer-list API or run a second VPN. Normal Tailscale access rules apply. A custom policy blocking desktop-to-phone UDP 47822, or “block incoming connections” on the phone, will block new discovery; remembered hosts can still be contacted through the usual TCP device port. No router port forwarding is needed.

For development, `node scripts/mobile-discovery.js` temporarily adds these announcements to an already-running older desktop host. It first probes the existing authenticated server, never attaches to sessions, and exits when the host becomes unavailable. Updated desktop builds include announcements directly and need no helper.

Discovery announcements also introduce online computers owned by the same Tailscale account. The phone verifies the announcing host first, then probes each computer directly; older Tote servers can appear without upgrading or restarting them. Directory probes use the announcing host’s device port (47821 by default).

### Live server simulation

Run `npm run test:mobile-pty` on Linux for an isolated test with two real Bash PTYs and a temporary host. The listener requires a test-only credential and stays on loopback. The fixture uses temporary workspaces and checks that all sessions are removed. It never consults the Tailscale peer list.

Run `npm --prefix mobile run simulate -- 100.x.y.z` to open the actual mobile UI in a phone-sized Electron window and test a real shared Tote host through Tailscale. This is an opt-in integration test: it creates two temporary shell sessions in two existing local workspaces, checks streamed output, workspace switching, replay, reconnect and file listing, then kills only its own sessions and restores the host registry’s initial active workspace. It does not save desktop layouts. A screenshot is saved to `dist/mobile/server-simulation.png`.

The simulator replaces Android plugin calls with an Electron transport; it does not validate Android networking, discovery reception, the keyboard or speech recognition. Those require a phone or Android emulator.

### Android APK checks

The 0.3.4 fix was reproduced and verified in a Pixel 6 / Android 35 emulator using the installed APK, native picker taps, native OkHttp sockets and the actual main PC. Check rich terminal sessions as well as plain shells: terminal device queries exercise the response filter and previously stalled xterm’s parser. The UI regression fixture now emits those queries during replay and live output.

For APK debugging, forward port 18765 to `localabstract:webview_devtools_remote_<app-pid>` with adb, then run `node mobile/scripts/android-debug.mjs inspect`. The helper also supports `tap <CSS selector>`, `pick <native option label>`, `type <text>` and `wait <JavaScript condition>`. It defaults to `emulator-5554` and the Pixel 6 status-bar offset; override `TOTE_ADB_SERIAL`, `TOTE_WEBVIEW_TOP`, and `ANDROID_HOME` for other configurations. These commands use real Android taps; they do not dispatch synthetic select change events.

Phone navigation lives in `src/navigation.js`. `src/reading.js` creates the wrapped reading view from xterm’s parsed buffer, joining soft wraps and rendering styled spans with literal text (never HTML). It reads the latest 2,000 physical lines and updates at most once per 60 ms during live output. The original terminal renderer remains available through the Wrap text toggle for applications whose exact grid layout matters. Neither changing the reading mode nor resizing the phone changes host PTY dimensions.

## In-app updates

Open **Updates**, check for a stable release, then choose **Download update**. Tote verifies the APK's size, SHA-256, package/version, Android requirement and pinned production signing identity. **Install update** blocks until all unsent drafts are copied or explicitly discarded, including drafts for removed computers. Android may ask you to allow installations from Tote; after returning, tap **Install update** again. Android still requires its own installation confirmation. Nothing installs automatically when you return from settings or reopen the app. Computer sessions keep running.

A canceled/failed download can be retried. A completed download is checked again after restart and before installation. APK previews and old-key rollbacks are refused. Test permission denial, cancel/back, successful upgrade and data/Tailscale retention on a physical Android 13+ phone before publishing; renderer/native/emulator tests do not replace that check. See [update recovery](../docs/self-updates.md).
