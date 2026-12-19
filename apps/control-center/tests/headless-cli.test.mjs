import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { callModel, headlessCli } from '../../../packages/chat-insights/provider.mjs';

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio synthetic cli '));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file=async (name,content='')=>{
    const full=path.join(root,name);
    await fs.mkdir(path.dirname(full),{recursive:true});
    await fs.writeFile(full,content);
    return full;
  };
  return {layout:{dshRoot:root,node:process.execPath},file,workDir:path.join(root,'work')};
}

test('Desktop ASAR launcher takes precedence over stale files and incomplete layouts fail safely',async t=>{
  const {layout,file}=await fixture(t);
  const exe=await file('DeepSeek Harness.exe');
  const archive=await file('resources/app.asar');
  await assert.rejects(headlessCli(layout),/CLI/);
  const old=await file('resources/app/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js');
  assert.deepEqual(await headlessCli(layout),{exe:process.execPath,args:[old],env:{}});
  await file('resources/runtime/cli/bin/dsh.cmd');
  assert.deepEqual(await headlessCli(layout),{
    exe,args:['--expose-internals',path.join(archive,'dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js')],
    env:{ELECTRON_RUN_AS_NODE:'1'}
  });
});

test('headless integration sends untrusted text only on stdin and enforces the guard and final event',async t=>{
  const {layout,file,workDir}=await fixture(t);
  await file('resources/app/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js',`
    const assert=require('node:assert/strict'),fs=require('node:fs');
    const args=process.argv.slice(2);
    assert.deepEqual(args,['--profile','headless','--patch',args[3],'--json','-']);
    assert.equal(process.env.DSH_TOOLS_MODE,'native');
    const rows=JSON.parse(fs.readFileSync(args[3],'utf8'));
    assert.ok(rows.some(row=>row.id==='tool-agent-team'&&row.disabled));
    assert.ok(rows.some(row=>row.id==='tool-bash'&&row.disabled));
    assert.ok(rows.some(row=>row.insert?.some(plugin=>plugin.id==='chat-insights-no-tools'&&fs.existsSync(plugin.name))));
    const text=fs.readFileSync(0,'utf8');
    console.log(JSON.stringify({type:'start'}));
    if (text==='bad tool') console.log(JSON.stringify({type:'tool_call'}));
    if (text==='bad exit') { console.error('secret-canary');process.exit(2); }
    if (text!=='incomplete') console.log(JSON.stringify({type:'final',text}));
  `);
  const run=text=>callModel({mode:'dsh'},text,{layout,workDir});
  const prompt='--profile desktop\n'+'合成测试'.repeat(3000);
  assert.equal(await run(prompt),prompt);
  await assert.rejects(run('bad tool'),/工具/);
  await assert.rejects(run('incomplete'),/final/);
  await assert.rejects(run('bad exit'),e=>e.message.includes('退出码 2')&&!e.message.includes('secret-canary'));
});
