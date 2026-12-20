// Codex replaces the whole visualization reference with this sentence.
// Recognize it in xterm's parsed cells only. Output never supplies a path
// or initiates a search, and no terminal data leaves the viewer.
(function (root) {
  const message = 'Visualization unavailable on this device.';
  const maxRows = 4;

  // xterm reports zero-based buffer rows but wants one-based link cells.
  // The CLI can wrap at words itself, or xterm can reflow a long row.
  function match(buffer, row) {
    const first = buffer.getLine(row)?.translateToString(true, 0, 64);
    if (!first || !/^ *(?:• *)?Vis/.test(first)) return;
    const offset = first.indexOf('Vis');
    let text = first.slice(offset), line = first;
    for (let i = 0; i < maxRows && message.startsWith(text); i++) {
      if (text === message) return {
        start: {x: offset + 1, y: row + 1},
        end: {x: line.length, y: row + i + 1},
      };
      line = buffer.getLine(row + i + 1)?.translateToString(true, 0, 64);
      if (!line?.trim()) return;
      if (message[text.length] === ' ') text += ' ';
      text += line.trimStart();
    }
  }

  function attach(term, controls, available, open) {
    const button = document.createElement('button');
    button.className = 'pane-mode find-chart';
    button.hidden = true;
    button.textContent = 'Find chart';
    button.title = 'Find a saved visualization in this workspace';
    button.onclick = () => { if (available()) open(); };
    controls.prepend(button);

    // Only inspect repainted rows and possible wrap starts. Once visible,
    // keep the shortcut until the message leaves the viewport.
    term.onRender(({start, end}) => {
      const buffer = term.buffer.active;
      let found = false;
      if (available()) {
        const from = button.hidden ? Math.max(0, start - maxRows + 1) : 0;
        const to = button.hidden ? end : term.rows - 1;
        for (let row = from; row <= to; row++) {
          if (match(buffer, buffer.viewportY + row)) { found = true; break; }
        }
      }
      button.toggleAttribute('hidden', !found);
    });
    term.registerLinkProvider({
      provideLinks(y, done) {
        if (!available() || term.modes.mouseTrackingMode !== 'none') return done(undefined);
        for (let row = y - 1; row >= Math.max(0, y - maxRows); row--) {
          const range = match(term.buffer.active, row);
          if (range && range.end.y >= y) return done([{
            text: message, range,
            activate(event) {
              // Preserve drag selection, right-click and TUI mouse gestures.
              if (event.button === 0 && !term.hasSelection() && term.modes.mouseTrackingMode === 'none') button.click();
            },
          }]);
        }
        done(undefined);
      },
    });
  }

  const api = {attach, match};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TermVisualization = api;
})(typeof window === 'undefined' ? globalThis : window);
