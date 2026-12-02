// Shared by both viewers and the host. Only one slice crosses the bridge at a time.
(function (root) {
  const chunkBytes = 256 * 1024, maxBytes = 2 * 1024 ** 3;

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
        await task(call, job);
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
    async function uploadFiles(context, folder, files) {
      const destination = context.label + (folder ? '/' + folder : '');
      await run(context, async (call, job) => {
        for (const file of files) {
          if (!file.name || /[\\/]/.test(file.name)) throw Error('Invalid file name');
          if (file.size > maxBytes) throw Error('Maximum transfer size is 2 GiB per file');
          const path = folder ? folder + '/' + file.name : file.name;
          progress(job, 'Uploading', file.name, file.size, 0, destination);
          const {token} = await call({op:'upload',wsId:context.wsId,path,size:file.size});
          try {
            for (let offset = 0; offset < file.size; offset += chunkBytes) {
              progress(job, 'Uploading', file.name, file.size, offset, destination);
              const b64 = await encode(file.slice(offset, offset + chunkBytes));
              check(job);
              await call({op:'write',token,offset,b64});
            }
            check(job); status('Saving ' + file.name + ' to ' + destination);
            await call({op:'finish',token,offset:file.size});
          } catch (error) { await call({op:'abort',token}).catch(() => {}); throw error; }
          refresh(context);
        }
        notify('Uploaded to ' + destination);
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
    function download(path) {
      const context = scope(), name = path.split('/').pop();
      return run(context, async (call, job) => {
        status('Opening ' + name, true);
        const {token,size} = await call({op:'download',wsId:context.wsId,path});
        let sink;
        try {
          if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes) throw Error('Invalid download size');
          check(job);
          const result = await save({op:'open',name,size});
          if (!result?.id) throw Error('Download canceled');
          sink = result.id;
          for (let offset = 0; offset < size; offset += chunkBytes) {
            progress(job, 'Downloading', name, size, offset, context.label);
            const b64 = await call({op:'read',token,offset});
            check(job);
            await save({op:'write',id:sink,offset,b64});
          }
          check(job);
          await call({op:'finish',token,offset:size});
          check(job); status('Saving ' + name);
          const saved = await save({op:'finish',id:sink});
          sink = null;
          notify(saved.saved ? 'Saved ' + name : 'Download canceled');
        } catch (error) {
          if (sink) await save({op:'abort',id:sink}).catch(() => {});
          await call({op:'abort',token}).catch(() => {});
          throw error;
        }
      });
    }
    return {pick,download,cancel};
  }

  const api = {chunkBytes,maxBytes,actions};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FileTransfer = api;
})(globalThis);
