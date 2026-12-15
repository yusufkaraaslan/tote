// Document saves use an opaque workspace/path identity and the bytes last
// reviewed. A new RPC deliberately fails on old hosts: an ignored optional
// argument on workspace:write would silently turn a checked save into a blind one.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const SSH = require('../main/sshfix');

const digest = value => createHash('sha256').update(value).digest('hex');
const remoteSaves = new Set();
const MAX = 25 * 1024 * 1024; // editable SVGs can be larger than ordinary text
function target(ws, rel) {
  const space = ws.active();
  const root = space.host ? ws.backend().root : fs.realpathSync(space.path);
  return digest(JSON.stringify([space.id, space.host, root, space.rootVersion, rel]));
}

async function read(ws, rel) {
  const file = await ws.readDoc(rel);
  if (typeof file.text === 'string') file.base = {target:target(ws, rel), revision:digest(file.text)};
  // Larger generated pages have no editable source. Still bind explicit
  // script consent to reviewed file identity and bytes.
  if (file.kind === 'html' && !file.base && file.size <= 16 * 1024 * 1024) {
    const local = await ws.localFileFor(rel);
    if (fs.statSync(local).size <= 16 * 1024 * 1024)
      file.preview = {target:target(ws,rel),revision:digest(fs.readFileSync(local))};
  }
  return file;
}

function current(file, expected, recreate) {
  const stat = fs.lstatSync(file, {throwIfNoEntry:false});
  if (!stat) return recreate ? null : 'missing';
  if (recreate || !stat.isFile() || stat.size > MAX) return 'changed';
  if (stat.nlink !== 1) throw Error('This file has multiple links. Save a separate copy.');
  if (digest(fs.readFileSync(file)) !== expected) return 'changed';
  fs.accessSync(file, fs.constants.W_OK);
  return null;
}

// The local check and rename run without yielding to another viewer. Stage
// first, re-check immediately before replacement and never truncate in place.
function local(ws, rel, text, expected, recreate) {
  const file = ws.resolveSafe(rel);
  const changed = current(file, expected, recreate);
  if (changed) return changed;
  if (recreate) fs.mkdirSync(path.dirname(file), {recursive:true});
  const stage = path.join(path.dirname(file), '.tote-transfer-' + randomUUID());
  const fd = fs.openSync(stage, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, text, 'utf8');
      if (!recreate && process.platform !== 'win32') fs.fchmodSync(fd, fs.statSync(file).mode & 0o777);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    const reason = current(ws.resolveSafe(rel), expected, recreate);
    if (reason) return reason;
    if (recreate) fs.linkSync(stage, file); // exclusive create, even in a race
    else fs.renameSync(stage, file);
    return null;
  } finally {
    try { fs.unlinkSync(stage); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
}

async function save(ws, {path:rel, base, text, recreate = false} = {}) {
  if (typeof rel !== 'string' || !rel || typeof text !== 'string' || Buffer.byteLength(text) > MAX ||
      typeof recreate !== 'boolean' || !/^[a-f0-9]{64}$/.test(base?.revision) || typeof base.revision !== 'string')
    throw Error('Invalid document save');
  const identity = target(ws, rel);
  if (identity !== base.target) return {ok:false, reason:'target'};
  let reason;
  const remote = ws.backend();
  if (remote) {
    const destination = remote.resolveSafe(rel);
    const key = JSON.stringify([remote.conn.host, destination]);
    if (remoteSaves.has(key)) throw Error('Another viewer is saving this document. Review it before saving again.');
    remoteSaves.add(key);
    try {
      const cmd = SSH.saveDocumentCommand(remote.root, destination, base.revision, recreate, randomUUID());
      const result = (await remote.conn.run(cmd, {input:text, retry:false})).toString('utf8').trim();
      if (!['saved', 'changed', 'missing'].includes(result)) throw Error('Could not verify the remote save.');
      reason = result === 'saved' ? null : result;
    } finally { remoteSaves.delete(key); }
  } else reason = local(ws, rel, text, base.revision, recreate);
  if (reason) return {ok:false, reason};
  return {ok:true, base:{target:identity, revision:digest(text)}};
}

module.exports = { read, save, target };
