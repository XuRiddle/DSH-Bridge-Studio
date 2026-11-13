export function demoCompletion(prompt,action){
  if(action==='test')return '{"events":[]}';
  if(action==='question')return JSON.stringify({answer:'合成示例：可比较双方的说话风格、连续发送段、主动话题与回应投入。此回答为离线演示，不是真实模型结论。',citations:[]});
  const data=JSON.parse(prompt.slice(prompt.lastIndexOf('\nDATA_JSON\n')+11));
  if(data.statistics&&data.behavior){const own=data.messages.find(m=>m.actor==='self'),peer=data.messages.find(m=>m.actor==='peer'),ids=[own?.id,peer?.id].filter(Boolean),claim=(text,evidenceIds=ids)=>({text,evidenceIds});
    return JSON.stringify({overview:claim('这是合成数据演示。可分别比较双方的主动联系、分享与回应。'),styles:{self:claim('这里展示本方表达方式的证据化解读，具体数值见脚本图表。',[own.id]),peer:claim('这里展示对方表达方式的证据化解读，需结合原文判断语气。',[peer.id]),comparison:claim('表达长短和回应内容需要结合上下文，简短回复不自动等于敷衍。')},sections:[{dimension:'response',...claim('可从连续发言条数与上下文承接两个角度观察回应；此处文字仅用于展示报告界面。')},{dimension:'plans',...claim('关键安排应以原文为准；提到的计划不等于现实已经完成。')}],caveats:['合成演示不调用真实模型。','语义类别是待复核的分析结果，不是对内心在意程度的测量。']});
  }
  const events=[],findings=[];
  for(const m of data.messages){
    if((data.topicCandidates||[]).includes(m.id)&&/换个话题/.test(m.text))events.push({kind:'new_topic',actor:m.actor,messageIds:[m.id],relatedIds:[],topic:'明确转场',reason:'合成演示中的明确转场线索。'});
    let kind,spontaneity='na',relatedIds=[];
    if(/公园|面试过了|新菜|心情也不太好/.test(m.text)){kind='life_share';spontaneity=/面试过了|公园/.test(m.text)?'prompted':'spontaneous';}
    else if(/面试怎么样|项目顺利/.test(m.text))kind='care';
    else if(/给我看看|怎么做的|辛苦/.test(m.text)){kind='response';const all=[...data.context,...data.messages],at=all.findIndex(x=>x.id===m.id),prior=all.slice(0,at).reverse().find(x=>x.actor!==m.actor);if(prior)relatedIds=[prior.id];else continue;}
    else if(/一起吃饭/.test(m.text))kind='invitation';
    if(kind)events.push({kind,actor:m.actor,spontaneity,topic:'合成示例事件',messageIds:[m.id],relatedIds,reason:'离线演示规则产生，用于检查图表与校正流程。',...(kind==='response'?{replyQuality:'engaged',responsePatterns:[/辛苦/.test(m.text)?'emotional_support':'followup_question'],answeredIds:[]}:{} )});
    if(/一起吃饭/.test(m.text))findings.push({kind:'plan',actor:m.actor,title:'一起吃饭的安排',detail:'原文提出共同活动，是否已经实际发生仍需其他证据。',evidenceIds:[m.id]});
  }
  for(const actor of ['self','peer']){const m=data.messages.find(m=>m.actor===actor&&m.text);if(m)findings.push({kind:'style',actor,title:'示例表达方式',detail:'这是用于展示证据化风格观察的合成线索。',evidenceIds:[m.id]});}
  return JSON.stringify({events,findings});
}
