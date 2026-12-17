import Transfer from '../../src/shared/fileTransfer.js';

const LIMIT = 32*1024*1024;
function control(label,action) {
  const node = document.createElement('button');
  node.type = 'button'; node.textContent = label; node.onclick = action;
  return node;
}

// Fetch from one selected viewer only. A closed screen can finish its current
// read but cannot paint, fetch more data or switch to the next connection.
export function previewPdf(native,{client,wsId},path,loading,back) {
  const parent = loading.parentElement;
  let stopped = false, id, pending = false, page = 0, pages = 0;
  const call = req=>client.call('workspace:transfer',[req]);
  const text = document.createElement('span');
  text.setAttribute('role','status');
  const cancel = control('Cancel',back);
  loading.className = 'pdf-loading';
  loading.replaceChildren(text,cancel);
  const controls = document.createElement('div'), image = document.createElement('img');
  const stage = document.createElement('div'), label = document.createElement('span');
  const previous = control('Previous',()=>render(page-1));
  const next = control('Next',()=>render(page+1));
  const zoom = control('Zoom',()=>{
    const large = stage.classList.toggle('pdf-large');
    zoom.textContent = large ? 'Fit' : 'Zoom';
    zoom.setAttribute('aria-pressed',String(large));
  });
  stage.className = 'pdf-stage';
  zoom.setAttribute('aria-pressed','false');
  controls.className = 'pdf-controls';
  label.setAttribute('role','status');
  controls.append(previous,label,next,zoom);
  stage.append(image);
  function release() {
    const prev = id; id = null;
    if (prev) native.preview({op:'close',id:prev}).catch(()=>{});
  }
  function close() {
    stopped = true;
    release(); image.removeAttribute('src');
  }
  function problem(e) {
    if (stopped) return;
    release(); controls.remove(); stage.remove();
    loading.hidden = false;
    cancel.remove();
    text.textContent = /not callable|not a host method/i.test(e.message)
      ? 'Update the host to preview PDFs.' : e.message || 'Could not preview this PDF.';
  }
  async function render(number) {
    if (pending || stopped || !id) return;
    pending = true;
    previous.disabled = next.disabled = zoom.disabled = true;
    label.textContent = 'Loading…';
    try {
      const result = await native.preview({op:'page',id,index:number});
      if (stopped) return;
      page = number; pages = result.pages;
      image.alt = 'Page '+(page+1)+' of '+pages+' · '+path;
      image.src = 'data:image/jpeg;base64,'+result.jpeg;
      await image.decode();
      if (stopped) return;
      loading.hidden = true;
      previous.disabled = page===0;
      next.disabled = page+1>=pages;
      zoom.disabled = false;
      label.textContent = (page+1)+' / '+pages;
      if (!stage.isConnected) parent.append(controls,stage);
      else controls.scrollIntoView({block:'start'});
      stage.scrollLeft = 0;
    } catch (e) { problem(e); }
    finally { pending = false; }
  }
  async function load() {
    text.textContent = 'Preparing PDF…';
    let token;
    try {
      const file = await call({op:'download',wsId,path});
      token = file.token;
      if (stopped) return;
      const size = file.size;
      if (!Number.isSafeInteger(size) || size <= 0 || size>LIMIT)
        throw Error('PDF previews support files up to 32 MiB. Download this file to open it separately.');
      id = (await native.preview({op:'open',size})).id;
      if (stopped) return;
      for (let offset=0; offset<size; offset+=Transfer.chunkBytes) {
        text.textContent = 'Loading PDF · '+Math.floor(100*offset/size)+'%';
        const b64 = await call({op:'read',token,offset});
        if (stopped) return;
        await native.preview({op:'write',id,offset,b64});
        if (stopped) return;
      }
      await call({op:'finish',token,offset:size});
      token = null;
      if (stopped) return;
      text.textContent = 'Opening the first page…';
      await render(0);
    } catch (e) { problem(e); }
    finally {
      if (token) await call({op:'abort',token}).catch(()=>{});
      if (stopped) release();
    }
  }
  load();
  return {close};
}
