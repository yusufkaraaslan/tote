// These controls never write to the terminal directly. The existing composer
// owns exactly one send path, including when the full editor is visible.
export function createPhoneChrome({key, onInput}) {
  const $ = id => document.getElementById(id);
  let editorKey;
  const editor = $('message-editor'), tools = $('workspace-tools'), options = $('home-tools');
  function closeTools() {
    if (tools.open) tools.close();
    tools.hidden = true;
    $('more').setAttribute('aria-expanded','false');
  }
  function dismiss() {
    closeTools();
    options.close();
    editor.close();
  }
  $('more').onclick = () => {
    tools.hidden = false;
    tools.showModal();
    $('more').setAttribute('aria-expanded','true');
    $('close-tools').focus();
  };
  tools.addEventListener('close', () => { if (!tools.open) closeTools(); });
  $('home-more').onclick = () => options.showModal();
  $('quick-files').onclick = () => $('files').click();
  for (const sheet of [tools,options]) {
    sheet.addEventListener('click', event => {
      const r = sheet.getBoundingClientRect();
      if (event.target.closest('button') || event.clientY < r.top || event.clientX < r.left || event.clientX > r.right)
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
    $('tools-detail').textContent = [label,access].filter(Boolean).join(' · ');
    $('close-terminal-menu').textContent = 'Close terminal…';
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
