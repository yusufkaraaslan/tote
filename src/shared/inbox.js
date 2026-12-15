// One source of status language and identity for both viewers. The row key
// includes the computer: session IDs are unique only within one host.
(function(root) {
  const labels = {
    reply:'Needs reply', permission:'Permission requested', review:'Ready for review',
    failed:'Needs attention', working:'Working', running:'Running', exited:'Exited',
  };
  const waiting = new Set(['reply','permission','failed']);
  function kind(session) {
    const event = session.attention?.kind;
    if (event === 'review' || event === 'failed') return event;
    if (!session.alive) return 'exited';
    if (event === 'reply' || event === 'permission') return event;
    return session.working && session.signaling ? 'working' : 'running';
  }
  const destination = row => ({id:row.id, runId:row.runId, wsId:row.wsId});
  // Two copies of a CLI profile often have the same title. Use the same
  // stable short identifier as the task picker, only when needed.
  function displayNames(sessions) {
    const title = s => typeof s.title === 'string' && s.title.trim() || 'Terminal';
    const key = s => JSON.stringify([s.wsId,title(s).toLowerCase()]);
    const counts = new Map();
    for (const s of sessions) {
      if (s && (!s.kind || s.kind === 'agent')) counts.set(key(s),(counts.get(key(s)) || 0) + 1);
    }
    return s => title(s) + (counts.get(key(s)) > 1 && typeof s.runId === 'string' && s.runId ? ' · '+s.runId.slice(-6) : '');
  }
  function index(devices) {
    const rows = [], offline = [], legacy = [], tasks = [];
    for (const device of devices) {
      if (!device.online) offline.push(device);
      else if (!device.data?.version) legacy.push(device);
      const data = device.data;
      if (!data) continue;
      const names = new Map(data.spaces.map(w => [w.id,w.name]));
      const displayName = displayNames(data.sessions);
      for (const session of data.sessions) {
        if (!session?.id || (session.kind && session.kind !== 'agent')) continue;
        const state = kind(session), event = session.attention;
        const token = JSON.stringify([device.key,session.wsId,session.id,session.runId || '']);
        rows.push({...session, displayTitle:displayName(session), token, device, state, label:labels[state],
          workspace:names.get(session.wsId) || 'Removed workspace',
          waiting:waiting.has(state), review:state === 'review',
          readOnly:!!(data.readOnly || session.readOnly),
          when:event?.at || session.endedAt || session.lastEventAt || session.lastOutputAt || session.startedAt,
          notice:event && JSON.stringify([token,event.id]),
        });
      }
      for (const task of data.tasks || []) tasks.push({...task,device,workspace:names.get(task.wsId)});
    }
    const rank = row => !row.device.online ? 4 : row.waiting ? 0 : row.review ? 1 : row.alive ? 2 : 3;
    rows.sort((a,b) => rank(a)-rank(b) || (b.when || 0)-(a.when || 0) || a.token.localeCompare(b.token));
    return {devices, rows, tasks, offline, legacy,
      waiting:rows.filter(r => r.device.online && r.waiting), review:rows.filter(r => r.device.online && r.review),
      live:rows.filter(r => r.device.online && r.alive)};
  }
  function search(rows, text) {
    const search = typeof module === 'object' && module.exports ? require('./search') : root.ToteSearch;
    if (search) {
      const matches = search.query(text);
      return rows.filter(row => matches(row.displayTitle || row.title,row.workspace,row.device.name,row.label,row.profileId,row.profileTitle));
    }
    const keywords = text.toLowerCase().trim().split(/\s+/);
    return rows.filter(row => {
      const target = [row.displayTitle || row.title,row.workspace,row.device.name,row.label,row.profileId,row.profileTitle].join(' ').toLowerCase();
      return keywords.every(word => target.includes(word));
    });
  }
  function age(timestamp, now = Date.now()) {
    if (!timestamp) return '';
    const seconds = (now - timestamp) / 1000;
    if (seconds < 60) return 'Just now';
    if (seconds < 3600) return Math.floor(seconds / 60) + 'm ago';
    if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago';
    return Math.floor(seconds / 86400) + 'd ago';
  }
  function describe(row) {
    if (!row.device.online) return 'Last known · ' + row.label;
    if (row.attention?.sentAt) return 'Input sent · Awaiting confirmation';
    if (row.attention?.manual) return 'Marked for review';
    if (row.state === 'exited' && Number.isInteger(row.exitCode)) return 'Exited · code ' + row.exitCode;
    if (row.signalsUnavailable) return 'Status unavailable · Open terminal';
    if (row.state === 'running' && row.source && !row.signaling) return 'Running · Waiting for hook';
    return row.label;
  }
  async function read(request, legacy) {
    let data;
    try { data = await request(); }
    catch (error) {
      if (!/(?:Not a host method|Not callable from another device): ops:snapshot/.test(error.message)) throw error;
      data = null;
    }
    if (data === null) {
      const [spaces,sessions] = await legacy();
      data = {version:0,spaces:spaces.list,sessions};
    }
    if (!data || !Array.isArray(data.sessions) || !Array.isArray(data.spaces)) throw Error('Invalid Inbox response.');
    return data;
  }
  const api = {index,displayNames,label:s => labels[kind(s)],kind,search,destination,age,describe,read};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ToteInbox = api;
})(typeof window !== 'undefined' ? window : globalThis);
