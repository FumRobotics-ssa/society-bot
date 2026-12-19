const $=id=>document.getElementById(id);
const id=new URLSearchParams(location.search).get('event'),path='/api/events/'+encodeURIComponent(id)+'/applications';
async function api(url,method='GET',data){const response=await fetch(url,{method,headers:{'Content-Type':'application/json'},cache:'no-store',body:data===undefined?undefined:JSON.stringify(data)});const result=await response.json();if(!response.ok)throw Error(result.error||'خطا');return result;}
async function task(run){try{await run();$('status').textContent='';}catch(error){$('status').textContent=error.message;}}
let offset=0;
async function refresh(){
  const rows=await api(path+'?limit=100&offset='+offset);
  $('list').replaceChildren(...rows.map(row=>{
    const section=document.createElement('section'),title=document.createElement('h2'),description=document.createElement('p');
    title.textContent=row.full_name+' · '+({submitted:'در انتظار بررسی',accepted:'پذیرفته',rejected:'رد شده'}[row.status]);
    description.textContent=row.description;section.append(title,description);
    if(row.has_file){const file=document.createElement('a');file.href=path+'/'+row.id+'/document';file.textContent='دانلود PDF پرونده';section.append(file);}
    if(row.status==='submitted'){
      const reason=document.createElement('textarea');reason.placeholder='نظر بررسی';reason.maxLength=1000;section.append(reason);
      for(const [decision,label] of [['accepted','پذیرش'],['rejected','رد']]){
        const button=document.createElement('button');button.textContent=label;button.onclick=()=>task(async()=>{await api(path+'/'+row.id,'PATCH',{status:decision,note:reason.value});await refresh();});section.append(button);
      }
    }else if(row.review_note){const reason=document.createElement('p');reason.textContent=row.review_note;section.append(reason);}
    return section;
  }));
  $('next').hidden=rows.length!==100;
}
$('next').onclick=()=>task(async()=>{offset+=100;await refresh();});
$('settings').onsubmit=e=>{e.preventDefault();task(async()=>{const f=new FormData(e.target);await api(path+'/settings','PATCH',{enabled:f.has('enabled'),closes_at:Math.floor(new Date(f.get('deadline')).getTime()/1000),prompt:f.get('prompt')});$('apply').textContent='دستور ثبت پرونده: /apply '+id;});};
task(async()=>{
  const me=await api('/api/me'),settings=await api(path+'/settings'),form=$('settings');
  if(['admin','owner'].includes(me.role)){
    form.hidden=false;form.elements.enabled.checked=Boolean(settings.enabled);form.elements.prompt.value=settings.prompt;
    if(settings.closes_at){const d=new Date(settings.closes_at*1000);form.elements.deadline.value=new Date(d-d.getTimezoneOffset()*60000).toISOString().slice(0,16);}
  }
  if(settings.enabled)$('apply').textContent='دستور ثبت پرونده: /apply '+id;
  await refresh();
});
