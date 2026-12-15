const fs = require('node:fs');
const {skipper,docKind} = require('../main/workspace');
const {query,fold} = require('../shared/search');
const {target} = require('./documents');

const MAX_RESULTS = 80, SCAN_LIMIT = 16000;
const token = /^[a-zA-Z0-9_-]{8,80}$/;
const empty = {files:[],canceled:true};
async function content(ws,file,budget) {
  if (!ws.isTextFile(file) || budget.left <= 0) return;
  const handle = await fs.promises.open(ws.resolveSafe(file),fs.constants.O_RDONLY |
    (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return;
    if (stat.size > 256*1024 || stat.size > budget.left) { budget.limited = true; return; }
    budget.left -= stat.size;
    const b = Buffer.alloc(stat.size);
    await handle.read(b,0,b.length,0);
    if (!b.includes(0)) return b.toString('utf8');
  } finally { await handle.close(); }
}

class WorkspaceSearch {
  constructor() { this.jobs = new Map(); }
  cancel(viewer, id) {
    const job = this.jobs.get(viewer);
    if (job && (!id || id === job.id)) { job.stopped = true; this.jobs.delete(viewer); }
    return empty;
  }
  async call(ctx,ws,req) {
    const viewer = ctx.viewer.id;
    if (typeof req?.id !== 'string' || !token.test(req.id)) throw Error('Invalid search identifier.');
    if (req.cancel === true) return this.cancel(viewer,req.id);
    if (req.wsId !== ctx.wsId || ws.activeId() !== ctx.wsId || typeof req.text !== 'string' || !req.text.trim() || req.text.length > 200 ||
        !fold(req.text).trim() || ![undefined,false,true].includes(req.contents)) throw Error('Check the workspace and search term.');
    this.cancel(viewer);
    const job = {id:req.id, stopped:false};
    this.jobs.set(viewer,job);
    try { return await this.scan(ctx,ws,req,job); }
    finally { if (this.jobs.get(viewer) === job) this.jobs.delete(viewer); }
  }
  async scan(ctx,ws,req,job) {
    const remote = ws.backend(), scope = target(ws,'.'), skip = skipper(), matches = query(req.text);
    const budget = {left:8*1024*1024,limited:false};
    let count = 0, inaccessible = 0;
    const directories = [''], files = [], end = Date.now() + (remote ? 7000 : 3500);
    const stopped = () => job.stopped || ctx.viewer.wsId !== req.wsId;
    const full = () => files.length >= MAX_RESULTS || count >= SCAN_LIMIT || Date.now() > end;
    while (directories.length && !stopped() && !full()) {
      const directory = directories.shift();
      try {
        const parent = remote ? null : ws.resolveSafe(directory || '.');
        // RemoteFs checks the real directory and returns files/folders only.
        // Search never sends a query to a shell or opens a new connection.
        const entries = remote ? await remote.listDirectory(directory) : await fs.promises.opendir(parent);
        for await (const entry of entries) {
          if (stopped()) return empty;
          if (full()) break;
          count++;
          const {name} = entry;
          if (!name || name === '..' || name === '.' || name.includes('/') || name.includes('\ufffd') ||
              (remote ? remote.ignore.includes(name) || /^\.tote-(transfer|download)-/.test(name) : skip(parent,name))) continue;
          const path = directory ? directory + '/' + name : name;
          if (path.length > 4096) { budget.limited = true; continue; }
          if (remote ? entry.type === 'dir' : entry.isDirectory()) {
            if (path.split('/').length < 32) directories.push(path); else budget.limited = true;
          } else if (remote ? entry.type === 'file' : entry.isFile()) {
            if (matches(path)) files.push({path,kind:docKind(name)});
            else if (req.contents && !remote) {
              if (budget.left <= 0) { budget.limited = true; continue; }
              try {
                const text = await content(ws,path,budget);
                if (!text) continue;
                const lines = text.split('\n');
                const pos = lines.findIndex(line=>matches(line));
                if (pos !== -1) files.push({path,line:pos+1,excerpt:lines[pos].trim().slice(0,180)});
              } catch { inaccessible++; }
            }
          }
        }
      } catch (e) {
        if (!directory) throw e;
        inaccessible++;
      }
    }
    if (stopped()) return empty;
    if (target(ws.scoped(req.wsId),'.') !== scope) throw Error('Workspace changed. Search again.');
    return {files:files.sort((a,b)=>a.path.localeCompare(b.path)),partial:full() || budget.limited,
      inaccessible, namesOnly:!!(req.contents && remote)};
  }
}
module.exports = {WorkspaceSearch};
