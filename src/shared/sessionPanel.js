// One review surface on desktop and phone. The owner provides calls bound
// to a single device. Only explicit clicks can create a process.
(function(root) {
  const labels = {running:'Running',interrupted:'Interrupted',ended:'Finished',web:'Web'};
  const verbs = {resume:'Resume',restart:'Start fresh',choose:'Choose chat',forget:'Forget',link:'Link ID'};
  function el(tag,cls,text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(label, fn, cls='') {
    const b = el('button',cls,label);
    b.type = 'button';
    b.onclick = fn;
    return b;
  }
  // The existing layout helps distinguish two identical providers or
  // agents in the same folder. It is never an input to the recovery RPC.
  function locate(rows,views,leaves) {
    const positions = new Map();
    for (const [wsId,v] of Object.entries(views)) {
      const groups = v.groups || (v.tiling ? [v.tiling] : []);
      for (const [i,g] of groups.entries()) {
        const label = g.name && !/^\d+$/.test(g.name) ? g.name : 'Group ' + (g.name || i+1);
        const panes = leaves(g.tree).filter(l => l.kind !== 'files');
        panes.forEach((l,index) => {
          const key = JSON.stringify([wsId,l.kind,l.ref]);
          positions.set(key,label + (panes.length > 1 ? ' · Pane ' + (index+1) : ''));
        });
      }
    }
    return rows.map(row => {
      const key = JSON.stringify([row.wsId,row.status === 'web' ? 'web' : 'term',row.id]);
      return {...row,position:positions.get(key)};
    });
  }
  function show(opts) {
    const dialog = el('dialog','session-panel');
    dialog.setAttribute('aria-label','Sessions');
    const heading = el('header','sp-head');
    const title = el('div');
    title.append(el('div','sp-eyebrow',opts.name),el('h2','','Sessions'));
    heading.append(title,button('Refresh',() => refresh(),'sp-refresh'),button('Close',back,'sp-close'));
    const notice = el('div','sp-notice');
    notice.setAttribute('role','status');
    const content = el('div','sp-content');
    dialog.append(heading,notice,content);
    document.body.append(dialog);
    let data,filter = 'all',query = '',busy = false,reviewing = false,expanded,scrollTop = 0;
    const exact = () => data.rows.filter(r => r.status === 'interrupted' && r.actions.includes('resume'));
    function message(text='',error=false) {
      notice.hidden = !text;
      notice.textContent = text;
      notice.classList.toggle('sp-error',error);
    }
    function lock(value) {
      busy = value;
      dialog.setAttribute('aria-busy',String(value));
      for (const b of dialog.querySelectorAll('button,input')) b.disabled = value;
    }
    function back() {
      if (busy) return;
      if (reviewing) { message(); render(); }
      else dialog.close();
    }
    dialog.oncancel = event => { event.preventDefault(); back(); };
    dialog.onclose = () => { dialog.remove(); opts.closed?.(); };
    dialog.addEventListener('keydown',e => e.stopPropagation());
    dialog.showModal();
    async function refresh(note='',error=false) {
      if (busy) return;
      lock(true);
      message('Checking sessions…');
      try {
        data = await opts.load();
        if (!dialog.open) return;
        message([note,data.warning].filter(Boolean).join(' '),error);
        if (opts.initial && data.rows.some(r => r.id === opts.initial)) expanded = opts.initial;
        render();
      } catch (e) { message(e.message || 'Could not check sessions. Reconnect and refresh.',true); }
      finally { lock(false); }
    }
    async function open(row) {
      if (busy) return;
      lock(true);
      try {
        await opts.open(row);
        dialog.close();
      } catch (e) { message(e.message,true); }
      finally { lock(false); }
    }
    async function accept(action,rows,chat) {
      if (busy) return;
      lock(true);
      let count = 0, failure, result;
      try {
        await opts.before?.(action);
        for (const row of rows) {
          message(rows.length === 1 ? 'Updating session…' : `Opening ${count+1} of ${rows.length}…`);
          const {id,wsId,runId,token} = row;
          result = await opts.call({type:action,id,wsId,runId,token,...(action === 'link' ? {chat} : {})});
          count++;
        }
      } catch (e) { failure = e.message || 'Check the result before continuing.'; }
      // Stop a batch on the first uncertainty. A refresh only reads state.
      try { if (count) await opts.changed?.(); }
      catch { failure = 'Check your computer to verify what opened.'; }
      finally { lock(false); }
      if (!dialog.open) return;
      if (failure) {
        const summary = rows.length > 1 ? `${count} of ${rows.length} confirmed. ` : '';
        await refresh(summary + failure + ' Nothing was retried.',true);
        return;
      }
      expanded = null;
      if (['forget','link'].includes(action)) {
        await refresh(action === 'forget' ? 'Removed from Sessions.' : chat ? 'Conversation linked.' : 'Conversation unlinked.');
        return;
      }
      filter = 'all'; query = ''; scrollTop = 0;
      if (count === 1 && result.id && !result.layoutPending) {
        const row = {...rows[0],id:result.id,runId:result.runId,status:'running'};
        try { await opts.open(row); dialog.close(); return; }
        catch { /* The launch succeeded. Show the new run even if navigation failed. */ }
      }
      await refresh(`Opened ${count} terminal${count === 1 ? '' : 's'}. Check each provider for its conversation.`);
    }

    function review(action,rows) {
      if (busy) return;
      reviewing = true;
      message();
      const first = rows[0], multiple = rows.length > 1;
      const body = el('div','sp-review');
      const name = multiple ? `Resume ${rows.length} sessions?` :
        action === 'link' ? 'Conversation ID' : verbs[action] + ' ' + first.title + '?';
      const detail = {
        resume:'Tote will open each saved conversation by ID in its original workspace. The provider must still have its history. No prompts, commands or approvals are sent.',
        choose:'Open the provider’s conversation picker in a new terminal. Select the chat yourself, then link its ID for next time.',
        restart:'Open a new terminal in the original workspace. This replaces the saved session entry. You’ll start without the previous running programs or chat context.',
        link:'Use the ID shown by this provider for this exact conversation. Never paste a prompt, sign-in URL or token. Linking changes only the saved ID.',
        forget:'Remove this saved entry and its pane from the computer and connected devices. The provider keeps its own history.',
      }[action];
      body.append(el('h3','',name),el('p','',detail));
      const list = el('div','sp-check-list');
      for (const row of rows) {
        const item = el('div');
        item.append(el('strong','',row.title),el('span','',[row.space,row.position,row.profile].filter(Boolean).join(' · ')));
        if (action === 'resume') item.append(el('code','',row.chat));
        list.append(item);
      }
      body.append(list);
      const input = el('input');
      const controls = el('div','sp-actions');
      const cancel = button('Cancel',back);
      if (action === 'link') {
        input.value = first.chat || '';
        input.placeholder = first.profileId === 'opencode' ? 'ses_…' : 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx';
        input.setAttribute('aria-label','Conversation ID');
        input.autocomplete = 'off'; input.spellcheck = false; input.maxLength = 96;
        body.append(input);
        if (first.chat) controls.append(button('Unlink',() => accept(action,rows,null)));
      }
      const confirm = button(multiple ? 'Resume ' + rows.length : action === 'link' ? 'Save ID' : verbs[action],
        () => accept(action,rows,input.value.trim()),action === 'forget' ? 'sp-danger' : 'sp-primary');
      controls.append(cancel,confirm);
      content.replaceChildren(body,controls);
      (action === 'link' ? input : cancel).focus();
    }

    function item(row) {
      const node = el('div','sp-item');
      node.dataset.status = row.status;
      const info = el('div','sp-info');
      const state = el('span','sp-state',labels[row.status]);
      const meta = [row.space,row.position,row.profile !== row.title && row.profile,
        row.chat && '…' + row.chat.slice(-8),row.reason].filter(Boolean);
      info.append(el('strong','',row.title),el('div','sp-meta',meta.join(' · ')));
      const actions = el('div','sp-row-actions');
      const list = [...row.actions];
      const primary = list.find(a => !['link','forget'].includes(a));
      if (['running','web'].includes(row.status)) actions.append(button('Open',() => open(row),'sp-open'));
      else if (primary) {
        list.splice(list.indexOf(primary),1);
        actions.append(button(verbs[primary],() => review(primary,[row]),primary === 'resume' ? 'sp-open' : ''));
      }
      node.append(state,info,actions);
      if (list.length || row.chat || row.at) {
        const more = button('•••',() => {
          expanded = expanded === row.id ? null : row.id;
          const parent = node.parentElement;
          const next = item(row);
          node.replaceWith(next);
          next.querySelector('.sp-more').focus({preventScroll:true});
          if (expanded && next.offsetTop + next.offsetHeight > parent.clientHeight + parent.scrollTop)
            next.scrollIntoView({block:'nearest'});
        },'sp-more');
        more.setAttribute('aria-expanded',String(expanded === row.id));
        more.setAttribute('aria-label','Details for ' + row.title);
        actions.append(more);
      }
      if (expanded === row.id) {
        const details = el('div','sp-details');
        if (row.at) details.append(el('span','',new Date(row.at).toLocaleString()));
        if (row.chat) details.append(el('code','',row.chat));
        if (list.includes('link') && !row.chat)
          details.append(el('span','','Link a conversation ID to enable exact resume.'));
        const extra = el('div','sp-actions');
        for (const a of list) extra.append(button(a === 'link' && row.chat ? 'Edit ID' : verbs[a],
          () => review(a,[row]),a === 'forget' ? 'sp-danger' : ''));
        details.append(extra);
        node.append(details);
      }
      return node;
    }

    function render() {
      reviewing = false;
      const tools = el('div','sp-tools');
      const tabs = el('div','sp-filters');
      const search = el('input');
      search.type = 'search';
      search.placeholder = 'Find a session or space';
      search.setAttribute('aria-label',search.placeholder);
      search.value = query;
      const list = el('div','sp-list');
      function fill() {
        const needle = query.trim().toLowerCase();
        const rows = data.rows.filter(r => (filter === 'all' || r.status === filter) &&
          [r.space,r.position,r.title,r.profile,r.chat].some(s => s?.toLowerCase().includes(needle)));
        list.replaceChildren(...rows.map(item));
        if (!rows.length) list.append(el('p','sp-empty',query || filter !== 'all' ?
          'No matching sessions.' : 'Sessions you open on this computer will appear here.'));
        list.scrollTop = scrollTop;
      }
      search.oninput = () => { scrollTop = 0; query = search.value; fill(); };
      const counts = Object.entries({all:'All',interrupted:'Interrupted',running:'Running',ended:'Finished',web:'Web'})
        .map(([key,label]) => ({key,label,n:data.rows.filter(r => key === 'all' || r.status === key).length}));
      if (!counts.some(c => c.key === filter && c.n)) filter = 'all';
      for (const {key,label,n} of counts) {
        if (!n && key !== 'all') continue;
        const b = button(label + ' ' + n,() => { filter = key; scrollTop = 0; render(); });
        b.setAttribute('aria-pressed',String(key === filter));
        tabs.append(b);
      }
      tools.append(tabs,search);
      const bottom = el('div','sp-bottom');
      const recoverable = exact();
      bottom.append(el('span','',recoverable.length ?
        'Only interrupted sessions with a conversation ID are included.' :
        'Live sessions stay on the host. Restarting always requires your approval.'));
      if (recoverable.length) bottom.append(button('Resume all (' + recoverable.length + ')',
        () => review('resume',recoverable),'sp-primary sp-resume-all'));
      content.replaceChildren(tools,list,bottom);
      fill();
      if (opts.initial) list.querySelector('[aria-expanded="true"]')?.scrollIntoView({block:'center'});
      list.onscroll = () => { scrollTop = list.scrollTop; };
    }
    refresh();
    return {dialog,back,refresh};
  }
  const api = {show,locate};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ToteSessionPanel = api;
})(typeof window !== 'undefined' ? window : globalThis);
