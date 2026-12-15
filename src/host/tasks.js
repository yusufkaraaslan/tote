// The queue belongs to the same host as its PTYs. Every change is checked
// against the task revision the viewer read. No timer, reconnect, hook,
// completion or workflow can write to a terminal.
const fs = require('node:fs'), path = require('node:path');
const {randomUUID,createHash} = require('node:crypto');
const Data = require('./taskData');
const {screenText,screenHash} = require('./sessions');
const Model = require('../shared/tasks');
const defaults = require('../../config/cli-profiles.json');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const {scope} = require('../main/downloads');
const knownProfile = profile => defaults.some(p => p.command && profile.id === p.id && profile.command === p.command &&
  JSON.stringify(p.args) === JSON.stringify(profile.args || []));
const text = (s='') => typeof s === 'string' ? s.replace(/\r\n?/g,'\n').trim() : null;
const step = data => ({title:text(data?.title),body:text(data?.body)});
const changed = () => Error('This task changed in another viewer. Reopen it to review the latest version.');
function item(list,id,revision) {
  const value = list.find(t=>t.id===id);
  if (!value) throw Error('This item is no longer available.');
  if (revision !== undefined && value.revision !== revision) throw changed();
  return value;
}
function summary(task) {
  const {id,wsId,revision,title,priority,agent,dueAt,createdAt,updatedAt,status,after,parent,scope,space} = task;
  return {id,wsId,revision,title,priority,agent,dueAt,createdAt,updatedAt,status,after,parent,scope,space};
}
function summaryList(data) { return data.tasks.map(summary); }
function publicTask(task,spaces,queue,sessions) {
  const {scope, ...publicData} = task;
  const same = spaces.get(task.wsId) === scope;
  const meta = task.agent && sessions.map.get(task.agent.id)?.meta;
  const detached = !!task.agent && (!meta?.alive || meta.runId !== task.agent.runId || meta.wsId !== task.wsId);
  const waitingFor = task.after && queue.get(task.after)?.status !== 'done' ? queue.get(task.after)?.title || 'Previous step' : null;
  const later = !!task.dueAt && Date.now() < task.dueAt;
  const hint = task.status === 'active' && !detached && meta?.attention?.kind || null;
  const agent = task.agent && !detached && !Model.closed(task) ? {...task.agent,title:meta.title} : task.agent;
  return {...publicData,agent,missing:!same,detached,waitingFor,later,hint};
}
function editable(task,data,session) {
  const fields = {...step(data),context:text(data.context),dueAt:data.dueAt ?? null,priority:!!data.priority,agent:session};
  if (!Data.step(fields) || !Data.string(fields.context,24000,true) || (fields.dueAt!==null && !Data.time(fields.dueAt)))
    throw Error('Check the title, instructions, date and context. Remove terminal control characters.');
  Object.assign(task,fields);
}

class Tasks {
  constructor(host) {
    this.host = host;
    this.cfg = host.cfg;
    this.tickets = new Map();
  }
  cancel(viewer) { this.tickets.delete(viewer); }
  summarize(tasks) {
    const spaces = new Map(this.host.workspace.list().map(s=>[s.id,scope(s)]));
    const queue = new Map(tasks.map(t=>[t.id,t]));
    return tasks.map(t=>publicTask(t,spaces,queue,this.host.sessions));
  }
  snapshot() {
    // Polling the Inbox must not repeatedly parse a large task history.
    // Cache metadata only. Detailed reads and all writes use ConfigStore.
    const file = path.join(this.cfg.getDir(),'tasks.json');
    const stat = fs.statSync(file,{throwIfNoEntry:false,bigint:true});
    const tag = stat && [stat.dev,stat.ino,stat.size,stat.ctimeNs,stat.mtimeNs].join('/');
    if (!tag || !this.cache || this.cache.tag !== tag) this.cache = {tag,items:summaryList(this.cfg.getTasks())};
    return this.summarize(this.cache.items);
  }
  save(data) {
    if (data.tasks.length > Data.MAX_TASKS || data.workflows.length > Data.MAX_WORKFLOWS || !Data.valid(data))
      throw Error('Check task fields and available space. The queue has room for 500 tasks, 50 workflows and 4 MB in total.');
    this.cfg.saveTasks(data);
    this.cache = null;
  }
  assign(ctx,space,agent) {
    if (agent == null) return null;
    const session = this.host.operations.session(ctx,{id:agent.id,runId:agent.runId,wsId:space.id});
    const m = session.meta;
    if (!m.alive || !m.taskInput || m.taskScope !== scope(space))
      throw Error('Choose a live supported agent in this workspace. A shell cannot receive a task.');
    return {id:m.id,runId:m.runId,title:m.title};
  }
  add(ctx,data,req) {
    const space = this.host.workspace.space(req.wsId);
    if (!space || !Data.id(req.id)) throw Error('Select a workspace and reopen New task.');
    if (data.tasks.some(t=>t.id===req.id)) throw Error('That request was saved already. Refresh the queue.');
    const steps = req.op === 'queue' && Array.isArray(req.steps) && req.steps.length <= 12 ?
      req.steps.map(step) : req.op === 'create' ? [step(req)] : [];
    if (!Data.steps(steps)) throw Error('Include a title and at least one step. A workflow holds up to 12 steps.');
    const agent = this.assign(ctx,space,req.agent);
    const parent = req.parent ? item(data.tasks,req.parent).id : null;
    let first, after = null;
    for (const instructions of steps) {
      const task = {id:first ? randomUUID() : req.id,wsId:space.id,space:space.name,scope:scope(space),after,parent,
        createdAt:Date.now(),result:'',status:'queued',history:[]};
      editable(task,{...instructions,priority:req.priority,dueAt:first ? null : req.dueAt,context:first ? '' : req.context},agent);
      Data.record(task,'created');
      data.tasks.push(task);
      first ||= task;
      after = task.id;
    }
    this.save(data);
    return {id:first.id,count:steps.length};
  }
  editWorkflow(data,req) {
    const w = req.revision ? item(data.workflows,req.id,req.revision) : null;
    if (req.op === 'deleteWorkflow') {
      if (!w) throw changed();
      data.workflows.splice(data.workflows.indexOf(w),1);
    } else {
      if (!Data.title(req.title) || !Array.isArray(req.steps) || req.steps.length>12) throw Error('Name this workflow and review its steps.');
      const steps = req.steps.map(step);
      if (!Data.steps(steps)) throw Error('Give each step a title.');
      const next = {id:w?.id || randomUUID(),revision:randomUUID(),title:text(req.title),steps};
      if (w) data.workflows[data.workflows.indexOf(w)] = next;
      else data.workflows.push(next);
    }
    this.save(data);
    return {ok:true};
  }
  call(ctx,req) {
    if (ctx.viewer.readOnly) throw Error('Read-only viewers cannot open tasks.');
    if (!req || typeof req.op !== 'string') throw Error('Choose a task action.');
    const data = this.cfg.getTasks();
    if (req.op === 'workflows') return data.workflows;
    if (req.op === 'workflow' || req.op === 'deleteWorkflow') return this.editWorkflow(data,req);
    if (req.op === 'create' || req.op === 'queue') return this.add(ctx,data,req);
    if (req.op !== 'get' && !Data.id(req.revision)) throw changed();
    const task = item(data.tasks,req.id,req.revision);
    if (req.op === 'get') return this.summarize(data.tasks).find(t=>t.id===task.id);
    if (req.op === 'delete' && Model.closed(task)) {
      if (data.tasks.some(t=>t.after===task.id && !Model.closed(t))) throw Error('Finish or unlink the next step first.');
      data.tasks.splice(data.tasks.indexOf(task),1);
      this.save(data);
      return {ok:true};
    }
    if (Model.closed(task)) throw Error('This task is already closed.');
    if (req.op === 'prepare' || req.op === 'send') return this.dispatch(ctx,data,task,req);
    switch (req.op) {
      case 'edit': {
        const space = this.host.workspace.space(task.wsId);
        if (task.status !== 'queued' || !space || scope(space)!==task.scope)
          throw Error('Only queued tasks in their original workspace can be edited. Create a follow-up instead.');
        editable(task,req,this.assign(ctx,space,req.agent));
        if (req.unlink === true) task.after = null;
        Data.record(task,'edited');
        break;
      }
      case 'start':
        if (task.status !== 'sending' && task.status !== 'queued') throw changed();
        if (task.status === 'queued') this.checkQueue(task,data);
        task.status = 'active';
        Data.record(task,'started');
        break;
      case 'note':
      case 'review':
      case 'done': {
        if (!['active','review'].includes(task.status) && req.op !== 'note') throw Error('Check delivery and mark the task started first.');
        const result = text(req.result);
        if (!Data.string(result,12000,true)) throw Error('Shorten the result or remove control characters.');
        task.result = result;
        if (req.op !== 'note') task.status = req.op;
        Data.record(task,req.op === 'note' ? 'noted' : req.op);
        break;
      }
      case 'cancel':
        task.status = 'cancelled';
        Data.record(task,'cancelled');
        break;
      default: throw Error('Unknown task action.');
    }
    this.save(data);
    return {id:task.id};
  }
  checkQueue(task,data) {
    if (task.status !== 'queued') throw changed();
    if (task.dueAt > Date.now()) throw Error('This step is scheduled for later. Edit its time to start earlier.');
    if (task.after && !data.tasks.some(t=>t.id===task.after && t.status==='done'))
      throw Error('Complete the previous step or unlink it explicitly.');
    if (scope(this.host.workspace.space(task.wsId)) !== task.scope) throw Error('The workspace folder has changed. Review the task first.');
    if (task.agent && data.tasks.some(t=>t.agent?.runId===task.agent.runId && (t.status==='active' || t.status==='sending')))
      throw Error('Another task is in progress here. Review that task before starting this one.');
  }
  destination(ctx,data,task) {
    this.checkQueue(task,data);
    if (!task.agent || ctx.wsId !== task.wsId || ctx.viewer.wsId !== task.wsId) throw Error('Open the assigned workspace and agent first.');
    const session = this.host.operations.session(ctx,{...task.agent,wsId:task.wsId});
    if (!session.meta.alive || !session.meta.taskInput || session.meta.taskScope !== task.scope || !session.subs.has(ctx.viewer.id))
      throw Error('Reopen the assigned agent and wait for its terminal to connect.');
    if (session.meta.working || session.meta.attention || session.meta.permission)
      throw Error('Check the agent’s current request or finish reviewing its previous turn first.');
    if (!session.mirror.modes.bracketedPasteMode)
      throw Error('This terminal is not accepting protected paste. Review the terminal and copy the prompt manually.');
    return session;
  }
  async dispatch(ctx,data,task,req) {
    const viewer = ctx.viewer.id;
    const s = this.destination(ctx,data,task);
    const message = Model.prompt(task);
    if (req.op === 'prepare') {
      const token = randomUUID();
      // Read the host grid, including when the viewer hasn't finished replay.
      // Store the digest only. The excerpt never enters the saved prompt.
      const screen = screenText(s,16,4000);
      if (!screen.trim()) throw Error('The terminal is blank. Wait for the agent prompt before previewing.');
      this.tickets.set(viewer,{token,id:task.id,revision:task.revision,hash:hash(message),agentName:s.meta.title,screen:screenHash(s),
        until:Date.now()+90000,epoch:s.inputEpoch,last:s.meta.lastEventAt});
      return {token,message,screen};
    }
    const ticket = this.tickets.get(viewer);
    this.cancel(viewer);
    const valid = () => ticket && ticket.token === req.token && ticket.id === task.id &&
      ticket.revision === task.revision && s.meta.title === ticket.agentName && ticket.hash === hash(message) && req.message === message &&
      Date.now() < ticket.until && s.inputEpoch === ticket.epoch && s.meta.lastEventAt === ticket.last && screenHash(s) === ticket.screen;
    if (!valid()) throw Error('Preview expired, the screen changed or input changed. Check the agent and preview again.');
    // No untrusted terminal control codes are allowed in message. Compose a
    // single protected paste and Enter only after a separate user confirmation.
    const input = {id:task.agent.id,runId:task.agent.runId,wsId:task.wsId,attentionId:null,
      data:'\x1b[200~'+message+'\x1b[201~\r',inputId:ticket.token};
    let reserved;
    await this.host.sessions.submit(input,ctx.viewer,() => {
      const fresh = this.cfg.getTasks();
      const current = item(fresh.tasks,task.id,task.revision);
      if (this.destination(ctx,fresh,current)!==s || !valid() || Model.prompt(current)!==message)
        throw Error('The destination changed during review.');
      // Persist uncertainty BEFORE touching the PTY. Lost receipts and
      // restarts leave a visible check-delivery state, never a retry.
      current.status = 'sending';
      Data.record(current,'prepared');
      this.save(fresh);
      reserved = current.revision;
    });
    const fresh = this.cfg.getTasks();
    const current = item(fresh.tasks,task.id,reserved);
    current.status = 'active';
    Data.record(current,'sent');
    this.save(fresh);
    return {id:task.id,accepted:true};
  }
}
module.exports = {Tasks,scope,knownProfile};
