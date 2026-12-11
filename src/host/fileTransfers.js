const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { chunkBytes, maxBytes } = require('../shared/fileTransfer');
const S = require('../main/sshfix');

function relative(input) {
  if (typeof input !== 'string' || input.length > 4096 || input.split('/').some(part =>
    !part || part === '.' || part === '..' || /[\\\x00-\x1f]/.test(part) || /^[A-Za-z]:/.test(part))) throw Error('Invalid workspace path');
  return input;
}

function checkedSize(size) {
  if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes) throw Error('Maximum transfer size is 2 GiB per file');
  return size;
}
function bytes(b64, expected) {
  if (!expected || typeof b64 !== 'string' || b64.length !== 4 * Math.ceil(expected / 3)) throw Error('Invalid file chunk');
  const data = Buffer.from(b64, 'base64');
  if (data.length !== expected) throw Error('Incomplete file chunk');
  return data;
}
function stamp(st) { return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':'); }

function localFiles(ws, folder, name, token) {
  const root = fs.realpathSync(ws.resolveSafe('.'));
  const dir = fs.realpathSync(ws.resolveSafe(folder));
  const rel = path.relative(root, dir);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw Error('Folder escapes workspace');
  if (process.platform === 'win32' && /[:*?"<>|]|[. ]$|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) throw Error('Invalid Windows filename');
  const target = path.join(dir, name), temp = path.join(dir, '.tote-transfer-' + token);
  let fd, staged = false, version;
  const identity = fs.statSync(dir);
  function checkDir() {
    const st = fs.statSync(dir);
    if (fs.realpathSync(ws.resolveSafe(folder)) !== dir || fs.realpathSync(dir) !== dir ||
        st.dev !== identity.dev || st.ino !== identity.ino) throw Error('Transfer folder changed');
  }
  return {
    openUpload() {
      if (fs.existsSync(target)) throw Error('A file with this name already exists');
      fd = fs.openSync(temp, 'wx', 0o600); staged = true;
    },
    openDownload() {
      checkDir();
      if (!fs.lstatSync(target).isFile()) throw Error('Choose a regular file');
      fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
      const st = fs.fstatSync(fd, {bigint:true});
      if (!st.isFile() || fs.realpathSync(target) !== target) throw Error('File changed');
      version = stamp(st); return checkedSize(Number(st.size));
    },
    write(data, offset) {
      if (fs.writeSync(fd, data, 0, data.length, offset) !== data.length) throw Error('Incomplete file write');
    },
    read(offset, length) {
      const data = Buffer.alloc(length);
      if (stamp(fs.fstatSync(fd, {bigint:true})) !== version || fs.readSync(fd, data, 0, length, offset) !== length ||
          stamp(fs.fstatSync(fd, {bigint:true})) !== version) throw Error('File changed during download');
      return data;
    },
    commit(size) {
      checkDir();
      const st = fs.fstatSync(fd), stage = fs.lstatSync(temp);
      if (st.size !== size || st.ino !== stage.ino || st.dev !== stage.dev || !stage.isFile()) throw Error('Staged file changed');
      fs.fsyncSync(fd);
      fs.linkSync(temp, target); // Atomic publication, also rejects a concurrent filename collision.
    },
    close() {
      if (fd === undefined) return;
      const ours = staged && fs.fstatSync(fd);
      fs.closeSync(fd);
      if (ours) {
        checkDir();
        const entry = fs.lstatSync(temp);
        if (entry.dev === ours.dev && entry.ino === ours.ino) fs.unlinkSync(temp);
      }
    },
  };
}

function sshFiles(backend, folder, name, token) {
  const cmd = S.transferCommands(backend.conn.root, backend.resolveSafe(folder || '.'), name, token, chunkBytes);
  const run = (command, input) => backend.conn.run(command, {input, retry:false});
  let staged = false, version;
  return {
    async openDownload() {
      version = (await run(cmd.stat)).toString().trim();
      return checkedSize(Number(version.split('|')[0]));
    },
    async openUpload() {
      await run(cmd.open); staged = true;
    },
    async read(offset) {
      return run(cmd.read(offset,version));
    },
    write(data, offset) {
      return run(cmd.append(offset), data);
    },
    commit(size) { return run(cmd.commit(size)); },
    async close() { if (staged) await run(cmd.close); },
  };
}

class FileTransfers {
  constructor(workspace) { this.workspace = workspace; this.active = new Map(); }
  drop(viewer) {
    const job = this.active.get(viewer);
    if (!job) return;
    job.closed = true; clearTimeout(job.timer);
    if (!job.busy) return this.cleanup(job);
  }
  async cleanup(job) {
    this.active.delete(job.viewer); clearTimeout(job.timer);
    try { await job.files?.close(); } catch { /* The mount or SSH link may already be gone. */ }
  }
  async call(ctx, req) {
    const viewer = ctx.viewer.id;
    let job = this.active.get(viewer);
    const start = req.op === 'upload' || req.op === 'download';
    if (start) {
      if (job) throw Error('Another file transfer is active');
      const space = this.workspace.space(req.wsId);
      if (!space || ctx.wsId !== req.wsId) throw Error('Selected workspace changed');
      job = {viewer, token:randomUUID(), direction:req.op, space, offset:0, size:0};
      this.active.set(viewer, job);
    } else if (!job || job.token !== req.token || job.closed) throw Error('Transfer expired or connection changed');
    if (job.busy) throw Error('A transfer operation is already in progress');
    job.busy = true;
    clearTimeout(job.timer);
    try {
      const current = this.workspace.space(job.space.id);
      if (!current || current.path !== job.space.path || current.host !== job.space.host) throw Error('Workspace folder changed');
      if (start) {
        if (req.op === 'upload') job.size = checkedSize(req.size);
        const ws = this.workspace.scoped(current.id), rel = relative(req.path);
        const name = path.posix.basename(rel), folder = rel.includes('/') ? path.posix.dirname(rel) : '';
        const backend = ws.backend();
        let absolutePath;
        if (req.inboxDrop) {
          if (folder !== 'inbox' || req.op !== 'upload') throw Error('Drop files into the workspace inbox');
          if (backend) await backend.conn.run(S.mkdirpCommand(backend.resolveSafe(folder)), {retry:false});
          else fs.mkdirSync(ws.resolveSafe(folder), {recursive:true});
          absolutePath = (backend || ws).resolveSafe(rel);
        }
        job.files = backend ? sshFiles(backend,folder,name,job.token) : localFiles(ws,folder,name,job.token);
        if (req.op === 'upload') await job.files.openUpload();
        else job.size = await job.files.openDownload();
        return {token:job.token,size:job.size, ...(absolutePath && {absolutePath})};
      }
      if (req.op === 'abort') { job.closed = true; return; }
      if (req.offset !== job.offset) throw Error('Unexpected transfer offset');
      if (req.op === 'finish') {
        if (job.offset !== job.size) throw Error('File transfer is incomplete');
        if (job.direction === 'upload') await job.files.commit(job.size);
        job.closed = true; return true;
      }
      const length = Math.min(chunkBytes, job.size - job.offset);
      if (!length) throw Error('No data remaining');
      if (req.op === 'write' && job.direction === 'upload') {
        await job.files.write(bytes(req.b64,length), job.offset);
        job.offset += length; return true;
      }
      if (req.op !== 'read' || job.direction !== 'download') throw Error('Invalid transfer operation');
      const data = await job.files.read(job.offset,length);
      if (data.length !== length) throw Error('Incomplete file read');
      job.offset += length; return data.toString('base64');
    } catch (error) { job.closed = true; throw error; }
    finally {
      job.busy = false;
      if (job.closed) await this.cleanup(job);
      else job.timer = setTimeout(() => this.drop(viewer), 120000).unref();
    }
  }
}
module.exports = { FileTransfers };
