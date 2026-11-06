import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mintInstanceAgentToken } from '../src/instance-routing.js';

test('one MCP process routes concurrent calls and sends to isolated bridge instances',async()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'qq-mcp-routing-'));
  const servers=[];const calls=[];let client;
  try {
    const make=async(id,key)=>{
      const token=mintInstanceAgentToken(id);
      const consoleToken='fixture-console-'+id;
      const server=http.createServer(async(req,res)=>{
        let raw='';for await(const chunk of req)raw+=chunk;
        const body=raw?JSON.parse(raw):{};
        const requested=new URL(req.url,'http://127.0.0.1').searchParams.get('key')||body.key;
        const valid=req.headers['x-console-token']===consoleToken&&req.headers['x-agent-token']===token&&requested===key;
        calls.push({id,path:req.url,valid,agent:req.headers['x-agent-call']});
        res.writeHead(valid?200:403,{'content-type':'application/json'});
        // Interleave replies to exercise AsyncLocalStorage isolation.
        await new Promise(r=>setTimeout(r,id==='main'?30:5));
        res.end(JSON.stringify(valid?{ok:true,role:{name:id,hint:'fixture '+id},sent:1}:{ok:false,error:'fixture scope denied'}));
      });
      await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));servers.push(server);
      return {id,key,token,config:{instanceId:id,consolePort:server.address().port,consoleToken,allow:{private:[key.split(':')[1]],groups:[]},socialV2:{tools:{}}}};
    };
    const main=await make('main','private:222'),small=await make('small','private:111');
    fs.mkdirSync(path.join(temp,'small'));
    main.config.bridgeInstances={small:{configFile:'small/config.json'}};
    fs.writeFileSync(path.join(temp,'config.json'),JSON.stringify(main.config));
    fs.writeFileSync(path.join(temp,'small/config.json'),JSON.stringify(small.config));
    const root=fileURLToPath(new URL('..',import.meta.url));
    const transport=new StdioClientTransport({command:process.execPath,args:[path.join(root,'src/mcp-snowluma-safe.js')],
      cwd:root,env:{...process.env,QQ_BRIDGE_CONFIG_FILE:path.join(temp,'config.json')},stderr:'pipe'});
    client=new Client({name:'account-routing-test',version:'1.0.0'});await client.connect(transport);
    const results=await Promise.all([main,small].map(account=>client.callTool({name:'qq_get_prompt',arguments:{key:account.key,token:account.token}})));
    assert.ok(JSON.stringify(results[0]).includes('fixture main'));
    assert.ok(JSON.stringify(results[1]).includes('fixture small'));
    assert.ok(calls.every(call=>call.valid&&call.agent==='1'));
    await Promise.all([main,small].map(account=>client.callTool({name:'qq_send_message',arguments:{key:account.key,token:account.token,messages:'fixture reply'}})));
    assert.ok(calls.filter(call=>/send/.test(call.path)).some(call=>call.id==='main'));
    assert.ok(calls.filter(call=>/send/.test(call.path)).some(call=>call.id==='small'));
    const bad=await client.callTool({name:'qq_get_prompt',arguments:{key:main.key,token:small.token}});
    assert.equal(bad.isError,true);
    const before=calls.length;
    const unknown=await client.callTool({name:'qq_get_prompt',arguments:{key:main.key,token:mintInstanceAgentToken('unknown')}});
    assert.equal(unknown.isError,true);assert.equal(calls.length,before);
  } finally {
    await client?.close();
    await Promise.all(servers.map(server=>new Promise(resolve=>server.close(resolve))));
    fs.rmSync(temp,{recursive:true,force:true});
  }
});
