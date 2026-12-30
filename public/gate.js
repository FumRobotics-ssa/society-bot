const $=id=>document.getElementById(id);
const KEY='robotics-society:gate:v1';
const PREVIOUS_KEY='siahe:gate:v1';
const previousData=localStorage.getItem(PREVIOUS_KEY);
if(previousData!==null){
  if(localStorage.getItem(KEY)===null)localStorage.setItem(KEY,previousData);
  localStorage.removeItem(PREVIOUS_KEY);
}
let data=JSON.parse(localStorage.getItem(KEY)||'null'),busy=false,stream;
const save=()=>localStorage.setItem(KEY,JSON.stringify(data));
async function api(path,body){
  const response=await fetch(path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},cache:'no-store',body:body===undefined?undefined:JSON.stringify(body)});
  const result=await response.json();if(!response.ok)throw Error(result.error||'خطا');return result;
}
function update(){
  const valid=data&&data.manifest.expires_at>Date.now()/1000;
  $('scan').hidden=!valid;
  $('camera').hidden=!valid||!('BarcodeDetector' in window);
  $('current').textContent=data?data.name+' · '+data.gate+' · '+data.queue.length+' اسکن در انتظار همگام‌سازی':'فهرست دریافت نشده است.';
  $('sync').disabled=!data?.queue.length;
  if(data?.role&&['owner','admin','manager'].includes(data.role)){
    $('report').href='/api/gates/'+data.manifest.event_id+'/report';$('report').hidden=false;
  }else $('report').hidden=true;
}
async function task(run){
  if(busy)return;busy=true;
  try{await run();$('status').textContent='';}catch(error){$('status').textContent=error.message;}finally{busy=false;update();}
}
async function sync(){
  while(data?.queue.length){
    const batch=data.queue.slice(0,100);
    const results=await api('/api/gates/'+data.manifest.event_id+'/sync',{scans:batch});
    const duplicates=results.filter(r=>r.result==='duplicate').length,invalid=results.filter(r=>r.result==='invalid').length;
    $('result').textContent='همگام شد: '+results.length+' · تکراری: '+duplicates+' · نامعتبر: '+invalid;
    data.queue=data.queue.slice(batch.length);save();
  }
}
async function scan(raw){
  if(!data||data.manifest.expires_at<=Date.now()/1000)throw Error('فهرست مجاز منقضی شده است.');
  const token=raw.trim().match(/(?:^|\/ticket\/)([a-f0-9]{64})(?:[?#].*)?$/)?.[1];
  if(!token)throw Error('لینک QR معتبر لازم است.');
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)));
  const digest=[...bytes].map(x=>x.toString(16).padStart(2,'0')).join('');
  const ticket=data.manifest.tickets.find(t=>t.digest===digest);
  if(!ticket)throw Error('بلیت در فهرست مجاز این رویداد نیست.');
  if(ticket.checked_in||data.queue.some(s=>s.ticket_id===ticket.id))throw Error('ورود این بلیت قبلاً در این دستگاه ثبت شده است.');
  data.queue.push({id:crypto.randomUUID(),ticket_id:ticket.id,gate:data.gate,observed_at:Math.floor(Date.now()/1000)});
  ticket.checked_in=true;save();$('result').textContent='اسکن موقت ثبت شد.';
  if(navigator.onLine)try{await sync();}catch{$('result').textContent='اسکن در دستگاه ذخیره شد؛ پس از اتصال همگام کنید.';}
}
$('manifest').onsubmit=e=>{e.preventDefault();task(async()=>{
  if(data?.queue.length)throw Error('ابتدا اسکن‌های قبلی را همگام کنید.');
  const choice=$('events').selectedOptions[0],gate=$('gate').value.trim();
  if(!gate)throw Error('نام ورودی را وارد کنید.');
  const manifest=await api('/api/gates/'+choice.value+'/manifest');
  data={name:choice.textContent,role:choice.dataset.role,gate,manifest,queue:[]};save();
});};
$('scan').onsubmit=e=>{e.preventDefault();task(async()=>{await scan($('token').value);$('token').value='';});};
$('sync').onclick=()=>task(sync);
$('clear').onclick=()=>task(async()=>{if(data?.queue.length)throw Error('ابتدا اسکن‌های ذخیره‌شده را همگام کنید.');localStorage.removeItem(KEY);data=null;});
function stopCamera(){stream?.getTracks().forEach(t=>t.stop());stream=null;$('video').hidden=true;}
$('camera').onclick=()=>task(async()=>{
  stopCamera();stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'}});
  const video=$('video');video.srcObject=stream;video.hidden=false;await video.play();
  const detector=new BarcodeDetector({formats:['qr_code']});
  const currentStream=stream;
  const detect=async()=>{if(stream!==currentStream)return;try{const codes=await detector.detect(video);if(codes.length){stopCamera();await task(()=>scan(codes[0].rawValue));return;}}catch{stopCamera();return;}requestAnimationFrame(detect);};
  requestAnimationFrame(detect);
});
window.addEventListener('pagehide',stopCamera);
window.addEventListener('online',()=>task(sync));
update();
if('serviceWorker' in navigator)navigator.serviceWorker.register('/gate-sw.js',{scope:'/gate/'}).catch(()=>{$('status').textContent='کش آفلاین فعال نشد.';});
api('/api/gates/events').then(events=>{$('events').replaceChildren(...events.map(e=>{const option=new Option(e.name,e.id);option.dataset.role=e.role;return option;}));}).catch(()=>{if(!data)$('status').textContent='برای شروع، اتصال اینترنت و ورود به پنل مدیریت لازم است.';});
