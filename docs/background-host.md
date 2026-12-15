# Background host

The desktop is a viewer. A separate process owns this computer's spaces,
terminal PTYs and replay buffers, saved layouts, SSH connections, file watchers,
Downloads bridge, keep-awake request and Tailscale listener/discovery announcements.
Opening Tote starts the host if its private endpoint refuses connections; later
launches attach to the same host. Each window still has its own selected space.

Closing a window or quitting the desktop disconnects its viewer. The host and
agents continue. Other desktops and phones can keep using the shared host.
Setup-wizard installers belong to the desktop and stop with it.

## Controls

Settings → About → Background host always controls **this computer**, even when
the window is viewing another device. It shows host version, connection state,
active terminals and keep-awake failures. Start host launches it explicitly;
Stop host confirms if any session is alive, including sessions used by phones.
After a stop, reconnect loops only probe: they never silently restart the host.
Opening the desktop again or choosing Start host starts it.

Start the host when I sign in is opt-in. It registers a per-user LaunchAgent on
macOS, an XDG autostart entry on Linux, or a Startup entry on Windows. It does not
install a machine-wide service or request administrator access. Linux requires
a desktop session supporting XDG autostart; a server administrator can instead
supervise the foreground command below. Registration takes effect at next sign-in;
it does not restart the current host. Turning it off removes only Tote's entry.

Reboot, sign-out, host crash or explicit stop ends the running programs.
The next host leaves interrupted sessions in **Sessions** for review. A supported
agent can open the provider's saved conversation in a new PTY. Shells start
fresh. No previous terminal input is replayed. Unsaved document buffers and
provider-page drafts stay outside the host. See [session recovery](sessions.md).

## Runtime and updates

Packaged Tote copies its executable and resources into an immutable, content-keyed
`host-runtimes/` directory under the Tote profile before starting a new host. This
costs an additional application-sized copy. Existing copies are reused and are not
automatically deleted. The desktop installer can replace its own files while an
older host keeps running from its copy. A new UI attaches to an existing compatible
host and queues the new runtime for adoption as soon as all host terminals finish.

The host can complete a queued update with every viewer closed. During migration
from a host older than 0.5.12, the desktop checks for idle time while it is open.
Explicit Stop host cancels a pending handoff. The new desktop updates an enabled
sign-in entry to point to its immutable runtime.
Remove obsolete cached runtime directories only after stopping the host and
checking that no startup entry points at them. Development launches use the source
checkout directly; stop the development host before changing its dependencies.
Production signing and physical signed-upgrade checks are still release work.

## Headless operation

From a source checkout with dependencies installed and a suitable Node runtime:

```sh
npm run host -- --data-dir /absolute/path/to/Tote-profile
```

This runs in the foreground without Electron APIs or a display. Use the same
profile as the desktop to share its spaces. SIGTERM/SIGINT gracefully stop the
host and terminals; SSH control masters intentionally persist. A fresh profile
uses the normal default configuration. Do not run an old in-process Tote against
the same profile at the same time.

Keep-awake uses `caffeinate` on macOS, a Windows power request, or `systemd-inhibit`
on Linux. The inhibitor ends with the host, including a lost parent pipe. It does
not override lid closure or OS sign-out policy. The Downloads bridge retains its
macOS provenance allowlist and copies only known native-app downloads. With no
window, it uses the last focused workspace, falling back to the registry's active
space. Files trashed through the windowless host move into the workspace's
`.tote-trash/` directory rather than being permanently deleted.

## Connection boundary and failures

Local connections bind only `127.0.0.1`, independently of Share device. The port
is a deterministic hash of the canonical profile path (20000–59999). Binding it
before opening config prevents two host owners; an occupied port fails closed.
The random bearer in `host/token` has owner-only POSIX permissions and inherits
the user's profile ACL on Windows. It is never exposed to the renderer or put in
a URL. Browser Origin requests are rejected. Tailscale's own-node authorization
and public host-method allowlist are unchanged; it cannot call local admin methods.

Do not delete a token or kill an unknown process to resolve an occupied port.
Identify the process first. If it belongs to another application, stop or
reconfigure that application, or use a different Tote profile. An authentication
or protocol error is not treated as permission to start another host.

Disconnected panes retain their last screen under a banner. Local and remote
viewers use the same bounded output transport, parser acknowledgements, grid
ownership and replay. Reconnect restores the window's workspace, reads sessions
and reattaches; input and file mutations are never automatically retried.
Downloads use a private staging folder and pin their host workspace when they
start. A removed workspace or failed transfer leaves the staged file for recovery.

## Verification

`npm test` covers authentication, remote admin refusal, singleton startup,
independent viewer workspaces, stop protection, real PTY survival after a parent
process dies, reconnect without input retry, startup generation and runtime copies.
`npm run test:background-ui` uses disposable configuration and real Electron
windows to check pane restoration and shell state after normal quit and crash.
The all-platform packaged smoke test boots a copied host with its real native PTY,
removes a disposable desktop installation, then attaches a new viewer and verifies
the same host PID, shell environment, terminal dimensions and busy-stop protection.
This is a same-build replacement rehearsal, not a signed version-to-version upgrade.
Physical sign-in startup, OS power behavior, signed upgrades and provider/phone
acceptance still need release verification on the target machines.
