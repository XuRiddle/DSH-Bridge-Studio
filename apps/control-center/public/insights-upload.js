const ACCEPT=/\.(json|jsonl|zip|txt)$/i;
let active=null;
export function renderUpload(){return `<div class="insight-upload"><h3>上传聊天记录</h3><form id="insight-upload-form"><div class="editor-grid"><div class="field"><label for="insight-upload-files">文件（JSON / JSONL / ZIP / TXT）</label><input id="insight-upload-files" type="file" multiple accept=".json,.jsonl,.zip,.txt"></div><div class="field"><label for="insight-upload-directory">或选择完整分片目录</label><input id="insight-upload-directory" type="file" webkitdirectory multiple></div></div><div class="button-row"><button type="submit" class="button">上传并检查</button><button type="button" class="button" data-upload-cancel hidden>取消上传</button></div><div class="insight-upload-status" aria-live="polite"></div></form></div>`;}
export function bindUpload(root,{api,toast,esc,onPreview,onSources}){
  const form=root.querySelector('#insight-upload-form');if(!form)return;
  const stateEl=form.querySelector('.insight-upload-status'),submit=form.querySelector('[type=submit]'),cancel=form.querySelector('[data-upload-cancel]');
  const status=(text,percent)=>{stateEl.innerHTML=`<p>${esc(text)}</p>${percent!==undefined?`<progress value="${percent}" max="100" aria-label="上传进度"></progress>`:''}`;};
  const send=(id,file,name,base,total)=>new Promise((resolve,reject)=>{const xhr=new XMLHttpRequest();active.xhr=xhr;xhr.open('POST',`/api/insights/uploads/${id}/file?${new URLSearchParams({path:name})}`);xhr.setRequestHeader('content-type','application/octet-stream');xhr.setRequestHeader('x-control-request','1');xhr.withCredentials=true;
    xhr.upload.addEventListener('progress',e=>status(`正在上传 ${file.name}`,Math.round((base+e.loaded)/total*100)));
    xhr.onload=()=>{active.xhr=null;let value;try{value=JSON.parse(xhr.responseText);}catch{reject(new Error('上传返回了无效响应。'));return;}if(xhr.status<200||xhr.status>=300)reject(new Error(value.error||'上传失败。'));else resolve(value);};
    xhr.onerror=()=>reject(new Error('上传连接失败，请检查文件大小和本机服务。'));xhr.onabort=()=>reject(new Error('上传已取消。'));xhr.send(file);
  });
  const filesInput=form.querySelector('#insight-upload-files'),directoryInput=form.querySelector('#insight-upload-directory');
  filesInput.addEventListener('change',()=>{if(filesInput.files.length)directoryInput.value='';});directoryInput.addEventListener('change',()=>{if(directoryInput.files.length)filesInput.value='';});
  form.addEventListener('submit',async event=>{event.preventDefault();event.stopPropagation();if(active){toast('已有文件正在上传',true);return;}
    const picked=[...(directoryInput.files.length?directoryInput.files:filesInput.files)],files=picked.filter(f=>ACCEPT.test(f.name));if(!files.length){toast('请选择支持的聊天文件',true);return;}
    let session;try{
      session=await api('/api/insights/uploads',{method:'POST',body:{}});const total=files.reduce((n,f)=>n+f.size,0);if(files.length>session.limits.maxFiles||total>session.limits.maxTotalBytes||files.some(f=>f.size>session.limits.maxFileBytes))throw new Error('文件超限：单文件256MB、单批512MB，最多500个文件。');
      active={id:session.id,cancelled:false,xhr:null};submit.disabled=true;cancel.hidden=false;let sent=0;
      for(const file of files){if(active.cancelled)throw new Error('上传已取消。');await send(session.id,file,file.webkitRelativePath||file.name,sent,total);sent+=file.size;}
      if(active.cancelled)throw new Error('上传已取消。');const result=await api(`/api/insights/uploads/${session.id}/complete`,{method:'POST',body:{}});status(`已上传 ${result.files} 个文件`);await onSources();
      if(result.source)await onPreview({source:result.source});else status(`已上传 ${result.files} 个文件，请从文件列表选择一个会话。`);
    }catch(error){status(error.message);toast(error.message,true);if(session)try{await api(`/api/insights/uploads/${session.id}/cancel`,{method:'POST',body:{}});}catch{}}
    finally{active=null;submit.disabled=false;cancel.hidden=true;}
  });
  cancel.addEventListener('click',()=>{if(active){active.cancelled=true;active.xhr?.abort();}});
}
