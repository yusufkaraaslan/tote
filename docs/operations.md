# Direct work across computers

Use **Inbox** to find the agent waiting for you. Use **Tasks** to decide what happens next. Open a terminal, document or **Changes** when you need to examine the work. The desktop and Android viewers can follow the same host session.

Open [Sessions](sessions.md) to return to a running terminal or review interrupted work on the selected computer. A restarted agent gets a new run. A task assigned to the earlier run stays detached until you review and reassign it.

For the 0.6.0 features, check **Settings → About → Background host** on each computer. An older host can continue running existing terminals during a viewer update. Give those terminals time to finish. Stopping the host ends its live sessions.

## A first project

Imagine you have five sessions across two computers. One agent is changing a game's save format. Two are checking the build and the art. Two more are working on the website.

1. Open the project workspace and start an agent in **New terminal**. Right-click its title and choose **Name session…**. Use a role you can recognize, such as *Save migration*. On Android use **⋮ → Terminal → Name session**. The name follows the running terminal across viewers. Clear the field to restore the profile name. Duplicate titles in a workspace get a short identifier.
2. Choose **Tasks → New task**. Select the computer, workspace and running agent. Give the task a testable goal, such as “Load a version-two save with the current build. Report which fields change.” Choose **Queue task**.
3. Open the task and choose **Preview send**. Verify the terminal shows an empty agent prompt. Review the instructions and included context, then choose **Send now**. You can leave the task queued.
4. When a supported agent reports a question, choose its row in **Inbox**. On Android read the question above the keyboard, type or dictate a draft and review it. For instance, “Keep version-two saves working. Add a migration test.” Tap Send once.
5. Back on desktop, open that same session and inspect the result. Use **Changes** to compare the saved code. Check the test output or run your usual verification. Record the result in **Result notes**. Use **Mark done** when the evidence is sufficient.
6. Choose **Hand off result** to create a follow-up for another agent. Edit the context before saving it on the destination computer. The receiving agent gets a separate, reviewed send.

![One question from five sessions on two computers](screenshots/inbox.png)

The examples show the actual interfaces with disposable host data. A project can also use ordinary shell sessions, manual review flags and unassigned tasks.

## Workspace templates

Use **Workspace templates** beside **Spaces** on desktop. It also appears in **Search**, the empty group screen and the right-click menu of a workspace. Choose the computer in the sidebar first. Templates need full access and a host running 0.8.0 or later. If an older host has live terminals, let them finish before the host upgrades.

1. Choose **Development team** for a build group with Claude Code and Codex and a separate reviewer beside `README.md`. Choose **Research team** to collect sources with ChatGPT, write with Claude and check claims with Gemini.
2. Pick a destination and check the highlighted issues. A missing document, provider or command is disabled. Connect an SSH workspace first. Open custom commands and providers that need a local service manually.
3. Select the panes you want. Terminals start unchecked. Each selected terminal gets a new session in the destination folder. Opening a web pane uses your provider account on the viewing computer. A role label gives the pane a purpose without sending instructions.
4. Optionally choose a workflow. Read its steps, then add the groups. The steps wait in **Tasks**, unassigned. Choose the recipient and review each send there. If a terminal fails to start, check **Sessions** before trying again. Tote skips the workflow when a launch fails.

![Choosing two new Codex sessions and reviewing the Ship a fix workflow](screenshots/workspace-templates.png)

**Save current workspace** captures all nonempty groups in the active space. Choose a name, optionally label each role and change the tools. **Duplicate** makes a separate copy of a starter or saved setup. **Edit** updates the saved version for future use. Deleting a template leaves your files, groups and sessions alone.

Templates keep group names, split positions, tool IDs and portable document paths relative to the project folder. A path like `docs/brief.md` opens the destination project's file. Credentials, chat links, terminal input and output, saved commands, unsaved edits and task content stay out of the template. Use neutral names and paths. The selected host sees the plan you preview. You can store up to 64 templates with 12 groups, 48 panes and 12 terminals each.

An expired preview or a change to the destination, tools or workflow can block a launch. Review again after checking the destination. If you lose the connection during a launch, check **Sessions** and **Tasks** on that computer before opening another copy. Android can follow sessions and groups created on desktop.

## Get reliable status

On the computer running the CLI, open **Settings → Operations → Agent events on this computer**. Enable it before starting a new local agent on Linux or macOS. Open **Set up Claude Code and Codex** for the commands in this build.

| Agent | Setup and scope |
|---|---|
| Claude Code | Start the standard profile. Tote supplies session-scoped settings. Existing sessions and profiles using `--settings` or `--bare` keep their current configuration. See [Claude Code hooks](https://code.claude.com/docs/en/hooks) and [CLI options](https://code.claude.com/docs/en/cli-reference). |
| Codex | Copy the four hooks in Settings. Merge their entries into `$CODEX_HOME/hooks.json`, usually `~/.codex/hooks.json`, preserving existing entries. Review each command in `/hooks` before trusting it. Reopen the standard profile. See [Codex hooks](https://developers.openai.com/codex/hooks/). |
| Other profiles, Windows or SSH | Use process state and the terminal menu’s **Mark for review**. You can still inspect the terminal and manage tasks. |

**Running · Waiting for hook** means no event has arrived yet. In an isolated test of Codex CLI 0.177.4 the first event arrived with the first prompt. If the status persists after a turn, check the commands in `/hooks` and the profile arguments. A manual review flag is available in the meantime.

Tote keeps event names separate from terminal output. The commands append categories to a temporary file scoped to that run. The Claude Code and Codex markers are `TOTE_SIGNAL_FILE` and `TOTE_CODEX_SIGNAL_FILE` respectively. The hooks return no permission decision. Avoid copying secrets into names, task fields or notifications.

For event-enabled Codex sessions, Tote uses the [independent CLI mode](https://developers.openai.com/codex/cli/reference/) (`--no-daemon`) to keep the events with the terminal that generated them. This flag affects the Codex CLI process. Tote's background host continues to run. A Codex build without this option or a profile using other custom arguments starts without Tote’s event integration.

| What you see | What to do |
|---|---|
| **Running** or **Exited** | Check the terminal for progress. The process state alone cannot confirm task completion. |
| **Working** | An agent hook reported activity. Wait for a request or return to the terminal to check progress. |
| **Needs reply** | Open the question in the exact session. Check whether it expects text or a menu choice. |
| **Permission requested** | Inspect the proposed action, location and current selection before answering. |
| **Input sent · Awaiting confirmation** | The host accepted the input. A subsequent event or your explicit acknowledgement clears the reminder. Inspect the original session before considering another send. |
| **Ready for review** or **Needs attention** | An agent reported the end of a turn or a failure. Check its work and decide whether a revision is needed. |
| **Marked for review** | A viewer set a manual reminder. **Mark reviewed** clears that reminder for everyone. |
| **Last known** or **Status unknown** | The computer is currently unreachable or its status could not be checked. Reconnect before relying on the displayed state. |

Desktop collects the local computer and hosts opened in that window. Android verifies computers in the foreground. On the home screen it can show a bounded preview of up to 128 sessions per reachable computer, with requests first. Open a computer for its complete listing. Name and status metadata stay out of system notification text.

**Notifications** are optional. Desktop can alert you to new requests, results and due tasks while a viewer is open. Android shows new events while the app is open. Its viewer disconnects when you leave. The first snapshot establishes a baseline. For older requests, look in Inbox. Mute a session from its desktop title menu or from Android **Notifications**.

On Android, connect to one computer with full access and choose **Phone → Notifications → Private agent alerts → Check for 1 hour**. A persistent Android notification lets you stop early. During that hour, Tote checks only that computer while the viewer is in the background. The host verifies the phone on each connection. It returns session and event identifiers with a generic category. There is no terminal attachment or input. A tap opens the matching session only after checking the current workspace, run and event. If the phone was offline or Android delayed delivery, open **Inbox** to catch up. See [Android alerts and files](../mobile/README.md#sharing-files-and-checking-for-alerts).

## Answer from Android

| One request | Review your reply | Check a permission decision |
|---|---|---|
| <img src="screenshots/phone-inbox.png" width="242" alt="Phone Inbox showing the Save migration question"> | <img src="screenshots/phone-reply.png" width="242" alt="Unsent draft beneath the question with Gboard visible"> | <img src="screenshots/phone-choice.png" width="242" alt="Terminal snapshot showing No selected before sending Enter"> |

- For text, confirm the computer and session, then read your draft. The expand button opens a full message editor. The microphone uses the phone’s speech service. A transcription goes into the draft. Individual keys on the keyboard strip act immediately.
- For a reported permission request, the message field gives way to selection controls. Use the arrows to change the terminal selection. **Review choice** takes a fresh snapshot. **Send Enter** accepts whatever the CLI has selected. It can grant permission. Cancel the sheet if the selection is unclear. If the terminal changes, review again.
- After declining an action, some CLIs leave the reminder open. Check the actual terminal. Only use **Menu closed? Resume typing** when the menu has disappeared. Resuming sends no key. **Mark handled** or **Acknowledge** clears the Inbox item without answering the agent or lifting the permission guard.
- These safeguards depend on reported events. An unreported menu can still interpret typed input as a selection. Always check the terminal, especially in a custom profile or an older session.
- A reconnect replays the host screen and never retries a message. A lost receipt means delivery is uncertain. Check the session before choosing to submit again. **Resize terminal** is the explicit command that changes the shared terminal dimensions.

## Plan, check and hand off work

**Queue task** saves a plan on the chosen host. An unassigned task can stay there until the right agent is available. Choose **Edit or assign** on a queued item. Set a priority and an optional earliest start in your local time. **Later** includes scheduled items and steps waiting on earlier work. When the time arrives, a task becomes eligible for your review. Tote does not start a process or send on a timer.

**Workflows** includes *Ship a fix* and *Research and write*. Customize these or save your own. Queue up to 12 steps. Mark a step done to unlock the next one. If you cancel a prerequisite, edit the following task to deliberately unlink it or cancel that branch. Each step requires its own decision.

![A queue with an unassigned task, a follow-up and two waiting steps](screenshots/tasks.png)

The reviewed paste is available only to supported, writable CLI profiles in the original workspace, with a live attachment and bracketed paste enabled. A shell, a modified profile or a terminal that has not enabled protected paste may require **Copy prompt** and manual entry. **Mark started** only records that work has started. Never paste agent instructions into a shell command prompt.

Before **Send now**, check the agent, project and computer, the recent terminal excerpt, and the entire message. The excerpt stays out of the prompt. The preview expires after 90 seconds. A changed run, session name, input, screen, task or workspace can invalidate it sooner. Select **Preview send** again after checking what changed. If **Check delivery** appears, inspect the original terminal. Mark it started if it arrived, or cancel and create a new task if necessary. A reconnect or restored backup cannot silently dispatch the task.

One confirmed send means one submission to the terminal. Your CLI decides how to process the text and what to send to its provider. In the same isolated Codex test, the client used the prompt in an additional title-generation request. Review the privacy settings of each provider before including source files or private material.

Use **Move to review** for work you need to inspect and **Save notes** to record evidence or unresolved questions. **Hand off result** starts from saved result notes. **Follow up** starts a new task without result notes. When switching computers, review the material before saving the destination task. Other full-access viewers on that computer can read it even before the agent receives it.

![A task awaiting human review with test results and a handoff action](screenshots/task-review.png)

## Inspect the result

Open **Changes** on desktop or **⋮ → Work → Changes** in the Android workspace. Select a file to load its comparison. The review is read-only. Staged compares the last commit with the Git index, unstaged compares the index with the saved file, and untracked shows a new file. Unsaved editor changes are separate. The view covers the workspace, so verify authorship before attributing a change to an agent.

Exact staged renames can appear together. Edited or ambiguous renames can appear as separate additions and deletions. Some binary, large or complicated files have limited previews. Refresh if the file changed since you selected it. SSH review requires Git and Python 3.7 or newer on the remote machine.

![Saved Git changes and a selected line of code](screenshots/changes.png)

Use **Use selection…** on a diff to prepare a task from text you choose. Desktop terminal and editor selections offer **New task from selection…** on right-click. Read the material first. Paths, code, credentials and instructions from a document can all travel with a selection.

Use **Ctrl/Cmd+Shift+K** for jump and file search, **Ctrl/Cmd+Shift+F** for terminal history, and **Ctrl/Cmd+Shift+E** for the file tree. Android offers **⋮ → Work → Search**. Search reads the selected terminal’s parsed buffer or one workspace. File content search is optional and bounded. SSH file search uses names. Review the partial-results indicator when you search a large project. No persistent content index is created.

## What gets saved

| Data | Location and access |
|---|---|
| Session names and attention | Live metadata visible to people with access to terminal output. Attention ends with the run. The recovery index can retain a copy of a session name. |
| Terminal recovery | The selected host’s `config/session-recovery.json` stores bounded metadata including names and linked conversation IDs. Full-access viewers can review entries. Turn this off on the host under **Settings → Recovery**. |
| Desktop startup | `config/desktop-session.json` stores per-window placement, workspace and selection, plus optional supported web conversation paths. This file stays on the viewer. |
| Workspace templates | The viewing computer’s `config/workspace-templates.json` and its previous distinct backup. Preview sends the selected layout to the chosen host. |
| Task details, selected context, results, history and workflow templates | The selected computer’s `config/tasks.json` and its previous distinct backup. These are ordinary JSON files. Keep secrets out. Full-access viewers can read them. The host holds up to 500 tasks and 50 workflows within 4 MiB. Delete closed work you no longer need. |
| Unsaved desktop documents | In memory by default. **Settings → Recovery → Protect unsaved documents** keeps optional encrypted copies on this viewer, including for remote documents. A secure OS keyring is required. Allow up to 32 drafts, 1 MiB per document and a 12 MiB encoded storage limit. Compare the saved file before restoring. |
| Android terminal drafts | In memory by default. **Drafts → Keep terminal drafts for 24 hours** uses protected storage on this phone. A limit of 64 drafts and 1 MiB total applies. Review and restore deliberately. Copy or discard a previous session’s draft separately. |
| Browser messages | Web page fields are outside Tote’s draft recovery. Review any unsent text before closing or updating. |

Encrypted document and Android draft copies expire after 24 hours from an edit. The first copy needs a short pause in typing. A sudden interruption can still lose the latest keystrokes. Disabling recovery deletes the protected copies. Keep regular backups of your project files.

On a shared computer, **Settings → Devices** controls access. The initial default grants **Full control** to your own Tailscale devices. To approve them individually, change the default to **Blocked** and set a rule for each device. **Terminals only** still exposes terminal history. Use it only on devices you trust with that information. [Connection and access setup](../README.md#tailscale-setup) · [Android viewer](../mobile/README.md) · [Updates](self-updates.md)
