import { formatEventSchedule } from '../public/jalali.js';
import { eventRegistrationLink } from './bot.js';
import { neshanUrl } from './store.js';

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

export function renderPublicEvent(event, { organizer, username }) {
  const date = formatEventSchedule(event.starts_at, event.ends_at) || 'زمان برگزاری اعلام نشده است';
  const deadline = event.registration_closes_at && formatEventSchedule(event.registration_closes_at * 1000);
  const cost = event.pricing_mode === 'differentiated'
    ? `عموم ${currency(event.price)} · دانشجوی فردوسی ${currency(event.fum_student_price)}`
    : currency(event.is_paid ? event.price : 0);
  const map = neshanUrl(event.place_map_url);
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
  <div><dt>مکان</dt><dd>${escape(event.place_name || 'مکان اعلام نشده است')}
    ${event.place_address ? `<span>${escape(event.place_address)}</span>` : ''}
    ${map ? `<a href="${escape(map)}" rel="noreferrer">مسیریابی در نشان</a>` : ''}</dd></div>
  <div><dt>${event.team_registration ? 'هزینهٔ هر تیم' : 'هزینهٔ هر بلیت'}</dt><dd>${escape(cost)}</dd></div>
  ${deadline ? `<div><dt>مهلت ثبت‌نام</dt><dd>${escape(deadline)}</dd></div>` : ''}
</dl>
${open ? `<a class="register" href="${escape(eventRegistrationLink(username, event.id))}">ثبت‌نام در تلگرام</a>` : ''}`;
  return document(event.name, `${organizer} | ${date} | ${status}`, content);
}
