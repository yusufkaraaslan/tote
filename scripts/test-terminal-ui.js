// Two real desktop renderers sharing a host mirror; no user config or real PTYs.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const assert = require('node:assert/strict');
const { Sessions } = require('../src/host/sessions');
const root = path.join(__dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tote-terminal-ui-'));
app.setPath('userData', path.join(scratch, 'profile'));
const source = fs.readFileSync(path.join(root, 'src/renderer/app.js'), 'utf8');
const names = [...new Set([...source.matchAll(/\btote\.(\w+)/g)].map(m => m[1]))];
const preload = path.join(scratch, 'preload.js');
fs.writeFileSync(preload, `
const { contextBridge, ipcRenderer } = require('electron');
const api = Object.fromEntries(${JSON.stringify(names)}.map(name => [name,
  name.startsWith('on') ? () => {} : (...args) => ipcRenderer.invoke('fixture', name, args)]));
api.onPtyData = cb => ipcRenderer.on('pty:data', (_e,p) => cb(p.id,p.data,undefined,!!p.replay,p));
api.onPtyExit = cb => ipcRenderer.on('pty:exit', (_e,p) => cb(p.id,p.exitCode));
contextBridge.exposeInMainWorld('tote',api);
`);
const windows = new Map(), errors = [], resizes = [], inputs = [];
const clipboardWrites = [], openedLinks = [], revealed = [];
let peerViewer, holdCommit, releaseCommit;
const peer = {id:'work', path:path.join(scratch, 'peer workspace')};
fs.mkdirSync(peer.path);
const { FileTransfers } = require('../src/host/fileTransfers');
const transfers = new FileTransfers({space:() => peer, scoped:() => ({
  backend:() => null, resolveSafe:rel => path.resolve(peer.path, rel),
})});
let releaseInitialSessions, initialSessionsRequested = false;
const initialSessions = new Promise(resolve => { releaseInitialSessions = resolve; });
const sessions = new Sessions({launch:()=>1,write(){},resize:(_,cols,rows)=>resizes.push([cols,rows]),kill(){}},
  (id,event,p) => windows.get(id)?.webContents.send(event,p));
sessions.spawn({sid:'shared',meta:{wsId:'work',title:'Shared terminal'},spec:{cols:100,rows:24}});
function finish(code) {
  sessions.forget('shared');
  for (const win of windows.values()) if (!win.isDestroyed()) win.destroy();
  try { fs.rmSync(scratch, { recursive: true, force: true }); }
  catch (error) { console.warn('Could not remove temporary UI fixture:', error.code); }
  app.exit(code);
}
setTimeout(() => { console.error('Terminal UI harness exceeded 60 seconds'); finish(1); }, 60000).unref();
ipcMain.handle('fixture', async (e,name,args) => {
  const id=String(e.sender.id);
  switch(name) {
    case 'getViewsSnapshot': return {protocol:1,views:{work:{tabs:[],docs:[],activeGroup:'g',groups:[{id:'g',name:'Build',tree:{type:'leaf',id:'term-leaf',kind:'term',ref:'shared'},focus:'term-leaf'}]}},revisions:{}};
    case 'patchViews': return {ok:true,snapshot:{protocol:1,views:Object.fromEntries(args[0].changes.filter(c=>c.value!==null).map(c=>[c.wsId,c.value])),revisions:{}}};
    case 'deviceCurrent': return id === peerViewer ? {key:'peer', name:'Peer', up:true} : null;
    case 'transferFile': {
      assert.equal(args[1], 'peer');
      if (args[0].op === 'finish' && holdCommit) {
        const started = holdCommit;
        holdCommit = null;
        await new Promise(resolve => { releaseCommit = resolve; started(); });
      }
      const result = await transfers.call({viewer:{id}, wsId:'work'}, args[0]);
      // The first transfer-capable hosts returned only a token and byte count.
      if (args[0].path === 'inbox/other.pdf') delete result.absolutePath;
      return result;
    }
    case 'revealMention': revealed.push(args); return true;
    case 'openLink': openedLinks.push(args); return;
    case 'getSettings': return {setupDone:true};
    case 'writeClipboardText': clipboardWrites.push({ id, text: args[0] }); return true;
    case 'getProviders': case 'getCliProfiles': case 'listApps': case 'tree': case 'devicesOpen': return [];
    case 'deviceSettings': return {keepAwake:false};
    case 'devicesList': return {devices:[],share:{}};
    case 'listWorkspaces': return {active:'work',list:[{id:'work',name:'Work',path:id === peerViewer ? peer.path : '/preview'}]};
    case 'getViews': return {work:{tabs:[],docs:[],activeGroup:'g',groups:[{id:'g',name:'Build',tree:{type:'leaf',id:'term-leaf',kind:'term',ref:'shared'},focus:'term-leaf'}]}};
    case 'ptyList':
      if (!initialSessionsRequested) { initialSessionsRequested = true; await initialSessions; }
      return sessions.list();
    case 'ptyAttach': return sessions.attach(args[0],id,args[1]);
    case 'ptyAccess': return sessions.setAccess(args[0],id,args[1]);
    case 'ptyResize': return sessions.resize(args[0],args[1],args[2],id,args[3]);
    case 'ptyWrite': inputs.push({id, data:args[1], device:args[2]}); return sessions.write(args[0],args[1],id);
    case 'ptyAvailable': return {ok:true};
    default: return null;
  }
});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
app.whenReady().then(async()=>{
  try {
    for(const width of [1400,800]) {
      const win=new BrowserWindow({width,height:800,show:false,webPreferences:{preload,contextIsolation:true,nodeIntegration:false,sandbox:false,backgroundThrottling:false}});
      windows.set(String(win.webContents.id),win);
      win.webContents.on('console-message',(_e,_l,m)=>{if(/Uncaught|TypeError|ReferenceError/.test(m))errors.push(m);});
      await win.loadFile(path.join(root,'src/renderer/index.html'));
      win.showInactive();
      if (windows.size === 1) {
        const deadline = Date.now() + 15000;
        while (!initialSessionsRequested && Date.now() < deadline) await pause(25);
        assert(initialSessionsRequested, 'first viewer requests host sessions');
        // Force the resize path between the layout snapshot and session reply.
        const refs = await win.webContents.executeJavaScript("applyTiles(); TileTree.leaves(state.views.work.groups[0].tree).map(l=>l.ref)");
        assert(refs.includes('shared'), 'startup resize must preserve terminal leaves until host sessions arrive');
        releaseInitialSessions();
      }
    }
    const [a,b]=[...windows.values()];
    const run=(w,code)=>w.webContents.executeJavaScript(code);
    const size=w=>run(w,"({cols:state.terms.get('shared').term.cols,rows:state.terms.get('shared').term.rows})");
    async function settled(timeout = 5000) {
      let stable=0, last;
      const deadline=Date.now()+timeout;
      while(Date.now()<deadline) {
        await pause(50);
        const h=sessions.get('shared');let ready=true;
        last={host:{cols:h.cols,rows:h.rows},viewers:[]};
        for(const w of windows.values()) {
          const v=await run(w,"(()=>{const t=state.terms.get('shared');return t && {width:innerWidth,cols:t.term.cols,rows:t.term.rows,wants:t.alive&&t.controlsSize?t.fit.proposeDimensions():null};})()");
          last.viewers.push({bounds:w.getContentBounds(),terminal:v});
          ready &&= !!v && v.width===w.getContentBounds().width && v.cols===h.cols && v.rows===h.rows && (!v.wants || (v.wants.cols===h.cols && v.wants.rows===h.rows));
        }
        if(ready) {if(++stable===4)return;} else stable=0;
      }
      throw Error('Terminal geometry did not settle: '+JSON.stringify(last));
    }
    async function check() {
      const host=sessions.get('shared');
      assert.deepEqual(await size(a),{cols:host.cols,rows:host.rows});
      assert.deepEqual(await size(b),await size(a));
    }
    // Cold renderer/font initialization can take longer on a shared runner.
    // Subsequent resize transitions retain the five-second deadline.
    await settled(15000); await check();
    assert.equal(resizes.length,0,'opening passive windows preserves host dimensions');
    await run(a,"document.querySelector('.pane .pane-body').dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))");
    await settled(); await check();const wide=sessions.get('shared').cols;
    const textSize = size => run(b, `(() => {
      const el = document.querySelector('#set-terminal-size');
      el.value = ${size}; el.dispatchEvent(new Event('change'));
    })()`);
    await textSize(18);
    await settled(); await check();
    assert.equal(await run(a,"state.terms.get('shared').term.options.fontSize"),18);
    assert.equal(await run(b,"state.terms.get('shared').controlsSize"),false);
    assert(sessions.get('shared').cols < wide, 'larger text refits the controlling terminal');
    await textSize(13);
    await settled(); await check();
    b.setSize(650,700);await settled();await check();
    assert.equal(sessions.get('shared').cols,wide,'passive resize cannot take control');
    // Full-screen programs can enable focus tracking again on redraw. Both
    // xterms answer immediately, even when nobody touched the smaller viewer.
    const beforeFocusReport = resizes.length;
    inputs.length = 0;
    sessions.onData('shared', '\x1b[?1004h');
    await settled();
    assert.equal(resizes.length, beforeFocusReport, 'idle focus reports must never shrink the shared console');
    assert.deepEqual(inputs.filter(p => /^\x1b\[[IO]$/.test(p.data)).map(p => p.id),
      [String(a.webContents.id)], 'the controlling viewer still reports focus to the program');
    await run(b,"document.querySelector('.pane .pane-body').dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))");
    await settled();await check();assert(sessions.get('shared').cols<wide);
    const narrow=sessions.get('shared').cols;
    await run(a,'applyTiles(); focusActivePaneContent();');
    await settled();assert.equal(sessions.get('shared').cols,narrow,'background layout/focus restoration must not steal control');
    await run(a, "state.terms.get('shared').term.input('x', true)");
    await settled();
    assert.equal(sessions.get('shared').cols, wide, 'typing in the wider viewer takes control');
    await run(b, "state.terms.get('shared').term.input('y', true)");
    await settled();
    assert.equal(sessions.get('shared').cols, narrow, 'typing in the narrower viewer takes control');
    const viewportChecks = await run(a, `(async()=>{
      const style=document.createElement('style');style.textContent='.pane-body::-webkit-scrollbar{width:14px;height:14px}';document.head.append(style);
      const c=createTermPane('Geometry fixture',{sid:'geometry',place:false});
      Object.assign(c.pane.el.style,{left:'0px',top:'0px',width:'701.5px',height:'502.5px'});
      await new Promise(r=>setTimeout(r,50));
      const cases=[];
      for(let h=500;h<503;h+=.25) {
        c.pane.el.style.height=h+'px';c.term.resize(60,20);
        const samples=[];
        for(let i=0;i<8;i++) {
          sizeTermElement(c.entry);
          const body=c.pane.body,el=c.term.element;
          samples.push({bodyWidth:body.clientWidth,bodyHeight:body.clientHeight,width:el.style.width,height:el.style.height,hbar:body.offsetHeight-body.clientHeight,vbar:body.offsetWidth-body.clientWidth});
        }
        if(new Set(samples.map(s=>JSON.stringify(s))).size>1 || samples.some(s=>s.hbar || s.vbar))cases.push({h,samples});
      }
      await c.entry.stream.write({data:Array.from({length:1600},(_,i)=>'HISTORY_'+i+'\\r\\n').join(''),cols:60,rows:20});
      await new Promise(r=>setTimeout(r,50));
      sizeTermElement(c.entry);
      const retained=c.term.buffer.active.getLine(0).translateToString(true);
      const viewport=c.term.element.querySelector('.xterm-scrollable-element');
      const bottom=c.term.buffer.active.viewportY;
      const wheel=new WheelEvent('wheel',{deltaY:-400,deltaMode:0,bubbles:true,cancelable:true});
      // Chromium synthetic wheel events otherwise expose wheelDeltaY=0,
      // which xterm's normalizer prefers over deltaY. Match a real wheel.
      Object.defineProperty(wheel,'wheelDeltaY',{value:1200});
      viewport.dispatchEvent(wheel);
      await new Promise(r=>setTimeout(r,100));
      const target=c.term.buffer.active.viewportY;
      sizeTermElement(c.entry); // An output measurement must not undo wheel scrolling.
      await new Promise(r=>setTimeout(r,50));
      const scrolled=c.term.buffer.active.viewportY;
      const position=c.term.buffer.active.viewportY;
      await c.entry.stream.write({data:'LIVE_UPDATE'});
      await new Promise(r=>setTimeout(r,50));
      const afterOutput=c.term.buffer.active.viewportY;
      c.pane.el.classList.add('hidden');
      await c.entry.stream.write({data:'\\r\\nHIDDEN_UPDATE'});
      await new Promise(r=>setTimeout(r,50));
      c.pane.el.classList.remove('hidden');
      sizeTermElement(c.entry);repairViewport(c.term);
      await new Promise(r=>setTimeout(r,50));
      const afterShow=c.term.buffer.active.viewportY;
      await c.entry.stream.write({data:'',cols:180,rows:60});
      sizeTermElement(c.entry);
      const overflow={width:c.pane.body.scrollWidth>c.pane.body.clientWidth,
        height:c.pane.body.scrollHeight>c.pane.body.clientHeight,cols:c.term.cols,rows:c.term.rows};
      await new Promise(r=>setTimeout(r,50));
      c.entry.stream.dispose();c.term.dispose();state.terms.delete(c.sid);destroyPaneEl('term:'+c.sid);style.remove();
      return {cases,retained,bottom,target,scrolled,position,afterOutput,afterShow,overflow};
    })()`);
    assert.deepEqual(viewportChecks.cases,[],'fractional pane sizes must not alternate scrollbars');
    assert.equal(viewportChecks.retained,'HISTORY_0','desktop retains the host scrollback beyond 1000 lines');
    assert(viewportChecks.target>0 && viewportChecks.position>0 && viewportChecks.target<viewportChecks.bottom,'fixture has scrollable history: '+JSON.stringify(viewportChecks));
    assert.equal(viewportChecks.scrolled,viewportChecks.target,'output measurement must not undo wheel scrolling');
    assert.equal(viewportChecks.afterOutput,viewportChecks.position,'redraw preserves older-message position');
    assert.equal(viewportChecks.afterShow,viewportChecks.position,'hidden output and reveal preserve older-message position');
    assert.deepEqual(viewportChecks.overflow,{width:true,height:true,cols:180,rows:60},'passive viewers scroll an oversized host grid without reflow');
    sessions.onData('shared','\x1b[?1049h\x1b[2J\x1b[H'+ 'x'.repeat(narrow+10)+'\x1b[3;5H\x1b[31mRED\x1b[4;5H\x1b[38;2;12;180;90mRGB\x1b[0m');
    await settled();await check();
    const content=w=>run(w,"Array.from({length:state.terms.get('shared').term.rows},(_,i)=>state.terms.get('shared').term.buffer.active.getLine(i).translateToString(true))");
    assert.deepEqual(await content(a),await content(b));
    const colors=w=>run(w,"(()=>{const buf=state.terms.get('shared').term.buffer.active;return [buf.getLine(2).getCell(4).getFgColor(),buf.getLine(3).getCell(4).getFgColor()];})()");
    for (const w of windows.values()) assert.deepEqual(await colors(w),[1,0x0cb45a],'live ANSI and truecolor survive shared output');
    const article = 'https://example.org/article?q=1';
    sessions.onData('shared','\x1b[5;1H'+article+'\x1b[6;1Hsrc/main/app.js:12:2');
    await settled();
    const clickArticle = (row=5) => run(b,`(() => {
      const t = state.terms.get('shared').term;
      const screen = t.element.querySelector('.xterm-screen');
      const r = screen.getBoundingClientRect();
      const mouse = (type,button=0) => screen.dispatchEvent(new MouseEvent(type,{
        clientX:r.left+3.5*r.width/t.cols,clientY:r.top+(${row}-.5)*r.height/t.rows,
        bubbles:true,cancelable:true,button
      }));
      mouse('mousemove'); mouse('mousedown'); mouse('mouseup'); mouse('click');
      mouse('contextmenu',2);
      const open = [...document.querySelectorAll('#context-menu button')].find(b=>b.textContent===(${row}===5?'Open inside Tote':REVEAL_LABEL));
      if (open) open.click(); else hideContextMenu();
      return !!open;
    })()`);
    assert(await clickArticle(),'terminal link has a right-click override');
    await settled();
    assert.deepEqual(openedLinks,[[article,undefined],[article,'tote']]);
    assert(await clickArticle(6),'terminal paths have a file manager action');
    await settled();
    assert.deepEqual(revealed,[['src/main/app.js','work'],['src/main/app.js','work']]);
    sessions.onData('shared','\x1b[?1000h');
    await settled();
    assert.equal(await clickArticle(),false,'mouse tracking belongs to the TUI');
    assert.equal(openedLinks.length,2);
    sessions.onData('shared','\x1b[?1000l');
    // Drain the click's focus reports before the later read-only transition.
    await run(b,"state.terms.get('shared').term.blur()");
    await settled();
    sessions.detach('shared',String(a.webContents.id));
    sessions.attach('shared',String(a.webContents.id));
    await settled();await check();
    assert.deepEqual(await colors(a),[1,0x0cb45a],'mirror replay preserves ANSI and truecolor');
    b.setSize(900,800);await settled();await check();assert(sessions.get('shared').cols>narrow,JSON.stringify({narrow,cols:sessions.get('shared').cols,owner:sessions.get('shared').sizeOwner,viewers:await Promise.all([...windows.values()].map(w=>run(w,"(()=>{const t=state.terms.get('shared');return {width:innerWidth,control:t.controlsSize,fit:t.fit.proposeDimensions()};})()")))}));
    async function chooseAccess(w, label) {
      await run(w, "state.terms.get('shared').accessButton.click()");
      const inside = await run(w, "document.querySelector('#context-menu').getBoundingClientRect().right <= innerWidth");
      assert(inside, 'terminal access actions fit inside the viewer');
      await run(w, `[...document.querySelectorAll('#context-menu button')].find(b => b.textContent === ${JSON.stringify(label)}).onclick()`);
    }
    await chooseAccess(b, 'View read-only');
    await run(b, "focusPane('term-leaf'); void closePane('term-leaf')");
    await settled();
    assert(await run(b, "!!document.querySelector('dialog[open] [data-choice=hide]') && !document.querySelector('dialog[open] [data-choice=stop]')"));
    await run(b, "document.querySelector('dialog[open] [data-choice=hide]').click()");
    await settled();
    assert(await run(b, "state.terms.get('shared').pane.el.classList.contains('hidden')"));
    assert(await run(a, "!state.terms.get('shared').pane.el.classList.contains('hidden')"));
    await run(b, "document.querySelector('#hidden-sessions').click()");
    await settled();
    assert(await run(b, "state.terms.has('shared') && state.terms.get('shared').accessButton.textContent.includes('Read-only')"));
    assert.equal(sessions.diagnostics(String(b.webContents.id))[0].controller, 'unclaimed');
    await chooseAccess(a, 'Take control');
    await settled();
    assert(await run(b, "state.terms.get('shared').accessButton.textContent.includes('elsewhere')"));
    // A full-screen agent owns mouse dragging. The observing viewer can
    // still select a passage locally, even while the host redraws the grid.
    sessions.onData('shared', '\x1b[?1002h\x1b[2J\x1b[HCopy this server output');
    await settled();
    const openTerminalMenu = async () => {
      b.focus();
      const point = await run(b, `(()=>{const r=state.terms.get('shared').term.element
        .querySelector('.xterm-screen').getBoundingClientRect();return {x:Math.ceil(r.x)+5,y:Math.ceil(r.y)+5};})()`);
      for (const type of ['mouseDown','mouseUp']) {
        b.webContents.sendInputEvent({ type, button:'right', clickCount:1, ...point });
      }
      await pause(50);
      assert(await run(b, "!document.querySelector('#context-menu').classList.contains('hidden')"));
    };
    const clickItem = label => run(b, `[...document.querySelectorAll('#context-menu .ctx-item')]
      .find(el => el.textContent === ${JSON.stringify(label)}).click()`);
    await openTerminalMenu();
    await clickItem('Copy text…');
    assert(await run(b, "document.querySelector('#terminal-copy').open"));
    const original = await run(b, "document.querySelector('#terminal-copy-text').value");
    assert(original.includes('Copy this server output'));
    sessions.onData('shared', '\x1b[2J\x1b[HNext frame');
    await settled();
    assert.equal(await run(b, "document.querySelector('#terminal-copy-text').value"),original);
    await run(b, `(()=>{const f=document.querySelector('#terminal-copy-text'), i=f.value.indexOf('server output');
      f.setSelectionRange(i,i+'server output'.length);})()`);
    await pause(50);
    await run(b, "document.querySelector('#terminal-copy-submit').click()");
    await pause(50);
    assert.deepEqual(clipboardWrites, [{ id: String(b.webContents.id), text:'server output' }]);
    assert.equal(await run(b, "document.querySelector('#terminal-copy').open"),false);
    // A menu opened on an existing selection copies exactly that selection.
    await run(b, "state.terms.get('shared').term.select(0,0,4)");
    await openTerminalMenu();
    await run(b, "state.terms.get('shared').term.clearSelection()");
    await clickItem('Copy');
    await pause(50);
    assert.deepEqual(clipboardWrites[1], { id: String(b.webContents.id), text:'Next' });
    // A viewer connected to a peer drops real File objects through Chromium.
    // Hold publication across a device switch to catch late terminal writes.
    const peerWindow = new BrowserWindow({show:false, webPreferences:{preload, contextIsolation:true, backgroundThrottling:false}});
    peerViewer = String(peerWindow.webContents.id);
    windows.set(peerViewer, peerWindow);
    await peerWindow.loadFile(path.join(root,'src/renderer/index.html'));
    await run(peerWindow, 'viewerReady');
    const peerRun = code => run(peerWindow, code);
    async function until(check) {
      const deadline = Date.now() + 5000;
      while (!await check()) {
        if (Date.now() > deadline) throw Error('Timed out waiting for terminal drop');
        await pause(20);
      }
    }
    await until(() => peerRun("state.terms.get('shared')?.alive"));
    const drop = names => peerRun(`(() => {
      const dt = new DataTransfer();
      for (const name of ${JSON.stringify(names)}) dt.items.add(new File([new Uint8Array([0,128,255])], name));
      state.terms.get('shared').pane.el.dispatchEvent(new DragEvent('drop', {dataTransfer:dt, bubbles:true, cancelable:true}));
    })()`);
    const pasteEvents = () => inputs.filter(p => p.id === peerViewer && p.data.includes('inbox'));
    const inbox = path.join(peer.path,'inbox');
    fs.mkdirSync(inbox);
    fs.writeFileSync(path.join(inbox,'my image.png'),'original');
    await drop(['my image.png','other.pdf']);
    await until(() => pasteEvents().length === 1);
    const copied = fs.readdirSync(inbox).find(name => /^my image \([a-f0-9]{8}\)\.png$/.test(name));
    assert(copied);
    assert.equal(fs.readFileSync(path.join(inbox,'my image.png'),'utf8'),'original');
    assert.deepEqual(fs.readFileSync(path.join(inbox,copied)),Buffer.from([0,128,255]));
    const filenames = [path.join(inbox,copied), path.join(inbox,'other.pdf')];
    const expectedPaths = filenames.map(p => process.platform === 'win32'
      ? "'" + p.replaceAll("'", "''") + "'" : p.replace(/[ ()]/g, '\\$&')).join(' ') + ' ';
    assert.deepEqual(pasteEvents()[0],{id:peerViewer, device:'peer', data:expectedPaths});
    assert(!/[\r\n]/.test(expectedPaths));
    await drop(['before-error.pdf','invalid\\name.bin']);
    await until(() => peerRun("document.querySelector('#toasts').textContent.includes('Invalid file name')"));
    assert.equal(pasteEvents().length,1,'a failed batch inserts no paths');
    await peerRun("setTermAccess(state.terms.get('shared'), 'observe')");
    await drop(['observe.png']);
    await until(() => peerRun("document.querySelector('#toasts').textContent.includes('Take control of this terminal to drop files')"));
    assert(!fs.existsSync(path.join(inbox,'observe.png')));
    await peerRun("setTermAccess(state.terms.get('shared'), 'control')");
    const groupUpload = new Promise(resolve => { holdCommit = resolve; });
    await drop(['while-away.png']);
    await groupUpload;
    await peerRun("(() => { const original = wsViews().activeGroup; addGroup(); switchGroup(original); })()");
    releaseCommit();
    const skippedInput = "document.querySelector('#toasts').textContent.includes('no longer available for input')";
    await until(() => peerRun(skippedInput));
    assert(fs.existsSync(path.join(inbox,'while-away.png')));
    assert.equal(pasteEvents().length,1,'returning to the group cannot restore a pending insertion');
    await peerRun("document.querySelector('#toasts').replaceChildren()");
    const pending = new Promise(resolve => { holdCommit = resolve; });
    await drop(['last.png']);
    await pending;
    await peerRun("state.deviceKey = ''");
    releaseCommit();
    await until(() => peerRun(skippedInput));
    assert(fs.existsSync(path.join(inbox,'last.png')));
    assert.equal(pasteEvents().length,1,'switching devices while saving cannot redirect input');
    windows.delete(peerViewer);
    peerWindow.destroy();
    sessions.onData('shared','\x1b[?1049l\r\nFINAL_FIRST');
    sessions.onData('shared','\r\nFINAL_SECOND');
    sessions.onExit('shared',0);
    await settled();
    for (const w of windows.values()) {
      const text=(await content(w)).join('\n');
      assert(text.includes('FINAL_SECOND') && text.includes('process exited with code 0'));
      assert(text.indexOf('FINAL_SECOND') < text.indexOf('process exited with code 0'),'exit marker follows queued output');
    }
    assert.deepEqual(errors,[]);
    console.log('Shared terminal UI passed: shared sizing, fractional pane stability, scrollback retention, wheel scrolling during redraw, hidden-pane recovery and oversized passive grids.');
    finish(0);
  } catch(e) { console.error(e,errors);finish(1); }
});
