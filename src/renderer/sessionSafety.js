// Keep hidden terminals in the shared layout and attached to the same stream.
// This window alone filters its tiling projection, including keyboard order.
const hiddenSessions = new Set();
const sessionKey = (sid, device = state.deviceKey) => JSON.stringify([device, sid]);
function visibleTiles(tree) {
  const paths = new WeakMap(), hidden = [];
  function walk(node, path) {
    if (!node) return null;
    if (node.type === 'leaf') {
      if (node.kind === 'term' && hiddenSessions.has(sessionKey(node.ref))) {
        hidden.push(node);
        return null;
      }
      return node;
    }
    const a = walk(node.a, [...path,'a']), b = walk(node.b, [...path,'b']);
    if (!a || !b) return a || b;
    const branch = {...node, a, b};
    paths.set(branch, path);
    return branch;
  }
  const visible = walk(tree, []);
  return {tree:visible, hidden, path:steps => paths.get(steps.reduce((n,k) => n[k], visible))};
}

function showHiddenControl(hidden) {
  const button = $('#hidden-sessions');
  button.hidden = !hidden.length;
  button.textContent = 'Show ' + hidden.length + ' hidden';
  button.title = hidden.map(l => state.terms.get(l.ref)?.name || 'Terminal').join(', ');
  button.onclick = () => {
    for (const lf of hidden) hiddenSessions.delete(sessionKey(lf.ref));
    applyTiles();
    focusActivePaneContent({claim:false});
  };
}

function forgetTermPane(sid) {
  const t = state.terms.get(sid);
  if (t) {
    t.alive = false;
    if (t.measureFrame) cancelAnimationFrame(t.measureFrame);
    t.stream.dispose();
    t.term.dispose();
  }
  hiddenSessions.delete(sessionKey(sid));
  destroyPaneEl(paneKey({kind:'term', ref:sid}));
  state.terms.delete(sid);
  state.sessions.delete(sid);
}

function forgetSpacePanes(id) {
  for (const [sid,t] of state.terms) if (t.wsId === id) forgetTermPane(sid);
  for (const [tab,en] of state.tabs) if (en.wsId === id) {
    destroyPaneEl(paneKey({kind:'web',ref:tab}));
    destroyTabWebview(tab);
  }
  for (const doc of state.views[id]?.docs || []) {
    destroyPaneEl(paneKey({kind:'doc',ref:doc.id}));
    window.DocumentRecovery?.forget(docState(doc.id));
    state.docs.delete(doc.id);
  }
  delete state.views[id];
  delete state.activeTermByWs[id];
}

function describeStops(sessions) {
  const live = sessions.filter(s => s.alive);
  if (!live.length) return '';
  const labels = live.map(s => '• ' + (s.title || 'Terminal') +
    (s.viewers ? ' · ' + s.viewers + (s.viewers === 1 ? ' viewer' : ' viewers') : ''));
  return 'This stops ' + live.length + (live.length === 1 ? ' running terminal' : ' running terminals') +
    ' for everyone on every device. Unfinished work may be lost.\n' + labels.join('\n');
}

function termCloseBlocked(lf) {
  if (lf.kind !== 'term') return false;
  const t = state.terms.get(lf.ref);
  return t?.readOnly || t?.accessPending || (!t && sessionStorage.getItem('tote.observe.' + sessionKey(lf.ref)) === 'observe');
}

function removeLeafInstance(group, lf) {
  if (lf.kind === 'files' && group === tiles()) rememberFilesRatio(lf.id);
  group.tree = T.removeLeaf(group.tree, lf.id);
  if (group.zoom === lf.id) group.zoom = null;
  if (lf.kind === 'web') { destroyPaneEl(paneKey(lf)); closeTabInstance(lf.ref); }
  else if (lf.kind === 'term') forgetTermPane(lf.ref);
  else if (lf.kind === 'doc') { destroyPaneEl(paneKey(lf)); closeDocInstance(lf.ref); }
}

function finishClose() {
  applyTiles();
  renderGroupBar();
  focusActivePaneContent({claim:false});
  saveViews();
}

function closePane(leafId) {
  const group = tiles(), lf = T.findLeaf(group.tree, leafId);
  if (!lf) return;
  if (lf.kind === 'term' || (lf.kind === 'doc' && (isDirty(lf.ref) || docState(lf.ref)?.saving))) {
    return requestClose(group, lf);
  }
  removeLeafInstance(group, lf);
  finishClose();
}

function closeGroup(id) {
  const gs = groups();
  if (gs.length < 2) { toast('A space keeps at least one group.', 'error'); return; }
  const group = gs.find(g => g.id === id);
  if (group) return requestClose(group);
}

let closeBusy = false;
async function requestClose(group, leaf = null) {
  if (closeBusy) return;
  closeBusy = true;
  const key = state.deviceKey, ws = state.workspaces.active;
  const leaves = leaf ? [leaf] : T.leaves(group.tree);
  const terminals = leaves.filter(l => l.kind === 'term');
  const docs = leaves.filter(l => l.kind === 'doc');
  const signature = () => JSON.stringify([group, docs.map(l => [docOf(l.ref),docState(l.ref)?.text])]);
  const before = signature();
  function check() {
    if (key !== state.deviceKey || state.workspaces.active !== ws || !groups().includes(group) ||
        (leaf ? tiles() !== group : groups().length < 2) || signature() !== before)
      throw Error('The layout or a draft changed. Review the panes again.');
    if (docs.some(l => docState(l.ref)?.saving)) throw Error('Wait for the document to finish saving.');
    if (terminals.some(l => state.terms.get(l.ref)?.starting)) throw Error('Wait for the terminal to finish starting.');
  }
  try {
    check();
    const current = terminals.length ? await tote.ptyList(key) : [];
    check();
    const sessions = [];
    for (const lf of terminals) {
      const s = current.find(s => s.id === lf.ref);
      const t = state.terms.get(lf.ref);
      if (s && (s.wsId !== ws || (t?.runId && s.runId !== t.runId))) throw Error('This terminal changed. Refresh its session first.');
      if (s) sessions.push(s);
    }
    const live = sessions.filter(s => s.alive);
    const blocked = terminals.some(termCloseBlocked);
    const legacy = sessions.some(s => !s.runId);
    if (leaf?.kind === 'term' && (live.length || blocked)) {
      const choices = [['hide', 'Hide here', 'primary']];
      if (!blocked && !legacy) choices.push(['stop', 'Stop for everyone…', 'danger']);
      const detail = blocked ? 'Take control first if you want to stop this session.' :
        legacy ? 'Use the original host to stop this session. The host cannot verify stop requests yet.' :
        'Stopping ends this session on all devices.';
      const action = await decide({title:'Close ' + (state.terms.get(leaf.ref)?.name || 'terminal') + '?',
        message:'Hide keeps this session running and available to other viewers. ' + detail, choices});
      if (action === 'cancel') return;
      check();
      if (action === 'hide') {
        hiddenSessions.add(sessionKey(leaf.ref));
        applyTiles();
        focusActivePaneContent({claim:false});
        return;
      }
    }
    if (blocked) throw Error('Take control of read-only terminals before closing this group.');
    if (legacy && live.length) throw Error('This host cannot confirm a stop. End these sessions on the host first.');
    if ((!leaf && leaves.length) || live.length) {
      const scope = leaf ? '' : 'This closes all ' + leaves.length + ' panes in the shared layout. ';
      if (await decide({title:leaf ? 'Stop for everyone?' : 'Close group “' + group.name + '”?',
        message:scope + describeStops(sessions),
        choices:[['close', live.length ? 'Stop and close' : 'Close group', 'danger']]}) !== 'close') return;
    }
    const dirty = docs.filter(l => isDirty(l.ref));
    if (dirty.length && await decide({title:'Discard unsaved changes?',
      message:dirty.map(l => docOf(l.ref)?.path).join('\n') + '\nClose these panes only if you no longer need your edits.',
      choices:[['discard','Discard and close','danger']]}) !== 'discard') return;
    check();
    if (terminals.some(termCloseBlocked)) throw Error('Terminal access changed. Review your selection.');
    // No pane or process has been touched up to this point.
    if (sessions.length && !legacy) {
      const result = await tote.ptyStop(sessions.map(({id,runId,wsId,alive}) => ({id,runId,wsId,alive})), key);
      if (result?.stopped !== sessions.length) throw Error('Stop was not confirmed. Check the terminal before continuing.');
      check();
    }
    for (const lf of leaves) removeLeafInstance(group, lf);
    if (!leaf) {
      const gs = groups(), index = gs.indexOf(group), V = wsViews();
      gs.splice(index, 1);
      if (V.activeGroup === group.id) V.activeGroup = gs[Math.min(index, gs.length - 1)].id;
    }
    finishClose();
  } catch (error) {
    toast(error.message, 'error');
  } finally { closeBusy = false; }
}
