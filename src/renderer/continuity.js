// Loaded before app.js. Main owns desktop startup and verified web links.
// The host owns recovery tickets. Nothing here writes an input byte.
window.SessionContinuity = (() => {
  const records = new Map(), reads = new Map(), missing = new Map();
  const startup = request => tote.desktopSession(request);
  let initial, plan, selected, panel, opening = false, offer = false;
  function element(tag,text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  }
  async function chooser(error) {
    const spaces = await tote.listWorkspaces('');
    return new Promise(resolve => {
      const dialog = element('dialog');
      dialog.className = 'session-panel session-start';
      dialog.setAttribute('aria-label','Open Tote');
      const body = element('div'); body.className = 'sp-review';
      const ask = initial.mode === 'ask' && !error;
      body.append(element('h2',ask ? 'Pick up where you left off?' : 'Open a workspace'),
        element('p',error || 'Running terminals stay connected. Interrupted agents wait for your approval.'));
      const label = element('label','Workspace on this computer');
      label.htmlFor = 'start-space';
      const select = element('select');
      select.id = 'start-space';
      for (const w of spaces.list) select.add(new Option(w.name,w.id,false,w.id === spaces.active));
      body.append(label,select);
      const controls = element('div'); controls.className = 'sp-actions';
      function choice(text,action,primary) {
        const b = element('button',text);
        if (primary) b.className = 'sp-primary';
        b.onclick = () => { dialog.close(); dialog.remove(); resolve({choice:action,wsId:select.value}); };
        controls.append(b);
      }
      choice('New temp space','temp');
      choice('Open workspace','workspace',!ask);
      if (initial.count) choice('Restore ' + initial.count + (initial.count === 1 ? ' window' : ' windows'),'restore',ask);
      body.append(controls);
      dialog.append(body);
      dialog.oncancel = e => e.preventDefault();
      document.body.append(dialog);
      dialog.showModal();
      dialog.querySelector('.sp-primary')?.focus();
    });
  }
  async function boot() {
    if (!tote.desktopSession) return;
    tote.onChatLinks?.(links => {
      if (plan) plan.links = links;
      if ($('#settings-modal').classList.contains('hidden')) return;
      startup({type:'settings'}).then(p => { $('#set-chat-links').checked = p.rememberChats; }).catch(()=>{});
    });
    initial = await startup({type:'boot'});
    if (!initial?.mode) return;
    let request = ['clean','ask'].includes(initial.mode) ? await chooser() : {choice:'restore'};
    for (;;) {
      try {
        plan = await startup({type:'begin',...request});
        offer = initial.primary && request.choice === 'restore';
        break;
      } catch {
        request = await chooser('The saved workspace or computer is unavailable. Try restoring again or choose a workspace here.');
      }
    }
  }

  function apply(view,groupId,focus) {
    const group = view?.groups?.find(g => g.id === groupId);
    if (!group) return;
    view.activeGroup = group.id;
    if (T.findLeaf(group.tree,focus)) group.focus = focus;
  }

  function restore() {
    if (!plan || plan.applied) return;
    plan.applied = true;
    if (plan.wsId === state.workspaces.active) apply(state.views[plan.wsId],plan.group,plan.focus);
  }

  function keepSelection(slice,next) {
    if (!initial?.mode || !slice.sliceLoaded) return;
    const ws = slice.workspaces.active, view = slice.views[ws];
    const group = view?.groups?.find(g => g.id === view.activeGroup);
    if (group) apply(next[ws],group.id,group.focus);
  }

  function remember() {
    if (!initial?.mode || !state.sliceLoaded || !state.workspaces.active) return;
    const group = tiles();
    const tabs = state.deviceKey ? undefined : Object.values(state.views).flatMap(v => (v.tabs || []).map(t => t.id));
    const request = {type:'selection',key:state.deviceKey,wsId:state.workspaces.active,group:group.id,focus:group.focus,tabs};
    const signature = JSON.stringify(request);
    if (signature === selected) return;
    selected = signature;
    startup(request).catch(() => { if (selected === signature) selected = ''; });
  }

  function web(wsId,tab) {
    return plan?.links?.find(c => c.wsId === wsId && c.tabId === tab.id && c.providerId === tab.providerId)?.url;
  }
  function updateCount(key) {
    if (key !== state.deviceKey) return;
    const n = records.get(key)?.rows.filter(r => r.status === 'interrupted').length || 0;
    const counter = $('#session-count');
    counter.hidden = !n;
    counter.textContent = n;
    $('#btn-sessions').setAttribute('aria-label',n ? 'Sessions ' + n + ' interrupted' : 'Sessions');
    $('#btn-sessions').title = n ? n + ' interrupted sessions' : 'View and resume sessions';
  }

  async function refresh(key) {
    if (!tote.opsContinuity) return;
    const ticket = {};
    reads.set(key,ticket);
    try {
      const data = await tote.opsContinuity({type:'list'},key);
      if (data?.version !== 1 || !Array.isArray(data.rows)) throw Error('Older host.');
      if (reads.get(key) === ticket) {
        records.set(key,data);
        updateCount(key);
      }
      return data;
    } catch {
      // Older hosts still provide live sessions through the ordinary PTY
      // protocol. Never mistake a failed read for a signal to start one.
      return null;
    }
  }
  function entry(sid,key=state.deviceKey) {
    return records.get(key)?.rows.find(r => r.id === sid && r.status !== 'running' && r.token);
  }
  function placeholder(lf,key) {
    const row = entry(lf.ref);
    if ((!row || row.wsId !== state.workspaces.active) && !state.sessionsLoading) return null;
    const device = state.deviceKey;
    const pane = paneShell(key,row?.title || 'Checking session');
    missing.set(key,{sid:lf.ref,device});
    pane.title.textContent = row?.title || 'Checking session';
    const box = element('div'); box.className = 'interrupted-session';
    box.append(element('strong',!row ? 'Checking session…' :
      row.status === 'ended' ? 'Session finished' : 'Session interrupted'));
    if (row) {
      box.append(element('span',row.reason || (row.actions.includes('resume') ?
        'A conversation ID is saved.' : 'Review your options before starting again.')));
      const button = element('button','Review session');
      button.onclick = () => open(lf.ref);
      box.append(button);
    }
    pane.body.replaceChildren(box);
    return pane;
  }
  function clearPlaceholder(key) {
    if (missing.delete(key)) destroyPaneEl(key);
  }
  function cleanup(key,refs) {
    for (const [id,p] of missing) if (p.device === key && !refs.has(p.sid)) clearPlaceholder(id);
  }

  function webRows() {
    const result = [];
    for (const space of state.workspaces.list) {
      for (const tab of state.views[space.id]?.tabs || []) {
        const provider = providerOf(tab.providerId);
        if (!provider) continue;
        result.push({id:tab.id,wsId:space.id,space:space.name,title:provider.name,profile:provider.name,
          status:'web',actions:[],reason:web(space.id,tab) ? 'Saved conversation' : 'Provider tab'});
      }
    }
    return result;
  }

  function open(initialId) {
    if (panel?.dialog.open || !state.sliceLoaded) return;
    const key = state.deviceKey, name = state.device?.name || 'This computer';
    const check = () => {
      if (state.deviceKey !== key || state.deviceDown) throw Error('Reconnect to the same computer and refresh Sessions.');
    };
    panel = window.ToteSessionPanel.show({
      name,initial:initialId,
      async load() {
        check();
        const data = await refresh(key);
        check();
        let rows = data?.rows;
        if (!rows) {
          const live = await tote.ptyList(key);
          rows = live.filter(s => s.kind === 'agent').map(s => ({...s,actions:[],profile:s.profileTitle,
            status:s.alive ? 'running' : 'ended',space:state.workspaces.list.find(w => w.id === s.wsId)?.name}));
        }
        check();
        return {rows:window.ToteSessionPanel.locate([...rows,...webRows()],state.views,T.leaves),warning:data?.warning || (!data ?
          (state.device?.readOnly ? 'Watching sessions in read-only mode.' :
            'Live sessions only. Recovery needs an updated background host. Let active sessions finish first.') :
          !data.enabled ? 'Session history is off on this computer.' : '')};
      },
      async before() {
        check();
        const sync = layoutSync(key);
        await sync.flush();
        check();
        if (sync.status().pending || sync.status().error) throw Error('Resolve pending layout changes first.');
      },
      call(request) {
        check();
        return tote.opsContinuity(request,key);
      },
      async changed() {
        check();
        await layoutSync(key).refresh();
        await refreshSessions(key);
        check();
        await reconcileViews(key);
        window.AgentCenter?.refresh();
      },
      async open(row) {
        check();
        if (row.status === 'web') {
          await switchWorkspace(row.wsId);
          check();
          if (state.workspaces.active !== row.wsId) throw Error('Workspace changed.');
          const group = groups().find(g => T.leaves(g.tree).some(l => l.kind === 'web' && l.ref === row.id));
          if (!group) throw Error('The web pane is no longer available.');
          const leaf = T.leaves(group.tree).find(l => l.kind === 'web' && l.ref === row.id);
          switchGroup(group.id);
          if (group.zoom && group.zoom !== leaf.id) toggleZoom();
          focusPane(leaf.id);
          return;
        }
        const ok = await window.AgentCenter?.reveal({...row,device:{key,name,online:true,device:state.device}});
        if (!ok) throw Error('Refresh Sessions to check this terminal.');
      },
      closed:() => focusActivePaneContent({claim:false}),
    });
  }

  function ready() {
    $('#btn-sessions').onclick = () => open();
    if (offer && state.settings.setupDone !== false &&
        records.get(state.deviceKey)?.rows.some(r => r.status === 'interrupted')) open();
    offer = false;
  }
  async function settings() {
    if (!initial?.mode || opening) return;
    opening = true;
    const mode = $('#set-startup'), chats = $('#set-chat-links'), sessions = $('#set-remember-sessions');
    const status = $('#startup-status');
    const error = e => status.textContent = e.message;
    try {
      const preferences = await startup({type:'settings'});
      mode.value = preferences.mode;
      chats.checked = preferences.rememberChats;
      sessions.checked = state.settings.rememberSessions !== false;
      status.textContent = preferences.warning || '';
      mode.onchange = chats.onchange = async event => {
        const patch = event.target === mode ? {mode:mode.value} : {rememberChats:chats.checked};
        mode.disabled = chats.disabled = true;
        try {
          const next = await startup({type:'preferences',...patch});
          mode.value = next.mode;
          chats.checked = next.rememberChats;
          if (!next.rememberChats && plan) plan.links = [];
          status.textContent = 'Startup preferences saved.';
        } catch (e) { error(e); await settings(); }
        finally { mode.disabled = chats.disabled = false; }
      };
      sessions.onchange = async () => {
        sessions.disabled = true;
        try {
          const next = {...await tote.getSettings(),rememberSessions:sessions.checked};
          await tote.saveSettings(next);
          state.settings = next;
          await refresh('');
          status.textContent = sessions.checked ? 'New terminals will be remembered.' :
            'Recovery history is off. Your running terminals are unchanged.';
        } catch (e) { sessions.checked = !sessions.checked; error(e); }
        finally { sessions.disabled = false; }
      };
    } catch (e) { error(e); }
    finally { opening = false; }
  }
  return {boot,restore,remember,keepSelection,web,refresh,entry,placeholder,clearPlaceholder,cleanup,ready,open,settings,updateCount};
})();
