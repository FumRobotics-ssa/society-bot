const $=id=>document.getElementById(id);
const slug=new URLSearchParams(location.search).get('event'),path='/api/web-registration/'+encodeURIComponent(slug);
let form,quote,answers,requestId;
const pendingKey='robotics-society:web:'+slug;
const previousPendingKey='siahe:web:'+slug;
const previousPending=sessionStorage.getItem(previousPendingKey);
if(previousPending!==null){
  if(sessionStorage.getItem(pendingKey)===null)sessionStorage.setItem(pendingKey,previousPending);
  sessionStorage.removeItem(previousPendingKey);
}
async function api(action='',data){
  const response=await fetch(path+action,{method:data===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},cache:'no-store',body:data===undefined?undefined:JSON.stringify(data)});
  const result=await response.json();
  if(!response.ok){const error=Error(result.error||'خطا');error.status=response.status;throw error;}
  return result;
}
async function task(run){try{$('status').textContent='';await run();}catch(e){$('status').textContent=e.message;}}
function fieldInput(field,i){
  const label=document.createElement('label');label.textContent=field.label;
  const input=field.type==='yesno'?document.createElement('select'):document.createElement('input');
  if(field.type==='yesno'){input.add(new Option('انتخاب',''));input.add(new Option('بله','بله'));input.add(new Option('خیر','خیر'));}
  else{input.type='text';input.maxLength=200;if(field.type==='number')input.inputMode='numeric';}
  input.name='answer_'+i;input.required=field.required;label.append(' ',input);return label;
}
task(async()=>{
  const token=new URLSearchParams(location.hash.slice(1)).get('login');
  if(token){history.replaceState(null,'',location.pathname+location.search);await api('/login',{token});}
  const state=await api();$('name').textContent=state.name;$('login').href=state.login_url;$('login').hidden=state.signed_in;
  $('online-event').hidden=state.attendance_mode!=='online';
  if(state.signed_in&&state.tariff_profile_url){
    $('tariff-profile').querySelector('a').href=state.tariff_profile_url;
    $('tariff-profile').hidden=false;
  }
  $('form').hidden=!state.signed_in;form=state.form;
  if(form){
    $('fields').replaceChildren(...form.fields.map(fieldInput));
    const pending=JSON.parse(sessionStorage.getItem(pendingKey)||'null');
    if(pending){
      requestId=pending.request_id;quote=pending.quote;answers=pending.registration_form.answers;
      $('form').hidden=true;$('confirmation').hidden=false;
      $('price').textContent='سفارش قبلی در حال پیگیری است.';
    }
  }
});
$('form').onsubmit=e=>{e.preventDefault();task(async()=>{
  const data=new FormData(e.target);answers=form.fields.map((_,i)=>String(data.get('answer_'+i)||''));
  quote=await api('/quote',{quantity:Number(data.get('quantity'))});requestId=crypto.randomUUID();
  const amount=new Intl.NumberFormat('fa-IR');
  $('price').textContent=[quote.tariff_label,amount.format(quote.quantity)+' بلیت','مجموع '+amount.format(quote.total_price)+' تومان'].filter(Boolean).join(' · ');
  $('confirmation').hidden=false;
});};
$('form').oninput=()=>{$('confirmation').hidden=true;};
$('confirm').onclick=()=>task(async()=>{
  $('confirm').disabled=true;
  try{
    const pending=JSON.parse(sessionStorage.getItem(pendingKey)||'null')||{request_id:requestId,quote,registration_form:{revision:form.revision,answers}};
    sessionStorage.setItem(pendingKey,JSON.stringify(pending));
    const result=await api('/reserve',pending);
    sessionStorage.removeItem(pendingKey);
    $('form').hidden=true;$('confirmation').hidden=true;$('tariff-profile').hidden=true;
    const nodes=[];
    for(let i=0;i<result.tickets.length;i++){const a=document.createElement('a');a.textContent='بلیت '+(i+1);a.href=result.tickets[i];nodes.push(a,document.createElement('br'));}
    if(result.status==='reserved'){const a=document.createElement('a');a.href=result.bot_url;a.textContent='ارسال رسید از بخش بلیت‌های من در تلگرام';nodes.push(a);}
    $('result').replaceChildren(...nodes);$('status').textContent='سفارش ثبت شد.';
  }catch(error){
    if(error.status>=400&&error.status<500){
      sessionStorage.removeItem(pendingKey);$('confirmation').hidden=true;$('form').hidden=false;
    }
    throw error;
  }finally{$('confirm').disabled=false;}
});
