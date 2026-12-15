// Terminal sessions, owned by the host rather than by whichever window
// started them.
//
// A session is a pty plus a headless mirror of its screen. The mirror is what
// lets a viewer arrive late -- a second window, or (in the devices design)
// another machine -- and see the agent as it is now instead of an empty pane:
// attach() sends the serialized screen and scrollback, then live output. Any
// number of viewers can be subscribed to one session at once.
//
// Ids are chosen by the viewer that creates the session, not counted here. A
// term leaf is persisted in views.json before the pty exists (the pane has to
// be placed and fitted first, so the pty starts at its real size), and a
// counter restarting at 1 every run would let a stale leaf from the last run
// mount a brand-new session that happens to reuse its number.
const { createHash, randomUUID } = require('node:crypto');
const { Terminal } = require('@xterm/headless');
const { SerializeAddon } = require('@xterm/addon-serialize');

const SID = /^[A-Za-z0-9_-]{1,64}$/;
const SCROLLBACK = 5000;     // matches desktop and Android viewer options

function screenHash(s) {
  return createHash('sha256').update(s.ser.serialize({scrollback:0})).digest('hex');
}

function screenText(s, maxLines = 80, limit = 16000) {
  const buffer = s.mirror.buffer.active, lines = [];
  for (let i=buffer.length-1; i>=buffer.baseY && lines.length<maxLines; i--) {
    const line = buffer.getLine(i)?.translateToString(true) || '';
    if (line || lines.length) lines.unshift(line);
  }
  return lines.join('\n').slice(-limit);
}

function currentChoice(s, viewerId, token) {
  const ticket = s.choices.get(viewerId);
  return s.meta.permission && ticket && ticket.token === token &&
    ticket.permissionId === s.meta.permission.id && ticket.epoch === s.inputEpoch &&
    ticket.expires >= Date.now() && ticket.screen === screenHash(s);
}

class Sessions {
  // deliver(viewerId, event, payload) -- the host routes it to that viewer.
  constructor(ptys, deliver) {
    this.ptys = ptys;
    this.deliver = deliver;
    this.map = new Map();    // sid -> { meta, ptyId, mirror, ser, subs, pending }
  }

  list() {
    return [...this.map.values()].map(s => {
      s.signals?.drain(s.meta);
      return {...s.meta, attention:s.meta.attention ? {...s.meta.attention} : null,
        viewers:new Set([...s.subs,...s.pending.keys()]).size};
    });
  }

  diagnostics(viewerId) {
    return [...this.map.values()].slice(0, 64).map(s => ({
      id: s.meta.id, alive: s.meta.alive, host: { cols: s.meta.cols, rows: s.meta.rows },
      controller: this.access(s, viewerId).controller,
    }));
  }

  get(sid) {
    const s = this.map.get(sid);
    return s ? { ...s.meta } : null;
  }

  // Start a pty for `spec` ({ file, args, cwd, cols, rows }). The creating
  // viewer is subscribed before the pty exists, so its first bytes -- a
  // host-key question, a Tailscale login URL -- cannot arrive unclaimed.
  spawn({ sid, meta, spec, viewerId, onData, onExit, signals = null, runId = randomUUID(), identity }) {
    if (!SID.test(String(sid))) throw new Error('Bad session id: ' + sid);
    if (this.map.has(sid)) throw new Error('Session already exists: ' + sid);
    const cols = spec.cols || 80, rows = spec.rows || 24;
    const mirror = new Terminal({ cols, rows, scrollback: SCROLLBACK, allowProposedApi: true });
    const ser = new SerializeAddon();
    mirror.loadAddon(ser);
    // The mirror is the one terminal that answers the program's queries (DA,
    // CPR, DECRQM, colour reports): every window drops its own xterm's
    // answers, or a program shown in two windows reads each reply twice.
    // See src/renderer/termreports.js.
    mirror.onData((reply) => { if (s.ptyId !== null) this.ptys.write(s.ptyId, reply); });
    const s = {
      meta: { kind: 'agent', title: '', ...meta, id: sid, runId, startedAt:Date.now(),
              profileTitle:meta?.profileTitle || meta?.title || 'Terminal',
              agentSource:signals?.source, confirmedInput:true, alive: true, exitCode: null, cols, rows, sizeSync: true, accessControl: true },
      ptyId: null, mirror, ser, signals, identity,
      submitted:new Set(), pendingWrites:new Set(), choices:new Map(),
      subs: new Set(viewerId ? [viewerId] : []),
      pending: new Map(),    // viewerId -> token, cancels stale attach callbacks
      sizeOwner: viewerId || null,
      observers: new Set(),
      controlEpoch: 0, inputEpoch: 0,
    };
    this.map.set(sid, s);
    try {
      s.ptyId = this.ptys.launch({ ...spec, cols, rows }, null,
        (data) => { if (this.map.get(sid) !== s) return; this.onData(sid, data); if (onData) onData(data); },
        (code) => { if (this.map.get(sid) !== s) return; this.onExit(sid, code); if (onExit) onExit(code); });
    } catch (e) {
      this.forget(sid);
      throw e;
    }
    return { ...s.meta };
  }

  onData(sid, data) {
    const s = this.map.get(sid);
    if (!s) return;
    s.meta.lastOutputAt = Date.now();
    // Deliver only after parsing: writes, resize barriers and snapshots must
    // describe the same grid in every viewer, including a late attach.
    s.mirror.write(data, () => {
      if (this.map.get(sid) === s) this.sendData(s, data);
    });
  }

  sendData(s, data, viewerId, replay = false) {
    for (const v of viewerId ? [viewerId] : s.subs) {
      this.deliver(v, 'pty:data', { id: s.meta.id, data,
        cols: s.meta.cols, rows: s.meta.rows, controlsSize: s.sizeOwner === v,
        ...this.access(s, v),
        ...(replay ? { replay: true } : {}) });
    }
  }

  onExit(sid, exitCode) {
    const s = this.map.get(sid);
    if (!s) return;          // killed and forgotten already
    s.signals?.drain(s.meta);
    s.identity?.drain();
    s.identity?.dispose();
    s.signals?.close();
    this.continuity?.update(s.meta.runId,{state:'ended',at:Date.now()});
    s.meta.alive = false;
    delete s.meta.permission;
    s.choices.clear();
    s.meta.endedAt = Date.now();
    s.meta.working = false;
    s.meta.exitCode = exitCode;
    s.ptyId = null;
    // A dead session stays listed, mirror and all, until a viewer closes its
    // pane: the last screen is usually the reason it died.
    s.mirror.write('', () => {
      if (this.map.get(sid) !== s) return;
      for (const v of s.subs) this.deliver(v, 'pty:exit', { id: sid, exitCode });
    });
    // A viewer mid-replay gets the exit after its snapshot (see attach).
  }

  access(s, viewerId) {
    return { readOnly: s.observers.has(viewerId),
      controller: !s.sizeOwner ? 'unclaimed' : s.sizeOwner === viewerId ? 'this-viewer' : 'another-viewer' };
  }

  setAccess(sid, viewerId, mode) {
    const s = this.map.get(sid);
    if (!s || !(s.subs.has(viewerId) || s.pending.has(viewerId))) throw Error('Attach to this terminal first');
    s.choices.delete(viewerId);
    if (mode === 'observe') {
      s.observers.add(viewerId);
      if (s.sizeOwner === viewerId) s.sizeOwner = null;
    } else if (mode === 'control') {
      s.observers.delete(viewerId);
      s.sizeOwner = viewerId;
      s.controlEpoch++; // An earlier queued resize cannot undo this explicit claim.
    } else throw Error('Unknown terminal access mode');
    this.sendData(s, '');
    return this.access(s, viewerId);
  }

  // The empty write is a parser barrier. Earlier bytes are in the snapshot;
  // later writes deliver after subscribing. A detach/re-attach invalidates the
  // old callback so it cannot resurrect a disconnected viewer.
  attach(sid, viewerId, readOnly = false, runId) {
    const s = this.map.get(sid);
    if (!s) throw new Error('No such session: ' + sid);
    if (runId !== undefined && runId !== s.meta.runId) throw Error('The session changed. Open the new session explicitly.');
    const token = {};
    s.choices.delete(viewerId);
    s.subs.delete(viewerId);
    s.pending.set(viewerId, token);
    if (readOnly) this.setAccess(sid, viewerId, 'observe');
    s.mirror.write('', () => {
      if (this.map.get(sid) !== s || s.pending.get(viewerId) !== token) return;
      this.sendData(s, s.ser.serialize(), viewerId, true);
      // Sending may synchronously disconnect an overloaded viewer.
      if (s.pending.get(viewerId) !== token) return;
      s.pending.delete(viewerId);
      s.subs.add(viewerId);
      if (!s.meta.alive) this.deliver(viewerId, 'pty:exit', { id: sid, exitCode: s.meta.exitCode });
    });
    return { ...s.meta, ...this.access(s, viewerId) };
  }

  detach(sid, viewerId) {
    const s = this.map.get(sid);
    if (!s) return;
    s.choices.delete(viewerId);
    s.subs.delete(viewerId);
    s.pending.delete(viewerId);
    if (s.sizeOwner === viewerId) {
      s.sizeOwner = null;
      this.sendData(s, '');
    }
  }

  detachAll(viewerId) {
    for (const [sid, s] of this.map) {
      this.detach(sid, viewerId);
      s.observers.delete(viewerId);
    }
  }

  assertWritable(s, viewerId) {
    if (viewerId && s?.observers.has(viewerId)) throw Error('Terminal is read-only. Take control first.');
  }

  checkWorkspaceRuns(wsId, expected) {
    if (expected === undefined) return; // legacy viewers
    const runs = this.list().filter(s => s.wsId === wsId && s.alive).map(s => s.runId);
    if (!Array.isArray(expected) || expected.length !== runs.length || runs.some(id => !expected.includes(id)))
      throw Error('Running terminals changed. Review the workspace again.');
  }

  assertWorkspaceWritable(wsId, viewerId) {
    for (const s of this.map.values()) {
      if (s.meta.wsId === wsId) this.assertWritable(s, viewerId);
    }
  }

  // Review one current permission menu, never infer a decision from its text.
  // No screen text enters the Inbox, the task store, diagnostics or the ticket.
  reviewChoice(request, viewer) {
    const {id:viewerId} = viewer;
    const s = this.map.get(request?.id);
    const check = (attaching = false) => {
      this.assertWritable(s,viewerId);
      s?.signals?.drain(s.meta);
      if (!s?.meta.alive || !s.meta.permission ||
          s.meta.permission.id !== request.permissionId || s.meta.runId !== request.runId ||
          s.meta.wsId !== request.wsId || viewer.wsId !== request.wsId || viewer.readOnly ||
          this.map.get(request.id) !== s || (!s.subs.has(viewerId) && !(attaching && s.pending.has(viewerId))))
        throw Error('Permission request changed. Review the current terminal.');
    };
    check(true); // A queued attach must have completed by the parser barrier below.
    if (s.pendingWrites.size >= 8) throw Error('Wait for pending terminal messages.');
    return new Promise((resolve,reject)=>{
      s.pendingWrites.add(reject);
      s.mirror.write('',()=>{
        if (!s.pendingWrites.delete(reject)) return;
        try {
          check();
          // Some CLIs return to the prompt after a refusal without emitting
          // a lifecycle hook. Only an explicit screen review can resume typing.
          // This path never writes to the PTY, even when the draft is nonempty.
          if (request.resumeToken !== undefined) {
            if (!currentChoice(s, viewerId, request.resumeToken))
              throw Error('The terminal changed. Review it again before resuming.');
            s.choices.clear();
            if (s.meta.attention?.id === s.meta.permission.id) s.meta.attention = null;
            delete s.meta.permission;
            return resolve({resumed:true});
          }
          const token = randomUUID(), screen = screenText(s);
          if (!screen.trim()) throw Error('Wait for the permission menu to appear.');
          s.choices.set(viewerId,{token,permissionId:request.permissionId,
            epoch:s.inputEpoch,screen:screenHash(s),expires:Date.now()+60000});
          resolve({token,screen,sent:!!s.meta.permission.sentAt});
        } catch (error) { reject(error); }
      });
    });
  }

  // Submit is the acknowledged path for a whole composed message. Require
  // the exact run and workspace through the parser barrier. Never enqueue
  // input again on a reconnect, even if the previous receipt was lost.
  submit(request, viewer, beforeWrite) {
    const {id:viewerId} = viewer;
    const {id,wsId,runId,data,inputId,attentionId} = request || {};
    const s = this.map.get(id);
    if (!s || !SID.test(inputId) || typeof inputId !== 'string' || inputId.length < 12 ||
        typeof data !== 'string' || !data.length || Buffer.byteLength(data) > 262144)
      throw Error('Invalid message or terminal. Check the destination and message size.');
    const check = () => {
      this.assertWritable(s,viewerId);
      s.signals?.drain(s.meta);
      if (this.map.get(id) !== s || !s.meta.alive || s.ptyId === null || s.meta.runId !== runId ||
          s.meta.wsId !== wsId || viewer.wsId !== wsId || viewer.readOnly || (!s.subs.has(viewerId) && !s.pending.has(viewerId)))
        throw Error('The terminal changed. Reopen it before sending.');
      if (s.meta.permission || request.choiceToken !== undefined) {
        if (s.meta.permission?.sentAt || data !== '\r' ||
            !currentChoice(s, viewerId, request.choiceToken))
          throw Error('Review the current permission menu before sending Enter.');
      }
      if (attentionId !== undefined && (s.meta.attention?.id ?? null) !== attentionId)
        throw Error('The agent request changed. Review it before sending.');
    };
    check();
    if (s.submitted.has(inputId)) throw Error('This message was already submitted. Check the terminal.');
    if (s.pendingWrites.size >= 8) throw Error('Wait for pending terminal messages.');
    s.submitted.add(inputId);
    if (s.submitted.size > 512) s.submitted.delete(s.submitted.values().next().value);
    return new Promise((resolve,reject) => {
      s.pendingWrites.add(reject);
      s.mirror.write('', () => {
        if (!s.pendingWrites.delete(reject)) return;
        try {
          check();
          if (s.meta.permission) s.choices.clear();
          beforeWrite?.(s);
          s.inputEpoch++;
          if (this.ptys.write(s.ptyId,data) === false) throw Error('Terminal exited before the message was sent.');
          if (s.meta.permission) s.meta.permission.sentAt = Date.now();
          if (s.meta.attention) s.meta.attention.sentAt = Date.now();
          resolve({accepted:true,inputId});
        } catch (error) { reject(error); }
      });
    });
  }

  write(sid, data, viewerId, runId, permissionId) {
    const s = this.map.get(sid);
    if (runId !== undefined && s?.meta.runId !== runId) throw Error('The terminal changed. Reopen it before sending.');
    this.assertWritable(s, viewerId);
    if (!s || s.ptyId === null) return;
    // A focus resize and its first keystroke travel together. Apply the
    // queued resize before handing input to the program, or its response
    // can be drawn for the previous viewer's width.
    return new Promise((resolve, reject) => s.mirror.write('', () => {
      if (s.observers.has(viewerId)) return reject(Error('Terminal is read-only. Take control first.'));
      if (this.map.get(sid) === s && s.ptyId !== null) {
        // Desktop key events are deliberate. A phone command or pasted
        // message must never press Enter on a newly arrived approval menu.
        if (permissionId !== undefined || (typeof data==='string' && /[\r\n]/.test(data))) s.signals?.drain(s.meta);
        if (permissionId !== undefined && (s.meta.permission?.id ?? null) !== permissionId)
          return reject(Error('Permission request changed. Review the terminal first.'));
        if (s.meta.permission && /[\r\n]/.test(data) && (permissionId !== undefined || data.length > 1))
          return reject(Error('Review the current permission menu before sending Enter.'));
        s.inputEpoch++;
        this.ptys.write(s.ptyId, data);
      }
      resolve();
    }));
  }

  // Only the controlling viewer's layout changes resize the shared PTY.
  // Explicit focus (or Android's Resize terminal) transfers control. Merely
  // opening another viewer must not start a resize tug-of-war.
  resize(sid, cols, rows, viewerId, claim = true) {
    const s = this.map.get(sid);
    this.assertWritable(s, viewerId);
    if (!s || !Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 1 || cols > 1000 || rows > 1000) return;
    const epoch = s.controlEpoch;
    s.mirror.write('', () => {
      if (this.map.get(sid) !== s || epoch !== s.controlEpoch || s.observers.has(viewerId)) return;
      if (viewerId && !s.subs.has(viewerId) && !s.pending.has(viewerId)) return;
      if (viewerId && !claim && s.sizeOwner !== viewerId) return;
      const changed = s.meta.cols !== cols || s.meta.rows !== rows;
      const ownerChanged = viewerId && s.sizeOwner !== viewerId;
      if (viewerId) s.sizeOwner = viewerId;
      if (changed) {
        s.mirror.resize(cols, rows);
        s.meta.cols = cols;
        s.meta.rows = rows;
        this.continuity?.resize();
      }
      if (changed || ownerChanged) this.sendData(s, '');
      // Publish the new grid before the program can redraw into it.
      if (changed && s.ptyId !== null) this.ptys.resize(s.ptyId, cols, rows);
    });
  }

  // Check the complete set before sending the first stop. A reused pane id
  // must never stop a different process after a confirmation dialog.
  stop(items, viewerId) {
    if (!Array.isArray(items) || !items.length || items.length > 1024) throw Error('Invalid terminal selection.');
    const checked = new Set();
    for (const item of items) {
      const s = this.map.get(item?.id);
      if (!s || checked.has(item.id) || s.meta.runId !== item.runId || s.meta.wsId !== item.wsId ||
          (s.meta.alive && item.alive !== true)) throw Error('The terminal selection changed. Review it again.');
      this.assertWritable(s, viewerId);
      checked.add(item.id);
    }
    // Remove all recovery entries in a single commit. A storage failure
    // must not leave just part of the confirmed set running.
    this.continuity?.forgetWhere(row => checked.has(row.id) && this.map.get(row.id).meta.runId === row.runId);
    for (const sid of checked) this.kill(sid, viewerId);
    return { stopped: checked.size };
  }

  // Closing a pane: kill the pty if it still runs, and forget the session.
  // Every other subscriber hears the exit, so its pane goes dead rather than
  // silently freezing.
  kill(sid, viewerId) {
    const s = this.map.get(sid);
    this.assertWritable(s, viewerId);
    if (!s) return;
    this.continuity?.forgetWhere(row => row.runId === s.meta.runId);
    if (s.ptyId !== null) {
      this.ptys.kill(s.ptyId);
      for (const v of s.subs) this.deliver(v, 'pty:exit', { id: sid, exitCode: null });
    }
    this.forget(sid);
  }

  killWhere(pred) {
    for (const s of [...this.map.values()]) if (pred(s.meta)) this.kill(s.meta.id);
  }

  forget(sid) {
    const s = this.map.get(sid);
    if (!s) return;
    this.map.delete(sid);
    s.identity?.dispose();
    s.signals?.close();
    for (const reject of s.pendingWrites) reject(Error('Terminal closed before delivery.'));
    s.pendingWrites.clear();
    try { s.mirror.dispose(); } catch {}
  }
}

module.exports = { Sessions, SID, screenText, screenHash };
