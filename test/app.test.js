import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createDatabase } from '../src/sqlite.js';
import { orderAmount, Store } from '../src/store.js';
import { TeamRegistrations } from '../src/team-registration.js';
import { handleRequest } from '../src/app.js';
import { handleUpdate } from '../src/bot.js';
import { createLoginCode, exchangeLogin, digest, SESSION_COOKIE } from '../src/auth.js';
import { outboxMetricsQuery, processInbox, processOutbox, receiveUpdate, refreshOutboxPressure } from '../src/jobs.js';
import { receiveTelegram } from '../src/telegram-receiver.js';
import { createWebRegistrationCode } from '../src/web-registration.js';
import worker from '../src/worker.js';

const schema = readdirSync(new URL('../migrations/', import.meta.url)).filter(name => name.endsWith('.sql')).sort().map(name => readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8')).join('\n');

function fixture() {
  const db = createDatabase(); db.exec(schema);
  const env = { DB: db, OWNER_IDS: '99', PUBLIC_URL: 'https://example.test', WEBHOOK_SECRET: 'a'.repeat(40), BOT_TOKEN: 'fake', ASSETS: { fetch: async () => new Response('asset') } };
  const store = new Store(db);
  const request = (path, init = {}) => handleRequest(new Request(env.PUBLIC_URL + path, init), env, { waitUntil() {} });
  return { db, env, store, request };
}
async function cookie(db, userId) { const session = await exchangeLogin(db, await createLoginCode(db, userId)); return SESSION_COOKIE + '=' + session.token; }

test('paid and team waitlists hold requested seats until the order reservation',async t=>{
  const {db,store}=fixture();t.after(()=>db.close());
  for(let id=1;id<=4;id++)await store.upsertUser({id,phone:'09120000000'});
  const paid=await store.saveEvent({name:'Paid',capacity:1,is_paid:true,price:2000});
  const first=await store.reserve(1,paid.id,1,'paid-waitlist-first');
  assert.equal((await store.joinWaitlist(paid.id,2,1,false)).joined,false);
  assert.equal((await store.joinWaitlist(paid.id,2,1,true)).joined,true);
  await store.cancelOrder(first.order.id,1);await store.offerWaitlist(true);
  await assert.rejects(store.reserve(3,paid.id,1,'paid-waitlist-other'),{code:'EVENT_FULL'});
  const booked=await store.reserve(2,paid.id,1,'paid-waitlist-next');
  assert.equal(booked.order.status,'reserved');
  assert.equal((await store.one('SELECT status FROM event_waitlist WHERE event_id=? AND user_id=2',paid.id)).status,'accepted');
  const team=await store.saveEvent({name:'Team',capacity:3,is_paid:true,price:5000,team_registration:true,team_min_members:2,registration_closes_at:Math.floor(Date.now()/1000)+3600});
  const draft={id:'waitlist-team',name:'Team A',members_json:'["Leader","Member"]',document_file_id:'pdf'};
  await store.run("INSERT INTO team_registrations(id,event_id,captain_id,name,members_json,members_ready,document_file_id,document_name) VALUES(?,?,1,?,?,1,?,'design.pdf')",draft.id,team.id,draft.name,draft.members_json,draft.document_file_id);
  const teamBooking=await store.reserve(1,team.id,2,'team-waitlist-first',null,null,draft);
  assert.equal((await store.joinWaitlist(team.id,2,2,true)).joined,true);
  await store.cancelOrder(teamBooking.order.id,1);await store.offerWaitlist(true);
  assert.equal(await store.otherWaitlistHold(team.id,3),2);
});

test('configured association displays its own name and disallows university-specific pricing',async t=>{
  const {db,store,env,request}=fixture();t.after(()=>db.close());
  env.ASSOCIATION_NAME='Example <Association>';
  env.ASSETS={fetch:async()=>new Response(readFileSync(new URL('../public/admin.html',import.meta.url),'utf8'))};
  const panel=await (await request('/admin')).text();
  assert.match(panel,/data-organizer>Example &lt;Association&gt;/);
  assert.doesNotMatch(panel,/href="\/favicon/);
  assert.doesNotMatch(panel,/<option value="(?:differentiated|entrance_year)">/);
  const owner=await cookie(db,99);
  const response=await request('/api/events',{method:'POST',headers:{Cookie:owner,Origin:env.PUBLIC_URL},body:JSON.stringify({name:'Other',capacity:1,pricing_mode:'differentiated'})});
  assert.equal(response.status,409);
  await store.upsertUser({id:1});
  const event=await store.saveEvent({name:'Fixture',capacity:1});
  const [ticket]=(await store.reserve(1,event.id,1,'brand-fixture')).tickets;
  assert.match(await (await request('/ticket/'+ticket.token)).text(),/Example &lt;Association&gt;/);
});

test('gate reconciliation preserves first check-in and records cross-device duplicates',async t=>{
  const {db,store,env,request}=fixture();t.after(()=>db.close());
  const event=await store.saveEvent({name:'Gates',capacity:2}),other=await store.saveEvent({name:'Other',capacity:1});
  await store.upsertUser({id:1,full_name:'Private Participant',phone:'09120000000'});
  const [ticket]=(await store.reserve(1,event.id,1,'gate-ticket')).tickets;
  const future=Math.floor(Date.now()/1000)+3600;
  await store.grantEventAccess(event.id,5,'checkin',future,99);
  await store.grantEventAccess(event.id,6,'checkin',future,99);
  const c1=await cookie(db,5),c2=await cookie(db,6),owner=await cookie(db,99);
  const path='/api/gates/'+event.id,call=(route,auth,method='GET',data)=>request(route,{method,headers:{Cookie:auth,Origin:env.PUBLIC_URL},body:data===undefined?undefined:JSON.stringify(data)});
  assert.equal((await call('/api/gates/'+other.id+'/manifest',c1)).status,404);
  const manifest=await (await call(path+'/manifest',c1)).json();
  assert.equal(manifest.tickets.length,1);
  assert.equal(manifest.tickets[0].digest,await digest(ticket.token));
  assert.doesNotMatch(JSON.stringify(manifest),/Private Participant|09120000000/);
  const observed_at=Math.floor(Date.now()/1000);
  const one={id:crypto.randomUUID(),ticket_id:ticket.id,gate:'East',observed_at};
  const two={...one,id:crypto.randomUUID(),gate:'West'};
  const results=await Promise.all([call(path+'/sync',c1,'POST',{scans:[one]}),call(path+'/sync',c2,'POST',{scans:[two]})]);
  const outcomes=await Promise.all(results.map(r=>r.json()));
  assert.deepEqual(outcomes.flat().map(x=>x.result).sort(),['accepted','duplicate']);
  const again=await (await call(path+'/sync',c1,'POST',{scans:[one]})).json();
  assert.deepEqual(again,outcomes[0]);
  assert.equal((await call(path+'/report',c1)).status,403);
  const report=await (await call(path+'/report',owner)).text();
  assert.match(report,/East/);assert.match(report,/West/);
  assert.equal((await store.listGateScans(event.id)).length,2);
});

test('application intake enforces deadline and reviewer event scope',async t=>{
  const {db,store,env,request}=fixture();t.after(()=>db.close());
  const event=await store.saveEvent({name:'Call',capacity:2}),other=await store.saveEvent({name:'Other',capacity:2});
  const future=Math.floor(Date.now()/1000)+3600;
  await store.saveEventCall(event.id,{enabled:true,closes_at:future,prompt:'Explain your project'},99);
  await store.upsertUser({id:1,phone:'09120000000',full_name:'Applicant'});
  const from={id:1},chat={id:1,type:'private'};let updateId=60000;
  const say=fields=>handleUpdate({update_id:++updateId,message:{from,chat,...fields}},env,store);
  await say({text:'/apply '+event.id});await say({text:'My design'});
  await say({document:{mime_type:'application/pdf',file_size:200,file_id:'fixture-pdf'}});
  const [submitted]=await store.listApplications(event.id);
  assert.equal(submitted.has_file,1);
  await store.grantEventAccess(other.id,5,'manager',future,99);
  await store.grantEventAccess(event.id,6,'manager',future,99);
  const otherCookie=await cookie(db,5),reviewer=await cookie(db,6);
  const path='/api/events/'+event.id+'/applications';
  const call=(route,auth,method='GET',data)=>request(route,{method,headers:{Cookie:auth,Origin:env.PUBLIC_URL},body:data===undefined?undefined:JSON.stringify(data)});
  assert.equal((await call(path,otherCookie)).status,404);
  assert.equal((await call(path+'/'+submitted.id,reviewer,'PATCH',{status:'accepted',note:'Approved'})).status,200);
  assert.equal((await store.userApplications(1))[0].status,'accepted');
  assert.equal((await call(path+'/'+submitted.id,reviewer,'PATCH',{status:'rejected',note:'Retry'})).status,409);
  assert.equal((await store.all("SELECT 1 FROM outbox WHERE dedupe_key LIKE 'application-review:%'")).length,1);
  await store.saveEventCall(event.id,{enabled:false,closes_at:future,prompt:'Closed'},99);
  await store.upsertUser({id:2,phone:'09120000001'});
  await assert.rejects(store.submitApplication(event.id,2,'late',null,'late-apply'),{code:'INVALID_INPUT'});
});

test('Telegram web link is event-bound and one-use; web bookings share the reservation engine',async t=>{
  const {db,store,env,request}=fixture();t.after(()=>db.close());
  env.PUBLIC_EVENT_ORGANIZER='Fixture';env.PUBLIC_EVENT_BOT_USERNAME='FixtureBot';
  const event=await store.saveEvent({name:'Web event',capacity:1}),other=await store.saveEvent({name:'Other',capacity:1});
  const pub=await store.publishEvent(event.id,''),otherPub=await store.publishEvent(other.id,'');
  await store.upsertUser({id:1,phone:'09120000000'});await store.upsertUser({id:2,phone:'09120000001'});
  const form=await store.saveRegistrationForm(event.id,[{label:'Reason',type:'text',required:true}],99);
  await handleUpdate({update_id:50001,message:{from:{id:1},chat:{id:1,type:'private'},text:'/start web_'+event.id}},env,store);
  const reply=await store.one("SELECT payload FROM outbox WHERE dedupe_key='update:50001:reply'");
  const link=new URL(JSON.parse(reply.payload).reply_markup.inline_keyboard[0][0].url);
  const token=new URLSearchParams(link.hash.slice(1)).get('login');
  const path='/api/web-registration/'+pub.slug,wrong='/api/web-registration/'+otherPub.slug;
  const post=(route,data,cookie='')=>request(route,{method:'POST',headers:{Origin:env.PUBLIC_URL,Cookie:cookie},body:JSON.stringify(data)});
  assert.equal((await post(wrong+'/login',{token})).status,401);
  const login=await post(path+'/login',{token});assert.equal(login.status,200);
  const auth=login.headers.get('set-cookie').split(';')[0];
  assert.match(auth,/^robotics_society_web_registration=/);
  const previousAuth=auth.replace('robotics_society_web_registration=', 'siahe_web_registration=');
  assert.equal((await post(path+'/quote',{quantity:1},previousAuth)).status,200);
  assert.equal((await post(path+'/login',{token})).status,401);
  assert.equal((await post(wrong+'/quote',{quantity:1},auth)).status,401);
  assert.equal((await request('/api/me',{headers:{Cookie:auth}})).status,401);
  const quote=await (await post(path+'/quote',{quantity:1},auth)).json();
  const payload={request_id:crypto.randomUUID(),quote,registration_form:{revision:form.revision,answers:['Web'] }};
  const [web,bot]=await Promise.allSettled([post(path+'/reserve',payload,auth),store.reserve(2,event.id,1,'bot-race',{...quote,registration_form:{revision:form.revision,answers:['Bot']}})]);
  assert.equal((await store.getEvent(event.id)).remaining,0);
  assert.equal((await store.listOrders({eventId:event.id})).length,1);
  if(web.value?.status===200){
    const data=await web.value.json(),retry=await post(path+'/reserve',payload,auth);
    assert.equal((await retry.json()).order_id,data.order_id);
  }else assert.equal(bot.status,'fulfilled');
});

test('a cohort event created in the panel uses the saved entrance year for web registration', async t => {
  const { db, store, env, request } = fixture();
  t.after(() => db.close());
  env.PUBLIC_EVENT_ORGANIZER = 'Fixture';
  env.PUBLIC_EVENT_BOT_USERNAME = 'FixtureBot';
  env.VERIFICATION_CHAT = '-10099';
  const post = (path, data, auth) => request(path, {
    method: 'POST', headers: { Origin: env.PUBLIC_URL, Cookie: auth || '' }, body: JSON.stringify(data),
  });

  const eventResponse = await post('/api/events', {
    name: 'کارگاه ورودی‌ها', capacity: 4, pricing_mode: 'differentiated',
    price: 60000, fum_student_price: 25000, fum_student_entrance_year: '۱۴۰۵',
  }, await cookie(db, 99));
  assert.equal(eventResponse.status, 201);
  const event = await eventResponse.json();
  assert.equal(event.fum_student_entrance_year, 1405);
  const publication = await store.publishEvent(event.id, '');
  const page = await request('/event/' + publication.slug);
  assert.match(await page.text(), /سایر شرکت‌کننده‌ها.*دانشجویان فردوسی ورودی ۱۴۰۵/);

  const path = '/api/web-registration/' + publication.slug;
  await store.upsertUser({ id: 1, phone: '09120000000', profile: { is_fum_student: true, student_number: '0000123456' } });
  const login = await post(path + '/login', { token: await createWebRegistrationCode(db, 1, event.id) });
  const auth = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await post(path + '/quote', { quantity: 1 }, auth)).status, 409);

  await store.upsertUser({ id: 1, profile: { entrance_year: '۱۴۰۵' } });
  const quote = await (await post(path + '/quote', { quantity: 1 }, auth)).json();
  assert.equal(quote.total_price, 25000);
  assert.match(quote.tariff_label, /ورودی ۱۴۰۵/);

  const result = await post(path + '/reserve', { request_id: crypto.randomUUID(), quote }, auth);
  assert.equal(result.status, 200);
  const order = await store.getOrder((await result.json()).order_id);
  assert.equal(order.fum_student_entrance_year, 1405);
  assert.equal(order.unit_price, 25000);
});

test('online events show their format publicly and reveal the current meeting link on approved tickets', async t => {
  const { db, store, env, request } = fixture();
  t.after(() => db.close());
  env.PUBLIC_EVENT_ORGANIZER = 'Fixture';
  env.PUBLIC_EVENT_BOT_USERNAME = 'FixtureBot';
  const auth = await cookie(db, 99);
  const write = (route, method, data) => request(route, {
    method, headers: { Origin: env.PUBLIC_URL, Cookie: auth }, body: JSON.stringify(data),
  });
  const place = await store.savePlace({ name: 'سالن', address: 'نشانی سالن', capacity: 10 });
  const draft = { name: 'کارگاه آنلاین', capacity: 5, place_id: place.id, attendance_mode: 'online',
    starts_at: '2027-01-03T17:00:00+03:30', is_paid: true, price: 25000 };
  for (const invalid of ['javascript:alert(1)', 'http://example.test/meeting', 'https://user:password@example.test/meeting']) {
    assert.equal((await write('/api/events', 'POST', { ...draft, meeting_url: invalid })).status, 409);
  }
  const response = await write('/api/events', 'POST', draft);
  assert.equal(response.status, 201);
  const event = await response.json();
  assert.equal(event.place_id, null);
  assert.equal(event.meeting_url, '');
  const eventApi = '/api/events/' + event.id;

  const publication = await store.publishEvent(event.id, '');
  const publicPath = '/event/' + publication.slug;
  const webPath = '/api/web-registration/' + publication.slug;
  await store.upsertUser({ id: 1, phone: '09120000000' });
  const reservation = await store.reserve(1, event.id, 1, 'online-fixture');
  const ticketPath = '/ticket/' + reservation.tickets[0].token;
  const meetingUrl = 'https://meet.example.test/session?code=private-1';
  assert.equal((await write(eventApi, 'PATCH', { meeting_url: meetingUrl })).status, 200);
  const page = await (await request(publicPath)).text();
  assert.match(page, /نوع برگزاری[\s\S]*آنلاین/);
  assert.doesNotMatch(page, /private-1|نشانی سالن/);
  const calendar = await (await request(publicPath + '/calendar.ics')).text();
  assert.match(calendar, /LOCATION:آنلاین/);
  assert.doesNotMatch(calendar, /private-1/);
  const web = await (await request(webPath)).json();
  assert.equal(web.attendance_mode, 'online');
  assert.equal(Object.hasOwn(web, 'meeting_url'), false);
  assert.doesNotMatch(await (await request(ticketPath)).text(), /private-1|ورود به جلسهٔ آنلاین/);

  await store.submitReceipt(reservation.order.id, 1, 'receipt', 'photo', 'online-receipt');
  await store.reviewOrder(reservation.order.id, true, 99);
  const ticket = await request(ticketPath);
  assert.equal(ticket.headers.get('Cache-Control'), 'no-store');
  assert.match(await ticket.text(), /private-1.*ورود به جلسهٔ آنلاین/);
  assert.equal(await write(eventApi, 'PATCH', { meeting_url: '' }).then(r => r.status), 200);
  assert.match(await (await request(ticketPath)).text(), /لینک جلسه هنوز اعلام نشده است/);
  assert.equal(await write(eventApi, 'PATCH', { meeting_url: 'https://meet.example.test/private-2' }).then(r => r.status), 200);
  const updated = await (await request(ticketPath)).text();
  assert.match(updated, /private-2/);
  assert.doesNotMatch(updated, /private-1/);
  const physical = await (await write(eventApi, 'PATCH', { attendance_mode: 'in_person', place_id: place.id })).json();
  assert.equal(physical.meeting_url, '');
  assert.match(await (await request(ticketPath)).text(), /نشانی سالن/);
  assert.doesNotMatch(await (await request(ticketPath)).text(), /private-2/);
});

test('registration form enforces current version and stores answers with the order',async t=>{
  const {db,store,env,request}=fixture();t.after(()=>db.close());
  const event=await store.saveEvent({name:'Form fixture',capacity:2});
  await store.upsertUser({id:1,phone:'09120000000',full_name:'Applicant'});
  const form=await store.saveRegistrationForm(event.id,[{label:'سال ورود',type:'number',required:true},{label:'شرکت قبلی',type:'yesno',required:false}],99);
  await assert.rejects(store.reserve(1,event.id,1,'form-missing'),{code:'FORM_CHANGED'});
  const quote=await store.quoteOrder(1,event.id,1);
  await assert.rejects(store.reserve(1,event.id,1,'invalid',{...quote,registration_form:{revision:form.revision,answers:['abc','خیر']}}),{code:'INVALID_INPUT'});
  let updateId=40000;
  const from={id:1},chat={id:1,type:'private'};
  const say=text=>handleUpdate({update_id:++updateId,message:{from,chat,text}},env,store);
  await say('/start getTicket_'+event.id);
  assert.equal((await store.getState(1)).step,'registration_form');
  await say('۱۴۰۵');await say('خیر');await say('1');
  const state=JSON.parse((await store.getState(1)).data_json);
  assert.equal(state.registration_form.revision,form.revision);
  await handleUpdate({update_id:++updateId,callback_query:{id:'confirm-form',from,message:{chat},data:'rq:y:'+state.quote_nonce}},env,store);
  const rows=await store.listRegistrationAnswers(event.id);
  assert.equal(rows.length,1);
  assert.deepEqual(JSON.parse(rows[0].answers_json).map(x=>x.answer),['1405','خیر']);
  const path='/api/events/'+event.id+'/registration-form/export';
  assert.equal((await request(path)).status,401);
  assert.match(await (await request(path,{headers:{Cookie:await cookie(db,99)}})).text(),/1405/);
  await store.saveRegistrationForm(event.id,[{label:'پرسش جدید',type:'text',required:true}],99);
  await assert.rejects(store.reserve(1,event.id,1,'stale',{...quote,registration_form:{revision:form.revision,answers:['1405','خیر']}}),{code:'FORM_CHANGED'});
});

test('waitlist grants a temporary last seat to one user and advances on withdrawal',async t=>{
  const {db,store}=fixture();t.after(()=>db.close());
  const event=await store.saveEvent({name:'Limited event',capacity:1});
  for(let id=1;id<=4;id++)await store.upsertUser({id,phone:'09120000000'});
  const booked=await store.reserve(1,event.id,1,'waitlist-original');
  assert.equal((await store.joinWaitlist(event.id,2)).joined,true);
  assert.equal((await store.joinWaitlist(event.id,3)).joined,true);
  assert.equal((await store.joinWaitlist(event.id,2)).duplicate,true);
  await store.run("UPDATE orders SET status='cancelled' WHERE id=?",booked.order.id);
  await assert.rejects(store.reserve(4,event.id,1,'waitlist-before-offer'),{code:'EVENT_FULL'});
  await Promise.all([store.offerWaitlist(),store.offerWaitlist()]);
  assert.equal((await store.one("SELECT user_id FROM event_waitlist WHERE status='offered'")).user_id,2);
  assert.equal((await store.all("SELECT id FROM outbox WHERE dedupe_key LIKE 'waitlist:%'")).length,1);
  await assert.rejects(store.reserve(4,event.id,1,'waitlist-outsider'),{code:'EVENT_FULL'});
  await store.leaveWaitlist(event.id,2);await store.offerWaitlist();
  assert.equal((await store.one("SELECT user_id FROM event_waitlist WHERE status='offered'")).user_id,3);
  await store.reserve(3,event.id,1,'waitlist-accepted');
  assert.equal((await store.one("SELECT status FROM event_waitlist WHERE user_id=3")).status,'accepted');
  assert.equal((await store.getEvent(event.id)).remaining,0);
});

test('certificates are issued once for checked-in attendees and can be revoked',async t=>{
  const {db,store,env,request}=fixture();t.after(()=>db.close());
  const event=await store.saveEvent({name:'Workshop',capacity:3});
  await store.upsertUser({id:1,full_name:'Present attendee',phone:'09120000000'});
  await store.upsertUser({id:2,full_name:'Absent attendee',phone:'09120000001'});
  const ticket=(await store.reserve(1,event.id,1,'certificate-1')).tickets[0];
  await store.reserve(2,event.id,1,'certificate-2');
  await store.checkIn(ticket.token,99);
  const owner=await cookie(db,99), path='/api/events/'+event.id+'/certificates';
  const call=(route,method='GET',auth=owner)=>request(route,{method,headers:{Cookie:auth,Origin:env.PUBLIC_URL}});
  assert.equal((await call(path,'POST','')).status,401);
  assert.equal((await (await call(path,'POST')).json()).issued,1);
  assert.equal((await (await call(path,'POST')).json()).issued,0);
  const [certificate]=await (await call(path)).json();
  const publicPath='/certificate/'+certificate.token;
  assert.match(await (await request(publicPath)).text(),/Present attendee/);
  assert.equal((await request('/certificate/'+'0'.repeat(48))).status,404);
  await store.undoCheckIn(ticket.token,99);
  assert.doesNotMatch(await (await request(publicPath)).text(),/Present attendee/);
  await store.checkIn(ticket.token,99);
  assert.equal((await call(path+'/'+certificate.token,'DELETE')).status,200);
  assert.doesNotMatch(await (await request(publicPath)).text(),/Present attendee/);
});

test('calendar is public only for published events and reminders are opt-in and deduplicated',async t=>{
  const {db,store,env,request}=fixture();t.after(()=>db.close());
  env.PUBLIC_EVENT_ORGANIZER='Association';env.PUBLIC_EVENT_BOT_USERNAME='FixtureBot';
  const start=new Date(Date.now()+3600000).toISOString();
  const event=await store.saveEvent({name:'Workshop, test',capacity:2,starts_at:start,description:'Internal note'});
  const published=await store.publishEvent(event.id,'');
  const route='/event/'+published.slug+'/calendar.ics';
  const response=await request(route);
  assert.equal(response.status,200);const calendar=await response.text();
  assert.match(calendar,/BEGIN:VCALENDAR/);assert.match(calendar,/SUMMARY:Workshop\\, test/);assert.doesNotMatch(calendar,/Internal note/);
  await store.upsertUser({id:1,phone:'09120000000'});
  await store.upsertUser({id:2,phone:'09120000001'});
  assert.equal(await store.setEventReminder(event.id,2,true),false);
  await store.reserve(1,event.id,1,'calendar-1');
  assert.equal(await store.setEventReminder(event.id,1,true),true);
  const epoch=Math.floor(Date.now()/1000);
  await store.queueEventReminders(epoch);await store.queueEventReminders(epoch);
  assert.equal((await store.all("SELECT * FROM outbox WHERE dedupe_key LIKE 'reminder:%'")).length,1);
  await store.setEventReminder(event.id,1,false);
  await store.queueEventReminders(epoch);
  assert.equal((await store.all("SELECT * FROM outbox WHERE dedupe_key LIKE 'reminder:%'")).length,0);
  await store.unpublishEvent(event.id);assert.equal((await request(route)).status,404);
});

test('event team roles isolate registration, attendance, export and existing sessions', async t=>{
  const {db,store,env,request}=fixture();t.after(()=>db.close());
  const first=await store.saveEvent({name:'First',capacity:2});
  const second=await store.saveEvent({name:'Second',capacity:2});
  await store.upsertUser({id:1,full_name:'First attendee',phone:'09120000000'});
  await store.upsertUser({id:2,full_name:'Other attendee',phone:'09120000001'});
  const a=(await store.reserve(1,first.id,1,'team-a')).tickets[0];
  const b=(await store.reserve(2,second.id,1,'team-b')).tickets[0];
  const owner=await cookie(db,99),manager=await cookie(db,10),checker=await cookie(db,11);
  const call=(path,auth=owner,method='GET',data)=>request(path,{method,headers:{Cookie:auth,Origin:env.PUBLIC_URL},body:data===undefined?undefined:JSON.stringify(data)});
  const base='/api/event-team/'+first.id;
  for(const [user_id,role] of [[10,'manager'],[11,'checkin']]){
    assert.equal((await call(base+'/members',owner,'POST',{user_id,role,expires_at:Math.floor(Date.now()/1000)+3600})).status,200);
  }
  assert.equal((await call('/api/me',manager)).status,200);
  await handleUpdate({update_id:30000,message:{from:{id:10},chat:{id:10,type:'private'},text:'/admin'}},env,store);
  const outbound=await store.one("SELECT payload FROM outbox WHERE dedupe_key='update:30000:reply'");
  assert.match(JSON.parse(outbound.payload).reply_markup.inline_keyboard[0][0].url,/\/event-team.html#login=/);
  assert.deepEqual((await (await call('/api/event-team/events',manager)).json()).map(e=>e.id),[first.id]);
  assert.equal((await call('/api/users',manager)).status,403);
  assert.equal((await call('/api/check-in',checker,'POST',{token:b.token})).status,403);
  assert.equal((await call(base+'/check-in',checker,'POST',{token:b.token})).status,409);
  assert.equal((await call(base+'/check-in',checker,'POST',{token:a.token})).status,200);
  assert.equal((await call(base+'/export',checker)).status,403);
  assert.equal((await call('/api/event-team/'+second.id+'/export',manager)).status,404);
  const exported=await (await call(base+'/export',manager)).text();
  assert.match(exported,/First attendee/);assert.doesNotMatch(exported,/Other attendee/);
  assert.equal((await call(base+'/registration',manager,'PATCH',{active:false})).status,200);
  assert.equal((await store.getEvent(first.id)).active,0);
  assert.equal((await store.getEvent(second.id)).active,1);
  assert.equal((await call(base+'/members/10',owner,'DELETE')).status,200);
  assert.equal((await call('/api/me',manager)).status,401);
  await store.run('UPDATE event_access SET expires_at=unixepoch()-1 WHERE user_id=11');
  assert.equal((await call('/api/me',checker)).status,401);
});

test('public event pages require explicit publication and follow live registration status', async t => {
  const { db, env, store, request } = fixture();
  t.after(() => db.close());
  const place = await store.savePlace({ name: 'تالار', address: 'نشانی عمومی', capacity: 1 });
  const event = await store.saveEvent({
    name: 'کارگاه & گفتگو', description: 'توضیحات داخلی', payment_instructions: 'اطلاعات واریز خصوصی',
    place_id: place.id, active: 0, capacity: 1, starts_at: '2040-05-01T10:00:00Z',
    poster_url: 'https://example.test/hidden-poster.png',
  });
  const path = `/api/events/${event.id}/publication`;
  const owner = await cookie(db, 99);
  const patch = (data, auth = owner) => request(path, {
    method: 'PATCH', headers: { Cookie: auth, Origin: env.PUBLIC_URL }, body: JSON.stringify(data),
  });
  assert.equal((await patch({ published: true })).status, 404);
  env.PUBLIC_EVENT_ORGANIZER = 'انجمن نمونه';
  env.PUBLIC_EVENT_BOT_USERNAME = 'ExampleAssociationBot';
  assert.equal((await patch({ published: true }, '')).status, 401);
  await store.setAdmin(5, 'checkin');
  assert.equal((await patch({ published: true }, await cookie(db, 5))).status, 403);
  assert.deepEqual(await (await request(path, { headers: { Cookie: owner } })).json(), { published: false, summary: '', path: null });
  assert.equal((await patch({ published: true })).status, 409);

  await store.saveEvent({ active: 1 }, event.id);
  assert.equal(await store.getPublicEvent('0'.repeat(32)), null);
  const saved = await patch({ published: true, summary: 'معرفی عمومی <کارگاه>' });
  assert.equal(saved.status, 200);
  const published = await saved.json();
  assert.match(published.path, /^\/event\/[0-9a-f]{32}$/);
  const opened = await request(published.path);
  const markup = await opened.text();
  assert.equal(opened.status, 200);
  assert.equal(opened.headers.get('Cache-Control'), 'no-store');
  assert.match(markup, /کارگاه &amp; گفتگو/);
  assert.match(markup, /معرفی عمومی &lt;کارگاه&gt;/);
  assert.match(markup, /نشانی عمومی/);
  assert.match(markup, /رایگان/);
  assert.match(markup, /ساعت ۱۳:۳۰/);
  assert.match(markup, new RegExp(`https://t.me/ExampleAssociationBot\\?start=getTicket_${event.id}`));
  assert.doesNotMatch(markup, /توضیحات داخلی|اطلاعات واریز خصوصی|hidden-poster/);
  const head = await request(published.path, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');

  await store.upsertUser({ id: 1, phone: '09120000000', full_name: 'شرکت‌کننده آزمایشی' });
  await store.reserve(1, event.id, 1, 'last-seat');
  const full = await (await request(published.path)).text();
  assert.match(full, /ظرفیت تکمیل است/);
  assert.doesNotMatch(full, /ثبت‌نام در تلگرام|شرکت‌کننده آزمایشی|09120000000/);
  await store.saveEvent({ registration_closes_at: 1700000000 }, event.id);
  assert.match(await (await request(published.path)).text(), /مهلت ثبت‌نام پایان یافته است/);
  await store.saveEvent({ active: 0 }, event.id);
  assert.match(await (await request(published.path)).text(), /ثبت‌نام متوقف است/);

  assert.equal((await patch({ published: false })).status, 200);
  assert.equal((await request(published.path)).status, 404);
  await store.saveEvent({ active: 1 }, event.id);
  const again = await patch({ published: true, summary: 'معرفی تازه' });
  assert.equal((await again.json()).path, published.path);
  const snapshot = await request('/api/backup', { headers: { Cookie: owner } });
  assert.equal(snapshot.status, 200);
  assert.ok((await snapshot.json()).tables.event_publications.some(row => row.event_id === event.id && row.published === 1));
  await store.deleteEvent(event.id);
  assert.equal((await request(published.path)).status, 404);
});

test('team registration keeps another event receipt segregated and issues one ticket for one team fee', async t => {
  const { db, env, store, request } = fixture();
  t.after(() => db.close());
  env.VERIFICATION_CHAT = '-10099';
  await store.upsertUser({ id: 1, phone: '09123456789', full_name: 'سرپرست تیم' });
  const event = await store.saveEvent({ name: 'مسابقه تیمی', capacity: 3, is_paid: true, price: 14000, team_registration: true,
    registration_closes_at: Math.floor(Date.now() / 1000) + 3600 });
  const regular = await store.saveEvent({ name: 'کارگاه عادی', capacity: 3, is_paid: true, price: 9000 });
  const { order: normal } = await store.reserve(1, regular.id, 1, 'regular-reservation');
  await assert.rejects(() => store.reserve(1, event.id, 1, 'ordinary-bypass'), { code: 'INVALID_INPUT' });
  const from = { id: 1 }, chat = { id: 1, type: 'private' };
  let updateId = 0, messageId = 200;
  const say = fields => handleUpdate({ update_id: ++updateId, message: { from, chat, ...fields } }, env, store);
  const click = data => handleUpdate({ update_id: ++updateId, callback_query: {
    id: 'callback-' + updateId, data, from, message: { chat, message_id: 50 },
  } }, env, store);
  const outbound = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).endsWith('/getFile')) return Response.json({ ok: true, result: { file_path: 'documents/team.pdf', file_size: 12 } });
    if (String(url).endsWith('/documents/team.pdf')) return new Response('%PDF-1.6\nfile');
    const sent = JSON.parse(options.body);
    assert.equal('_filePrompt' in sent, false);
    const result = { message_id: ++messageId };
    outbound.push({ ...sent, message_id: result.message_id });
    return Response.json({ ok: true, result });
  });
  const pdf = (fileId, fileName) => ({ file_id: fileId, file_name: fileName, file_size: 12, mime_type: 'application/pdf' });
  await click(`register:${event.id}`);
  await say({ text: 'تیم مدار' });
  await say({ text: 'عضو اول' });
  await processOutbox(env, 20);
  const docPrompt = outbound.find(item => item.reply_markup?.force_reply && item.text.startsWith('📎'));
  assert.ok(docPrompt?.message_id);
  await click(`p:${normal.id}`);
  await processOutbox(env, 20);
  await store.setState(1, 'payment_receipt', { order_id: normal.id });
  await say({ document: pdf('unbound-file', 'design.pdf') });
  assert.equal((await store.getOrder(normal.id)).status, 'reserved');
  await processOutbox(env, 20);
  const normalPrompt = outbound.findLast(item => item.reply_markup?.force_reply && item.text.includes(regular.name));
  assert.ok(normalPrompt?.message_id);
  await say({ document: pdf('technical-file', 'design.pdf'), reply_to_message: { message_id: docPrompt.message_id } });
  assert.equal((await store.getOrder(normal.id)).status, 'reserved');
  const draft = await store.one('SELECT * FROM team_registrations WHERE event_id=?', event.id);
  assert.equal(draft.document_file_id, 'technical-file');
  await processOutbox(env, 20);
  const summary = outbound.findLast(item => item.text?.includes('خلاصهٔ ثبت‌نام تیمی'));
  const confirm = summary.reply_markup.inline_keyboard[0][0].callback_data;
  await click(confirm);
  await click(confirm);
  await processOutbox(env, 25);
  const [booked] = await store.listOrders({ eventId: event.id });
  assert.equal(booked.quantity, 2);
  assert.equal(orderAmount(booked), 14000);
  assert.equal((await store.getOrder(booked.id)).tickets.length, 1);
  const teamPrompt = outbound.findLast(item => item.reply_markup?.force_reply && item.text.includes(event.name) && item.text.includes('راهنمای واریز'));
  assert.ok(teamPrompt?.message_id);
  await say({ document: pdf('team-receipt', 'payment.pdf'), reply_to_message: { message_id: teamPrompt.message_id } });
  assert.equal((await store.getOrder(normal.id)).status, 'reserved');
  assert.equal((await store.getOrder(booked.id)).receipt_file_id, 'team-receipt');
  await say({ document: pdf('normal-receipt', 'receipt.pdf'), reply_to_message: { message_id: normalPrompt.message_id } });
  assert.equal((await store.getOrder(normal.id)).receipt_file_id, 'normal-receipt');
  assert.equal((await store.one('SELECT document_file_id FROM team_registrations WHERE id=?', draft.id)).document_file_id, 'technical-file');

  await store.setAdmin(7, 'checkin');
  const teamPath = '/api/orders/' + booked.id + '/team';
  assert.equal((await request(teamPath + '/document')).status, 401);
  const checkin = await cookie(db, 7);
  assert.equal((await request(teamPath + '/document', { headers: { Cookie: checkin } })).status, 403);
  const auth = await cookie(db, 99);
  const file = await request(teamPath + '/document', { headers: { Cookie: auth } });
  assert.equal(file.headers.get('Content-Type'), 'application/pdf');
  assert.match(file.headers.get('Content-Disposition'), /^attachment/);
  assert.equal(await file.text(), '%PDF-1.6\nfile');
  const approved = await store.reviewOrder(booked.id, true, 99);
  assert.equal(orderAmount(approved), 14000);
  assert.equal(approved.tickets.length, 1);
  assert.match(await (await request('/ticket/' + approved.tickets[0].token)).text(), /بلیت تیمی · ۲ نفر/);

  const teams = new TeamRegistrations(store);
  await assert.rejects(() => teams.getOrderTeam(booked.id, 2), { code: 'NOT_FOUND' });
  await click(`tm:add:${booked.id}`);
  await say({ text: 'عضو دوم' });
  assert.equal((await store.getEvent(event.id)).remaining, 0);
  await processOutbox(env, 20);
  const roster = outbound.findLast(item => item.reply_markup?.inline_keyboard?.flat().some(item => item.callback_data?.startsWith('tm:remove:')));
  const remove = roster.reply_markup.inline_keyboard.flat().find(item => item.text.includes('عضو دوم')).callback_data;
  await click(remove);
  await processOutbox(env, 20);
  const deleteMember = outbound.findLast(item => item.reply_markup?.inline_keyboard?.[0][0]?.callback_data?.startsWith('tm:delete:'));
  await click(deleteMember.reply_markup.inline_keyboard[0][0].callback_data);
  assert.equal((await store.getEvent(event.id)).remaining, 1);
  const before = await teams.getOrderTeam(booked.id, 1);
  await store.saveEvent({ registration_closes_at: Math.floor(Date.now() / 1000) - 30 }, event.id);
  await assert.rejects(() => teams.changeMembers(before, [], 1), { code: 'TEAM_EDIT_UNAVAILABLE' });
  const response = await request(teamPath, { method: 'PATCH', headers: { Origin: env.PUBLIC_URL, Cookie: auth },
    body: JSON.stringify({ expected: before.members_json, teammates: [] }) });
  assert.equal(response.status, 200);
  assert.equal((await store.getEvent(event.id)).remaining, 2);
  const after = await store.getOrder(booked.id);
  assert.equal(after.status, 'approved');
  assert.equal(after.tickets[0].id, approved.tickets[0].id);
  assert.equal(orderAmount(after), 14000);
  const support = await store.submitSupportMessage(booked.id, 1, { text: 'درخواست اصلاح اعضا', requestKey: 'team-support' });
  assert.equal((await store.getSupportTicket(support, 1)).order_id, booked.id);
});

test('team roster and seat accounting roll back together when capacity is full', async t => {
  const { db, store } = fixture();
  t.after(() => db.close());
  const event = await store.saveEvent({ name: 'مسابقه', capacity: 2, is_paid: true, price: 9000, team_registration: true,
    registration_closes_at: Math.floor(Date.now() / 1000) + 3600 });
  const teams = new TeamRegistrations(store);
  const ids = [];
  for (const id of [1, 2]) {
    await store.upsertUser({ id, phone: '09123456789', full_name: 'سرپرست ' + id });
    let draft = await teams.openDraft(event.id, await store.getUser(id));
    draft = await teams.saveDraft(draft, { name: 'تیم ' + id, teammates: [] });
    await db.prepare('UPDATE team_registrations SET document_prompt_id=? WHERE id=?').bind(100 + id, draft.id).run();
    draft = await teams.receiveDocument(draft.id, id, 100 + id, { file_id: 'doc-' + id, file_name: 'design.pdf', file_size: 10, mime_type: 'application/pdf' });
    const { order } = await store.reserve(id, event.id, 1, 'new-team-' + id, null, null, draft);
    await store.submitReceipt(order.id, id, 'receipt-' + id);
    await store.reviewOrder(order.id, true, 99);
    ids.push(order.id);
  }
  const first = await teams.getOrderTeam(ids[0], 1);
  await assert.rejects(() => teams.changeMembers(first, ['عضو تازه'], 1), { code: 'EVENT_FULL' });
  assert.equal((await teams.getOrderTeam(ids[0], 1)).members_json, first.members_json);
  assert.equal((await store.getOrder(ids[0])).quantity, 1);
  assert.equal((await store.getEvent(event.id)).remaining, 0);
});

test('Peyda routes serve only the configured font weights with GET/HEAD and fallback to local assets', async t => {
  const { db, env, request } = fixture();
  t.after(() => db.close());
  const bytes = Uint8Array.of(0, 1, 0, 0);
  const get = t.mock.fn(async key => key === 'Peyda-Regular.ttf' ? bytes.buffer : null);
  env.WEB_FONTS = { get };
  const path = '/fonts/peyda/Peyda-Regular.ttf';
  const font = await request(path);
  assert.equal(font.status, 200);
  assert.equal(font.headers.get('Content-Type'), 'font/ttf');
  assert.equal(font.headers.get('Cache-Control'), 'public, max-age=86400');
  assert.deepEqual(new Uint8Array(await font.arrayBuffer()), bytes);
  const head = await request(path, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('Content-Type'), 'font/ttf');
  assert.equal(head.headers.get('Content-Length'), '4');
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.equal((await request('/fonts/peyda/Peyda-Unknown.ttf')).status, 404);
  assert.equal(get.mock.calls.length, 2);
  assert.equal(await (await request('/fonts/peyda/Peyda-Bold.ttf')).text(), 'asset');
});

test('Lahzeh routes serve only the configured font weights and preserve local assets', async t => {
  const { db, env, request } = fixture();
  t.after(() => db.close());
  const bytes = Uint8Array.of(0, 1, 0, 0);
  const get = t.mock.fn(async key => key === 'Lahzeh-Regular.ttf' ? bytes.buffer : null);
  env.WEB_FONTS = { get };
  const path = '/fonts/lahzeh/Lahzeh-Regular.ttf';
  const font = await request(path);
  assert.equal(font.headers.get('Content-Type'), 'font/ttf');
  assert.equal(font.headers.get('Cache-Control'), 'public, max-age=86400');
  assert.deepEqual(new Uint8Array(await font.arrayBuffer()), bytes);
  const head = await request(path, { method: 'HEAD' });
  assert.equal(head.headers.get('Content-Length'), '4');
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.equal((await request('/fonts/lahzeh/Lahzeh-Unknown.ttf')).status, 404);
  assert.equal((await request('/fonts/abar-high/AbarHigh-Regular.ttf')).status, 404);
  assert.equal(get.mock.calls.length, 2);
  assert.equal(await (await request('/fonts/lahzeh/Lahzeh-Bold.ttf')).text(), 'asset');
});

test('one time login consumed once and secret only stored hashed', async () => {
  const { db } = fixture(); const code = await createLoginCode(db, 99);
  const stored = await db.prepare('SELECT token_hash FROM login_codes').first(); assert.equal(stored.token_hash, await digest(code));
  assert.ok(await exchangeLogin(db, code)); assert.equal(await exchangeLogin(db, code), null); db.close();
});
test('admin API requires session and trusted Origin for mutations', async () => {
  const { db, request } = fixture(); assert.equal((await request('/api/users')).status, 401);
  const auth = await cookie(db, 99);
  assert.equal((await request('/api/places', { method: 'POST', headers: { Cookie: auth, Origin: 'https://evil.test' }, body: '{}' })).status, 403);
  assert.equal((await request('/api/places', { method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' }, body: JSON.stringify({ name: 'سالن', capacity: 10 }) })).status, 201);
  db.close();
});
test('role revocation immediately invalidates existing sessions and checkin role cannot read users', async () => {
  const { db, store, request } = fixture(); await store.setAdmin(7, 'checkin'); const auth = await cookie(db, 7);
  assert.equal((await request('/api/users', { headers: { Cookie: auth } })).status, 403);
  assert.equal((await request('/api/me', { headers: { Cookie: auth } })).status, 200);
  await store.removeAdmin(7); assert.equal((await request('/api/me', { headers: { Cookie: auth } })).status, 401); db.close();
});
test('late payment approval checks access, claims available capacity and sends one ticket notification', async t => {
  const { db, env, store, request } = fixture();
  t.after(() => db.close());
  await store.upsertUser({ id: 1, phone: '09123456789' });
  await store.upsertUser({ id: 2, phone: '09223456789' });
  await store.setAdmin(7, 'checkin');
  await store.setAdmin(8, 'admin');
  const event = await store.saveEvent({ name: 'کارگاه', capacity: 2, max_per_user: 2, is_paid: 1, price: 1000 });
  const { order, tickets } = await store.reserve(1, event.id, 2, 'late');
  await db.prepare("UPDATE orders SET status='expired' WHERE id=?").bind(order.id).run();
  await db.prepare('DELETE FROM tickets WHERE id=?').bind(tickets[1].id).run();
  const { order: replacement } = await store.reserve(2, event.id, 1, 'replacement');
  const path = '/api/orders/' + order.id + '/approve-expired-payment';
  const approve = (auth, confirmed) => request(path, {
    method: 'POST', headers: { Origin: env.PUBLIC_URL, ...(auth ? { Cookie: auth } : {}) },
    body: JSON.stringify({ confirmed }),
  });
  assert.equal((await approve(null, true)).status, 401);
  assert.equal((await approve(await cookie(db, 7), true)).status, 403);
  const auth = await cookie(db, 8);
  assert.equal((await approve(auth, false)).status, 400);
  const full = await approve(auth, true);
  assert.equal(full.status, 409);
  assert.equal((await full.json()).code, 'EVENT_FULL');
  await store.cancelOrder(replacement.id, 2);

  db.exec("CREATE TRIGGER reject_late_notification BEFORE INSERT ON outbox WHEN NEW.method='__notify_late_payment' BEGIN SELECT RAISE(ABORT,'test failure'); END;");
  assert.equal((await approve(auth, true)).status, 500);
  assert.equal((await store.getOrder(order.id)).status, 'expired');
  assert.equal((await store.getOrder(order.id)).tickets.length, 1);
  db.exec('DROP TRIGGER reject_late_notification;');
  const results = await Promise.all([approve(auth, true), approve(auth, true)]);
  assert.ok(results.every(response => response.status === 200));
  const approved = await Promise.all(results.map(response => response.json()));
  assert.deepEqual(approved.map(result => result.already_reviewed).sort(), [false, true]);
  assert.ok(approved.every(result => result.tickets.length === 2 && result.tickets.some(item => item.id === tickets[0].id)));
  assert.equal((await store.getEvent(event.id)).remaining, 0);
  assert.equal((await store.one("SELECT COUNT(*) AS n FROM audit_log WHERE action='approve_expired_payment'")).n, 1);

  const sent = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    sent.push(JSON.parse(options.body));
    return Response.json({ ok: true });
  };
  try { await processOutbox(env); } finally { globalThis.fetch = original; }
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chat_id, 1);
  assert.match(sent[0].text, /بلیت برای شما صادر شد/);
  const buttons = sent[0].reply_markup.inline_keyboard.flat();
  assert.equal(buttons.length, 2);
  assert.equal((await request(new URL(buttons[0].url).pathname)).status, 200);
});

test('event statistics count distinct registrants, checked-in tickets and live reservations', async t => {
  const { db, store, request } = fixture();
  t.after(() => db.close());
  for (let id = 1; id <= 5; id++) await store.upsertUser({ id, phone: '09123456789' });
  await store.upsertUser({ id: 1, full_name: 'سارا احمدی راد' });
  await store.upsertUser({ id: 2, first_name: 'رضا', last_name: 'کریمی' });
  const event = await store.saveEvent({ name: 'کارگاه', capacity: 12, max_per_user: 5, is_paid: 1, price: 1000 });
  const empty = await store.saveEvent({ name: 'رویداد آینده', capacity: 3 });
  const archived = await store.saveEvent({ name: 'بایگانی', capacity: 10 });
  await store.deleteEvent(archived.id);

  const approve = async (userId, quantity, key) => {
    const { order, tickets } = await store.reserve(userId, event.id, quantity, key);
    await store.submitReceipt(order.id, userId, 'receipt-' + key);
    await store.reviewOrder(order.id, true, 99);
    return tickets;
  };
  const tickets = await approve(1, 2, 'first');
  await approve(1, 1, 'second');
  await approve(2, 2, 'another-user');
  for (const ticket of tickets) await store.checkIn(ticket.token, 99);
  const pending = await store.reserve(3, event.id, 2, 'pending');
  await store.submitReceipt(pending.order.id, 3, 'pending-receipt');
  await store.reserve(4, event.id, 1, 'held');
  const expired = await store.reserve(5, event.id, 2, 'expired');
  await db.prepare('UPDATE orders SET expires_at=unixepoch()-1 WHERE id=?').bind(expired.order.id).run();
  await store.expireOrders();
  await store.reserve(5, empty.id, 1, 'other-event');

  const path = '/api/events?limit=1';
  assert.equal((await request(path)).status, 401);
  await store.setAdmin(7, 'checkin');
  assert.equal((await request(path, { headers: { Cookie: await cookie(db, 7) } })).status, 403);
  const headers = { Cookie: await cookie(db, 99) };
  const firstPage = await request(path, { headers });
  assert.equal(firstPage.status, 200);
  const [emptyStats] = await firstPage.json();
  assert.equal(emptyStats.id, empty.id);
  assert.equal(emptyStats.remaining, empty.capacity - 1);
  assert.equal(emptyStats.registered_users, 1);
  assert.equal(emptyStats.checked_in_tickets, 0);

  const secondPage = await request(path + '&offset=1', { headers });
  assert.equal(secondPage.status, 200);
  const [stats] = await secondPage.json();
  assert.equal(stats.id, event.id);
  assert.equal(stats.registered_users, 2);
  assert.equal(stats.approved_tickets, 5);
  assert.equal(stats.checked_in_tickets, 2);
  assert.equal(stats.held_tickets, 3);
  assert.equal(stats.occupied, 8);
  assert.equal(stats.remaining, 4);

  const exportPath = '/api/export/confirmed-participants';
  const selectedPath = exportPath + '?audienceKey=current%3A' + event.id;
  assert.equal((await request(selectedPath)).status, 401);
  assert.equal((await request(selectedPath, { headers: { Cookie: await cookie(db, 7) } })).status, 403);
  const exported = await request(selectedPath, { headers });
  assert.match(exported.headers.get('Content-Disposition'), /confirmed-participants.csv/);
  const selectedRows = (await exported.text()).split('\r\n');
  assert.equal(selectedRows[0], '"id","first_name","last_name","username","phone","full_name"');
  assert.deepEqual(selectedRows.slice(1).map(row => row.split(',')[0]).sort(), ['"1"', '"2"']);
  assert.ok(selectedRows.find(row => row.startsWith('"1",')).endsWith('"سارا احمدی راد"'));
  assert.ok(selectedRows.find(row => row.startsWith('"2",')).endsWith('"رضا کریمی"'));
  const allRows = (await (await request(exportPath, { headers })).text()).split('\r\n');
  assert.deepEqual(allRows.slice(1).map(row => row.split(',')[0]).sort(), ['"1"', '"2"', '"5"']);
});
test('registration cutoff rejects a stale quote and leaves prior orders payable', async t => {
  const { db, store, request } = fixture();
  t.after(() => db.close());
  const headers = { Cookie: await cookie(db, 99), Origin: 'https://example.test' };
  const registrationClosesAt = Math.floor(Date.now() / 1000) + 3600;
  const created = await request('/api/events', { method: 'POST', headers, body: JSON.stringify({
    name: 'کارگاه', capacity: 4, is_paid: 1, price: 1000, registration_closes_at: registrationClosesAt,
  }) });
  assert.equal(created.status, 201);
  const event = await created.json();
  assert.equal(event.registration_closes_at, registrationClosesAt);
  for (const id of [1, 2]) await store.upsertUser({ id, phone: '09123456789' });
  const { order } = await store.reserve(1, event.id, 1, 'existing-hold');
  const quote = await store.quoteOrder(2, event.id, 1);
  await store.saveEvent({ registration_closes_at: 1 }, event.id);
  assert.equal((await store.listEvents({ activeOnly: true })).length, 0);
  assert.equal((await store.stats()).active_events, 0);
  await assert.rejects(store.reserve(2, event.id, 1, 'stale-quote', quote), { code: 'EVENT_INACTIVE' });
  assert.equal((await store.submitReceipt(order.id, 1, 'receipt')).status, 'pending');
  assert.equal((await store.reviewOrder(order.id, true, 99)).status, 'approved');
  const changed = await request('/api/events/' + event.id, { method: 'PATCH', headers, body: '{"registration_closes_at":null}' });
  assert.equal(changed.status, 200);
  assert.equal((await changed.json()).registration_open, 1);
});
test('event creation and editing save question settings with the event', async t => {
  const { db, store, request } = fixture();
  t.after(() => db.close());
  await store.setAdmin(7, 'checkin');
  await store.setAdmin(8, 'admin');
  const headers = { Cookie: await cookie(db, 8), Origin: 'https://example.test' };
  const write = (method, path, data, auth = headers) => request(path, { method, headers: auth, body: JSON.stringify(data) });
  const events = '/api/events';
  const closesAt = Math.floor(Date.now() / 1000) + 3600;
  const question_settings = { enabled: true, closes_at: closesAt, max_questions: 2 };
  const input = { name: 'گفت‌وگو با مهمان', capacity: 12, question_settings };

  const checkin = { ...headers, Cookie: await cookie(db, 7) };
  assert.equal((await write('POST', events, input, checkin)).status, 403);
  assert.equal((await write('POST', events, { ...input, question_settings: { ...question_settings, closes_at: 1 } })).status, 409);
  assert.deepEqual(await store.listEventsWithRegistrationStats(), []);

  const created = await write('POST', events, input);
  assert.equal(created.status, 201);
  const event = await created.json();
  assert.deepEqual(event.question_settings, { ...question_settings, enabled: 1 });
  const [listed] = await (await request(events, { headers })).json();
  assert.equal(listed.id, event.id);
  assert.equal(listed.questions_enabled, 1);
  assert.equal(listed.questions_closes_at, closesAt);
  assert.equal(listed.questions_max, 2);

  const path = events + '/' + event.id;
  assert.equal((await write('PATCH', path, { name: 'ویرایش نام', question_settings: { ...question_settings, max_questions: 4 } })).status, 409);
  assert.equal((await store.getEvent(event.id)).name, input.name);
  assert.equal((await write('PATCH', path, { active: false })).status, 200);
  assert.equal((await store.getEventQuestionSettings(event.id)).enabled, 1);

  const edited = await write('PATCH', path, { name: 'ویرایش نام', question_settings: { ...question_settings, enabled: false, max_questions: 1 } });
  assert.equal(edited.status, 200);
  const updated = await edited.json();
  assert.equal(updated.name, 'ویرایش نام');
  assert.deepEqual({ ...await store.getEventQuestionSettings(event.id) }, {
    id: event.id, name: updated.name, enabled: 0, closes_at: closesAt, max_questions: 1,
  });
});
test('the panel saves an optional event end, validates its order, and lets admins clear it', async t => {
  const { db, request } = fixture();
  t.after(() => db.close());
  const headers = { Cookie: await cookie(db, 99), Origin: 'https://example.test' };
  const write = (path, body, method = 'POST') => request(path, { method, headers, body: JSON.stringify(body) });
  const events = '/api/events';
  const start = '2026-12-03T23:30:00+03:30';
  const end = '2026-12-04T01:15:00+03:30';
  const input = { name: 'نشست شبانه', capacity: 10, starts_at: start };

  const noStart = await write(events, { ...input, starts_at: '', ends_at: end });
  assert.equal(noStart.status, 409);
  const sameTime = await write(events, { ...input, ends_at: start });
  assert.equal(sameTime.status, 409);
  const created = await write(events, { ...input, ends_at: end });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const path = events + '/' + id;

  const readEvent = async () => (await (await request(events, { headers })).json()).find(item => item.id === id);
  assert.equal((await readEvent()).ends_at, end);
  assert.equal((await write(path, { ends_at: 'invalid' }, 'PATCH')).status, 409);
  assert.equal((await write(path, { starts_at: end }, 'PATCH')).status, 409);
  assert.equal((await write(path, { active: false }, 'PATCH')).status, 200);
  assert.equal((await readEvent()).ends_at, end);
  assert.equal((await write(path, { ends_at: '' }, 'PATCH')).status, 200);
  assert.equal((await readEvent()).ends_at, '');
});
test('only panel admins can manage and download selected event questions', async t => {
  const { db, store, request } = fixture();
  t.after(() => db.close());
  await store.upsertUser({ id: 1, phone: '09123456789', first_name: 'SenderName' });
  await store.setAdmin(7, 'checkin');
  await store.setAdmin(8, 'admin');
  const event = await store.saveEvent({ name: 'گفت‌وگوی صنعت', capacity: 2 });
  const other = await store.saveEvent({ name: 'رویداد دیگر', capacity: 2 });
  await store.reserve(1, event.id, 1, 'registered');
  const path = `/api/events/${event.id}/questions`;
  const checkin = { Cookie: await cookie(db, 7) };
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path + '/export')).status, 401);
  assert.equal((await request(path, { headers: checkin })).status, 403);
  assert.equal((await request(path + '/export', { headers: checkin })).status, 403);

  const admin = { Cookie: await cookie(db, 8), Origin: 'https://example.test' };
  const patch = (url, body) => request(url, { method: 'PATCH', headers: admin, body: JSON.stringify(body) });
  const initial = await (await request(path, { headers: admin })).json();
  assert.equal(initial.enabled, 0);
  assert.equal(initial.closes_at, null);
  assert.equal((await patch(path, { enabled: true, closes_at: 1 })).status, 409);
  const closesAt = Math.floor(Date.now() / 1000) + 3600;
  assert.equal((await patch(path, { enabled: true, closes_at: closesAt })).status, 200);
  await store.submitEventQuestion(event.id, 1, 'نقش دانشجویان در صنعت چیست؟', 'chosen');
  await store.submitEventQuestion(event.id, 1, 'پرسش دیگر برای مهمان', 'unselected');
  const page = await (await request(path + '?limit=1&offset=1', { headers: admin })).json();
  assert.equal(page.closes_at, closesAt);
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].question, 'نقش دانشجویان در صنعت چیست؟');
  assert.equal('user_id' in page.items[0], false);
  const { id } = page.items[0];
  assert.equal((await patch(`/api/events/${other.id}/questions/${id}`, { selected: true })).status, 409);
  const messagesBeforeReview = await store.one('SELECT COUNT(*) AS count FROM outbox');
  assert.equal((await patch(path + '/' + id, { selected: true, topic: 'فرصت‌های شغلی' })).status, 200);
  const approved = await (await request(path + '?status=approved', { headers: admin })).json();
  const pending = await (await request(path + '?status=pending', { headers: admin })).json();
  assert.deepEqual(approved.items.map(item => item.id), [id]);
  assert.deepEqual(pending.items.map(item => item.question), ['پرسش دیگر برای مهمان']);
  assert.deepEqual(await store.one('SELECT COUNT(*) AS count FROM outbox'), messagesBeforeReview);
  const exportResponse = await request(path + '/export', { headers: admin });
  assert.equal(exportResponse.status, 200);
  assert.match(exportResponse.headers.get('Content-Disposition'), /attachment.*questions\.txt/);
  assert.equal(exportResponse.headers.get('Cache-Control'), 'no-store');
  const output = await exportResponse.text();
  assert.match(output, /فرصت‌های شغلی[\s\S]+نقش دانشجویان در صنعت چیست/);
  assert.doesNotMatch(output, /SenderName|09123456789|پرسش دیگر/);
  assert.equal((await patch(path + '/' + id, { selected: false, topic: 'فرصت‌های شغلی' })).status, 200);
  const updatedExport = await request(path + '/export', { headers: admin });
  assert.doesNotMatch(await updatedExport.text(), /نقش دانشجویان|پرسش دیگر/);
  assert.deepEqual(await store.one('SELECT COUNT(*) AS count FROM outbox'), messagesBeforeReview);
});
test('payment support connects the bot thread to an admin-only inbox, with one owner and reply', async t => {
  const { db, env, store, request } = fixture();
  t.after(() => db.close());
  await store.upsertUser({ id: 1, phone: '09123456789' });
  await store.setAdmin(7, 'checkin');
  await store.setAdmin(8, 'admin');
  const event = await store.saveEvent({ name: 'کارگاه', capacity: 2, is_paid: true, price: 50000 });
  const { order } = await store.reserve(1, event.id, 1, 'paid-for-support');
  await db.prepare('UPDATE orders SET expires_at=unixepoch()-1 WHERE id=?').bind(order.id).run();
  await store.expireOrders();
  const notice = JSON.parse((await store.one("SELECT payload FROM outbox WHERE method='sendMessage'")).payload);
  const orderButton = notice.reply_markup.inline_keyboard[0][0];
  assert.equal(orderButton.callback_data, `sp:o:${order.id}`);

  let seq = 0;
  const click = (data, id = 1) => handleUpdate({
    update_id: ++seq, callback_query: { id: String(seq), data, from: { id }, message: { chat: { id, type: 'private' } } },
  }, env, store);
  const say = (id, message, updateId = ++seq) => handleUpdate({
    update_id: updateId, message: { from: { id }, chat: { id, type: 'private' }, ...message },
  }, env, store);
  await click(orderButton.callback_data, 2);
  assert.equal(await store.getState(2), null);
  await click(orderButton.callback_data);
  const submitted = ++seq;
  const receipt = { caption: 'رسید بعد از مهلت', document: { file_id: 'private-receipt-id', mime_type: 'application/pdf', file_size: 512 } };
  await say(1, receipt, submitted);
  await say(1, receipt, submitted);
  const [ticket] = await store.listSupportTickets();
  assert.equal(ticket.order_id, order.id);
  assert.equal(ticket.status, 'new');
  const [first] = await store.listSupportMessages(ticket.id);
  assert.equal(first.text, receipt.caption);
  assert.equal(first.has_file, 1);
  assert.equal((await store.listSupportMessages(ticket.id)).length, 1);
  await click(`sp:r:${ticket.id}`, 2);
  assert.equal(await store.getState(2), null);

  const support = '/api/support';
  const path = support + '/' + ticket.id;
  const filePath = path + '/attachments/' + first.id;
  assert.equal((await request(filePath)).status, 401);
  const checkin = { Cookie: await cookie(db, 7) };
  assert.equal((await request(support, { headers: checkin })).status, 403);
  assert.equal((await request(filePath, { headers: checkin })).status, 403);
  const admins = await Promise.all([8, 99].map(async id => ({ Cookie: await cookie(db, id), Origin: env.PUBLIC_URL })));
  const post = (suffix, headers, body) => request(path + '/' + suffix, { method: 'POST', headers, body: JSON.stringify(body) });
  const claims = await Promise.all(admins.map(headers => post('claim', headers)));
  assert.deepEqual(claims.map(reply => reply.status).sort(), [200, 409]);
  const winner = claims.findIndex(reply => reply.status === 200);
  const reply = { requestKey: crypto.randomUUID(), text: 'شماره پیگیری واریز را بفرستید.', waitForUser: true };
  db.exec("CREATE TRIGGER fixture_outbox_failure BEFORE INSERT ON outbox WHEN NEW.dedupe_key LIKE 'support-reply:%' BEGIN SELECT RAISE(ABORT,'fixture_outbox_failure'); END;");
  await assert.rejects(store.replyToSupportTicket(ticket.id, [8, 99][winner], reply), /fixture_outbox_failure/);
  assert.equal((await store.listSupportMessages(ticket.id)).length, 1);
  db.exec('DROP TRIGGER fixture_outbox_failure');
  assert.equal((await post('reply', admins[1 - winner], reply)).status, 409);
  assert.equal((await post('reply', admins[winner], reply)).status, 202);
  assert.equal((await post('reply', admins[winner], reply)).status, 202);
  const thread = await (await request(path, { headers: admins[0] })).json();
  assert.equal(thread.ticket.status, 'waiting_user');
  assert.equal(thread.messages.length, 2);
  assert.doesNotMatch(JSON.stringify(thread), /private-receipt-id/);

  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/getFile')) {
      assert.equal(JSON.parse(options.body).file_id, 'private-receipt-id');
      return Response.json({ ok: true, result: { file_path: 'documents/receipt.pdf', file_size: 4 } });
    }
    if (url.endsWith('/documents/receipt.pdf')) return new Response('%PDF', { headers: { 'Content-Type': 'application/pdf' } });
    if (url.endsWith('/sendMessage')) sent.push(JSON.parse(options.body));
    return Response.json({ ok: true });
  });
  const downloaded = await request(filePath, { headers: admins[0] });
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.headers.get('Cache-Control'), 'no-store');
  assert.equal(await downloaded.text(), '%PDF');
  assert.equal((await request(support + '/9999/attachments/' + first.id, { headers: admins[0] })).status, 404);
  await processOutbox(env, 30);
  const delivery = sent.filter(payload => payload.text.includes(reply.text));
  assert.equal(delivery.length, 1);
  assert.equal(delivery[0].chat_id, 1);
  assert.equal(delivery[0].reply_markup.inline_keyboard[0][0].callback_data, `sp:v:${ticket.id}:0`);

  await click(`sp:r:${ticket.id}`);
  await say(1, { text: 'شماره مرجع در پیوست بالا است.' });
  assert.equal((await store.getSupportTicket(ticket.id)).status, 'in_review');
  assert.equal((await post('close', admins[winner])).status, 200);
  assert.equal((await store.getSupportTicket(ticket.id)).status, 'closed');
  await click(orderButton.callback_data);
  await click(`sp:r:${ticket.id}`);
  await say(1, { text: 'هنوز نتیجه را نگرفته‌ام.' });
  assert.equal((await store.listSupportTickets()).length, 1);
  assert.equal((await store.getSupportTicket(ticket.id)).status, 'in_review');
  assert.equal((await store.getOrder(order.id)).status, 'expired');
});

test('public ticket needs unpredictable token and reveals no name or phone', async () => {
  const { db, store, request } = fixture(); await store.upsertUser({ id: 1, full_name: 'PrivateName Example', phone: '09123456789' });
  const event = await store.saveEvent({ name: '<script>bad</script>', capacity: 2 });
  const { tickets } = await store.reserve(1, event.id, 1, 'first'); const ticket = tickets[0];
  assert.equal((await request('/ticket/' + ticket.id)).status, 404);
  const page = await request('/ticket/' + ticket.token); const text = await page.text();
  assert.equal(page.status, 200); assert.ok(!text.includes('PrivateName')); assert.ok(!text.includes('09123456789')); assert.ok(!text.includes('<script>'));
  const persianCode = ticket.checkin_code.replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
  assert.ok(text.includes(`<strong dir="ltr">${persianCode}</strong>`));
  assert.ok(text.includes(`/ticket/${ticket.token}/qr.svg`));
  assert.equal((await store.getTicket(persianCode)).id, ticket.id);
  const headers = { Cookie: await cookie(db, 99) };
  const printed = await request('/api/print?eventId=' + event.id, { headers });
  const printedText = await printed.text();
  assert.match(printedText, /PrivateName Example/);
  assert.match(printedText, /صفحه از ردیف ۱ تا ۱/);
  assert.ok(printedText.includes(`<strong dir="ltr">${persianCode}</strong>`));
  const search = await request('/api/users?search=PrivateName%20Example', { headers });
  assert.deepEqual((await search.json()).map(user => user.full_name), ['PrivateName Example']);
  const image = await request('/ticket/' + ticket.token + '/qr.svg'); assert.equal(image.status, 200); assert.match(await image.text(), /<svg/); db.close();
});
test('Neshan location appears on issued ticket and invalid links are rejected', async () => {
  const { db, store, request } = fixture();
  await store.upsertUser({ id: 1, first_name: 'علی' });
  await assert.rejects(store.savePlace({ name: 'سالن', capacity: 5, map_url: 'https://neshan.org.evil.test/maps' }), /لینک نشان/);
  const place = await store.savePlace({ name: 'سالن 2', address: 'دانشگاه فردوسی مشهد، پلاک 23', capacity: 5, map_url: 'https://neshan.org/maps/places/test' });
  const event = await store.saveEvent({ name: 'رویداد 12', place_id: place.id, capacity: 5 });
  const { tickets } = await store.reserve(1, event.id, 1, 'map-test');
  const page = await request('/ticket/' + tickets[0].token);
  const text = await page.text();
  assert.match(text, /رویداد ۱۲/);
  assert.match(text, /سالن ۲/);
  assert.match(text, /دانشگاه فردوسی مشهد، پلاک ۲۳/);
  assert.match(text, /href="https:\/\/neshan.org\/maps\/places\/test"/);
  db.close();
});

test('webhook rejects absent or incorrect secret and deduplicates durable updates', async () => {
  const { db, env, request } = fixture();
  assert.equal((await request('/telegram', { method: 'POST', body: '{"update_id":1}' })).status, 403);
  await receiveUpdate(env, { update_id: 1, message: { from: { id: 2 } } }); await receiveUpdate(env, { update_id: 1, message: { from: { id: 2 } } });
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM inbox').first()).n, 1); db.close();
});
test('blocked Telegram accounts get no processing for messages or callbacks', async t => {
  const { db, env, store, request } = fixture();
  t.after(() => db.close());
  const message = (update_id, id) => ({ update_id, message: { from: { id }, chat: { id, type: 'private' }, text: '/start' } });
  await receiveUpdate(env, message(1, 42));
  env.BLOCKED_TELEGRAM_USER_IDS = '7, 42';
  const post = update => request('/telegram', {
    method: 'POST', headers: { 'X-Telegram-Bot-Api-Secret-Token': env.WEBHOOK_SECRET },
    body: JSON.stringify(update),
  });
  assert.equal((await post(message(2, 42))).status, 200);
  assert.equal((await post({ update_id: 3, callback_query: { from: { id: 42 } } })).status, 200);
  assert.equal((await post(message(4, 142))).status, 200);
  assert.deepEqual((await store.all('SELECT update_id FROM inbox ORDER BY update_id')).map(item => item.update_id), [1, 4]);
  await processInbox(env, 1, '42');
  assert.equal((await store.one('SELECT status FROM inbox WHERE update_id=1')).status, 'done');
  assert.equal((await store.one("SELECT count(*) AS n FROM outbox WHERE json_extract(payload,'$.chat_id')=?", 42)).n, 0);
});

test('Telegram ingress caps queued work and blocks repeated bursts after verifying unique, recent messages', async t => {
  const { db, env, store, request } = fixture();
  t.after(() => db.close());
  env.TELEGRAM_ABUSE_SAMPLE = { limit: async () => ({ success: true }) };
  const now = Math.floor(Date.now() / 1000) - 1;
  const update = (id, from, text, date = now) => ({
    update_id: id, message: { date, message_id: id, from: { id: from, username: 'fixture_user' }, chat: { id: from, type: 'private' }, text },
  });
  const waiting = async id => (await store.one("SELECT count(*) AS n FROM inbox WHERE stream_key=? AND status='new'", String(id))).n;
  for (let index = 1; index <= 24; index++) {
    assert.equal(await receiveUpdate(env, update(index, 1, 'متن متفاوت ' + index)), '1');
    assert.equal(await receiveUpdate(env, update(100 + index, 2, 'تکراری')), '2');
    assert.equal(await receiveUpdate(env, update(200 + index, 3, 'پیام مانده نزد تلگرام', now - 300)), '3');
  }
  assert.equal(await receiveUpdate(env, update(25, 1, 'یک متن متفاوت دیگر')), null);
  assert.equal(await waiting(1), 24);
  assert.equal(await receiveUpdate(env, update(225, 3, 'متن تازه')), null);
  assert.equal(await waiting(3), 24);
  assert.equal((await store.listTelegramAbuseBlocks()).length, 0);

  assert.equal(await receiveUpdate(env, update(124, 2, 'تکراری')), null);
  assert.equal((await store.listTelegramAbuseBlocks()).length, 0);
  assert.equal(await receiveUpdate(env, update(125, 2, 'تکراری')), null);
  assert.equal(await waiting(2), 0);
  const [block] = await store.listTelegramAbuseBlocks();
  assert.equal(block.stream_key, '2');
  assert.equal(block.message_count, 24);
  assert.equal(block.repeated_count, 23);
  assert.equal(await receiveUpdate(env, update(126, 2, 'متن تازه')), null);
  assert.equal(await receiveUpdate(env, update(301, 4, 'ثبت‌نام')), '4');

  env.TELEGRAM_INGRESS_RATE = { limit: async () => ({ success: false }) };
  const preventedCallback = { update_id: 302, callback_query: { from: { id: 4 } } };
  assert.equal(await receiveUpdate(env, preventedCallback), null);
  assert.equal((await store.listTelegramAbuseBlocks()).length, 1);
  assert.equal(await waiting(4), 1);
  delete env.TELEGRAM_INGRESS_RATE;

  await store.setAdmin(7, 'checkin');
  const URL = '/api/telegram-abuse-blocks';
  assert.equal((await request(URL)).status, 401);
  assert.equal((await request(URL, { headers: { Cookie: await cookie(db, 7) } })).status, 403);
  const auth = await cookie(db, 99);
  const response = await request(URL + '/2', { method: 'DELETE', headers: { Origin: env.PUBLIC_URL, Cookie: auth } });
  assert.equal(response.status, 200);
  assert.deepEqual(await (await request(URL, { headers: { Cookie: auth } })).json(), []);
  assert.equal(await receiveUpdate(env, update(127, 2, 'پس از رفع مسدودسازی')), '2');
});

test('the Compose receiver queues Telegram callbacks and forwards registration replies after acknowledgement', async t => {
  const { db, env, request, store } = fixture();
  t.after(() => db.close());
  env.DEFER_TELEGRAM_JOBS = true;
  const event = await store.saveEvent({ name: 'رویداد تست', capacity: 4 });
  const shutdown = new AbortController();
  const offsets = [];
  const replies = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/getUpdates')) {
      offsets.push(JSON.parse(init.body).offset);
      if (offsets.length === 1) return Response.json({ ok: true, result: [{
        update_id: 123, callback_query: { id: 'fixture', from: { id: 42 }, data: `e:${event.id}`,
          message: { chat: { type: 'private', id: 42 } } },
      }] });
      shutdown.abort();
      return Response.json({ ok: true, result: [] });
    }
    if (path === '/telegram') return request('/telegram', init);
    replies.push(JSON.parse(init.body));
    return Response.json({ ok: true });
  });
  await receiveTelegram(env, AbortSignal.any([shutdown.signal, AbortSignal.timeout(1500)]));
  assert.deepEqual(offsets, [undefined, 124]);
  assert.equal((await store.one('SELECT status FROM inbox WHERE update_id=123')).status, 'new');
  await processInbox(env);
  await processOutbox(env, 8, 'interactive');
  assert.ok(replies.some(reply => reply.reply_markup?.inline_keyboard[0][0].callback_data === `register:${event.id}`));
});

test('standalone intake caps combined accounts and records a rejected update', async t => {
  const { db, env } = fixture();
  t.after(() => db.close());
  const counters = [];
  Object.assign(env, { INBOX_CAPACITY: 2, RECORD_QUEUE_EVENT: name => counters.push(name) });
  const update = id => ({ update_id: id, message: { from: { id }, chat: { type: 'private', id }, text: '/start' } });
  assert.equal(await receiveUpdate(env, update(1)), '1');
  assert.equal(await receiveUpdate(env, update(2)), '2');
  assert.equal(await receiveUpdate(env, update(3)), null);
  assert.deepEqual(counters, ['not_enqueued']);
  await processInbox(env);
  assert.equal(await receiveUpdate(env, update(4)), '4');
  assert.equal((await db.prepare("SELECT count(*) AS n FROM inbox WHERE status IN ('new','processing')").first()).n, 2);
});

test('updates refused by a sender limit do not consume the shared Telegram budget', async t => {
  const { db, env, store } = fixture();
  t.after(() => db.close());
  const perAccount = new Map();
  env.INBOX_CAPACITY = 256;
  env.TELEGRAM_INGRESS_RATE = { async limit({ key }) {
    const used = (perAccount.get(key) || 0) + 1;
    perAccount.set(key, used);
    return { success: used <= 40 };
  } };
  const globalRate = t.mock.fn(async () => ({ success: globalRate.mock.calls.length < 41 }));
  env.TELEGRAM_GLOBAL_RATE = { limit: globalRate };
  const update = (id, actor) => ({ update_id: id, message: { from: { id: actor }, chat: { id: actor, type: 'private' } } });
  for (let id = 1; id <= 80; id++) await receiveUpdate(env, update(id, 7));
  assert.equal(globalRate.mock.calls.length, 40);
  assert.equal((await store.one("SELECT count(*) AS n FROM inbox WHERE stream_key='7'")).n, 24);
  assert.equal(await receiveUpdate(env, update(81, 8)), '8');
  assert.equal(globalRate.mock.calls.length, 41);
  assert.equal(await receiveUpdate(env, update(82, 9)), null);
});

test('valid receipts and registration confirmations have reserved space and are not acknowledged before storing', async t => {
  const { db, env, store, request } = fixture();
  t.after(() => db.close());
  Object.assign(env, { INBOX_CAPACITY: 1, VERIFICATION_CHAT: '100', DEFER_TELEGRAM_JOBS: true });
  const post = update => request('/telegram', { method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': env.WEBHOOK_SECRET }, body: JSON.stringify(update) });
  const privateMessage = (id, actor, data) => ({ update_id: id, message: { from: { id: actor }, chat: { type: 'private', id: actor }, ...data } });
  await receiveUpdate(env, privateMessage(1, 80, { text: '/start' }));
  env.TELEGRAM_GLOBAL_RATE = { async limit() { return { success: false }; } };
  env.TELEGRAM_INGRESS_RATE = env.TELEGRAM_GLOBAL_RATE;
  for (const id of [9, 10]) await store.upsertUser({ id, phone: '09123456789' });
  const event = await store.saveEvent({ name: 'کارگاه', capacity: 10, is_paid: 1, price: 1000 });
  const { order } = await store.reserve(9, event.id, 1, 'reserved-9');
  await store.setState(9, 'payment_receipt', { order_id: order.id });
  await store.setState(10, 'reserve_confirm', { quote_nonce: '0123456789ab' });
  const confirm = (id, nonce) => ({ update_id: id, callback_query: {
    id: `callback-${id}`, from: { id: 10 }, message: { chat: { id: 10, type: 'private' } }, data: `rq:y:${nonce}`,
  } });
  const receipt = { document: { mime_type: 'application/pdf', file_id: 'pdf-file', file_size: 1024 } };
  assert.equal((await post(privateMessage(2, 7, receipt))).status, 200);
  assert.equal((await post(confirm(3, '0123456789ac'))).status, 200);
  assert.equal((await post(confirm(4, '0123456789ab'))).status, 200);
  await db.prepare(`WITH RECURSIVE filler(n) AS (SELECT 100 UNION ALL SELECT n+1 FROM filler WHERE n<130)
    INSERT INTO inbox(update_id,stream_key,payload) SELECT n,CAST(n AS TEXT),'{}' FROM filler`).run();
  assert.equal((await post(privateMessage(5, 9, receipt))).status, 503);
  assert.equal((await post(confirm(4, '0123456789ab'))).status, 200);
  assert.equal(await store.one('SELECT priority FROM inbox WHERE update_id=5'), null);
  await db.prepare('DELETE FROM inbox WHERE update_id=130').run();
  assert.equal((await post(privateMessage(5, 9, receipt))).status, 200);
  assert.deepEqual((await store.all('SELECT update_id FROM inbox WHERE priority=1 ORDER BY update_id')).map(row => row.update_id), [4, 5]);
  await processInbox(env, 1, '9');
  assert.equal((await store.getOrder(order.id)).status, 'pending');
  assert.equal((await store.one("SELECT count(*) AS n FROM outbox WHERE dedupe_key LIKE 'receipt:%'")).n, 1);
  await processInbox(env, 1);
  assert.equal((await store.one('SELECT status FROM inbox WHERE update_id=1')).status, 'new');
});

test('an outbox backlog delays broadcasts and ordinary intake until the outgoing queue drains', async t => {
  const { db, env, store } = fixture();
  t.after(() => db.close());
  env.OUTBOX_BACKPRESSURE = true;
  await store.enqueue('__broadcast', { text: 'hello' }, 'broadcast-test');
  await db.prepare(`WITH RECURSIVE filler(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM filler WHERE n<1023)
    INSERT INTO outbox(id,method,payload,available_at) SELECT 'future-'||n,'sendMessage','{}',unixepoch()+7200 FROM filler`).run();
  await refreshOutboxPressure(env, (await db.prepare(outboxMetricsQuery).first()).depth);
  await receiveUpdate(env, { update_id: 1, message: { from: { id: 9 } } });
  await processInbox(env, 1);
  await processOutbox(env, 1, 'bulk');
  assert.equal((await store.one('SELECT attempts FROM inbox')).attempts, 0);
  assert.equal((await store.one("SELECT attempts FROM outbox WHERE dedupe_key='broadcast-test'")).attempts, 0);
  await db.prepare("DELETE FROM outbox WHERE id='future-1'").run();
  await refreshOutboxPressure(env, (await db.prepare(outboxMetricsQuery).first()).depth);
  await processInbox(env, 1);
  await processOutbox(env, 1, 'bulk');
  assert.equal((await store.one('SELECT status FROM inbox')).status, 'done');
  assert.equal((await store.one("SELECT status FROM outbox WHERE dedupe_key='broadcast-test'")).status, 'sent');
});

test('the database cap remains active if the shared rate-limit binding is temporarily unavailable', async t => {
  const { db, env } = fixture();
  t.after(() => db.close());
  env.INBOX_CAPACITY = 1;
  env.TELEGRAM_GLOBAL_RATE = { async limit() { throw new Error('fixture outage'); } };
  const update = id => ({ update_id: id, message: { from: { id } } });
  assert.equal(await receiveUpdate(env, update(1)), '1');
  assert.equal(await receiveUpdate(env, update(2)), null);
});

test('Worker refuses to claim additional inbox work while another invocation holds the running slot', async t => {
  const { db, env, store } = fixture();
  t.after(() => db.close());
  env.INBOX_CONCURRENCY = 1;
  for (const id of [1, 2]) {
    await receiveUpdate(env, { update_id: id, message: { from: { id }, chat: { type: 'private', id }, text: '/start' } });
  }
  await db.prepare("UPDATE inbox SET status='processing',lease_until=unixepoch()+90 WHERE update_id=1").run();
  await processInbox(env, 5, '2');
  assert.equal((await store.one('SELECT status FROM inbox WHERE update_id=2')).status, 'new');
  await db.prepare('UPDATE inbox SET lease_until=0 WHERE update_id=1').run();
  await processInbox(env, 5);
  assert.equal((await store.one("SELECT count(*) AS n FROM inbox WHERE status='done'")).n, 2);
});

test('Cloudflare app mode limits only authenticated Telegram ingress', async t => {
  const { db, env } = fixture();
  t.after(() => db.close());
  const ctx = { waitUntil() {} };
  const rate = t.mock.fn(async () => ({ success: false }));
  env.HOSTING_MODE = 'cloudflare';
  env.TELEGRAM_GLOBAL_RATE = { limit: rate };
  assert.equal((await worker.fetch(new Request('https://preview.example.test/health'), env, ctx)).status, 200);
  assert.equal((await worker.fetch(new Request('https://preview.example.test/api/session'), env, ctx)).status, 404);
  assert.equal((await worker.fetch(new Request('https://example.test/admin'), env, ctx)).status, 200);
  const options = { method: 'POST', body: JSON.stringify({ update_id: 1, message: { from: { id: 1 } } }) };
  assert.equal((await worker.fetch(new Request('https://example.test/telegram', options), env, ctx)).status, 403);
  assert.equal(rate.mock.calls.length, 0);
  const authorized = new Request('https://example.test/telegram', {
    ...options, headers: { 'X-Telegram-Bot-Api-Secret-Token': env.WEBHOOK_SECRET },
  });
  assert.equal((await worker.fetch(authorized, env, ctx)).status, 200);
  assert.equal(rate.mock.calls.length, 1);
  assert.equal(await db.prepare('SELECT count(*) FROM inbox').first('count(*)'), 0);
});

test('one Cloudflare webhook drains the admin reply behind a burst without waiting for cron', async t => {
  const { db, env, store } = fixture();
  t.after(() => db.close());
  env.HOSTING_MODE = 'cloudflare';
  for (let index = 0; index < 8; index++) {
    await store.enqueue('sendMessage', { chat_id: index + 10, text: 'Older reply' }, 'older-reply:' + index);
  }
  await db.prepare('UPDATE outbox SET available_at=unixepoch()-1').run();
  const send = t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true }));
  const background = [];
  const response = await worker.fetch(new Request(env.PUBLIC_URL + '/telegram', {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': env.WEBHOOK_SECRET },
    body: JSON.stringify({ update_id: 50001, message: { from: { id: 99 }, chat: { id: 99, type: 'private' }, text: '/admin' } }),
  }), env, { waitUntil: task => background.push(task) });
  assert.equal(response.status, 200);
  await Promise.all(background);

  assert.equal(send.mock.calls.length, 9);
  const reply = JSON.parse(send.mock.calls.at(-1).arguments[1].body);
  assert.match(reply.reply_markup.inline_keyboard[0][0].url, /^https:\/\/example\.test\/admin#login=/);
  assert.equal((await store.one("SELECT status FROM outbox WHERE dedupe_key='update:50001:reply'")).status, 'sent');
});

test('the interactive outbox finishes its current send without claiming after the deadline', async t => {
  const { db, env, store } = fixture();
  t.after(() => db.close());
  await store.enqueue('sendMessage', { chat_id: 1, text: 'First' }, 'first');
  await store.enqueue('sendMessage', { chat_id: 2, text: 'Second' }, 'second');
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const send = t.mock.method(globalThis, 'fetch', async () => {
    t.mock.timers.setTime(start + 16_000);
    return Response.json({ ok: true });
  });
  await processOutbox(env, 12, 'interactive', start + 16_000);
  assert.equal(send.mock.calls.length, 1);
  assert.equal((await store.one("SELECT COUNT(*) AS n FROM outbox WHERE status='sent'")).n, 1);
  assert.equal((await store.one("SELECT COUNT(*) AS n FROM outbox WHERE status='pending' AND attempts=0")).n, 1);
});

test('automatic deployment uses the Arvan relay and limits its authenticated Telegram API only', async t => {
  const rate = t.mock.fn(async () => ({ success: false }));
  const env = { BOT_TOKEN: 'fixture', ARVAN_RELAY_TOKEN: 'fixture', TELEGRAM_RELAY_RATE: { limit: rate } };
  const schedule = t.mock.fn();
  const ctx = { waitUntil: schedule };
  const panel = await worker.fetch(new Request('https://worker.example.test/admin'), env, ctx);
  assert.equal(panel.status, 302);
  assert.ok(panel.headers.get('Location').endsWith('/admin'));
  worker.scheduled({}, env, ctx);
  assert.equal(schedule.mock.calls.length, 0);
  const endpoint = 'https://worker.example.test/_arvan_telegram/getMe';
  assert.equal((await worker.fetch(new Request(endpoint), env, ctx)).status, 404);
  assert.equal(rate.mock.calls.length, 0);
  const response = await worker.fetch(new Request(endpoint, { headers: { 'X-Robotics-Origin-Token': 'fixture' } }), env, ctx);
  assert.equal(response.status, 429);
  assert.equal((await response.json()).parameters.retry_after, 10);
  assert.equal(rate.mock.calls.length, 1);
});

test('interactive outbox sends registration replies ahead of waiting media and broadcasts', async t => {
  const { db, env, store } = fixture();
  t.after(() => db.close());
  await store.enqueue('sendPhoto', { chat_id: 1, photo: 'fixture-photo' }, 'old-photo');
  await store.enqueue('sendMessage', { chat_id: 1, text: 'broadcast' }, 'broadcast-example:user:1');
  await store.enqueue('sendMessage', { chat_id: 1, text: 'ثبت‌نام' }, 'registration-reply');
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true }));
  env.OUTBOX_LANE_CONCURRENCY = 1;
  await db.prepare("UPDATE outbox SET status='processing',lease_until=unixepoch()+90 WHERE dedupe_key='old-photo'").run();
  await processOutbox(env, 8, 'interactive');
  assert.equal(fetch.mock.calls.length, 1);
  assert.equal(JSON.parse(fetch.mock.calls[0].arguments[1].body).text, 'ثبت‌نام');
  assert.equal((await store.one("SELECT count(*) AS n FROM outbox WHERE status IN ('pending','processing')")).n, 2);
});

test('broadcasts deduplicate confirmed attendees across current and legacy events and support exclusions', async t => {
  const { db, env, store, request } = fixture();
  t.after(() => db.close());
  const phone = '09123456789';
  for (const id of [1, 2, 3, 4, 5]) await store.upsertUser({ id, phone });
  await store.upsertUser({ id: 6 });
  const first = await store.saveEvent({ name: 'جلسه اول', capacity: 10, max_per_user: 2 });
  const second = await store.saveEvent({ name: 'جلسه دوم', capacity: 10, is_paid: true, price: 1000 });
  await store.reserve(1, first.id, 2, 'first-1');
  await store.reserve(2, first.id, 1, 'first-2');
  await store.reserve(5, second.id, 1, 'unpaid-5');
  db.exec(`INSERT INTO legacy_events(id,name) VALUES(1,'جلسه قدیمی');
    INSERT INTO legacy_event_participants(legacy_event_id,user_id,ticket_count,source_status)
    VALUES(1,1,1,'attended'),(1,3,1,'completed');`);

  const auth = await cookie(db, 99);
  const post = (path, body) => request('/api/broadcast' + path, { method: 'POST', headers: { Cookie: auth, Origin: env.PUBLIC_URL }, body: JSON.stringify(body) });
  const eventKeys = [`current:${first.id}`, `current:${second.id}`, 'legacy:1', 'legacy:1'];
  const include = { mode: 'events', event_keys: eventKeys };
  const exclude = { mode: 'exclude', event_keys: eventKeys };
  assert.equal((await (await post('/preview', { audience: include })).json()).count, 3);
  assert.equal((await (await post('/preview', { audience: exclude })).json()).count, 2);
  assert.equal((await post('/preview', { audience: { mode: 'events', event_keys: ['current:100'] } })).status, 409);

  const inclusion = { request_id: crypto.randomUUID(), audience: include, text: 'inclusion' };
  const exclusion = { request_id: crypto.randomUUID(), audience: exclude, text: 'exclusion' };
  assert.equal((await post('', inclusion)).status, 202);
  assert.equal((await post('', inclusion)).status, 202);
  assert.equal((await post('', { ...inclusion, text: 'different' })).status, 409);
  assert.equal((await post('', exclusion)).status, 202);
  assert.equal((await store.one("SELECT COUNT(*) AS n FROM audit_log WHERE action='broadcast'")).n, 2);
  const sent = { inclusion: [], exclusion: [] };
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { text, chat_id } = JSON.parse(options.body);
    sent[text].push(chat_id);
    return Response.json({ ok: true });
  });
  await processOutbox(env, 10, 'bulk');
  assert.deepEqual(sent.inclusion.sort(), [1, 2, 3]);
  assert.deepEqual(sent.exclusion.sort(), [4, 5]);
  db.exec('DELETE FROM outbox');
  const history = await (await request('/api/broadcast', { headers: { Cookie: auth } })).json();
  assert.equal(history.find(row => row.id === inclusion.request_id).sent, 3);
  assert.equal(history.find(row => row.id === exclusion.request_id).sent, 2);
  assert.ok(history.every(row => row.completed_at && row.pending === 0));
});

test('direct broadcasts require admin access, use registered users, respect schedule and allow cancellation', async t => {
  const { db, env, store, request } = fixture();
  t.after(() => db.close());
  await store.upsertUser({ id: 1, full_name: 'مینا محمدی', username: 'mina', phone: '09123456789' });
  await store.upsertUser({ id: 2, full_name: 'مینا جعفری' });
  await store.setAdmin(7, 'checkin');
  const auth = await cookie(db, 99);
  const checkin = await cookie(db, 7);
  const get = (path, Cookie = auth) => request('/api/broadcast' + path, { headers: { Cookie } });
  const post = (path, body, Cookie = auth) => request('/api/broadcast' + path, { method: 'POST', headers: { Cookie, Origin: env.PUBLIC_URL }, body: JSON.stringify(body) });
  assert.equal((await request('/api/broadcast')).status, 401);
  assert.equal((await get('/users?search=1', checkin)).status, 403);
  assert.equal((await post('/preview', { audience: { mode: 'all' } }, checkin)).status, 403);
  assert.deepEqual(await (await get('/users?search=%40mina')).json(), [{ id: 1, username: 'mina', full_name: 'مینا محمدی' }]);
  assert.deepEqual((await (await get('/users?search=1')).json()).map(row => row.id), [1]);
  assert.equal((await post('/preview', { audience: { mode: 'user', user_id: 2 } })).status, 409);

  const audience = { mode: 'user', user_id: 1 };
  const future = Math.floor(Date.now() / 1000) + 3600;
  const send = { request_id: crypto.randomUUID(), scheduled_at: future, audience, text: 'direct' };
  const cancel = { ...send, request_id: crypto.randomUUID(), text: 'cancel this' };
  assert.equal((await post('', { ...send, scheduled_at: 20 })).status, 409);
  assert.equal((await post('', send)).status, 202);
  assert.equal((await post('', cancel)).status, 202);
  assert.equal((await db.prepare(outboxMetricsQuery).first()).depth, 0);
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true }));
  await processOutbox(env, 4, 'interactive');
  assert.equal(fetch.mock.calls.length, 0);
  const cancellation = '/' + cancel.request_id + '/cancel';
  assert.equal((await post(cancellation, {}, checkin)).status, 403);
  assert.equal((await post(cancellation, {})).status, 200);
  assert.equal((await post(cancellation, {})).status, 200);
  db.exec('UPDATE outbox SET available_at=unixepoch()');
  assert.equal((await db.prepare(outboxMetricsQuery).first()).depth, 1);
  await processOutbox(env, 4, 'interactive');
  assert.deepEqual(fetch.mock.calls.map(call => JSON.parse(call.arguments[1].body)), [{ chat_id: 1, text: 'direct' }]);
  const history = await (await get('')).json();
  assert.equal(history.find(row => row.id === cancel.request_id).cancelled, 1);
  const delivered = history.find(row => row.id === send.request_id);
  assert.equal(delivered.scheduled_at, future);
  assert.equal(delivered.sent, 1);
});

test('selected user broadcasts preview exact accounts, deduplicate retries and deliver only to the selection', async t => {
  const { db, env, store, request } = fixture();
  t.after(() => db.close());
  const phone = '09123456789';
  await store.upsertUser({ id: 1, full_name: 'فرشته محمدی', username: 'test_one', phone });
  await store.upsertUser({ id: 2, full_name: 'فرشته محمدی', username: 'test_two', phone });
  await store.upsertUser({ id: 3, full_name: 'امین رضایی', username: 'test_three', phone });
  await store.upsertUser({ id: 4, full_name: 'کاربر تکمیل‌نشده' });
  await store.setAdmin(7, 'checkin');
  const auth = await cookie(db, 99);
  const checkin = await cookie(db, 7);
  const post = (path, body, Cookie = auth) => request('/api/broadcast' + path,
    { method: 'POST', headers: { Cookie, Origin: env.PUBLIC_URL }, body: JSON.stringify(body) });
  const search = await request('/api/broadcast/users?search=' + encodeURIComponent('فرشته'), { headers: { Cookie: auth } });
  assert.deepEqual((await search.json()).map(user => user.id), [1, 2]);
  const audience = { mode: 'users', user_ids: [3, 2, 2] };
  assert.equal((await post('/preview', { audience }, checkin)).status, 403);
  const preview = await (await post('/preview', { audience })).json();
  assert.equal(preview.count, 2);
  assert.deepEqual(preview.recipients.map(user => [user.id, user.username]), [[2, 'test_two'], [3, 'test_three']]);
  assert.equal((await post('/preview', { audience: { mode: 'users', user_ids: [4, 2] } })).status, 409);

  const campaign = { request_id: crypto.randomUUID(), audience, text: 'Selected accounts' };
  assert.equal((await post('', campaign)).status, 202);
  assert.equal((await post('', { ...campaign, audience: { mode: 'users', user_ids: [2, 3] } })).status, 202);
  assert.equal((await post('', { ...campaign, audience: { mode: 'users', user_ids: [1, 3] } })).status, 409);
  const one = { request_id: crypto.randomUUID(), audience: { mode: 'users', user_ids: [2] }, text: 'One account' };
  assert.equal((await post('', one)).status, 202);
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true }));
  await processOutbox(env, 8, 'bulk');
  assert.deepEqual(fetch.mock.calls.map(call => JSON.parse(call.arguments[1].body).chat_id).sort(), [2, 3]);
  await processOutbox(env, 8, 'interactive');
  assert.deepEqual(JSON.parse(fetch.mock.calls.at(-1).arguments[1].body), { chat_id: 2, text: one.text });
  const history = await store.listBroadcasts();
  assert.equal(history.find(row => row.id === campaign.request_id).sent, 2);
  assert.equal(history.find(row => row.id === one.request_id).sent, 1);
});

test('bulk campaign cancellation stops remaining pages and failures with uncertain delivery do not retry', async t => {
  const { db, env, store } = fixture();
  t.after(() => db.close());
  for (let id = 1; id <= 24; id++) await store.upsertUser({ id, phone: '09123456789' });
  const audience = await store.broadcastAudience({ mode: 'all' });
  const id = crypto.randomUUID();
  await store.createBroadcast(id, 'bulk', audience, null, 99);
  await processOutbox(env, 1, 'bulk');
  assert.equal((await store.one("SELECT COUNT(*) AS n FROM outbox WHERE campaign_id=? AND status='pending'", id)).n, 21);
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('test timeout'); });
  await processOutbox(env, 1, 'bulk');
  await store.cancelBroadcast(id, 99);
  db.exec('UPDATE outbox SET available_at=unixepoch()');
  await processOutbox(env, 30, 'bulk');
  assert.equal(fetch.mock.calls.length, 1);
  const [history] = await store.listBroadcasts();
  assert.equal(history.failed, 1);
  assert.equal(history.cancelled, 19);
  assert.equal(history.pending, 0);
  assert.ok(history.completed_at);
});

test('Telegram 429 backs off durable outbox without dropping message', async () => {
  const { db, env, store } = fixture(); await store.enqueue('sendMessage', { chat_id: 1, text: 'hello' }, 'x');
  const original = globalThis.fetch; globalThis.fetch = async () => Response.json({ ok: false, error_code: 429, parameters: { retry_after: 60 } });
  try { await processOutbox(env, 1); } finally { globalThis.fetch = original; }
  const job = await db.prepare('SELECT * FROM outbox').first(); assert.equal(job.status, 'pending'); assert.ok(job.available_at >= Math.floor(Date.now() / 1000) + 59); db.close();
});

test('uncertain receipt sends are held for panel review without resending the same media', async t => {
  const { db, env, store } = fixture();
  t.after(() => db.close());
  await store.enqueue('sendPhoto', { chat_id: 1, photo: 'fixture-photo' }, 'receipt:timeout:photo');
  await store.enqueue('sendPhoto', { chat_id: 1, photo: 'fixture-photo' }, 'receipt:interrupted:photo');
  await store.enqueue('sendDocument', { chat_id: 1, document: 'fixture-pdf' }, 'receipt:old-retry:pdf');
  await store.enqueue('sendMessage', { chat_id: 1, text: 'Regular message' }, 'regular');
  await db.prepare("UPDATE outbox SET status='processing',attempts=1,lease_until=0 WHERE dedupe_key='receipt:interrupted:photo'").run();
  await db.prepare("UPDATE outbox SET attempts=1,last_error='Timed out' WHERE dedupe_key='receipt:old-retry:pdf'").run();

  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, request) => {
    const payload = JSON.parse(request.body);
    calls.push(payload);
    if (payload.photo) throw new DOMException('Timed out', 'TimeoutError');
    return Response.json({ ok: true });
  };
  try {
    await processOutbox(env);
    await db.prepare("UPDATE outbox SET available_at=0 WHERE status='pending'").run();
    await processOutbox(env);
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(calls.filter(payload => payload.photo || payload.document).length, 1);
  assert.equal(calls.filter(payload => payload.text).length, 1);
  const held = await store.all("SELECT status,attempts,last_error FROM outbox WHERE dedupe_key LIKE 'receipt:%'");
  assert.equal(held.length, 3);
  for (const row of held) {
    assert.equal(row.status, 'failed');
    assert.equal(row.attempts, 1);
    assert.match(row.last_error, /Receipt delivery unconfirmed/);
  }
});

test('a receipt is retried after Telegram explicitly rejects the send with a rate limit', async t => {
  const { db, env, store } = fixture();
  t.after(() => db.close());
  await store.enqueue('sendDocument', { chat_id: 1, document: 'fixture-pdf' }, 'receipt:rate-limit:pdf');
  let requests = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => ++requests === 1
    ? Response.json({ ok: false, error_code: 429, parameters: { retry_after: 60 } }, { status: 429 })
    : Response.json({ ok: true });
  try {
    await processOutbox(env);
    const first = await store.one('SELECT status,last_error,available_at FROM outbox');
    assert.equal(first.status, 'pending');
    assert.match(first.last_error, /^Telegram 429:/);
    assert.ok(first.available_at >= Math.floor(Date.now() / 1000) + 59);
    await db.prepare('UPDATE outbox SET available_at=0').run();
    await processOutbox(env);
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(requests, 2);
  const sent = await store.one('SELECT status,attempts FROM outbox');
  assert.equal(sent.status, 'sent');
  assert.equal(sent.attempts, 2);
});
test('sender ordering blocks later updates during retry backoff but permits other senders', async () => {
  const { db, env } = fixture();
  await receiveUpdate(env, { update_id: 1, message: { from: { id: 2 } } });
  await receiveUpdate(env, { update_id: 2, message: { from: { id: 2 } } });
  await receiveUpdate(env, { update_id: 3, message: { from: { id: 3 } } });
  await db.prepare('UPDATE inbox SET available_at=unixepoch()+100 WHERE update_id=1').run();
  await processInbox(env, 1);
  assert.equal((await db.prepare('SELECT status FROM inbox WHERE update_id=2').first()).status, 'new');
  assert.equal((await db.prepare('SELECT status FROM inbox WHERE update_id=3').first()).status, 'done'); db.close();
});

test('a new webhook processes its sender without waiting for another sender’s backlog', async t => {
  const { db, env, store } = fixture();
  t.after(() => db.close());
  for (let id = 1; id <= 4; id++) await receiveUpdate(env, { update_id: id, message: { from: { id: 1 } } });
  const stream = await receiveUpdate(env, { update_id: 5, message: { from: { id: 2 } } });
  await receiveUpdate(env, { update_id: 6, message: { from: { id: 2 } } });
  const status = id => store.one('SELECT status FROM inbox WHERE update_id=?', id).then(row => row.status);
  await db.prepare('UPDATE inbox SET available_at=unixepoch()+300 WHERE update_id=5').run();
  await processInbox(env, 1, stream);
  assert.equal(await status(5), 'new');
  assert.equal(await status(6), 'new');
  await db.prepare('UPDATE inbox SET available_at=0 WHERE update_id=5').run();
  await processInbox(env, 1, stream);
  assert.equal(await status(1), 'new');
  assert.equal(await status(5), 'done');
  assert.equal(await status(6), 'new');
  await processInbox(env, 2);
  assert.equal(await status(1), 'done');
  assert.equal(await status(2), 'new');
  assert.equal(await status(6), 'done');
});

test('inbox claims the first eligible active update and recovers an expired lease in order', async t => {
  const { db, env } = fixture();
  t.after(() => db.close());
  await db.prepare(`WITH RECURSIVE ids(id) AS (VALUES(1) UNION ALL SELECT id+1 FROM ids WHERE id<1000)
    INSERT INTO inbox(update_id,stream_key,status,payload) SELECT id,'2','done','{}' FROM ids`).run();
  for (const [update_id, id] of [[1001, 2], [1002, 2], [1003, 3], [1004, 4], [1005, 5]]) {
    await receiveUpdate(env, { update_id, message: { from: { id } } });
  }
  await db.prepare("UPDATE inbox SET status='processing',lease_until=unixepoch()+300 WHERE update_id=1001").run();
  await db.prepare("UPDATE inbox SET status='failed' WHERE update_id=1003").run();
  await processInbox(env);
  const status = id => db.prepare('SELECT status FROM inbox WHERE update_id=?').bind(id).first('status');
  assert.equal(await status(1001), 'processing');
  assert.equal(await status(1002), 'new');
  assert.equal(await status(1003), 'failed');
  assert.equal(await status(1004), 'done');
  assert.equal(await status(1005), 'new');
  await db.prepare('UPDATE inbox SET lease_until=unixepoch()-1 WHERE update_id=1001').run();
  await processInbox(env);
  assert.equal(await status(1001), 'done');
  assert.equal(await status(1002), 'new');
  await processInbox(env);
  assert.equal(await status(1002), 'done');
  assert.equal(await status(1005), 'new');
});

test('login issues the Robotics Society session cookie and it authenticates requests', async () => {
  const { db, env, request } = fixture();
  const code = await createLoginCode(db, 99);
  const response = await request('/api/session', { method: 'POST', headers: { Origin: env.PUBLIC_URL, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: code }) });
  assert.equal(response.status, 200);
  const cookie = response.headers.get('Set-Cookie');
  assert.match(cookie, /^robotics_society_session=[a-f0-9]{64};/);
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  assert.equal((await request('/api/me', { headers: { Cookie: cookie.split(';')[0] } })).status, 200);
  db.close();
});
test('public event poster endpoint and ticket layout with poster and without poster', async () => {
  const { db, store, request } = fixture();
  await store.upsertUser({ id: 1, first_name: 'رضا' });

  const plainEvent = await store.saveEvent({ name: 'بدون پوستر', capacity: 2 });
  const { tickets: plainTickets } = await store.reserve(1, plainEvent.id, 1, 'order-plain');
  const plainPage = await (await request('/ticket/' + plainTickets[0].token)).text();
  assert.ok(!plainPage.includes('ticket-poster-pane'));
  assert.equal((await request(`/api/events/${plainEvent.id}/poster`)).status, 404);

  const sampleDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const posterEvent = await store.saveEvent({ name: 'دارای پوستر', capacity: 2, poster_url: sampleDataUrl });
  const { tickets: posterTickets } = await store.reserve(1, posterEvent.id, 1, 'order-poster');
  const posterPage = await (await request('/ticket/' + posterTickets[0].token)).text();
  assert.ok(posterPage.includes('ticket-view has-poster'));
  assert.ok(posterPage.includes('ticket-poster-pane'));
  assert.ok(posterPage.includes(`src="/api/events/${posterEvent.id}/poster"`));

  const posterRes = await request(`/api/events/${posterEvent.id}/poster`);
  assert.equal(posterRes.status, 200);
  assert.equal(posterRes.headers.get('Content-Type'), 'image/png');
  const buffer = await posterRes.arrayBuffer();
  assert.ok(buffer.byteLength > 0);

  const urlEvent = await store.saveEvent({ name: 'لینک پوستر', capacity: 2, poster_url: 'https://example.test/poster.jpg' });
  const urlRes = await request(`/api/events/${urlEvent.id}/poster`);
  assert.equal(urlRes.status, 302);
  assert.equal(urlRes.headers.get('Location'), 'https://example.test/poster.jpg');

  db.close();
});
