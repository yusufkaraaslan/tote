import { version } from '../package.json';
const updateVersion = `${Number(version.split('.')[0])+1}.0.0`;
const calls = window.testCalls = [];
const state = window.testState = {ws:'work',activeSocket:null,speech:null,keyboards:0};
const tasks=[];
const sessions=[{id:'s1',runId:'run-s1',kind:'agent',profileId:'codex',profileTitle:'Codex CLI',confirmedInput:true,attention:{id:'question-a',kind:'reply'},accessControl:true,wsId:'work',title:'Codex',alive:true,cols:100,rows:83},{id:'s2',wsId:'work',title:'Claude',alive:true,cols:80,rows:24}];
const views={work:{activeGroup:'build',groups:[{id:'build',name:'Build',tree:{type:'leaf',kind:'term',id:'l1',ref:'s1'}},{id:'review',name:'Review',tree:{type:'leaf',kind:'term',id:'l2',ref:'s2'}}]}};
views.second={activeGroup:'build',groups:[{id:'build',name:'Build',tree:{type:'leaf',kind:'term',id:'l1',ref:'previous-server-session'}}]};
window.emitOutput=(id,data,grid={})=>state.activeSocket?.onmessage({data:JSON.stringify({t:'ev',e:'pty:data',p:{id,data,...grid}})});
window.replaceRun=()=>{sessions[0].runId='replacement';};
window.dropConnection=()=>state.activeSocket?.onclose();
window.placePhoneSession=()=>{
 const s=sessions.at(-1),g=views[state.ws].groups[0];
 const leaf={type:'leaf',kind:'term',id:'desktop-'+s.id,ref:s.id};
 g.tree=g.tree?{type:'split',a:g.tree,b:leaf}:leaf;
 state.activeSocket?.onmessage({data:JSON.stringify({t:'ev',e:'views:changed',p:views})});
};
window.addWebPane=()=>{
 views[state.ws].tabs=[{id:'web-tab',providerId:'claude'}];
 if (!views[state.ws].groups.some(g=>g.id==='web-group')) views[state.ws].groups.push({id:'web-group',name:'Web',tree:{type:'leaf',id:'web-leaf',kind:'web',ref:'web-tab'}});
 state.activeSocket?.onmessage({data:JSON.stringify({t:'ev',e:'views:changed',p:views})});
};
export async function initNative(){}
export function socketFactory(url,_port,reason){
  const sharing = reason === 'share';
  let shareWorkspace;
  state.lastUrl=url;
  const socket={send(raw){
    const m=JSON.parse(raw);calls.push(m);
    const emit=o=>queueMicrotask(()=>socket.onmessage({data:JSON.stringify(o)}));
    if(m.t==='hello'){
      const server=url.includes('100.64.1.3');
      if(m.role!=='probe' && !sharing)state.activeSocket=socket;
      if(m.role==='probe' && server && state.offline){queueMicrotask(()=>socket.onerror({message:'offline'}));return;}
      const inbox=m.role==='probe' && m.inbox===1 && server ? {version:1,spaces:[{id:'work',name:'Work'}],sessions:[sessions[0]]}:null;
      emit({t:'hello',v:1,role:'host',tote:version,device:server?'Test server':'Test host',inbox,shareInbox:state.legacyShare?undefined:1,alertWatch:state.legacyAlertHost?undefined:1,readOnly:!!state.readOnly});return;
    }
    let r=null;
    switch(m.m){
      case 'workspaces:list':r={active:shareWorkspace||state.ws,list:[{id:'work',name:'Work'},{id:'second',name:'Second'},{id:'empty',name:'Empty'}]};break;
      case 'workspaces:setActive':if(sharing){shareWorkspace=m.a[0];r={id:shareWorkspace};break;}state.ws=m.a[0];if(state.ws==='second'&&!sessions.some(s=>s.id==='s3'))sessions.push({id:'s3',wsId:'second',title:'Second workspace',alive:true,cols:160,rows:83});r={id:state.ws};break;
      case 'device:diagnostics':r={format:'tote-diagnostics-v1',host:{version,state:'current'},terminals:sessions.map(s=>({id:s.id,host:{cols:s.cols,rows:s.rows},alive:true,controller:'another-viewer',data:'DO_NOT_EXPORT'})),events:[{code:'timeout',message:'DO_NOT_EXPORT'}]};break;
      case 'web:providers':r=[{id:'claude',name:'Claude'},{id:'dsh-local',name:'DSH'}];break;
      case 'web:open':window.addWebPane();r='web-tab';break;
      case 'web:pane': {
        const canvas=document.createElement('canvas');canvas.width=100;canvas.height=80;
        r={image:canvas.toDataURL('image/jpeg').split(',')[1],source:{token:'guest',width:100,height:80,revision:'frame'}};
        break;
      }
      case 'views:get':r=views;break;
      case 'pty:list':r=sessions;break;
      case 'pty:attach':r={...sessions.find(s=>s.id===m.a[0]),readOnly:!!state.readOnly || !!m.a[1]?.readOnly};emit({t:'ev',e:'pty:data',p:{id:r.id,replay:true,cols:r.cols,rows:r.rows,controlsSize:false,data:'Restored '+r.title+'\r\n'+Array.from({length:r.rows-3},(_,i)=>'line '+i+'\r\n').join('')+'$ \x1b[6n\x1b[c'}});break;
      case 'pty:access':r={readOnly:m.a[0].mode==='observe',controller:m.a[0].mode==='observe'?'another-viewer':'this-viewer'};break;
      case 'pty:resize': {
        const {id,cols,rows}=m.a[0];
        Object.assign(sessions.find(s=>s.id===id),{cols,rows});
        emit({t:'ev',e:'pty:data',p:{id,cols,rows,data:'',controlsSize:true}});
        break;
      }
      case 'ops:continuity': {
        const req = m.a[0];
        if (req.type==='resume') { emit({t:'ret',id:m.id,ok:false,error:'Lost launch acknowledgement'}); return; }
        r={version:1,enabled:true,rows:[
          ...['Research','Draft release'].map((title,i)=>({id:'prior-'+i,runId:'old-'+i,wsId:'work',
            profile:i ? 'Claude Code' : 'Codex CLI',space:'Work',title,token:'verified-'+i,status:'interrupted',
            chat:'12345678-1111-2222-3333-44444444444'+i,actions:['resume','choose','link','restart','forget']})),
          ...sessions.filter(s=>s.runId).map(s=>({...s,status:'running',actions:['link'],profile:s.title,space:'Work'})),
        ]};
        break;
      }
      case 'ops:snapshot':
        r={version:1,tasks,spaces:[{id:'work',name:'Work'},{id:'second',name:'Second'}],
          sessions:sessions.map(s=>({...s,taskInput:s.id==='s1'}))};break;
      case 'ops:tasks': {
        const req=m.a[0];
        const task=tasks.find(t=>t.id===req.id);
        if(req.op==='create'){
          tasks.push({...req,revision:crypto.randomUUID(),status:'queued',createdAt:Date.now(),history:[],
            agent:req.agent && {...req.agent,title:'Codex'}});
          r={id:req.id};
        } else if (req.op==='get') r=task;
        else if (req.op==='workflows') r=[];
        else if (req.op==='prepare') r={message:'Task: '+task.title,token:'check'};
        else if (req.op==='send') {task.status='active';r={id:task.id,accepted:true};}
        break;
      }
      case 'ops:action': sessions[0].attention=m.a[0].type==='mark'?{id:'manual',kind:'review',manual:true}:null;r={ok:true};break;
      case 'pty:choice':
        if (m.a[0].resumeToken) {
          delete sessions[0].permission;
          sessions[0].attention=null;
          r={resumed:true};
        } else r={token:'ticket-choice',sent:!!sessions[0].permission?.sentAt,
          screen:sessions[0].permission?.sentAt ? 'Choice received. Return to typing.' :
            'Create <sample.txt>?\n\n  1. Yes\n❯ 2. No\n\nEsc to cancel'};
        break;
      case 'pty:submit':
        if (sessions[0].permission) sessions[0].permission.sentAt=Date.now();
        r={accepted:true,inputId:m.a[0].inputId};
        if(sessions[0].attention)sessions[0].attention.sentAt=Date.now();
        if(state.dropReceipt){state.dropReceipt=false;queueMicrotask(()=>socket.onclose());return;}
        // fall through to emulate the echo
      case 'pty:write':emit({t:'ev',e:'pty:data',p:{id:m.a[0].id,data:'\r\nREPLY '+m.a[0].data}});break;
      case 'pty:kill': {
        if (state.killFail) { emit({t:'ret',id:m.id,ok:false,error:'Close failed'}); return; }
        const finish = () => {
          const index = sessions.findIndex(s => s.id === m.a[0].id);
          if (index >= 0) sessions.splice(index,1);
          emit({t:'ev',e:'pty:exit',p:{id:m.a[0].id,exitCode:null}});
          emit({t:'ret',id:m.id,ok:true,r:null});
        };
        if (state.holdKill) state.completeKill = finish; else finish();
        return;
      }
      case 'workspace:transfer': {
        const req=m.a[0];
        if (sharing && state.interruptShare && req.op==='write') {queueMicrotask(()=>socket.onclose());return;}
        if (sharing && state.collision && req.op==='upload') {emit({t:'ret',id:m.id,ok:false,e:'File already exists'});return;}
        if (req.op==='download' || req.op==='upload') r={token:'fixture',size:req.path==='sample.pdf' && state.largePdf ? 40*1024**2 : req.size ?? 2};
        else if (req.op==='read') r='/wA=';
        else r=true;
        break;
      }
      case 'workspace:tree': {
        const {directory,foldersOnly,cursor}=m.a[0];
        if (state.legacyTree) {
          r=[{type:'file',name:'notes.md',path:'notes.md'}, {type:'dir',name:'Builds',path:'Builds',children:[]}];
          break;
        }
        if (directory === 'Waiting' && state.holdFolder) {
          state.finishFolder=()=>emit({t:'ret',id:m.id,ok:true,r:{entries:[{type:'file',name:'late.txt'}]}});
          return;
        }
        const dir=name=>({type:'dir',name}), file=name=>({type:'file',name});
        const deep='Builds/Android/dist/one/two/three/four/five';
        let entries=[];
        if (!directory) entries=[dir('Builds'),dir('Waiting'),file('notes.md'),file('sample.pdf'),...Array.from({length:30},(_,i)=>file('file-'+i+'.dat'))];
        else if (directory==='Builds/Android') entries=[dir('dist'),dir('empty'),file('.hidden')];
        else if (deep.startsWith(directory+'/')) entries=[dir(deep.slice(directory.length+1).split('/')[0])];
        else if (directory===deep) entries=[file('a'.repeat(90)+'.apk')];
        if (foldersOnly) entries=entries.filter(n=>n.type==='dir');
        if (directory === 'Waiting' && !foldersOnly) {
          r=cursor ? {entries:[file('page-2.md')]} : {entries:[file('page-1.md')],next:{offset:1,revision:'same'}};
        } else r={entries};
        break;
      }
      case 'workspace:find':r={files:[{path:'notes.md',excerpt:'Review this document',line:1}]};break;
      case 'workspace:changes':r=m.a[0].type==='list'?{commit:'abc123',rows:[{path:'migration.js',scope:'working',code:'modified',revision:'1'}]}:
        {added:1,deleted:1,hunks:[{oldStart:20,oldLines:2,newStart:20,newLines:2,lines:[' function load(save) {','-  return save;','+  return migrate(save);']} ]};break;
      case 'workspace:readDoc':r={kind:'text',text:'# Notes\n<script>untrusted</script>'};break;
      case 'config:getCliProfiles':r=[{id:'shell',name:'Shell'}];break;
      case 'pty:spawn':sessions.push({id:m.a[0].sid,wsId:state.ws,title:'Shell',alive:true,cols:80,rows:24});r={id:m.a[0].sid};break;
    }
    emit({t:'ret',id:m.id,ok:true,r});
  },close(){}};
  setTimeout(()=>socket.onopen(),1);return socket;
}
export const Drafts={
  loadDrafts:async()=>state.vault || {revision:''},
  saveDrafts:async({value})=>state.vault={revision:crypto.randomUUID(),value},
  clearDrafts:async()=>{delete state.vault;},
};
export const Native={checkUpdates:async()=>{state.updateChecks=(state.updateChecks||0)+1;if(state.updateFail)throw Error('offline');return {tag_name:'v'+updateVersion,draft:false,prerelease:false};},openUpdates:async({version})=>{state.openedVersion=version;state.updateOpened=(state.updateOpened||0)+1;},diagnostics:async()=>({tailscaleInstalled:true,pendingFrames:0,pendingBytes:0,queuedBytes:0}),exportDiagnostics:async({text})=>{state.exported=text;return {saved:true};},showKeyboard:async()=>{state.keyboards++;}};
export const Speech={addListener:async(_,fn)=>{state.listener=fn;},start:()=>new Promise((resolve,reject)=>{state.speech={resolve,reject};queueMicrotask(()=>state.listener({listening:true}));}),stop:async()=>{state.speech?.resolve({text:'Keep the desktop layout unchanged.'});state.speech=null;},cancel:async()=>{state.speech?.reject(Error('Canceled'));state.speech=null;}};
const discoveryListeners={};
export const Discovery={
 addListener:async(name,fn)=>{discoveryListeners[name]=fn;},
 start:async({id})=>{queueMicrotask(()=>{discoveryListeners.candidate?.({scan:id,address:'100.64.1.2',port:47821,name:'Studio',peers:[{address:'100.64.1.3',port:47821}]});discoveryListeners.finished?.({scan:id});});},
 stop:async()=>{},openTailscale:async()=>{},
};

export const Updater={
 status:async()=>state.updateState || {phase:'idle'},
 download:async()=>{state.updateDownloads=(state.updateDownloads||0)+1;return state.updateState={phase:'ready',version:updateVersion};},
 cancel:async()=>{state.updateState={phase:'idle'};},
 install:async()=>{state.updateInstalls=(state.updateInstalls||0)+1;if(state.holdInstall)return new Promise(resolve=>{state.completeInstall=resolve;});return {permissionStep:true,allowed:true};},
};

export const Browser={open:async({url})=>{state.openedWeb=url;if(state.webFail)throw Error('Browser unavailable');}};

export const Pdf = { async preview(req){
  (state.pdf ||= []).push(req);
  if(req.op==='open') return {id:'pdf'};
  if(req.op==='page') {
    const canvas=document.createElement('canvas');
    canvas.width=600; canvas.height=900;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#fff';ctx.fillRect(0,0,600,900);ctx.fillStyle='#000';ctx.font='bold 28px sans-serif';
    ctx.fillText('Offline PDF fixture '+(req.index+1),35,65);
    return {pages:2,jpeg:canvas.toDataURL('image/jpeg').split(',')[1]};
  }
}};
export const Share = {
  async addListener(_event,cb) {
    window.testShare=()=>{state.shareToken=crypto.randomUUID();cb({});};
  },
  async pending(){return {token:state.shareToken};},
  async transfer(req){
    if(req.token!==state.shareToken) throw Error('Expired');
    (state.shareCalls ||= []).push(req);
    if(req.op==='discard') state.shareToken=null;
    if(req.op==='inspect') return {files:[{id:'one',name:'Brief.pdf',size:2},{id:'two',name:'Photo.png',size:-1}]};
    if(req.op==='open') return {size:2};
    if(req.op==='read') return {b64:'SGk='};
  },
};
export const Files = { save: async req => { (state.fileSave ||= []).push(req); return req.op === 'open' ? {id:'sink'} : {saved:true}; } };
export const Alerts={
  addListener:async(_,cb)=>{state.tapAlert=cb;},
  enable:async()=>({granted:!!state.allowAlerts}),
  current:async()=>({granted:!!state.allowAlerts}),
  settings:async()=>{state.checkedAlerts=true;},
  show:async message=>{(state.alerts ||= []).push(message);return {granted:!!state.allowAlerts};},
  async watch(req) {
    (state.watchCalls ||= []).push(req);
    if(req.op==='start') {
      if(!state.allowAlerts) throw Error('Not allowed');
      state.watching = {device:req.device,watching:true,remaining:3600000,seen:req.recent};
    }
    if(req.op==='stop') state.watching=null;
    if(req.op==='sync' && state.watching) state.watchMuted=req.muted;
    return state.watching || {watching:false};
  },
  clear:async()=>{},
};
window.agentEvent=event=>{
  sessions[0].attention=event;
  if (event?.kind==='permission') sessions[0].permission={id:event.id};
  else delete sessions[0].permission;
};
