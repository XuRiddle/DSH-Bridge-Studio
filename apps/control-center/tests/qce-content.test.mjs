import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { hash, loadExport } from '../../../packages/chat-insights/importers.mjs';
import { InsightStore } from '../../../packages/chat-insights/store.mjs';
import { extractPersona } from '../../../packages/chat-insights/persona-extract.mjs';
import { exampleChoices } from '../../../packages/chat-insights/persona.mjs';

const chatInfo={type:'private',selfUid:'owner',peerUid:'peer',selfUin:'100001',peerUin:'100002'};
const text=value=>({type:'text',data:{text:value}});
const image={type:'image',data:{text:'image metadata'}};
const face={type:'face',data:{text:'emoji metadata'}};
const reply={type:'reply',data:{text:'quoted text',elements:[text('quoted text')]}};
const row=(content,extra={})=>({sender:{uid:'owner'},type:'text',content,...extra});

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio-qce-shape-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const read=async (list,chunked=false)=>{
    const messages=list.map((item,i)=>({id:String(i+1),timestamp:1760000000+i,...item}));
    const file=path.join(root,chunked?'manifest.json':'qce.json');
    const doc={chatInfo,statistics:{totalMessages:list.length}};
    if(chunked) {
      const chunk=messages.map(m=>JSON.stringify(m)).join('\n')+'\n';
      await fs.writeFile(path.join(root,'rows.jsonl'),chunk);
      doc.chunked={chunks:[{relativePath:'rows.jsonl',count:list.length,sha256:hash(chunk)}]};
    } else doc.messages=messages;
    await fs.writeFile(file,JSON.stringify(doc));
    return loadExport(file,[root]);
  };
  return {read,root};
}

test('QCE preserves the original text elements rather than the rendered preview in JSON and manifest exports',async t=>{
  const {read}=await fixture(t);
  const source=[
    row({text:'display summary',html:'<b>display</b>',elements:[text(' 好耶！\n'),text('第二句  ')]},{authorKind:'human'}),
    row({text:'仅有纯文本',elements:[]},{sender:{uid:'peer'}}),
    row({text:'文字回退',elements:[{type:'text',data:{}}]}),
    row({elements:[{type:'text',text:{content:'旧'}},{type:'text',content:'格式'},{type:'text',text:'。'}]}),
    row('原字符串',{is_ai:true}),
    row({}, {elements:[text('顶层元素')]}),
    row({html:'<b>HTML 降级不可用</b>'}),
    row('早期混合内容',{type:'mixed'}),
  ];
  const whole=await read(source),chunked=await read(source,true);
  assert.deepEqual(whole.rows.map(m=>m.text),[' 好耶！\n第二句  ','仅有纯文本','文字回退','旧格式。','原字符串','顶层元素','','早期混合内容']);
  assert.deepEqual(chunked.rows.map(m=>m.fingerprint),whole.rows.map(m=>m.fingerprint));
  assert.equal(chunked.rows[0].authorKind,'human');
  assert.equal(chunked.rows[1].authorKind,'unknown');
  assert.equal(chunked.rows[1].actor,'peer');
  assert.equal(chunked.rows[4].authorKind,'ai');
  assert.equal(chunked.rows[1].source.row,2);
  assert.equal(chunked.header.peerUin,'100002');
});

test('QCE separates media, captions and replies even when the outer message type is text',async t=>{
  const {read}=await fixture(t);
  const source=[
    row({text:'[图片]',elements:[image]}),
    row({text:'[表情]',elements:[face]}),
    row({text:'[图片]看这里',elements:[image,text('看这里')]}),
    row({text:'好[表情]',elements:[text('好'),face]}),
    row({text:'quoted text 回应',elements:[reply,text('回应')]},{type:'reply'}),
    row({text:'quoted text',elements:[reply]}),
    row({text:'quoted text'},{type:'reply'}),
    row({text:'media',elements:[{type:'forward',data:{text:'forwarded text'}}]}),
    row({text:'[语音]'}),
    row({text:'已撤回',elements:[text('已撤回')]},{recalled:true}),
    row({text:'系统',elements:[text('系统')]},{system:true}),
  ];
  const {rows}=await read(source,true);
  assert.deepEqual(rows.map(m=>[m.type,m.text]),[
    ['image',''],['emoji',''],['mixed','看这里'],['mixed','好'],['reply','回应'],['reply',''],
    ['reply',''],['other',''],['audio',''],['text',''],['text','']
  ]);
});

test('QCE refuses all-empty ordinary text without blocking media-only or fully recalled exports',async t=>{
  const {read}=await fixture(t);
  for(const chunked of [true,false]) {
    await assert.rejects(read([row({html:'<p>preview</p>'}),row({text:'  '}),row({elements:[image]})],chunked),/普通文本正文全部为空/);
    assert.equal((await read([row({elements:[image]}),row('',{recalled:true})],chunked)).rows.length,2);
  }
});

test('QCE streams preserve the first multi-buffer line and never echo private text on JSON errors',async t=>{
  const {read,root}=await fixture(t);
  const first='跨分片缓冲区的中文'.repeat(8000);
  const data=await read([row({elements:[text(first)]}),row('尾行')],true);
  assert.equal(data.rows[0].text,first);
  assert.equal(data.rows[1].text,'尾行');
  assert.equal(data.sources[1].rows,2);
  await fs.writeFile(path.join(root,'rows.jsonl'),'{"text":"synthetic-private-marker"\n');
  await assert.rejects(loadExport(path.join(root,'manifest.json'),[root]),
    e=>/第 1 条记录的 JSON 无效/.test(e.message)&&!e.message.includes('synthetic-private-marker'));
});

test('the imported source supplies only eligible sender text for persona extraction and example selection',async t=>{
  const {read,root}=await fixture(t);
  const data=await read([
    row({text:'display',elements:[text('原始语气！')]}),
    row({text:'仅文字'},{sender:{uid:'peer'}}),
    row({text:'[表情]',elements:[face]}),
    row({text:'[图片]图注',elements:[image,text('图注')]}),
    row({elements:[reply,text('只在报告中保留')]},{type:'reply'}),
    row({elements:[text('明确代发')]},{authorKind:'ai'}),
    row({elements:[text('系统')]},{system:true}),
    row({elements:[text('已撤回')]},{recalled:true}),
  ],true);
  const store=new InsightStore(path.join(root,'db.sqlite'));
  try {
    const {datasetId}=store.importData(data);
    assert.deepEqual(exampleChoices(store,datasetId).items.map(item=>item.text),['原始语气！']);
    const inputs=[];
    const result=await extractPersona(store,{datasetId},{provider:{dshProvider:'fixture',dshModel:'fixture'},model:async prompt=>{
      const {messages}=JSON.parse(prompt.split('\nDATA_JSON\n').at(-1));
      inputs.push(...messages.map(m=>[m.actor,m.text]));
      return '{"items":[]}';
    }});
    assert.equal(result.processed,2);
    assert.deepEqual(inputs,[['self','原始语气！'],['peer','仅文字']]);
  } finally {store.close();}
});
