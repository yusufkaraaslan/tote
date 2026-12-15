// A recovery copy is scoped to this viewer's local profile even if the
// document lives on another computer. It is never stored in views.json.
(() => {
  if (!tote.documentDrafts) return;
  const toggle = $('#set-recovery'), indicator = $('#recovery-alert');
  const status = $('#recovery-status'), list = $('#recovery-list'), records = new Map();
  let stateInfo, sequence = 0, warning = '';
  const request = params=>tote.documentDrafts({...params,epoch:stateInfo?.epoch});
  function error(error) {
    const text = (error?.message || '').replace(/^Error invoking remote method '[^']+': Error: /,'') || 'Document recovery unavailable.';
    if (text!==warning) toast(text,'error');
    warning = text;
    status.textContent = warning;
    indicator.hidden = false;
    indicator.textContent = 'Check recovery';
  }
  function button(name,action) {
    const b = document.createElement('button');
    b.textContent = name;
    b.onclick = async()=>{
      b.disabled = true;
      try { await action(); } catch(e) { error(e); }
      finally { b.disabled = false; }
    };
    return b;
  }
  function show() {
    if ($('#settings-modal').classList.contains('hidden')) $('#btn-settings').click();
    showSettingsSection('recovery');
  }
  indicator.onclick = show;
  function display(info) {
    if (!info || !Array.isArray(info.recovered)) return;
    const prior = stateInfo;
    stateInfo = info;
    toggle.checked = info.enabled;
    const count = info.recovered.length;
    indicator.hidden = !count && !warning;
    indicator.textContent = warning ? 'Check recovery' : count+' recovered';
    status.textContent = warning || (!info.enabled ? 'Recovery is off. Unsaved edits stay in memory.' :
      info.active+' protected in open windows · '+count+' to review');
    list.replaceChildren();
    for (const meta of info.recovered) {
      const row = document.createElement('div');
      row.className = 'set-row';
      const heading = document.createElement('div');
      heading.className = 'grow';
      heading.textContent = 'Document from '+new Date(meta.at).toLocaleString();
      row.append(heading,button('Review',()=>review(meta)),button('Discard',()=>discard(meta)));
      list.append(row);
    }
    if (prior?.epoch!==info.epoch) {
      for (const record of records.values()) clearTimeout(record.timer);
      records.clear();
      if (info.enabled) {
        for (const [key,slice] of [[state.deviceKey,state],...state.slices])
          for (const [id,st] of slice.docs) {
            const wsId = Object.keys(slice.views).find(w=>slice.views[w]?.docs?.some(d=>d.id===id));
            if (wsId && st.savedText!=null && st.text!==st.savedText) edit(id,st,key,wsId);
          }
      }
    }
  }
  async function refresh() {
    const serial = ++sequence;
    try {
      const info = await request({op:'status'});
      if (serial===sequence) display(info);
    } catch(e) {error(e);}
  }
  toggle.onchange = async()=>{
    const enabling = toggle.checked;
    toggle.disabled = true;
    toggle.checked = !enabling;
    try {
      if (!enabling && await decide({title:'Turn off document recovery?',
        message:'This removes all protected document copies on this computer, including copies in other windows. Editors stay open.',
        choices:[['remove','Turn off and delete','danger']]})!=='remove') return;
      const info = await request({op:enabling?'enable':'disable'});
      warning = '';
      display(info);
    } catch(e) { error(e); }
    finally {toggle.disabled = false;}
  };
  $('#recovery-refresh').onclick = () => {
    warning = '';
    refresh();
    for (const [st,record] of records) if (record.failed) persist(st,record);
  };
  async function discard(meta) {
    const action = await decide({title:'Discard this protected copy?',message:'This leaves the saved document unchanged.',
      choices:[['discard','Discard permanently','danger']]});
    if (action==='discard') { const info = await request({op:'discard',...meta}); warning = ''; display(info); }
  }
  function bind(id,key,wsId,st,draftId=crypto.randomUUID()) {
    const slice = sliceFor(key);
    const workspace = slice?.workspaces.list.find(w=>w.id===wsId)?.name || wsId;
    const computer = key ? window.AgentCenter?.data.devices.find(d=>d.key===key)?.name || 'Remote computer' : 'This computer';
    const record = {id:draftId,identity:{id:draftId,docId:id,key,workspace,computer,wsId,path:st.path}};
    records.set(st,record);
    return record;
  }
  function persist(st,record) {
    clearTimeout(record.timer);
    record.since = null;
    if (!stateInfo?.enabled || records.get(st)!==record) return;
    if (st.savedText===st.text) return forget(st);
    const value = {...record.identity,text:st.text,base:st.base};
    record.started = true;
    record.pending = request({op:'put',id:record.id,value}).then(next=>{
      if (records.get(st)===record && next?.epoch===stateInfo?.epoch) {
        record.failed = false;
        if (![...records.values()].some(r=>r.failed)) warning = '';
        display(next);
      }
    },e=>{
      if (records.get(st)===record) {record.failed = true;error(e);}
    });
    return record.pending;
  }
  function edit(id,st,key=state.deviceKey,wsId=state.workspaces.active) {
    if (!stateInfo?.enabled) return;
    if (st.savedText===st.text) return forget(st);
    const record = records.get(st) || bind(id,key,wsId,st);
    clearTimeout(record.timer);
    // Long uninterrupted typing should still reach protected storage.
    record.since ??= Date.now();
    record.timer = setTimeout(()=>persist(st,record),Math.max(0,Math.min(300,record.since+2000-Date.now())));
  }
  function forget(st) {
    const record = records.get(st);
    if (!record) return;
    clearTimeout(record.timer);
    records.delete(st);
    if (record.started) return request({op:'saved',id:record.id}).then(info=>{
      if (info?.epoch===stateInfo?.epoch) display(info);
    },error);
  }
  function saved(st) {
    if (st.savedText===st.text) return forget(st);
    const record = records.get(st);
    if (record) return persist(st,record);
  }
  async function review(meta) {
    const draft = await request({op:'read',...meta});
    const {key,wsId,path,base} = draft;
    const current = ()=>state.deviceKey===key && !state.deviceDown && state.workspaces.active===wsId;
    const where = draft.workspace+' · '+draft.computer;
    const original = 'Open the original computer and workspace to compare this file. You can also save the recovered text to a new local file.';
    let reason = original, disk, missing = false;
    if (current()) {
      try {disk = await tote.readDoc(path,key);}
      catch (e) {missing = /ENOENT|no such file/i.test(e.message);}
      if (missing) reason = 'The original file is missing. Save a separate copy or explicitly recreate it in the original folder.';
      else if (disk?.base?.target!==base.target) reason = 'The file is unavailable, the folder changed or the host cannot verify this document. Save a separate copy to keep the recovered text.';
      else if (disk.text===draft.text) reason = 'The saved file already contains this text. You can discard the recovery copy.';
      else if (disk.base.revision!==base.revision) reason = 'The saved file has changed. Restoring opens a draft for comparison. Saving over this version requires another decision.';
      else reason = 'Restore to an editor to continue working. The saved file stays unchanged.';
    }
    const content = document.createElement('div');
    content.className = 'doc-compare';
    for (const [name,text] of [['Recovered text',draft.text],['Saved file',disk?.base?.target===base.target ? disk.text : null]]) {
      if (typeof text!=='string') continue;
      const label = document.createElement('label'), field = document.createElement('textarea');
      label.textContent = name;
      field.value = text;
      field.readOnly = true;
      label.append(field);content.append(label);
    }
    const choices = [['copy','Save a copy…'],['discard','Discard…','danger']];
    if (!current()) choices.push(['navigate','Open workspace']);
    else if (missing) choices.push(['recreate','Recreate file','primary']);
    else if (disk?.base?.target===base.target && disk.text!==draft.text) choices.push(['restore','Restore in editor','primary']);
    const choice = await decide({title:path,message:where+'\n\n'+reason,choices,content,className:'compare-dialog recovery-compare'});
    if (choice==='discard') return discard(meta);
    if (choice==='copy') {
      if (await tote.saveDocCopy(path,draft.text)) toast('Saved a separate copy. Your protected copy is still available.','success');
      return;
    }
    if (choice==='navigate') {
      await window.AgentCenter.fresh();
      const device=window.AgentCenter.data.devices.find(d=>d.key===key && d.online && !d.data.readOnly);
      if (!device) throw Error('Reconnect to the original computer before restoring. The copy has been kept.');
      await window.AgentCenter.navigate(device,wsId);
      return review(meta);
    }
    if (choice==='cancel' || !current()) return;
    if (choice==='recreate') {
      const result = await tote.saveDoc({path,text:draft.text,base,recreate:true},key);
      if (!result.ok) throw Error('The file or folder changed. Check the original location. Your recovery copy was kept.');
      display(await request({op:'discard',...meta}));
      toast('File recreated.','success');
      return;
    }
    if (choice!=='restore') return;
    const matching = wsDocs().filter(d=>d.path===path);
    if (matching.some(d=>isDirty(d.id) || docState(d.id)?.saving))
      throw Error('Another draft is open for this file. Save it or open a separate copy before restoring.');
    const prior = matching.find(d=>d.id===draft.docId) || matching[0];
    const group = prior && groups().find(g=>T.leaves(g.tree).some(l=>l.kind==='doc' && l.ref===prior.id));
    if (group) switchGroup(group.id);
    await openDoc(path,{newPane:true});
    if (!current()) return;
    const leaf = T.findLeaf(tiles().tree,tiles().focus);
    const id = leaf?.kind==='doc' && leaf.ref;
    if (!id) throw Error('Could not open an editor. The copy has been kept.');
    await docPane(id)?.loading;
    const st = docState(id);
    const valid = ()=>current() && st && docState(id)===st && st.path===path && docOf(id)?.path===path && !isDirty(id) &&
      !st.saving && st.base?.target===base.target && st.base?.revision===disk.base.revision;
    if (!valid()) throw Error('The editor changed. Open the recovery copy to review it again.');
    const info = await request({op:'claim',...meta});
    if (!valid()) {
      await request({op:'release',...meta});
      throw Error('The editor changed. Your protected copy was kept.');
    }
    st.text = draft.text;
    st.checkTicket = null;
    bind(id,key,wsId,st,meta.id).started = true;
    display(info);
    docOf(id).mode = 'src';
    if (disk.base.revision!==base.revision) {
      // Preserve the original baseline. A watcher must not be able to
      // clear the warning for an explicitly recovered stale draft.
      st.base = base;
      st.savedText = disk.text;
      st.recoveredFrom = base.revision;
      st.conflict = {file:disk,reason:'changed'};
    }
    renderDocBody(id);
    saveViews();
    $('#btn-settings-close').click();
    focusPane(leaf.id);
    toast('Recovered unsaved edits. Check the document before saving.','success');
  }
  window.DocumentRecovery = {edit,forget,saved,refresh};
  tote.onDocumentDrafts?.(refresh);
  viewerReady.then(refresh,()=>{});
  setInterval(()=>{ if (stateInfo?.enabled && (stateInfo.active || stateInfo.recovered.length)) refresh(); },60000);
})();
