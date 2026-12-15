// Ask each desktop viewer before closing any of them. Provider popups and
// background hosts are deliberately outside this set. The main process sees
// consent tokens, never the contents of the editor buffers.
const { randomUUID } = require('node:crypto');

function createCloseGuard({quit, blocked, timeout = 15000, onClosed=()=>{}, onRelease=()=>{}}) {
  const ready = new Map(), windows = new Map();
  let active;
  function release() {
    const op = active;
    if (!op) return;
    active = null;
    clearTimeout(op.timer);
    onRelease();
    for (const win of op.viewers) if (!win.isDestroyed())
      win.webContents.send('viewer:prepareClose', {token:op.token, release:true});
  }
  function ask() {
    const op = active;
    clearTimeout(op.timer);
    if (op.index === op.viewers.length) {
      if (op.all && [...ready.values()].some(win => !op.viewers.includes(win))) return release();
      op.approved = true;
      if (op.all) quit();
      else op.viewers[0].close();
      // A provider can still cancel its own unload.
      if (active === op) op.timer = setTimeout(release, timeout);
      return;
    }
    const win = op.viewers[op.index];
    if (win.isDestroyed() || win.webContents.isCrashed()) return release();
    op.timer = setTimeout(release, timeout);
    win.webContents.send('viewer:prepareClose', {token:op.token, all:op.all});
  }
  function intercept(event, win) {
    const viewers = win ? [win] : [...ready.values()];
    if (!viewers.length || (active?.approved && (win ? active.viewers.includes(win) : active.all))) return;
    event.preventDefault();
    if (blocked() || active) return;
    active = {token:randomUUID(), index:0, all:!win, viewers};
    ask();
  }
  function register(win) {
    const wc = win.webContents, id = wc.id;
    windows.set(id, win);
    win.on('close', e => { if (ready.has(id)) intercept(e, win); });
    const forget = () => {
      ready.delete(id);
      if (active?.viewers.includes(win) && !active.approved) release();
    };
    wc.on('render-process-gone', forget);
    wc.on('did-start-navigation', e => { if (e.isMainFrame && !e.isSameDocument) forget(); });
    win.on('closed', () => {
      onClosed(id,!!active?.approved && active.viewers.includes(win),!!(active?.approved && active.all));
      forget();
      windows.delete(id);
      if (active?.approved && active.viewers.every(w => w === win || w.isDestroyed())) {
        clearTimeout(active.timer);
        active = null;
      }
    });
  }
  function reply(event, token, answer) {
    const win = windows.get(event.sender.id);
    if (!win || event.senderFrame !== event.sender.mainFrame) return;
    if (token === null && answer === 'ready') { ready.set(event.sender.id, win); return; }
    if (!active || active.approved || active.token !== token || win !== active.viewers[active.index]) return;
    if (answer === 'review') {
      clearTimeout(active.timer);
      active.timer = setTimeout(release, 5 * 60 * 1000);
      if (win.isMinimized()) win.restore();
      win.show(); win.focus();
      return;
    }
    if (answer !== true) return release();
    active.index++;
    ask();
  }
  return {register, reply, beforeQuit:event => intercept(event, null), busy:() => !!active};
}
module.exports = { createCloseGuard };
