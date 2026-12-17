import Transfer from '../../src/shared/fileTransfer.js';
import { DeviceClient } from './client.js';

const sameFolder = (x,y) => x && y && ['id','name','path','host','rootVersion'].every(k=>x[k] === y[k]);
export function allowedName(name) {
  return typeof name === 'string' && !!name.trim() && name.length <= 240 && new TextEncoder().encode(name).length <= 240 &&
    !/[\\/:*?"<>|\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) && !/[. ]$/.test(name) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name);
}
const sizeText = n => n < 0 ? 'Unknown size · 64 MiB limit' : n < 1024 ? n+' B' :
  n < 1024**2 ? Math.ceil(n/1024)+' KiB' : (n/(1024**2)).toFixed(1)+' MiB';

// A short-lived viewer keeps sharing independent of the open terminal and
// its reconnect loop. The user chooses a computer AND a workspace per batch.
export function createIncoming({native,socketFactory,devices,active,notify}) {
  const $ = id=>document.getElementById(id);
  const dialog = $('incoming'), computer = $('incoming-computer'), space = $('incoming-space'),
    send = $('incoming-send'), cancel = $('incoming-cancel'), list = $('incoming-files'), status = $('incoming-status');
  let request, connection, target, spaces = [], files = [], busy = false, completed = 0, error, reading = false, canceled = false;
  const text = msg=>{status.textContent = msg;};
  const call = (op,fields={})=>native.transfer({op,token:request,...fields});
  const changes = () => {
    if (!connection?.ready || busy || reading) { send.disabled = true; return; }
    const chosen = files.filter(f=>f.check.checked);
    const names = chosen.map(f=>f.field.value);
    let why = '';
    if (!space.value) why = 'Choose the workspace that should receive the files.';
    else if (!chosen.length) why = 'Select at least one file.';
    else if (names.some(n=>!allowedName(n))) why = 'Use a plain filename without slashes or special characters.';
    else if (new Set(names.map(n=>n.normalize('NFC').toLowerCase())).size !== chosen.length)
      why = 'Give each selected file a different name.';
    send.disabled = !!why;
    text(why || 'To '+target.name+' / '+space.selectedOptions[0].text+' / inbox');
  };
  function renderFiles(entries) {
    list.replaceChildren();
    files = entries.map(item=>{
      const row = document.createElement('li'), field = document.createElement('input'),
        check = document.createElement('input'), label = document.createElement('label');
      check.type = 'checkbox';
      check.disabled = item.size > Transfer.maxBytes;
      check.checked = !check.disabled;
      check.setAttribute('aria-label','Include '+item.name);
      check.onchange = ()=>{ field.disabled = !check.checked; changes(); };
      field.value = item.name; field.disabled = check.disabled; field.maxLength = 240;
      field.autocomplete = 'off'; field.spellcheck = false;
      field.setAttribute('aria-label','Destination filename for '+item.name);
      field.oninput = changes;
      label.append(check);
      const info = document.createElement('span');
      info.textContent = check.disabled ? 'Over 2 GiB · unavailable' : sizeText(item.size);
      row.append(label,field,info); list.append(row);
      return {item,field,check};
    });
  }
  function disconnect() {
    const c = connection;
    connection = null; target = null; spaces = [];
    c?.close();
    space.replaceChildren(new Option('Choose workspace',''));
    space.disabled = send.disabled = true;
    computer.value = '';
  }
  function refreshDevices() {
    if (!dialog.open || busy) return;
    const prev = computer.value;
    computer.replaceChildren(new Option('Choose computer',''));
    for (const device of devices()) computer.add(new Option(device.name,device.id));
    computer.value = prev;
    if (target && !devices().some(d=>d.id===target.id && d.address===target.address && d.port===target.port)) {
      disconnect(); text('Computer changed. Choose it again.');
    } else if (!prev && !reading) text(devices().length ? 'Choose where to upload.' :
      'Open Tote on your computer and turn on Share device. Keep Tailscale connected.');
  }
  async function chooseHost() {
    const id = computer.value;
    disconnect();
    if (!id || !active() || busy) return;
    const d = devices().find(d=>d.id===id);
    if (!d) return;
    computer.value = id;
    target = {...d};
    const c = connection = new DeviceClient({socketFactory:(host,port)=>socketFactory(host,port,'share'),onClose:()=>{
      if (connection !== c || busy) return;
      disconnect(); text('Disconnected. Choose the computer again.');
    }});
    text('Checking workspaces…');
    try {
      const hello = await c.connect(d.address,d.port);
      if (c !== connection) return;
      if (hello.readOnly) throw Error('This phone has terminal-only access on that computer.');
      if (hello.shareInbox!==1)
        throw Error('This computer needs an updated background host. You can still upload from Files in the workspace.');
      const registry = await c.call('workspaces:list');
      if (connection !== c) return;
      spaces = registry.list;
      for (const w of spaces) space.add(new Option(w.name+(w.host ? ' · SSH '+w.host : ''),w.id));
      space.disabled = false;
      changes();
    } catch (e) { if (connection === c) { disconnect(); text(e.message); } }
  }
  function close() {
    disconnect();
    if (request) call('discard').catch(()=>{});
    request = null; files = []; list.replaceChildren();
    busy = reading = false;
    if (dialog.open) dialog.close();
  }
  const transfers = Transfer.actions({
    notify:msg=>{error=msg;},
    refresh:()=>{completed++;},
    status:(msg,cancellable)=>{
      if (!msg || !busy) return;
      text(msg); cancel.disabled = !cancellable;
    },
  });
  async function upload() {
    const c = connection, device = target, ws = spaces.find(w=>w.id===space.value);
    if (!ws || !c?.ready || !active() || send.disabled || busy) return;
    const token = request;
    busy = true;
    completed = 0; canceled = false; error = '';
    send.disabled = space.disabled = computer.disabled = true;
    list.inert = true;
    cancel.textContent = 'Cancel transfer';
    text('Checking the destination…');
    const selected = files.filter(f=>f.check.checked);
    const label = device.name+' / '+ws.name+' / inbox';
    const context = {wsId:ws.id,label,async connect() {
      const check = ()=>{
        if (!active() || !c.ready || connection !== c || request !== token ||
            !devices().some(d=>d.id===device.id && d.address===device.address && d.port===device.port))
          throw Error('Disconnected from the destination.');
      };
      check();
      await c.call('workspaces:setActive',[ws.id,{forUpload:true}]);
      return async req=>{
        if (req.op === 'upload') {
          check();
          const state = await c.call('workspaces:list');
          if (state.active !== ws.id || !sameFolder(ws,state.list.find(w=>w.id===ws.id)))
            throw Error('The workspace changed.');
          req.expected = ws;
        }
        if (req.op !== 'abort') check();
        return c.call('workspace:transfer',[req]);
      };
    }};
    const sources = selected.map(({item,field})=>({
      name:field.value,
      async open() {
        const read = (op,offset)=>native.transfer({token,op,id:item.id,offset});
        const {size} = await read('open');
        return {size,readChunk:async offset=>(await read('read',offset)).b64,close:()=>read('close')};
      },
    }));
    const ok = await transfers.receive(context,sources);
    if (request !== token) return;
    disconnect();
    busy = false;
    if (ok) {
      close(); notify('Uploaded '+completed+' to '+label);
    } else {
      call('discard').catch(()=>{});
      request = null;
      const reason = canceled ? 'Transfer canceled' : error || 'Transfer stopped';
      text(reason.replace(/[. ]+$/,'')+'. '+completed+' of '+sources.length+' saved. Check '+label+' before sharing again.');
      send.hidden = true;
      cancel.disabled = false; cancel.textContent = 'Done';
    }
  }
  function stop() {
    if (!busy) return close();
    canceled = true;
    transfers.cancel();
    call('discard').catch(()=>{});
    connection?.close();
    text('Stopping transfer…');
    cancel.disabled = true;
  }
  async function resume() {
    if (!active() || busy) return;
    const pending = await native.pending();
    if (pending.problem) notify(pending.problem);
    if (!pending.token) {
      if (request) { close(); notify('Share expired. Share the files again.'); }
      return;
    }
    if (!active() || pending.token === request) return;
    const current = document.querySelector('dialog[open]');
    if (current && current!==dialog) {
      current.addEventListener('close',()=>resume().catch(()=>{}),{once:true}); return;
    }
    const token = request = pending.token;
    reading = true; busy = false;
    disconnect();
    list.inert = false;
    cancel.textContent = 'Cancel';
    cancel.disabled = send.hidden = false;
    computer.disabled = true;
    text('Checking shared files…');
    if (!dialog.open) dialog.showModal();
    try {
      const result = await call('inspect');
      if (request !== token) return;
      renderFiles(result.files);
      reading = false; computer.disabled = false;
      refreshDevices();
    } catch (e) {
      if (request !== token) return;
      text(e.message); send.hidden = true;
      cancel.textContent = 'Done';
    }
  }
  async function init() {
    await native.addListener('incoming',event=>{
      if (event.problem) notify(event.problem);
      else resume().catch(()=>{});
    });
    await resume();
  }
  function pause() {
    if (!dialog.open) return;
    if (busy) stop();
    else if (connection) { disconnect(); text('Choose the destination again.'); }
  }
  computer.onchange = chooseHost;
  space.onchange = changes;
  send.onclick = upload;
  cancel.onclick = stop;
  dialog.oncancel = e=>{e.preventDefault();if (!cancel.disabled) stop();};
  return {init,resume,pause,refreshDevices,back(){
    if (!dialog.open) return false;
    if (!cancel.disabled) stop();
    return true;
  }};
}
