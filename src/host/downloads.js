// Provider downloads use the original sliced transfer protocol. Pin each
// staging file to the viewer, folder and download where it began.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {scope,component,filename} = require('../main/downloads');
const {maxBytes} = require('../shared/fileTransfer');

class Downloads {
  constructor(workspace) { this.workspace = workspace; this.entries = new Map(); }
  get size() { return this.entries.size; }
  clear(up) {
    clearTimeout(up.timer);
    this.entries.delete(up.key);
    try { fs.rmSync(up.dir,{recursive:true,force:true}); } catch {}
  }
  drop(viewer) {
    for (const up of this.entries.values()) if (up.viewer===viewer && !up.final) this.clear(up);
  }
  async receive(ctx,{id,wsId,name,providerId,b64='',final,folder,offset}) {
    if (typeof id!=='string' || !/^[A-Za-z0-9_-]{6,64}$/.test(id)) throw Error('Bad upload id');
    const viewer = ctx.viewer.id, key = JSON.stringify([viewer,id]);
    let up = this.entries.get(key);
    if (up?.final) throw Error('Download already completing.');
    try {
      const space = this.workspace.space(wsId || ctx.wsId);
      const pinned = scope(space);
      if (!space || folder && folder!==pinned || up && pinned!==up.folder)
        throw Error('The download workspace was removed or changed.');
      const provider = component(providerId || '_desktop'), base = filename(name);
      if (up && (up.provider!==provider || up.base!==base)) throw Error('Download destination changed.');
      if (offset!==undefined && offset!==(up?.size || 0)) throw Error('The download was interrupted.');
      if (typeof b64!=='string' || b64.length>4*Math.ceil(4*1024*1024/3) || b64.length%4 || typeof final!=='boolean')
        throw Error('Invalid download chunk.');
      const data = Buffer.from(b64,'base64');
      if (data.toString('base64')!==b64 || (!data.length && !final) || (up?.size || 0)+data.length>maxBytes)
        throw Error('Invalid download or file exceeds 2 GiB.');
      if (!up) {
        if (this.entries.size>=64) throw Error('Too many simultaneous downloads.');
        const dir = fs.mkdtempSync(path.join(os.tmpdir(),'tote-upload-'));
        up = {viewer,key,dir,file:path.join(dir,base),size:0,provider,base,folder:pinned};
        this.entries.set(key,up);
      }
      clearTimeout(up.timer);
      fs.writeFileSync(up.file,data,{flag:up.size?'a':'wx',mode:0o600});
      up.size += data.length;
      if (!final) {
        up.timer = setTimeout(()=>this.clear(up),120000);
        up.timer.unref();
        return {ok:true};
      }
      up.final = true;
      const destination = this.workspace.scoped(space.id);
      const landed = await destination.ingest(up.file,provider);
      this.clear(up);
      return {path:landed,workspace:space.name};
    } catch (error) {
      if (up) this.clear(up);
      throw error;
    }
  }
}
module.exports = {Downloads};
