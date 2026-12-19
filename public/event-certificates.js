const id=new URLSearchParams(location.search).get('event');
const path='/api/events/'+encodeURIComponent(id)+'/certificates';
const status=document.getElementById('status'),list=document.getElementById('items'),issue=document.getElementById('issue');
async function api(url,method='GET'){
  const response=await fetch(url,{method,cache:'no-store'});
  const data=await response.json();if(!response.ok)throw Error(data.error||'خطا');return data;
}
async function refresh(){
  const rows=await api(path);
  list.replaceChildren(...rows.map(row=>{
    const item=document.createElement('li');item.textContent=row.holder_name+' · ';
    if(row.revoked_at){item.append('باطل شده');return item;}
    const link=document.createElement('a');link.textContent='مشاهده و چاپ';link.href='/certificate/'+row.token;link.target='_blank';link.rel='noopener noreferrer';
    const revoke=document.createElement('button');revoke.textContent='ابطال';revoke.onclick=()=>task(async()=>{if(confirm('گواهی باطل شود؟')){await api(path+'/'+row.token,'DELETE');await refresh();}});
    item.append(link,' ',revoke);return item;
  }));
}
async function task(run){issue.disabled=true;try{await run();}catch(error){status.textContent=error.message;}finally{issue.disabled=false;}}
issue.onclick=()=>task(async()=>{const result=await api(path,'POST');status.textContent=result.issued+' گواهی تازه صادر شد.';await refresh();});
task(refresh);
