// Isolated, sandboxed provider guest. Expose nothing to page scripts. A normal
// popup has no reliable indication of which element (if any) was clicked.
const { ipcRenderer } = require('electron');
function clickedPath(event, anchor) {
  if (anchor) return anchor.protocol === 'file:' ? {name:anchor.href} : null;
  const target = event.target;
  if (!(target instanceof Element) || event.detail !== 1 || !window.getSelection()?.isCollapsed || target.isContentEditable ||
      target.closest('input,textarea,button,select,[role="button"],[role="link"]')) return;
  const caret = document.caretPositionFromPoint(event.clientX,event.clientY);
  const node = caret?.offsetNode;
  if (node?.nodeType !== Node.TEXT_NODE || !target.contains(node)) return;
  const text = node.data;
  if (text.length > 8192 || !/[./\\]/.test(text)) return;
  // A caret can snap to the nearest word even on an empty part of the row.
  const range = document.createRange();
  range.setStart(node,Math.max(0,caret.offset-1));
  range.setEnd(node,Math.min(text.length,caret.offset+1));
  if (![...range.getClientRects()].some(r => event.clientX >= r.left && event.clientX <= r.right &&
      event.clientY >= r.top && event.clientY <= r.bottom)) return;
  if (target.closest('code:not(pre code)') && !text.includes('\n')) return {name:text};
  // Pass just the clicked token for ordinary prose, or the quoted path
  // when it spans words. Leave unrelated chat text in the guest.
  const pattern = /`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|[^\s`"']+/g;
  for (const match of text.matchAll(pattern)) {
    if (caret.offset < match.index || caret.offset > match.index + match[0].length) continue;
    if (/[./\\]/.test(match[0])) return {text:match[0],offset:caret.offset-match.index};
  }
}

if (process.isMainFrame) {
  window.addEventListener('click', event => {
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0 ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const a = event.composedPath().find(node => node instanceof HTMLAnchorElement);
    if (!a || a.protocol === 'file:') {
      const mention = clickedPath(event,a);
      if (mention && ipcRenderer.sendSync('provider:linkClick', mention) && a) event.preventDefault();
      return;
    }
    if (a.hasAttribute('download') || !/^https?:$/.test(a.protocol) ||
        a.origin === location.origin || (a.target && !/^_(self|blank)$/i.test(a.target))) return;
    // Decide before Chromium follows the link. The reply only checks local
    // policy, never waits for the browser or a network request.
    if (ipcRenderer.sendSync('provider:linkClick', a.href)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
}
