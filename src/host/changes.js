// Read-only Git review. Use only plumbing that lists index/tree entries and
// reads blobs. In particular, never run a project's clean filters, diff
// drivers, hooks, credential helpers, or a network fetch to display a diff.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {createHash} = require('node:crypto');
const {structuredPatch} = require('diff');
const {target} = require('./documents');
const run = promisify(execFile);
const LIMIT = 768 * 1024, MAX_SCAN = 30000, MAX_ROWS = 1200;
const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const fileMode = mode => mode === '100644' || mode === '100755';
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const cleanPath = file => typeof file === 'string' && file.length <= 4096 && !file.includes('\0') &&
  !file.includes('\ufffd') && !path.isAbsolute(file) && (process.platform !== 'win32' || !/[:\\]/.test(file)) &&
  !file.split('/').some(segment => !segment || segment === '.' || segment === '..' || segment.toLowerCase() === '.git');

async function git(root,argv,maxBuffer=14*1024*1024) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^GIT_/i.test(k)));
  Object.assign(env,{LC_ALL:'C',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1',
    GIT_ALLOW_PROTOCOL:'',GIT_CONFIG_GLOBAL:os.devNull,GIT_CONFIG_NOSYSTEM:'1',GIT_NO_REPLACE_OBJECTS:'1'});
  try {
    const args = ['--no-pager','--literal-pathspecs','-c','core.fsmonitor=false','-c','core.hooksPath='+os.devNull,
      '-c','core.untrackedCache=false',...argv];
    return (await run('git',args,{cwd:root,env,timeout:12000,windowsHide:true,encoding:'buffer',maxBuffer})).stdout;
  } catch (e) {
    if (argv[0] === 'rev-parse' && e.code === 1) return null;
    if (e.code === 'ENOENT') throw Error('Git is unavailable on this computer.');
    if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw Error('Too many entries. Review a smaller project folder.');
    if (/not a git repository/.test(String(e.stderr))) throw Error('This workspace is outside a Git repository.');
    if (/dubious ownership/.test(String(e.stderr))) throw Error('Git could not verify the owner of this repository.');
    throw Error(e.killed ? 'Git did not respond in time.' : 'Could not read the Git index or local objects. Refresh after any active Git operation.');
  }
}

function indexOf(raw) {
  // -z preserves spaces, tabs, newlines and non-ASCII paths. Use the cached
  // stat data only as a fast path. Unexpected formats stop the review.
  const data = raw.toString(), entries = new Map();
  const stats = /  ctime: (\d+):(\d+)\n  mtime: (\d+):(\d+)\n  dev: \d+\tino: \d+\n  uid: \d+\tgid: \d+\n  size: (\d+)\tflags: (\w+)\n/y;
  let pos = 0;
  while (pos < data.length) {
    const end = data.indexOf('\0',pos);
    const header = end >= 0 && /^(\S) (\d{6}) ([a-f0-9]+) ([0-3])\t([\s\S]+)$/.exec(data.slice(pos,end));
    stats.lastIndex = end+1;
    const stat = header && stats.exec(data);
    if (!stat || !objectId.test(header[3])) throw Error('This Git index format is unsupported.');
    const [,tag,mode,oid,stage,name] = header;
    pos = stats.lastIndex;
    const value = {mode,oid,skip:tag === 'S',conflict:stage !== '0',
      mtime:BigInt(stat[3])*1000000000n+BigInt(stat[4]),ctime:BigInt(stat[1])*1000000000n+BigInt(stat[2]),
      size:Number(stat[5]),intent:!!(parseInt(stat[6],16) & 0x20000000)};
    if (!value.conflict || !entries.has(name) || stage === '2') entries.set(name,value);
  }
  return entries;
}
function treeOf(raw) {
  const entries = new Map();
  for (const line of raw.toString().split('\0')) {
    if (!line) continue;
    const match = /^(\d{6}) \w+ ([a-f0-9]+)\t([\s\S]+)$/.exec(line);
    if (!match || !objectId.test(match[2])) throw Error('Unsupported Git tree.');
    entries.set(match[3],{mode:match[1],oid:match[2]});
  }
  return entries;
}
function descriptor(item) { return item ? [item.mode,item.oid] : null; }
async function workFile(ws, name, index) {
  let file, stat;
  try {
    file = ws.resolveSafe(name);
    stat = await fs.promises.lstat(file,{bigint:true});
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    return {unsupported:true,mode:'unavailable'};
  }
  const size = Number(stat.size);
  const mode = stat.isSymbolicLink() ? '120000' : !stat.isFile() ? 'directory' :
    process.platform === 'win32' ? index?.mode || '100644' : stat.mode & 0o111n ? '100755' : '100644';
  return {file,mode,size,unsupported:!fileMode(mode),stamp:[mode,size,String(stat.mtimeNs),String(stat.ctimeNs),String(stat.ino)],
    same:index && mode === index.mode && size === index.size && stat.mtimeNs === index.mtime && stat.ctimeNs === index.ctime};
}
async function readBytes(file,limit) {
  const handle = await fs.promises.open(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) return null;
    const bytes = Buffer.alloc(stat.size);
    if ((await handle.read(bytes,0,bytes.length,0)).bytesRead !== bytes.length) throw Error('The file changed during review.');
    return bytes;
  } finally { await handle.close(); }
}
const blobId = (bytes,length) => createHash(length === 64 ? 'sha256' : 'sha1')
  .update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
async function blob(root,item) {
  if (!item) return Buffer.alloc(0);
  if (!fileMode(item.mode)) return null;
  const size = Number((await git(root,['cat-file','-s',item.oid],256)).toString().trim());
  if (!Number.isSafeInteger(size) || size > LIMIT) return null;
  return git(root,['cat-file','blob',item.oid],LIMIT+100);
}
const codeFor = (old,next) => !old ? 'added' : !next ? 'deleted' : 'modified';
async function listing(ws,only) {
  const root = ws.resolveSafe('.');
  const identity = target(ws,'.'), spec = only || '.';
  const rev = await git(root,['rev-parse','--verify','--quiet','HEAD'],256);
  const head = rev?.toString().trim();
  if (head && !objectId.test(head)) throw Error('Unsupported Git revision.');
  const [staged,committed,others] = await Promise.all([
    git(root,['ls-files','--stage','--debug','-t','-z','--',spec]),
    head ? git(root,['ls-tree','-r','-z',head,'--',spec]) : Buffer.alloc(0),
    git(root,['ls-files','--others','--exclude-standard','-z','--',spec]),
  ]);
  const index = indexOf(staged), tree = treeOf(committed);
  const untracked = new Set(others.toString().split('\0').filter(Boolean));
  const names = only ? [only] : new Set([...index.keys(),...tree.keys(),...untracked]);
  const rows = [];
  let partial = false, scanned = 0, hashBudget = 64*1024*1024;
  for (const name of names) {
    if (++scanned > MAX_SCAN || rows.length >= MAX_ROWS) { partial = true; break; }
    if (!cleanPath(name)) { partial = true; continue; }
    const before = tree.get(name), entry = index.get(name), after = entry?.intent ? null : entry;
    const add = (scope,code,disk) => {
      const revision = digest([identity,name,scope,code,descriptor(before),descriptor(entry),disk?.stamp]);
      rows.push({path:name,scope,code,revision,...(only ? {before,after,disk} : {})});
    };
    if (entry?.conflict) { add('conflict','unmerged'); continue; }
    if (before?.oid !== after?.oid || before?.mode !== after?.mode) add('staged',codeFor(before,after));
    if (entry?.skip || entry?.mode === '160000' || (!entry && !untracked.has(name))) continue;
    const disk = await workFile(ws,name,after);
    if (untracked.has(name)) { if (disk) add('untracked','added',disk); continue; }
    if (!disk) { if (after) add('working','deleted'); continue; }
    if (disk.same) continue;
    if (after && fileMode(disk.mode) && disk.mode === after.mode && disk.size <= hashBudget && disk.size <= 4*1024*1024) {
      hashBudget -= disk.size;
      const content = await readBytes(disk.file,4*1024*1024).catch(()=>null);
      if (content && blobId(content,after.oid.length) === after.oid) continue;
    }
    add('working',disk.unsupported ? 'unsupported' : codeFor(after,disk),disk);
  }
  if (target(ws,'.') !== identity) throw Error('Workspace changed. Refresh the file list.');
  return {root,identity,rows,partial,commit:head?.slice(0,10) || ''};
}
function patch(old,next) {
  if (!old || !next) return {message:'This version is too large or is a link or special file. Inline review supports regular files up to 768 KiB.'};
  if (old.includes(0) || next.includes(0)) return {message:'Binary file. No text diff is available.'};
  let a, b;
  const decoder = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  try { a = decoder.decode(old); b = decoder.decode(next); }
  catch { return {message:'This file is binary or uses a different text encoding.'}; }
  if (a === b) return {message:'No text difference. Check the file mode or empty file.'};
  const diff = structuredPatch('before','after',a,b,undefined,undefined,{context:3,timeout:80,maxEditLength:5000});
  if (!diff || diff.hunks.reduce((n,h)=>n+h.lines.length,0) > 8000)
    return {message:'The diff is too large for inline review.'};
  let added = 0, deleted = 0;
  for (const h of diff.hunks) for (const line of h.lines) {
    if (line[0] === '+') added++;
    if (line[0] === '-') deleted++;
  }
  return {added,deleted,hunks:diff.hunks};
}
async function changes(ws,request) {
  if (request?.wsId !== ws.active().id) throw Error('The selected workspace changed.');
  if (ws.active().host) throw Error('For Git review, open the computer hosting this SSH workspace through Devices.');
  if (request.type === 'list') {
    const {rows,partial,commit} = await listing(ws);
    return {rows,partial,commit};
  }
  if (request.type !== 'diff' || !cleanPath(request.path) || typeof request.revision !== 'string')
    throw Error('Invalid change selection.');
  const {root,rows,identity} = await listing(ws,request.path);
  const row = rows.find(r=>r.scope === request.scope && r.revision === request.revision);
  if (!row) throw Error('The file or index changed. Refresh the list before reviewing.');
  if (row.scope === 'conflict') return {message:'Unresolved merge conflict. Resolve it in your Git tool.'};
  const left = row.scope === 'staged' ? row.before : row.after;
  const right = row.scope === 'staged' ? row.after : row.disk;
  const old = await blob(root,left);
  const next = row.scope === 'staged' ? await blob(root,row.after) : row.disk ?
    row.disk.unsupported ? null : await readBytes(ws.resolveSafe(request.path),LIMIT) : Buffer.alloc(0);
  if (identity !== target(ws,'.')) throw Error('Workspace changed during review.');
  if (row.disk && digest((await workFile(ws,request.path))?.stamp || null) !== digest(row.disk.stamp || null))
    throw Error('File changed while loading. Refresh the list.');
  return {...patch(old,next),oldMode:left?.mode,newMode:right?.mode};
}
module.exports = {changes,patch,cleanPath};
