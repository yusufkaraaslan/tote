// Viewer-local, like the desktop session. Reuse a plan across devices without
// giving a remote host the rest of this viewer's templates.
const {randomUUID} = require('node:crypto');
const Templates = require('../shared/workspaceTemplates');
const starters = require('../../config/workspace-starters.json');
const FILE = 'workspace-templates.json';
const uuid = v => typeof v === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(v);
const exact = (item,keys) => item && typeof item === 'object' && Object.keys(item).every(k=>keys.includes(k));
const same = (a,b) => a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();

function valid(data) {
  if (!exact(data,['version','items']) || data.version !== 1 || !Array.isArray(data.items) || data.items.length > 64) return false;
  const ids = new Set();
  return data.items.every((item,i) => {
    if (!exact(item,['id','revision','title','plan']) || !uuid(item.id) || ids.has(item.id) ||
        !uuid(item.revision) || !Templates.title(item.title) || !Templates.valid(item.plan) ||
        data.items.slice(0,i).some(a=>same(a.title,item.title))) return false;
    ids.add(item.id);
    return true;
  });
}

function call(cfg,request) {
  const data = cfg.read(FILE);
  if (request?.op === 'list') return {starters,items:data.items};
  const {op,id,revision} = request || {};
  if (!['save','edit','delete'].includes(op)) throw Error('Unknown template operation.');
  const item = data.items.find(x=>x.id === id);
  if (op !== 'save' && (!item || revision !== item.revision))
    throw Error('This template changed in another window. Refresh Templates.');
  if (op === 'delete') data.items.splice(data.items.indexOf(item),1);
  else {
    const title = typeof request.title === 'string' ? request.title.trim().normalize('NFC') : '';
    if (!Templates.title(title)) throw Error('Use a template name of up to 80 characters on one line.');
    if ([...starters,...data.items].some(x=>(op === 'save' || x.id !== id) && same(x.title,title)))
      throw Error('This name is already in use. Choose a different name.');
    if (!Templates.valid(request.plan)) throw Error('Check template tools, labels and relative paths.');
    if (op === 'save') {
      if (data.items.length >= 64) throw Error('Remove a saved template to make room. You can keep up to 64.');
      data.items.push({id:randomUUID(),revision:randomUUID(),title,plan:request.plan});
    } else Object.assign(item,{title,plan:request.plan,revision:randomUUID()});
  }
  cfg.write(FILE,data);
  return {starters,items:data.items,selected:op === 'delete' ? null : op === 'edit' ? id : data.items.at(-1).id};
}
module.exports = {valid,call};
