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
        result.push({key, wsId, id, name, buffer, text:buffer.text});
      }
    }
    return result;
  }
  const webDrafts = () => [...document.querySelectorAll('.remote-web input')].filter(input => input.value);
  const flush = () => Promise.all([...layoutSyncs.values()].map(sync => sync.flush()));
  const pending = () => [...layoutSyncs.values()].some(sync => sync.status().pending || sync.status().busy);
  const changed = () => drafts().length || webDrafts().length || pending();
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
    if (updateGuardToken || closeBusy || document.querySelector('dialog[open]')) {
      toast('Finish the current decision before closing.', 'error');
      return false;
    }
    await Promise.all(drafts().map(d => d.buffer.saving));
    await flush();
    if (request !== op) return false;
    if (!changed()) return true;
    tote.closeReply(op.token, 'review');
    const devices = await tote.devicesOpen().catch(() => []);
    const rows = drafts(), web = webDrafts(), layout = pending();
    if (request !== op) return false;
    const message = [];
    for (const row of rows) {
      const device = row.key ? devices.find(d => d.key === row.key)?.name || 'Offline computer' : 'This computer';
      message.push(device + ' · ' + row.name + ' / ' + row.buffer.path);
    }
    if (layout) message.push('Some pane layout changes have not synced.');
    if (web.length) message.push('There is unsent text in a shared web pane.');
    const choices = [['discard','Discard and close','danger']];
    if (rows.length && !web.length && !layout) choices.push(['save','Save and close','primary']);
    const action = await decide({title:all ? 'Save your work before quitting?' : 'Close with unsaved work?',
      message:message.join('\n') + '\n\nRunning terminals stay on their host.', choices, className:'close-review'});
    if (request !== op || action === 'cancel') return false;
    const now = drafts();
    if (now.some(d => d.buffer.saving || !rows.some(r => d.buffer === r.buffer && d.text === r.text)) ||
        (!layout && pending()) || webDrafts().some(input => !web.includes(input))) return false;
    if (action === 'discard') return true;
    for (const row of now) {
      if (request !== op || !(await navigate(row, devices)) || request !== op || row.buffer.text !== row.text ||
          !(await saveDoc(row.id))) {
        toast('The window stayed open. Review the unsaved document before closing.', 'error');
        return false;
      }
    }
    await flush();
    return !changed();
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
