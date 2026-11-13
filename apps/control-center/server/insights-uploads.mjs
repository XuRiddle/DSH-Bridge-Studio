import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
const failure=(text,status=400)=>Object.assign(new Error(text),{status});
const UUID=/^[a-f0-9-]{36}$/;
export function uploadPath(value){
  if(typeof value!=='string'||!value||value.length>800||value.includes('\\')||value.startsWith('/')||value.includes('\0'))throw failure('上传文件路径无效。');
  const pieces=value.split('/');
  if(pieces.some(p=>!p||p==='.'||p==='..'||/[<>:"|?*\x00-\x1f]/.test(p)||/[. ]$/.test(p)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)))throw failure('上传路径包含越界或不支持的文件名。');
  if(!/\.(json|jsonl|zip|txt)$/i.test(value))throw failure('请上传 JSON、JSONL、带清单的 ZIP 或聊天 TXT。');
  return pieces.join('/');
}
export class InsightUploads{
  constructor(root,{maxFileBytes=256*1024*1024,maxTotalBytes=512*1024*1024,maxFiles=500}={}){this.root=path.resolve(root);this.limits={maxFileBytes,maxTotalBytes,maxFiles};this.sessions=new Map();this.receiving=new Set();this.ready=this.restore();}
  directory(id){if(!UUID.test(id))throw failure('上传编号无效。');const dir=path.resolve(this.root,id);if(path.dirname(dir)!==this.root)throw failure('上传目录越界。');return dir;}
  async restore(){await fs.mkdir(this.root,{recursive:true});for(const name of await fs.readdir(this.root)){if(!UUID.test(name))continue;try{const s=JSON.parse(await fs.readFile(path.join(this.directory(name),'session.json'),'utf8'));if(s.id!==name||!Array.isArray(s.files))continue;if(s.status==='uploading')s.status='interrupted';this.sessions.set(name,s);}catch{}}
  }
  async persist(s){const file=path.join(this.directory(s.id),'session.json'),tmp=file+'.'+crypto.randomUUID()+'.tmp';await fs.writeFile(tmp,JSON.stringify(s),{mode:0o600});await fs.rename(tmp,file);}
  async create(){await this.ready;if([...this.sessions.values()].filter(s=>s.status==='uploading').length>=4)throw failure('已有多项上传，请先完成或取消。',409);
    const id=crypto.randomUUID(),s={id,status:'uploading',files:[],bytes:0,createdAt:new Date().toISOString()};await fs.mkdir(path.join(this.directory(id),'files'),{recursive:true});await this.persist(s);this.sessions.set(id,s);return {id,limits:this.limits};}
  session(id){this.directory(id);const s=this.sessions.get(id);if(!s)throw failure('上传任务不存在。',404);return s;}
  async receive(id,relative,request){
    await this.ready;const s=this.session(id);relative=uploadPath(relative);
    if(s.status!=='uploading'||this.receiving.has(id))throw failure('该上传已结束或正在接收其他文件。',409);
    if(s.files.length>=this.limits.maxFiles||s.files.some(f=>f.path.toLowerCase()===relative.toLowerCase()))throw failure('文件过多或文件名重复。');
    if(request.headers['content-type']?.split(';')[0]!=='application/octet-stream')throw failure('上传内容类型必须为二进制文件。',415);
    const announced=Number(request.headers['content-length']);if(Number.isFinite(announced)&&(announced>this.limits.maxFileBytes||s.bytes+announced>this.limits.maxTotalBytes))throw failure('上传超过大小限制。',413);
    this.receiving.add(id);const base=path.join(this.directory(id),'files'),file=path.resolve(base,...relative.split('/'));const rel=path.relative(base,file);
    if(rel.startsWith('..')||path.isAbsolute(rel)){this.receiving.delete(id);throw failure('上传路径越界。');}
    const temporary=file+'.'+crypto.randomUUID()+'.part';let handle,size=0;const h=crypto.createHash('sha256');
    try{
      await fs.mkdir(path.dirname(file),{recursive:true});const actual=await fs.realpath(path.dirname(file)),realBase=await fs.realpath(base),within=path.relative(realBase,actual);if(within==='..'||within.startsWith('..'+path.sep)||path.isAbsolute(within))throw failure('上传父目录越界。');
      handle=await fs.open(temporary,'wx',0o600);
      for await(const chunk of request.iterator({destroyOnReturn:false})){
        if(s.cancelled)throw failure('上传已取消。');size+=chunk.length;if(size>this.limits.maxFileBytes||s.bytes+size>this.limits.maxTotalBytes)throw failure('上传超过大小限制。',413);
        h.update(chunk);await handle.writeFile(chunk);
      }
      if(!size)throw failure('文件为空。');if(Number.isFinite(announced)&&announced!==size)throw failure('文件未完整接收。');
      await handle.close();handle=null;await fs.rename(temporary,file);const row={path:relative,bytes:size,sha256:h.digest('hex')};s.files.push(row);s.bytes+=size;await this.persist(s);return {file:row,bytes:s.bytes};
    }catch(error){request.resume();throw error;}
    finally{if(handle)await handle.close();await fs.rm(temporary,{force:true});this.receiving.delete(id);}
  }
  async complete(id){await this.ready;const s=this.session(id);if(s.status!=='uploading'||this.receiving.has(id)||!s.files.length)throw failure('请等待文件上传完成。',409);
    const manifests=s.files.filter(f=>/(^|\/)manifest\.json$/i.test(f.path)),wechat=s.files.filter(f=>/(^|\/)chat_full_parsed\.json$/i.test(f.path));
    let entries=manifests.length?manifests:wechat.length?wechat:s.files.filter(f=>!f.path.endsWith('.jsonl')||s.files.length===1);
    if(entries.length>1)entries=entries.filter(f=>!/(^|\/)(session|all_chats_index)\.json$/i.test(f.path));
    s.status='completed';s.completedAt=new Date().toISOString();s.entries=entries.map(f=>({name:f.path,path:path.join(this.directory(id),'files',...f.path.split('/'))}));await this.persist(s);
    return {id,files:s.files.length,bytes:s.bytes,entries:s.entries,source:s.entries.length===1?s.entries[0].path:null};
  }
  async cancel(id){await this.ready;const s=this.session(id);if(s.status==='completed')throw failure('上传已经完成，已保留文件副本。',409);s.cancelled=true;s.status='cancelled';await this.persist(s);return {id,status:s.status};}
  async sources(){await this.ready;return [...this.sessions.values()].filter(s=>s.status==='completed').flatMap(s=>(s.entries||[]).map(e=>({...e,uploaded:true,root:path.dirname(e.path)})));}
}
