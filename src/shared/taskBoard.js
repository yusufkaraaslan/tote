// UI shared by desktop and phone. Readers receive an explicit device key.
// A task body leaves its editor only on Save. Only Send now consumes the
// host's short-lived preview token.
(function(root) {
  const el = (tag,cls,text) => {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    if (text != null) item.textContent = text;
    return item;
  };
  const time = value => new Date(value).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
  const localTime = value => value ? new Date(value-new Date(value).getTimezoneOffset()*60000).toISOString().slice(0,16) : '';
  const agentName = row => row ? row.title+' · '+row.runId.slice(-6) : 'Unassigned';
  const label = (name,field) => {
    const box = el('label','task-field');
    box.append(el('span','',name),field);
    return box;
  };
  const field = (name,value,max,rows) => {
    const node = el(rows ? 'textarea' : 'input','task-'+name);
    node.name = name;
    node.value = value || '';
    node.maxLength = max;
    node.autocomplete = 'off';
    if (rows) node.rows = rows;
    return node;
  };
  const options = (select,entries,value) => {
    select.replaceChildren(...entries.map(([v,name])=>new Option(name,v)));
    if (entries.some(([v])=>v===value)) select.value = value;
  };
  const errorText = error => {
    const detail = (error?.message || '').replace(/^Error invoking remote method '[^']+': Error: /,'');
    if (/Not a host method|Not callable from another device/.test(detail))
      return 'Tasks needs a newer background host. Finish live sessions before updating the host.';
    return detail || 'Could not load this task. Try Refresh.';
  };
  const destination = task => ({id:task.id,revision:task.revision});
  function show({model,search,load,call,where,openAgent,review,copy,initial,terminalContext}) {
    const dialog = el('dialog','task-board');
    dialog.setAttribute('aria-label','Tasks');
    dialog.dataset.view = 'list';
    const header = el('div','task-header'), title = el('div','task-heading');
    const summary = el('p','task-muted','Loading tasks…'), content = el('div','task-panels');
    const sidebar = el('div','task-sidebar'), list = el('div','task-list');
    const main = el('div','task-main'), alert = el('div','task-alert'), filter = el('div','task-filters');
    const find = el('input','task-search');
    find.type = 'search';
    find.placeholder = 'Filter tasks or agents';
    find.setAttribute('aria-label',find.placeholder);
    alert.setAttribute('role','status');
    alert.hidden = true;
    const mobile = () => matchMedia('(max-width:760px)').matches;
    let data, active, view = 'list', busy = false, dirty = false, mode = 'open', confirming, timer;
    function edited(value) {
      dirty = value;
      dialog.toggleAttribute('data-unsaved', value);
    }
    let returnTo;
    function message(text='',warning=true) {
      alert.textContent = text;
      alert.hidden = !text;
      alert.classList.toggle('info',!warning);
    }
    function fail(e) { message(errorText(e)); }
    async function act(fn) {
      if (busy || !dialog.open || confirming) return;
      loading++;
      busy = true;
      message();
      dialog.setAttribute('aria-busy','true');
      try { await fn(); } catch(e) { fail(e); }
      finally { busy = false; dialog.removeAttribute('aria-busy'); }
    }
    function button(text,cls,fn) {
      const b = el('button',cls,text);
      b.type = 'button';
      b.onclick = () => act(fn);
      return b;
    }
    function confirmAction(text,action,primary=false) {
      if (!dialog.open) return Promise.resolve(false);
      return new Promise(resolve=>{
        const box = el('dialog','task-confirm');
        box.setAttribute('aria-label',action);
        const cancel = el('button','','Go back'), yes = el('button',primary ? 'primary' : 'danger',action);
        const buttons = el('div','task-actions');
        confirming = box;
        cancel.onclick = () => box.close();
        yes.onclick = () => box.close('yes');
        buttons.append(cancel,yes);
        box.append(el('p','',text),buttons);
        dialog.append(box);
        box.onclose = () => { box.remove(); confirming = null; resolve(box.returnValue === 'yes'); };
        box.showModal();
        cancel.focus();
      });
    }
    async function leave() {
      if (dirty && !(await confirmAction('Discard your unsaved changes to this task?','Discard changes'))) return false;
      edited(false);
      return true;
    }
    function setView(type,task) {
      view = type;
      active = task;
      edited(false);
      dialog.dataset.view = view;
      main.replaceChildren();
      main.scrollTop = 0;
      back.hidden = view === 'list';
      if (view !== 'list') {
        main.tabIndex = -1;
        main.focus({preventScroll:true});
      }
      draw();
    }
    function detailTitle(name,sub) {
      const box = el('div','task-detail-title');
      box.append(el('h3','',name));
      if (sub) box.append(el('p','task-muted',sub));
      main.append(box);
    }
    async function goBack() {
      if (!await leave()) return;
      if ((view === 'edit' || view === 'send') && returnTo) return inspect(returnTo);
      if (view !== 'list') return overview();
      dialog.close();
    }
    const back = button('‹ Back','task-back',goBack);
    const start = button('New task','primary task-new',async()=>{if (await leave()) edit({});});
    const templates = button('Workflows','task-workflows',async()=>{if (await leave()) await workflows();});
    const reload = button('Refresh','task-refresh',async()=>{
      if (!await leave()) return;
      await refresh();
      if (active?.id && view==='detail') await inspect(active); else overview();
    });
    reload.setAttribute('aria-label','Refresh tasks');
    reload.title = 'Refresh tasks';
    start.disabled = templates.disabled = true;
    const close = button('×','task-close',async()=>{if (await leave()) dialog.close();});
    close.setAttribute('aria-label','Close tasks');
    title.append(el('h2','','Tasks'),summary);
    header.append(back,title,templates,reload,start,close);
    sidebar.append(find,filter,list);
    content.append(sidebar,main);
    dialog.append(header,alert,content);
    for (const [id,text] of [['open','Open'],['later','Later'],['closed','Closed']]) {
      const b = button(text,'',()=>{mode = id; draw();});
      b.dataset.filter = id;
      filter.append(b);
    }
    find.oninput = () => draw();
    dialog.oncancel = event => {event.preventDefault(); act(goBack);};
    main.oninput = () => { edited(true); };
    dialog.onclose = () => { clearInterval(timer); dialog.remove(); };
    dialog.addEventListener('keydown',event=>event.stopPropagation());
    function checkDevice(key) {
      const device = data.devices.find(d=>d.key===key);
      if (!device?.online) throw Error('This computer is offline. Reconnect and refresh the queue.');
      if (!Array.isArray(device.data.tasks)) throw Error(device.data.tasksUnavailable ?
        'The host could not read the task queue. Check its configuration before making changes.' : 'Tasks needs a newer host and full access.');
      return device;
    }
    const devices = () => data?.devices.filter(d=>d.online && Array.isArray(d.data?.tasks)) || [];
    function request(key,req) { checkDevice(key); return call(key,req); }
    let loading = 0;
    async function refresh() {
      const token = ++loading;
      const current = await load();
      if (token!==loading) return;
      const wasAvailable = !!devices().length;
      data = current;
      if (!dialog.open) throw Error('Tasks closed.');
      // A reconnected host can make a queue available again. Keep the
      // editor and any delivery review exactly as the person left them.
      if (view === 'list' && !busy && !dirty && !confirming && wasAvailable !== !!devices().length) overview();
      else draw();
    }
    function draw() {
      if (!data) return;
      const online = devices();
      const rows = data.tasks.filter(t=>t.device.online).sort(model.sort);
      const closed = rows.filter(model.closed).length;
      const later = rows.filter(t=>model.stage(t)==='later').length;
      const count = rows.length-closed;
      const awaiting = rows.filter(t=>['review','check'].includes(model.stage(t))).length;
      const unavailable = data.devices.length-online.length;
      summary.textContent = [count+' open',awaiting+' to check',later && later+' planned',unavailable && unavailable+(unavailable===1?' computer unavailable':' computers unavailable')].filter(Boolean).join(' · ');
      start.disabled = templates.disabled = !online.length;
      for (const b of filter.children) b.setAttribute('aria-pressed',String(b.dataset.filter===mode));
      const matches = search.query(find.value), previous = list.scrollTop;
      const visible = rows.filter(t=> (mode==='closed' ? model.closed(t) : mode==='later' ? model.stage(t)==='later' : !model.closed(t)) &&
        matches(t.title,t.agent?.title,t.workspace,t.device.name,model.label(t)));
      list.replaceChildren();
      let group;
      const labels = {check:'Needs attention',review:'Review',queue:'Ready to start',active:'In progress',later:'Planned',closed:'Closed'};
      for (const task of visible) {
        const section = model.stage(task);
        if (section!==group) list.append(el('h3','',labels[group=section]));
        const row = button('','task-row',async()=>{if(await leave()) await inspect(task);});
        row.dataset.taskId = task.id;
        row.dataset.stage = section;
        row.setAttribute('aria-current',String(task.id===active?.id && task.device.key===active.device.key));
        const detail = [task.workspace || task.space,task.device.name].join(' · ');
        const state = [task.priority && 'Priority',model.label(task),task.agent?.title].filter(Boolean).join(' · ');
        row.append(el('strong','',task.title),el('small','',detail),el('span','',state));
        list.append(row);
      }
      if (!visible.length) list.append(el('p','task-muted',find.value ? 'No matches.' : mode==='closed' ? 'No closed tasks.' :
        mode==='later' ? 'No scheduled or dependent tasks.' : 'Your open tasks will appear here.'));
      for (const device of data.devices) if (!online.includes(device)) {
        const status = !device.online ? 'Offline · current status unknown' : device.data.readOnly ? 'Terminal access only' :
          device.data.tasksUnavailable ? 'Queue could not be read' : 'Update the host after its sessions finish';
        list.append(el('p','task-unavailable',device.name+' · '+status));
      }
      list.scrollTop = previous;
    }
    function overview() {
      setView('list');
      if (!devices().length) {
        detailTitle('No available queue','Connect a computer with full access. Older hosts can be updated when their sessions finish.');
        return;
      }
      detailTitle('What needs doing?','Queue a task for an agent or prepare a series of steps. Each send and handoff is yours to review.');
      const actions = el('div','task-actions');
      actions.append(button('New task','primary',()=>edit({})),button('Browse workflows','',workflows));
      main.append(actions);
      const items = data.tasks.filter(t=>t.device.online && !model.closed(t)).sort(model.sort);
      if (items.length) {
        main.append(el('h4','','Up next'));
        for (const t of items.slice(0,4)) {
          const b = button('','task-suggestion',()=>inspect(t));
          b.append(el('strong','',t.title),el('small','task-muted',[model.label(t),t.workspace,t.device.name].join(' · ')));
          main.append(b);
        }
      } else {
        main.append(el('h4','','Start from a workflow'));
        for (const workflow of model.starter) {
          const b = button('','task-suggestion',()=>workflowForm(workflow));
          b.append(el('strong','',workflow.title),el('small','task-muted',workflow.steps.map(t=>t.title).join(' → ')));
          main.append(b);
        }
      }
    }
    function destinationFields(seed,lock=false) {
      const host = el('select','task-device'), space = el('select','task-space'), agent = el('select','task-agent');
      const scope = el('div','task-grid'), due = el('input','task-due'), priority = el('input','task-priority');
      const choose = el('label','task-option'), note = el('p','task-muted task-storage');
      const initialKey = seed.device?.key ?? seed.key ?? where.key;
      if ((lock || seed.context) && !devices().some(d=>d.key===initialKey))
        throw Error('The original computer is unavailable. Reconnect before sharing context.');
      options(host,devices().map(d=>[d.key,d.name]),initialKey);
      const preferred = seed.wsId || (initialKey===where.key ? where.wsId : null);
      function selectAgent(current) {
        const candidates = data.rows.filter(row=>row.device.key===host.value && row.wsId===space.value && row.alive && row.taskInput && !row.readOnly);
        options(agent,[['','Unassigned'],...candidates.map(r=>[r.runId,agentName(r)])],current || '');
        note.textContent = 'Saved on '+checkDevice(host.value).name+' for viewers with full access. Includes a previous version in the host backup. '+
          (!candidates.length ? 'Open a supported agent in this space to assign work.' : 'Saving does not send anything to an agent.');
      }
      function selectSpace(current,assigned) {
        const device = checkDevice(host.value);
        options(space,device.data.spaces.map(w=>[w.id,w.name]),current);
        selectAgent(assigned);
      }
      selectSpace(preferred,seed.agent?.runId);
      if (lock && (host.value!==initialKey || space.value!==preferred)) throw Error('The destination changed. Reopen this task.');
      host.disabled = space.disabled = lock;
      host.onchange = () => selectSpace();
      space.onchange = () => selectAgent();
      due.type = 'datetime-local';
      due.value = localTime(seed.dueAt);
      priority.type = 'checkbox';
      priority.checked = !!seed.priority;
      choose.append(priority,' Prioritize this work');
      scope.append(label('Computer',host),label('Workspace',space),label('Assign to',agent),label('Earliest start · local time',due));
      function read() {
        if (!space.value) throw Error('Choose a workspace.');
        const assignee = agent.value && data.rows.find(r=>r.device.key===host.value && r.wsId===space.value && r.runId===agent.value);
        if (agent.value && !assignee) throw Error('That session changed. Choose an agent again.');
        if (!due.validity.valid || due.value && !Number.isFinite(new Date(due.value).getTime())) throw Error('Check the start time.');
        return {wsId:space.value,agent:assignee ? {id:assignee.id,runId:assignee.runId} : null,
          dueAt:due.value ? new Date(due.value).getTime() : null,priority:priority.checked};
      }
      return {scope,choose,note,host,space,agent,read};
    }
    async function saved(key,response) {
      edited(false);
      find.value = '';
      mode = 'open';
      await refresh();
      const task = data.tasks.find(t=>t.device.key===key && t.id===response.id);
      if (task) {
        if (model.closed(task)) mode = 'closed';
        await inspect(task);
      } else overview();
    }
    function edit(seed,existing=false,from=null) {
      const dest = destinationFields(seed,existing);
      const title = field('title',seed.title,140);
      const body = field('body',seed.body,12000,4);
      const context = field('context',seed.context,24000,4);
      title.placeholder = 'What should the agent accomplish?';
      body.placeholder = 'Include constraints and how to check the result.';
      context.placeholder = 'Only include material this agent should see.';
      const unlink = el('input');
      unlink.type = 'checkbox';
      const unlinkOption = el('label','task-option');
      unlinkOption.append(unlink,' Start independently of '+seed.waitingFor);
      const id = existing ? seed.id : crypto.randomUUID();
      returnTo = existing ? seed : from;
      setView('edit',returnTo);
      detailTitle(existing ? 'Edit task' : from ? 'Hand off work' : 'New task', seed.source);
      const fields = el('div','task-form');
      fields.append(label('Task title',title),dest.scope,dest.choose,label('Instructions',body),label('Context to include',context));
      if (existing && seed.waitingFor) fields.append(unlinkOption);
      if (seed.detached) fields.append(el('p','task-unavailable','The original session ended. Choose a replacement or leave this unassigned.'));
      if (seed.agent && !dest.agent.value && !seed.detached)
        fields.append(el('p','task-unavailable','This session cannot be assigned. Check the selected destination before saving.'));
      const controls = el('div','task-actions');
      controls.append(button('Cancel','',goBack),button(existing ? 'Save changes' : 'Queue task','primary task-save',async()=>{
        if (!title.value.trim()) { title.focus(); throw Error('Give the task a title.'); }
        const key = dest.host.value, values = dest.read();
        const requestData = {op:existing?'edit':'create',id,revision:existing?seed.revision:undefined,
          title:title.value,body:body.value,context:context.value,unlink:unlink.checked,...values,
          parent:from?.device?.key===key ? from.id : null};
        const target = checkDevice(key);
        if (key!==(seed.device?.key ?? seed.key ?? where.key) && !await confirmAction(
          'Save these instructions and context on '+target.name+'? Viewers with full access to that computer can read them.','Save on '+target.name,true)) return;
        fields.inert = true;
        try { await saved(key,await request(key,requestData)); }
        finally { fields.inert = false; }
      }));
      main.append(fields,dest.note,controls);
      if (!mobile() && !existing) title.focus();
    }
    async function inspect(selected) {
      const key = selected.device.key;
      const device = checkDevice(key);
      const task = {...await request(key,{op:'get',id:selected.id}),device,workspace:selected.workspace};
      const agent = task.agent && data.rows.find(r=>r.device.key===key && r.id===task.agent.id && r.wsId===task.wsId && r.runId===task.agent.runId);
      const row = {device,wsId:task.wsId,...agent};
      const where = [task.workspace || task.space,device.name,agentName(task.agent)].join(' · ');
      const result = field('result',task.result,12000,3);
      result.placeholder = 'Record the result or what still needs checking.';
      const change = async (op,includeResult=true)=>{
        if (!includeResult && !await leave()) return;
        result.readOnly = true;
        try { await saved(key,await request(key,{...destination(task),op,result:result.value})); }
        finally { result.readOnly = false; }
      };
      setView('detail',task);
      const meta = el('div','task-meta'), controls = el('div','task-actions');
      meta.dataset.stage = model.stage(task);
      meta.append(el('span','',model.label(task)));
      if (task.priority) meta.append(el('span','','Priority'));
      if (task.dueAt) meta.append(el('time','',time(task.dueAt)));
      main.append(meta);
      detailTitle(task.title,where);
      if (task.status === 'sending') main.append(el('p','task-unavailable','Delivery is uncertain. Inspect the original terminal before marking this started or canceling the task. Tote will not retry it.'));
      if (task.missing) main.append(el('p','task-unavailable','The workspace was removed or its folder changed. Keep these notes or hand them to a new task.'));
      if (task.waitingFor && task.status==='queued') main.append(el('p','task-muted','Waiting for you to finish “'+task.waitingFor+'”.'));
      if (task.status==='queued' && !task.missing) {
        if (!task.later && !task.waitingFor && !task.detached && agent && !agent.readOnly)
          controls.append(button('Preview send','primary task-preview',async()=>{if (await leave()) await preview(task,agent);}));
        controls.append(button(task.agent && !task.detached ? 'Edit' : 'Edit or assign','task-edit',async()=>{if (await leave()) edit(task,true);}));
      }
      if (agent && !task.detached) controls.append(button('Open agent','task-open-agent',async()=>{
        if (await leave() && await openAgent(agent)) dialog.close();
      }));
      if (!task.missing && review) controls.append(button('Changes','task-changes',async()=>{
        if (!await leave()) return;
        await review(row);
      }));
      if (copy) controls.append(button('Copy prompt','task-copy',async()=>{
        await copy(model.prompt(task)); message('Copied the task prompt.',false);
      }));
      main.append(controls);
      if (task.body) main.append(el('h4','','Instructions'),el('pre','task-prose',task.body));
      if (task.context) {
        const context = el('details','task-included');
        context.append(el('summary','','Included context'),el('pre','task-prose',task.context));
        main.append(context);
      }
      if (task.status==='active' && task.hint) main.append(el('p','task-muted','Check the agent’s latest request or result against this task.'));
      const next = data.tasks.find(t=>t.device.key===key && t.after===task.id && !model.closed(t));
      const actions = el('div','task-actions');
      if (!model.closed(task)) {
        main.append(label('Result notes',result));
        actions.append(button('Save notes','task-save-notes',()=>change('note')));
        if (task.status==='sending' || task.status==='queued' && !task.later && !task.waitingFor && !task.missing)
          actions.append(button('Mark started','task-start',async()=>{
            if (await confirmAction('Record that work has started? This only updates the task. It sends no input.','Mark started',true)) await change('start',false);
          }));
        if (task.status==='active') actions.append(button('Move to review','task-to-review',()=>change('review')));
        if (task.status==='review' || task.status==='active') actions.append(button('Mark done','primary task-done',async()=>{
          if (await confirmAction('Have you checked this result? '+(next?'This unlocks “'+next.title+'” without sending it.':'This closes the task and saves your notes.'),'Mark done',true))
            await change('done');
        }));
      } else if (task.result) main.append(el('h4','','Result'),el('pre','task-prose',task.result));
      actions.append(button(task.result ? 'Hand off result' : 'Follow up','task-follow',async()=>{
        if (!await leave()) return;
        edit({device,wsId:task.wsId,source:'From “'+task.title+'” · '+device.name,
          context:task.result ? 'Result of '+task.title+'\n'+task.result : ''},false,task);
      }));
      main.append(actions);
      if (next) {
        const link = button('Next step · '+next.title,'task-next',async()=>{if(await leave()) await inspect(next);});
        main.append(link);
      }
      const history = el('details','task-history');
      history.append(el('summary','','History · '+task.history.length));
      for (const event of task.history.slice().reverse())
        history.append(el('p','task-muted',[time(event.at),model.actions[event.type],event.agent].filter(Boolean).join(' · ')));
      main.append(history);
      const end = model.closed(task) ? 'Delete task' : 'Cancel task';
      main.append(button(end,'task-end',async()=>{
        if (!await confirmAction(model.closed(task) ? 'Remove this task and its history? The host backup can retain a previous version.' :
          'Cancel this task? Its history stays available. Any running agent keeps working.',end)) return;
        await change(model.closed(task)?'delete':'cancel',false);
      }));
    }
    async function preview(task,agent) {
      const key = task.device.key;
      if (!await openAgent(agent)) throw Error('Could not open the assigned agent. Check its terminal first.');
      if (!dialog.open) return;
      const ticket = await request(key,{op:'prepare',...destination(task)});
      if (!ticket?.token || ticket.message !== model.prompt(task)) throw Error('This task changed. Reopen it to check the new prompt.');
      returnTo = task;
      setView('send',task);
      detailTitle('Review before sending',[agentName(agent),task.workspace,task.device.name].join(' · '));
      const excerpt = ticket.screen || terminalContext?.(agent);
      if (excerpt) {
        const screen = el('pre','task-excerpt',excerpt);
        screen.tabIndex = 0;
        screen.setAttribute('role','region');
        screen.setAttribute('aria-label','Current terminal output');
        main.append(el('h4','','Recent terminal output · snapshot'),screen);
        screen.scrollTop = screen.scrollHeight;
      }
      main.append(el('p','task-muted','Check for an empty agent prompt. If a menu or question is open, go back. Tote will paste this message and press Enter once.'));
      main.append(el('pre','task-prompt',ticket.message));
      const controls = el('div','task-actions');
      const send = button('Send now','primary task-send',async()=>{
        send.disabled = true;
        let response;
        try {
          response = await request(key,{op:'send',...destination(task),token:ticket.token,message:ticket.message});
          if (!response?.accepted) throw Error('No delivery receipt.');
        } catch (error) {
          message(errorText(error)+' Delivery was not confirmed. Check the terminal and refresh the queue before doing anything else.');
          return;
        }
        await saved(key,response);
        message('The terminal accepted the message. Review the agent’s response before marking the task done.',false);
      });
      controls.append(button('Go back','',goBack),send);
      main.append(controls);
      controls.firstChild.focus({preventScroll:true});
    }
    async function workflows() {
      setView('workflows');
      detailTitle('Workflows','Prepare a repeatable queue. A step becomes available after you mark the previous one done. Nothing sends automatically.');
      main.append(button('Create workflow','primary task-add-workflow',()=>workflowForm({title:'',steps:[{title:'',body:''}]})));
      const add = (workflow,device) => {
        const b = button('','task-suggestion',()=>workflowForm(workflow,device));
        b.append(el('strong','',workflow.title),el('small','task-muted',workflow.steps.map(s=>s.title).join(' → ')));
        main.append(b);
      };
      main.append(el('h4','','Starting points'));
      for (const template of model.starter) add(template);
      for (const device of devices()) {
        try {
          const templates = await request(device.key,{op:'workflows'});
          if (!templates.length) continue;
          main.append(el('h4','','Saved on '+device.name));
          for (const template of templates) add(template,device);
        } catch (e) { fail(e); }
      }
    }
    function workflowForm(workflow,device) {
      const dest = destinationFields({device});
      const title = field('workflow-name',workflow.title,140);
      const container = el('div','task-steps'), body = el('div','task-form');
      const controls = el('div','task-actions');
      returnTo = null;
      setView('workflow');
      detailTitle('Plan a workflow','Each step becomes a task. You can reassign each one before sending. Instructions and notes never transfer between steps automatically.');
      const add = button('Add step','task-add-step',()=>{append({}); edited(true);});
      function redraw() {
        for (const [i,node] of [...container.children].entries()) {
          node.querySelector('h4').textContent = 'Step '+(i+1);
          node.querySelector('button').disabled = container.children.length===1;
        }
        add.disabled = container.children.length >= 12;
      }
      function append(step) {
        const item = el('div','task-step');
        const head = el('div','task-actions');
        head.append(el('h4'),button('Remove','',()=>{item.remove();redraw(); edited(true);}));
        item.append(head,label('Task title',field('title',step.title,140)),label('Instructions',field('body',step.body,12000,3)));
        container.append(item);
        redraw();
      }
      for (const step of workflow.steps) append(step);
      function steps() {
        const list = [...container.children].map(row=>({title:row.querySelector('input').value,body:row.querySelector('textarea').value}));
        if (list.some(s=>!s.title.trim())) throw Error('Give every step a title first.');
        return list;
      }
      const id = crypto.randomUUID();
      const save = button(workflow.id?'Update workflow':'Save workflow','task-template-save',async()=>{
        const key = dest.host.value;
        if (!title.value.trim()) throw Error('Give the workflow a name.');
        if (!await confirmAction('Save the workflow name, step titles and instructions on '+checkDevice(key).name+'? This saves a reusable template without assignments or schedules.','Save workflow',true)) return;
        body.inert = true;
        try {
          await request(key,{op:'workflow',id:workflow.id,revision:workflow.revision,title:title.value,steps:steps()});
          edited(false);
          await workflows();
          message('Workflow saved. Open it whenever you want to queue work.',false);
        } finally { body.inert = false; }
      });
      if (workflow.id) dest.host.disabled = true;
      controls.append(save,button('Queue steps','primary task-queue-steps',async()=>{
        const key = dest.host.value;
        const entries = steps();
        if (!await confirmAction('Queue '+entries.length+' tasks on '+checkDevice(key).name+'? This creates the tasks without sending them.','Queue steps',true)) return;
        body.inert = true;
        try { await saved(key,await request(key,{op:'queue',id,steps:entries,...dest.read()})); }
        finally { body.inert = false; }
      }));
      body.append(label('Workflow name',title),dest.scope,dest.choose,container,add);
      main.append(body,dest.note,controls);
      if (workflow.id) main.append(button('Delete workflow','task-end',async()=>{
        if (!await confirmAction('Delete this saved workflow? Existing queued tasks stay in place.','Delete workflow')) return;
        await request(device.key,{op:'deleteWorkflow',...destination(workflow)});
        await workflows();
      }));
    }
    document.body.append(dialog);
    dialog.showModal();
    const launch = async intent=>{
      await refresh();
      if (intent?.create) edit(intent.create);
      else if (intent?.task) await inspect(intent.task);
      else overview();
    };
    act(async()=>{
      try { await launch(initial); }
      catch (error) { if (data) overview(); throw error; }
    });
    // Refresh the list only. Never replace a task under review, overwrite
    // an editor, or renew a send ticket while its recipient is being checked.
    timer = setInterval(()=>{
      if (dialog.open && !document.hidden && !busy && !confirming && !dirty && view==='list' &&
          !list.contains(document.activeElement)) refresh().catch(fail);
    },15000);
    return {
      dialog,back:()=>{if (confirming) confirming.close(); else act(goBack);},
      launch:options=>act(async()=>{if(await leave()) await launch(options);}),
    };
  }
  const api = {show};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ToteTaskBoard = api;
})(typeof window === 'undefined' ? globalThis : window);
