// A template is a portable description. Never serialize a workspace record,
// provider URL, command line, task, terminal input or document buffer into it.
(function(root) {
  const T = typeof module === 'object' ? require('../renderer/layout') : root.TileTree;
  const record = x => !!x && typeof x === 'object' && !Array.isArray(x);
  const only = (x,keys) => record(x) && Object.keys(x).every(k => keys.includes(k));
  const clean = s => typeof s === 'string' && s.trim() !== '' && !/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/.test(s);
  const title = s => clean(s) && s.length <= 80 && s.trim() === s;
  const id = s => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(s);
  const portable = s => clean(s) && s.length <= 1024 && !/[\\:*?"<>|]/.test(s) &&
    s.split('/').every(part => part !== '' && !/[. ]$/.test(part) &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part));
  const index = (n,max) => Number.isSafeInteger(n) && n >= 0 && n < max;
  const invalid = () => Error('Invalid template. Choose up to 12 groups, 48 panes and 12 terminals with portable file paths.');

  // Roles are labels supplied by the template author. They never become input.
  function valid(plan) {
    if (!only(plan,['active','groups']) || !Array.isArray(plan.groups) ||
        plan.groups.length > 12 || Object.keys(plan.groups).length !== plan.groups.length || !index(plan.active,plan.groups.length)) return false;
    let nodes = 0, terms = 0;
    return plan.groups.every(group => {
      let files = 0, count = 0;
      function walk(n,depth) {
        if (++nodes > 96 || depth > 24 || !record(n)) return false;
        if (n.type === 'split') return only(n,['type','dir','ratio','a','b']) &&
          ['row','col'].includes(n.dir) && Number.isFinite(n.ratio) && n.ratio > 0 && n.ratio < 1 &&
          walk(n.a,depth+1) && walk(n.b,depth+1);
        if (n.type !== 'leaf' || (n.role !== undefined && !title(n.role))) return false;
        count++;
        switch (n.kind) {
          case 'files': return only(n,['type','kind']) && ++files === 1;
          case 'web': return only(n,['type','kind','providerId','role']) && id(n.providerId);
          case 'term': return only(n,['type','kind','profileId','role']) && id(n.profileId) && ++terms <= 12;
          case 'doc': return only(n,['type','kind','path','mode']) && portable(n.path) && ['src','view'].includes(n.mode);
          default: return false;
        }
      }
      return only(group,['name','focus','tree']) && title(group.name) && walk(group.tree,0) &&
        index(group.focus,count) && nodes <= 96 - plan.groups.length;
    }) && (nodes+plan.groups.length)/2 <= 48;
  }

  // Rebuild every branch so an omitted pane leaves its sibling at full size.
  // Leaf positions are stable across preview, deselection and materialization.
  function project(tree,visit) {
    if (!tree) return null;
    if (tree.type === 'leaf') return visit(tree);
    const a = project(tree.a,visit), b = project(tree.b,visit);
    return a && b ? T.split(tree.dir,tree.ratio,a,b) : a || b;
  }

  function capture(view,profileOf,windows = false) {
    const groups = [], omitted = [];
    let active = 0;
    const source = view?.groups || (view?.tiling ? [view.tiling] : []);
    for (const [i,g] of source.entries()) {
      let focus = 0, position = 0;
      const tree = project(g.tree,lf => {
        let next;
        if (lf.kind === 'files') next = {kind:'files'};
        if (lf.kind === 'web') {
          const tab = view.tabs?.find(t => t.id === lf.ref);
          if (id(tab?.providerId)) next = {kind:'web',providerId:tab.providerId};
        }
        if (lf.kind === 'term') {
          const profileId = profileOf(lf.ref);
          if (id(profileId)) next = {kind:'term',profileId};
        }
        if (lf.kind === 'doc') {
          const doc = view.docs?.find(d => d.id === lf.ref);
          const path = windows && typeof doc?.path === 'string' ? doc.path.replaceAll('\\','/') : doc?.path;
          if (portable(path)) next = {kind:'doc',path,mode:doc.mode === 'src' ? 'src' : 'view'};
        }
        if (!next) { omitted.push(lf.kind === 'doc' ? 'document' : lf.kind === 'web' ? 'provider' : 'terminal'); return null; }
        if (g.focus === lf.id) focus = position;
        position++;
        return {type:'leaf',...next};
      });
      if (!tree) continue;
      if (view.activeGroup === g.id) active = groups.length;
      groups.push({name:title(g.name) ? g.name : 'Group '+(i+1),focus,tree});
    }
    if (!groups.length) throw Error('Open a terminal, provider or file before saving a template.');
    const plan = {groups,active};
    if (!valid(plan)) throw invalid();
    return {plan,omitted};
  }

  function selected(plan,include) {
    let slot = 0;
    return plan.groups.flatMap((g,i) => {
      let pos = 0, focus = null;
      const tree = project(g.tree,lf => {
        const item = { ...lf, id:slot++ };
        if (pos++ === g.focus) focus = item.id;
        return include.has(item.id) ? item : null;
      });
      if (!tree) return [];
      const leaves = T.leaves(tree);
      if (!leaves.some(l=>l.id === focus)) focus = leaves.find(l=>l.kind!=='files')?.id ?? leaves[0].id;
      return [{name:g.name,tree,focus,active:i === plan.active}];
    });
  }

  // Always append. Existing groups, tabs, documents and PTYs retain their IDs.
  function expand(before,plan,include,newId) {
    if (!valid(plan)) throw invalid();
    const groups = selected(plan,include);
    if (!groups.length) throw Error('Select at least one available pane.');
    const view = JSON.parse(JSON.stringify(before || {})), launches = [];
    view.tabs ||= []; view.docs ||= [];
    if (!view.groups) {
      const legacy = view.tiling || T.migrate(view,newId,{w:1400,h:800});
      view.groups = legacy.tree ? [{...legacy,id:newId(),name:'1'}] : [];
      delete view.tiling;
      delete view.layout;
    }
    const used = new Set(view.groups.map(g=>g.name));
    const added = groups.map(g => {
      let name = g.name;
      for (let n = 2; used.has(name); n++) name = g.name.slice(0,70)+' ('+n+')';
      used.add(name);
      let focus;
      const tree = project(g.tree,lf => {
        const leaf = T.leaf(newId(),lf.kind);
        if (lf.id === g.focus) focus = leaf.id;
        if (lf.kind === 'files') return leaf;
        const id = leaf.ref = newId();
        if (lf.kind === 'web') view.tabs.push({id,providerId:lf.providerId});
        if (lf.kind === 'doc') view.docs.push({id,path:lf.path,mode:lf.mode});
        if (lf.kind === 'term') launches.push({slot:lf.id,sid:id,profileId:lf.profileId,role:lf.role});
        return leaf;
      });
      return {id:newId(),name,tree,focus,zoom:null};
    });
    view.groups.push(...added);
    const active = added[Math.max(0,groups.findIndex(g=>g.active))].id;
    if (!view.activeGroup) view.activeGroup = active;
    return {view,active,added,launches};
  }
  const api = {valid,title,portable,capture,selected,expand};
  if (typeof module === 'object') module.exports = api;
  else root.WorkspaceTemplates = api;
})(typeof window === 'undefined' ? globalThis : window);
