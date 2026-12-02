const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { chunkBytes, maxBytes } = require('../shared/fileTransfer');

class DownloadFiles {
  constructor() { this.jobs = new Map(); }
  close(owner) {
    const job = this.jobs.get(owner);
    if (!job) return;
    this.jobs.delete(owner);
    if (job.fd !== undefined) fs.closeSync(job.fd);
    if (job.temp) fs.rmSync(job.temp,{force:true});
  }
  async call(owner, req, choose) {
    if (req.op === 'open') {
      if (this.jobs.has(owner)) throw Error('Another download is active');
      if (!Number.isSafeInteger(req.size) || req.size < 0 || req.size > maxBytes) throw Error('Invalid file size');
      const name = String(req.name);
      if (!name || name === '.' || name === '..' || /[\\/\x00-\x1f]/.test(name) || (process.platform === 'win32' && name.includes(':'))) throw Error('Invalid download name');
      const job = {id:randomUUID(),size:req.size,offset:0};
      this.jobs.set(owner,job);
      try {
        const target = await choose(name);
        if (this.jobs.get(owner) !== job) return {};
        if (!target) { this.close(owner); return {}; }
        job.target = target;
        job.original = fs.existsSync(target) ? fs.lstatSync(target,{bigint:true}) : null;
        if (job.original && !job.original.isFile()) throw Error('Choose a regular destination file');
        const temp = path.join(path.dirname(target), '.tote-download-' + job.id);
        job.fd = fs.openSync(temp,'wx',0o600); job.temp = temp;
        return {id:job.id};
      } catch (error) { if (this.jobs.get(owner) === job) this.close(owner); throw error; }
    }
    const job = this.jobs.get(owner);
    if (!job || req.id !== job.id) throw Error('Unknown download');
    try {
      if (req.op === 'abort') { this.close(owner); return {}; }
      if (req.op === 'finish') {
        if (job.offset !== job.size) throw Error('Incomplete download');
        fs.fsyncSync(job.fd); fs.closeSync(job.fd); delete job.fd;
        if (job.original) {
          const now = fs.lstatSync(job.target,{bigint:true});
          if (now.ino !== job.original.ino || now.ctimeNs !== job.original.ctimeNs) throw Error('Destination file changed');
          fs.renameSync(job.temp,job.target); delete job.temp;
        } else fs.linkSync(job.temp,job.target);
        this.close(owner); return {saved:true};
      }
      const length = Math.min(chunkBytes, job.size-job.offset);
      if (req.op !== 'write' || !length || req.offset !== job.offset || typeof req.b64 !== 'string' ||
          req.b64.length !== 4*Math.ceil(length/3)) throw Error('Invalid download chunk');
      const data = Buffer.from(req.b64,'base64');
      if (data.length !== length || fs.writeSync(job.fd,data) !== length) throw Error('Incomplete download chunk');
      job.offset += length;
      return {};
    } catch (error) { this.close(owner); throw error; }
  }
}
module.exports = {DownloadFiles};
