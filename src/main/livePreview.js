const {randomUUID} = require('node:crypto');
const {installPermissions} = require('./guestPolicy');
const {visualizationPage} = require('./visualization');
const LIMIT = 16 * 1024 * 1024;
const CSP = "default-src 'self' blob: data:; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; " +
  "connect-src 'self'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'self'; worker-src 'none'";

// A bounded pool of isolated in-memory sessions. Each page gets a fresh
// origin and a request handler bound to one device and document revision.
class LivePreview {
  constructor(session) {
    this.session = session;
    this.slots = Array.from({length:16},(_,i)=>'tote-preview-' + i);
    this.pages = new Map();
  }
  async issue(owner,load) {
    const first = await load();
    if (owner.isDestroyed()) throw Error('Viewer closed.');
    const partition = this.slots.pop();
    if (!partition) throw Error('Close an HTML preview before running another.');
    const ses = this.session.fromPartition(partition);
    const origin = 'tote-preview://' + randomUUID();
    const src = origin + '/index.html';
    const entry = {owner,partition,src,ses};
    this.pages.set(ses,entry);
    installPermissions(ses,{});
    const release = () => {
      if (!this.pages.delete(ses)) return;
      clearTimeout(entry.timer);
      owner.removeListener('destroyed',release);
      ses.protocol.unhandle('tote-preview');
      ses.clearData().then(()=>this.slots.push(partition)).catch(()=>{});
    };
    entry.release = release;
    entry.timer = setTimeout(release,30000);
    entry.timer.unref();
    owner.once('destroyed',release);
    ses.webRequest.onBeforeRequest((details,cb) => {
      const url = details.url;
      cb({cancel:!(url.startsWith(origin + '/') || url.startsWith('blob:' + origin + '/') || url.startsWith('data:'))});
    });
    let bytes = 0, requests = 0, queue = Promise.resolve();
    ses.protocol.handle('tote-preview', async request => {
      const denied = () => new Response('Unavailable',{status:403});
      try {
        if (request.method !== 'GET' || !request.url.startsWith(origin + '/') || ++requests > 512 ||
            bytes >= LIMIT * 4 || this.pages.get(ses) !== entry) return denied();
        const asset = decodeURIComponent(new URL(request.url).pathname.slice(1));
        const read = async () => {
          if (bytes >= LIMIT * 4 || this.pages.get(ses) !== entry) return;
          return asset === 'index.html' ? first : load(asset);
        };
        // Bound in-flight memory and keep other host calls available.
        const next = queue.then(read);
        queue = next.then(()=>{},()=>{});
        const file = await next;
        if (!file || typeof file.b64 !== 'string' || file.b64.length > LIMIT * 1.4 ||
            typeof file.type !== 'string' || this.pages.get(ses) !== entry) return denied();
        const raw = Buffer.from(file.b64,'base64');
        const body = asset === 'index.html' && file.type === 'text/html' ? visualizationPage(raw) : raw;
        bytes += body.length;
        if (bytes > LIMIT * 4 || body.length > LIMIT) return denied();
        return new Response(body,{headers:{'Content-Type':file.type,'Content-Security-Policy':CSP,
          'X-Content-Type-Options':'nosniff','Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
      } catch { return denied(); }
    });
    return {partition,src};
  }
  allows(owner,params) {
    return [...this.pages.values()].some(p => p.owner === owner && p.partition === params.partition &&
      p.src === params.src && !p.guest);
  }
  attach(owner,guest) {
    const p = this.pages.get(guest.session);
    if (!p) return;
    if (owner !== p.owner || p.guest) { guest.close(); return; }
    p.guest = guest;
    clearTimeout(p.timer);
    guest.once('destroyed',p.release);
  }
}
module.exports = {LivePreview};
