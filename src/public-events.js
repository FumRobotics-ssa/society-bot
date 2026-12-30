import { formatEventSchedule } from '../public/jalali.js';
import { eventRegistrationLink } from './bot.js';
import { neshanUrl } from './store.js';
import { studentTariffAudience } from './pricing.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const localizedAmount = new Intl.NumberFormat('fa-IR');
const currency = amount => amount > 0 ? localizedAmount.format(amount) + ' تومان' : 'رایگان';

export function publicEventConfig(env) {
  const organizer = env.PUBLIC_EVENT_ORGANIZER?.trim();
  const username = env.PUBLIC_EVENT_BOT_USERNAME?.trim();
  return organizer && /^[A-Za-z0-9_]{5,32}$/.test(username || '') ? { organizer, username } : null;
}

function document(title, preview, content) {
  return `<!doctype html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>${escape(title)}</title>
  <meta property="og:title" content="${escape(title)}">
  <meta property="og:description" content="${escape(preview)}">
  <link rel="stylesheet" href="/typography.css">
  <link rel="stylesheet" href="/event-public.css">
</head>
<body><main>${content}</main></body>
</html>`;
}

export function renderUnavailableEvent() {
  const title = 'صفحهٔ رویداد در دسترس نیست';
  return document(title, '', `<h1>${title}</h1>`);
}
export function eventCalendar(event, publicUrl) {
  const start = new Date(event.starts_at);
  if (!event.starts_at || !Number.isFinite(start.getTime())) return null;
  const stamp = date => date.toISOString().replace(/[-:]|\.\d{3}/g,'');
  const value = input => String(input || '').replace(/\\/g,'\\\\').replace(/\r?\n|\r/g,'\\n').replace(/[,;]/g,'\\$&');
  const lines = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Ferdowsi University of Mashhad Robotics Society//Events//FA','BEGIN:VEVENT',
    'UID:'+new URL(publicUrl).hostname+'-'+event.id,
    'DTSTAMP:'+stamp(new Date()),'DTSTART:'+stamp(start),'SUMMARY:'+value(event.name)];
  const end = new Date(event.ends_at);
  if (event.ends_at && Number.isFinite(end.getTime()) && end>start) lines.push('DTEND:'+stamp(end));
  if (event.attendance_mode === 'online') lines.push('LOCATION:آنلاین');
  else if (event.place_name || event.place_address) lines.push('LOCATION:'+value([event.place_name,event.place_address].filter(Boolean).join('، ')));
  lines.push('URL:'+publicUrl,'END:VEVENT','END:VCALENDAR');
  const encoder = new TextEncoder();
  return lines.map(line=>{
    let result='', column=0;
    for (const char of line) {
      const size=encoder.encode(char).length;
      if (column+size>75) { result+='\r\n ';column=1; }
      result+=char;column+=size;
    }
    return result;
  }).join('\r\n')+'\r\n';
}

export function renderPublicEvent(event, { organizer, username }) {
  const date = formatEventSchedule(event.starts_at, event.ends_at) || 'زمان برگزاری اعلام نشده است';
  const deadline = event.registration_closes_at && formatEventSchedule(event.registration_closes_at * 1000);
  const cost = event.pricing_mode === 'differentiated'
    ? `${event.fum_student_entrance_year ? 'سایر شرکت‌کننده‌ها' : 'عموم'} ${currency(event.price)} · ${studentTariffAudience(event.fum_student_entrance_year)} ${currency(event.fum_student_price)}`
    : currency(event.is_paid ? event.price : 0);
  const map = neshanUrl(event.place_map_url);
  const venue = event.attendance_mode === 'online'
    ? '<div><dt>نوع برگزاری</dt><dd>آنلاین<span>لینک جلسه پس از تأیید ثبت‌نام در صفحهٔ بلیت در دسترس است.</span></dd></div>'
    : `<div><dt>مکان</dt><dd>${escape(event.place_name || 'مکان اعلام نشده است')}
      ${event.place_address ? `<span>${escape(event.place_address)}</span>` : ''}
      ${map ? `<a href="${escape(map)}" rel="noreferrer">مسیریابی در نشان</a>` : ''}</dd></div>`;
  const open = event.registration_open && !event.full;
  const status = !event.registration_open
    ? event.active ? 'مهلت ثبت‌نام پایان یافته است' : 'ثبت‌نام متوقف است'
    : event.full ? 'ظرفیت تکمیل است' : 'ثبت‌نام باز است';
  const content = `<header>
  <p class="organizer">${escape(organizer)}</p>
  <h1>${escape(event.name)}</h1>
  <p class="status${open ? ' open' : ''}">${status}</p>
</header>
${event.summary ? `<p class="summary">${escape(event.summary)}</p>` : ''}
<dl>
  <div><dt>زمان برگزاری</dt><dd>${escape(date)}</dd></div>
  ${venue}
  <div><dt>${event.team_registration ? 'هزینهٔ هر تیم' : 'هزینهٔ هر بلیت'}</dt><dd>${escape(cost)}</dd></div>
  ${deadline ? `<div><dt>مهلت ثبت‌نام</dt><dd>${escape(deadline)}</dd></div>` : ''}
</dl>
${open ? `<a class="register" href="${escape(eventRegistrationLink(username, event.id))}">ثبت‌نام در تلگرام</a>` : ''}
${open && !event.team_registration && event.web_path ? `<p><a href="${escape(event.web_path)}">ثبت‌نام در وب</a></p>` : ''}
${!open && event.registration_open && event.full ? `<a class="register" href="${escape(eventRegistrationLink(username,event.id))}">فهرست انتظار در تلگرام</a>` : ''}
${event.starts_at ? '<p><a href="'+escape(event.calendar_path || '')+'">افزودن به تقویم</a></p>' : ''}`;
  return document(event.name, `${organizer} | ${date} | ${status}`, content);
}
