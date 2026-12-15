// Only terminal composer edits pass this boundary. Web fields, passwords,
// connection data and terminal output are never included.
export const DAY = 86400000;
function check(item, now) {
  const parts = JSON.parse(item.key);
  if (!Array.isArray(parts) || parts.length !== 3 || parts.some(v => typeof v !== 'string' || !v || v.length > 256) ||
      typeof item.id !== 'string' || item.id.length > 80 || typeof item.text !== 'string' ||
      typeof item.label !== 'string' || item.label.length > 250 || typeof item.run !== 'string' || item.run.length > 128 ||
      !Number.isSafeInteger(item.at) || item.at > now + DAY) throw Error('Unexpected protected draft format.');
  return item.text && item.at > now - DAY;
}
export function createRecovery(storage, {notice, now = Date.now, changed = () => {}}) {
  const active = new Map(), recovered = new Map();
  let enabled = false, revision = '', broken = false, timer, writes = Promise.resolve(), problem = '';
  function prune() {
    const cutoff = now() - DAY;
    for (const [id,item] of recovered) if (item.at <= cutoff) recovered.delete(id);
  }
  function serial(op) {
    const next = writes.then(op);
    writes = next.catch(error => {
      const reason = error.message || 'Draft recovery is unavailable.';
      if (problem !== reason) notice(reason);
      problem = reason;
      changed();
    });
    return next;
  }
  async function write() {
    prune();
    const entries = [...recovered.values(), ...active.values()].filter(item => check(item,now()));
    const value = JSON.stringify(entries);
    if (entries.length > 64 || new TextEncoder().encode(value).length > 1048576)
      throw Error('Protected draft storage is full. Review and discard older messages to save more.');
    const saved = await storage.saveDrafts({revision,value});
    if (!saved?.revision) throw Error('Draft protection was not confirmed.');
    revision = saved.revision;
    problem = '';
  }
  async function init() {
    try {
      const loaded = await storage.loadDrafts();
      if (loaded.revision) {
        const entries = JSON.parse(loaded.value);
        if (!Array.isArray(entries) || entries.length > 64) throw Error();
        const valid = entries.filter(item => check(item, now()));
        revision = loaded.revision;
        enabled = true;
        for (const item of valid) recovered.set(item.id,item);
        if (entries.length !== valid.length) await serial(write);
      }
    } catch {
      broken = true;
      problem = 'Cannot open the protected copy. Your current messages stay in memory. Reset recovery to start over.';
      notice(problem);
    }
    changed();
  }
  function setEnabled(on) {
    clearTimeout(timer);
    return serial(async () => {
      if (on) {
        if (broken) throw Error('Reset draft recovery first.');
        await write();
      } else {
        await storage.clearDrafts({revision,reset:broken});
        broken = false; problem = ''; revision = ''; recovered.clear();
      }
      enabled = on;
      changed();
    });
  }
  function flush() {
    clearTimeout(timer);
    return serial(async () => { if (enabled && !broken) await write(); });
  }
  function edit(key, text, {label = '', run = '', uncertain = false} = {}) {
    const previous = active.get(key);
    if (!text && !previous) return;
    if (text && previous?.text === text && previous.uncertain === uncertain && previous.run === run) return;
    if (text) active.set(key, {id:previous?.id || crypto.randomUUID(), key, text,
      label:label.slice(0,250), run, uncertain, at:now()});
    else active.delete(key);
    clearTimeout(timer);
    timer = setTimeout(flush, 220);
  }
  function discard(id) {
    recovered.delete(id);
    changed();
    return flush();
  }
  function removeDevice(deviceId) {
    for (const item of recovered.values()) if (JSON.parse(item.key)[0] === deviceId) recovered.delete(item.id);
    for (const key of active.keys()) if (JSON.parse(key)[0] === deviceId) active.delete(key);
    changed();
    return flush();
  }
  return {
    init, setEnabled, edit, flush, discard, removeDevice,
    // Keep an old run's unsent message in Drafts. A reused terminal id
    // must never load it into a different process's composer.
    retire(key) {
      const previous = active.get(key);
      if (!previous) return;
      recovered.set(previous.id,previous);
      active.delete(key);
      changed();
    },
    active:key => active.get(key),
    recovered() { prune(); return [...recovered.values()]; },
    status:() => ({enabled,broken,problem}),
  };
}
