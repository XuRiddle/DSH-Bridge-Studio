import { parentPort, workerData } from 'node:worker_threads';
import path from 'node:path';
import { InsightStore } from './store.mjs';
import { loadExport } from './importers.mjs';
import { analyze, questionPrompt } from './pipeline.mjs';
import { callModel } from './provider.mjs';
import { parseModelJson } from './contract.mjs';
import { validateScope } from './metrics.mjs';
const abort=new AbortController(),flag=new Int32Array(workerData.cancelBuffer),check=()=>{if(Atomics.load(flag,0)){const error=new Error('分析已取消。');error.name='AbortError';throw error;}},send=data=>parentPort.postMessage(data);
parentPort.on('message',msg=>{if(msg==='cancel')abort.abort();});
let store;
try{
  const {action,request,roots,dbFile,provider,layout,workDir}=workerData;
  const model=async prompt=>{
    if(workerData.demo){
      if(action==='test')return '{"events":[]}';
      if(action==='question')return JSON.stringify({answer:'合成示例：可比较双方的主动联系、生活分享与回应。此回答为离线演示，不是模型对真实聊天的判断。',citations:[]});
      const data=JSON.parse(prompt.slice(prompt.lastIndexOf('\nDATA_JSON\n')+11)),events=[];
      for(const m of data.messages){
        let kind,spontaneity='na',relatedIds=[];
        if(/公园|面试过了|新菜|心情也不太好/.test(m.text)){kind='life_share';spontaneity=/面试过了|公园/.test(m.text)?'prompted':'spontaneous';}
        else if(/面试怎么样|项目顺利/.test(m.text))kind='care';
        else if(/给我看看|怎么做的|辛苦/.test(m.text)){kind='response';const all=[...data.context,...data.messages],at=all.findIndex(x=>x.id===m.id),prior=all.slice(0,at).reverse().find(x=>x.actor!==m.actor);if(prior)relatedIds=[prior.id];else continue;}
        else if(/一起吃饭/.test(m.text))kind='invitation';
        if(kind)events.push({kind,actor:m.actor,spontaneity,topic:'合成示例事件',messageIds:[m.id],relatedIds,reason:'离线演示规则产生，仅用于检查网页与证据校正流程。'});
      }return JSON.stringify({events});
    }
    return callModel(provider,prompt,{signal:abort.signal,layout,workDir,onChild:pid=>send({type:'child',pid})});
  };
  let result;
  if(action==='preview'||action==='import'){
    const data=await loadExport(request.source,roots,{...request,shouldCancel:()=>Boolean(Atomics.load(flag,0))},event=>{check();send({type:'progress',...event});});check();
    result=action==='preview'?{header:data.header,participants:data.participants,quality:data.quality,source:request.source,exportJobId:request.exportJobId}:((store=new InsightStore(dbFile)).importData(data,{...request,shouldCancel:()=>Boolean(Atomics.load(flag,0))}));
  }else if(action==='test'){
    const v=parseModelJson(await model('连接测试。只输出严格 JSON：{"events":[]}'));if(!Array.isArray(v.events))throw new Error('模型未遵守结构化输出协议。');result={connected:true,mode:provider.mode};
  }else{
    store=new InsightStore(dbFile);
    if(action==='analyze')result=await analyze(store,{...request,provider:workerData.demo?{...provider,mode:'api',model:'offline-synthetic-example',baseUrl:'http://127.0.0.1/demo'}:provider},{model,check,progress:event=>send({type:'progress',...event})});
    else if(action==='question'){
      const report=store.report(request.analysisId),messages=store.messages(report.dataset.id,validateScope(report.analysis.scope),report.analysis.version),built=questionPrompt(report,messages,request.question),value=parseModelJson(await model(built.prompt));
      if(typeof value.answer!=='string'||value.answer.length>18000||!Array.isArray(value.citations)||value.citations.some(id=>!built.allowedIds.has(id)))throw new Error('回答缺少有效证据或引用了范围外的原文。');
      result={analysisId:request.analysisId,answer:value.answer,citations:messages.filter(m=>value.citations.includes(m.id))};
    }else throw new Error('未知的分析操作。');
  }
  check();send({type:'result',result});
}catch(error){send({type:'error',cancelled:Atomics.load(flag,0)===1,error:error instanceof SyntaxError?'导出文件不是完整有效的 JSON，请检查是否仍在写入。':String(error.message||'分析失败').slice(0,500)});}
finally{store?.close();parentPort.close();}
