// Shared desktop decisions. Native modal focus and Escape keep destructive
// choices out of the pane shortcuts. Closing the dialog always cancels.
function decide({title, message, choices = [], content, className = ''}) {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'decision ' + className;
    const heading = document.createElement('h2');
    heading.textContent = title;
    dialog.setAttribute('aria-label', title);
    const body = document.createElement('p');
    body.textContent = message;
    const actions = document.createElement('div');
    actions.className = 'decision-actions';
    for (const [id, label, style] of [['cancel', 'Cancel'], ...choices]) {
      const button = document.createElement('button');
      button.textContent = label;
      button.dataset.choice = id;
      button.className = style || '';
      button.onclick = () => dialog.close(id);
      actions.append(button);
    }
    dialog.append(heading, body);
    if (content) dialog.append(content);
    dialog.append(actions);
    document.body.append(dialog);
    dialog.onclose = () => { dialog.remove(); resolve(dialog.returnValue || 'cancel'); };
    dialog.showModal();
    actions.firstChild.focus();
  });
}

function workspaceHasEdits(wsId) {
  return (state.views[wsId]?.docs || []).some(d => isDirty(d.id) || docState(d.id)?.saving);
}

function guardFolderChange(ws) {
  if (!workspaceHasEdits(ws.id)) return true;
  toast('Save or close edited documents in “' + ws.name + '” first. Their folder must stay in place while you edit.', 'error');
  return false;
}

function noteConflict(id, file, reason = 'changed') {
  const st = docState(id);
  if (!st) return;
  st.conflict = {file, reason};
  const p = docPane(id);
  if (!p) return;
  hideStale(id);
  const bar = document.createElement('div');
  bar.className = 'doc-stale';
  bar.setAttribute('role', 'alert');
  const label = document.createElement('span');
  label.textContent = reason === 'target' ? 'Workspace folder changed' :
    reason === 'unsupported' ? 'Host needs a safe-save update' :
    reason === 'missing' ? 'File removed' : 'Changed on disk';
  const button = document.createElement('button');
  button.textContent = 'Review';
  button.onclick = () => reviewConflict(id);
  bar.append(label, button);
  p.body.prepend(bar);
  p.body.classList.add('has-stale');
}

async function reviewConflict(id) {
  const st = docState(id), doc = docOf(id), conflict = st?.conflict;
  if (!doc || !conflict || st.reviewing) return false;
  const {file,reason} = conflict;
  const text = st.text, key = state.deviceKey, wsId = state.workspaces.active;
  const valid = () => key === state.deviceKey && wsId === state.workspaces.active && docState(id) === st &&
    st.path === docOf(id)?.path && st.text === text && st.conflict === conflict;
  const compare = document.createElement('div');
  compare.className = 'doc-compare';
  for (const [label, value] of [['Your draft', text], ['On disk', file?.text]]) {
    if (typeof value !== 'string') continue;
    const column = document.createElement('label');
    column.textContent = label;
    const source = document.createElement('textarea');
    source.value = value;
    source.readOnly = true;
    column.append(source);
    compare.append(column);
  }
  const choices = [['copy', 'Save a copy…']];
  if (file && typeof file.text === 'string') choices.push(['reload', 'Discard draft and reload', 'danger']);
  if (reason === 'missing' && st.base) choices.push(['create', 'Recreate file', 'primary']);
  if (reason === 'changed' && file?.base?.target && file.base.target === st.base?.target && file.text != null)
    choices.push(['overwrite', 'Keep mine and save', 'primary']);
  const explanation = {
    changed: 'The file changed after you opened it. Compare both versions before replacing anything.',
    missing: 'This file is missing. Recreate it only if you want it back in the original folder.',
    target: 'This workspace now points elsewhere. Your draft cannot overwrite a different file.',
    unsupported: 'This computer’s background host cannot check file revisions yet. Save a separate copy and update the host after its sessions finish.',
  };
  st.reviewing = true;
  let action;
  try {
    action = await decide({title:doc.path, message:explanation[reason], choices, content:compare, className:'compare-dialog'});
  } finally { st.reviewing = false; }
  if (action === 'cancel') return false;
  if (!valid()) { toast('The document changed again. Review the latest versions.', 'error'); return false; }
  if (action === 'copy') {
    try {
      if (await tote.saveDocCopy(doc.path, text)) toast('Saved a separate copy. Your original draft is still open.', 'success');
    } catch (error) { toast(error.message, 'error'); }
    return false;
  }
  if (action === 'reload') {
    window.DocumentRecovery?.forget(st);
    state.docs.delete(id);
    await loadDoc(id);
    return false;
  }
  return saveDoc(id, {approved:conflict, recreate:action === 'create'});
}

// A write marks exactly one submitted version clean. The caller's device is
// bound before any await. A newer buffer, closed instance or new path wins.
async function saveDoc(id, {approved, recreate = false} = {}) {
  const doc = docOf(id), st = docState(id);
  if (!doc || !st || st.savedText == null || st.path !== doc.path) return false;
  if (st.saving) return st.saving;
  if (!st.base) noteConflict(id, null, 'unsupported');
  if (st.conflict && st.conflict !== approved) return reviewConflict(id);
  const base = approved?.file?.base || st.base;
  const text = st.text, path = st.path, key = state.deviceKey, wsId = state.workspaces.active;
  const current = () => state.deviceKey === key && state.workspaces.active === wsId &&
    state.docs.get(id) === st && docOf(id)?.path === path;
  st.checkTicket = null;
  st.saving = Promise.resolve().then(async () => {
    try {
      const result = await tote.saveDoc({path, text, base, recreate}, key);
      if (sliceFor(key)?.docs.get(id) !== st) return false;
      if (!result?.ok || !result.base) {
        if (current()) {
          const disk = await tote.readDoc(path, key).catch(() => null);
          if (current()) noteConflict(id, disk, result?.reason || 'changed');
        }
        toast('Save stopped because the file or workspace changed. Your draft is safe.', 'error');
        return false;
      }
      st.savedText = text;
      st.base = result.base;
      delete st.recoveredFrom;
      window.DocumentRecovery?.saved(st);
      st.conflict = null;
      const wasGone = st.gone;
      st.gone = false;
      if (current()) {
        updateDocHead(id);
        hideStale(id);
        if (wasGone) renderDocBody(id);
        else if (st.text === text && docHasModes(id) && doc.mode === 'src') setDocMode(id, 'view');
      }
      toast('Saved ' + path + (st.text === text ? '' : ' · newer edits still unsaved'), 'success');
      return st.text === text;
    } catch (error) {
      toast(error.message, 'error');
      return false;
    } finally {
      st.saving = null;
      if (st.checkAfterSave && current()) { st.checkAfterSave = false; recheckDocs(); }
    }
  });
  return st.saving;
}
