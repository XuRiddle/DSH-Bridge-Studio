import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { trainingRequest } from '../../../packages/chat-insights/behavior-model.mjs';
import { settings as behaviorSettings } from '../../../packages/chat-insights/learning-store.mjs';
import { personaRequest } from '../../../packages/chat-insights/persona-extract.mjs';
import { relations, validateRelation } from '../../../packages/chat-insights/relationships.mjs';
import { InsightStore } from '../../../packages/chat-insights/store.mjs';
import { within, hash, json } from '../../../packages/chat-insights/importers.mjs';
import { validateProvider } from '../../../packages/chat-insights/provider.mjs';
import { validateScope } from '../../../packages/chat-insights/metrics.mjs';
import yaml from 'js-yaml';
import { InsightUploads } from './insights-uploads.mjs';

export function maskedApiKey(value){const key=String(value||'');return !key?'':key.length<12?'••••••••':(key.length>=16?key.slice(0,3):'')+'••••••••'+key.slice(-4);}

export function desktopModelSelection(text){
  // Cordis patches are arrays and may carry !!js scalar expressions. Treat
  // those as inert text; no expression in a user's profile is evaluated here.
  const schema=yaml.DEFAULT_SCHEMA.extend([new yaml.Type('tag:yaml.org,2002:js',{kind:'scalar',construct:value=>String(value)})]);
  const doc=yaml.load(text.replace(/^\uFEFF/,''),{schema});
  const visit=rows=>{for(const row of Array.isArray(rows)?rows:[]){if(row.id==='agent-default-model'&&row.config?.provider&&row.config?.model)return row.config;const nested=visit(row.insert);if(nested)return nested;}return null;};
  const c=visit(doc),valid=s=>typeof s==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(s);
  if(!c||!valid(c.provider)||!valid(c.model))throw new Error('DSH 桌面尚无可直接读取的模型选择。');
  return {dshProvider:c.provider,dshModel:c.model,...(typeof c.reasoningEffort==='string'&&/^[A-Za-z0-9_-]{1,30}$/.test(c.reasoningEffort)?{dshReasoningEffort:c.reasoningEffort}:{})};
}

// Paths are relative to server/: apps/control-center/server -> repository root.
const terminal=new Set(['completed','failed','cancelled','interrupted']);
const cleanError=error=>String(error?.message||error||'操作失败').replace(/(?:Bearer\s+|(?:api[_-]?key|token|password)[=: ]+)[^\s,]+/gi,'[凭据已隐藏]').slice(0,500);
export class InsightManager {
  constructor(layout,integrations,{demo=false,stateRoot,roots,workerFactory}={}){
    this.layout=layout;this.integrations=integrations;this.demo=demo;this.stateRoot=stateRoot;this.overrideRoots=roots;this.workerFactory=workerFactory;
    this.jobs=new Map();this.jobWrites=new Map();this.active=null;this.queue=[];this.stopping=false;this.saving=Promise.resolve();this.autoBusy=false;
    this.ready=this.initialize();
  }
  async initialize(){
    this.stateRoot ||= this.demo?await fs.mkdtemp(path.join(os.tmpdir(),'studio-insights-demo-')):path.join(this.layout.studioRoot,'.local/chat-insights');
    await fs.mkdir(path.join(this.stateRoot,'jobs'),{recursive:true});this.dbFile=path.join(this.stateRoot,'insights.sqlite');this.store=new InsightStore(this.dbFile);
    this.roots=this.overrideRoots||[path.join(this.layout.wechatRoot,'data/exports'),path.join(this.layout.qceRoot,'exports'),path.join(this.layout.qceRoot,'scheduled-exports'),path.join(this.layout.qqRoot,'chat-exports/raw'),path.join(this.layout.studioRoot,'data/exports')];
    this.settings={provider:{mode:'dsh',baseUrl:'',model:'',apiKey:'',timeoutSeconds:240,cacheTag:'initial'},rules:[],receipts:{}};
    try{this.settings=json(await fs.readFile(path.join(this.stateRoot,'settings.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw new Error('分析设置无法读取，请检查本机设置文件。');}
    for(const name of (await fs.readdir(path.join(this.stateRoot,'jobs'))).filter(n=>/^[a-f0-9-]{36}\.json$/.test(n))){
      const job=json(await fs.readFile(path.join(this.stateRoot,'jobs',name),'utf8'));if(!terminal.has(job.status)){job.status='interrupted';job.message='控制台上次退出时任务尚未完成，可重试并复用已校验批次。';}this.jobs.set(job.id,job);
    }
    if(this.demo){
      const source=path.join(this.stateRoot,'example.json');this.roots=[this.stateRoot];
      const base=Date.parse('2026-10-01T09:00:00+08:00')/1000,messages=[];
      const add=(sender,text,days,minutes,type=0)=>messages.push({sender,authorKind:'human',content:text,timestamp:base+days*86400+minutes*60,type,platformMessageId:'example-'+(messages.length+1)});
      add('me','早上好',0,0);add('friend','早！今天准备去哪里？',0,2);add('me','今天去公园看到了特别好看的猫，还拍了照片',0,3);add('friend','是什么花色？给我看看',0,4);
      add('me','你上次说的面试怎么样了？',1,0);add('friend','今天面试过了，特别开心，晚上想吃顿好的',1,5);add('me','好耶！下周一起吃饭庆祝吧',1,7);add('friend','好啊，周五可以',1,9);
      add('friend','今天做了一个新菜，想跟你分享一下',3,20);add('friend',null,3,21,1);add('me','看起来不错，怎么做的？',3,25);
      add('me','这周项目有点累，心情也不太好',5,0);add('friend','听起来很辛苦，你想说说哪件事吗？我可以帮你看看',5,5);add('me','谢谢你听我说，已经好一点了',5,7);
      add('friend','你昨天的项目顺利吗？',6,0);add('me','好耶，解决了，多亏昨天聊了聊',6,2);
      const doc={chatlab:{version:'0.0.2'},meta:{platform:'qq',type:'private',name:'合成示例好友',ownerId:'me'},members:[{platformId:'me',accountName:'我的账号'},{platformId:'friend',accountName:'示例好友'}],messages};
      await fs.writeFile(source,JSON.stringify(doc));const {loadExport}=await import('../../../packages/chat-insights/importers.mjs');const data=await loadExport(source,this.roots,{selfId:'me',peerId:'friend'});
      data.header.account='10000001';data.header.peerUin='10000002';
      const other=structuredClone(data);
      Object.assign(other.header,{platform:'wechat',account:'wx_example',selfId:'wx_example',peerId:'wx_friend',peerUin:undefined});
      other.participants=[{id:'wx_example'},{id:'wx_friend'}];
      other.rows=other.rows.slice(0,8).map(m=>({...m,actorId:m.actor==='self'?'wx_example':'wx_friend'}));
      const otherId=this.store.importData(other,{selfName:'演示微信',peerName:'示例好友（微信）'}).datasetId;
      this.store.db.prepare('UPDATE datasets SET updated=? WHERE id=?').run('2026-10-01T00:00:00.000Z',otherId);
      // A longer isolated fixture exercises the holdout and multi-contact baseline.
      const sample={chatlab:{version:'0.0.2'},meta:{platform:'qq',type:'private',name:'课程伙伴',ownerId:'me'},
        members:[{platformId:'me',accountName:'我的账号'},{platformId:'partner',accountName:'课程伙伴'}],messages:[]};
      for(let i=0;i<45;i++){
        const t=base-50*86400+i*86400+[0,3,5,7,9,10,11][i%7]*3600;
        const first=i%3!==1;
        const conversation=first?[['me','这周的小组作业有进展吗？'],['partner','好啦，刚改完'],['me','好耶！'],['me','我一会儿看看']]:
          [['partner','今天有空吗？'],['me','下午有空呀'],['me','怎么了？'],['partner','想约个时间讨论一下']];
        conversation.forEach(([sender,content],j)=>sample.messages.push({sender,content,authorKind:'human',
          timestamp:t+[0,46+13*(i%5),160,163+(i%4)][j],type:j===2&&i%6===0?5:j===0&&i%5===0?1:0,platformMessageId:'p-'+i+'-'+j}));
      }
      const exampleFile=path.join(this.stateRoot,'behavior-example.json');
      await fs.writeFile(exampleFile,JSON.stringify(sample));
      const longer=await loadExport(exampleFile,this.roots,{selfId:'me',peerId:'partner'});
      longer.header.account='10000001';longer.header.peerUin='10000003';
      const longerId=this.store.importData(longer,{selfName:'我的账号',peerName:'课程伙伴（行为演示）'}).datasetId;
      this.store.db.prepare('UPDATE datasets SET updated=? WHERE id=?').run('2026-10-02T00:00:00.000Z',longerId);
      const imported=this.store.importData(data,{selfName:'我的账号',peerName:'示例好友'});this.demoDataset=imported.datasetId;
    }
    this.uploads=new InsightUploads(path.join(this.stateRoot,'uploads'));await this.uploads.ready;this.roots=[...this.roots,this.uploads.root];
    this.timer=setInterval(()=>void this.syncExports().catch(error=>{this.autoNotice=cleanError(error);}),6000);this.timer.unref();
  }
  publicSettings(){const {apiKey,...provider}=this.settings.provider;return {provider:{...provider,hasApiKey:Boolean(apiKey),apiKeyMasked:maskedApiKey(apiKey)},paused:Boolean(this.settings.paused),rules:this.settings.rules,receipts:Object.values(this.settings.receipts||{}).slice(-20),revision:hash(this.settings),demo:this.demo};}
  async control(enabled){await this.ready;if(typeof enabled!=='boolean')throw new Error('分析启停状态无效。');this.settings.paused=!enabled;await this.persistSettings();if(!enabled){for(const j of [...this.jobs.values()])if(!terminal.has(j.status))await this.cancel(j.id);}return this.publicSettings();}
  async persistSettings(){const content=JSON.stringify(this.settings,null,2);const next=this.saving.catch(()=>{}).then(async()=>{const target=path.join(this.stateRoot,'settings.json'),temp=target+'.'+crypto.randomUUID()+'.tmp';await fs.writeFile(temp,content,{mode:0o600});await fs.rename(temp,target);});this.saving=next;await next;}
  async saveSettings(body){
    await this.ready;if(body.revision!==hash(this.settings))throw Object.assign(new Error('分析设置已变化，请重新读取后保存。'),{status:409});
    const next=structuredClone(this.settings);
    if(body.provider){const candidate={...next.provider,...body.provider};if(!body.provider.apiKey)candidate.apiKey=body.clearApiKey?'':next.provider.apiKey;delete candidate.hasApiKey;next.provider={...validateProvider(candidate),cacheTag:String(candidate.cacheTag||'initial').slice(0,100)};}
    if(body.rule){
      const d=this.store.dataset(body.rule.datasetId),old=next.rules.find(r=>r.datasetId===d.id),enabled=body.rule.enabled===true;
      if(enabled&&(!d.meta.boundExport||!d.meta.exportAccount||!d.meta.exportContact))throw new Error('该来源没有明确的导出账号/会话绑定，请先从已完成的导出任务导入一次，相同消息不会重复累计。');
      const rule={datasetId:d.id,channel:d.meta.platform,account:String(d.meta.exportAccount),contactId:String(d.meta.exportContact),selfId:d.meta.selfId,peerId:d.meta.peerId,selfName:d.meta.selfName,peerName:d.meta.peerName,enabled,semantic:body.rule.semantic===true,since:old?.enabled?old.since:new Date().toISOString()};
      if(!['qq','wechat'].includes(rule.channel))throw new Error('自动导入目前只绑定 QQ 或微信导出。');next.rules=next.rules.filter(r=>r.datasetId!==d.id);next.rules.push(rule);
    }
    this.settings=next;await this.persistSettings();return this.publicSettings();
  }
  async effectiveProvider(forceDsh=false){
    const source=this.settings.provider;
    // Never silently route personal chat to an API configured for other reports.
    const provider=forceDsh ? {mode:'dsh',timeoutSeconds:source.timeoutSeconds,batchChars:source.batchChars,batchMessages:source.batchMessages,cacheTag:source.cacheTag} : {...source};
    if(provider.mode!=='dsh'||this.demo)return provider;
    try{
      const text=await fs.readFile(path.join(process.env.DSH_HOME||path.join(os.homedir(),'.dsh'),'profiles/desktop/cordis.patch.yml'),'utf8');
      Object.assign(provider,desktopModelSelection(text));
    }catch{throw new Error('无法读取 DSH 桌面的模型选择，请确认 DSH_HOME 和桌面模型设置，或选择兼容 API。');}
    if(!provider.dshProvider||!provider.dshModel)throw new Error('DSH 桌面尚无明确模型选择，请在 DSH 选好模型后重试。');
    return provider;
  }
  async status(){await this.ready;return {datasets:this.store.list(),relations,jobs:[...this.jobs.values()].slice(-50).reverse().map(j=>this.publicJob(j)),settings:this.publicSettings(),roots:this.roots,demo:this.demo,demoDataset:this.demoDataset,autoNotice:this.autoNotice||''};}
  publicJob(job){const {request,...value}=job;return ['persona','behavior'].includes(job.action)?{...value,datasetId:request.datasetId}:value;}
  async saveJob(job){const value=JSON.stringify(job),file=path.join(this.stateRoot,'jobs',job.id+'.json');const task=(this.jobWrites.get(job.id)||Promise.resolve()).catch(()=>{}).then(async()=>{const temp=file+'.'+crypto.randomUUID()+'.tmp';await fs.writeFile(temp,value,{mode:0o600});await fs.rename(temp,file);});this.jobWrites.set(job.id,task);return task;}
  async sources(){
    await this.ready;const files=[],warnings=[];let visited=0;
    const walk=async(dir,depth)=>{if(depth>7||files.length>=500||visited>6000)return;let entries;try{entries=await fs.readdir(dir,{withFileTypes:true});}catch{return;}
      for(const entry of entries){visited++;if(entry.isSymbolicLink())continue;const full=path.join(dir,entry.name);if(entry.isDirectory()){if(!/^(media|images|voices|files|videos|analysis|cache)$/i.test(entry.name))await walk(full,depth+1);}
        else if(/\.json$/i.test(entry.name)&&!/^all_chats_index\.json$/i.test(entry.name)||/\.zip$/i.test(entry.name))files.push({path:full,name:entry.name,root:dir});if(files.length>=500)break;}
    };
    if(this.demo)files.push({path:path.join(this.stateRoot,'example.json'),name:'合成示例聊天',root:this.stateRoot});
    else for(const root of this.roots)if(root!==this.uploads.root)await walk(root,0);files.push(...await this.uploads.sources());
    let exportJobs=[];if(!this.demo)try{exportJobs=(await this.integrations.exports.list()).jobs.filter(j=>j.status==='completed').map(j=>({id:j.id,channel:j.channel,contactName:j.contactName,format:j.format,createdAt:j.createdAt}));}catch{warnings.push('导出任务列表暂不可读，仍可选择本机文件。');}
    return {files,exportJobs,warnings,truncated:files.length>=500||visited>6000};
  }
  async resolveSource(body){
    if(body.exportJobId){const jobs=(await this.integrations.exports.list()).jobs,job=jobs.find(j=>j.id===body.exportJobId);if(job?.status!=='completed')throw new Error('只能分析已完成的导出任务。');
      const source=job.result?.json||job.result?.filePath||job.outputDir;if(!source)throw new Error('该导出没有可用文件。');
      return {...body,source:await within(source,this.roots),exportAccount:job.account,exportContact:job.contactId};
    }
    if(typeof body.source!=='string'||body.source.length>1000)throw new Error('请选择一个完整的结构化聊天导出。');return {...body,source:await within(body.source,this.roots)};
  }
  async create(action,body={}){
    await this.ready;if(this.stopping||this.settings.paused)throw new Error('分析模块已暂停，请先点击“启用分析”或运行启动脚本。');if(this.queue.length>=20)throw new Error('等待中的分析任务过多，请先完成或取消。');
    if(!['preview','import','analyze','report','question','test','persona','behavior'].includes(action))throw new Error('分析操作无效。');
    let request={};
    if(['preview','import'].includes(action)){
      request=await this.resolveSource(body);for(const key of ['selfId','peerId','selfName','peerName'])if(body[key]!==undefined&&(typeof body[key]!=='string'||body[key].length>200))throw new Error('身份字段无效。');
      request=Object.fromEntries(['source','exportJobId','selfId','peerId','selfName','peerName','exportAccount','exportContact'].filter(k=>request[k]!==undefined).map(k=>[k,request[k]]));request.analyzeAfterImport=action==='import'&&body.analyzeAfterImport===true;
      if(action==='import' && body.relation!==undefined)request.relation=validateRelation(body.relation);
    }
    if(action==='behavior'){
      request=trainingRequest(this.store,body);
      if([...this.jobs.values()].some(j=>j.action==='behavior'&&j.request.datasetId===request.datasetId&&!terminal.has(j.status)))
        throw new Error('该联系人已有学习任务。');
    }
    if(action==='persona'){
      request=personaRequest(this.store,body);
      if([...this.jobs.values()].some(j=>j.action==='persona' && j.request?.datasetId===request.datasetId && !terminal.has(j.status)))
        throw new Error('该联系人的提取任务尚未完成。');
    }
    if(action==='analyze'){this.store.dataset(body.datasetId);request={datasetId:body.datasetId,scope:validateScope(body.scope||{}),includeReport:body.includeReport!==false};}
    if(action==='report'){this.store.analysis(body.analysisId);request={analysisId:body.analysisId};}
    if(action==='question'){this.store.analysis(body.analysisId);if(typeof body.question!=='string'||!body.question.trim()||body.question.length>1500)throw new Error('问题需为 1–1500 字。');request={analysisId:body.analysisId,question:body.question};}
    const job={id:crypto.randomUUID(),action,request,status:'queued',message:'已加入本机分析队列',createdAt:new Date().toISOString(),progress:0};this.jobs.set(job.id,job);await this.saveJob(job);this.queue.push(job);void this.pump();return this.publicJob(job);
  }
  async pump(){
    if(this.active||this.stopping)return;const job=this.queue.shift();if(!job)return;this.active={job,cancelBuffer:new SharedArrayBuffer(4),childPid:null};
    job.status='running';job.startedAt=new Date().toISOString();job.message='正在处理';await this.saveJob(job);
    const workDir=path.join(this.stateRoot,'work',job.id);
    try{
      const provider=['analyze','report','question','test','persona'].includes(job.action)?await this.effectiveProvider(job.action==='persona'):{...this.settings.provider};
      const worker=new Worker(new URL('../../../packages/chat-insights/worker.mjs',import.meta.url),{workerData:{action:job.action,request:job.request,roots:this.roots,dbFile:this.dbFile,provider,layout:{dshRoot:this.layout.dshRoot,node:this.layout.node},workDir,cancelBuffer:this.active.cancelBuffer,demo:this.demo}});this.active.worker=worker;
      let lastWrite=Promise.resolve(),error;
      await new Promise((resolve,reject)=>{
        worker.on('message',event=>{
          if(event.type==='child')this.active.childPid=event.pid;
          if(event.type==='progress'){job.message=event.message;job.progress=event.progress??job.progress;if(event.analysisId)job.analysisId=event.analysisId;}
          if(event.type==='result'){job.result=event.result;job.status='completed';job.progress=100;job.message=job.action==='behavior'?`学习了 ${event.result.messages} 条本人发言，新增 ${event.result.added} 项候选` :job.action==='persona'?`本次分析 ${event.result.processed} 条，新增 ${event.result.added} 项候选`:'处理完成';}
          if(event.type==='error'){job.status=event.cancelled?'cancelled':'failed';job.message=cleanError(event.error);error=job.message;}
          if(event.type!=='child')lastWrite=lastWrite.then(()=>this.saveJob(job));
        });worker.once('error',reject);worker.once('exit',async code=>{try{await lastWrite;if(code&&job.status!=='cancelled')reject(new Error('分析进程异常退出，已完成批次保留。'));else resolve();}catch(error){reject(error);}});
      });
      if(!terminal.has(job.status)){job.status='failed';job.message=error||'分析未返回完整结果。';}
    }catch(error){job.status=job.cancelRequested?'cancelled':'failed';job.message=cleanError(error);}
    finally{
      if(this.active?.childPid)try{process.kill(this.active.childPid);}catch{}
      job.finishedAt=new Date().toISOString();this.active=null;
      if(job.status==='completed'&&job.action==='import'&&job.result.added){
        const datasetId=job.result.datasetId,setting=behaviorSettings(this.store.db,datasetId);
        if(setting.config.auto) {
          try{job.result.behaviorJobId=(await this.create('behavior',{datasetId,config:setting.config,settingsRevision:setting.revision})).id;}
          catch(error){job.message='已导入，行为学习未启动，'+cleanError(error);}
        }
      }
      if(job.status==='completed'&&job.action==='import'&&job.request.analyzeAfterImport){
        try{const next=await this.create('analyze',{datasetId:job.result.datasetId});job.result.analysisJobId=next.id;}
        catch(error){job.message='导入完成，后续分析未启动：'+cleanError(error);}
      }
      await this.saveJob(job);if(!this.stopping)void this.pump();
    }
  }
  async cancel(id){await this.ready;const job=this.jobs.get(id);if(!job||terminal.has(job.status))throw new Error('该任务不存在或已结束。');job.cancelRequested=true;
    if(this.active?.job.id===id){job.status='cancelling';job.message='正在取消并等待本分析进程结束';Atomics.store(new Int32Array(this.active.cancelBuffer),0,1);this.active.worker?.postMessage('cancel');}
    else{this.queue=this.queue.filter(j=>j.id!==id);job.status='cancelled';job.message='已取消排队任务';}await this.saveJob(job);return this.publicJob(job);}
  async retry(id){await this.ready;const job=this.jobs.get(id);if(!job||!['failed','cancelled','interrupted'].includes(job.status))throw new Error('只有失败、取消或中断的任务可重试。');return this.create(job.action,job.request);}
  async syncExports(){
    await this.ready;if(this.stopping||this.settings.paused||this.demo||this.autoBusy||!this.settings.rules.some(r=>r.enabled))return;this.autoBusy=true;
    try{const jobs=(await this.integrations.exports.list()).jobs;this.autoNotice='';
      for(const job of jobs){if(job.status!=='completed'||this.settings.receipts?.[job.id])continue;
        const rule=this.settings.rules.find(r=>r.enabled&&r.channel===job.channel&&r.account===String(job.account)&&r.contactId===String(job.contactId)&&Date.parse(job.createdAt)>=Date.parse(r.since));if(!rule)continue;
        let receipt={exportJobId:job.id,datasetId:rule.datasetId,status:'queued',at:new Date().toISOString()};
        try{const task=await this.create('import',{exportJobId:job.id,selfId:rule.selfId,peerId:rule.peerId,selfName:rule.selfName,peerName:rule.peerName});receipt.jobId=task.id;receipt.semantic=rule.semantic;}
        catch(error){receipt.status='failed';receipt.error=cleanError(error);}this.settings.receipts[job.id]=receipt;await this.persistSettings();
      }
      for(const receipt of Object.values(this.settings.receipts||{})){const task=this.jobs.get(receipt.jobId);if(receipt.status!=='queued'||!task||!terminal.has(task.status))continue;
        receipt.status=task.status;
        if(task.status==='completed'&&receipt.semantic){const next=await this.create('analyze',{datasetId:task.result.datasetId});receipt.analysisJobId=next.id;}
        if(task.status!=='completed')receipt.error=task.message;await this.persistSettings();
      }
    }finally{this.autoBusy=false;}
  }
  async close(){await this.ready;this.stopping=true;clearInterval(this.timer);for(const job of [...this.queue])await this.cancel(job.id);if(this.active&&!terminal.has(this.active.job.status))await this.cancel(this.active.job.id);
    const until=Date.now()+12000;while(this.active&&Date.now()<until)await new Promise(r=>setTimeout(r,40));
    if(this.active){if(this.active.childPid)try{process.kill(this.active.childPid);}catch{}await this.active.worker?.terminate();}
    await this.saving;await Promise.all(this.jobWrites.values());this.store.close();
  }
}
