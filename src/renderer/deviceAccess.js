// This panel always administers the computer running the window, even
// while that window is browsing a different host.
(() => {
  const root = $('#device-access');
  if (!tote.deviceAccess) { root.hidden = true; return; }
  const roleNames = {full:'Full control',observe:'Terminals only',blocked:'Blocked'};
  let snapshot, ticket = 0;
  const status = $('#access-status'), list = $('#access-list');
  function explain(e) {
    status.textContent = /local:(setA|a)ccess/.test(e.message)
      ? 'Device rules need a newer background host. Let active agents finish before switching hosts.'
      : 'Could not check access. ' + e.message;
  }
  async function refresh() {
    const request = ++ticket;
    try {
      const result = await tote.deviceAccess();
      if (request !== ticket || !result) return;
      paint(result);
    } catch (e) { if (request === ticket) explain(e); }
  }
  async function change(select,peer) {
    const revision = snapshot.revision;
    const value = select.value;
    const role = value === 'default' ? snapshot.defaultRole : value;
    const target = peer ? peer.name : 'All devices without an individual rule';
    const change = role === 'full' ? 'Full control allows reading and changing files, running commands, answering agents and controlling shared browser sessions.'
      : role === 'observe' ? 'They can read live terminal output and history, which may contain private data. They cannot type or access the file browser.'
      : 'They will lose access to this computer. Its agents will continue running.';
    if (!confirm(target + ' · ' + roleNames[role] + '\n\n' + change +
        (snapshot.suspended && !peer ? '\n\nThis resumes the individual rules below.' : '') +
        '\n\nAffected viewers will disconnect. Apply this change?')) {
      paint(snapshot);
      return;
    }
    list.inert = true;
    ++ticket;
    try {
      paint(await tote.setDeviceAccess({revision,id:peer?.id ?? null,role:value}));
      toast('Access updated on this computer.','success');
    } catch (error) {
      toast(error.message,'error');
      await refresh();
    } finally { list.inert = false; }
  }
  function paint(data) {
    snapshot = data;
    const summary = data.active + (data.active === 1 ? ' connected viewer.' : ' connected viewers.');
    status.textContent = data.suspended
      ? 'Sharing is paused after permissions recovery. Check the rules and choose a default to resume.'
      : summary + (data.available ? '' : ' Tailscale is unavailable. Showing saved rules.');
    list.replaceChildren();
    for (const peer of [null,...data.peers]) {
      const title = peer?.name || 'Default for your devices';
      const sub = peer ? [peer.viewers ? peer.viewers + ' connected' : peer.online ? 'Online' : 'Offline',
        peer.os,peer.address,peer.id].filter(Boolean).join(' · ') : 'Applies to devices without a rule, including new ones.';
      const {row} = setRow(title,{sub});
      const select = document.createElement('select');
      select.setAttribute('aria-label',title + ' access');
      if (peer) select.add(new Option('Default · ' + roleNames[data.defaultRole],'default'));
      else if (data.suspended) select.add(new Option('Paused',''));
      for (const [id,name] of Object.entries(roleNames)) select.add(new Option(name,id));
      select.value = peer?.role ?? (data.suspended ? '' : data.defaultRole);
      select.onchange = () => { if (select.value) change(select,peer); };
      row.append(select);
      list.append(row);
    }
  }
  $('#access-refresh').onclick = refresh;
  window.DevicePermissions = {refresh};
})();
