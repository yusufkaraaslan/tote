// The Inbox observes metadata only. Opening a row selects an existing session
// in the original viewer slice. No input, spawn or size claim is made here.
(() => {
  const model = window.ToteInbox;
  const panel = $('#agent-inbox'), toggle = $('#btn-inbox'), search = $('#inbox-search');
  if (!tote.opsSnapshot) return;
  const records = new Map(), lastNotices = new Set(), connections = new Map();
  let data = model.index([]), filter = 'all', running, timer, started = false, opening = false, signature;
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function action(label, cls, fn) {
    const button = el('button',cls,label);
    button.onclick = () => Promise.resolve().then(fn).catch(e => toast(e.message,'error'));
    return button;
  }
  const fail = error => toast(error?.message || 'Could not load the Inbox.','error');
  function showSettings() {
    $('#btn-settings').click();
    showSettingsSection('operations');
  }
  function settings() {
    $('#set-agent-signals').checked = !!state.settings.agentSignals;
    $('#set-notify').checked = !!state.settings.notifyAgents;
    const hooks = window.ToteAgentHooks.settings('codex');
    const snippet = $('#include-session-link').checked ? window.ToteSessionLink.settings(hooks) : hooks;
    $('#codex-hooks').value = JSON.stringify(snippet,null,2);
  }
  for (const [id,key] of [['set-agent-signals','agentSignals'],['set-notify','notifyAgents']]) {
    $('#' + id).onchange = async event => {
      const input = event.target;
      input.disabled = true;
      try {
        const next = {...await tote.getSettings(),[key]:input.checked};
        await tote.saveSettings(next);
        state.settings = next;
        if (key === 'agentSignals') toast('This applies to new local agent sessions. Existing terminals stay connected.');
      } catch (error) { input.checked = !input.checked; fail(error); }
      finally { input.disabled = false; }
    };
  }
  $('#include-session-link').onchange = settings;
  $('#copy-hooks').onclick = () => tote.writeClipboardText($('#codex-hooks').value)
    .then(() => toast('Copied the Codex hook definitions.','success'),fail);

  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => refresh().catch(fail),ms);
  }
  async function collect(device) {
    const key = device.key, prev = records.get(key), epoch = connections.get(key);
    const entry = {key, name:device.name, device, online:false, data:prev?.data, at:prev?.at};
    if (device.up !== false) {
      try {
        entry.data = await model.read(() => tote.opsSnapshot(key),
          () => Promise.all([tote.listWorkspaces(key),tote.ptyList(key)]));
        entry.online = true;
        entry.at = Date.now();
      } catch { /* Preserve last known records, visibly offline. */ }
    }
    if (connections.get(key) !== epoch) return;
    records.set(key,entry);
    const indexed = model.index([entry]);
    function sendNotice(token,stateName,runId) {
      if (prev && !lastNotices.has(token) && state.settings.notifyAgents && !state.settings.mutedRuns?.includes?.(runId))
        tote.opsNotify(token,stateName,runId).catch(()=>{});
      lastNotices.add(token);
      if (lastNotices.size>2048) lastNotices.delete(lastNotices.values().next().value);
    }
    for (const row of [...indexed.waiting,...indexed.review]) {
      if (!row.attention?.sentAt) sendNotice(row.notice,row.state,row.runId);
    }
    for (const task of indexed.tasks) {
      if (task.device.online && task.dueAt && window.ToteTasks?.stage(task)==='queue')
        sendNotice(taskNotice(task),'due',task.agent?.runId);
    }
    update();
  }
  function update() {
    data = model.index([...records.values()]);
    for (const row of data.live) {
      const t = sliceFor(row.device.key)?.terms.get(row.id);
      if (!t || typeof t.runId !== 'string' || t.runId !== row.runId || t.wsId !== row.wsId) continue;
      t.pane.title.title = [row.profileTitle,row.runId.slice(-6)].filter(Boolean).join(' · ');
      if (t.name === row.displayTitle) continue;
      t.name = row.displayTitle;
      t.pane.title.textContent = t.name;
      t.term.textarea?.setAttribute('aria-label',t.name+' terminal input');
    }
    window.Tasks?.update(data);
    const count = data.waiting.length + data.review.length;
    const badge = $('#needs-count');
    badge.textContent = count ? String(count) : data.offline.length ? '!' : '';
    badge.hidden = !badge.textContent;
    toggle.setAttribute('aria-label','Inbox ' + (badge.textContent || '') + ', ' + data.waiting.length + ' need input, ' + data.review.length +
      ' to review, ' + data.offline.length + ' offline');
    if (!panel.hidden) render();
  }
  function refresh() {
    if (running) return running;
    running = (async () => {
      let devices;
      try { devices = await tote.devicesOpen(); } catch { devices = null; }
      const open = Array.isArray(devices) ? devices : [];
      const connected = new Set(open.map(d => d.key));
      for (const [key,record] of records) if (key && !connected.has(key)) record.online = false;
      // The local client owns reconnection. An absent host cannot answer
      // polls, even when another device is currently on screen.
      const local = {key:'',name:'This computer',up:!sliceFor('')?.deviceDown};
      await Promise.all([collect(local),...open.map(collect)]);
    })().finally(() => {
      running = null;
      schedule(!panel.hidden ? 2300 : document.hidden ? 12000 : 5000);
    });
    return running;
  }
  async function fresh() {
    if (running) await running;
    await refresh();
  }
  function start() {
    if (started) return;
    started = true;
    schedule(10);
  }
  function open(next = 'all') {
    panel.hidden = false;
    $('#tiles').inert = true;
    toggle.setAttribute('aria-expanded','true');
    filter = next;
    search.value = '';
    signature = null;
    render();
    search.focus();
    refresh().catch(fail);
  }
  function close(focus = true) {
    panel.hidden = true;
    $('#tiles').inert = false;
    toggle.setAttribute('aria-expanded','false');
    if (focus && state.sliceLoaded) focusActivePaneContent({claim:false});
  }
  async function navigate(device,wsId) {
    if (!device.online) throw Error('This computer is offline. Reconnect to open its sessions.');
    if (state.deviceKey !== device.key) await switchDevice(device.key ? device.device : null);
    const valid = () => state.deviceKey === device.key && !state.deviceDown && state.sliceLoaded;
    if (!valid() || !state.workspaces.list.some(w => w.id === wsId)) throw Error('This workspace is unavailable.');
    await switchWorkspace(wsId);
    if (!valid() || state.workspaces.active !== wsId) throw Error('The destination changed. Select the workspace again.');
  }
  async function reveal(row) {
    if (opening) return false;
    opening = true;
    const key = row.device.key;
    const current = () => state.deviceKey === key && !state.deviceDown && state.workspaces.active === row.wsId;
    try {
      const meta = (await tote.ptyList(key)).find(m => m.id === row.id && m.wsId === row.wsId && m.runId === row.runId);
      if (!meta) throw Error('This session has changed. Refresh the Inbox.');
      await navigate(row.device,row.wsId);
      state.sessions.set(meta.id,meta);
      const find = () => groups().find(g => T.leaves(g.tree).some(l => l.kind === 'term' && l.ref === row.id));
      let group = find();
      if (!group) {
        await layoutSync(key).refresh();
        if (!current()) return false;
        group = find();
      }
      if (!group && meta.alive && !layoutSync(key).status().pending && layoutSync(key).status().supported) {
        // An explicit selection can adopt a phone-created live session before
        // the two-poll discovery delay. Use the same revision-checked planner.
        const snapshot = await tote.getViewsSnapshot(key);
        if (!current()) return false;
        const changes = SessionDiscovery.plan(snapshot,[meta],[row.wsId]);
        if (changes.length) await tote.patchViews({changes},key);
        await layoutSync(key).refresh();
        if (!current()) return false;
        group = find();
      }
      if (!group) throw Error('This session has no pane in the current layout. Resolve pending layout changes and refresh.');
      const leaf = T.leaves(group.tree).find(l => l.kind === 'term' && l.ref === row.id);
      hiddenSessions.delete(sessionKey(row.id,key));
      switchGroup(group.id);
      if (group.zoom && group.zoom !== leaf.id) group.zoom = null;
      applyTiles();
      const t = state.terms.get(row.id);
      if (!t || (t.runId && row.runId !== t.runId)) throw Error('This terminal changed. Refresh the Inbox.');
      close(false);
      focusPane(leaf.id,{focusContent:false});
      focusPaneContent(leaf,{claim:false});
      return true;
    } catch (error) { fail(error); return false; }
    finally { opening = false; schedule(80); }
  }
  async function change(row, type) {
    if (type === 'acknowledge' && row.waiting && await decide({
      title:'Mark this request handled?', message:'This removes the reminder. It sends no input and grants no permission.',
      choices:[['ok','Mark handled','primary']]}) !== 'ok') return;
    await tote.opsAction({...model.destination(row),type,attentionId:row.attention?.id},row.device.key);
    if (running) await running;
    await refresh();
  }
  async function review(row) {
    if (row) await navigate(row.device,row.wsId);
    const key = state.deviceKey, wsId = state.workspaces.active, device = state.device;
    if (!state.sliceLoaded || state.deviceDown || device?.readOnly) throw Error('This computer cannot provide file changes.');
    const current = () => key === state.deviceKey && wsId === state.workspaces.active && !state.deviceDown;
    const request = async args => {
      if (!current()) throw Error('Workspace changed. Reopen Changes.');
      const result = await tote.changes({...args,wsId},key);
      if (!current()) throw Error('Workspace changed. Reopen Changes.');
      return result;
    };
    return window.ToteReview.show({
      where:activeWorkspace().name + ' · ' + (device?.name || 'This computer'),
      load:request, notify:text => toast(text,'error'),
      openFile:async path => {
        if (!current()) throw Error('Workspace changed. Select the file again.');
        document.querySelector('dialog.task-board[open]')?.close();
        if (!panel.hidden) close(false);
        await openDoc(path,{newPane:true});
      },
      handoff:window.Tasks && (snippet => window.Tasks.fromDiff({key,wsId,row,snippet})),
    });
  }
  $('#btn-changes').onclick = () => review().catch(fail);
  const taskNotice = task=>JSON.stringify(['due',task.device.key,task.id,task.dueAt]);
  async function toggleMute(id) {
    const preferences = await tote.getSettings();
    const muted = new Set(preferences.mutedRuns || []);
    if (muted.has(id)) muted.delete(id); else muted.add(id);
    const next = {...preferences,mutedRuns:[...muted].slice(-256)};
    await tote.saveSettings(next);
    state.settings = next;
    toast(muted.has(id) ? 'This session is muted on this computer.' : 'Session alerts follow your notification settings.');
  }
  function termMenu(t,menu) {
    if (t.runId && state.settings.notifyAgents) {
      const muted = state.settings.mutedRuns?.includes?.(t.runId);
      menu.appendChild(ctxItem(muted?'Unmute session notifications':'Mute session notifications',()=>toggleMute(t.runId).catch(fail)));
    }
    const row = data.rows.find(r => r.id === t.sid && r.runId === t.runId && r.device.key === t.deviceKey && r.wsId === t.wsId);
    if (t.readOnly || !t.runId || row?.readOnly) return;
    if (row?.profileTitle && row.alive && row.device.online) {
      menu.appendChild(ctxItem('Name session…',() => {
        window.ToteSessionName.show(row,row.workspace+' · '+row.device.name,async request => {
          await tote.opsAction(request,row.device.key);
          fresh().catch(fail);
        });
      }));
    }
    const selected = row || {id:t.sid,runId:t.runId,wsId:t.wsId,device:{key:t.deviceKey}};
    const label = row?.attention ? row.review ? 'Mark reviewed' : 'Mark request handled…' : 'Mark for review';
    menu.appendChild(ctxItem(label,() => change(selected,row?.attention ? 'acknowledge' : 'mark').catch(fail)));
  }
  function sessionRow(row) {
    const node = el('article','ops-session ' + row.state);
    const button = action('', 'open-agent', () => reveal(row));
    button.dataset.session = row.id;
    button.disabled = !row.device.online;
    button.dataset.key = row.token;
    const info = el('span','ops-who');
    const subtitle = [row.profileTitle !== row.title && row.profileTitle,row.workspace,row.device.name].filter(Boolean).join(' · ');
    info.append(el('strong','',row.displayTitle),el('small','',subtitle));
    const status = el('span','ops-state');
    status.append(el('i'),el('span','',model.describe(row)));
    button.append(info,status,el('time','',model.age(row.when)),el('span','ops-arrow','→'));
    node.append(button);
    const actions = el('div','ops-row-actions');
    const assigned = data.tasks.filter(t=>t.device.key===row.device.key && t.agent?.runId===row.runId && !window.ToteTasks.closed(t));
    if (row.device.online && assigned.length && window.Tasks) {
      const work = assigned.sort(window.ToteTasks.sort)[0];
      const currentTask = action(work.title,'ops-assigned',()=>window.Tasks.open(work));
      currentTask.title = 'Open task · '+work.title;
      actions.append(currentTask);
    }
    if (row.device.online && !row.device.data?.readOnly && row.review)
      actions.append(action('Changes','ops-done ops-changes',()=>review(row)));
    if (row.device.online && row.attention && !row.readOnly) {
      const label = row.review ? 'Mark reviewed' : 'Mark handled';
      const done = action(label,'ops-done',() => change(row,'acknowledge'));
      done.dataset.key = row.token + 'done';
      actions.append(done);
    }
    node.append(actions);
    return node;
  }
  function render() {
    const offline = data.offline.length;
    const active = data.live.length;
    const pending = data.waiting.length;
    $('#inbox-summary').textContent = !records.size ? 'Checking connected computers…' :
      active + ' live · ' + pending + (pending === 1 ? ' needs your input · ' : ' need your input · ') + data.review.length + ' to review' +
      (offline ? ' · ' + offline + ' offline' : '');
    const computers = $('#inbox-computers');
    const live = data.rows.filter(r => r.device.online);
    const counts = {all:data.rows.length,waiting:pending,review:data.review.length};
    for (const b of $('#inbox-filters').children) {
      b.setAttribute('aria-pressed',String(b.dataset.filter === filter));
      b.querySelector('span').textContent = counts[b.dataset.filter];
    }
    const matches = model.search(filter === 'all' ? data.rows : filter === 'waiting' ? data.waiting : data.review, search.value);
    const next = JSON.stringify([filter,data.tasks.map(t=>[t.device.key,t.revision]),data.devices.map(d => [d.name,d.online,d.data?.version]),
      matches.map(row => [row.token,row.displayTitle,row.profileTitle,row.readOnly,row.workspace,row.state,model.describe(row),row.notice,model.age(row.when)])]);
    if (signature === next) return;
    signature = next;
    computers.replaceChildren();
    for (const device of data.devices) {
      const label = !device.online ? ' · Offline' + (device.at ? ' · last seen ' + model.age(device.at) : '') :
        device.data.version ? device.data.readOnly ? ' · Read-only' : '' : ' · Older host';
      computers.append(el('span',device.online ? '' : 'offline',device.name + label));
    }
    const list = $('#inbox-rows'), focus = document.activeElement?.dataset.key;
    list.replaceChildren();
    const groups = [
      ['Needs you',r => r.device.online && r.waiting],
      ['Ready for review',r => r.device.online && r.review],
      ['Live sessions',r => r.device.online && r.alive && !r.waiting && !r.review],
      ['Exited',r => r.device.online && !r.alive && !r.waiting && !r.review],
      ['Last known · offline',r => !r.device.online],
    ];
    for (const [label, match] of groups) {
      const rows = matches.filter(match);
      if (!rows.length) continue;
      const section = el('section','ops-group');
      section.append(el('h2','',label),...rows.map(sessionRow));
      list.append(section);
    }
    if (!matches.length && records.size) {
      const label = search.value ? 'No matching sessions.' : offline ? 'Some computers are offline. Their current status is unknown.' :
        filter !== 'all' ? 'No reported requests in this view.' : 'No sessions yet. Start a terminal in a workspace.';
      list.append(el('p','ops-empty',label));
    }
    $('#inbox-guidance').hidden = !!search.value || live.some(row => row.signaling);
    if (focus) [...list.querySelectorAll('[data-key]')].find(b => b.dataset.key === focus)?.focus({preventScroll:true});
  }
  toggle.onclick = () => panel.hidden ? open() : close();
  $('#inbox-close').onclick = () => close();
  $('#inbox-settings').onclick = $('#inbox-connect').onclick = showSettings;
  $('#inbox-refresh').onclick = () => refresh().catch(fail);
  $('#inbox-filters').onclick = e => {
    const b = e.target.closest('button');
    if (b) { filter = b.dataset.filter; render(); }
  };
  search.oninput = render;
  search.onkeydown = e => { if (e.key === 'Enter') panel.querySelector('.open-agent:not(:disabled)')?.click(); };
  $('#ws-bar').addEventListener('click', e => {
    if (!panel.hidden && e.target.closest('.ws-tab,.group-chip,.ws-actions button,.sidebar-create button,#btn-add-group,#btn-add-ws')) close(false);
  }, true);
  tote.onInboxOpen?.(async target => {
    open(); await refresh();
    const found = data.rows.find(row => row.notice === target && row.device.online);
    if (found) await reveal(found);
    else {
      const task = data.tasks.find(t=>t.device.online && taskNotice(t)===target && !window.ToteTasks.closed(t));
      if (task) window.Tasks?.open(task);
    }
  });
  tote.onDeviceLost?.(({key}) => {
    connections.set(key,Symbol());
    const record = records.get(key);
    if (record) { record.online = false; update(); }
    schedule(100);
  });
  tote.onDeviceBack?.(({key}) => { connections.set(key,Symbol()); schedule(100); });
  window.addEventListener('focus', () => { if (started) schedule(150); });
  window.AgentCenter = {start,open,close,refresh,fresh,reveal,settings,termMenu,navigate,change,review,get data(){return data;}};
  if (state.sliceLoaded) start();
})();
