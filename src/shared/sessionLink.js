// An OPTIONAL, separately reviewed SessionStart command. The category
// hooks remain unchanged. A trusted command can only suggest a UUID to
// the host, never select an action, supply a command or answer a prompt.
(function(root) {
  function capture() {
    const fs = require('node:fs');
    let input = '', overflow = false;
    process.stdin.setEncoding('utf8').on('data', chunk => {
      if (input.length + chunk.length > 65536) overflow = true;
      if (!overflow) input += chunk;
    }).on('end', () => {
      if (overflow) return;
      let fd;
      try {
        const {session_id:id,hook_event_name:event,agent_id:child} = JSON.parse(input);
        if (event !== 'SessionStart' || child || typeof id !== 'string' ||
            !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) return;
        const file = process.env.TOTE_CODEX_SIGNAL_FILE + '.session';
        const {O_APPEND,O_WRONLY,O_NOFOLLOW,O_NONBLOCK} = fs.constants;
        fd = fs.openSync(file,O_WRONLY | O_APPEND | O_NOFOLLOW | O_NONBLOCK);
        const stat = fs.fstatSync(fd);
        if (stat.isFile() && stat.uid === process.getuid() && stat.nlink === 1 &&
            !(stat.mode & 0o077) && stat.size < 32768) fs.writeSync(fd,id.toLowerCase() + '\n');
      } catch {} finally { if (fd !== undefined) fs.closeSync(fd); }
    });
  }
  function settings(original) {
    // Shell-quote fixed program text only. No hook field enters a shell.
    const program = '(' + capture.toString() + ')()';
    const command = 'if [ ! -t 0 ]; then if [ -n "${TOTE_CODEX_SIGNAL_FILE:-}" ] && ' +
      '[ -f "$TOTE_CODEX_SIGNAL_FILE.session" ] && command -v node >/dev/null 2>&1; then ' +
      "node -e '" + program.replaceAll("'", "'\\''") + "' >/dev/null 2>&1 || :; " +
      'else /bin/cat >/dev/null 2>/dev/null || :; fi; fi';
    const hooks = original.hooks;
    return {hooks:{...hooks,SessionStart:[...hooks.SessionStart,{hooks:[{type:'command',timeout:3,command}]}]}};
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = {settings};
  else root.ToteSessionLink = {settings};
})(typeof window !== 'undefined' ? window : globalThis);
