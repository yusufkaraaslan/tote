// Notification tokens are random handles into this foreground viewer. A
// cold start has no remembered destination and opens the normal Inbox.
import Inbox from '../../src/shared/inbox.js';

export function createAlerts({native,load,save,open,active,changed}) {
  const seen = new Set(), known = new Set(), pending = new Map();
  let enabled = !!load('tote.alerts',false), denied = false, tapped;
  const muted = new Set(load('tote.muted',[]).filter(id=>typeof id==='string').slice(-256));
  const validRun = run=>typeof run==='string' && /^[a-zA-Z0-9_-]{1,80}$/.test(run);
  function limited(set,value,max) {
    set.add(value);
    if (set.size>max) set.delete(set.values().next().value);
  }
  function clear(token) {
    pending.delete(token);
    native?.clear({token}).catch(()=>{});
  }
  function remove(device) {
    known.delete(device);
    for (const [token,entry] of pending) if (entry.device===device) clear(token);
  }
  function mutedRun(run) {return muted.has(run);}
  function mute(run) {
    if (!validRun(run)) return;
    if (muted.has(run)) muted.delete(run);
    else limited(muted,run,256);
    save('tote.muted',[...muted]);
    for (const [token,entry] of pending) if (muted.has(entry.destination.runId)) clear(token);
    changed();
  }
  function resume() {
    if (!tapped || !active()) return;
    const entry = tapped;
    tapped = null;
    if (enabled && !muted.has(entry.destination.runId)) open(entry.device,entry.destination);
  }
  async function init() {
    if (!native) return;
    await native.addListener('open',({token})=>{
      const entry = pending.get(token);
      if (!entry) return;
      pending.delete(token);
      tapped = entry;
      resume();
    });
    if (enabled) await permission(false);
  }
  async function permission(ask) {
    try {
      const response = await (ask ? native.enable() : native.current());
      denied = !response.granted;
    } catch {denied = true;}
    if (denied || ask) {
      enabled = !denied;
      save('tote.alerts',enabled);
    }
    changed();
  }
  async function toggle(on) {
    if (on) return permission(true);
    enabled = false;
    denied = false;
    tapped = null;
    save('tote.alerts',false);
    pending.clear();
    await native?.clear({}).catch(()=>{});
    changed();
  }
  function observe(device,sessions,partial=false) {
    if (!native || !active() || !device?.id || !Array.isArray(sessions)) return;
    const announce = known.has(device.id);
    known.add(device.id);
    const candidates = sessions.filter(s=>s?.attention && typeof s.attention.id==='string' && !s.attention.sentAt && validRun(s.runId));
    const rows = Inbox.index([{key:device.id,online:true,data:{spaces:[],sessions:candidates}}]).rows;
    const current = new Set();
    for (const row of rows) {
      if (!row.waiting && !row.review) continue;
      current.add(row.notice);
      if (seen.has(row.notice)) continue;
      limited(seen,row.notice,512);
      if (!enabled || !announce || muted.has(row.runId)) continue;
      const token = crypto.randomUUID();
      const destination = {...Inbox.destination(row),attentionId:row.attention.id};
      pending.set(token,{device:device.id,notice:row.notice,destination});
      if (pending.size>32) clear(pending.keys().next().value);
      native.show({type:row.review?'review':'attention',token}).then(response=>{
        if (!response.granted && pending.has(token)) {clear(token);permission(false);}
      },()=>{clear(token);permission(false);});
    }
    if (!partial) for (const [token,entry] of pending)
      if (entry.device===device.id && !current.has(entry.notice)) clear(token);
  }
  return {init,resume,observe,remove,mute,mutedRun,toggle,permission,status:()=>({enabled,denied,supported:!!native})};
}
