import { validateScope } from '../../../packages/chat-insights/metrics.mjs';
import { htmlReport, markdownReport, toChatLab } from '../../../packages/chat-insights/report.mjs';

export async function routeInsights({request,response,url,body,insights,send,headers}){
  if(!url.pathname.startsWith('/api/insights/'))return false;
  await insights.ready;const route=url.pathname.slice('/api/insights/'.length),method=request.method;
  if(route==='status'&&method==='GET'){send(200,await insights.status());return true;}
  if(route==='sources'&&method==='GET'){send(200,await insights.sources());return true;}
  if(route==='settings'){
    if(method==='GET'){send(200,insights.publicSettings());return true;}
    if(method==='PUT'){send(200,await insights.saveSettings(body));return true;}
  }
  if(route==='jobs'&&method==='POST'){send(202,await insights.create(body.action,body));return true;}
  if(route==='uploads'&&method==='POST'){send(201,await insights.uploads.create());return true;}
  if(route==='control'&&method==='POST'){send(200,await insights.control(body.enabled));return true;}
  let match;
  if((match=/^uploads\/([a-f0-9-]{36})\/(complete|cancel)$/.exec(route))&&method==='POST'){send(200,await insights.uploads[match[2]](match[1]));return true;}
  if((match=/^jobs\/([a-f0-9-]{36})\/(cancel|retry)$/.exec(route))&&method==='POST'){send(200,await insights[match[2]](match[1]));return true;}
  if((match=/^datasets\/([a-f0-9]{32})(?:\/(messages|chatlab))?$/.exec(route))&&method==='GET'){
    const scope=Object.fromEntries(['start','end','gapMinutes','turnSeconds','followupMinutes'].filter(k=>url.searchParams.has(k)).map(k=>[k,url.searchParams.get(k)]));
    if(!match[2])send(200,insights.store.overview(match[1],scope));
    else{
      const messages=insights.store.messages(match[1],validateScope(scope));
      if(match[2]==='chatlab'){
        response.writeHead(200,{...headers,'content-type':'application/json; charset=utf-8','content-disposition':'attachment; filename="chatlab-export.json"'});response.end(JSON.stringify(toChatLab(insights.store.dataset(match[1]),messages)));
      }else{const query=String(url.searchParams.get('q')||'').slice(0,200),offset=Math.max(0,Number(url.searchParams.get('offset'))||0),filtered=query?messages.filter(m=>m.text.includes(query)||m.id===query):messages;send(200,{messages:filtered.slice(offset,offset+80),total:filtered.length,offset});}
    }return true;
  }
  if((match=/^reports\/([a-f0-9]{32})(?:\/(download|events|citations)(?:\/([a-f0-9]{32}))?)?$/.exec(route))){
    const id=match[1];
    if(!match[2]&&method==='GET'){send(200,insights.store.report(id));return true;}
    if(match[2]==='citations'&&method==='GET'){
      const report=insights.store.report(id),raw=String(url.searchParams.get('ids')||'[]'),ids=raw.startsWith('[')?JSON.parse(raw):raw.split(',').filter(Boolean);if(!Array.isArray(ids)||!ids.length||ids.length>30||ids.some(x=>typeof x!=='string'||x.length>400))throw new Error('引用ID无效。');
      const messages=insights.store.messages(report.dataset.id,validateScope(report.analysis.scope),report.analysis.version),index=new Map(messages.map((m,i)=>[m.id,i])),wanted=new Set();
      for(const key of ids){if(!index.has(key))throw Object.assign(new Error('引用不在报告范围内。'),{status:404});const i=index.get(key);for(let n=Math.max(0,i-2);n<=Math.min(messages.length-1,i+2);n++)wanted.add(n);}
      send(200,{messages:[...wanted].sort((a,b)=>a-b).slice(0,100).map(i=>messages[i])});return true;
    }
    if(match[2]==='events'&&match[3]){
      if(method==='GET'){send(200,insights.store.evidence(id,match[3]));return true;}
      if(method==='PUT'){send(200,insights.store.review(id,match[3],body));return true;}
    }
    if(match[2]==='events'&&!match[3]&&method==='POST'){send(201,insights.store.addManual(id,body));return true;}
    if(match[2]==='download'&&method==='GET'){
      if(url.searchParams.get('format')==='json'){response.writeHead(200,{...headers,'content-type':'application/json; charset=utf-8','content-disposition':'attachment; filename="interaction-report.json"'});response.end(JSON.stringify(insights.store.report(id),null,2));return true;}
      const report=insights.store.report(id),messages=insights.store.messages(report.dataset.id,validateScope(report.analysis.scope),report.analysis.version),format=url.searchParams.get('format')==='html'?'html':'md';
      response.writeHead(200,{...headers,'content-type':format==='html'?'text/html; charset=utf-8':'text/markdown; charset=utf-8','content-disposition':`attachment; filename="interaction-report.${format}"`});response.end(format==='html'?htmlReport(report,messages):markdownReport(report,messages));return true;
    }
  }
  send(404,{error:'聊天分析接口不存在。'});return true;
}
