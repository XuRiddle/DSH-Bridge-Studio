import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';




const root = path.resolve(process.env.QQ_ASSISTANT_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.local/qq'));
const bridgeDir = path.join(root, 'dsh-qq-bridge');
const { NodeApiClient, unwrap } = await import(pathToFileURL(path.join(bridgeDir,'src/dsh-client.js')));
const { readOneBotTokens } = await import(pathToFileURL(path.join(bridgeDir,'src/snowluma-conn.js')));
const { readInstanceConfig, resolveInstancePaths } = await import(pathToFileURL(path.join(bridgeDir,'src/instance-routing.js')));
const mainFile = path.join(bridgeDir, 'config.json');
const primary = readInstanceConfig(mainFile);
const checkOnly = process.argv.includes('--check');
const requested = process.argv.find(arg => arg.startsWith('--instance='))?.split('=')[1];
const files = [mainFile, ...Object.values(primary.bridgeInstances || {}).map(row => path.resolve(bridgeDir, row.configFile))];
const secrets = new Set();
const children = new Set();

function desktopEndpoints(config) {
  const candidates = new Set([config.dsh.baseUrl]);
  const script = "$ids=@((Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue).Id); "
    + "if($ids.Count -gt 0){@(Get-NetTCPConnection -State Listen -ErrorAction Stop | "
    + "Where-Object {$_.LocalAddress -eq '127.0.0.1' -and $_.OwningProcess -in $ids} | "
    + "Select-Object -ExpandProperty LocalPort -Unique) | ConvertTo-Json -Compress}";
  try {
    const output = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
      encoding:'utf8',timeout:15000,windowsHide:true,stdio:['ignore','pipe','pipe']
    }).trim();
    if (output) for (const port of [JSON.parse(output)].flat()) {
      if (Number.isInteger(port)) candidates.add(`http://127.0.0.1:${port}`);
    }
  } catch {}
  return [...candidates].filter(url => /^http:\/\/127\.0\.0\.1:\d+$/.test(url));
}

async function connectDsh(config) {
  for (const baseUrl of desktopEndpoints(config)) {
    try {
      const api = new NodeApiClient(baseUrl,4000,{tokenExplicit:false});
      const settings = unwrap(await api.settings.describe({}), 'DSH settings');
      return {api,settings,baseUrl};
    } catch {}
  }
  throw new Error('无法连接 DSH 桌面版，请先启动 DeepSeek Harness。');
}

function endpoint(value, scheme) {
  if (!value || !Number.isInteger(value.port) || value.port<1 || value.port>65535
      || !['127.0.0.1','localhost','0.0.0.0','::','::1'].includes(value.host)) {
    throw new Error('需要有效的本机 OneBot HTTP/WS 配置。');
  }
  return `${scheme}://127.0.0.1:${value.port}`;
}

async function preflight(file, config, dsh) {
  const owner = String(config.ownerQQ || ''), accountId = String(config.snowluma?.expectedSelfQQ || '');
  if (!/^\d+$/.test(owner) || !/^\d+$/.test(accountId)) throw new Error('管理员与接入账号配置不完整。');
  if (config.allowAllWhenEmpty || config.allow?.groups?.length) throw new Error('当前双账号方案只接受明确的私聊白名单。');
  const mode = dsh.settings.namespaces.find(row => row.ns==='qq-mode')?.value;
  if (!mode || !['reserved2','closed-agent'].includes(mode.mode) || String(mode.ownerQQ)!==owner) {
    throw new Error('DSH qq-mode 的模式或管理员与本机配置不一致。');
  }
  if (config.instanceId==='main') {
    if (accountId!==owner || mode.mode!=='reserved2') throw new Error('大号代聊必须使用本人账号和 reserved2 安全聊天预设。');
    if (!config.allow?.private?.some(id=>String(id)!==owner)) throw new Error('大号尚未配置好友白名单。');
  } else if (accountId===owner || config.allow?.private?.length!==1 || String(config.allow.private[0])!==owner) {
    throw new Error('小号只应允许管理员主号私聊。');
  }
  const account = readOneBotTokens(config.snowluma.homeDir).find(row=>row.uin===accountId);
  if (!account) throw new Error(`账号 ${accountId} 尚无 OneBot 配置。`);
  const httpUrl=endpoint(account.http,'http'),wsUrl=endpoint(account.ws,'ws');
  const headers={'content-type':'application/json',authorization:`Bearer ${account.http.token}`};
  const action=async name=>{
    const response=await fetch(httpUrl+'/'+name,{method:'POST',headers,body:'{}',signal:AbortSignal.timeout(6000)});
    const result=await response.json();
    if(!response.ok||result.status!=='ok'||result.retcode!==0)throw new Error('OneBot 接口不可用。');
    return result.data;
  };
  if(String((await action('get_login_info'))?.user_id)!==accountId)throw new Error('OneBot 实际登录账号不匹配，拒绝启动。');
  const status=await action('get_status');
  if(status?.online!==true||status?.good===false)throw new Error('账号未在线或消息接收链路未就绪。');
  const {stateDir}=resolveInstancePaths(bridgeDir,file);
  const role=JSON.parse(fs.readFileSync(path.join(stateDir,'current-role.json'),'utf8'));
  if(!role.role||!fs.existsSync(path.join(bridgeDir,'roles',role.role+'.md')))throw new Error('请先为该账号选择有效的人物卡。');
  console.log(`[${config.instanceId||'small'}] 已验证：QQ ${accountId}；${httpUrl}；${wsUrl}；人物卡 ${role.role}`);
  return {account,httpUrl,wsUrl};
}

async function alreadyRunning(config) {
  try {
    const response=await fetch(`http://127.0.0.1:${config.consolePort||3100}/api/status`,{
      headers:{'x-console-token':config.consoleToken},signal:AbortSignal.timeout(1500)
    });
    if(!response.ok)return false;
    const status=await response.json();
    return status.instanceId===config.instanceId&&String(status.selfQQ)===String(config.snowluma.expectedSelfQQ);
  } catch {return false;}
}

function relay(stream,output,id) {
  let pending='';stream.setEncoding('utf8');
  const redact=value=>[...secrets].reduce((text,secret)=>text.replaceAll(secret,'[redacted]'),value);
  stream.on('data',chunk=>{
    pending+=chunk;const lines=pending.split('\n');pending=lines.pop();
    for(const line of lines)output.write(`[${id}] ${redact(line)}\n`);
  });
  stream.on('end',()=>{if(pending)output.write(`[${id}] ${redact(pending)}\n`);});
}

async function main() {
  const entries=files.map(file=>({file,config:readInstanceConfig(file)})).filter(row=>!requested||row.config.instanceId===requested);
  if(!entries.length)throw new Error('未知桥接实例。');
  const dsh=await connectDsh(primary);
  console.log(`DSH 已验证：${dsh.baseUrl}`);
  for(const {file,config} of entries) {
    const id=config.instanceId||'small';
    try {
      const ready=await preflight(file,config,dsh);
      if(checkOnly)continue;
      if(await alreadyRunning(config)){console.log(`[${id}] 已在运行，不重复启动。`);continue;}
      config.dsh.baseUrl=dsh.baseUrl;
      Object.assign(config.snowluma,{httpUrl:ready.httpUrl,wsUrl:ready.wsUrl,
        accessToken:ready.account.http.token,wsAccessToken:ready.account.ws.token,followDiscoveredEndpoint:false});
      config.consoleToken ||= crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(file,JSON.stringify(config,null,2)+'\n');
      for(const token of [config.consoleToken,ready.account.http.token,ready.account.ws.token])if(token)secrets.add(token);
      const child=spawn(process.execPath,['src/bridge.js'],{cwd:bridgeDir,windowsHide:true,
        env:{...process.env,QQ_BRIDGE_CONFIG_FILE:file},stdio:['inherit','pipe','pipe']});
      children.add(child);relay(child.stdout,process.stdout,id);relay(child.stderr,process.stderr,id);
      child.on('error',error=>{console.error(`[${id}] ${error.message}`);process.exitCode=1;});
      child.on('exit',code=>{children.delete(child);if(code)process.exitCode=code;});
    } catch(error){console.error(`[${id}] 启动检查未通过：${error.message}`);process.exitCode=1;}
  }
  if(checkOnly&&process.exitCode!==1)console.log('全部账号启动前检查通过。');
}

process.on('SIGINT',()=>{for(const child of children)child.kill('SIGINT');});
process.on('SIGTERM',()=>{for(const child of children)child.kill('SIGTERM');});
main().catch(error=>{console.error(`启动前检查未通过：${error.message}`);process.exitCode=1;});
