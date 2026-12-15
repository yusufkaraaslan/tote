// Observe only a new process's own session identifier. Never inspect the
// terminal, provider transcripts, "latest" files or process command lines.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {validChat} = require('./sessionData');

// Invoke in the same login environment as the actual CLI. A CLI without
// --session-id still launches as before and has no automatic link.
const withId = [
  'sink=$1; chat=$2; program=$3; shift 3',
  'if "$program" --help </dev/null 2>/dev/null | grep -Eq -- "(^|[[:space:]])--session-id([=[:space:]]|$)"; then',
  '  printf "%s\\n" "$chat" >> "$sink" 2>/dev/null || :',
  '  exec "$program" --session-id "$chat" "$@"',
  'fi',
  'exec "$program" "$@"',
].join('\n');

function track(profileId, profile, signals, fresh, update) {
  const codex = profileId === 'codex' && signals?.source === 'codex';
  const assign = fresh && ['claude-code','gemini-cli'].includes(profileId);
  if (process.platform === 'win32' || (!codex && !assign)) return;
  const dir = !codex && fs.mkdtempSync(path.join(os.tmpdir(),'tote-identity-'));
  const file = codex ? signals.file + '.session' : path.join(dir,'session');
  let fd, offset = 0, timer;
  function dispose() {
    clearInterval(timer);
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
      fd = undefined;
      try { fs.unlinkSync(file); } catch {}
    }
    if (dir) { try { fs.rmdirSync(dir); } catch {} }
  }
  function drain() {
    if (fd === undefined) return;
    try {
      const {size} = fs.fstatSync(fd);
      if (size > 33000 || size < offset) return dispose();
      if (size === offset) return;
      const data = Buffer.alloc(size - offset);
      const count = fs.readSync(fd,data,0,data.length,offset);
      const end = data.subarray(0,count).lastIndexOf(10);
      if (end === -1) return;
      const ids = data.subarray(0,end).toString().split('\n');
      if (!ids.every(id => validChat(profileId,id))) return dispose();
      update(ids.at(-1));
      offset += end + 1;
      if (assign) dispose();
    } catch { dispose(); }
  }
  try {
    fd = fs.openSync(file,'wx+',0o600);
    // Capture even when no viewer is connected. A failed probe leaves the
    // ordinary CLI running, so release that temporary file after one minute.
    const until = Date.now() + 60000;
    timer = setInterval(() => {
      drain();
      if (assign && Date.now() >= until) dispose();
    },500);
    timer.unref();
    return {
      profile: assign ? {...profile,command:'/bin/sh',args:['-c',withId,'tote-session',file,
        randomUUID(),profile.command,...profile.args]} : profile,
      drain, dispose,
    };
  } catch (error) { dispose(); throw error; }
}
module.exports = {track};
