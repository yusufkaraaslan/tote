// The Files dock is a flat tree. Keyboard movement, expansion and selection
// are separate so browsing never opens files or changes the active document.
function fileTreeNavigation(host,context) {
  let scope, cursor, typeahead = '', typedAt = 0;
  const rows = () => [...host.querySelectorAll('.tree-row')];
  const current = () => host.querySelector('.tree-row[tabindex="0"]');
  const active = () => document.activeElement?.closest('.tree-row');
  function select(row,focus=false) {
    if (!row) return;
    const old = current();
    if (old && old!==row) old.tabIndex = -1;
    cursor = row.dataset.path;
    row.tabIndex = 0;
    if (focus) {
      row.focus({preventScroll:true});
      row.scrollIntoView({block:'nearest',inline:'nearest'});
    }
  }
  function replace(key,fragment) {
    // Keep the cursor across watcher refreshes, even while a menu owns
    // focus. Never transfer it to a different computer or workspace.
    const wasFocused = host.contains(document.activeElement);
    if (key!==scope) { cursor = null; scope = key; typeahead = ''; host.scrollTop = 0; }
    const oldIndex = wasFocused ? rows().indexOf(active()) : -1;
    host.replaceChildren(fragment);
    const list = rows();
    host.tabIndex = list.length ? -1 : 0;
    const target = list.find(row=>cursor && row.dataset.path===cursor)
      || list[Math.min(oldIndex,list.length-1)] || host.querySelector('.sel') || list[0];
    if (target) select(target,wasFocused);
    else if (wasFocused) host.focus();
  }
  function focus() { (current() || host).focus(); }
  host.addEventListener('focusin',event=>{
    const row = event.target.closest('.tree-row');
    if (row) { select(row); context(); }
  });
  host.addEventListener('keydown',event=>{
    const row = event.target.closest('.tree-row');
    if (!row || event.altKey || event.target!==row || event.isComposing) return;
    const k = event.key;
    if ((event.ctrlKey || event.metaKey) && k!=='Enter') return;
    const open = row.getAttribute('aria-expanded');
    const list = rows(), i = list.indexOf(row), level = +row.getAttribute('aria-level');
    let target;
    switch (k) {
      case 'ArrowDown': target=list[i+1]; break;
      case 'ArrowUp': target=list[i-1]; break;
      case 'Home': target=list[0]; break;
      case 'End': target=list.at(-1); break;
      case 'ArrowRight':
        if (open==='false') row.click();
        else if (open==='true' && list[i+1]?.getAttribute('aria-level')>level) target=list[i+1];
        break;
      case 'ArrowLeft':
        if (open==='true') row.click();
        else if (level>1) target=list.slice(0,i).reverse().find(el=>+el.getAttribute('aria-level')<level);
        break;
      case ' ':
      case 'Enter':
        row.dispatchEvent(new MouseEvent('click',{ctrlKey:event.ctrlKey,metaKey:event.metaKey,bubbles:true}));
        break;
      default:
        if (k.length!==1) return;
        const now = performance.now();
        typeahead = (now-typedAt>850?'':typeahead)+k.toLocaleLowerCase();
        typedAt = now;
        target = [...list.slice(i+1),...list.slice(0,i+1)].find(el=>
          el.getAttribute('aria-label').toLocaleLowerCase().startsWith(typeahead));
    }
    event.preventDefault();
    event.stopPropagation();
    select(target,true);
  });
  return {replace,focus,select};
}

// One menu for spaces, groups, panes, terminals and files. Keep the actual
// opener so Escape works even when a file refresh has replaced its DOM row.
function contextNavigation(menu,focusFiles) {
  let opener = null;
  const items = () => [...menu.querySelectorAll('button:not(:disabled)')];
  function close(restore=true) {
    if (menu.classList.contains('hidden')) return;
    const focused = menu.contains(document.activeElement);
    menu.classList.add('hidden');
    if (restore && focused && opener) {
      if (opener.isConnected) opener.focus({preventScroll:true});
      else if (opener.classList.contains('tree-row')) focusFiles();
    }
    opener = null;
  }
  function show(event,trigger=event.currentTarget) {
    const keyboard = event.type==='keydown' || (!event.clientX && !event.clientY);
    opener = trigger;
    const anchor = keyboard || trigger?.classList.contains('pane-mode') ? trigger?.getBoundingClientRect() : null;
    const buttons = items();
    for (const b of buttons) { b.setAttribute('role','menuitem'); b.tabIndex = -1; }
    menu.classList.remove('hidden');
    menu.style.left = menu.style.top = '0px';
    menu.style.left = Math.max(6,Math.min(anchor?.left ?? event.clientX,innerWidth-menu.offsetWidth-6))+'px';
    menu.style.top = Math.max(6,Math.min(anchor?.bottom ?? event.clientY,innerHeight-menu.offsetHeight-6))+'px';
    menu.scrollTop = 0;
    if (keyboard) buttons[0]?.focus({preventScroll:true});
  }
  menu.addEventListener('keydown',e=>{
    const list = items(), index = list.indexOf(document.activeElement);
    let next;
    switch (e.key) {
      case 'Escape': case 'Tab': close(); break;
      case 'Home': next = 0; break;
      case 'End': next = list.length-1; break;
      case 'ArrowDown': next = (index+1)%list.length; break;
      case 'ArrowUp': next = (index+list.length-1)%list.length; break;
      default: return;
    }
    e.preventDefault(); e.stopPropagation();
    if (next!=null) list[next]?.focus();
  });
  document.addEventListener('keydown',event=>{
    const target = event.target.closest?.('.tree-row,.ws-tab,.group-chip,.pane-head');
    const menuKey = event.key==='ContextMenu' || (event.shiftKey && event.key==='F10');
    const openHead = event.target===target && target?.classList.contains('pane-head') && ['Enter',' '].includes(event.key);
    if (!target || event.ctrlKey || event.metaKey || event.altKey || !(menuKey || openHead)) return;
    event.preventDefault(); event.stopPropagation();
    target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
  },true);
  return {show,close};
}

// A keyboard move must touch the same split as a drag, including when one
// of that split's siblings is hidden in this window.
function keyboardDivider(el,d,ratio,clamp,set) {
  const vertical = d.dir==='row';
  const percent = value=>String(Math.round(value*100));
  el.tabIndex = 0;
  el.setAttribute('role','separator');
  el.setAttribute('aria-label',vertical?'Resize panes left and right':'Resize panes up and down');
  el.setAttribute('aria-orientation',vertical?'vertical':'horizontal');
  el.setAttribute('aria-valuemin',percent(Math.min(ratio,clamp(0))));
  el.setAttribute('aria-valuemax',percent(Math.max(ratio,clamp(1))));
  el.setAttribute('aria-valuenow',percent(ratio));
  el.setAttribute('aria-valuetext',percent(ratio)+' percent');
  el.title = 'Arrow keys to resize · Shift for fine steps · Home or End to reach the limits';
  el.onkeydown = e=>{
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const step = (e.shiftKey?1:16)/(vertical?d.host.w:d.host.h);
    let next;
    switch (e.key) {
      case 'Home': next=0; break;
      case 'End': next=1; break;
      case vertical?'ArrowLeft':'ArrowUp': next=ratio-step; break;
      case vertical?'ArrowRight':'ArrowDown': next=ratio+step; break;
      default: return;
    }
    e.preventDefault(); e.stopPropagation();
    set(clamp(next));
  };
}
