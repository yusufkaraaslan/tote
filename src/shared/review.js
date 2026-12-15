// Same diff component on desktop and phone. Its request closure is bound
// to one host and workspace. Source, paths and snippets are always text.
(function(root) {
  const scopes = {conflict:'Conflicts',staged:'Staged',working:'Unstaged',untracked:'Untracked'};
  const node = (tag,cls,text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  };
  function button(label,cls,activate) {
    const el = node('button',cls,label);
    el.type = 'button';
    el.onclick = activate;
    return el;
  }
  function safeName(value) {
    return String(value).replace(/[\x00-\x1f\u007f\u202a-\u202e\u2066-\u2069]/g,
      c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
  }
  const filename = row=>row.from ? safeName(row.from)+' → '+safeName(row.path) : safeName(row.path);
  function show({where,load,openFile,handoff,notify}) {
    const dialog = node('dialog','change-review');
    dialog.setAttribute('aria-label','Workspace changes');
    let ticket = 0, rows = [], selected, last, detail, wrapped = window.innerWidth < 720;
    const header = node('header','review-heading');
    const title = node('div','');
    title.append(node('h2','','Changes'),node('small','',where));
    const exit = () => dialog.close();
    const reload = button('Refresh','reload-changes',update);
    const close = button('×','review-close',exit);
    close.setAttribute('aria-label','Close changes');
    header.append(title,reload,close);
    const summary = node('div','review-summary');
    summary.setAttribute('role','status');
    const area = node('div','review-body');
    const nav = node('div','review-files'), search = node('input','review-filter');
    search.type = 'search'; search.placeholder = 'Find changed file'; search.setAttribute('aria-label',search.placeholder);
    const files = node('div','review-paths');
    nav.append(search,files);
    const view = node('section','review-detail');
    const toolbar = node('div','review-tools');
    const fileTitle = node('div','review-filename');
    const prev = button('‹ Files','review-back',back);
    const body = node('div','review-patch'); body.tabIndex = 0;
    body.setAttribute('aria-label','File differences');
    const wrap = button('Wrap','review-wrap',()=>{ wrapped = !wrapped; setWrap(); });
    function setWrap() {
      body.classList.toggle('wrapped',wrapped);
      wrap.setAttribute('aria-pressed',String(wrapped));
    }
    const open = button('Open file','review-open',()=>{
      const row = selected;
      exit();
      Promise.resolve().then(()=>openFile(row.path)).catch(e=>notify(e.message));
    });
    const use = button('Use selection…','review-use',()=>{
      const text = snippet();
      if (!text || !selected || !handoff) return;
      const row = selected;
      exit();
      handoff({path:row.path,text,scope:scopes[row.scope]});
    });
    const snippet = () => {
      const selection = document.getSelection();
      if (!selection || selection.isCollapsed || !body.contains(selection.anchorNode) || !body.contains(selection.focusNode)) return '';
      return selection.toString();
    };
    function onSelect() {
      const size = snippet().length;
      use.disabled = !size || size > 12000;
      use.title = size > 12000 ? 'Select up to 12,000 characters.' : 'Select diff lines to include with a task.';
    }
    use.hidden = !handoff; use.disabled = true;
    use.onmousedown = e => e.preventDefault();
    toolbar.append(prev,fileTitle,wrap,open,use);
    view.append(toolbar,body);
    area.append(nav,view);
    dialog.append(header,summary,area);
    const narrow = () => window.matchMedia('(max-width:719px)').matches;
    function back() {
      if (!narrow() || !dialog.classList.contains('drilled')) return false;
      dialog.classList.remove('drilled');
      last?.focus();
      return true;
    }
    function busy(text) {
      body.replaceChildren(node('p','review-empty',text));
      use.disabled = true;
    }
    function failed(error) {
      const message = error?.message || '';
      if (/Not a host method|Not callable from another device/.test(message))
        return 'Changes needs a newer background host. Update it after the running sessions finish.';
      return message.replace(/^Error invoking remote method '[^']+': Error: /,'') || 'Changes unavailable. Try Refresh.';
    }
    function mark() {
      for (const item of files.querySelectorAll('button'))
        item.setAttribute('aria-pressed',String(item === last));
    }
    async function select(row,el) {
      const current = ++ticket;
      selected = row; last = el;
      mark();
      dialog.classList.add('drilled');
      toolbar.hidden = false;
      fileTitle.textContent = filename(row);
      fileTitle.title = fileTitle.textContent;
      open.hidden = !openFile || row.canOpen===false || row.code === 'deleted' || row.code === 'unsupported' || row.scope === 'conflict';
      busy('Loading saved versions…');
      if (narrow()) prev.focus();
      try {
        const result = await load({...row,type:'diff'});
        if (!dialog.open || ticket !== current) return;
        detail = result;
        paint();
      } catch (error) { if (dialog.open && ticket === current) busy(failed(error)); }
    }
    function paint() {
      body.replaceChildren();
      body.scrollTop = body.scrollLeft = 0;
      const stats = node('div','review-stats');
      const scope = {staged:'HEAD → index',working:'Index → saved file',untracked:'New file',conflict:'Merge conflict'};
      stats.append(node('span','',scope[selected.scope]));
      if (detail.added != null) stats.append(node('b','plus','+' + detail.added),node('b','minus','−' + detail.deleted));
      if (detail.oldMode && detail.newMode && detail.oldMode !== detail.newMode)
        stats.append(node('span','',detail.oldMode + ' → ' + detail.newMode));
      body.append(stats);
      if (detail.message) { body.append(node('p','review-empty',detail.message)); return; }
      const block = node('div','review-lines');
      for (const h of detail.hunks) {
        let left = h.oldStart, right = h.newStart;
        block.append(node('div','hunk','@@ −' + left + ',' + h.oldLines + ' +' + right + ',' + h.newLines + ' @@'));
        for (const raw of h.lines) {
          const type = raw[0], line = node('div','patch-line ' + (type === '+' ? 'insert' : type === '-' ? 'remove' : 'context'));
          const a = type === '+' || type === '\\' ? '' : String(left++);
          const b = type === '-' || type === '\\' ? '' : String(right++);
          line.append(node('span','ln',a),node('span','ln',b),node('code','',raw || ' '));
          block.append(line);
        }
      }
      body.append(block);
    }
    function draw() {
      files.replaceChildren();
      const value = search.value.toLowerCase().trim();
      const results = rows.filter(r=>r.path.toLowerCase().includes(value) || r.from?.toLowerCase().includes(value));
      last = null;
      for (const [key,label] of Object.entries(scopes)) {
        const set = results.filter(r=>r.scope === key);
        if (!set.length) continue;
        files.append(node('h3','',label + ' · ' + set.length));
        for (const row of set) {
          const el = button('','review-file',()=>select(row,el));
          const icon = {renamed:'R',added:'A',deleted:'D',modified:'M',unmerged:'!',unsupported:'?'};
          const badge = node('b',row.code);
          badge.dataset.mark = icon[row.code];
          badge.setAttribute('aria-hidden','true');
          el.append(badge,node('span','',filename(row)));
          el.setAttribute('aria-label',filename(row) + ' · ' + row.code);
          if (row === selected) last = el;
          files.append(el);
        }
      }
      mark();
      if (!results.length) files.append(node('p','review-empty',value ? 'No matches.' : 'No saved changes to show.'));
    }
    async function update() {
      const current = ++ticket;
      const previous = selected;
      rows = [];
      selected = detail = last = null;
      files.replaceChildren();
      dialog.classList.remove('drilled');
      toolbar.hidden = true;
      summary.textContent = 'Reading the Git index and saved workspace files…';
      busy('Choose a file to compare versions.');
      try {
        const result = await load({type:'list'});
        if (!dialog.open || ticket !== current) return;
        rows = result.rows;
        summary.textContent = [result.commit || 'No commits yet',result.partial ? 'Partial list · some paths omitted' : null,
          'Saved workspace changes · May include work by several people or agents'].filter(Boolean).join(' · ');
        draw();
        const restore = previous && rows.find(r=>r.path === previous.path && r.scope === previous.scope);
        if (restore) {
          selected = restore; draw();
          if (last) await select(restore,last);
        } else if (!narrow() && rows.length && !search.value) {
          // Selecting the first file without a click can expose a secret in
          // an untracked file. Always require a deliberate selection.
          search.focus();
        }
      } catch (error) {
        if (dialog.open && ticket === current) {
          summary.textContent = failed(error);
          busy('Refresh to try again.');
        }
      }
    }
    search.oninput = draw;
    search.onkeydown = event=>{ if (event.key === 'Enter') files.querySelector('button')?.click(); };
    dialog.oncancel = e=>{if (back()) e.preventDefault();};
    dialog.onclose = () => {
      ticket++;
      document.removeEventListener('selectionchange',onSelect);
      dialog.remove();
    };
    document.body.append(dialog);
    document.addEventListener('selectionchange',onSelect);
    setWrap();
    dialog.showModal();
    update();
    return {dialog,back:()=>back() || exit(),close:exit};
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = {show};
  else root.ToteReview = {show};
})(typeof window === 'undefined' ? globalThis : window);
