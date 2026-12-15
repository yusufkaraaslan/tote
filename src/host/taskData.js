// Validate both copied data and the JSON read after a crash. Only bounded
// fields belong in the queue or in a handoff to an agent.
const {randomUUID} = require('node:crypto');
const {actions,statuses} = require('../shared/tasks');
const LIMIT = 4 * 1024 * 1024, MAX_TASKS = 500, MAX_WORKFLOWS = 50;
const string = (s,max,blank=false) => typeof s === 'string' && s.length <= max &&
  (blank || !!s.trim()) && !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(s);
const title = (s,n=140) => string(s,n) && !/[\n\t]/.test(s);
const id = s => typeof s === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(s);
const time = t => Number.isSafeInteger(t) && t >= 0 && t <= 8640000000000000;
const unique = values => new Set(values).size === values.length;
function step(step) {
  return step && title(step.title) && string(step.body,12000,true);
}
function steps(value) {
  return Array.isArray(value) && value.length >= 1 && value.length <= 12 && value.every(step);
}
function event(e) {
  return e && time(e.at) && Object.hasOwn(actions,e.type) && (!e.agent || title(e.agent,200));
}
function validTask(task) {
  if (!step(task) || !id(task.id) || !id(task.revision) || !title(task.wsId,256) || !title(task.space,256) ||
      !/^[a-f0-9]{64}$/.test(task.scope) || !string(task.context,24000,true) || !string(task.result,12000,true) ||
      typeof task.priority !== 'boolean' || !time(task.createdAt) || !time(task.updatedAt) ||
      !(task.dueAt === null || time(task.dueAt)) || !(task.after === null || id(task.after)) ||
      !(task.parent === null || id(task.parent)) || !Object.hasOwn(statuses,task.status) ||
      !Array.isArray(task.history) || task.history.length > 50 || !task.history.every(event)) return false;
  const a = task.agent;
  return a === null || (a && title(a.id,128) && id(a.runId) && title(a.title,200));
}
function valid(data) {
  return data?.version === 1 && Array.isArray(data.tasks) && data.tasks.length <= MAX_TASKS &&
    Array.isArray(data.workflows) && data.workflows.length <= MAX_WORKFLOWS &&
    data.tasks.every(validTask) && data.workflows.every(w=>w && id(w.id) && id(w.revision) && title(w.title) && steps(w.steps)) &&
    unique(data.tasks.concat(data.workflows).map(t=>t.id)) && Buffer.byteLength(JSON.stringify(data)) <= LIMIT;
}
function record(task,type) {
  task.revision = randomUUID();
  task.updatedAt = Date.now();
  task.history.push({at:task.updatedAt,type,agent:task.agent?.title});
  if (task.history.length > 50) task.history.splice(0,task.history.length-50);
}
function recover(data) {
  // A restored draft may have already been delivered in a later revision.
  // Invalidate every open preview and prevent dispatch of recovered queues
  // until someone inspects them. Nothing runs on read or restart.
  for (const task of data.tasks) {
    if (task.status === 'queued' && task.agent) task.status = 'sending';
    record(task,'restored');
  }
  for (const w of data.workflows) w.revision = randomUUID();
  // Recovery may add a history row. Keep the bound valid even if the
  // previous version was filled exactly to its size budget.
  if (!valid(data)) for (const task of data.tasks) task.history = task.history.slice(-1);
}
module.exports = {valid,string,title,id,step,steps,time,record,recover,MAX_TASKS,MAX_WORKFLOWS};
