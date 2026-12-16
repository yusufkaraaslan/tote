// These controls never write to the terminal directly. The existing composer
// owns exactly one send path, including when the full editor is visible.
export function createPhoneChrome({key, onInput}) {
  const $ = id => document.getElementById(id);
  let editorKey;
  const editor = $('message-editor'), tools = $('workspace-tools'), options = $('home-tools');
  const query = $('tool-query'), results = $('tool-actions');
  const sections = Array.from($('tool-sections').querySelectorAll('button'));
  const actions = Array.from(results.querySelectorAll('[data-tool]'));
  let section = 'work';

  function filterTools(resetScroll = false) {
    const words = query.value.toLowerCase().replace(/ı|i\u0307/g,'i').split(/[\s+]+/).filter(Boolean);
    // The app owns visibility (role, session, current pane). Filtering is an
    // additional restriction and can never unhide an unavailable action.
    for (const tab of sections) {
      tab.hidden = !actions.some(b => !b.hidden && b.dataset.tool === tab.dataset.section);
    }
    if (!sections.some(tab => !tab.hidden && tab.dataset.section === section)) section = 'work';
    for (const tab of sections) tab.setAttribute('aria-pressed', String(tab.dataset.section === section));
    $('tool-sections').hidden = !!words.length;
    results.dataset.section = words.length ? 'search' : section;
    $('tool-access').hidden = !!words.length || section !== 'terminal' || !$('tool-access').textContent;
    $('clear-tool-query').hidden = !query.value;
    let count = 0;
    for (const b of actions) {
      const haystack = [b.textContent, b.dataset.tool, b.dataset.terms].join(' ').toLowerCase();
      const matches = words.length ? words.every(word => haystack.includes(word)) : b.dataset.tool === section;
      b.classList.toggle('filtered', !matches);
      if (!b.hidden && matches) count++;
    }
    $('no-tools').hidden = !!count;
    if (resetScroll) results.scrollTop = 0;
  }
  for (const tab of sections) tab.onclick = () => {
    section = tab.dataset.section;
    filterTools(true);
  };
  query.oninput = () => filterTools(true);
  $('clear-tool-query').onclick = () => {
    query.value = '';
    filterTools(true);
    query.focus();
  };
  function closeTools() {
    if (tools.open) tools.close();
    query.value = '';
    tools.hidden = true;
    $('more').setAttribute('aria-expanded','false');
  }
  function dismiss() {
    closeTools();
    options.close();
    editor.close();
  }
  $('more').onclick = () => {
    section = 'work';
    filterTools();
    tools.hidden = false;
    tools.showModal();
    results.scrollTop = 0;
    $('more').setAttribute('aria-expanded','true');
    $('close-tools').focus();
  };
  tools.addEventListener('close', () => { if (!tools.open) closeTools(); });
  $('home-more').onclick = () => options.showModal();
  $('quick-files').onclick = () => $('files').click();
  for (const sheet of [tools,options]) {
    sheet.addEventListener('click', event => {
      const r = sheet.getBoundingClientRect();
      const action = event.target.closest(sheet === tools ? '[data-tool], #close-tools' : 'button');
      const outside = event.target === sheet && (event.clientY < r.top || event.clientY > r.bottom ||
        event.clientX < r.left || event.clientX > r.right);
      if (action || outside)
        sheet === tools ? closeTools() : options.close();
    }, true);
  }
  $('expand-draft').onclick = () => {
    editorKey = key();
    $('message-text').value = $('draft').value;
    editor.showModal();
    $('message-text').focus();
    const message = $('message-text'), draft = $('draft');
    message.setSelectionRange(draft.selectionStart,draft.selectionEnd);
    // WebView can focus a textarea scrolled to the first line even with
    // the insertion point at the end. Reveal it when the IME shrinks it.
    if (message.selectionStart === message.value.length) message.scrollTop = message.scrollHeight;
  };
  new ResizeObserver(() => {
    const message = $('message-text');
    if (editor.open && message.selectionStart === message.value.length) message.scrollTop = message.scrollHeight;
  }).observe($('message-text'));
  $('message-text').oninput = () => {
    if (editorKey !== key()) return editor.close();
    $('draft').value = $('message-text').value;
    onInput();
  };
  editor.onclose = () => {
    if (!editor.open) { $('message-text').value = ''; editorKey = null; }
  };
  $('editor-done').onclick = () => editor.close();
  $('editor-send').onclick = () => {
    if ($('send').disabled || key() !== editorKey || !editor.open) return;
    editor.close();
    $('composer').requestSubmit();
  };
  // Notices belong above the actual input area, including a tall draft and
  // the optional key row. The Android keyboard changes this geometry live.
  const notice = $('notice');
  new ResizeObserver(() => {
    const stage = $('stage').getBoundingClientRect();
    notice.style.bottom = stage.height ? Math.max(8, innerHeight - stage.bottom + 6)+'px' : '';
  }).observe($('stage'));

  function render({title, group, workspace, computer, kind, observing, ready, access, attention, request}) {
    const label = [title,workspace,group !== title && group,computer].filter(Boolean).join(' · ');
    const terminal = kind === 'term';
    $('workspace').dataset.kind = kind || '';
    $('workspace').dataset.observing = String(observing);
    const pending = terminal && !observing && attention;
    const state = pending ? (attention.sentAt ? 'Awaiting agent' : request) : terminal ? access?.split(' · ')[0] : '';
    $('workspace').toggleAttribute('data-request', !!pending);
    if ($('session-heading').textContent !== label) $('session-heading').textContent = label || 'Workspace';
    $('context').setAttribute('aria-description', [group !== title && group,access,pending && request,'Open navigation'].filter(Boolean).join('. '));
    $('space-label').textContent = terminal ? [title,workspace].filter(Boolean).join(' · ') : workspace;
    const detail = [state,computer].filter(Boolean).join(' · ');
    if ($('device-label').textContent !== detail) $('device-label').textContent = detail;
    $('send').setAttribute('aria-label', 'Send to ' + label);
    $('quick-files').disabled = !ready;
    $('quick-files').hidden = kind === 'files';
    $('more').classList.toggle('has-notice', !$('version-notice').hidden);
    $('tools-detail').textContent = label;
    $('tool-access').textContent = terminal ? access : '';
    if (tools.open) filterTools();
    $('expand-draft').hidden = !terminal || !$('draft').value;
    $('editor-send').disabled = $('send').disabled;
    $('editor-target').textContent = label;
    $('editor-send').setAttribute('aria-label','Send to ' + label);
    if (editor.open && key() !== editorKey) editor.close();
  }
  function back() {
    if (editor.open) editor.close();
    else if (options.open) options.close();
    else if (tools.open) closeTools();
    else return false;
    return true;
  }
  return {render, back, dismiss};
}
