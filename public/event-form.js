const id=new URLSearchParams(location.search).get('event');
const path='/api/events/'+encodeURIComponent(id)+'/registration-form';
const rows=document.getElementById('rows'),status=document.getElementById('status');
document.getElementById('export').href=path+'/export';
function add(field={label:'',type:'text',required:true}){
  if(rows.children.length>=5)return;
  const box=document.createElement('fieldset');
  const label=document.createElement('input');label.placeholder='متن پرسش';label.required=true;label.maxLength=140;label.value=field.label;label.setAttribute('aria-label','متن پرسش');
  const type=document.createElement('select');type.setAttribute('aria-label','نوع پاسخ');
  for(const [key,title] of [['text','متن کوتاه'],['number','عدد'],['yesno','بله یا خیر']])type.add(new Option(title,key));
  type.value=field.type;
  const mandatory=document.createElement('label'),required=document.createElement('input');required.type='checkbox';required.checked=field.required;mandatory.append(required,' الزامی');
  const remove=document.createElement('button');remove.type='button';remove.textContent='حذف پرسش';remove.onclick=()=>box.remove();
  box.append(label,type,mandatory,remove);rows.append(box);
}
async function request(method='GET',fields){
  const response=await fetch(path,{method,headers:{'Content-Type':'application/json'},body:fields===undefined?undefined:JSON.stringify({fields}),cache:'no-store'});
  const data=await response.json();if(!response.ok)throw Error(data.error||'خطا');return data;
}
document.getElementById('add').onclick=()=>add();
document.getElementById('form').onsubmit=async e=>{
  e.preventDefault();
  try{const fields=[...rows.children].map(box=>({label:box.querySelector('input').value,type:box.querySelector('select').value,required:box.querySelector('input[type=checkbox]').checked}));await request('PATCH',fields);status.textContent='فرم ذخیره شد.';}catch(error){status.textContent=error.message;}
};
request().then(data=>data.fields.forEach(add)).catch(error=>{status.textContent=error.message;});
