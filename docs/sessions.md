# Reopen Tote and resume work

If you quit Tote during a build, reopen the desktop or select the same computer on your phone. While the background host is running, **Open** returns to the original terminal and its current screen. An agent can continue working while the desktop is closed. A reboot ends those processes.

![Desktop Sessions showing the workspaces, groups and positions of interrupted agents](screenshots/sessions.png)

## After a restart

1. Choose **Sessions** on desktop or **⋮ → Work → Sessions** on Android. Check the computer name above the list. Each computer owns its own sessions. You need full access to recover work.
2. Check the workspace, group, pane and name. Use **•••** for the full conversation ID. You can give an agent a recognizable name from its pane menu while it is running.
3. Select **Resume** for one agent or **Resume all** for every eligible interrupted agent on this computer. The confirmation lists the exact IDs, including sessions outside your current group or search. Review them before confirming.
4. Check the result in each terminal. The provider must still have the saved chat for the account you are using. If a connection drops during a batch, Tote stops issuing requests. Refresh **Sessions** and check which terminals opened.

| Status or action | What to expect |
| --- | --- |
| Running | **Open** finds the current terminal, including a session hidden on this viewer. |
| Interrupted | The old run was open when the host stopped. An exact link allows **Resume**. |
| Finished | The program exited. A saved link remains available for a manual resume. Finished runs stay out of **Resume all**. |
| Choose chat | Open the provider’s picker and choose the conversation yourself. Tote never selects the most recent chat in a folder. |
| Start fresh | Launch the original standard profile in the workspace. This replaces the saved entry. An ordinary shell cannot return to the previous process, shell variables or running programs. |
| Web | Show the existing provider tab. Sign in again if required. Android uses the computer’s shared web pane. |
| Forget | Remove the saved entry and its pane on this computer. Provider history stays with the provider. |

A recovered process has a new identity. Tote keeps the old position when that pane is still in the layout. It never sends previous prompts, shell input, task submissions or approvals. Review any [tasks](operations.md) attached to the earlier run before assigning them again. A custom CLI command requires manual startup. Changing the workspace folder or CLI profile blocks recovery. SSH workspaces offer a fresh standard terminal only.

## Link an agent

Recovery requires the 0.7.0 or newer **background host** on the computer running the terminal. To check it, use **Settings → About** on that computer. A viewer update preserves active agents on the older host. Let those runs finish. New terminals on the updated host can be remembered.

- **Claude Code and Gemini CLI.** On Linux and macOS, Tote checks whether the standard local CLI supports `--session-id`. Supported versions receive a unique ID for each new conversation. If you switch conversations inside the CLI, check the ID in **Sessions → ••• → Edit ID**. See [Claude Code options](https://code.claude.com/docs/en/cli-reference) and [Gemini sessions](https://geminicli.com/docs/cli/session-management/).
- **Codex.** On Linux and macOS, turn on **Settings → Operations → Agent events on this computer**. Expand **Set up Claude Code and Codex** and select **Include conversation linking in the snippet**. Merge the snippet into your own hooks file. If you already have the four event hooks, add only the extra `SessionStart` entry. Review the commands yourself in `/hooks`. Tote makes no changes to hook trust. Start a new standard Codex terminal. The extra command needs Node.js and an independent Codex process. It reads the event locally and saves the session UUID only. If there is no link, use the picker or enter an ID. See [Codex hooks](https://learn.chatgpt.com/docs/hooks) and [Codex resume](https://learn.chatgpt.com/docs/cli/reference).
- **Manual link.** Open **Sessions → ••• → Link ID**. Paste only the ID shown by the provider for this exact conversation. A link changes the recovery record. It cannot switch a running agent to a different chat. Claude Code, Codex, Gemini CLI and [Kimi CLI](https://moonshotai.github.io/kimi-cli/en/reference/kimi-command.html) accept UUIDs here. OpenCode uses a `ses_` identifier. Confirm the resulting conversation before sending anything. Some providers can open a new chat when the requested ID is missing.

## Choose how Tote opens

In **Settings → Recovery**, select **Restore my windows**, **Ask before restoring**, or **Start with a workspace chooser**. The chooser lets you select an existing local workspace or explicitly create a blank temporary one. Restoring a saved window on a different computer requires the same Tailscale device identity. If it is unavailable, retry when it is online or choose a local workspace.

Windows remember their location, size, workspace, active group and focused pane. Closing one window while others stay open removes it from the next launch. Use **Quit** with the windows open to restore the set together. Groups load their panes on first use. Saved documents reopen from disk. Use the separate encrypted document recovery setting to protect unsaved edits.

**Remember supported web chats** stores recognized conversation paths for ChatGPT, Claude, Gemini and DeepSeek. It omits query strings, URL fragments, authentication links, local server addresses and form text. Unsupported providers reopen at their configured page. Save unsent web drafts before quitting.

## What stays on disk

- `config/desktop-session.json` stays on this desktop. It holds positions for up to 24 windows and up to 128 supported chat paths per window. Turning off web chat memory removes the stored links.
- `config/session-recovery.json` stays on the host. It holds up to 256 terminal entries including run and workspace identifiers, profile and folder fingerprints, display names, sizes, times and optional conversation IDs. Full-access viewers can see the session details. **Stop for everyone** removes the entry. **Hide here** leaves the process running. Older finished entries can be removed when the index fills.
- These files use the same local configuration storage and backup policy as workspace settings. They are separate from encrypted drafts. Treat names and IDs as private. Turn off **Remember terminal sessions on this host** to clear the index and stop recording new entries. This leaves live terminals running.

## Android

![Phone review of interrupted and running agents](screenshots/phone-sessions.png)

On Android, selecting a remembered computer returns you to the phone’s saved workspace and pane when available. Phone navigation never replaces the desktop layout. Only a confirmed recovery can replace a terminal reference on the host.
