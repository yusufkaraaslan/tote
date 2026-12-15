import Inbox from '../../src/shared/inbox.js';

const $ = id => document.getElementById(id);

// Preview data is memory-only. It lives through a failed refresh, visibly
// stale, and is removed as soon as a computer is forgotten.
export function createInbox(open) {
  const previews = new Map();
  function verified(device, data) {
    const valid = data?.version === 1 && Array.isArray(data.spaces) && Array.isArray(data.sessions) &&
      data.sessions.length <= 128 && data.spaces.length <= 128 &&
      data.spaces.every(w => typeof w?.id === 'string' && typeof w.name === 'string') &&
      data.sessions.every(s => s && [s.id,s.wsId,s.runId].every(id => typeof id === 'string' && id));
    previews.set(device.id, {online:true,data:valid ? data : null});
  }
  function unavailable(id) {
    if (previews.has(id)) previews.get(id).online = false;
  }
  function pause() { for (const id of previews.keys()) unavailable(id); }
  function card(row) {
    const button = document.createElement('button');
    button.className = 'inbox-session';
    button.dataset.priority = row.waiting ? 'waiting' : row.review ? 'review' : 'normal';
    const name = document.createElement('strong'), state = document.createElement('span'), sub = document.createElement('small');
    name.textContent = row.displayTitle;
    state.textContent = Inbox.describe(row);
    sub.textContent = [row.profileTitle !== row.title && row.profileTitle,row.workspace,row.device.name,row.readOnly ? 'Read-only' : '',Inbox.age(row.when)].filter(Boolean).join(' · ');
    button.disabled = !row.device.online;
    button.append(name,state,sub);
    button.onclick = () => open(row.device.device,Inbox.destination(row));
    return button;
  }
  let current = [];
  const field = $('inbox-search');
  field.oninput = () => render(current);
  function render(devices) {
    current = devices;
    for (const id of previews.keys()) if (!devices.some(d => d.id === id)) previews.delete(id);
    const all = devices.map(device => ({device,key:device.id,name:device.name,...previews.get(device.id)}));
    const model = Inbox.index(all);
    const priority = [...model.waiting,...model.review];
    const query = field.value.trim();
    const matches = Inbox.search(priority,query);
    const other = Inbox.search(model.rows.filter(r => !r.device.online || !(r.waiting || r.review)),query);
    field.hidden = !query && model.rows.length < 2;
    $('inbox-no-matches').hidden = !query || !!(other.length + matches.length);
    if (query) $('inbox-all').open = true;
    $('mobile-inbox').hidden = !all.length;
    const messages = [];
    if (model.offline.length) messages.push('Status unknown · ' + model.offline.map(d => d.name).join(', '));
    if (model.legacy.length) messages.push('Open computer to browse · ' + model.legacy.map(d => d.name).join(', '));
    if (all.some(d => d.online && d.data?.partial)) messages.push('Showing a limited list. Open a computer for all sessions.');
    $('inbox-warning').hidden = !messages.length;
    $('inbox-warning').textContent = messages.join('\n');
    $('inbox-count').textContent = priority.length ? priority.length + ' to check'
      : model.live.length ? model.live.length + ' live' : messages.length ? '' : 'No live sessions';
    $('inbox-attention').replaceChildren(...matches.map(card));
    $('inbox-all').hidden = !other.length;
    $('inbox-all').querySelector('summary').textContent = (priority.length ? 'Other sessions' : 'Sessions') + ' (' + other.length + ')';
    $('inbox-sessions').replaceChildren(...other.map(card));
  }
  return {verified,unavailable,render,pause};
}

export function requestLabel(session) {
  return Inbox.describe({...session,device:{online:true},state:Inbox.kind(session),
    label:Inbox.label(session)});
}
