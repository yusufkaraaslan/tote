// Clipboard gestures belong to the viewer, even for a remote PTY. Always use
// xterm.paste so bracketed paste and newline handling remain xterm's business.
(function (root) {
  function bufferText(buffer) {
    const lines = [];
    for (let i = 0; i < buffer.length; i++) {
      const line = buffer.getLine(i);
      if (!line) continue;
      const text = line.translateToString(true);
      if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines.join('\n');
  }

  function create(term, clipboard, { mac = false, onError = () => {} } = {}) {
    const copy = (text = term.getSelection()) => {
      if (text) return Promise.resolve(clipboard.writeText(text)).catch(onError);
    };
    const paste = () => Promise.resolve(clipboard.readText()).then((text) => {
      term.paste(text);
      term.focus();
    }).catch(onError);
    const key = (e) => {
      const letter = e.key.toLowerCase();
      const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && e.shiftKey && !e.metaKey;
      const command = !e.altKey && mod && (letter === 'c' ? copy : letter === 'v' ? paste : null);
      if (!command) return true;
      // Suppress keypress/keyup too: a clipboard gesture must never type into
      // the agent, and the browser must not perform a second paste.
      e.preventDefault();
      if (e.type === 'keydown') command();
      return false;
    };
    return { copy, paste, key };
  }
  function tail(buffer) {
    const lines = [];
    for (let i = buffer.length - 1; i >= 0 && lines.length < 5 && i >= buffer.length - 40; i--) {
      const line = buffer.getLine(i)?.translateToString(true);
      if (line) lines.unshift(line);
    }
    return lines.join('\n').slice(-1600);
  }
  const api = { create, bufferText, tail };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TermClipboard = api;
})(typeof window === 'object' ? window : globalThis);
