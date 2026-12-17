// Notification tokens are one-time handles into this process. A cold
// start has no remembered destination and opens the normal Inbox.
import Inbox from '../../src/shared/inbox.js';

export function createAlerts({native,load,save,open,active,changed}) {
  const seen = new Set(), known = new Set(), pending = new Map(), recent = new Map();
  let watch = null, revision = 0;
  let enabled = !!load('tote.alerts',false), denied = false, tapped;
  const muted = new Set(load('tote.muted',[]).filter(id=>typeof id==='string').slice(-256));
  const validRun = run=>typeof run==='string' && /^[a-zA-Z0-9_-]{1,80}$/.test(run);
  function limited(set,value,max) {
    set.add(value);
    if (set.size>max) set.delete(set.values().next().value);
  }
  function events(id) {
    if (!recent.has(id)) {
      recent.set(id,new Set());
      if (recent.size>32) recent.delete(recent.keys().next().value);
    }
    return recent.get(id);
  }
  async function update(op='state',device,current) {
    if (!native?.watch || (op==='sync' && !watch)) return;
    const id = device?.id || watch?.device;
    const options = {op};
    if (op==='start' || op==='sync') {
      Object.assign(options,{device:id,recent:[...events(id)],muted:[...muted]});
      if (op==='start') Object.assign(options,{address:device.address,port:device.port});
      if (current && current.length<=128) options.current=current;
    }
    const epoch = ++revision;
    const reply = await native.watch(options);
    if (epoch!==revision) return;
    if (validRun(reply.device) && Array.isArray(reply.seen)) {
      const keys = events(reply.device);
      for (const key of reply.seen.slice(-512)) limited(keys,key,512);
    }
    watch = reply.watching && validRun(reply.device) ?
      {device:reply.device,until:Date.now()+reply.remaining} : null;
    changed();
  }
  const sync = current=>update('sync',null,current).catch(()=>{});
  const stop = ()=>update('stop');
  function clear(token) {
    pending.delete(token);
    native?.clear({token}).catch(()=>{});
  }
  function remove(device) {
    known.delete(device);
    recent.delete(device);
    if (watch?.device===device) stop().catch(()=>{});
    for (const [token,entry] of pending) if (entry.device===device) clear(token);
  }
  function mutedRun(run) {return muted.has(run);}
  function mute(run) {
    if (!validRun(run)) return;
    if (muted.has(run)) muted.delete(run);
    else limited(muted,run,256);
    save('tote.muted',[...muted]);
    for (const [token,entry] of pending) if (muted.has(entry.destination.runId)) clear(token);
    sync();
    changed();
  }
  function route() {
    if (!tapped || !active()) return;
    const entry = tapped;
    tapped = null;
    if (enabled && !muted.has(entry.destination.runId)) open(entry.device,entry.destination);
  }
  async function resume() {
    await update().catch(()=>{});
    route();
  }
  async function init() {
    if (!native) return;
    await native.addListener('open',({token,device,destination})=>{
      let entry = pending.get(token);
      if (entry) pending.delete(token);
      else if (validRun(device) && destination &&
          [destination.id,destination.runId,destination.attentionId].every(validRun) &&
          typeof destination.wsId==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(destination.wsId)) {
        entry = {device,destination};
      } else return;
      tapped = entry;
      route();
    });
    if (enabled) { await permission(false); await resume(); }
    else await stop().catch(()=>{});
  }
  async function permission(ask) {
    try {
      const response = await (ask ? native.enable() : native.current());
      denied = !response.granted;
    } catch {denied = true;}
    if (denied) await stop().catch(()=>{});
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
    await stop().catch(()=>{});
    await native?.clear({}).catch(()=>{});
    changed();
  }
  function observe(device,sessions,partial=false) {
    if (!native || !active() || !device?.id || !Array.isArray(sessions)) return;
    const announce = known.has(device.id);
    known.add(device.id);
    const candidates = sessions.filter(s=>s?.attention && typeof s.attention.id==='string' && !s.attention.sentAt && validRun(s.runId));
    const rows = Inbox.index([{key:device.id,online:true,data:{spaces:[],sessions:candidates}}]).rows;
    const current = new Set(), keys = events(device.id), activeKeys = [];
    for (const row of rows) {
      if (!row.waiting && !row.review) continue;
      current.add(row.notice);
      const key = row.runId+':'+row.attention.id;
      activeKeys.push(key);
      const duplicate = keys.has(key) || seen.has(row.notice);
      if (validRun(row.attention.id)) limited(keys,key,512);
      if (duplicate) continue;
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
    if (watch?.device===device.id) sync(partial ? undefined : activeKeys);
    if (!partial) for (const [token,entry] of pending)
      if (entry.device===device.id && !current.has(entry.notice)) clear(token);
  }
  return {init,resume,pause:()=>sync(),observe,remove,mute,mutedRun,toggle,permission,stop,refresh:()=>update(),
    start:device=>enabled && device && update('start',device),
    status:()=>({enabled,denied,supported:!!native,watch})};
}
