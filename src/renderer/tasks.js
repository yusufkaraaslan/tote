// Bind the shared task UI to a specific host on every operation.
(() => {
  const center = window.AgentCenter, model = window.ToteTasks;
  if (!center || !tote.opsTasks) return;
  let ui;
  function launch(initial) {
    if (ui?.dialog.open) return ui.launch(initial);
    const where = {key:state.deviceKey,wsId:state.workspaces.active};
    ui = window.ToteTaskBoard.show({
      model,search:window.ToteSearch,where,initial,
      load:async()=>{await center.fresh(); return center.data;},
      call:(key,req)=>tote.opsTasks(req,key),
      openAgent:row=>center.reveal(row),
      review:row=>center.review(row),
      terminalContext:agent=>{
        const t = state.terms.get(agent.id);
        if (state.deviceKey !== agent.device.key || t?.runId !== agent.runId) return '';
        return window.TermClipboard.tail(t.term.buffer.active);
      },
      copy:text=>tote.writeClipboardText(text),
    });
    ui.dialog.addEventListener('close',()=>center.refresh().catch(()=>{}),{once:true});
  }
  const open = task=>launch({task});
  function create(seed={}) {
    if (seed.context?.length > 24000) return toast('Select less than 24,000 characters for a task.','error');
    launch({create:seed});
  }
  function fromDiff({key,wsId,row,snippet}) {
    const source = snippet.scope+' · '+snippet.path;
    create({key,wsId,agent:row?.taskInput && row.alive ? row : null,source,context:source+'\n'+snippet.text});
  }
  function fromTerm(t,text) {
    create({key:t.deviceKey,wsId:t.wsId,agent:t.readOnly ? null : {runId:t.runId},
      source:t.name || 'Terminal',context:text || ''});
  }
  function termMenu(t,menu) {
    if (!t || t.readOnly || state.device?.readOnly) return;
    const selected = t.term.getSelection();
    menu.appendChild(ctxItem(selected ? 'New task from selection…' : 'New task…',()=>fromTerm(t,selected)));
  }
  function update(data) {
    const count = data.tasks.filter(t=>t.device.online && !model.closed(t)).length;
    const due = data.tasks.filter(t=>t.device.online && model.stage(t)==='queue' && t.dueAt).length;
    const label = $('#task-count');
    label.hidden = !count;
    label.textContent = count;
    label.classList.toggle('has-due',!!due);
    $('#btn-tasks').setAttribute('aria-label','Tasks · '+count+' open'+(due ? ' · '+due+' due' : ''));
    const summary = $('#inbox-task-status');
    const checks = data.tasks.filter(t=>t.device.online && ['check','review'].includes(model.stage(t))).length;
    summary.hidden = !count;
    summary.textContent = [count+' open '+(count===1?'task':'tasks'),due && due+' due',checks && checks+' to check'].filter(Boolean).join(' · ')+'  →';
  }
  $('#btn-tasks').onclick = $('#inbox-task-status').onclick = () => open();
  $('#inbox-task').onclick = () => create();
  document.addEventListener('contextmenu',event=>{
    if (!event.target.matches('textarea.doc-src') || state.device?.readOnly) return;
    const input = event.target, selected = input.value.slice(input.selectionStart,input.selectionEnd);
    if (!selected) return;
    const key = state.deviceKey, wsId = state.workspaces.active;
    const doc = wsDocs().find(d=>docPane(d.id)?.body.contains(input));
    if (!doc) return;
    const source = 'Editor selection · '+doc.path;
    event.preventDefault();
    const menu = $('#context-menu');
    menu.replaceChildren(ctxItem('Copy',()=>tote.writeClipboardText(selected)),ctxItem('New task from selection…',()=>{
      create({key,wsId,source,context:source+'\n'+selected});
    }));
    menu.classList.remove('hidden');
    menu.style.left = Math.max(8,Math.min(event.clientX,innerWidth-menu.offsetWidth-8))+'px';
    menu.style.top = Math.max(8,Math.min(event.clientY,innerHeight-menu.offsetHeight-8))+'px';
  });
  window.Tasks = {open,create,update,fromDiff,fromTerm,termMenu};
  update(center.data);
})();
