// The host's listener: another device's viewer, over the tailnet.
//
// Every connection becomes one viewer of the Host, exactly as a local window
// is -- its own active space, its own session subscriptions -- so nothing past
// this file knows the difference between a window and a machine.
//
// Three gates, in order: the socket is bound to ONE address (the tailnet one;
// never 0.0.0.0), the caller is identified by Tailscale before the WebSocket
// upgrade completes, and only host methods are callable (protocol.allowedRemote).
const { WebSocketServer } = require('ws');
const P = require('./protocol');
const { randomUUID } = require('node:crypto');
const TS = require('./tailscale');
const { Transport, LIMITS } = require('./transport');

class DeviceServer {
  // authorize(ip) -> { ok, name, reason }. Injected so the tests can run the
  // whole thing over loopback; the real one asks `tailscale whois`.
  constructor({ host, device, tote, authorize, access, advertise = false, limits = {}, allowedMethod = P.allowedRemote }) {
    this.host = host;
    this.allowedMethod = allowedMethod;
    this.device = device;
    this.tote = tote;
    this.authorize = authorize;
    this.access = access;
    this.peers = new Map();
    this.advertise = advertise;
    this.stopAdvertising = null;
    this.wss = null;
    this.seq = 0;
    this.instance = randomUUID();
    this.address = null;
    this.limits = { ...LIMITS, ...limits };
    this.transports = new Set();
  }

  // Resolves once listening; rejects on EADDRINUSE and friends, so the caller
  // can say why sharing did not start.
  start({ bind, port }) {
    return new Promise((resolve, reject) => {
      const wss = new WebSocketServer({
        host: bind,
        port,
        maxPayload: P.MAX_FRAME,
        verifyClient: (info, done) => {
          const ip = TS.peerIp(info.req.socket.remoteAddress);
          Promise.resolve(this.authorize(ip, info.req))
            .then((a) => {
              if (!a || !a.ok) {
                console.warn('[tote] refused device connection from ' + ip + ': ' + (a && a.reason));
                return done(false, 403, (a && a.reason) || 'refused');
              }
              if (this.access?.role(a.id) === 'blocked') return done(false,403,'Access blocked by this device');
              info.req.toteAuth = a;
              done(true);
            })
            .catch((e) => done(false, 403, e.message));
        },
      });
      wss.once('listening', () => {
        this.wss = wss;
        this.address = bind + ':' + wss.address().port;   // port 0 means "pick one" (tests)
        wss.off('error', reject);
        wss.on('error', (e) => console.error('[tote] device server:', e.message));
        if (this.advertise) this.stopAdvertising = require('./discovery').advertise({ address: bind, port: wss.address().port, name: this.device, version: this.tote,
          ...(this.access ? {status:async () => {
            // Re-check active access during discovery too, covering permission
            // file recovery or a device that changes ownership.
            const status = await this.access.discovery();
            this.recheck(new Set(status.peers.filter(p => p.ours).map(p => p.id)));
            return status;
          }} : {}) });
        resolve(this.address);
      });
      wss.once('error', reject);
      wss.on('connection', (ws, req) => this.accept(ws, req.toteAuth || {}));
    });
  }

  activePeers() { return [...this.peers.values()].filter(p => p.connected); }
  recheck(owned) {
    if (!this.access) return;
    for (const [transport,peer] of this.peers) {
      let current;
      try { current = this.access.role(peer.id); } catch {}
      if (current !== peer.role || (owned && peer.id && !owned.has(peer.id))) transport.stop(4003,'Device access changed');
    }
  }
  accept(ws, auth) {
    let vid = null;
    let role;
    try { role = this.access ? this.access.role(auth.id) : 'full'; } catch {}
    if (!role || role === 'blocked') return ws.close(4003,'Device access changed');
    const peer = {id:auth.id,name:auth.name,role,connected:false};
    const readOnly = role === 'observe';
    const calls = new Set();
    const transport = new Transport(ws, { limits: this.limits, onStop: (code, reason) => {
      if (code !== 1000) this.host.diagnostics?.add('connection', reason);
      clearTimeout(helloTimer);
      if (vid) this.host.removeViewer(vid);
      vid = null; this.transports.delete(transport); this.peers.delete(transport);
    } });
    this.transports.add(transport);
    this.peers.set(transport,peer);
    const helloTimer = setTimeout(() => transport.stop(4000, 'Viewer hello timed out'), this.limits.helloMs);
    helloTimer.unref?.();
    const send = msg => transport.send(msg);

    ws.on('message', (raw) => {
      if (transport.stopped) return;
      const { msg, error } = P.decode(raw);
      if (error) return transport.stop(4000, error);
      if (!vid) {
        // Nothing is served before a hello that speaks our version.
        const bad = P.checkHello(msg);
        if (bad) {
          send({ t: 'hello', v: P.VERSION, role: 'host', device: this.device, tote: this.tote, error: bad });
          return transport.stop(4002, bad.slice(0, 120));
        }
        // An authenticated probe never becomes a viewer or arms a watcher.
        if (msg.role === 'probe') {
          const hello = P.hello('host', this.device, this.tote);
          if (msg.alerts === 1) {
            if (!readOnly && this.allowedMethod('ops:snapshot') && this.host.operations?.alerts) {
              try { hello.alerts = this.host.operations.alerts(); }
              catch { /* Mark this check unavailable without leaking other metadata. */ }
            }
          } else if (msg.inbox === 1 && this.allowedMethod('ops:snapshot') && this.host.operations) {
            try { hello.inbox = this.host.operations.preview(readOnly); }
            catch { /* keep discovery working, mark the preview unavailable */ }
          }
          send(hello);
          return transport.stop(1000, 'probe answered');
        }
        clearTimeout(helloTimer);
        transport.flow = msg.flow === 1;
        vid = this.instance + ':r' + (++this.seq) + ':' + (auth.name || 'device');
        peer.connected = true;
        this.host.addViewer({ id: vid, readOnly, send: (e, p) => send({ t: 'ev', e, p }) });
        return send({ ...P.hello('host', this.device, this.tote), ...(readOnly ? {readOnly:true} :
          this.allowedMethod('ops:snapshot') && this.host.operations?.alerts ? {alertWatch:1} : {}),
          ...(!readOnly && this.allowedMethod('workspace:transfer') ? {shareInbox:1} : {}),
          ...(transport.flow ? { flow: 1 } : {}) });
      }
      if (msg.t === 'ack') { if (transport.flow) transport.ack(msg.seq); return; }
      if (msg.t !== 'call') return;
      if (!this.allowedMethod(msg.m)) {
        return send({ t: 'ret', id: msg.id, ok: false, e: 'Not callable from another device: ' + msg.m });
      }
      if (calls.has(msg.id)) return transport.stop(4000, 'Duplicate pending call id');
      if (calls.size >= this.limits.calls) return transport.stop(1013, 'Too many pending device calls; check results before retrying');
      calls.add(msg.id);
      this.host.call(msg.m, vid, msg.a).then(
        (r) => send({ t: 'ret', id: msg.id, ok: true, r: r === undefined ? null : r }),
        (e) => send({ t: 'ret', id: msg.id, ok: false, e: (e && e.message) || String(e) }),
      ).finally(() => calls.delete(msg.id));
    });

    // A machine that drops off the tailnet leaves its viewer behind unless
    // this fires; its sessions keep running, as a closed window's do.
  }

  stop() {
    this.stopAdvertising?.(); this.stopAdvertising = null;
    const wss = this.wss;
    this.wss = null;
    this.address = null;
    if (!wss) return Promise.resolve();
    for (const transport of this.transports) transport.stop(1001, 'Host stopped sharing');
    return new Promise((r) => wss.close(() => r()));
  }
}

// The production authorizer: whois the caller, compare owners.
function tailnetAuthorizer() {
  return async (ip, req) => {
    if (req?.headers?.origin !== undefined) return { ok: false, reason: 'Native device connection required' };
    const [status,identity] = await Promise.all([TS.status(),TS.whois(ip)]);
    if (status.backend !== 'Running' || !status.self.ip4 || TS.peerIp(req?.socket?.localAddress) !== status.self.ip4)
      return {ok:false,reason:'Tailscale identity changed'};
    return TS.authorize(status.owner,identity);
  };
}

module.exports = { DeviceServer, tailnetAuthorizer };
