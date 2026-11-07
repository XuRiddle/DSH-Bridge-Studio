import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InsightStore } from '../packages/chat-insights/store.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),[command,id,eventId]=process.argv.slice(2);
let store;
try{
  if(!['list','overview','report','evidence','messages'].includes(command))throw new Error('用法：node scripts/chat-insights-cli.mjs list | overview DATASET_ID | report ANALYSIS_ID | evidence ANALYSIS_ID EVENT_ID | messages DATASET_ID');
  if(command!=='list'&&!/^[a-f0-9]{32}$/.test(id||''))throw new Error('请输入有效的分析对象/报告 ID。');
  if(command==='evidence'&&!/^[a-f0-9]{32}$/.test(eventId||''))throw new Error('请输入有效的事件 ID。');
  store=new InsightStore(path.join(root,'.local/chat-insights/insights.sqlite'),{readOnly:true});let result;
  if(command==='list')result=store.list().map(d=>({id:d.id,platform:d.meta.platform,selfName:d.meta.selfName,peerName:d.meta.peerName,messages:d.count}));
  if(command==='overview')result=store.overview(id);
  if(command==='report')result=store.report(id);
  if(command==='evidence')result=store.evidence(id,eventId);
  if(command==='messages')result=store.messages(id).slice(0,80);
  console.log(JSON.stringify(result,null,2));
}catch(error){console.error(error.code==='SQLITE_CANTOPEN'?'尚无本机分析库，请先通过控制台导入聊天。':String(error.message));process.exitCode=1;}
finally{store?.close();}
