import FileTransfer from '../../src/shared/fileTransfer.js';

// A source belongs to exactly one socket and space. Production hosts up to
// 0.5.20 ignore the new argument and return the old, depth-limited snapshot.
export function directorySource(client, wsId) {
  let snapshot;
  async function page(directory, cursor = null, foldersOnly = false) {
    const result = snapshot || await client.call('workspace:tree', [{wsId, directory, cursor, foldersOnly}]);
    let entries, next = null;
    if (Array.isArray(result)) {
      snapshot = result;
      entries = snapshot;
      for (const name of directory ? directory.split('/') : []) {
        const folder = entries.find(n => n.type === 'dir' && n.name === name);
        if (!folder) throw Error('This folder is no longer listed. Refresh Files.');
        entries = folder.children || [];
      }
      if (foldersOnly) entries = entries.filter(n => n.type === 'dir');
    } else {
      entries = result?.entries;
      next = result?.next;
      if (!Array.isArray(entries) || entries.length > 256 ||
          (next != null && (!entries.length || next.offset !== (cursor?.offset || 0) + entries.length ||
           typeof next.revision !== 'string' || (cursor && next.revision !== cursor.revision))))
        throw Error('Invalid folder listing. Refresh Files.');
    }
    return { next, entries:entries.map(({name,type}) => {
      if (!name || typeof name !== 'string' || name.includes('/') || name === '.' || name === '..' ||
          (type !== 'dir' && type !== 'file')) throw Error('Invalid folder entry.');
      const path = directory ? directory + '/' + name : name;
      return {name, type, path};
    }) };
  }

  // Walk on demand. Keep at most the current page per open ancestor, and
  // never offer a partial archive when the host only supplies a snapshot.
  async function* archive(directory) {
    const base = directory.lastIndexOf('/') + 1;
    async function* visit(path) {
      let cursor = null;
      do {
        const result = await page(path, cursor);
        if (snapshot) throw Error('Update Tote on the computer to download whole folders.');
        if (!cursor) yield {path, name:path.slice(base), type:'dir'};
        for (const entry of result.entries) {
          FileTransfer.relative(entry.path);
          if (entry.type === 'dir') yield* visit(entry.path);
          else yield {...entry, name:entry.path.slice(base)};
        }
        cursor = result.next;
      } while (cursor);
    }
    yield* visit(FileTransfer.relative(directory));
  }

  return {page, archive, get limited() { return !!snapshot; }};
}
