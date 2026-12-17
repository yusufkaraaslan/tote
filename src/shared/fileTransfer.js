// Shared by both viewers and the host. Only one slice crosses the bridge at a time.
(function (root) {
  const chunkBytes = 256 * 1024, maxBytes = 2 * 1024 ** 3;

  function relative(input) {
    if (typeof input !== 'string' || input.length > 4096 || input.split('/').some(part =>
      !part || part === '.' || part === '..' || /[\\\x00-\x1f]/.test(part) || /^[A-Za-z]:/.test(part))) throw Error('Invalid workspace path');
    return input;
  }

  function encode(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(Error('Could not read the selected file'));
      reader.readAsDataURL(blob);
    });
  }

  function actions({scope, save, status, notify, refresh}) {
    let active;
    function cancel() { if (active) active.cancelled = true; }
    function check(job) { if (job.cancelled) throw Error('Transfer canceled'); }
    async function run(context, task) {
      if (active) { notify('Another file transfer is active'); return; }
      const job = active = {cancelled:false};
      try {
        const call = await context.connect();
        check(job);
        return await task(call, job);
      } catch (error) {
        const old = /not a host method|not callable|unknown method|method not allowed/i.test(error.message);
        notify(old ? 'Update Tote on the connected computer to transfer files.' : error.message);
      } finally { active = null; status(''); }
    }
    function progress(job, verb, name, size, offset, target) {
      check(job);
      const percent = size ? Math.floor(offset * 100 / size) : 100;
      status(verb + ' ' + name + ' · ' + percent + '% · ' + target, true);
    }
    async function uploadOne(call, job, context, file, path, destination, inboxDrop) {
      progress(job, 'Uploading', file.name, file.size, 0, destination);
      const {token, absolutePath} = await call({op:'upload', wsId:context.wsId, path, size:file.size, inboxDrop});
      try {
        for (let offset = 0; offset < file.size; offset += chunkBytes) {
          progress(job, 'Uploading', file.name, file.size, offset, destination);
          const b64 = file.readChunk ? await file.readChunk(offset) : await encode(file.slice(offset, offset + chunkBytes));
          check(job);
          await call({op:'write',token,offset,b64});
        }
        check(job); status('Saving ' + file.name + ' to ' + destination);
        await call({op:'finish',token,offset:file.size});
        return absolutePath;
      } catch (error) { await call({op:'abort',token}).catch(() => {}); throw error; }
    }
    async function uploadDrop(call, job, context, file, destination) {
      let path = 'inbox/' + file.name;
      let absolutePath;
      try {
        absolutePath = await uploadOne(call, job, context, file, path, destination, true);
      } catch (error) {
        if (!/already exists|file exists|\bEEXIST\b/i.test(error.message)) throw error;
        // Retry only a refused filename. The host publishes exclusively even
        // if two viewers upload the same filename concurrently.
        const dot = file.name.lastIndexOf('.');
        const cut = dot > 0 ? dot : file.name.length;
        path = 'inbox/' + file.name.slice(0, cut) + ' (' + crypto.randomUUID().slice(0, 8) + ')' + file.name.slice(cut);
        absolutePath = await uploadOne(call, job, context, file, path, destination, true);
      }
      if (absolutePath) return absolutePath;
      // Hosts with the original transfer API return only a token and size.
      const root = context.root;
      if (typeof root === 'string' && root.startsWith('/')) return root.replace(/\/$/, '') + '/' + path;
      if (typeof root === 'string' && /^(?:[a-z]:\\|\\\\)/i.test(root)) return root.replace(/\\$/, '') + '\\' + path.replaceAll('/', '\\');
      throw Error('File saved in the inbox. Could not resolve the full path on the connected computer.');
    }
    function uploadFiles(context, folder, files, inboxDrop = false) {
      const destination = context.label + (folder ? '/' + folder : '');
      return run(context, async (call, job) => {
        const paths = [];
        for (const file of files) {
          if (!file.name || /[\\/]/.test(file.name)) throw Error('Invalid file name');
          if (file.size > maxBytes) throw Error('Maximum transfer size is 2 GiB per file');
          if (inboxDrop) paths.push(await uploadDrop(call, job, context, file, destination));
          else await uploadOne(call, job, context, file, folder ? folder + '/' + file.name : file.name, destination);
          refresh(context, folder);
        }
        check(job);
        notify('Uploaded to ' + destination);
        return paths;
      });
    }
    // Android share sources can be streams. Start each source once, and
    // refuse collisions instead of attempting to seek back or replay bytes.
    function receive(context, sources) {
      return run(context, async (call,job) => {
        for (const source of sources) {
          check(job);
          if (!source.name || /[\\/]/.test(source.name)) throw Error('Invalid file name');
          status('Opening '+source.name,true);
          const file = await source.open();
          try {
            if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > maxBytes) throw Error('Invalid file size');
            await uploadOne(call,job,context,{...file,name:source.name},'inbox/'+source.name,context.label,true);
            refresh(context,'inbox',source);
          } finally { await file.close(); }
        }
        return true;
      });
    }
    function pick(folder = '') {
      if (active) { notify('Another file transfer is active'); return; }
      const context = scope(), picker = document.createElement('input');
      picker.type = 'file'; picker.multiple = true;
      picker.onchange = () => {
        if (picker.files.length) uploadFiles(context, folder, Array.from(picker.files));
      };
      picker.click();
    }
    // Android can supply an async walk for a ZIP. Read each member through
    // the normal, workspace-bound transfer on the same socket as a single file.
    function download(path, archive) {
      const context = scope(), name = path.split('/').pop() + (archive ? '.zip' : '');
      return run(context, async (call, job) => {
        status('Opening ' + name, true);
        let sink, total = 0;
        async function open(size) {
          const result = await save({op:'open',name,size,...(archive && {archive:true})});
          if (!result?.id) throw Error('Download canceled');
          sink = result.id;
        }
        async function readOne(file, member) {
          const {token,size} = await call({op:'download',wsId:context.wsId,path:file});
          try {
            if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes) throw Error('Invalid download size');
            total += size;
            if (total > maxBytes) throw Error('A folder download can contain up to 2 GiB of files.');
            check(job);
            if (archive) await save({op:'entry',id:sink,path:member,size});
            else await open(size);
            for (let offset = 0; offset < size; offset += chunkBytes) {
              progress(job, 'Downloading', member || name, size, offset, archive ? name : context.label);
              const b64 = await call({op:'read',token,offset});
              check(job);
              await save({op:'write',id:sink,offset,b64});
            }
            check(job);
            await call({op:'finish',token,offset:size});
          } catch (error) {
            await call({op:'abort',token}).catch(() => {});
            throw error;
          }
        }
        try {
          if (archive) {
            await open(0);
            for await (const entry of archive) {
              check(job);
              if (entry.type === 'dir') {
                status('Adding ' + entry.name + ' to ' + name, true);
                await save({op:'entry',id:sink,path:entry.name,directory:true,size:0});
              } else await readOne(entry.path, entry.name);
            }
          } else await readOne(path);
          check(job); status('Saving ' + name);
          const saved = await save({op:'finish',id:sink});
          sink = null;
          notify(saved.saved ? 'Saved ' + name : 'Download canceled');
        } catch (error) {
          if (sink) await save({op:'abort',id:sink}).catch(() => {});
          throw error;
        }
      });
    }
    function drop(files, root) {
      return uploadFiles({...scope(), root}, 'inbox', files, true);
    }
    return {pick,download,cancel,drop,receive};
  }

  const api = {chunkBytes,maxBytes,relative,actions};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FileTransfer = api;
})(globalThis);
