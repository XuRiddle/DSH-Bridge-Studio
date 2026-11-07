import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { ExportManager } from '../server/exports.mjs';

async function fixture() {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio-export-manager-'));
  const layout={studioRoot:root,appRoot:path.join(root,'app'),qceRoot:path.join(root,'qce'),wechatRoot:path.join(root,'wechat')};
  const platform={inspect:async()=>[{role:'qce-server',ports:[40652]}],workerAlive:async()=>false,start:()=>({opened:true})};
  await fs.mkdir(path.join(layout.qceRoot,'local-config'),{recursive:true});await fs.writeFile(path.join(layout.qceRoot,'local-config/security.json'),JSON.stringify({accessToken:'synthetic-native-secret'}));
  const calls=[];
  const manager=new ExportManager(layout,platform,async(url,init={})=>{
    calls.push({url,init});let data;
    if(url.endsWith('/api/system/info'))data={mode:'plugin',napcat:{online:true,selfInfo:{uin:'12345'}}};
    else if(url.includes('/api/friends'))data={friends:[{uid:'fixture-uid',uin:123,nick:'Fixture Friend'}],hasNext:false};
    else if(url.includes('/api/groups'))data={groups:[],hasNext:false};
    else if(url.endsWith('/api/tasks'))data={tasks:[]};
    else data={taskId:'native-task-id',status:'queued'};
    return{ok:true,json:async()=>({success:true,data})};
  });
  await manager.ready;
  return{root,layout,platform,manager,calls,close:()=>fs.rm(root,{recursive:true,force:true})};
}
test('QQ selection is bound to the observed account and creates the official export request',async()=>{
  const f=await fixture();try{
    const contacts=await f.manager.qqList();assert.equal(contacts.account,'12345');
    await assert.rejects(f.manager.create({channel:'qq',account:'another-account',contactId:'1:fixture-uid',format:'JSON'}),/账号已变化/);
    const job=await f.manager.create({channel:'qq',account:'12345',contactId:'1:fixture-uid',format:'STREAMING_JSONL',media:{image:true,audio:true}});
    const request=f.calls.find(c=>c.url.endsWith('/api/messages/export-streaming-jsonl'));
    const body=JSON.parse(request.init.body);assert.equal(body.peer.peerUid,'fixture-uid');assert.equal(body.format,'STREAMING_JSONL');assert.deepEqual(body.options.skipDownloadResourceTypes,['video','file']);
    assert.ok(request.init.headers.authorization.includes('synthetic-native-secret'));
    assert.ok(!JSON.stringify(job).includes('synthetic-native-secret'));assert.equal(job.nativeId,'native-task-id');
  }finally{await f.close();}
});
test('concurrent WeChat creates reserve one slot before any async persistence',async()=>{
  const f=await fixture();let release;try{
    f.manager.wechatContacts.set('fixture:D:/fixture',new Set(['fixture-chat']));
    f.manager.worker=async()=>new Promise(resolve=>{release=resolve;});
    const body={channel:'wechat',account:'fixture',dbDir:'D:/fixture',contactId:'fixture-chat'};
    const results=await Promise.allSettled([f.manager.create(body),f.manager.create(body)]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected').length,1);
    release({message_count:2});await new Promise(resolve=>setTimeout(resolve,25));await Promise.allSettled([...f.manager.writes.values()]);
  }finally{await f.close();}
});
test('a recovered worker with a reused PID is interrupted without restarting export',async()=>{
  const f=await fixture();try{
    const id='11111111-1111-4111-8111-111111111111';
    f.manager.jobs.set(id,{id,channel:'wechat',status:'running',createdAt:new Date().toISOString()});
    const directory=path.join(f.root,'.local/export-jobs');await fs.mkdir(directory,{recursive:true});
    await fs.writeFile(path.join(directory,id+'.worker.json'),JSON.stringify({status:'running',pid:123,created:1}));
    const result=await f.manager.list();assert.equal(result.jobs[0].status,'interrupted');await Promise.allSettled([...f.manager.writes.values()]);
  }finally{await f.close();}
});
test('open result checks only its own channel root and refuses an escaping path',async()=>{
  const f=await fixture();try{
    const output=path.join(f.layout.wechatRoot,'data/exports/fixture');await fs.mkdir(output,{recursive:true});
    f.manager.jobs.set('fixture',{id:'fixture',channel:'wechat',outputDir:output});assert.deepEqual(await f.manager.open('fixture'),{opened:true});
    f.manager.jobs.set('bad',{id:'bad',channel:'wechat',outputDir:f.root});await assert.rejects(f.manager.open('bad'),/越界/);
  }finally{await f.close();}
});
test('serialized atomic persistence keeps a terminal state after earlier progress writes',async()=>{
  const f=await fixture();try{
    const job={id:'persist-fixture',channel:'wechat',status:'pending'};const first=f.manager.persist(job);job.status='running';const second=f.manager.persist(job);job.status='completed';const third=f.manager.persist(job);
    await Promise.all([first,second,third]);const saved=JSON.parse(await fs.readFile(path.join(f.root,'.local/export-jobs/persist-fixture.json'),'utf8'));assert.equal(saved.status,'completed');
  }finally{await f.close();}
});
