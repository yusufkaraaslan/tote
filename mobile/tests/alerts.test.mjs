import test from 'node:test';
import assert from 'node:assert/strict';
import {createAlerts} from '../src/alerts.js';

const computer={id:'home',address:'100.77.2.1',port:47821,name:'Private computer'};
const session=id=>({kind:'agent',id:'a',wsId:'project',runId:'r1',alive:true,title:'Private project',
  attention:{id,kind:'reply',text:'Private prompt'}});
const target=id=>({device:'home',destination:{id:'a',wsId:'project',runId:'r1',attentionId:id}});

async function fixture() {
  const runtime={active:true,granted:true};
  const notices=[], opened=[], calls=[];
  const store=new Map();
  const permission=async()=>({granted:runtime.granted});
  const native={
    addListener:async(_,tap)=>{runtime.tap=tap;},
    enable:permission,current:permission,
    show:async notice=>{notices.push(notice);return permission();},
    clear:async()=>{},
    watch:async req=>{
      calls.push(req);
      if (req.op==='start') runtime.watch={watching:true,device:req.device,remaining:3600000,seen:req.recent};
      if (req.op==='stop') runtime.watch=null;
      return runtime.watch||{watching:false};
    },
  };
  const alerts=createAlerts({native,load:(key,value)=>store.get(key)??value,
    save:(key,value)=>store.set(key,value),active:()=>runtime.active,
    open:(device,destination)=>opened.push({device,destination}),changed:()=>{}});
  await alerts.init();
  return {runtime,alerts,notices,opened,calls,store};
}

test('timed checks are separately enabled, sync IDs only, and stop on removal or revocation',async()=>{
  const {runtime,alerts,calls,store}=await fixture();
  await alerts.start(computer);
  runtime.granted=false;
  await alerts.toggle(true);
  assert.equal(alerts.status().denied,true);
  await alerts.start(computer);
  runtime.granted=true;
  await alerts.toggle(true);
  alerts.observe(computer,[session('first')]);
  assert.equal(calls.filter(c=>c.op==='start').length,0);
  await alerts.start(computer);
  assert.deepEqual(calls.at(-1),{op:'start',device:'home',address:computer.address,port:47821,muted:[],recent:['r1:first']});
  alerts.mute('r1');
  await alerts.pause();
  assert.deepEqual(calls.at(-1).muted,['r1']);
  assert.ok(!JSON.stringify(calls).includes('Private'));
  assert.deepEqual([...store.keys()].sort(),['tote.alerts','tote.muted']);
  alerts.remove('home');
  await alerts.refresh();
  assert.equal(alerts.status().watch,null);
  await alerts.start(computer);
  runtime.granted=false;
  await alerts.permission(false);
  assert.equal(alerts.status().watch,null);
  assert.equal(alerts.status().enabled,false);
});

test('background receipts silence replay on the same device, preserve fresh requests and consume taps once',async()=>{
  const {alerts,runtime,opened,notices}=await fixture();
  await alerts.toggle(true);
  alerts.observe(computer,[session('initial')]);
  alerts.observe({id:'other'},[]);
  await alerts.start(computer);
  runtime.active=false;
  await alerts.pause();
  runtime.watch.seen.push('r1:waiting');
  runtime.tap(target('waiting'));
  assert.equal(opened.length,0);
  runtime.active=true;
  await alerts.resume();
  await alerts.resume();
  assert.deepEqual(opened,[target('waiting')]);
  alerts.observe(computer,[session('waiting')]);
  assert.equal(notices.length,0);
  alerts.observe({id:'other'},[session('waiting')]);
  alerts.observe(computer,[session('latest')]);
  alerts.observe(computer,[session('latest')]);
  assert.equal(notices.length,2);
  assert.deepEqual(Object.keys(notices[1]).sort(),['token','type']);
  runtime.tap(notices[1]);
  runtime.tap(notices[1]);
  assert.deepEqual(opened.at(-1),target('latest'));
  assert.equal(opened.length,2);
  alerts.mute('r1');
  runtime.tap(target('muted'));
  runtime.tap({device:'home',destination:{id:'a'}});
  await alerts.toggle(false);
  runtime.tap(target('disabled'));
  assert.equal(opened.length,2);
});

test('a partial view cannot dismiss a native alert from a different workspace',async()=>{
  const {alerts,calls}=await fixture();
  await alerts.toggle(true);
  await alerts.start(computer);
  alerts.observe(computer,[],true);
  assert.equal(calls.at(-1).current,undefined);
  alerts.observe(computer,[session('new')]);
  assert.deepEqual(calls.at(-1).current,['r1:new']);
  alerts.observe(computer,[]);
  assert.deepEqual(calls.at(-1).current,[]);
});
