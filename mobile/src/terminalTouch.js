import TermReports from '../../src/renderer/termreports.js';

// The grid has two viewports. The browser pans the part of the screen that
// doesn't fit on the phone. Earlier terminal rows live in xterm's scrollback.
export function attachTerminalTouch(scroller, term, {paneEpoch, canSend, focusDraft, sendWheel}) {
  // The grid is an output surface. Never pass xterm keyboard, IME, paste or
  // mouse clicks through to the host. disableStdin would also disable the
  // wheel reports needed to scroll a full-screen program.
  term.textarea.disabled = true;
  term.textarea.tabIndex = -1;
  term.attachCustomKeyEventHandler(() => false);
  let gesture, wheel = false;
  term.onData(data => {
    if (wheel && !TermReports.isTermReport(data) && /^\x1b\[<6[45];\d+;\d+M$/.test(data)) sendWheel(data);
  });
  term.onBinary(data => {
    // Legacy wheel reports have single-byte coordinates. Keep them ASCII
    // because the host receives a text frame.
    if (wheel && data.length === 6 && data.startsWith('\x1b[M') && [96,97].includes(data.charCodeAt(3))) {
      const coords = String.fromCharCode(Math.min(127,data.charCodeAt(4)), Math.min(127,data.charCodeAt(5)));
      sendWheel(data.slice(0,4) + coords);
    }
  });

  // Click handles both a tap and an accessibility activation. Keep text
  // selection, long presses, and gestures spanning a pane change local.
  let press;
  scroller.addEventListener('pointerdown', event => {
    press = {epoch:paneEpoch(), at:event.timeStamp, x:event.clientX, y:event.clientY};
  });
  scroller.addEventListener('pointercancel', () => { press = null; });
  scroller.addEventListener('click', event => {
    if (event.detail && (!press || press.epoch !== paneEpoch() || event.timeStamp - press.at > 500 ||
        Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10)) return;
    if (!canSend() || !window.getSelection()?.isCollapsed ||
        (!scroller.classList.contains('reading') && term.hasSelection())) return;
    focusDraft();
  });
  scroller.addEventListener('touchstart', event => {
    const touch = event.touches[0];
    gesture = event.touches.length === 1 ? {
      epoch: paneEpoch(), buffer: term.buffer.active.type, wrapped: scroller.classList.contains('reading'),
      x: touch.clientX, y: touch.clientY, remainder: 0, scrolling: false,
    } : null;
  }, {passive:true});
  scroller.addEventListener('touchmove', event => {
    if (!gesture || event.touches.length !== 1 || !event.cancelable ||
        gesture.epoch !== paneEpoch() || gesture.buffer !== term.buffer.active.type ||
        gesture.wrapped !== scroller.classList.contains('reading')) {
      gesture = null;
      return;
    }
    const touch = event.touches[0];
    let dy = gesture.y - touch.clientY;
    const buffer = term.buffer.active;
    const appScroll = buffer.type === 'alternate' && canSend() &&
      ['vt200','drag','any'].includes(term.modes.mouseTrackingMode);
    if (!gesture.scrolling) {
      if (Math.abs(touch.clientX - gesture.x) > Math.abs(dy)) { gesture = null; return; }
      const canPan = dy < 0 ? scroller.scrollTop > 1 :
        scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 1;
      // Native panning is enough unless the swipe needs xterm's scrollback
      // or has reached the edge of a program that handles wheel input.
      if ((gesture.wrapped || !buffer.baseY) && (canPan || !appScroll)) { gesture = null; return; }
    }
    event.preventDefault();
    gesture.scrolling = true;
    gesture.y = touch.clientY;
    if (!gesture.wrapped && dy < 0 && scroller.scrollTop > 0) {
      const before = scroller.scrollTop;
      scroller.scrollTop += dy;
      dy -= scroller.scrollTop - before;
    }
    const screen = term.element.querySelector('.xterm-screen');
    const rect = screen.getBoundingClientRect(), rowHeight = rect.height / term.rows;
    if (!rowHeight) return;
    dy += gesture.remainder;
    const lines = Math.trunc(dy / rowHeight);
    gesture.remainder = dy - lines * rowHeight;
    if (!lines) return;
    if (appScroll) {
      // Wrapped text has different line breaks. Target the middle of the
      // program's screen there, and the touched cell in the original grid.
      wheel = true;
      try {
        screen.dispatchEvent(new WheelEvent('wheel', {bubbles:true,cancelable:true,
          deltaMode:WheelEvent.DOM_DELTA_LINE, deltaY:lines,
          clientX:gesture.wrapped ? rect.left + rect.width / 2 : touch.clientX,
          clientY:gesture.wrapped ? rect.top + rect.height / 2 : touch.clientY}));
      } finally { wheel = false; }
    } else if (!gesture.wrapped) {
      const rows = Math.max(-buffer.viewportY, Math.min(lines, buffer.baseY - buffer.viewportY));
      if (rows) term.scrollLines(rows);
      scroller.scrollTop += (lines - rows) * rowHeight;
    }
  }, {passive:false});
  for (const type of ['touchend','touchcancel']) {
    scroller.addEventListener(type, () => { gesture = null; }, {passive:true});
  }
}
