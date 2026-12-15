// This script runs after app.js. All saved work is checked in its original
// device and workspace. If any viewer cancels, every viewer stays open.
(() => {
  if (!tote.onPrepareClose) return;
  let request;
  function drafts() {
    const result = [];
    for (const [key, slice] of [[state.deviceKey, state], ...state.slices]) {
      for (const [id, buffer] of slice.docs) {
        if (!buffer.saving && (buffer.savedText == null || buffer.savedText === buffer.text)) continue;
        const wsId = Object.keys(slice.views).find(ws => slice.views[ws]?.docs?.some(doc => doc.id === id));
        const name = slice.workspaces.list.find(w => w.id === wsId)?.name || 'Removed workspace';
        const group = wsId && groupsOf(slice.views[wsId]).find(g=>T.leaves(g.tree).some(l=>l.kind==='doc' && l.ref===id));
        result.push({key, wsId, id, name, group:group?.name, buffer, text:buffer.text});
      }
    }
    return result;
  }
  const webDrafts = () => [...document.querySelectorAll('.remote-web input')].filter(input => input.value);
  const flush = () => Promise.all([...layoutSyncs.values()].map(sync => sync.flush()));
  const pending = () => [...layoutSyncs.values()].some(sync => sync.status().pending || sync.status().busy);
  const taskDraft = () => document.querySelector('.task-board[open][data-unsaved]');
  const busyTask = () => document.querySelector('.task-board[open][aria-busy]');
  const decision = () => document.querySelector('dialog[open]:not(.finder,.change-review,.task-board,.session-panel:not([aria-busy="true"]))');
  const changed = () => drafts().length || webDrafts().length || pending() || taskDraft() || busyTask();
  function documents(rows, devices, selectable) {
    const list = document.createElement('div');
    list.className = 'close-documents';
    for (const row of rows) {
      const device = row.key ? devices.find(d => d.key === row.key)?.name || 'Offline computer' : 'This computer';
      const label = document.createElement('label'), description = document.createElement('span');
      const path = document.createElement('strong'), location = document.createElement('small');
      path.textContent = row.buffer.path;
      location.textContent = [device, row.name, /^\d+$/.test(row.group) ? 'Group '+row.group : row.group].filter(Boolean).join(' · ');
      description.append(path,location);
      label.append(description);
      if (selectable) {
        row.choice = document.createElement('select');
        row.choice.append(new Option('Save','save'),new Option('Discard','discard'));
        label.append(row.choice);
      }
      list.append(label);
    }
    list.onchange = () => {
      const action = list.parentNode?.querySelector('[data-choice=save]');
      if (!action) return;
      const count = rows.filter(row=>row.choice?.value==='discard').length;
      action.className = count ? 'danger' : 'primary';
      action.textContent = !count ? 'Save and close' : count === rows.length ? 'Discard all and close'
        : 'Save ' + (rows.length-count) + ', discard ' + count + ' and close';
    };
    return list;
  }
  window.addEventListener('beforeunload', event => {
    if (!request?.approved && !updateGuardToken && changed()) {
      event.preventDefault();
      event.returnValue = false;
    }
  });
  async function navigate(row, devices) {
    const target = row.key ? devices.find(d => d.key === row.key) : null;
    if (row.key && !target?.up) return false;
    if (state.deviceKey !== row.key) await switchDevice(target);
    if (state.deviceKey !== row.key || !row.wsId || !state.workspaces.list.some(w => w.id === row.wsId)) return false;
    await switchWorkspace(row.wsId);
    if (row.wsId !== state.workspaces.active || docState(row.id) !== row.buffer) return false;
    const group = groups().find(g => T.leaves(g.tree).some(l => l.kind === 'doc' && l.ref === row.id));
    if (group) switchGroup(group.id);
    return true;
  }
  async function prepare(op, all) {
    if (updateGuardToken || closeBusy || decision() || busyTask()) {
      toast('Finish the current decision before closing.', 'error');
      return false;
    }
    await Promise.all(drafts().map(d => d.buffer.saving));
    await flush();
    if (request !== op || busyTask() || decision()) return false;
    if (!changed()) return true;
    tote.closeReply(op.token, 'review');
    const devices = await tote.devicesOpen().catch(() => []);
    const rows = drafts(), web = webDrafts(), layout = pending(), task = taskDraft();
    if (request !== op || busyTask() || decision()) return false;
    const canSave = rows.length && !web.length && !layout && !task;
    const select = canSave && rows.length > 1;
    const message = [];
    if (layout) message.push('Some pane layout changes have not synced.');
    if (web.length) message.push('There is unsent text in a shared web pane.');
    if (task) message.push('A task or workflow has unsaved changes. Cancel to return to the editor.');
    if (select) message.push('Choose what to save. Discarded edits will be lost when the window closes.');
    if (rows.length && !canSave) message.push('Cancel to save these documents before closing.');
    message.push('Running terminals stay on their host.');
    const choices = select ? [] : [['discard','Discard and close','danger']];
    if (canSave) choices.push(['save','Save and close','primary']);
    const action = await decide({title:all ? 'Save your work before quitting?' : 'Close with unsaved work?',
      message:message.join('\n'), choices, content:rows.length ? documents(rows,devices,select) : null, className:'close-review'});
    if (request !== op || action === 'cancel') return false;
    const now = drafts();
    if (now.some(d => d.buffer.saving || !rows.some(r => d.buffer === r.buffer && d.text === r.text)) ||
        (!layout && pending()) || webDrafts().some(input => !web.includes(input)) ||
        busyTask() || (taskDraft() && taskDraft() !== task)) return false;
    if (action === 'discard') return true;
    const discard = rows.filter(row=>row.choice?.value==='discard');
    const leaving = row => discard.some(d=>d.buffer===row.buffer && d.text===row.text && !row.buffer.saving);
    for (const row of now) {
      if (leaving(row)) continue;
      if (request !== op || !(await navigate(row, devices)) || request !== op || row.buffer.text !== row.text ||
          !(await saveDoc(row.id))) {
        toast('The window stayed open. Review the unsaved document before closing.', 'error');
        return false;
      }
    }
    await flush();
    return !webDrafts().length && !pending() && !taskDraft() && !busyTask() && drafts().every(leaving);
  }
  tote.onPrepareClose(async ({token, all, release}) => {
    if (release) {
      if (request?.token === token) {
        document.querySelector('dialog.close-review[open]')?.close('cancel');
        request.unlock?.();
        request.focus?.focus();
        request = null;
      }
      return;
    }
    const op = request = {token, focus:document.activeElement};
    let approved = false;
    try { approved = await prepare(op, all); }
    catch (error) { toast(error.message, 'error'); }
    if (request !== op) return;
    if (approved) { op.approved = true; op.unlock = window.ToteUpdateLock(document); }
    tote.closeReply(token, approved);
  });
  tote.closeReply(null, 'ready');
})();
