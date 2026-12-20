// Search open computers without sending private queries to their hosts. A
// destination always carries the device, workspace and pane identity.
(() => {
  const center = window.AgentCenter, search = window.ToteSearch;
  const notice = message => toast(message,'error');
  const close = () => { if (!$('#agent-inbox').hidden) center.close(false); };
  async function select(device,space,group,leaf,path) {
    await center.navigate(device,space.id);
    if (group) {
      const found = groups().find(g => g.id === group.id);
      const pane = leaf && T.leaves(found?.tree).find(l => l.id === leaf.id && l.kind === leaf.kind && l.ref === leaf.ref);
      if (!found || leaf && (!pane || path && docOf(leaf.ref)?.path !== path))
        throw Error('This pane changed. Try searching again.');
      switchGroup(group.id);
      if (pane) {
        if (found.zoom && found.zoom !== pane.id) { found.zoom = null; applyTiles(); }
        focusPane(pane.id,{focusContent:false});
        close();
        focusPaneContent(pane,{claim:false});
        return;
      }
    }
    close();
    focusActivePaneContent();
  }
  function jump(text) {
    const data = center.data, matches = search.query(text), items = [];
    const add = (kind,title,detail,run) => {
      if (matches(kind,title,detail)) items.push({kind,title,detail,run});
    };
    for (const row of data.rows) if (row.device.online) {
      add('Agent',row.displayTitle,[row.profileTitle !== row.title && row.profileTitle,row.workspace,row.device.name,row.label].filter(Boolean).join(' · '),() => center.reveal(row));
    }
    for (const task of data.tasks) if (task.device.online && window.Tasks)
      add('Task',task.title,[task.workspace,task.device.name,task.status].join(' · '),() => window.Tasks.open(task));
    for (const device of data.devices) {
      if (!device.online) continue;
      const slice = sliceFor(device.key);
      for (const space of device.data.spaces) {
        add('Space',space.name,device.name,() => select(device,space));
        const views = slice?.views[space.id];
        for (const group of groupsOf(views)) {
          if (!group.id) continue;
          const where = space.name+' · '+device.name;
          add('Group',group.name,where,() => select(device,space,group));
          for (const leaf of T.leaves(group.tree)) {
            if (leaf.kind === 'term') continue; // Indexed above, including unplaced phone sessions.
            const tab = views.tabs?.find(t => t.id === leaf.ref);
            const path = leaf.kind === 'doc' && views.docs?.find(d=>d.id===leaf.ref)?.path;
            const title = leaf.kind === 'files' ? 'File browser' : path || providerOf(tab?.providerId)?.name || tab?.providerId;
            if (title) add(path ? 'Document' : leaf.kind === 'files' ? 'Pane' : 'Web',title,group.name+' · '+where,() => select(device,space,group,leaf,path));
          }
        }
      }
    }
    add('Command','Open Inbox','Agent requests and activity',() => center.open());
    if (window.Tasks) add('Command','New task','Plan work and assign an agent',() => window.Tasks.create());
    if (!state.device?.readOnly) {
      if (!state.deviceDown && window.TeamTemplates)
        add('Command','Workspace templates','Save a layout or add a team',()=>{ close(); TeamTemplates.open(); });
      add('Command','Review changes','Saved workspace files and Git diffs',() => center.review());
      add('Command','Search files','Find a path or text',() => show('files'));
      add('Command','Find visualization','Open a saved HTML chart from Codex',() => show('visualization'));
      add('Command','New terminal','Start an agent or a shell',() => { close(); $('#btn-new-term').click(); });
      add('Command','Toggle files','Browse workspace files',() => { close(); $('#btn-files').click(); });
    }
    add('Command','Settings','Preferences and devices',() => $('#btn-settings').click());
    if (text.trim()) {
      const q = search.fold(text.trim());
      const rank = item => search.fold(item.title) === q ? 0 : search.fold(item.title).startsWith(q) ? 1 : 2;
      items.sort((a,b) => rank(a)-rank(b));
    }
    const note = (data.offline.length ? data.offline.length + ' offline · ' : '') +
      (items.length ? '↑ ↓ to navigate · Enter to open' : 'Try a different name or check the connection.');
    return {items,note};
  }
  async function revealFile(item,check) {
    check();
    if (item.kind === 'binary') {
      if (await decide({title:'No inline preview for this file',message:item.path,
        choices:[['copy','Copy relative path','primary']]}) === 'copy') await tote.writeClipboardText(item.path);
      return;
    }
    close();
    await openDoc(item.path,{newPane:true});
    if (!item.line) return;
    check();
    const leaf = T.findLeaf(tiles().tree,tiles().focus);
    const doc = leaf?.kind === 'doc' && docOf(leaf.ref);
    if (!doc || doc.path !== item.path) return;
    const pane = docPane(doc.id);
    await pane?.loading;
    check();
    if (focusedDoc()?.id !== doc.id || doc.path !== item.path) return;
    setDocMode(doc.id,'src');
    const field = pane?.body.querySelector('.doc-src');
    if (!field) return;
    const lines = field.value.split('\n'), index = item.line - 1;
    if (!lines[index]?.trim().startsWith(item.excerpt)) return toast('The matching line has changed since this search.');
    const start = lines.slice(0,index).reduce((n,l) => n + l.length + 1,0);
    field.focus();
    field.setSelectionRange(start,start+lines[index].length);
    field.scrollTop = Math.max(0,index * parseFloat(getComputedStyle(field).lineHeight) - field.clientHeight/3);
  }
  function focusedTerm() {
    const group = tiles(), leaf = T.findLeaf(group.tree,group.focus);
    return leaf?.kind === 'term' && state.terms.get(leaf.ref)?.term;
  }
  function chartHelp() {
    const help = document.createElement('div'), copy = document.createElement('button');
    help.className = 'find-chart-help';
    const request = 'Please save the last visualization as a new, self-contained .html file in this workspace. ' +
      'Keep the original data and controls. Include the styles, scripts and data inline so it works offline ' +
      'without external libraries, iframes or Codex APIs. Print the relative file path as plain text.';
    copy.textContent = 'Copy request for Codex';
    copy.title = request;
    copy.onclick = async () => {
      try {
        await tote.writeClipboardText(request);
        copy.textContent = 'Request copied';
      } catch (error) { notice(error.message); }
    };
    help.append('Choose the saved HTML file to preview. If it’s missing, ask Codex for an offline copy.',copy);
    return help;
  }
  function show(initial='jump',term=focusedTerm()) {
    if (!center || document.querySelector('dialog[open]')) return;
    const key = state.deviceKey, wsId = state.workspaces.active;
    const chart = initial === 'visualization';
    if (chart && (state.deviceDown || state.device?.readOnly)) return;
    const check = () => {
      if (state.deviceKey !== key || state.workspaces.active !== wsId || state.deviceDown || state.device?.readOnly)
        throw Error('Workspace changed or unavailable. Reopen Search.');
    };
    const ui = window.ToteFinder.show({
      search,initial:chart ? 'files' : initial,jump,notify:notice,
      fileQuery:chart ? '.html' : '', fileHelp:chart ? chartHelp() : null,
      where:(activeWorkspace()?.name || '')+' · '+(state.device?.name || 'This computer'),
      terminal:term && (() => window.TermClipboard.bufferText(term.buffer.active)),
      files:!state.device?.readOnly && !state.deviceDown && (async req => {
        if (!req.cancel) check();
        const result = await tote.findFiles({...req,wsId},key);
        if (!req.cancel) check();
        return result;
      }),
      openFile:item => revealFile(item,check),
    });
    if (!center.data.devices.length) center.refresh().then(ui.refresh,notice);
  }
  const modifier = IS_MAC ? '⌘' : 'Ctrl';
  $('#btn-search').title = 'Search agents, workspaces, files and terminal history ('+modifier+'+Shift+K)';
  $('#btn-search').onclick = () => show();
  const shortcut = e => (IS_MAC ? e.metaKey : e.ctrlKey) && e.shiftKey && !e.altKey && ['KeyK','KeyF'].includes(e.code);
  window.addEventListener('keydown',event => {
    if (!shortcut(event) || !state.sliceLoaded || document.querySelector('dialog[open],.modal:not(.hidden),#settings-modal:not(.hidden),#pane-picker:not(.hidden)')) return;
    const term = focusedTerm();
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;
    show(event.code === 'KeyK' ? 'jump' : term ? 'terminal' : 'files',term);
  },true);
  window.WorkspaceSearch = {show,shortcut};
})();
