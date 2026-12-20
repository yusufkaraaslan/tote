// Viewer preferences stay on this desktop even when the active host changes.
const terminalTextSize = () => Number($('#set-terminal-size').value);

function setupTextSizes() {
  function preference(name, sizes, initial, unit, apply) {
    const select = $('#set-' + name + '-size');
    const key = 'tote.' + name + 'TextSize';
    for (const size of sizes) {
      select.add(new Option(size + unit + (size === initial ? ' (default)' : ''), size));
    }
    function update(value) {
      const size = sizes.includes(Number(value)) ? Number(value) : initial;
      select.value = size;
      apply(size);
    }
    let saved;
    try { saved = localStorage.getItem(key); } catch {}
    update(saved);
    select.onchange = () => {
      update(select.value);
      try { localStorage.setItem(key, select.value); }
      catch { toast('Text size will only apply to this window.', 'error'); }
    };
    addEventListener('storage', e => { if (e.key === key) update(e.newValue); });
  }

  preference('document', [80, 90, 100, 110, 125, 150, 175, 200], 100, '%', size => {
    document.documentElement.style.setProperty('--document-scale', size / 100);
  });
  preference('terminal', [10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 28, 32], 13, ' px', size => {
    document.documentElement.style.setProperty('--terminal-size', size + 'px');
    for (const slice of [state, ...state.slices.values()]) {
      for (const {term} of slice.terms.values()) term.options.fontSize = size;
    }
    // Only the existing size controller can resize a shared session.
    requestAnimationFrame(refitTerms);
  });
}

const documentZoomSteps = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500];

function addDocumentZoom(pane, st) {
  const pdf = st.kind === 'pdf';
  const group = document.createElement('span');
  group.className = 'doc-zoom';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Document zoom');
  pane.ctrls.append(group);
  function button(action, label, description, shortcut) {
    const b = document.createElement('button');
    b.dataset.zoom = action;
    b.textContent = label;
    b.title = description + ' (' + PANE_KEY + shortcut + ')';
    b.setAttribute('aria-label', description);
    b.onclick = () => change(action);
    group.append(b);
    return b;
  }
  const out = button('out', '−', 'Zoom out', '−');
  const reset = button('reset', 'Fit', pdf ? 'Fit PDF to width' : 'Reset document zoom', '0');
  const plus = button('in', '+', 'Zoom in', '+');

  // Keep magnification on the open buffer, never in a shared layout.
  st.zoom ??= 100;
  function display() {
    pane.body.style.setProperty('--doc-zoom', st.zoom / 100);
    if (pdf) return;
    reset.textContent = st.zoom + '%';
    reset.setAttribute('aria-label', 'Reset document zoom, currently ' + st.zoom + '%');
    out.disabled = st.zoom === documentZoomSteps[0];
    plus.disabled = st.zoom === documentZoomSteps.at(-1);
  }
  display();

  async function change(action) {
    const guest = pane.body.querySelector('webview');
    if (pdf) {
      try {
        if (guest && await tote.pdfZoom(guest.getWebContentsId(), action)) return;
      } catch {}
      if (group.isConnected) toast('PDF zoom unavailable. Try the controls in the PDF toolbar.', 'error');
      return;
    }
    const i = documentZoomSteps.indexOf(st.zoom);
    const next = action === 'reset' ? 100 : documentZoomSteps[i + (action === 'in' ? 1 : -1)];
    if (!next || next === st.zoom) return;
    const scroller = pane.body.querySelector('.doc-image, .doc-src, .doc-view');
    const center = scroller?.classList.contains('doc-image') ? 0.5 : 0;
    const x = scroller && (scroller.scrollLeft + center * scroller.clientWidth) / scroller.scrollWidth;
    const y = scroller && (scroller.scrollTop + center * scroller.clientHeight) / scroller.scrollHeight;
    st.zoom = next;
    display();
    if (scroller) scroller.scrollTo(x * scroller.scrollWidth - center * scroller.clientWidth,
      y * scroller.scrollHeight - center * scroller.clientHeight);
    if (guest) {
      try { guest.setZoomFactor(next / 100); } catch {} // Also applied on dom-ready.
    }
  }
}

function documentZoomKey(e) {
  if (!(IS_MAC ? e.metaKey : e.ctrlKey) || e.altKey || e.isComposing || e.defaultPrevented) return false;
  const action = e.key === '+' || e.key === '=' ? 'in' : e.key === '-' ? 'out' : e.key === '0' ? 'reset' : null;
  if (!action || document.querySelector('.modal:not(.hidden), #context-menu:not(.hidden)')) return false;
  const target = e.target === window ? document.activeElement : e.target;
  if (target !== document.body && !target.closest?.('.pane:has(.doc-zoom)')) return false;
  const doc = focusedDoc();
  const controls = target.closest?.('.pane')?.querySelector('.doc-zoom') || (doc && docPane(doc.id)?.ctrls);
  const button = controls?.querySelector('[data-zoom="' + action + '"]');
  if (!button) return false;
  e.preventDefault();
  button.click();
  return true;
}
