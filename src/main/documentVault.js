// Local viewer storage only. The device host has no recovery RPC. The OS
// secret store protects the complete document identity and text together.
const {randomUUID} = require('node:crypto');
const TTL = 24*60*60*1000;
const MAX_BYTES = 1024*1024;
const validId = value=>typeof value==='string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(value);
const digest = value=>typeof value==='string' && /^[\da-f]{64}$/.test(value);
const text = (value,length)=>typeof value==='string' && value.length<=length && !value.includes('\0');
function validPayload(value) {
  return value && validId(value.id) && text(value.key,512) && text(value.wsId,256) && value.wsId &&
    text(value.docId,256) && value.docId && text(value.path,4096) && value.path &&
    text(value.workspace,256) && text(value.computer,256) && digest(value.base?.revision) && digest(value.base.target) &&
    text(value.text,MAX_BYTES) && Buffer.byteLength(value.text)<=MAX_BYTES;
}
function valid(data) {
  return data?.version===1 && Array.isArray(data.rows) && data.rows.length<=32 &&
    (validId(data.epoch) || (data.epoch==='' && !data.rows.length)) &&
    data.rows.every(row=>row && validId(row.id) && validId(row.stamp) && Number.isSafeInteger(row.at) && row.at>0 &&
      typeof row.cipher==='string' && row.cipher.length>0 && row.cipher.length<=10*MAX_BYTES && !/[^A-Za-z0-9+/=]/.test(row.cipher)) &&
    new Set(data.rows.map(r=>r.id)).size===data.rows.length && data.rows.reduce((n,row)=>n+row.cipher.length,0)<=12*MAX_BYTES;
}
function metadata(row) { return {id:row.id,stamp:row.stamp,at:row.at}; }
class DocumentVault {
  constructor(cfg,storage,{platform=process.platform,now=Date.now,notify=()=>{}}={}) {
    this.cfg = cfg;
    this.storage = storage;
    this.platform = platform;
    this.now = now;
    this.notify = notify;
    this.leases = new Map();
    this.viewers = new Map();
    this.queue = Promise.resolve();
  }
  register(viewer) { this.viewers.set(viewer,Symbol()); }
  read() {
    const data = this.cfg.getDocumentDrafts();
    const before = data.rows.length;
    const now = this.now();
    data.rows = data.rows.filter(row=>now-row.at<TTL);
    if (before!==data.rows.length) {
      this.cfg.saveDocumentDrafts(data);
      for (const id of this.leases.keys()) if (!data.rows.some(r=>r.id===id)) this.leases.delete(id);
    }
    return data;
  }
  status(data) {
    return {epoch:data.epoch,enabled:!!data.epoch,active:data.rows.filter(r=>this.leases.has(r.id)).length,
      recovered:data.rows.filter(r=>!this.leases.has(r.id)).map(metadata).sort((a,b)=>b.at-a.at)};
  }
  // A renderer crash releases its leases but preserves every encrypted
  // record. Clean close/discard commits only after the entire quit succeeds.
  release(viewer,clean=false) {
    this.viewers.delete(viewer);
    const owned = new Set();
    for (const [id,owner] of this.leases) if (owner===viewer) {owned.add(id);this.leases.delete(id);}
    if (!owned.size) return;
    if (clean) {
      const data = this.read();
      data.rows = data.rows.filter(r=>!owned.has(r.id));
      this.cfg.saveDocumentDrafts(data);
    }
    this.notify();
  }
  async secure() {
    const linux = this.platform==='linux';
    const ok = await this.storage?.isAsyncEncryptionAvailable?.().catch(()=>false);
    if (!ok || (linux && !['gnome_libsecret','kwallet','kwallet5','kwallet6'].includes(this.storage.getSelectedStorageBackend?.())))
      throw Error('Secure system storage is unavailable. Unlock your system keyring to use document recovery.');
  }
  run(viewer,req) {
    // Bind work to the original renderer lifetime. A slow keyring response
    // cannot revive a discarded draft or its closed owner.
    const identity = this.viewers.get(viewer);
    const check = () => {
      if (!identity || this.viewers.get(viewer)!==identity) throw Error('The document viewer closed.');
    };
    const result = this.queue.then(()=>this.execute(viewer,req,check));
    this.queue = result.catch(()=>{});
    return result;
  }
  async execute(viewer,req,check) {
    check();
    let data = this.read();
    const stale = () => Error('The recovery copy changed in another window. Refresh the list.');
    const reload = () => {
      check();
      data = this.read();
      if (data.epoch !== req.epoch) throw stale();
    };
    if (req?.op==='status') return this.status(data);
    if (!req || req.epoch!==data.epoch) throw stale();
    if (req.op==='enable' && !data.epoch) {
      await this.secure();
      // Verify the OS service can actually round-trip this profile's data.
      const probe = randomUUID();
      try {
        const bytes = await this.storage.encryptStringAsync(probe);
        if ((await this.storage.decryptStringAsync(bytes)).result!==probe) throw Error();
      } catch { throw Error('The system keyring is locked. Recovery was left off.'); }
      reload();
      data.epoch = randomUUID();
    } else if (req.op==='disable') {
      data = {version:1,epoch:'',rows:[]};
    } else {
      if (!data.epoch || !validId(req.id)) throw Error('Document recovery is turned off.');
      const get = () => data.rows.find(r=>r.id===req.id);
      const owner = () => this.leases.get(req.id);
      const ensureAvailable = () => {
        if (owner() || !get() || get().stamp!==req.stamp) throw stale();
      };
      if (req.op==='put') {
        const value = req.value;
        if (req.id!==value?.id || !validPayload(value)) throw Error('Cannot protect this draft. Use a revision-aware host and a document up to 1 MB.');
        if (get() && owner()!==viewer) throw stale();
        await this.secure();
        const record = {id:req.id,at:this.now(),stamp:randomUUID()};
        let cipher;
        try {
          const plain = JSON.stringify({record,value});
          if (Buffer.byteLength(plain)>7*MAX_BYTES) throw Error();
          cipher = (await this.storage.encryptStringAsync(plain)).toString('base64');
        } catch { throw Error('Could not protect this draft using the system keyring. Keep this window open.'); }
        reload();
        if (get() && owner()!==viewer) throw stale();
        data.rows = data.rows.filter(r=>r.id!==req.id);
        data.rows.push({...record,cipher});
        if (!valid(data)) throw Error('Protected draft storage is full. Save or discard a document to free space.');
      } else if (req.op==='read') {
        ensureAvailable();
        await this.secure();
        reload();
        ensureAvailable();
        let decoded;
        try {
          const {result} = await this.storage.decryptStringAsync(Buffer.from(get().cipher,'base64'));
          decoded = JSON.parse(result);
          if (decoded?.record?.stamp!==req.stamp || decoded?.record?.id!==req.id || decoded?.record?.at!==get().at ||
              decoded?.value?.id!==req.id || !validPayload(decoded.value)) throw Error();
        } catch { throw Error('Could not unlock the recovery copy. It has been kept. Try again after unlocking your keyring.'); }
        reload();
        ensureAvailable();
        return decoded.value;
      } else if (req.op==='claim') {
        ensureAvailable();
        this.leases.set(req.id,viewer);
        this.notify();
        return this.status(data);
      } else if (req.op==='release') {
        if (owner()===viewer) this.leases.delete(req.id);
        this.notify();
        return this.status(data);
      } else if (req.op==='discard' || req.op==='saved') {
        if (req.op==='discard') ensureAvailable();
        else if (get() && owner()!==viewer) throw stale();
        data.rows = data.rows.filter(r=>r.id!==req.id);
      } else throw Error('Unknown recovery action.');
    }
    this.cfg.saveDocumentDrafts(data);
    if (req.op==='put') this.leases.set(req.id,viewer);
    else if (req.op==='disable') this.leases.clear();
    else if (req.id) this.leases.delete(req.id);
    if (req.op!=='put') this.notify();
    return this.status(data);
  }
}
module.exports = {DocumentVault,TTL,valid};
