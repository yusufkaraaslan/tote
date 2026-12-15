// A new, private event sink per opted-in process. Never scrape terminal
// content for words like "done", and never execute anything in the sink.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {settings} = require('../shared/agentHooks');

const accepted = new Set(['online','reply','permission','permissionHint','working','answered','review','failed']);
const MAX = 4 * 1024 * 1024;
function observe(meta, event, at = Date.now()) {
  if (!meta.alive || !accepted.has(event)) return;
  meta.signaling = true;
  const current = meta.attention;
  if (event === 'online') return;
  // A delayed notification must not generate two requests for a single
  // permission dialog. Preserve the more specific "question" if available.
  if (event === 'permissionHint') {
    if (meta.permission || current?.kind === 'reply') return;
    event = 'permission';
  }
  // A new PermissionRequest can immediately follow the previous one.
  // Only a delayed notification shares a ticket with the original request.
  if (event !== 'permission' && current?.kind === event) return;
  // Parallel tool completion says nothing about unrelated permissions.
  // Only a matched question, a submitted prompt or turn event can clear it.
  if (event === 'answered' && current?.kind !== 'reply') return;
  delete meta.permission;
  if (event === 'working' || event === 'answered') {
    meta.attention = null;
    meta.working = true;
  } else {
    meta.working = false;
    meta.attention = {id:randomUUID(), kind:event, at};
    // Dismissing an Inbox item alone cannot turn a menu back into text input.
    if (event === 'permission') meta.permission = {id:meta.attention.id};
  }
  meta.lastEventAt = at;
}
// A shared Codex daemon keeps the first CLI's environment. Hook events
// from other terminals would then be delivered to the wrong viewer.
// Probe inside the profile's login shell PATH, with the signal path unset.
// Older CLIs still start, without a marker or an unsupported switch.
const codexLaunch = [
  'program=$1; shift',
  'sink=$TOTE_SIGNAL_FILE; unset TOTE_SIGNAL_FILE TOTE_CODEX_SIGNAL_FILE',
  'if "$program" --help </dev/null 2>/dev/null | grep -Fq -- "--no-daemon"; then',
  '  export TOTE_CODEX_SIGNAL_FILE="$sink"',
  '  exec "$program" --no-daemon "$@"',
  'fi',
  'printf "%s\\n" unavailable >> "$sink" 2>/dev/null || :',
  'exec "$program" "$@"',
].join('\n');
function prepare(profile, preferences, remote, launchArgs = []) {
  if (!preferences?.agentSignals || remote || process.platform === 'win32') return null;
  const source = path.basename(profile.command || '');
  if (!['claude','codex'].includes(source)) return null;
  const args = profile.args || [];
  if (source === 'codex' && args.some(arg => !['--no-alt-screen','--no-daemon'].includes(arg))) return null;
  if (source === 'claude' && args.some(arg => /^(--settings(?:=|$)|--bare$)/.test(arg))) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-signals-'));
  const file = path.join(dir,'events');
  let fd, offset = 0, partial = '';
  function close() {
    if (fd === null) return;
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
    fd = null;
    try { fs.unlinkSync(file); } catch {}
    try { fs.rmdirSync(dir); } catch {}
  }
  try {
    fd = fs.openSync(file,'wx+',0o600);
    return {
      source, file, close,
      profile:source === 'claude'
        ? {...profile,args:[...args,...launchArgs,'--settings',JSON.stringify(settings(source))]}
        : {...profile,command:'/bin/sh',args:['-c',codexLaunch,'tote-codex',profile.command,...args.filter(arg=>arg!=='--no-daemon'),...launchArgs]},
      drain(meta) {
        if (fd === null) return;
        try {
          const {size,mtimeMs} = fs.fstatSync(fd);
          if (size > MAX || size < offset || size - offset > 64 * 1024) throw Error('Invalid activity stream');
          if (size === offset) return;
          const bytes = Buffer.alloc(size - offset);
          offset += fs.readSync(fd,bytes,0,bytes.length,offset);
          const lines = (partial + bytes.toString()).split('\n');
          partial = lines.pop();
          if (partial.length > 24) throw Error('Invalid activity record');
          // Never truncate a sink while a hook may be appending to it. On
          // overflow close and unlink it, then show that status is unknown.
          for (const event of lines) {
            if (event === 'unavailable') { close(); meta.signaling = false; meta.signalsUnavailable = true; return; }
            observe(meta,event,Math.min(Date.now(),Math.floor(mtimeMs)));
          }
        } catch {
          close(); meta.signaling = false; meta.signalsUnavailable = true;
        }
      },
    };
  } catch (error) { close(); throw error; }
}
module.exports = {prepare, observe};
