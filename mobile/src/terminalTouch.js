// The grid has two viewports. The browser pans the part of the screen that
// doesn't fit on the phone. Earlier terminal rows live in xterm's scrollback.
export function attachTerminalTouch(scroller, term, paneEpoch, canSend) {
  let gesture;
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
      screen.dispatchEvent(new WheelEvent('wheel', {bubbles:true,cancelable:true,
        deltaMode:WheelEvent.DOM_DELTA_LINE, deltaY:lines,
        clientX:gesture.wrapped ? rect.left + rect.width / 2 : touch.clientX,
        clientY:gesture.wrapped ? rect.top + rect.height / 2 : touch.clientY}));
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
