# Tote

**Run a small team of AI agents from your desktop and Android phone.**

Tote gives one person a place to assign work, answer a blocked agent and review
what changed. Start a terminal in a project folder, open an AI provider beside it
and return to the same running session from another computer or phone. You bring
your own provider accounts and CLI tools.

[First install](#download) · [Resume sessions](docs/sessions.md) · [Using Inbox and Tasks](docs/operations.md) ·
[Screenshots](#screenshots) · [Tailscale setup](#tailscale-setup) ·
[Android](#android-companion) · [Shortcuts](#keyboard-shortcuts) ·
[Developer setup](#build-from-source)

![Tote Inbox showing one question across five sessions on two computers](docs/screenshots/inbox.png)

*The 0.6.0 source preview uses sample projects. The latest stable release can differ.*

## Download

For a **first install**, open the [latest stable release and checksums](https://github.com/yusufkaraaslan/tote/releases/latest).
Choose the file for your platform under **Assets**.

| Platform | File to choose |
|---|---|
| Linux x64 portable | `.AppImage`, marked executable before first launch |
| Debian or Ubuntu x64 | `.deb` |
| Arch Linux x64 | `.pacman` |
| Android 13 or later | `-android.apk`, distributed directly outside the Play Store |
| macOS Apple Silicon or Intel | `-mac-arm64.dmg` or `-mac-x64.dmg` |
| Windows | [Source and preview builds](#build-from-source) |

**Already using Tote?** Writable Linux AppImages update automatically. For an
on-demand update, open **Settings → About → Check for updates → Download update →
Install and reopen**. On Android choose **Updates**. The background host keeps
running your existing terminals. Features that need a newer host become available
once those sessions finish and the host upgrades.
[Update details](docs/self-updates.md) · [0.7.0 notes](docs/releases/v0.7.0.md) · [Changelog](CHANGELOG.md)

## Start with a project

1. Open Tote and follow the setup wizard to check your system and install the CLI
   agents you want. Sign in to each provider or agent using its own login flow.
2. Add a workspace from the sidebar and choose an existing project folder, or use
   the default **Global** space at `~/tote/workspace`.
3. Use **Open web** to open a provider. Its downloads go into that workspace's
   `inbox/<provider>/` folder, such as `inbox/kimi/`.
4. Use **New terminal** to start an agent in the same project folder. Ask it to work
   with the downloaded file, then open its output in a file pane beside the terminal.
5. Choose **Tasks → New task** to record the next step. Use **Inbox** to see
   which session needs you. Enable **Settings → Operations → Agent events**
   before starting a supported agent if you want automatic request and review flags.
6. To work from another computer or phone, review **Settings → Devices → Access
   to this computer**, then enable **Share this computer**. Follow the
   [Tailscale setup](#tailscale-setup).

## Return to work

Close Tote and reopen it to reattach to running agents. After a computer restart,
open **Sessions** and review the interrupted work. **Resume all** uses the exact
conversation IDs you see in the confirmation. Missing IDs have separate options.
Choose how your windows reopen under **Settings → Recovery**.
[Setup and limits for each provider](docs/sessions.md)

## Features

### Direct and review work

- **Inbox** brings together sessions on this computer and computers opened in
  this window. Select a request to go to its original terminal. Right-click a
  terminal header and choose **Name session…** to distinguish two runs of the
  same CLI. Offline rows show the last known state.
- **Workspace templates** adds a development or research team to a project.
  [Save a layout](docs/operations.md#workspace-templates), choose the terminals
  to start and optionally queue a workflow. Find Templates beside **Spaces**.
- **Tasks** holds a queue on each computer. Assign a live agent, set an earliest
  start time or prepare a reusable workflow. Review the exact message before
  sending it. You mark work done and choose what to share in a handoff.
- **Changes** compares files saved in a Git workspace. Review staged, unstaged
  and untracked files. A change can come from anyone using that workspace.
- **Search** jumps to open work across computers. File search stays in the
  chosen workspace. Terminal search reads the selected terminal’s parsed buffer.
- **Settings → Operations** controls desktop notifications and opt-in events
  for new local Claude Code and Codex runs on Linux and macOS. Other terminals
  report process state and support manual review flags.

See the [operator guide](docs/operations.md) for setup, examples, privacy and limits.

### Spaces, groups and panes

- **Project workspaces:** one Global space plus your own folders, each with its own
  web tabs, terminals, documents and saved layout. Rename, reorder, change folders
  or remove spaces from the sidebar or Settings. Removing a regular space only
  unregisters the folder and leaves files on disk. Review any live sessions before
  removing the workspace. Changing the folder can leave a running terminal in
  the original directory.
- **Collapsible sidebar:** switch devices and workspaces, find groups nested beneath
  the active workspace, and drag workspace rows to save a new order.
- **Groups:** several layouts within one workspace, like virtual desktops. Hidden
  web tabs and agents keep running. Move panes between groups by dragging their
  title bars onto a group, using the title-bar menu, or using a shortcut.
- **Tiling panes:** web views, terminals and documents share a resizable layout.
  Drag title bars to rearrange, resize dividers, or zoom a pane. The files dock keeps
  the full left edge and remembers its width.
- **Temporary spaces:** create a scratch project without a folder picker. **Keep…**
  moves it to a permanent folder while preserving its layout. **Discard** deletes
  the temporary folder and its files. By default, temp spaces unused for seven days
  are swept at the next launch; these deletion rules apply only to temp spaces.
- **Multiple windows:** each window can view its own workspace while sharing host
  terminal sessions. Opening a session in another window replays its screen and
  scrollback. **Hide here** keeps the session running. Stopping it affects every
  viewer. Closing or quitting the desktop leaves the background host running.

### Web LLMs and CLI agents

| Interface | Included defaults |
|---|---|
| Web providers | ChatGPT, Claude, Gemini, Kimi, MiniMax, Z.ai, Qwen, DeepSeek |
| Local web UI | DeepSeek Harness (`npx -y @deepseek-ai/dsh web`), started on first use |
| CLI profiles | Claude Code, Codex CLI, Gemini CLI, Kimi Code CLI, OpenCode, plain shell |
| Native apps | Launch installed apps from the apps menu; configure entries in Settings |

- Open multiple tabs of the same provider. Provider logins use separate persistent
  browser partitions, and OAuth popups stay in the provider's session.
- **Settings → Links** controls where desktop chat links to other sites, Markdown
  web links and terminal URLs open. Tote uses your system browser by default.
  For Little Zen, set Zen as your default browser and enable **Links from other
  apps open in Little Zen** in Zen settings. Right-click an ordinary web link
  to override the preference once. If the system reports a launch failure,
  Tote opens a sandboxed window. Scripted popups and sign-in flows stay in Tote.
  Terminal links with hidden destinations ask for confirmation. When a terminal
  program captures the mouse, it keeps control of clicks.
- Click a local path in a desktop chat or terminal to select the file in your
  file manager or open the folder. Relative paths start in the current workspace.
  Source locations such as `src/main/main.js:42` work too. For a path with spaces,
  select the full path and right-click to reveal it. Paths outside the workspace,
  on another device or in SSH spaces stay closed.
- Agents run in **real PTYs**, so interactive and full-screen terminal programs work.
  On POSIX systems, profiles launch through your login shell to find tools installed
  with shell-managed environments such as nvm, fnm or asdf.
- **Shift+Enter** inserts a newline in an agent prompt. Shift+arrows scroll terminal
  history; Alt+Up/Down reach agents that use them for prompt navigation.
- Desktop and mobile terminals retain up to **5,000 scrollback lines**. The default
  Codex profile uses `--no-alt-screen` so older messages remain in terminal history.
  Existing profiles are preserved: add `"--no-alt-screen"` to your Codex profile's
  `args` in `cli-profiles.json`, then start or resume Codex in a new terminal.
  This cannot recover lines already discarded by an existing terminal session.
- PTYs advertise truecolor and clear a launcher's inherited `NO_COLOR` setting.
  Shell startup files can still disable colors explicitly. Existing agents keep
  their original environment; updating the background host takes effect for new
  terminals after the old host is stopped when its sessions are finished.
- Drop a file onto a terminal to insert its shell-escaped path for you to review and
  send. Right-click highlighted output and choose **Copy**. If an app captures
  the mouse, right-click the terminal or its title and choose **Copy text…** to
  select from a snapshot. The copy goes to the viewing computer. Plain Ctrl+C
  still interrupts.
- Add providers, CLI profiles and native apps in Settings. Defaults live in
  [`config/`](config/); runtime configuration is plain JSON, accessible through
  **Settings → About → open config folder**.

### Files, previews and downloads

- **Workspace inboxes:** web downloads go to the downloading window's active space,
  under `inbox/<provider>/`, including when viewing a shared device or SSH workspace.
- **Terminal file drops:** Drag images or other files onto a terminal on another Tote device or in an SSH workspace. Tote copies them into that workspace’s inbox and inserts the full paths when the transfer finishes. Press Enter when your prompt is ready.
- **Two-way file transfers:** Use Upload in the Files pane or Upload files here on a folder. Use the download arrow beside a file to save it on this computer. On Android, open **Files** and tap **Upload** to choose a destination, or use the download arrow beside a file or folder. Folders download as ZIPs. Full Android browsing and folder downloads require a 0.5.21 or newer computer host. The selected workspace receives the uploaded copy. Transfers support any file type up to 2 GiB per file and show progress and cancellation.
- **File tree:** create, rename, trash, reveal, copy paths and open files externally.
  **Send to active tab** is an experimental way to attach a file to a web chat.
- **Documents** open in panes. Text and code support explicit Save. Tote
  checks the saved revision and workspace folder, lets you compare edits or save
  a separate copy, and asks which edits to keep when quitting. **Settings →
  Recovery** offers 24-hour encrypted recovery where a secure keyring is available.
- **Settings → Behavior** lets you set document and terminal text sizes separately
  for this desktop. Use **−** and **+** in a document header to zoom that pane.
  Click the percentage to reset, or **Fit** to fit a PDF to the pane width.
  Zoom stays with the open document when you switch between source and preview.
- **Previews** include Markdown, SVG, images and PDFs. HTML requires confirmation.
  Choose **Run isolated preview** only for HTML you trust. It can execute scripts
  from the saved project within the preview. External network access is blocked.
- **Codex visualizations on desktop** can open beside the terminal. If Codex prints
  “Visualization unavailable on this device.”, click that line or **Find chart**.
  You can also use **Search → Find visualization**. Choose the saved HTML file in
  the current workspace, review it, then choose **Run isolated preview**.
  The message contains no file path, so Tote lets you pick the chart. Recognized
  chart fragments get basic colors, controls and temporary state in the preview.
  If the file is missing or needs an online library, **Copy request for Codex**
  gives you a prompt for a self-contained copy. Paste it into the original chat
  and review it before sending.
- **Side-by-side review:** click a file to reuse a document pane, or Cmd/Ctrl-click to
  open another. Clean documents refresh when a file changes; unsaved edits get a
  changed-on-disk prompt before replacement.
- **Native-app integration:** the wizard can bind Claude Desktop to a local workspace
  with a filesystem MCP server and a config backup, and provides a snippet for other
  MCP clients. Restart an already-running client to pick up a changed binding.
- **macOS Downloads bridge:** copies downloads attributed to known native LLM apps
  into `inbox/_desktop/`, leaving originals in Downloads. Toggle it in
  **Settings → Behavior**. Native apps open as separate applications.

### Your other computers

- **Shared Tote devices:** switch the device at the top of the sidebar to open that
  computer's spaces, files and running terminals. Each device's panes remain in the
  window, preserving web pages and drafts when you switch back.
- **Reconnect:** a sleeping or disconnected device keeps its panes under a banner;
  Tote reconnects when it returns. The host must stay running to preserve sessions.
- **Shared terminal sizes:** focusing or typing in a desktop terminal fits the shared
  session to that pane. Other viewers follow the host's grid, scrolling if needed;
  background layout changes cannot take sizing control. Update the host and viewers
  together to use this synchronization.
- **SSH workspaces:** open a project directory on another machine using
  **New remote space**. Files, edits, terminal processes and downloaded files live
  there. SSH authentication appears in a connect pane when needed.
- **Keep awake:** the Devices settings can prevent idle sleep on the viewed host
  while the host runs (macOS caffeinate, Windows power request, or Linux systemd-inhibit). This does not override closing a laptop lid, signing out, or stopping the host.

## Screenshots

These captures use isolated projects and simulated agent requests. The Android
screens show the viewer running in an emulator with an on-screen keyboard.

![Tasks with a handoff and two steps waiting for review](docs/screenshots/tasks.png)

| Find the one blocked agent | Answer from Android | Review a permission menu |
|---|---|---|
| <img src="docs/screenshots/phone-inbox.png" width="258" alt="Inbox with one question and four other sessions"> | <img src="docs/screenshots/phone-reply.png" width="258" alt="Question and unsent answer visible above Gboard"> | <img src="docs/screenshots/phone-choice.png" width="258" alt="Confirmation with the selected option on a terminal snapshot"> |

![Inspect an unstaged Git change and an untracked test before sending a follow-up](docs/screenshots/changes.png)

<details>
<summary>Earlier workspace and Settings captures</summary>

![Workspace sidebar, files dock, terminal and rendered project notes](docs/screenshots/desktop-sidebar.png)

![Current Tote Settings with sample workspaces and navigation for providers, agents, apps and devices](docs/screenshots/desktop-settings.png)

| Android workspace, group and terminal navigation | Android terminal output wrapped to phone width |
|---|---|
| <img src="docs/screenshots/android-navigation.png" width="280" alt="Android side panel listing workspaces, groups and terminals"> | <img src="docs/screenshots/android-terminal.png" width="280" alt="Live terminal output wrapped to the phone width above the message and microphone controls"> |

These earlier desktop captures also illustrate the web-to-agent workflow.

![Earlier Tote desktop with ChatGPT and Claude Code beside the project file tree](docs/screenshots/hero.png)

| Agents below the web view | Research with provider inboxes |
|---|---|
| ![Earlier desktop with Claude Code and OpenCode terminal tabs](docs/screenshots/agents-bottom.png) | ![Earlier research workspace with Kimi and provider download folders](docs/screenshots/research-space.png) |

![Setup wizard with system checks, agent installs, connections and spaces](docs/screenshots/wizard.png)

</details>

## Tailscale setup

Tote offers two ways to work across machines:

| Choose | Use it for | What the other computer needs |
|---|---|---|
| **Shared device** | Continue running Tote terminals and browse its existing spaces from desktop or Android | Tote running with **share this device** enabled, plus Tailscale |
| **SSH workspace** | Work in a remote project folder and start agents there from desktop Tote | An SSH server, shell and desired CLI tools; Tote is not required there |

### 1. Connect your devices to Tailscale

Install [Tailscale for your platforms](https://tailscale.com/docs/install), sign in,
and connect it on each computer and your Android phone. For Tote device sharing,
use devices owned by the **same Tailscale account**. Membership in the same tailnet
alone is insufficient: Tote rejects another owner's devices and shared-in nodes.

On a desktop, these commands help confirm that Tailscale is connected:

```sh
tailscale status
tailscale ip -4
```

The address is a Tailscale IPv4 address in `100.64.0.0/10`. Tote uses the installed
Tailscale CLI for discovery and identity checks; it also detects the macOS app's
bundled CLI. Tailscale is only needed for device sharing and Tailscale-based remote
access; local workspaces work without it.

### Background host

Tote starts a separate host for this computer and reconnects to it on later launches.
Closing every window or quitting the desktop leaves agents, Tailscale sharing and
host file watching running. **Settings → About → Background host** shows its
version and active terminal count, provides **Start host / Stop host**, and offers
opt-in **Start the host when I sign in**. Stopping a busy host requires confirmation.

Reboots, sign-out and a host crash still end its processes; starting again does not
resubmit terminal input or revive a dead agent. Use the agent's own resume command.
Desktop documents and browser drafts belong to the viewer. Encrypted document
recovery is optional. Browser drafts stay outside it.
See [background host operation and troubleshooting](docs/background-host.md).

### 2. Share a desktop Tote host

1. Open Tote on the computer with your projects and agents.
2. Open **Settings → Devices → Access to this computer**. Check the rules for
   each device, then enable **Share this computer**.
3. Confirm that the device settings show its shared address. Enable **keep this
   machine awake** if you want it reachable while idle.
4. Keep the background host running. On another desktop, use the device selector at
   the top of the sidebar to choose the shared computer. The viewing computer only
   needs sharing enabled if you also want to connect back to it.

The initial rule is **Full control** for your own Tailscale devices. This includes
running commands as your account, reading and editing files, and using shared web
sessions. To approve devices individually, set **Default for your devices** to
**Blocked**, then grant access to each trusted device. **Terminals only** gives
read-only access to terminal output and history, which may contain sensitive text.
An access change disconnects affected viewers and leaves the host sessions running.
Only a local desktop window can change these rules.

Device sharing uses Tote's own connection over Tailscale and does **not** require
Tailscale SSH. It listens only on the host's Tailscale address, normally TCP
`47821`, and checks callers with `tailscale whois`. Tailscale provides the encrypted
network connection; there is no Tote cloud account, API key or pairing code.

Desktop and Android viewers can open web panes on the selected computer. DSH opens a separate browser view sized to each viewer's pane. The DSH backend and login are shared, and each view has its own scrolling and browser storage. Other providers share their live page and OAuth popups. Keep a desktop Tote window open on the serving computer. Its background host continues to serve files and terminals when the window closes.

### 3. Connect Android

1. Install the [latest stable Android APK](https://github.com/yusufkaraaslan/tote/releases/latest)
   and connect the Tailscale Android app with the same owner account.
2. With sharing enabled on the computer, open Tote on the phone and wait a few
   seconds for discovery, then choose the computer.
3. Choose a request from **Inbox**, or open the **☰** side panel and select
   a workspace, group and terminal.

Automatic discovery travels through Tailscale, including to a phone on mobile data
from a wired desktop. It needs no matching Wi-Fi, LAN scan, QR code or router port
forwarding. Hosts send hints to their own online Android peers; the phone verifies
each candidate with the host before remembering it.

### Network rules and troubleshooting

For a tailnet with custom access rules or host firewalls, allow these connections
between your own devices:

| Connection | Destination port | Purpose |
|---|---|---|
| Viewing desktop or phone → shared Tote host | TCP `47821` by default | Device discovery probes, files and live terminals |
| Shared Tote host → Android phone | UDP `47822` | Automatic discovery hints |
| Desktop → SSH host, when using remote spaces | TCP `22` by default | SSH files and terminals |

`devicePort` in Tote's runtime `settings.json` changes the device server port;
keep desktop discovery clients configured to the same port. No public listener or
router forwarding is needed. Custom Tailscale policies still control reachability;
see [Tailscale client preferences](https://tailscale.com/docs/features/client/manage-preferences)
for incoming-connection settings.

- **No shared computer listed:** confirm Tailscale is connected on both devices,
  ownership matches, Tote is running, and sharing is enabled. Check the Tailscale
  status/error shown in **Settings → Devices** and verify that your device
  is allowed under **Access to this computer**.
- **Android cannot discover it:** use a desktop build with Android discovery,
  reopen the phone's computer picker, and check UDP `47822`. Tailscale's
  **block incoming connections** setting on the phone can prevent hints arriving.
  **Connect by address instead** accepts the host's Tailscale IPv4 and device port
  as a fallback; a remembered host can reconnect without fresh hints.
- **The host appears but cannot connect:** verify the TCP device port is allowed
  and the host has not gone to sleep. A reachable Tailscale peer still needs Tote
  running with sharing enabled.
- **Sharing reports no Tailscale CLI:** confirm `tailscale status` works on the host,
  then restart Tote after fixing installation or PATH.

### Optional: open an SSH workspace

First establish SSH access from the computer running desktop Tote. You can use an
existing OpenSSH server over Tailscale, or enable Tailscale SSH on a supported host.
For example, on a Linux host:

```sh
sudo tailscale set --ssh
```

Tailscale SSH also requires network access and an SSH rule in your tailnet policy.
Its server supports Linux and the macOS open-source CLI daemon; the macOS GUI app
and Windows cannot serve Tailscale SSH. Follow the
[official Tailscale SSH setup](https://tailscale.com/docs/features/tailscale-ssh).

Then, from the viewing computer, test your destination (replace these examples):

```sh
ssh alice@devbox
```

Choose **New remote space** in Tote's sidebar, enter `alice@devbox` (or an SSH config
alias), and the remote folder, such as `/home/alice/projects/demo`. Install the CLI
agents you want on that remote host. Tote shares one SSH connection between its
file operations and real terminal sessions, and stages web downloads before
uploading them into the remote inbox.

When SSH or Tailscale SSH needs authentication, use the files-pane banner and connect
pane to complete it. This SSH flow is separate from opening a shared Tote device.

## Android companion

The Android app connects to a desktop host; your files and agent processes stay on
that computer. Start with [the connection steps above](#3-connect-android).

Open **⋮** to browse **Work**, **Terminal** and **Phone** or search for a tool.
When Codex prompts you to answer with Alt ↑, tap **Keys → Alt ↑** beside
the message box. See the [Android workspace guide](mobile/README.md#workspace-tools).

| Capability | Behavior |
|---|---|
| Inbox | Find a waiting session across reachable computers. Check offline status and filter by name. |
| Navigation | Choose a computer, workspace, group or pane. Hide a terminal on this phone or stop it for all viewers. |
| Tasks and review | Queue work, confirm a send, record results and inspect Git changes. |
| Notifications | Private alerts and per-session mute. Choose one computer to check in the background for up to an hour. |
| Live terminals | Screen/scrollback replay, live output, input, reconnect and foreground resume |
| Phone reading | Wraps parsed terminal output to the phone width with terminal colors and styles; **Wrap text** switches to the original grid |
| Terminal size | Preserves host dimensions on attach; **Resize terminal** explicitly changes the shared PTY for all viewers |
| Input | Tap the console to type in the message box. Tap **Send** to submit a draft. **Keys** opens arrows, Shift+arrows, Alt ↑/↓, Esc, Tab, Enter and Ctrl+C. |
| Voice | Microphone → record → Stop → editable transcription; sending is a separate action |
| Drafts | In memory by default with optional encrypted, manual recovery for up to 24 hours. Reconnect never retries input. |
| New terminals | Start a host CLI profile; sessions appear under **Other terminals** until arranged on desktop |
| Files | Preview text, images and PDFs. Share files into a selected workspace from Android or use the file picker. Download individual files or ZIPs. HTML opens as source. |
| Web | View and control shared web panes while a desktop window is open on the selected computer. |

Phone navigation does not rearrange or save the desktop layout. Speech uses Android's
configured recognition service and current language, and may require a network
connection. Tote does not retain audio files.

Use the desktop viewer for in-place document edits, native app launch and
rearranging groups. The phone stops recording and disconnects its viewer when
backgrounded. The host keeps sessions running. Android share-sheet uploads
and optional background alerts require a 0.8.1 or newer host.
[Android files and alerts](mobile/README.md#sharing-files-and-checking-for-alerts)

See the [Android README](mobile/README.md) for native development, testing,
simulation tools and physical-device verification limits.

## Keyboard shortcuts

Use **Cmd** on macOS and **Ctrl** on Linux/Windows where shown as Cmd/Ctrl.

| Action | Shortcut |
|---|---|
| Focus an existing terminal or open the terminal picker | Ctrl+backtick |
| New window | Cmd/Ctrl+Shift+N |
| Search and jump to open work | Cmd/Ctrl+Shift+K |
| Find in terminal output | Cmd/Ctrl+Shift+F |
| Focus the Files tree | Cmd/Ctrl+Shift+E |
| Open the focused pane header or file menu | Shift+F10 or Menu |
| Resize a focused divider | Arrow keys, or Shift+arrow for fine adjustment |
| Open web picker | Cmd/Ctrl+Enter |
| Focus pane 1–9 | Cmd/Ctrl+1…9 |
| Focus neighboring pane | Cmd/Ctrl+Alt+arrow |
| Move pane toward a neighbor | Cmd/Ctrl+Alt+Shift+arrow |
| Zoom/unzoom focused pane | Cmd/Ctrl+Alt+F, or double-click its title bar |
| Close focused pane | Cmd/Ctrl+Alt+W |
| Switch group | Cmd/Ctrl+Alt+1…9 |
| Move pane to group | Cmd/Ctrl+Alt+Shift+1…9 |
| Save document | Cmd/Ctrl+S |
| Zoom document in or out | Cmd/Ctrl + plus or minus |
| Reset document zoom or fit PDF to width | Cmd/Ctrl+0 |
| Toggle document source/preview | Cmd/Ctrl+Alt+E |
| Newline in terminal prompt | Shift+Enter |
| Scroll terminal history / jump to ends | Shift+Up/Down / Shift+Home/End |
| Terminal copy/paste | Cmd+C/V on macOS; Ctrl+Shift+C/V on Linux/Windows |

On Linux/Windows, a focused terminal retains Ctrl+Enter and Ctrl+1…9 for its program.
Scrollback shortcuts pass through to applications using the alternate terminal
screen. Ctrl+C remains the terminal interrupt.

## Build from source

### Desktop

Use **Node.js 22.22.2+ on 22, 24.15+ on 24, or 26+**, npm and Git. Desktop builds use Electron 45 and require macOS 13+ or a supported 64-bit Windows/Linux system. A C++ toolchain may be needed for node-pty:

| Platform | Build prerequisites |
|---|---|
| Debian / Ubuntu | `sudo apt install build-essential python3` |
| Fedora | `sudo dnf install gcc-c++ make python3` |
| macOS | Xcode Command Line Tools: `xcode-select --install` |
| Windows | Visual Studio Build Tools with C++ support and Python |

```sh
git clone https://github.com/yusufkaraaslan/tote.git
cd tote
npm install
npm start
```

On Linux/macOS, `./scripts/install.sh` checks prerequisites, installs dependencies
and launches Tote. First launch opens the setup wizard: system checks, CLI installs,
Claude Desktop/MCP connections and workspaces. Reopen it under
**Settings → About → run setup wizard**. CLI installs can recover from blocked npm
install scripts and safely repair a root-owned global npm prefix when applicable.

```sh
npm run dist        # installers for the current platform → dist/
npm run dist:linux  # AppImage, .deb and .pacman
npm run dist:pacman # Arch/Manjaro package
npm run dist:mac    # .dmg; build on macOS
npm run dist:win    # NSIS .exe with install-directory selection
npm run install:mac # test, build and install into /Applications on macOS
```

The macOS install script stages its update separately and can wait for a running
Tote to quit before reopening the updated app. Older OmniHub configuration, logins
and Claude Desktop binding are migrated at first launch; quit OmniHub first.

If a terminal fails with `posix_spawnp failed`, rerun `npm install`: postinstall
restores the executable bit on node-pty's spawn helper and copies xterm assets.

### Android APK

Use **Node.js 24.15+ on 24 or 26+**, **JDK 21** and **Android SDK platform 37.0** with the Android build
tools. Set `JAVA_HOME` and `ANDROID_HOME`, or configure `sdk.dir` in the untracked
`mobile/android/local.properties`.

From the repository root:

```sh
npm ci
npm ci --prefix mobile
npm run mobile:apk
```

Output: `mobile/android/app/build/outputs/apk/debug/app-debug.apk`.
Use an isolated test device with USB debugging for a disposable debug build.
Existing production installations require signed in-app updates.

```sh
adb install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

Use `npm --prefix mobile run android` to sync assets and open Android Studio.
The source requires Android 13+. The [release workflow](docs/releases.md) verifies its dedicated production identity and approved signing history; see [key custody and migration](mobile/signing/README.md). Play Store packaging is not configured.

### Checks

```sh
npm ci
npm ci --prefix mobile    # use Node 24.15+ on 24 or 26+ for both projects
npm test                  # desktop checks plus mobile protocol, model and reading tests
npm run test:sidebar-ui   # isolated desktop Electron UI with a fake host
npm run test:background-ui # real host/PTY survives desktop quit, crash and relaunch
npm run test:terminal-ui  # two desktop renderers sharing a host terminal mirror
npm run test:layout-sync-ui # layout conflicts, unsaved buffers and device switches
npm run test:provider-ui  # isolated real app: provider cookies, popups and downloads
npm run test:mobile-ui    # isolated mobile UI with fake network and speech
npm run test:mobile-pty   # phone UI connected to two disposable Bash sessions
npm run test:operations-ui # shared Inbox, tasks, replies and review on two hosts
npm run test:safety-ui    # document conflicts, recovery, session safety and quit
npm run test:accessibility-ui # keyboard navigation, control size and contrast
```

For native Android checks, run `./gradlew testDebugUnitTest lintDebug` from
`mobile/android`. UI checks need a graphical session. Physical-device checks are
still needed for Android Tailscale networking, speech, keyboard behavior and
background/foreground recovery.

[GitHub Actions](https://github.com/yusufkaraaslan/tote/actions/workflows/validation.yml)
runs the full logic suite on Linux, macOS and Windows with Node 22, the ten
renderer checks under a Linux virtual display, and Android native tests, lint and
a debug APK build with JDK 21 and SDK 37.0. Android reports and the preview APK are
kept as workflow artifacts for seven days. These checks use isolated fixtures;
they do not verify live Tailscale accounts, real agent sessions, native desktop
installers, or the physical-device behaviors above.

### Configuration recovery

Tote saves each JSON file in its application-data `config` folder through a flushed
temporary file and an atomic rename. A sibling `.bak` holds the preceding valid
distinct version; unchanged saves leave the backup intact. On first use, it contains
the initial configuration. Missing JSON or an invalid top-level structure is
restored from that backup with a notice; damaged bytes remain in a
`.corrupt-…` file for inspection. If neither copy is usable, Tote reports the path
and stops startup so you can restore it, instead of opening an empty configuration.

Configuration backups cover settings, workspaces, profiles, access rules, tasks,
workflows, apps and layouts. Only one prior distinct version is retained. If
access rules need recovery, remote access pauses for review. Back up workspace
files separately. Unsaved document recovery is an independent, opt-in feature.
Recovery assumes the filesystem supports atomic sibling renames; Windows flushes
the file, while supported POSIX filesystems also flush the containing directory.
An abrupt process exit can leave an unused `.tmp` file, which Tote ignores.

### Shared layout conflicts

Desktop windows save only changed workspaces, with a revision checked by the
host. Editing separate spaces does not overwrite each other's layouts. When two
viewers edit the same space, a banner keeps the local layout available and offers
**Use saved layout** or **Replace saved layout**. Replacement requires confirmation
and is checked again if another edit arrived meanwhile. Save or close affected
unsaved documents before loading a layout that removes or retargets them.

Pending saves remain bound to their original device across switches and
reconnects. They remain in memory until acknowledged; quitting the app still loses
uncommitted local layout drafts. Existing pane elements remain in place when their
instances survive an update.

Update both desktops for the conflict UI. An older desktop talking to an updated
host can save against its last layout read, but stale writes are rejected; reload
that window to refresh its baseline. An updated viewer on an older host shows a
notice and keeps layout changes local until the host is updated. Android keeps
its own group and pane selection and never saves desktop layouts.

### Slow or interrupted device connections

Tote detects stalled links and limits queued terminal output and pending calls.
If a viewer falls behind, it shows the reason and reconnects with a fresh terminal
replay; the host's sessions and other viewers keep running. Draft input stays
local and is never resent automatically. Update both desktops and Android for
output acknowledgements after terminal parsing. See [connection limits and
recovery](docs/device-transport.md) for compatibility, limits and test coverage.

### Connection and terminal diagnostics

Open **Settings → Diagnostics** on desktop, or **⋮ → Phone → Diagnostics** in an Android workspace. Android also offers Diagnostics on the Computers screen, before connecting.

The panel shows viewer/host versions, connection state, Tailscale availability, sharing failures, recent categorized errors, and each terminal's host grid, local viewport and sizing controller. This helps distinguish a narrow phone viewport from a shared PTY resize. A disconnected device can show the last collected host snapshot, explicitly marked **cached**; older hosts show **unsupported**, with local sizing still available.

Expand **Review JSON report**, inspect the snapshot, then choose **Save reviewed report**. Desktop uses a file picker; Android uses its document picker. Nothing is uploaded automatically. Reports exclude terminal output, file contents, paths, device names/addresses, session IDs, tokens and browser cookies. They retain at most 64 anonymous terminal rows and 50 categorized errors, with a 64 KiB export limit. Raw error strings are discarded when recorded; recent errors are memory-only and cover this app run. Android reports whether Tailscale is installed, not whether its VPN is active.

![Desktop diagnostics with simulated host data](docs/screenshots/diagnostics-desktop.png)

See [Android diagnostics and physical-device checks](mobile/README.md#diagnostics).

### Releases and update checks

A writable Linux AppImage checks at startup and every six hours by default. Choose **Daily** in **Settings → About** to check once every 24 hours instead. Tote remembers the last automatic check and catches up when you reopen the app or wake the computer. It downloads and verifies the update in the background, then installs it on the next launch. To apply it sooner, use **Settings → About → Install and reopen**. The background host adopts the installed desktop version once its last terminal exits. Signed Mac builds in Applications support **Settings → About → Check for updates → Download update → Install and reopen**. Android users can download a verified production APK from **Updates** and confirm installation in Android. Linux package-managed installations use their package manager. See [update installation and recovery](docs/self-updates.md).

Desktop and Android share the version in [release.json](release.json). See
[Releases and updates](docs/releases.md) for the draft workflow and
[0.6.0 release notes](docs/releases/v0.6.0.md) for changes and verification limits.

Dependency proposals, advisory monitoring, Electron support checks and the upgrade validation checklist are documented in [Dependency maintenance](docs/dependencies.md). Run `npm run dependencies:report` to inspect current lockfile advisories and runtime support; existing findings remain visible until fixed.

## Architecture

```text
config/          JSON defaults for providers, agents, apps, spaces and settings
src/host/        Electron-free host for workspaces, sessions, tasks, Git review,
                 protocol, device access, Tailscale identity and Android discovery
src/shared/      Shared Inbox, task board, search, review, diagnostics and updates
src/main/        Electron lifecycle, device clients, downloads, app launch, setup,
                 workspace filesystem backends, SSH connections and PTYs
src/preload/     Context-isolated window.tote bridge
src/renderer/    Vanilla JS desktop UI, tiling engine, documents and xterm
mobile/          Capacitor Android viewer, native networking/discovery and speech
scripts/         Setup, packaging helpers and regression checks
```

A **host** owns spaces, files, saved layouts, watchers and PTYs. Each desktop window
or Android connection is a **viewer** with its own active workspace. Host calls
resolve that viewer's space at call time; they do not depend on a single global
active folder. Desktop windows use IPC to their main process, which connects to
the separate host over authenticated loopback WebSocket. Remote viewers use the
same bounded protocol inside Tailscale.

A headless terminal mirror supplies replay to new viewers, so a session belongs
to the host rather than a window. Closing every desktop window or quitting the UI
leaves sessions available. Explicitly stopping the host ends them.
Workspace paths go through containment checks, and the desktop renderer has no
Node.js access. The Android viewer never hosts files or terminals.

Further implementation notes: [AGENTS.md](AGENTS.md),
[device architecture](docs/superpowers/specs/2026-10-12-devices-design.md) and
[Android development](mobile/README.md).

## Roadmap

The [feature backlog](https://github.com/yusufkaraaslan/tote/issues?q=is%3Aissue+is%3Aopen+label%3Aenhancement)
tracks the proposed improvements and their acceptance criteria. The first
[stabilization milestone](https://github.com/yusufkaraaslan/tote/milestone/1)
covers safe persistence, automated checks, shared-device reliability, diagnostics
and updates.

- Global hotkey and tray access.
- Per-workspace download routing rules.
- House agent via DeepSeek Harness with workspace tools.
- Expand reviewed handoffs to cover additional providers and context sources.

## License

[MIT](LICENSE)
