// The library belongs to this viewer. Only the selected plan goes to the
// current host. The host owns availability checks, fresh identities and launch.
(() => {
  'use strict';
  const model = window.WorkspaceTemplates;
  const el = (tag,cls,text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };
  const button = (label,action,cls) => {
    const node = el('button',cls,label);
    node.type = 'button';
    node.onclick = action;
    return node;
  };
  const quantity = (count,name) => count+' '+name+(count === 1 ? '' : 's');
  const panes = plan => plan.groups.flatMap(g=>T.leaves(g.tree));
  const describe = plan => quantity(plan.groups.length,'group')+' · '+quantity(panes(plan).length,'pane');
  const typeName = {term:'Terminal',web:'Web',doc:'Document',files:'Files'};
  let current;

  // Fit once against each intended pane without creating a host session or
  // touching any live terminal. Measure the same frame and xterm as a pane.
  function sizesFor(groups) {
    const sizes = {};
    if (!groups.some(g=>T.leaves(g.tree).some(l=>l.kind === 'term'))) return sizes;
    const frame = el('div','pane template-measure'), body = el('div','pane-body');
    frame.append(el('div','pane-head'),body);
    frame.inert = true;
    $('#tiles').append(frame);
    const term = new Terminal({...terminalOptions(),screenReaderMode:false,cursorBlink:false});
    try {
      const fit = new Fit();
      term.loadAddon(fit);
      term.open(body);
      for (const group of groups) {
        const rects = T.rectsFor(group.tree,hostRect(),{gutter:GUTTER});
        for (const l of T.leaves(group.tree)) if (l.kind === 'term') {
          const r = rects.get(l.id);
          frame.style.width = Math.max(1,r.w)+'px';
          frame.style.height = Math.max(1,r.h)+'px';
          const size = fit.proposeDimensions();
          if (!size) throw Error('Could not measure terminal panes. Enlarge the window and try again.');
          sizes[l.id] = {cols:Math.max(20,size.cols),rows:Math.max(4,size.rows)};
        }
      }
      return sizes;
    } finally { term.dispose(); frame.remove(); }
  }

  function diagram(tree) {
    const box = el('span','tpl-map');
    box.setAttribute('aria-hidden','true');
    if (tree.type === 'leaf') box.classList.add('map-'+tree.kind);
    else {
      const a = diagram(tree.a), b = diagram(tree.b);
      box.style.flexDirection = tree.dir === 'row' ? 'row' : 'column';
      a.style.flex = String(tree.ratio);
      b.style.flex = String(1-tree.ratio);
      box.append(a,b);
    }
    return box;
  }

  function open(wsId = state.workspaces.active) {
    if (current?.open) return;
    if (state.device?.readOnly || state.deviceDown || !state.sliceLoaded)
      return toast('Connect to a computer with full access to open workspace templates.','error');
    const device = state.deviceKey, origin = state.workspaces.active;
    const dialog = current = el('dialog');
    dialog.id = 'workspace-templates';
    dialog.setAttribute('aria-labelledby','tpl-title');
    const heading = el('header'), title = el('h2','','Workspace templates');
    title.id = 'tpl-title';
    const close = button('×',()=>dialog.close(),'tpl-close');
    close.setAttribute('aria-label','Close workspace templates');
    heading.append(title,close);

    const main = el('div','tpl-main'), library = el('nav','tpl-library');
    library.setAttribute('aria-label','Template library');
    const content = el('div','tpl-content'), bottom = el('footer');
    const status = el('div','tpl-status'), actions = el('div','tpl-actions');
    status.setAttribute('role','status');
    bottom.append(status,actions);
    main.append(library,content);
    dialog.append(heading,main,bottom);
    let data, template, generation = 0, busy = false;
    const here = () => dialog.open && device === state.deviceKey && origin === state.workspaces.active &&
      !state.deviceDown && !state.device?.readOnly;
    const valid = n => dialog.open && generation === n;
    const lock = value => {
      busy = main.inert = actions.inert = close.disabled = value;
      dialog.setAttribute('aria-busy',String(value));
    };
    const notice = (message,error = false) => {
      status.textContent = message;
      status.classList.toggle('tpl-error',error);
    };
    const reset = () => {
      content.inert = false;
      content.replaceChildren();
      content.scrollTop = 0;
      actions.replaceChildren();
      notice('');
      return ++generation;
    };
    function fail(err,retry) {
      if (!dialog.open) return;
      lock(false);
      const message = String(err.message || err);
      notice(/(not a host method|not callable|unknown|no such|unsupported|not allowed|not available|not found|unrecognized).*ops:templates|ops:templates.*(unknown|not allowed|not available|unsupported|not found)/i.test(message)
        ? 'Templates need a newer host. Use the updater on that computer and restart the host once its sessions end.' : message,true);
      actions.replaceChildren(button('Close',()=>dialog.close()));
      if (retry && here()) actions.append(button('Review again',retry));
    }
    async function synced() {
      if (!here()) throw Error('The connection or workspace changed. Reopen Templates.');
      const sync = layoutSync(device);
      await sync.flush();
      const s = sync.status();
      if (!here() || !s.supported || s.pending || s.error || s.conflicts.length)
        throw Error('Check your connection and resolve any layout conflicts first.');
    }
    function renderLibrary() {
      const refocus = library.contains(document.activeElement);
      library.replaceChildren();
      const list = (name,items) => {
        library.append(el('h3','tpl-label',name));
        for (const item of items) {
          const row = button('',()=>review(item),'tpl-item');
          row.setAttribute('aria-pressed',String(item.id === template?.id));
          row.dataset.template = item.id;
          row.append(el('strong','',item.title),el('span','',describe(item.plan)));
          library.append(row);
        }
      };
      list('Starters',data.starters);
      list('Saved here',data.items);
      if (!data.items.length) library.append(el('p','','Save a setup to reuse it in another project.'));
      library.append(button('＋ Save current workspace',capture,'tpl-save'));
      if (refocus) library.querySelector('[aria-pressed=true]')?.focus();
    }
    async function load() {
      const n = reset();
      notice('Opening library…');
      try {
        data = await tote.templateLibrary({op:'list'});
        if (valid(n)) review(data.starters[0]);
      } catch (err) { if (valid(n)) fail(err,load); }
    }
    async function capture() {
      const n = reset();
      notice('Checking the active workspace…');
      try {
        await synced();
        if (!valid(n)) return;
        const r = await tote.opsTemplates({op:'capture'},device);
        if (valid(n) && here()) edit('save',{plan:r.plan,title:activeWorkspace().name},r.omitted);
        else if (valid(n)) fail(Error('The active workspace changed. Reopen Templates.'));
      } catch (err) { if (valid(n)) fail(err,capture); }
    }
    function edit(op,item,omitted = []) {
      reset();
      const remove = op === 'delete', copy = op === 'save' && !!item.id;
      const heading = remove ? 'Delete template?' : copy ? 'Duplicate template' :
        op === 'edit' ? 'Edit template' : 'Save current workspace';
      const field = el('input','tpl-name');
      field.type = 'text'; field.maxLength = 80;
      field.value = copy ? item.title.slice(0,73)+' copy' : item.title.slice(0,80);
      content.append(el('h3','tpl-heading',heading));
      if (remove) content.append(el('p','','Only “'+item.title+'” will leave this library. Your workspaces and sessions will stay open.'));
      else {
        const label = el('label','tpl-field','Template name');
        label.append(field);
        content.append(label,el('p','','Saved on this computer. Includes group names, split positions, tool choices and relative file paths. Excludes chat links, terminal history and unsaved edits.'));
        if (omitted.length) content.append(el('p','tpl-error',quantity(omitted.length,'pane')+' skipped. Only known tools and portable document paths can be saved.'));
      }
      const plan = structuredClone(item.plan);
      for (const g of plan.groups) {
        const row = el('div','tpl-summary');
        const leaves = T.leaves(g.tree);
        const names = leaves.map(l=>l.path || l.profileId || l.providerId || 'Files');
        row.append(diagram(g.tree),el('strong','',g.name),el('span','',names.join(' · ')));
        content.append(row);
        if (remove) continue;
        for (const [i,l] of leaves.entries()) {
          const cli = l.kind === 'term';
          if (!cli && l.kind !== 'web') continue;
          const key = cli ? 'profileId' : 'providerId';
          const tools = cli ? state.profiles : state.providers;
          const field = el('div','tpl-tools');
          const label = g.name+' · '+typeName[l.kind]+' '+(i+1);
          const select = el('select');
          select.setAttribute('aria-label',label);
          if (!tools.some(p=>p.id === l[key])) select.add(new Option(l[key]+' (missing)',l[key]));
          for (const p of tools) select.add(new Option(p.name,p.id));
          select.value = l[key];
          select.onchange = ()=>{
            l[key] = select.value;
            names[i] = l[key];
            row.lastChild.textContent = names.join(' · ');
          };
          const role = el('input','tpl-name');
          role.maxLength = 80;
          role.value = l.role || '';
          role.placeholder = cli ? 'Session name (optional)' : 'Label in preview (optional)';
          role.setAttribute('aria-label',label+' '+(cli ? 'session name' : 'preview label'));
          role.oninput = ()=>{
            if (role.value.trim()) l.role = role.value.trim();
            else delete l.role;
          };
          field.append(el('span','',typeName[l.kind]),select,role);
          content.append(field);
        }
      }
      const save = button(remove ? 'Delete' : 'Save template',async()=>{
        if (busy || !dialog.open) return;
        if (!remove && !model.title(field.value.trim())) {
          notice('Enter a name of up to 80 characters.',true); field.focus(); return;
        }
        lock(true);
        try {
          const request = op === 'save' ? {op} : {op,id:item.id,revision:item.revision};
          if (!remove) Object.assign(request,{title:field.value,plan});
          data = await tote.templateLibrary(request);
          lock(false);
          if (dialog.open) {
            review(data.items.find(x=>x.id === data.selected) || data.starters[0]);
            library.querySelector('[aria-pressed=true]')?.focus();
          }
        } catch (err) { lock(false); notice(err.message,true); field.focus(); }
      },remove ? 'tpl-delete' : 'tpl-primary');
      const cancel = button('Cancel',()=>review(template));
      actions.append(cancel,save);
      if (!remove) {
        field.onkeydown = e=>{ if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); save.click(); } };
        field.focus(); field.select();
      } else cancel.focus();
    }
    function review(item) {
      const n = reset();
      template = item;
      renderLibrary();
      const head = el('div','tpl-head'), subtitle = el('p','tpl-intro',item.description ||
        'Open a fresh copy of these groups. Existing sessions and edits stay in place.');
      head.append(el('h3','tpl-heading',item.title));
      if (!item.description) head.append(button('Edit',()=>edit('edit',item)));
      head.append(button('Duplicate',()=>edit('save',item)));
      if (!item.description) head.append(button('Delete',()=>edit('delete',item)));
      const label = el('label','tpl-destination','Add groups to');
      const dest = el('select');
      dest.id = 'tpl-destination';
      for (const w of state.workspaces.list) {
        const option = el('option','',w.name+(w.host ? ' · SSH '+w.host : '')+(w.id === origin ? ' (current)' : ''));
        option.value = w.id;
        dest.append(option);
      }
      dest.value = wsId;
      dest.onchange = () => { wsId = dest.value; review(item); $('#tpl-destination')?.focus(); };
      label.append(dest,el('span','tpl-device',state.device?.name || 'This computer'));
      content.append(head,subtitle,label);
      const grid = el('div','tpl-grid');
      content.append(grid);
      const retry = ()=>review(item);
      notice('Checking tools and files…');
      (async()=>{
        await synced();
        if (!valid(n)) return;
        const info = await tote.opsTemplates({op:'preview',plan:item.plan,wsId},device);
        if (!valid(n)) return;
        if (!here() || info.wsId !== wsId) throw Error('The workspace changed. Reopen Templates.');
        choices(item,info,grid,retry);
      })().catch(err=>{ if (valid(n)) fail(err,retry); });
    }
    function choices(item,info,grid,retry) {
      const plan = item.plan, leaves = panes(plan), selected = new Set();
      const fields = [], workflow = el('select'), detail = el('details','tpl-details');
      const go = button('Add groups',apply,'tpl-primary');
      go.id = 'tpl-apply';
      const unavailable = info.checks.filter(x=>x.reason).length;
      const terminals = leaves.filter((l,i)=>l.kind === 'term' && !info.checks[i].reason);
      const chosen = () => info.workflows.find(w=>w.id === workflow.value);
      let reviewed, read = 0;
      function update() {
        selected.clear();
        fields.forEach((f,i)=>{ if (f.checked && !f.disabled) selected.add(i); });
        const count = model.selected(plan,selected).length;
        const runs = [...selected].filter(i=>leaves[i].kind === 'term').length;
        const steps = chosen()?.count;
        go.disabled = !count || (!!steps && reviewed !== workflow.value);
        go.textContent = count ? 'Add '+quantity(count,'group')+(runs ? ' & start '+quantity(runs,'terminal') : '') : 'Add groups';
        notice([quantity(selected.size,'pane'),quantity(runs,'terminal')+' to start',steps && quantity(steps,'task')+' to queue',
          unavailable && unavailable+' unavailable'].filter(Boolean).join(' · '));
      }
      let slot = 0;
      for (const g of plan.groups) {
        const card = el('fieldset','tpl-group'), legend = el('legend');
        legend.append(diagram(g.tree),el('strong','',g.name));
        card.append(legend);
        for (const l of T.leaves(g.tree)) {
          const i = slot++, {name,reason} = info.checks[i];
          const row = el('label','tpl-choice');
          const check = el('input');
          check.type = 'checkbox';
          check.dataset.slot = String(i);
          check.checked = !reason && l.kind !== 'term';
          check.disabled = !!reason;
          check.onchange = update;
          fields.push(check);
          const text = el('span','tpl-choice-name');
          text.append(el('strong','',l.role || name));
          const detail = [l.role && name,l.kind !== 'files' && typeName[l.kind],reason].filter(Boolean);
          if (detail.length) text.append(el('span',reason ? 'tpl-error' : '',detail.join(' · ')));
          row.append(check,text);
          card.append(row);
        }
        grid.append(card);
      }
      if (terminals.length) {
        const hint = el('div','tpl-hint','Check a terminal to start a new session. No prompts are sent.');
        const all = button('Select all terminals',()=>{
          const boxes = fields.filter((f,i)=>!f.disabled && leaves[i].kind === 'term');
          const select = !boxes.every(f=>f.checked);
          for (const box of boxes) box.checked = select;
          update();
        });
        const syncLabel = ()=>{ all.textContent = fields.every((f,i)=>f.disabled || leaves[i].kind !== 'term' || f.checked)
          ? 'Clear terminals' : 'Select all terminals'; };
        all.addEventListener('click',syncLabel);
        grid.addEventListener('change',syncLabel);
        hint.append(all);
        content.append(hint);
      }
      const section = el('div','tpl-flow');
      const label = el('label','tpl-field','Workflow');
      workflow.id = 'tpl-workflow';
      const none = el('option','','No tasks');
      none.value = ''; workflow.append(none);
      for (const w of info.workflows) {
        const opt = el('option','',w.title+' · '+quantity(w.count,'step')+
          (w.id === 'starter-'+item.workflow ? ' (suggested)' : ''));
        opt.value = w.id;
        workflow.append(opt);
      }
      workflow.onchange = async()=>{
        const option = chosen(), ticket = ++read, n = generation;
        reviewed = null;
        detail.hidden = !option;
        detail.replaceChildren();
        update();
        if (option) {
          notice('Loading workflow steps…');
          let w;
          try {
            w = await tote.opsTemplates({op:'workflow',token:info.token,wsId,workflow:option.id},device);
          } catch (err) {
            if (valid(n) && ticket === read) fail(err,retry);
            return;
          }
          if (!valid(n) || ticket !== read) return;
          reviewed = option.id;
          detail.append(el('summary','','Queue for review in Tasks. Each send needs approval.'));
          const steps = el('ol');
          for (const s of w.steps) {
            const li = el('li');
            li.append(el('strong','',s.title),el('p','',s.body));
            steps.append(li);
          }
          detail.append(steps);
          detail.open = true;
        }
        update();
      };
      detail.hidden = true;
      label.append(workflow);
      section.append(label,detail);
      content.append(section);
      actions.append(button('Cancel',()=>dialog.close()),go);
      update();

      async function apply() {
        if (busy || go.disabled || !dialog.open) return;
        lock(true);
        notice('Adding groups…');
        let submitted = false, result;
        try {
          await synced();
          if (!dialog.open) return;
          const sizes = sizesFor(model.selected(plan,selected));
          submitted = true;
          result = await tote.opsTemplates({op:'apply',token:info.token,wsId,slots:[...selected],
            sizes,workflow:workflow.value || null},device);
        } catch (err) {
          if (submitted) {
            content.inert = true;
            fail(Error(err.message+' Check the destination and Sessions before adding another copy.'));
          } else fail(err,retry);
          return;
        }
        const message = [quantity(result.groups,'group')+' added to '+info.name,
          result.started && quantity(result.started,'terminal')+' started',
          result.taskCount && quantity(result.taskCount,'task')+' queued',
          result.failed.length && 'Could not start '+result.failed.map(i=>info.checks[i].name).join(', ')+'. Check Sessions.',
          result.failed.length && chosen() && 'Workflow skipped.',result.warning].filter(Boolean).join(' · ');
        try {
          await layoutSync(device).refresh();
          if (here() && result.group) {
            await reconcileViews(device);
            if (here() && wsId !== origin) await switchWorkspace(wsId);
            if (device === state.deviceKey && !state.deviceDown && state.workspaces.active === wsId &&
                groups().some(g=>g.id === result.group)) switchGroup(result.group);
          }
        } catch { toast('Refresh the destination to see the new groups.','error'); }
        lock(false);
        dialog.close();
        toast(message,result.failed.length || result.warning ? 'error' : '');
        if (device === state.deviceKey && state.workspaces.active === wsId) focusActivePaneContent();
      }
    }
    dialog.oncancel = e=>{ if (busy) e.preventDefault(); };
    dialog.onclose = ()=>{ generation++; dialog.remove(); };
    document.body.append(dialog);
    dialog.showModal();
    load();
  }
  $('#btn-templates').onclick = $('#w-templates').onclick = ()=>open();
  window.TeamTemplates = {open};
})();
