import FileTransfer from '../../src/shared/fileTransfer.js';
import { previewPdf } from './pdf.js';
import { Pdf } from './native.js';
import { directorySource } from './directory.js';

const $ = id => document.getElementById(id);
const parentOf = path => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const icons = {
  chevron:'M9 6l6 6-6 6',
  dir:'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  file:'M6 3h8l5 5v13H5V3ZM13 3v6h6M9 13h6M9 17h5',
  download:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  upload:'M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4',
  refresh:'M20 4v6h-6M20 10a8.2 8.2 0 1 0-.8 6',
};
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns,'svg'), path = document.createElementNS(ns,'path');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('class','icon-' + name); svg.setAttribute('aria-hidden','true');
  path.setAttribute('d',icons[name]); svg.append(path);
  return svg;
}
function element(tag, content, className) {
  const el = document.createElement(tag);
  if (content) el.textContent = content;
  if (className) el.className = className;
  return el;
}
function button(text, action, className) {
  const b = element('button',text,className);
  b.type = 'button'; b.onclick = action;
  return b;
}

export function createFileBrowser(transfers) {
  const tree = $('file-tree'), list = $('file-list'), preview = $('file-preview');
  const content = $('file-content'), upload = $('upload-dialog');
  const dialogs = [upload, $('path-dialog'), $('folder-dialog')];
  let view, memory, destination, folderDownload;

  $('upload-root').prepend(icon('upload'));
  $('refresh-files').append(icon('refresh'));
  $('cancel-upload').onclick = () => upload.close();
  $('cancel-path').onclick = () => $('path-dialog').close();
  $('cancel-folder').onclick = () => $('folder-dialog').close();

  // Keep the old scroll position and open branches only for the same device
  // and space. Android's system pickers can cause a full socket reconnect.
  function close() {
    view?.pdf?.close();
    if (view && !tree.hidden) memory.scroll = content.scrollTop;
    view = null;
    for (const dialog of dialogs) if (dialog.open) dialog.close();
    $('file-toolbar').hidden = $('file-view').hidden = true;
    list.replaceChildren(); preview.replaceChildren();
  }
  function mode(showPreview) {
    preview.hidden = $('file-back').hidden = !showPreview;
    tree.hidden = $('upload-root').hidden = $('refresh-files').hidden = showPreview;
  }
  function open(context, path) {
    close();
    if (memory?.key !== context.key) {
      memory = {key:context.key, expanded:new Set(), pages:new Map(), scroll:0, folder:''};
    }
    view = {context, source:directorySource(context.client, context.wsId), pending:0, restore:true};
    $('file-toolbar').hidden = $('file-view').hidden = false;
    $('limited-tree').hidden = true;
    mode(!!path);
    if (path) return showPreview(path);
    return populate(view, list, '');
  }
  function refresh() {
    if (view) return open(view.context);
  }
  $('refresh-files').onclick = refresh;

  // The list and destination picker share pagination. Each pending request
  // owns its own placeholder so a collapse, refresh or navigation invalidates it.
  async function populate(v, parent, directory, picker = false, cursor = null, pageNumber = 1) {
    const marker = element('li','Loading…','folder-status');
    parent.append(marker);
    if (!picker) v.pending++;
    try {
      const {entries,next} = await v.source.page(directory, cursor, picker);
      if (view !== v || !marker.isConnected) return;
      if (!picker) $('limited-tree').hidden = !v.source.limited;
      else $('choose-upload').disabled = false;
      marker.remove();
      for (const entry of entries) {
        if (picker) {
          const row = element('li');
          const choose = button('', () => chooseFolder(entry.path), 'folder');
          choose.append(icon('dir'),element('span',entry.name),icon('chevron'));
          row.append(choose); parent.append(row);
        } else addEntry(v, parent, entry);
      }
      if (!entries.length && !cursor) {
        const text = picker ? 'No subfolders' : v.source.limited ? 'No files listed by this host.' : 'This folder is empty.';
        parent.append(element('li',text,'folder-status'));
      }
      if (!next) return;
      const more = () => {
        if (!picker) memory.pages.set(directory, pageNumber + 1);
        return populate(v, parent, directory, picker, next, pageNumber + 1);
      };
      if (!picker && memory.pages.get(directory) > pageNumber) return await more();
      const row = element('li');
      row.append(button('Show more', () => { row.remove(); more(); }, 'folder-more'));
      parent.append(row);
    } catch (error) {
      if (view !== v || !marker.isConnected) return;
      marker.textContent = error.message;
      marker.append(button('Retry', () => {
        parent.replaceChildren();
        populate(v, parent, directory, picker);
      }));
    } finally {
      if (!picker && --v.pending === 0 && view === v && v.restore && !tree.hidden) {
        content.scrollTop = memory.scroll;
        v.restore = false;
      }
    }
  }

  function addEntry(v, parent, {type,name,path}) {
    const isDir = type === 'dir';
    const item = element('li'), row = element('div',null,'file-row');
    row.style.setProperty('--depth', Math.min(5,path.split('/').length - 1));
    row.dataset.path = path;
    item.append(row); parent.append(item);
    const label = button('', () => {
      if (view === v) return isDir ? toggle() : showPreview(path);
    }, isDir ? 'folder' : 'file');
    if (isDir) label.append(icon('chevron'));
    label.append(icon(type),element('span',name)); row.append(label);
    if (!isDir || !v.source.limited) {
      const save = button('', () => {
        if (view !== v) return;
        if (!isDir) return transfers.download(path);
        folderDownload = path;
        $('folder-target').textContent = path;
        $('folder-dialog').showModal();
      }, 'file-download');
      save.setAttribute('aria-label','Download ' + path + (isDir ? ' as ZIP' : ''));
      save.title = isDir ? 'Download folder as ZIP' : 'Download to this phone';
      if (isDir) save.setAttribute('aria-haspopup','dialog');
      save.append(icon('download'));
      row.append(save);
    }
    if (!isDir) return;
    label.setAttribute('aria-expanded','false');
    let children;
    function toggle(restoring = false) {
      if (children) {
        children.remove(); children = null;
        memory.expanded.delete(path);
        memory.folder = parentOf(path);
      } else {
        children = element('ul',null,'folder-list');
        item.append(children);
        memory.expanded.add(path);
        if (!restoring) memory.folder = path;
        populate(v, children, path);
      }
      label.setAttribute('aria-expanded',String(!!children));
    }
    if (memory.expanded.has(path)) toggle(true);
  }

  $('save-folder').onclick = () => {
    $('folder-dialog').close();
    transfers.download(folderDownload, view.source.archive(folderDownload));
  };
  $('download-path').onclick = () => {
    $('path-value').value = memory.folder ? memory.folder + '/' : '';
    $('path-error').textContent = '';
    $('path-dialog').showModal();
  };
  $('path-form').onsubmit = event => {
    event.preventDefault();
    let path;
    try { path = FileTransfer.relative($('path-value').value); }
    catch { $('path-error').textContent = 'Start inside the workspace and include the file name.'; return; }
    $('path-dialog').close();
    transfers.download(path);
  };

  function chooseFolder(path) {
    destination = path;
    $('upload-target').textContent = [view.context.label,path].filter(Boolean).join(' / ');
    $('upload-parent').disabled = !path;
    $('choose-upload').disabled = true;
    $('upload-folders').replaceChildren();
    $('upload-folders').scrollTop = 0;
    populate(view, $('upload-folders'), path, true);
  }
  $('upload-root').onclick = () => {
    chooseFolder(memory.folder);
    upload.showModal();
  };
  $('upload-parent').onclick = () => chooseFolder(parentOf(destination));
  $('choose-upload').onclick = () => {
    upload.close();
    transfers.pick(destination);
  };
  function uploaded(folder) {
    if (!view || tree.hidden) return;
    for (let path = folder; path; path = parentOf(path)) memory.expanded.add(path);
    memory.folder = folder;
    refresh();
  }

  async function showPreview(path) {
    const v = view, ticket = v.preview = {};
    v.pdf?.close();
    if (!tree.hidden) memory.scroll = content.scrollTop;
    mode(true);
    content.scrollTop = 0;
    const loading = element('p','Loading…','muted');
    preview.replaceChildren(element('h3',path),button('Download to this phone', () => transfers.download(path)),loading);
    if (/\.pdf$/i.test(path)) {
      v.pdf = previewPdf(Pdf,v.context,path,loading,back);
      return;
    }
    const doc = await v.context.client.call('workspace:readDoc',[path]).catch(error => ({error:error.message}));
    if (view !== v || v.preview !== ticket) return;
    if (doc?.error) loading.textContent = doc.error;
    else if (doc?.kind === 'image' && /^data:image\//.test(doc.dataUrl || '')) {
      const img = element('img'); img.src = doc.dataUrl; img.alt = path;
      loading.replaceWith(img);
    } else if (typeof doc?.text === 'string') loading.replaceWith(element('pre',doc.text));
    else loading.textContent = 'No preview for this file type. You can still download it.';
  }
  function back() {
    const dialog = dialogs.find(d => d.open);
    if (dialog) { dialog.close(); return true; }
    if (!view || preview.hidden) return false;
    view.pdf?.close(); view.pdf = null;
    view.preview = null;
    if (!list.childElementCount) refresh();
    else {
      mode(false); preview.replaceChildren(); content.scrollTop = memory.scroll;
    }
    return true;
  }
  $('file-back').onclick = back;
  return {open, close, refresh, uploaded, back};
}
