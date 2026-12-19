const $ = id => document.getElementById(id);
let me, events = [];
const chosen = () => events.find(e => String(e.id) === $('events').value);
const path = action => '/api/event-team/' + chosen().id + '/' + action;
async function api(url, method='GET', data) {
  const response = await fetch(url,{method,headers:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data),cache:'no-store'});
  const json = await response.json();
  if (!response.ok) throw Error(json.error || 'خطا در درخواست');
  return json;
}
async function task(run) {
  try { await run(); $('status').textContent=''; }
  catch(error) { $('status').textContent=error.message; }
}
async function refresh() {
  const id = $('events').value || new URLSearchParams(location.search).get('event');
  events = await api('/api/event-team/events');
  const options = events.map(e => new Option(e.name,e.id));
  $('events').replaceChildren(...options);
  if (events.some(e=>String(e.id)===id)) $('events').value=id;
  const event=chosen();
  const manager=event && ['owner','manager'].includes(event.role);
  $('management').hidden=!(event && me.role==='owner');
  $('operations').hidden=!event;
  $('reports').hidden=!manager;
  if (!event) return;
  if (me.role==='owner') {
    const members=await api(path('members'));
    $('members').replaceChildren(...members.map(item=>{
      const li=document.createElement('li');
      li.textContent=item.user_id+' · '+(item.role==='manager'?'مدیر':'پذیرش')+' · '+new Date(item.expires_at*1000).toLocaleDateString('fa-IR');
      const button=document.createElement('button'); button.className='button secondary'; button.textContent='لغو دسترسی';
      button.onclick=()=>task(async()=>{await api(path('members')+'/'+item.user_id,'DELETE');await refresh();});
      li.append(' ',button);return li;
    }));
  }
  if (manager) {
    const data=await api(path('attendance'));
    $('counts').textContent=data.attended+' حضور از '+data.tickets+' بلیت';
    $('export').href=path('export');
    $('applications').href='/event-applications.html?event='+event.id;
    $('toggle').textContent=event.active?'توقف ثبت‌نام':'فعال کردن ثبت‌نام';
  }
}
$('events').onchange=()=>task(refresh);
$('grant').onsubmit=e=>{e.preventDefault();task(async()=>{const f=new FormData(e.target);await api(path('members'),'POST',{user_id:Number(f.get('user_id')),role:f.get('role'),expires_at:Math.floor(Date.now()/1000)+Number(f.get('days'))*86400});e.target.reset();await refresh();});};
$('scan').onsubmit=e=>{e.preventDefault();task(async()=>{const data=await api(path('check-in'),'POST',{token:new FormData(e.target).get('token')});$('result').textContent=data.full_name+' · '+(data.already_checked_in?'ورود قبلاً ثبت شده':'ورود ثبت شد');e.target.reset();await refresh();});};
$('toggle').onclick=()=>task(async()=>{await api(path('registration'),'PATCH',{active:!chosen().active});await refresh();});
$('logout').onclick=()=>task(async()=>{await api('/api/logout','POST');location.reload();});
task(async()=>{
  const token=new URLSearchParams(location.hash.slice(1)).get('login');
  if(token){history.replaceState(null,'',location.pathname+location.search);await api('/api/session','POST',{token});}
  me=await api('/api/me');$('back').hidden=me.role!=='owner';await refresh();
});
