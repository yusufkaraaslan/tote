// Both viewers use the same search UI. Only the explicitly selected Files
// tab may start a host request. Changing tabs never copies the query.
(function (root) {
  function el(tag,cls,text) {
    const element = document.createElement(tag);
    if (cls) element.className = cls;
    if (text) element.textContent = text;
    return element;
  }
  function show({search,where,jump,files,openFile,terminal,notify,initial,fileQuery='',fileHelp}) {
    const dialog = el('dialog','finder'), tabs = el('div','find-tabs');
    const input = el('input','find-input'), status = el('div','find-status');
    const list = el('div','find-list'), close = el('button','find-close','×');
    const label = el('label','find-option'), contents = el('input');
    const bar = el('div','find-bar'), context = el('div','find-context');
    const title = el('div','find-title');
    dialog.setAttribute('aria-label','Search');
    status.setAttribute('role','status');
    close.setAttribute('aria-label','Close search');
    close.onclick = () => dialog.close();
    contents.type = 'checkbox';
    label.append(contents,' Include text inside files');
    title.append(tabs,close);
    bar.append(input);
    context.append(el('span','find-where',where),label);
    input.type = 'search';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.maxLength = 200;
    input.setAttribute('role','combobox');
    input.setAttribute('aria-controls','find-options');
    input.setAttribute('aria-autocomplete','list');
    list.id = 'find-options';
    list.setAttribute('role','listbox');
    list.setAttribute('aria-label','Search results');
    dialog.append(title,bar,context,status,list);
    if (fileHelp) context.after(fileHelp);
    const labels = {jump:'Jump to',files:'Files',terminal:'Terminal'};
    const hints = {jump:'Search agents, spaces, groups, panes and commands',files:'Find files in this workspace',terminal:'Find text in this terminal'};
    const queries = {files:fileQuery}, controls = {};
    let mode, index, timer, job, output;
    for (const [key,enabled] of Object.entries({jump,files,terminal})) if (enabled) {
      const button = controls[key] = el('button','',labels[key]);
      button.onclick = () => switchMode(key);
      tabs.append(button);
    }
    function cancel() {
      clearTimeout(timer);
      const previous = job;
      job = null;
      if (previous) files({cancel:true,id:previous}).catch(()=>{});
    }
    function switchMode(next) {
      if (mode) queries[mode] = input.value;
      mode = next;
      input.placeholder = hints[next];
      input.setAttribute('aria-label',hints[next]);
      input.value = queries[mode] || '';
      for (const [m,button] of Object.entries(controls)) button.setAttribute('aria-pressed',String(mode===m));
      context.hidden = mode === 'jump';
      label.hidden = mode !== 'files';
      if (fileHelp) fileHelp.hidden = mode !== 'files';
      if (mode === 'terminal' && output == null) output = terminal();
      refresh();
      input.focus();
    }
    function select(i) {
      const entries = list.children;
      if (!entries.length) return;
      entries[index]?.setAttribute('aria-selected','false');
      index = (i + entries.length) % entries.length;
      const option = entries[index];
      option.setAttribute('aria-selected','true');
      input.setAttribute('aria-activedescendant',option.id);
      option.scrollIntoView({block:'nearest'});
    }
    function render(rows,description) {
      list.replaceChildren();
      input.removeAttribute('aria-activedescendant');
      input.setAttribute('aria-expanded',String(rows.length > 0));
      status.textContent = description;
      index = -1;
      rows.forEach(({title,detail,kind,run,content},i) => {
        const node = el('button','find-result');
        node.setAttribute('role','option');
        node.setAttribute('aria-selected','false');
        node.id = 'find-row-' + i;
        node.tabIndex = -1;
        const block = el('span','find-label');
        block.append(content || el('span','',title));
        if (detail) block.append(el('small','',detail));
        node.append(block,el('small','find-kind',kind));
        node.onclick = () => {
          if (!dialog.open) return;
          if (run) {
            dialog.close();
            Promise.resolve().then(run).catch(e => notify(e.message));
          } else {
            select(i);
            // Keep the parsed snapshot selectable. Never focus or scroll the PTY.
            for (const p of list.querySelectorAll('.expanded')) p.classList.remove('expanded');
            node.classList.add('expanded');
            node.focus();
          }
        };
        list.append(node);
      });
      if (rows.length) select(0);
    }
    function scrollback(text) {
      if (!text) return render([],output ? 'Snapshot of loaded scrollback · Type a word or phrase' : 'No loaded output.');
      const hits = search.find(output,text,201);
      const rows = hits.slice(0,200).map(([a,b]) => {
        const from = Math.max(output.lastIndexOf('\n',a-1)+1,a-120);
        const until = output.indexOf('\n',b), to = Math.min(until<0 ? output.length : until,b+160);
        const content = el('span','find-snippet');
        content.append((from > 0 && output[from-1] !== '\n' ? '…' : '') + output.slice(from,a),
          el('mark','',output.slice(a,b)),output.slice(b,to) + (to < output.length && output[to] !== '\n' ? '…' : ''));
        return {content,kind:'Output'};
      });
      render(rows,rows.length ? (hits.length > 200 ? 'First 200 matches' : rows.length + (rows.length === 1 ? ' match' : ' matches')) +
        ' in this snapshot · Select a line to expand' : 'No matches in loaded scrollback.');
    }
    function refresh() {
      cancel();
      const text = input.value.trim();
      if (mode === 'jump') {
        const {items,note} = jump(text);
        return render(items.slice(0,120), [!items.length && 'No matches.',items.length > 120 && 'First 120 matches.',note].filter(Boolean).join(' '));
      }
      if (mode === 'terminal') {
        if (output.length < 40000 || !text) return scrollback(text);
        render([],'Searching loaded scrollback…');
        timer = setTimeout(() => scrollback(text),120);
        return;
      }
      if (!text) return render([],'Search by filename or path. Generated folders are skipped.');
      render([],'Searching…');
      timer = setTimeout(async () => {
        const id = job = crypto.randomUUID();
        try {
          const result = await files({text,id,contents:contents.checked});
          if (id !== job || !dialog.open) return;
          if (result?.canceled) return render([],'Search canceled. Check the selected workspace.');
          const rows = result.files.map(item => ({title:item.path,detail:item.excerpt,kind:item.line ? 'Line '+item.line : 'File',run:() => openFile(item)}));
          render(rows,[
            !rows.length ? 'No matches.' : rows.length + (rows.length === 1 ? ' file' : ' files'),
            result.partial && 'Limited results. Try a narrower search.',
            result.namesOnly && 'SSH spaces support filenames only.',
            result.inaccessible && 'Some files could not be read.',
          ].filter(Boolean).join(' '));
        } catch (error) {
          if (job === id) render([],/workspace:find/.test(error.message) ? 'Update this host to search files.' : error.message);
        } finally { if (job === id) job = null; }
      },220);
    }
    input.oninput = contents.onchange = refresh;
    dialog.addEventListener('keydown',event => {
      if (event.isComposing) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        input.focus();
        select(index + (event.key === 'ArrowDown' ? 1 : -1));
      } else if (event.key === 'Enter' && event.target === input) {
        event.preventDefault();
        list.children[index]?.click();
      }
      event.stopPropagation();
    });
    dialog.onclose = () => { cancel(); output = null; dialog.remove(); };
    document.body.append(dialog);
    dialog.showModal();
    switchMode(controls[initial] ? initial : Object.keys(controls)[0]);
    return {dialog,refresh:() => { if (dialog.open && mode === 'jump' && index <= 0) refresh(); }};
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = {show};
  else root.ToteFinder = {show};
})(typeof window === 'undefined' ? globalThis : window);
