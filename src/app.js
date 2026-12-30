import qr from 'qrcode-generator';
import { DEFAULT_ASSOCIATION_NAME, Store, neshanUrl, onlineMeetingUrl } from './store.js';
import { exchangeLogin, getSession, sessionCookie, validOrigin, cookieToken, digest, now, safeEqual } from './auth.js';
import { receiveUpdate, runJobs } from './jobs.js';
import { backupDate, exportBackup } from './backup.js';
import { eventRegistrationLink, notifyOrder } from './bot.js';
import { pricingGroupLabel } from './pricing.js';
import { FinanceStore, isFinanceEnabled } from './finance.js';
import { telegramFetch, telegramFile } from './telegram-api.js';
import { MAX_TEAM_PDF_BYTES, TeamRegistrations } from './team-registration.js';
import { publicEventConfig, renderPublicEvent, renderUnavailableEvent, eventCalendar } from './public-events.js';
import { exchangeWebRegistrationCode,webCookie,webUser } from './web-registration.js';

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json;charset=utf-8', ...headers } });
const html = (text, status = 200) => new Response(text, { status, headers: { 'Content-Type': 'text/html;charset=utf-8' } });
const esc = value => String(value ?? '').replace(/[&<>"']/g, x => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[x]));
const persianNumber = value => String(value ?? '').replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
const escFa = value => esc(persianNumber(value));
function fail(message, status = 400) { const error = new Error(message); error.httpStatus = status; throw error; }
async function body(request, max = 1048576) {
  if (Number(request.headers.get('Content-Length') || 0) > max) fail('درخواست بیش از حد بزرگ است', 413);
  const reader = request.body?.getReader();
  if (!reader) return {};
  const chunks = []; let size = 0;
  while (true) {
    const { done, value } = await reader.read(); if (done) break;
    size += value.length; if (size > max) { await reader.cancel(); fail('درخواست بیش از حد بزرگ است', 413); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { fail('JSON نامعتبر است'); }
}
export function csv(rows, columns = Object.keys(rows[0] || {}).filter(key => !['profile', 'profile_json', 'token'].includes(key)), options = {}) {
  if (!columns.length) return '\uFEFF';
  const numeric = new Set(options?.numericColumns || []);
  const quote = (value, key) => {
    const text = String(value ?? '');
    if (key && numeric.has(key) && /^-?\d+$/.test(text)) return '"' + text + '"';
    return '"' + text.replace(/^(?:[\s\u0000-\u001f]*[=+@\-]|[\t\r])/, "'$&").replaceAll('"', '""') + '"';
  };
  return '\uFEFF' + [columns.map(col => quote(col)).join(','), ...rows.map(row => columns.map(key => quote(row[key], key)).join(','))].join('\r\n');
}
function download(content, filename, type) { return new Response(content, { headers: { 'Content-Type': type, 'Content-Disposition': `attachment; filename="${filename}"` } }); }
function shortTicketCode(value) {
  const code = String(value || '');
  return /^\d{8}$/.test(code) ? code : '';
}
function qrSvg(url) { const code = qr(0, 'M'); code.addData(url); code.make(); return code.createSvgTag({ cellSize: 4, margin: 16, scalable: true }); }
function ticketHTML(ticket, env, print = false) {
  const association=env.ASSOCIATION_NAME?.trim();
  const mapUrl = neshanUrl(ticket.place_map_url);
  const valid = ticket.order_status === 'approved';
  const online = ticket.attendance_mode === 'online';
  const meetingUrl = online && valid ? onlineMeetingUrl(ticket.meeting_url) : '';
  const onlineAccess = online && valid && !print
    ? `<div class="ticket-section" aria-label="جلسهٔ آنلاین"><span class="ticket-label">جلسهٔ آنلاین</span>${meetingUrl
        ? `<a class="ticket-join" href="${esc(meetingUrl)}" target="_blank" rel="noopener noreferrer">ورود به جلسهٔ آنلاین</a>`
        : '<span class="ticket-value">لینک جلسه هنوز اعلام نشده است. همین صفحه را دوباره بررسی کنید.</span>'}</div>`
    : '';
  const status = valid ? ticket.checked_in_at ? 'ورود ثبت شده' : 'بلیت معتبر' : 'این بلیت معتبر نیست';
  const statusClass = valid ? ticket.checked_in_at ? 'is-checked-in' : 'is-valid' : 'is-invalid';
  const brand = association?`<header class="ticket-brand"><div class="ticket-brand-copy"><strong>${esc(association)}</strong></div></header>`:`<header class="ticket-brand">
      <picture class="ticket-logo-wrap"><source media="print" srcset="/logo.png"><img class="association-logo" src="/logo-white.svg" alt="نشان ${DEFAULT_ASSOCIATION_NAME}" width="76" height="76"></picture>
      <div class="ticket-brand-copy"><strong>انجمن رباتیک</strong><span>دانشگاه فردوسی</span></div>
    </header>`;
  const details = `<div class="ticket-content">
      <section class="ticket-section ticket-event" aria-label="رویداد"><span class="ticket-label">${ticket.team_registration ? `بلیت تیمی · ${persianNumber(Number(ticket.quantity))} نفر` : 'بلیت رویداد'}</span><h2>${escFa(ticket.event_name)}</h2>${online ? '<span class="ticket-event-place">برگزاری آنلاین</span>' : ticket.place_name ? `<span class="ticket-event-place">${escFa(ticket.place_name)}</span>` : ''}</section>
      ${ticket.place_address || mapUrl ? `<div class="ticket-section ticket-address"><span class="ticket-label">نشانی</span>${ticket.place_address ? `<span class="ticket-value">${escFa(ticket.place_address)}</span>` : ''}${mapUrl ? `<a class="ticket-map" href="${esc(mapUrl)}" target="_blank" rel="noopener noreferrer">موقعیت و مسیریابی در نشان</a>` : ''}</div>` : ''}
      <div class="ticket-section ticket-status ${statusClass}"><span class="ticket-label">وضعیت ورود</span><strong>${status}</strong></div>
      ${onlineAccess}
      <div class="ticket-section ticket-qr"><span class="ticket-label">اسکن بلیت</span><img src="/ticket/${ticket.token}/qr.svg" alt="کد QR بلیت" width="240" height="240"></div>
      <div class="ticket-section ticket-code"><span class="ticket-label">کد پذیرش</span><strong dir="ltr">${escFa(shortTicketCode(ticket.checkin_code))}</strong></div>
      ${print ? `<p class="ticket-holder">${escFa(ticket.full_name)}</p>` : ''}
      ${online ? '' : '<p class="ticket-help">برای ثبت ورود، کد را به مسئول پذیرش نشان دهید</p>'}
    </div>`;
  if (!print && ticket.poster_url) {
    const posterSrc = `/api/events/${ticket.event_id}/poster`;
    return `<div class="ticket-view has-poster">${brand}<div class="ticket-columns"><div class="ticket-poster-pane"><img class="ticket-poster" src="${esc(posterSrc)}" alt="پوستر ${esc(ticket.event_name)}"></div><article class="ticket">${details}</article></div></div>`;
  }
  return `<article class="ticket">${brand}${details}</article>`;
}
function page(content, title = `بلیت ${DEFAULT_ASSOCIATION_NAME}`) { return `<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png"><link rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png"><link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png"><link rel="shortcut icon" href="/favicon.ico"><link rel="stylesheet" href="/typography.css"><link rel="stylesheet" href="/ticket.css"><body><main>${content}</main><script src="/grid.js" defer></script></body></html>`; }
async function associationPanel(asset,env,association,method){
  const response=await env.ASSETS.fetch(new Request(asset));
  if(!response.ok)return response;
  const content=(await response.text())
    .replace('class="admin-page"','class="admin-page association-instance"')
    .replace(/<!-- original-icons -->[\s\S]*?<!-- \/original-icons -->/,'')
    .replace(/( data-organizer>)[^<]*/g,(_,tagEnd)=>tagEnd+esc(association))
    .replace(/<option value="(?:differentiated|entrance_year)">[^<]*<\/option>/g,'');
  return html(method==='HEAD'?null:content);
}
function brandedTicketPage(content,title,env){
  const rendered=page(content,title);
  return html(env.ASSOCIATION_NAME?.trim()?rendered.replace(/<link rel="(?:icon|apple-touch-icon|shortcut icon)"[^>]*>/g,''):rendered);
}
function pagination(url) { return { limit: Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 100)), offset: Math.max(0, Number(url.searchParams.get('offset')) || 0) }; }
async function allPages(loader) {
  const rows = [];
  for (let offset = 0; offset <= 10000; offset += 200) {
    const part = await loader({ limit: 200, offset }); rows.push(...part);
    if (part.length < 200) return rows;
  }
  fail('خروجی بزرگ است لطفا از بکاپ کامل دیتابیس استفاده کنید', 413);
}
async function telegramAttachment(env, fileId, pdfOnly = false) {
  if (!fileId) fail('رسید پیدا نشد', 404);
  const response = await telegramFetch(env, 'getFile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file_id: fileId }), signal: AbortSignal.timeout(10000) });
  const file = await response.json();
  const path = file.result?.file_path;
  if (!file.ok || !path || path.includes('..') || !/^[A-Za-z0-9_./-]+$/.test(path)) fail('دریافت رسید از تلگرام ناموفق بود', 502);
  if (file.result.file_size > (pdfOnly ? MAX_TEAM_PDF_BYTES : 20 * 1024 * 1024)) fail('حجم فایل بیش از حد مجاز است', 413);
  const upstream = await telegramFile(env, path, { signal: AbortSignal.timeout(15000) });
  if (!upstream.ok) fail('دریافت فایل ناموفق بود', 502);
  if (pdfOnly) {
    const bytes = new Uint8Array(await upstream.arrayBuffer());
    if (bytes.length > MAX_TEAM_PDF_BYTES) fail('حجم فایل بیش از حد مجاز است', 413);
    if (new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') fail('مستندات PDF معتبر نیست', 422);
    return download(bytes, 'team-document.pdf', 'application/pdf');
  }
  const type = upstream.headers.get('Content-Type') || '';
  const safeType = /^(image\/(png|jpeg|webp)|application\/pdf)(;|$)/.test(type) ? type : 'application/octet-stream';
  return new Response(upstream.body, { headers: { 'Content-Type': safeType, 'Content-Disposition': `${safeType.startsWith('image/') ? 'inline' : 'attachment'}; filename="receipt.${safeType.includes('pdf') ? 'pdf' : 'bin'}"` } });
}

async function api(request, env, store, url) {
  const path = url.pathname, method = request.method;
  if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(method)) fail('روش درخواست مجاز نیست', 405);
  if (method !== 'GET' && !validOrigin(request, env)) fail('مبدا درخواست مجاز نیست', 403);
  const webPath=path.match(/^\/api\/web-registration\/([0-9a-f]{32})(?:\/(login|quote|reserve))?$/);
  if(webPath){
    const [,slug,action]=webPath;
    const config=publicEventConfig(env);
    const event=config&&await store.getPublicEvent(slug);
    if(!event||event.team_registration||!event.registration_open)fail('ثبت‌نام وب در دسترس نیست',404);
    const session=await webUser(request,env.DB,event.id);
    if(method==='GET'&&!action)return json({name:event.name,attendance_mode:event.attendance_mode,signed_in:Boolean(session),login_url:'https://t.me/'+config.username+'?start=web_'+event.id,
      tariff_profile_url:event.fum_student_entrance_year ? eventRegistrationLink(config.username,event.id) : null,
      form:session?await store.getRegistrationForm(event.id):null});
    if(method==='POST'&&action==='login'){
      const token=await exchangeWebRegistrationCode(env.DB,(await body(request,4096)).token,event.id);
      if(!token)fail('لینک ورود نامعتبر یا منقضی شده است',401);
      return json({ok:true},200,{'Set-Cookie':webCookie(request,token)});
    }
    if(!session)fail('ابتدا از طریق بات وارد شوید',401);
    if(method==='POST'&&['quote','reserve'].includes(action)){
      const data=await body(request,8192);
      const pricing=await store.getEventPricing(session.user_id,event.id,env.FUM_STUDENT_NUMBER_LENGTH,{requirePhone:true});
      if(pricing.requires_tariff_choice||pricing.requires_student_number||pricing.requires_entrance_year)fail('تعرفه و اطلاعات دانشجویی را در ربات تکمیل کنید و سپس دوباره مبلغ را بررسی کنید',409);
      if(pricing.unit_price>0&&!env.VERIFICATION_CHAT)fail('پرداخت این رویداد فعلاً در دسترس نیست',409);
      if(action==='quote'){
        const quote=await store.quoteOrder(session.user_id,event.id,data.quantity,env.FUM_STUDENT_NUMBER_LENGTH);
        return json({...quote,tariff_label:pricingGroupLabel(quote.pricing_group,{entranceYear:quote.fum_student_entrance_year})});
      }
      if(typeof data.request_id!=='string'||!/^([a-f0-9-]{36})$/.test(data.request_id)||!data.quote)fail('اطلاعات سفارش نامعتبر است');
      const result=await store.reserve(session.user_id,event.id,data.quote.quantity,'web:'+session.user_id+':'+data.request_id,
        {...data.quote,registration_form:data.registration_form},env.FUM_STUDENT_NUMBER_LENGTH);
      if(result.order.status==='approved')await notifyOrder(result.order,env,store);
      return json({order_id:result.order.id,status:result.order.status,tickets:result.order.status==='approved'?result.tickets.map(t=>'/ticket/'+t.token):[],bot_url:'https://t.me/'+config.username});
    }
    fail('روش درخواست مجاز نیست',405);
  }
  const posterMatch = path.match(/^\/api\/events\/(\d+)\/poster$/);
  if (posterMatch && method === 'GET') {
    const event = await store.getEvent(Number(posterMatch[1]));
    if (!event || !event.poster_url) fail('پوستر پیدا نشد', 404);
    if (event.poster_url.startsWith('data:')) {
      const m = event.poster_url.match(/^data:(image\/(?:jpeg|png|webp|gif));base64,(.+)$/);
      if (!m) fail('قالب پوستر نامعتبر است', 400);
      const mime = m[1];
      const binary = Uint8Array.from(atob(m[2]), c => c.charCodeAt(0));
      return new Response(binary, {
        headers: {
          'Content-Type': mime,
          'Cache-Control': 'public, max-age=300',
        }
      });
    }
    if (/^https?:\/\//i.test(event.poster_url)) {
      return Response.redirect(event.poster_url, 302);
    }
    fail('پوستر پیدا نشد', 404);
  }
  if (path === '/api/session' && method === 'POST') {
    const data = await body(request, 4096);
    const session = await exchangeLogin(env.DB, data.token);
    if (!session) fail('لینک ورود نامعتبر یا منقضی شده است دوباره از ربات دستور admin بگیرید', 401);
    // Revocation and owner allowlists are evaluated on every request.
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(request, session.token) });
  }
  const session = await getSession(request, env, store);
  if (!session) fail('برای ادامه از ربات وارد پنل شوید', 401);
  if (path === '/api/me') {
    return json(session.role === 'owner' || session.role === 'admin'
      ? { ...session, finance_enabled: isFinanceEnabled(env), event_publication_enabled: Boolean(publicEventConfig(env)) }
      : session);
  }
  if (path === '/api/logout' && method === 'POST') {
    await env.DB.prepare('DELETE FROM admin_sessions WHERE token_hash=?').bind(await digest(cookieToken(request))).run();
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(request, '', 0) });
  }
  if (path === '/api/event-team/events' && method === 'GET') {
    if (session.role === 'owner') return json((await allPages(opts => store.listEvents(opts))).map(({id,name,active}) => ({id,name,active,role:'owner'})));
    if (session.role === 'event_staff') return json(await store.listAccessibleEvents(session.user_id));
    fail('دسترسی ندارید',403);
  }
  const eventStaffRoute = path.match(/^\/api\/event-team\/(\d+)\/(members|attendance|check-in|registration|export)(?:\/(\d+))?$/);
  if (eventStaffRoute) {
    const [,id,action,member] = eventStaffRoute;
    const owner = session.role === 'owner';
    const access = owner ? await store.getEventSummary(id) : session.role === 'event_staff' && await store.getEventAccess(id,session.user_id);
    if (!access) fail('رویداد پیدا نشد',404);
    const manager = owner || access.role === 'manager';
    if (action === 'members' && owner) {
      if (method === 'GET' && !member) return json(await store.listEventAccess(id));
      if (method === 'POST' && !member) {
        const data = await body(request);
        await store.grantEventAccess(id,data.user_id,data.role,data.expires_at,session.user_id);
        return json({ok:true});
      }
      if (method === 'DELETE' && member) {
        await store.revokeEventAccess(id,member,session.user_id);
        return json({ok:true});
      }
    }
    if (action === 'check-in' && method === 'POST' && !member) {
      if (env.CHECKIN_RATE_LIMITER && !(await env.CHECKIN_RATE_LIMITER.limit({key:'admin:'+session.user_id})).success) fail('تعداد درخواست‌ها زیاد است',429);
      let token = String((await body(request)).token || '').trim();
      if (token.includes('/ticket/')) token = token.split('/ticket/').at(-1).split(/[?#]/)[0];
      if (owner && Number((await store.getTicket(token))?.event_id) !== Number(id)) fail('بلیت پیدا نشد',404);
      const ticket = await store.checkIn(token,session.user_id,owner ? null : Number(id));
      return json({full_name:ticket.full_name,already_checked_in:ticket.already_checked_in,checked_in_at:ticket.checked_in_at});
    }
    if (manager && action === 'registration' && method === 'PATCH' && !member) {
      const data = await body(request);
      if (typeof data.active !== 'boolean') fail('وضعیت ثبت‌نام معتبر نیست');
      const changed = await store.run(`UPDATE events SET active=?,updated_at=unixepoch() WHERE id=? AND archived=0
        AND (?=1 OR EXISTS(SELECT 1 FROM event_access WHERE event_id=events.id AND user_id=? AND role='manager' AND expires_at>unixepoch()))`,Number(data.active),Number(id),Number(owner),session.user_id);
      if (!changed.meta.changes) fail('رویداد پیدا نشد',404);
      await store.audit(session.user_id,'event.registration',id,{active:data.active});
      return json({ok:true});
    }
    if (manager && ['attendance','export'].includes(action) && method === 'GET' && !member) {
      const tickets = await allPages(opts => store.listTickets({...opts,eventId:id}));
      const records = tickets.filter(t=>t.order_status==='approved').map(({full_name,checkin_code,checked_in_at})=>({full_name,checkin_code,checked_in_at}));
      if (action === 'attendance') return json({tickets:records.length,attended:records.filter(t=>t.checked_in_at!=null).length});
      return download(csv(records,['full_name','checkin_code','checked_in_at']),'attendance.csv','text/csv;charset=utf-8');
    }
    fail('دسترسی ندارید',403);
  }
  const applicationRoute=path.match(/^\/api\/events\/(\d+)\/applications(?:\/(settings|\d+)(\/document)?)?$/);
  if(applicationRoute){
    const [,id,target,file]=applicationRoute;
    const scoped=session.role==='event_staff';
    const manager=['owner','admin'].includes(session.role)||(scoped&&(await store.getEventAccess(id,session.user_id))?.role==='manager');
    if(!manager||!await store.getEventSummary(id))fail('رویداد پیدا نشد',404);
    if(!target&&method==='GET')return json(await store.listApplications(id,pagination(url)));
    if(target==='settings'){
      if(method==='GET')return json(await store.getEventCall(id)||{enabled:0,prompt:'',closes_at:0});
      if(method==='PATCH'&&!scoped)return json(await store.saveEventCall(id,await body(request),session.user_id));
    }
    if(file&&method==='GET'){
      const row=await store.one('SELECT file_id FROM event_applications WHERE id=? AND event_id=?',Number(target),Number(id));
      if(!row?.file_id)fail('فایل پیدا نشد',404);
      return telegramAttachment(env,row.file_id,true);
    }
    if(target&&/^\d+$/.test(target)&&!file&&method==='PATCH'){
      const data=await body(request);
      return json(await store.reviewApplication(id,target,data.status,data.note,session.user_id,scoped));
    }
    fail('دسترسی ندارید',403);
  }
  if(path==='/api/gates/events'&&method==='GET'){
    const rows=session.role==='event_staff'?await store.listAccessibleEvents(session.user_id):await allPages(opts=>store.listEventSummaries(opts));
    return json(rows.map(({id,name,role})=>({id,name,role:role||session.role})));
  }
  const gateRoute=path.match(/^\/api\/gates\/(\d+)\/(manifest|sync|report)$/);
  if(gateRoute){
    const [,id,action]=gateRoute;
    const scoped=session.role==='event_staff';
    const access=scoped?await store.getEventAccess(id,session.user_id):{role:session.role};
    if(!access||!await store.getEventSummary(id))fail('رویداد پیدا نشد',404);
    if(action==='manifest'&&method==='GET'){
      const entries=(await allPages(opts=>store.listTickets({...opts,eventId:id}))).filter(t=>t.order_status==='approved');
      const tickets=await Promise.all(entries.map(async t=>({id:t.id,digest:await digest(t.token),checked_in:Boolean(t.checked_in_at)})));
      return json({event_id:Number(id),expires_at:now()+8*3600,tickets});
    }
    if(action==='sync'&&method==='POST'){
      const data=await body(request,131072);
      if(!Array.isArray(data.scans)||data.scans.length<1||data.scans.length>100)fail('تعداد اسکن‌ها معتبر نیست');
      if(env.CHECKIN_RATE_LIMITER&&!(await env.CHECKIN_RATE_LIMITER.limit({key:'gate:'+session.user_id})).success)fail('تعداد درخواست‌ها زیاد است',429);
      const results=[];
      for(const scan of data.scans)results.push(await store.recordGateScan(id,session.user_id,scan,scoped));
      return json(results);
    }
    if(action==='report'&&method==='GET'&&['owner','admin','manager'].includes(access.role)){
      return download(csv(await allPages(opts=>store.listGateScans(id,opts))),'gate-scans.csv','text/csv;charset=utf-8');
    }
    fail('دسترسی ندارید',403);
  }
  if (session.role === 'event_staff') fail('دسترسی شما محدود به رویدادهای واگذارشده است',403);
  if (path === '/api/check-in' && method === 'POST') {
    if (env.CHECKIN_RATE_LIMITER) {
      const { success } = await env.CHECKIN_RATE_LIMITER.limit({ key: `admin:${session.user_id}` });
      if (!success) fail('تعداد درخواست‌های پذیرش زیاد است؛ کمی بعد دوباره تلاش کنید', 429);
    }
    let { token } = await body(request); token = String(token || '').trim();
    if (token.includes('/ticket/')) token = token.split('/ticket/').at(-1).split(/[?#]/)[0];
    const ticket = await store.checkIn(token, session.user_id);
    return json({ id: ticket.id, code: shortTicketCode(ticket.checkin_code), event_name: ticket.event_name, first_name: ticket.first_name, last_name: ticket.last_name, full_name: ticket.full_name, checked_in_at: ticket.checked_in_at, already_checked_in: ticket.already_checked_in,
      ...(ticket.team_registration ? { team_name: ticket.team_name, team_size: ticket.quantity } : {}) });
  }
  if (session.role === 'checkin') fail('دسترسی شما فقط برای ثبت ورود است', 403);
  const registrationForm=path.match(/^\/api\/events\/(\d+)\/registration-form(\/export)?$/);
  if(registrationForm){
    const [,id,exporting]=registrationForm;
    if(!await store.getEventSummary(id))fail('رویداد پیدا نشد',404);
    if(method==='GET' && exporting)return download(csv(await store.listRegistrationAnswers(id),['order_id','full_name','answers_json']),'registration-answers.csv','text/csv;charset=utf-8');
    if(method==='GET'&&!exporting)return json(await store.getRegistrationForm(id));
    if(method==='PATCH'&&!exporting)return json(await store.saveRegistrationForm(id,(await body(request)).fields,session.user_id));
    fail('روش درخواست مجاز نیست',405);
  }
  const certificates = path.match(/^\/api\/events\/(\d+)\/certificates(?:\/([0-9a-f]{48}))?$/);
  if (certificates) {
    if (session.role !== 'owner') fail('فقط مالک می‌تواند گواهی صادر یا ابطال کند',403);
    const [,id,token]=certificates;
    if (!await store.getEventSummary(id)) fail('رویداد پیدا نشد',404);
    if (method==='GET' && !token) return json(await store.listCertificates(id));
    if (method==='POST' && !token) return json(await store.issueCertificates(id,session.user_id));
    if (method==='DELETE' && token) return json(await store.revokeCertificate(id,token,session.user_id));
    fail('روش درخواست مجاز نیست',405);
  }
  const publication = path.match(/^\/api\/events\/(\d+)\/publication$/);
  if (publication) {
    if (!publicEventConfig(env)) fail('انتشار صفحهٔ رویداد برای این نمونه تنظیم نشده است', 404);
    const [, id] = publication;
    const existing = await store.getEventPublication(id);
    if (!existing) fail('رویداد پیدا نشد', 404);
    const response = row => json({
      published: Boolean(row?.published),
      summary: row?.summary || '',
      path: row?.published ? `/event/${row.slug}` : null,
    });
    if (method === 'GET') return response(existing);
    if (method !== 'PATCH') fail('روش درخواست مجاز نیست', 405);
    const data = await body(request, 8192);
    if (typeof data?.published !== 'boolean') fail('وضعیت انتشار را مشخص کنید', 400);
    const saved = data.published ? await store.publishEvent(id, data.summary) : await store.unpublishEvent(id);
    if (data.published && !saved) fail('برای انتشار، ابتدا ثبت‌نام رویداد را فعال کنید', 409);
    await store.audit(session.user_id, data.published ? 'event.publish' : 'event.unpublish', id, {});
    return response(saved);
  }
  if (path.startsWith('/api/finance/')) {
    if (!isFinanceEnabled(env)) fail('بخش امور مالی فعال نیست', 404);
    const finance = new FinanceStore(env.DB);
    const refundCancellation=path.match(/^\/api\/finance\/orders\/([a-zA-Z0-9_-]+)\/cancel-refunded$/);
    if(refundCancellation && method==='POST') return json(await finance.cancelRefundedOrder(refundCancellation[1],session.user_id));
    if (path === '/api/finance/summary' && method === 'GET') return json(await finance.summary(url.searchParams));
    if (path === '/api/finance/entries' && method === 'GET') return json(await finance.listEntries(url.searchParams));
    if (path === '/api/finance/entries' && method === 'POST') {
      const result = await finance.createEntry(await body(request, 8192), session.user_id);
      return json(result, result.duplicate ? 200 : 201);
    }
    const entryReverse = /^\/api\/finance\/entries\/([^/]+)\/reverse$/.exec(path);
    if (entryReverse && method === 'POST') {
      const result = await finance.reverseEntry(entryReverse[1], await body(request, 4096), session.user_id);
      return json(result, result.duplicate ? 200 : 201);
    }
    const entryDetail = /^\/api\/finance\/entries\/([^/]+)$/.exec(path);
    if (entryDetail && method === 'GET') return json(await finance.getEntry(entryDetail[1]));
    const orderCash = /^\/api\/finance\/orders\/([^/]+)\/cash$/.exec(path);
    if (orderCash && method === 'PATCH') return json(await finance.updateOrderCash(orderCash[1], await body(request, 8192), session.user_id));
    const orderDetail = /^\/api\/finance\/orders\/([^/]+)$/.exec(path);
    if (orderDetail && method === 'GET') return json(await finance.getOrderDetail(orderDetail[1]));
    if (path === '/api/finance/events' && method === 'GET') return json(await finance.listEvents(url.searchParams));
    const eventOutcome = /^\/api\/finance\/events\/(\d+)\/outcome$/.exec(path);
    if (eventOutcome && method === 'PATCH') return json(await finance.setEventOutcome(eventOutcome[1], await body(request, 4096), session.user_id));
    if (path === '/api/finance/follow-up' && method === 'GET') return json(await finance.followUp(url.searchParams));
    if (path === '/api/finance/accounts' && method === 'GET') return json(await finance.listAccounts(url.searchParams));
    if (path === '/api/finance/accounts' && method === 'POST') {
      if (session.role !== 'owner') fail('فقط مالک می‌تواند حساب تعریف کند', 403);
      return json(await finance.createAccount(await body(request, 2048), session.user_id), 201);
    }
    const accountRoute = /^\/api\/finance\/accounts\/(\d+)$/.exec(path);
    if (accountRoute && method === 'PATCH') {
      if (session.role !== 'owner') fail('فقط مالک می‌تواند حساب را ویرایش کند', 403);
      return json(await finance.updateAccount(accountRoute[1], await body(request, 2048), session.user_id));
    }
    if (path === '/api/finance/export.csv' && method === 'GET') {
      const { filters, rows } = await finance.exportCsvRows(url.searchParams);
      const columns = [
        'row_id', 'local_date', 'date_basis', 'kind', 'category', 'event_id', 'event_name',
        'order_id', 'account', 'transfer_to', 'inflow_toman', 'outflow_toman', 'signed_cash_toman',
        'reconciliation_status', 'reference', 'note',
      ];
      return download(
        csv(rows, columns, { numericColumns: ['inflow_toman', 'outflow_toman', 'signed_cash_toman'] }),
        `robotics-society-finance-${filters.from.replaceAll('/', '-')}-${filters.to.replaceAll('/', '-')}.csv`,
        'text/csv;charset=utf-8',
      );
    }
    if (path === '/api/finance/backup.json' && method === 'GET') {
      if (session.role !== 'owner') fail('فقط مالک می‌تواند پشتیبان کامل مالی تهیه کند', 403);
      await store.audit(session.user_id, 'backup.export_finance', 'database', {});
      return download(
        await exportBackup(env, { includeEventQuestions: true, includeSupport: true, includeTeams: true, includeFinance: true, includeEventPublications: true,includeAdvanced:true }),
        `robotics-society-finance-${backupDate()}.json`,
        'application/json',
      );
    }
    fail('مسیر پیدا نشد', 404);
  }
  if (path === '/api/stats' && method === 'GET') {
    const stats = await store.stats();
    const jobs = await env.DB.prepare("SELECT (SELECT COUNT(*) FROM inbox WHERE status='failed') AS failed_inbox,(SELECT COUNT(*) FROM outbox WHERE status='failed') AS failed_outbox").first();
    return json({ ...stats, ...jobs });
  }
  if (path === '/api/events' && method === 'GET') return json(await store.listEventsWithRegistrationStats(pagination(url)));
  const questions = path.match(/^\/api\/events\/(\d+)\/questions(?:\/(export|\d+))?$/);
  if (questions) {
    const eventId = Number(questions[1]);
    const target = questions[2];
    if (method === 'GET' && !target) {
      const { limit, offset } = pagination(url);
      const [settings, items] = await Promise.all([
        store.getEventQuestionSettings(eventId),
        store.listEventQuestions(eventId, { limit: limit + 1, offset, status: url.searchParams.get('status') }),
      ]);
      return json({ ...settings, items: items.slice(0, limit), has_more: items.length > limit });
    }
    if (method === 'PATCH' && !target) {
      const data = await body(request, 2048);
      if (typeof data?.enabled !== 'boolean') fail('وضعیت دریافت سؤال را مشخص کنید');
      const settings = await store.saveEventQuestionSettings(eventId, data);
      await store.audit(session.user_id, 'event.questions.configure', eventId, settings);
      return json(settings);
    }
    if (method === 'PATCH' && target && target !== 'export') {
      const data = await body(request, 2048);
      if (typeof data?.selected !== 'boolean') fail('وضعیت انتخاب سؤال را مشخص کنید');
      await store.selectEventQuestion(eventId, Number(target), data);
      await store.audit(session.user_id, 'event.questions.select', eventId, { question_id: Number(target), selected: data.selected });
      return json({ ok: true });
    }
    if (method === 'GET' && target === 'export') {
      const [settings, selected] = await Promise.all([store.getEventQuestionSettings(eventId), store.selectedEventQuestions(eventId)]);
      const numbers = new Intl.NumberFormat('fa-IR');
      const entries = selected.map(({ topic, question }, index) => `${numbers.format(index + 1)}. ${topic ? `${topic}\n` : ''}${question}`);
      const content = [`سؤال‌های تأییدشدهٔ «${settings.name}»`, ...entries].join('\r\n\r\n');
      await store.audit(session.user_id, 'event.questions.export', eventId, { count: selected.length });
      return download('\uFEFF' + content, `event-${eventId}-questions.txt`, 'text/plain;charset=utf-8');
    }
    fail('مسیر پیدا نشد', 404);
  }
  if (path === '/api/audience-events' && method === 'GET') return json(await store.listAudienceEvents(pagination(url)));
  if (path === '/api/places' && method === 'GET') return json(await store.listPlaces());
  if (path === '/api/events' && method === 'POST') {
    const item = await store.saveEvent(await body(request));
    await store.audit(session.user_id, 'event.create', item.id, item.question_settings ? { question_settings: item.question_settings } : {});
    return json(item, 201);
  }
  if (path === '/api/places' && method === 'POST') { const item = await store.savePlace(await body(request)); await store.audit(session.user_id, 'place.create', item.id, {}); return json(item, 201); }
  const entity = path.match(/^\/api\/(events|places)\/(\d+)$/);
  if (entity && ['PATCH', 'DELETE'].includes(method)) {
    const kind = entity[1], id = Number(entity[2]);
    const result = method === 'DELETE'
      ? await store[kind === 'events' ? 'deleteEvent' : 'deletePlace'](id)
      : await store[kind === 'events' ? 'saveEvent' : 'savePlace'](await body(request), id);
    await store.audit(session.user_id, `${kind}.${method.toLowerCase()}`, id, result?.question_settings ? { question_settings: result.question_settings } : {});
    return json(result ?? { ok: true });
  }
  if (path === '/api/orders' && method === 'GET') return json(await store.listOrders({ ...pagination(url), status: url.searchParams.get('status') || undefined, eventId: url.searchParams.get('eventId') || undefined }));
  const singleOrder = path.match(/^\/api\/orders\/([a-zA-Z0-9_-]{1,100})$/);
  if (singleOrder && method === 'GET') {
    const order = await store.getOrder(singleOrder[1]);
    if (!order) fail('سفارش پیدا نشد', 404);
    const { tickets: _tickets, ...safeOrder } = order;
    return json({ order: safeOrder });
  }
  const review = path.match(/^\/api\/orders\/([a-zA-Z0-9-]+)\/review$/);
  if (review && method === 'POST') {
    const data = await body(request); if (typeof data.approve !== 'boolean') fail('وضعیت تایید نامعتبر است');
    const order = await store.reviewOrder(review[1], data.approve, session.user_id);
    await notifyOrder(order, env, store, `review:${order.id}:${order.status}`);
    return json(order);
  }
  const latePayment = path.match(/^\/api\/orders\/([a-zA-Z0-9-]+)\/approve-expired-payment$/);
  if (latePayment && method === 'POST') {
    if ((await body(request))?.confirmed !== true) fail('ابتدا واریز را در حساب مقصد تأیید کنید');
    return json(await store.approveExpiredPayment(latePayment[1], session.user_id));
  }
  const file = path.match(/^\/api\/orders\/([a-zA-Z0-9-]+)\/receipt$/);
  if (file && method === 'GET') return telegramAttachment(env, (await store.getOrder(file[1]))?.receipt_file_id);
  const teamRoute = /^\/api\/orders\/([a-zA-Z0-9-]+)\/team(?:\/(document))?$/.exec(path);
  if (teamRoute) {
    const teams = new TeamRegistrations(store);
    if (teamRoute[2] && method === 'GET') {
      const team = await teams.getOrderTeam(teamRoute[1]);
      return telegramAttachment(env, team.document_file_id, true);
    }
    if (!teamRoute[2] && method === 'GET') {
      const { name, event_name, members_json, team_min_members } = await teams.getOrderTeam(teamRoute[1]);
      return json({ name, event_name, members_json, team_min_members });
    }
    if (!teamRoute[2] && method === 'PATCH') {
      const data = await body(request, 4096);
      if (!Array.isArray(data?.teammates) || typeof data?.expected !== 'string') fail('فهرست اعضای تیم معتبر نیست');
      const team = await teams.getOrderTeam(teamRoute[1]);
      if (team.members_json !== data.expected) fail('فهرست اعضای تیم تغییر کرده است. صفحه را به‌روز کنید.', 409);
      return json({ members: await teams.changeMembers(team, data.teammates, session.user_id, true) });
    }
  }
  if (path === '/api/support' && method === 'GET') {
    return json(await store.listSupportTickets({ ...pagination(url), status: url.searchParams.get('status') || '' }));
  }
  const support = path.match(/^\/api\/support\/(\d+)(?:\/(claim|release|close|reply|attachments\/(\d+)))?$/);
  if (support) {
    const [, id, action, messageId] = support;
    if (method === 'GET' && messageId) return telegramAttachment(env, (await store.getSupportAttachment(id, messageId))?.file_id);
    if (method === 'GET' && !action) {
      const ticket = await store.getSupportTicket(id);
      if (!ticket) fail('تیکت پیدا نشد', 404);
      const { limit, offset } = pagination(url);
      const messages = await store.listSupportMessages(id, { limit: limit + 1, offset });
      return json({ ticket, messages: messages.slice(0, limit), has_more: messages.length > limit });
    }
    if (method === 'POST' && action === 'reply') {
      const data = await body(request, 8192);
      if (typeof data?.waitForUser !== 'boolean') fail('وضعیت پاسخ معتبر نیست');
      await store.replyToSupportTicket(id, session.user_id, data);
      return json({ ok: true }, 202);
    }
    if (method === 'POST' && ['claim', 'release', 'close'].includes(action)) {
      await store.changeSupportTicket(id, session.user_id, action, session.role === 'owner');
      return json({ ok: true });
    }
  }
  if (path === '/api/tickets' && method === 'GET') return json(await store.listTickets({ ...pagination(url), eventId: url.searchParams.get('eventId') || undefined }));
  if (path === '/api/users' && method === 'GET') return json(await store.listUsers({ ...pagination(url), search: url.searchParams.get('search') || '', audienceKey: url.searchParams.get('audienceKey') || '' }));
  if (path === '/api/export/users' && method === 'GET') return download(csv(await allPages(opts => store.listUsers(opts))), 'users.csv', 'text/csv;charset=utf-8');
  if (path === '/api/export/confirmed-participants' && method === 'GET') {
    const audienceKey = url.searchParams.get('audienceKey') || '';
    if (audienceKey && !await store.getAudienceEvent(audienceKey)) fail('رویداد پیدا نشد', 404);
    const rows = await allPages(opts => store.listUsers({ ...opts, audienceKey, confirmedOnly: true }));
    return download(csv(rows, ['id', 'first_name', 'last_name', 'username', 'phone', 'full_name']), 'confirmed-participants.csv', 'text/csv;charset=utf-8');
  }
  if (path === '/api/export/tickets' && method === 'GET') {
    const tickets = await allPages(opts => store.listTickets({ ...opts, eventId: url.searchParams.get('eventId') || undefined }));
    const rows = tickets.map(({ id, token, ...ticket }) => ({ checkin_code: shortTicketCode(ticket.checkin_code), ...ticket }));
    return download(csv(rows), 'tickets.csv', 'text/csv;charset=utf-8');
  }
  if (path === '/api/print' && method === 'GET') {
    const eventId = url.searchParams.get('eventId'); if (!eventId) fail('رویداد را انتخاب کنید');
    const offset = pagination(url).offset, limit = Math.min(100, pagination(url).limit);
    const tickets = await store.listTickets({ eventId, offset, limit });
    const route = `/api/print?eventId=${encodeURIComponent(eventId)}&amp;limit=${limit}&amp;offset=`;
    const nav = `<p class="print-help">صفحه از ردیف ${persianNumber(offset + 1)} تا ${persianNumber(offset + tickets.length)}<br>فقط بلیتهای تایید شده چاپ میشوند<br>برای ذخیره PDF یا چاپ از گزینه چاپ مرورگر استفاده کنید<br>${offset > 0 ? `<a href="${route}${Math.max(0, offset - limit)}">صفحه قبل</a> ` : ''}${tickets.length === limit ? `<a href="${route}${offset + limit}">صفحه بعد</a>` : ''}</p>`;
    return brandedTicketPage(nav + tickets.filter(t => t.order_status === 'approved').map(t => ticketHTML(t, env, true)).join(''), 'چاپ بلیت',env);
  }
  if (path === '/api/broadcast' && method === 'GET') return json(await store.listBroadcasts(pagination(url)));
  if (path === '/api/broadcast/users' && method === 'GET') return json(await store.findBroadcastUsers(url.searchParams.get('search') || ''));
  if (path === '/api/broadcast/preview' && method === 'POST') {
    const data = await body(request, 32768);
    const audience = await store.broadcastAudience(data?.audience);
    const { recipients, label } = audience;
    return json(recipients ? { count: recipients.length, label, recipients }
      : { count: await store.broadcastRecipients(audience.selector), label });
  }
  const cancelBroadcast = /^\/api\/broadcast\/([a-f0-9-]{36})\/cancel$/.exec(path);
  if (cancelBroadcast && method === 'POST') return json(await store.cancelBroadcast(cancelBroadcast[1], session.user_id));
  if (path === '/api/broadcast' && method === 'POST') {
    const data = await body(request, 49152); if (typeof data?.text !== 'string' || !data.text.trim() || data.text.length > 3500) fail('متن پیام باید بین یک تا ۳۵۰۰ نویسه باشد');
    if (Object.hasOwn(data, 'audience')) {
      const { request_id: id, scheduled_at: scheduledAt = null } = data;
      if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) fail('شناسهٔ ارسال معتبر نیست');
      if (scheduledAt !== null && (!Number.isSafeInteger(scheduledAt) || scheduledAt < 1 || scheduledAt > 253402300799)) {
        fail('زمان ارسال معتبر نیست');
      }
      const audience = await store.broadcastAudience(data.audience);
      return json(await store.createBroadcast(id, data.text.trim(), audience, scheduledAt, session.user_id), 202);
    }
    if (data.audience_key && !await store.getAudienceEvent(data.audience_key)) fail('دسته رویداد پیدا نشد');
    if (data.event_id && !await store.getEvent(Number(data.event_id))) fail('رویداد پیدا نشد');
    const id = crypto.randomUUID();
    await store.enqueue('__broadcast', { text: data.text, audience_key: data.audience_key || null, event_id: data.event_id ? Number(data.event_id) : null, actor_id: session.user_id, broadcast_id: id }, id);
    await store.audit(session.user_id, 'broadcast', id, { audience_key: data.audience_key || null, event_id: data.event_id || null });
    return json({ queued: true, id }, 202);
  }
  if (path === '/api/expire' && method === 'POST') { await store.expireOrders(); return json({ ok: true }); }
  if (path === '/api/telegram-abuse-blocks' && method === 'GET') return json(await store.listTelegramAbuseBlocks(pagination(url)));
  const blockedAccount = path.match(/^\/api\/telegram-abuse-blocks\/(\d+)$/);
  if (blockedAccount && method === 'DELETE') {
    await store.unblockTelegramAbuse(blockedAccount[1], session.user_id);
    return json({ ok: true });
  }
  if (path === '/api/backup' && method === 'GET') {
    await store.audit(session.user_id, 'backup.export', 'database', {});
    return download(await exportBackup(env, { includeEventQuestions: true, includeSupport: true, includeTeams: true, includeEventPublications: true,includeAdvanced:true }), `robotics-society-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
  }
  if (path.startsWith('/api/admins')) {
    if (session.role !== 'owner') fail('فقط مالک میتواند دسترسی مدیران را تغییر دهد', 403);
    if (path === '/api/admins' && method === 'GET') return json(await store.listAdmins());
    if (path === '/api/admins' && method === 'POST') {
      const data = await body(request); if (!['admin', 'checkin'].includes(data.role) || !Number.isSafeInteger(Number(data.user_id)) || Number(data.user_id) <= 0) fail('شناسه یا نقش نامعتبر است');
      await store.setAdmin(Number(data.user_id), data.role); await store.audit(session.user_id, 'admin.grant', data.user_id, { role: data.role }); return json({ ok: true });
    }
    const target = path.match(/^\/api\/admins\/(\d+)$/);
    if (target && method === 'DELETE') { await store.removeAdmin(Number(target[1])); await store.audit(session.user_id, 'admin.revoke', target[1], {}); return json({ ok: true }); }
  }
  fail('مسیر پیدا نشد', 404);
}

async function route(request, env, ctx) {
  const url = new URL(request.url), association=env.ASSOCIATION_NAME?.trim(),store = new Store(env.DB,{associationName:association,supportContact:env.ASSOCIATION_SUPPORT_CONTACT?.trim()});
  if (url.pathname === '/health' && request.method === 'GET') return json({ ok: true, app: 'robotics-society' });
  if (url.pathname === '/telegram' && request.method === 'POST') {
    if (!env.BOT_TOKEN || !env.WEBHOOK_SECRET || !await safeEqual(request.headers.get('X-Telegram-Bot-Api-Secret-Token'), env.WEBHOOK_SECRET)) return json({ error: 'Forbidden' }, 403);
    const update = await body(request, 262144);
    const streamKey = await receiveUpdate(env, update);
    if (streamKey !== null && !env.DEFER_TELEGRAM_JOBS) {
      ctx.waitUntil(runJobs(env, env.QUEUE_LANES ? { inboxLimit: 4 } : { streamKey })
        .catch(() => console.error('Background job failed — inspect durable queue')));
    }
    return json({ ok: true });
  }
  if (url.pathname.startsWith('/api/')) return api(request, env, store, url);
  if (request.method !== 'GET' && request.method !== 'HEAD') fail('روش درخواست مجاز نیست', 405);
  const certificate = url.pathname.match(/^\/certificate\/([0-9a-f]{48})$/);
  if (certificate) {
    const row=await store.getCertificate(certificate[1]);
    const valid=Boolean(row?.valid);
    const status=row?200:404;
    const content=valid?`<article class="ticket"><h1>گواهی حضور</h1><p>${esc(row.holder_name)}</p><p>در رویداد «${esc(row.event_name)}» حضور داشته است.</p><p>${esc(row.starts_at ? new Date(row.starts_at).toLocaleDateString('fa-IR',{timeZone:'Asia/Tehran'}) : '')}</p><p>وضعیت استعلام: معتبر</p><p>کد استعلام <bdi>${certificate[1]}</bdi></p></article>`:'<article class="ticket"><h1>گواهی معتبر در دسترس نیست</h1></article>';
    return html(request.method==='HEAD'?null:page(content,'استعلام گواهی حضور'),status);
  }
  const publicEvent = url.pathname.match(/^\/event\/([0-9a-f]{32})(\/calendar\.ics)?$/);
  if (publicEvent) {
    const config = publicEventConfig(env);
    const event = config && await store.getPublicEvent(publicEvent[1]);
    if (publicEvent[2]) {
      const calendar = event && eventCalendar(event,new URL('/event/'+publicEvent[1],env.PUBLIC_URL).href);
      if (!calendar) fail('تقویم پیدا نشد',404);
      return new Response(request.method==='HEAD'?null:calendar,{headers:{'Content-Type':'text/calendar;charset=utf-8','Content-Disposition':'attachment; filename="event.ics"'}});
    }
    if (request.method === 'HEAD') return html(null, event ? 200 : 404);
    return event ? html(renderPublicEvent({...event,calendar_path:url.pathname+'/calendar.ics',web_path:'/event-web.html?event='+publicEvent[1]}, config)) : html(renderUnavailableEvent(), 404);
  }
  const ticket = url.pathname.match(/^\/ticket\/([a-f0-9]{64})(\/qr\.svg)?$/);
  if (ticket) {
    const row = await store.getPublicTicket(ticket[1]); if (!row) fail('بلیت پیدا نشد', 404);
    if (ticket[2]) return new Response(qrSvg(`${env.PUBLIC_URL.replace(/\/$/, '')}/ticket/${row.token}`), { headers: { 'Content-Type': 'image/svg+xml;charset=utf-8' } });
    return brandedTicketPage(ticketHTML(row,env),association?'بلیت '+association:undefined,env);
  }
  if (url.pathname === '/') return Response.redirect(new URL('/admin', request.url), 302);
  const assets = ['/admin', '/admin.html', '/admin.js', '/finance.js', '/finance.css', '/jalali.js', '/grid.js', '/typography.css', '/style.css', '/ticket.css', '/logo.png', '/logo-white.svg', '/favicon.ico', '/favicon.png', '/favicon-32x32.png', '/favicon-16x16.png', '/apple-touch-icon.png', '/favicon.svg'];
  const lahzehFont = /^\/fonts\/lahzeh\/(Lahzeh-(?:Thin|ExtraLight|Light|Regular|Medium|SemiBold|Bold|ExtraBold|Black)\.ttf)$/.exec(url.pathname);
  const peydaFont = /^\/fonts\/peyda\/(Peyda-(?:Thin|ExtraLight|Light|Regular|Medium|SemiBold|Bold|ExtraBold|Black)\.ttf)$/.exec(url.pathname);
  const kvFont = lahzehFont || peydaFont;
  if (kvFont && env.WEB_FONTS) {
    const font = await env.WEB_FONTS.get(kvFont[1], { type: 'arrayBuffer', cacheTtl: 86400 });
    if (font) return new Response(request.method === 'HEAD' ? null : font, { headers: {
      'Content-Type': 'font/ttf', 'Content-Length': String(font.byteLength), 'Cache-Control': 'public, max-age=86400',
    } });
  }
  if (!kvFont && !['/event-public.css','/event-team.html','/event-team.js','/event-certificates.html','/event-certificates.js','/event-form.html','/event-form.js','/event-web.html','/event-web.js','/event-applications.html','/event-applications.js','/gate/','/gate.html','/gate.js','/gate-sw.js'].includes(url.pathname) && !assets.includes(url.pathname) && !/^\/fonts\/(?:Meem-[A-Za-z]+\.ttf|fontawesome-webfont\.woff2)$/.test(url.pathname)) fail('مسیر پیدا نشد', 404);
  const asset = new URL(request.url); if (url.pathname === '/admin') asset.pathname = '/admin.html';
  if(url.pathname==='/gate/')asset.pathname='/gate.html';
  if(association&&asset.pathname==='/admin.html')return associationPanel(asset,env,association,request.method);
  return env.ASSETS.fetch(new Request(asset, request));
}
export async function handleRequest(request, env, ctx = { waitUntil: promise => promise.catch(console.error) }) {
  let response;
  try { response = await route(request, env, ctx); }
  catch (error) {
    const status = error.httpStatus || (error.code ? 409 : 500);
    response = json({ error: status === 500 ? 'خطای داخلی لطفا دوباره تلاش کنید' : error.message, code: error.code }, status);
  }
  const hardened = new Response(response.body, response);
  hardened.headers.set('X-Content-Type-Options', 'nosniff');
  hardened.headers.set('Referrer-Policy', 'no-referrer');
  hardened.headers.set('X-Frame-Options', 'DENY');
  if (!hardened.headers.has('Cache-Control')) hardened.headers.set('Cache-Control', 'no-store');
  hardened.headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  hardened.headers.set('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  hardened.headers.set('Strict-Transport-Security', 'max-age=31536000');
  return hardened;
}
