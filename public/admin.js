import { formatEventSchedule, formatJalaliDate, jalaliFirstWeekday, jalaliMonthLength, jalaliMonths, jalaliTimeToIso, latinNumber, parseJalaliDate, persianNumber, tehranDateTime } from './jalali.js';

/* Admin credentials live only in an HttpOnly server session; no persistent browser tokens. */
const $ = (id) => document.getElementById(id);

const VIEW_CATALOGS = {
  overview: ['events', 'places'],
  events: ['events', 'places'],
  places: ['places'],
  orders: ['events'],
  tickets: ['events'],
  users: ['audienceEvents'],
  broadcast: ['audienceEvents'],
  finance: [],
  support: [],
  checkin: [],
  admins: [],
  settings: [],
};

const catalogCache = {
  events: { data: null, promise: null, version: 0 },
  audienceEvents: { data: null, promise: null, version: 0 },
  places: { data: null, promise: null, version: 0 },
};

const state = {
  me: null,
  view: 'overview',
  events: [],
  audienceEvents: [],
  places: [],
  ordersData: null,
  ticketsData: null,
  camera: null,
  timer: null,
  loading: 0,
  loadAbort: null,
  focusedOrderId: null,
  pages: { orders: 0, tickets: 0, users: 0, support: 0, broadcast: 0, abuseBlocks: 0 },
};

const broadcast = { eventKeys: new Set(), users: new Map(), preview: null, hadPreview: false, request: null };
const titles = { overview: 'نمای کلی', events: 'رویدادها', places: 'مکان‌ها', orders: 'بررسی پرداخت‌ها', finance: 'امور مالی', support: 'تیکت‌های پشتیبانی', tickets: 'بلیت‌ها', checkin: 'ثبت ورود', users: 'شرکت‌کنندگان', broadcast: 'پیام‌رسانی', admins: 'مدیران', settings: 'داده‌ها و پشتیبان' };
const supportStatuses = { new: 'جدید', in_review: 'در حال بررسی', waiting_user: 'منتظر پاسخ کاربر', closed: 'بسته' };
const statusNames = { pending: 'در انتظار بررسی', pending_payment: 'در انتظار پرداخت', reserved: 'رزروشده', confirmed: 'تأییدشده', completed: 'تکمیل‌شده', paid: 'پرداخت‌شده', approved: 'تأییدشده', rejected: 'ردشده', cancelled: 'لغوشده', expired: 'منقضی‌شده', attended: 'ورود ثبت‌شده', issued: 'صادرشده', valid: 'معتبر', active: 'فعال' };
const roleNames = { owner: 'مالک', admin: 'مدیر', checkin: 'مسئول پذیرش' };
const faNumber = new Intl.NumberFormat('fa-IR');
const number = (value) => faNumber.format(Number(value) || 0);
const array = (value, key) => Array.isArray(value) ? value : (value?.[key] || value?.items || value?.data || []);
const yes = (value) => value === true || value === 1 || value === '1';

const mobileNavMQ = window.matchMedia('(max-width: 900px)');
const reducedMotionMQ = window.matchMedia('(prefers-reduced-motion: reduce)');
const scrollBehaviour = () => (reducedMotionMQ.matches ? 'auto' : 'smooth');

let revealObserver = null;

function revealNow(node) {
  node.setAttribute('data-scroll-reveal', 'revealed');
}

function setupOverviewScrollReveal() {
  const targets = document.querySelectorAll('#view-overview [data-scroll-reveal]');
  if (!targets.length) return;
  if (reducedMotionMQ.matches || !('IntersectionObserver' in window)) {
    targets.forEach(revealNow);
    return;
  }
  if (!revealObserver) {
    revealObserver = new IntersectionObserver((entries, obs) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        revealNow(entry.target);
        obs.unobserve(entry.target);
      }
    }, { threshold: 0.15 });
  }
  targets.forEach((node) => {
    if (node.dataset.revealBound === '1') return;
    node.dataset.revealBound = '1';
    const rect = node.getBoundingClientRect();
    if (rect.top <= window.innerHeight * 0.92) {
      revealNow(node);
    } else {
      node.setAttribute('data-scroll-reveal', 'pending');
      revealObserver.observe(node);
    }
  });
}

reducedMotionMQ.addEventListener('change', () => {
  if (reducedMotionMQ.matches) {
    revealObserver?.disconnect();
    document.querySelectorAll('[data-scroll-reveal]').forEach(revealNow);
  }
});

let toastTimer;
let userSearchTimer;
let eventFormTrigger = null;
let supportOpener = null;
let orderDetailOpener = null;
let mobileMenuReturnFocus = true;
let financeModule = null;
let financeModulePromise = null;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== null && text !== undefined) node.textContent = String(text);
  if (className) node.className = className;
  return node;
}

function ltr(text, className = 'mono') {
  const node = el('bdi', text, className);
  node.dir = 'ltr';
  return node;
}

function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6000);
}

function empty(container, title, message = '', actionButton = null) {
  const box = el('div', null, 'empty');
  box.append(el('strong', title), el('span', message));
  if (actionButton) box.append(actionButton);
  container.replaceChildren(box);
}

function badge(status, labelOverride = null) {
  let style = 'badge';
  if (['pending', 'pending_payment', 'reserved', 'new', 'in_review', 'waiting_user'].includes(status)) style += ' warn';
  else if (['rejected', 'cancelled', 'expired', 'closed', 'failed'].includes(status)) style += ' error';
  else if (['issued', 'muted', 'inactive'].includes(status)) style += ' muted';
  const text = labelOverride ?? (statusNames[status] || supportStatuses[status] || status || '—');
  return el('span', text, style);
}

function date(value) {
  if (!value) return 'زمان تعیین نشده';
  const d = new Date(typeof value === 'number' && value < 100000000000 ? value * 1000 : value);
  return Number.isNaN(d.getTime()) ? String(value) : new Intl.DateTimeFormat('fa-IR-u-ca-persian', { timeZone: 'Asia/Tehran', dateStyle: 'medium', timeStyle: 'short' }).format(d);
}

function ticketCode(value) {
  const code = String(value || '');
  return /^\d{8}$/.test(code) ? code : '';
}

const calendar = { year: 0, month: 0, day: 1 };
let dateInput;
let dateTrigger;
let timeInput;
let timeTrigger;

function selectedJalaliDate(input) {
  try { return parseJalaliDate(input.value); } catch { return null; }
}

function syncJalaliSelects() {
  const currentYear = tehranDateTime().year;
  const firstYear = Math.max(1200, currentYear - 20);
  const lastYear = Math.min(1700, currentYear + 20);
  const years = new Set(Array.from({ length: lastYear - firstYear + 1 }, (_, index) => firstYear + index));
  years.add(calendar.year);
  $('jalali-year').replaceChildren(...[...years].sort((a, b) => a - b).map(year => {
    const option = el('option', persianNumber(year)); option.value = String(year); return option;
  }));
  $('jalali-month').replaceChildren(...jalaliMonths.map((month, index) => {
    const option = el('option', month); option.value = String(index + 1); return option;
  }));
  const length = jalaliMonthLength(calendar.year, calendar.month);
  calendar.day = Math.min(calendar.day, length);
  $('jalali-day').replaceChildren(...Array.from({ length }, (_, index) => {
    const day = index + 1, option = el('option', persianNumber(day)); option.value = String(day); return option;
  }));
  $('jalali-year').value = String(calendar.year);
  $('jalali-month').value = String(calendar.month);
  $('jalali-day').value = String(calendar.day);
}

function renderJalaliCalendar(focusDay = null) {
  if (focusDay !== null) calendar.day = focusDay;
  const { year, month } = calendar;
  calendar.day = Math.min(calendar.day, jalaliMonthLength(year, month));
  syncJalaliSelects();
  $('jalali-dialog-title').textContent = `${jalaliMonths[month - 1]} ${persianNumber(year)}`;
  const days = $('jalali-days');
  days.replaceChildren();
  for (let i = 0; i < jalaliFirstWeekday(year, month); i++) days.append(el('span', null, 'jalali-empty'));
  const today = tehranDateTime();
  for (let day = 1; day <= jalaliMonthLength(year, month); day++) {
    const current = calendar.day === day;
    const isToday = today.year === year && today.month === month && today.day === day;
    const item = el('button', persianNumber(day), 'jalali-day' + (current ? ' selected' : '') + (isToday ? ' today' : ''));
    item.type = 'button'; item.dataset.day = String(day);
    item.setAttribute('aria-label', `${persianNumber(day)} ${jalaliMonths[month - 1]} ${persianNumber(year)}`);
    item.setAttribute('aria-pressed', String(Boolean(current)));
    item.addEventListener('click', () => renderJalaliCalendar(day));
    days.append(item);
  }
  while (days.children.length < 42) days.append(el('span', null, 'jalali-empty'));
  if (focusDay) days.querySelector(`[data-day="${focusDay}"]`)?.focus();
}

function chooseJalaliDate(day) {
  dateInput.value = formatJalaliDate({ year: calendar.year, month: calendar.month, day });
  dateInput.dispatchEvent(new Event('change', { bubbles: true }));
  $('jalali-dialog').close();
}

function shiftJalaliMonth(amount, focusDay = calendar.day) {
  const index = calendar.year * 12 + calendar.month - 1 + amount;
  const year = Math.floor(index / 12), month = index - year * 12 + 1;
  if (year < 1200 || year > 1700) return;
  calendar.year = year; calendar.month = month; calendar.day = focusDay;
  renderJalaliCalendar(Math.min(focusDay, jalaliMonthLength(year, month)));
}

function openJalaliCalendar(input, trigger = null) {
  dateInput = input;
  dateTrigger = trigger || document.activeElement;
  const startDate = input.id === 'event-end-date' ? selectedJalaliDate($('event-jalali-date')) : null;
  const selected = selectedJalaliDate(input) || startDate || tehranDateTime();
  calendar.year = selected.year; calendar.month = selected.month; calendar.day = selected.day;
  renderJalaliCalendar();
  $('jalali-dialog').showModal();
  $('jalali-days').querySelector(`[data-day="${selected.day}"]`)?.focus();
}

function openTimePicker(input, trigger = null) {
  timeInput = input;
  timeTrigger = trigger || document.activeElement;
  const label = input.dataset.pickerLabel || 'ساعت';
  $('time-dialog-title').textContent = `انتخاب ${label}`;
  $('time-hour').setAttribute('aria-label', label);
  const parsed = /^(\d{2}):(\d{2})$/.exec(latinNumber(input.value || input.placeholder).trim());
  const current = tehranDateTime();
  const selectedHour = parsed ? Number(parsed[1]) : current.hour;
  const selectedMinute = parsed ? Number(parsed[2]) : current.minute;
  $('time-hour').replaceChildren(...Array.from({ length: 24 }, (_, hour) => {
    const option = el('option', persianNumber(String(hour).padStart(2, '0'))); option.value = String(hour).padStart(2, '0'); return option;
  }));
  $('time-minute').replaceChildren(...Array.from({ length: 60 }, (_, minute) => {
    const option = el('option', persianNumber(String(minute).padStart(2, '0'))); option.value = String(minute).padStart(2, '0'); return option;
  }));
  $('time-hour').value = String(selectedHour).padStart(2, '0');
  $('time-minute').value = String(selectedMinute).padStart(2, '0');
  $('time-dialog').showModal();
}

function chooseTime() {
  timeInput.value = persianNumber(`${$('time-hour').value}:${$('time-minute').value}`);
  timeInput.dispatchEvent(new Event('change', { bubbles: true }));
  $('time-dialog').close();
}

function connectPicker(field, buttonId, open) {
  const input = $(field);
  const btn = $(buttonId);
  btn.addEventListener('click', () => open(input, btn));
  input.addEventListener('click', () => open(input, btn));
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  const method = (options.method || 'GET').toUpperCase();
  const signal = method === 'GET' ? options.signal : undefined;
  const response = await fetch(path, {
    ...options,
    method,
    signal,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  let data;
  try { data = await response.json(); } catch { data = {}; }
  if (!response.ok) {
    if (response.status === 401 && !path.endsWith('/session')) {
      invalidateAllCaches();
      showLogin('نشست شما تمام شده است؛ یک لینک ورود جدید از ربات بگیرید');
    }
    const detail = typeof data.error === 'string' ? data.error : data.error?.message || data.message;
    throw new Error(detail || (response.status === 429 ? 'تعداد درخواست‌ها زیاد است؛ کمی بعد دوباره تلاش کنید' : 'انجام درخواست ممکن نشد'));
  }
  return data;
}

async function action(btn, task) {
  if (btn?.disabled) return;
  let origLabel = null;
  if (btn) {
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    if (btn.childElementCount === 0 && btn.textContent) {
      origLabel = btn.textContent;
      if (!btn.getAttribute('aria-label')) btn.dataset.tempAria = origLabel;
      if (!btn.getAttribute('aria-label')) btn.setAttribute('aria-label', origLabel);
      btn.textContent = 'در حال انجام…';
    }
  }
  try { await task(); } catch (error) { toast(error.message || 'خطایی رخ داد'); }
  finally {
    if (btn) {
      btn.removeAttribute('aria-busy');
      btn.disabled = false;
      if (origLabel !== null) btn.textContent = origLabel;
      if (btn.dataset.tempAria) {
        btn.removeAttribute('aria-label');
        delete btn.dataset.tempAria;
      }
    }
  }
}

function button(label, handler, classes = 'button secondary small', ariaLabel = null) {
  const node = el('button', label, classes);
  node.type = 'button';
  if (ariaLabel) node.setAttribute('aria-label', ariaLabel);
  node.addEventListener('click', () => action(node, handler));
  return node;
}

function link(label, href, classes = 'button secondary small', newTab = false, ariaLabel = null) {
  const node = el('a', label, classes);
  node.href = href;
  if (ariaLabel) node.setAttribute('aria-label', ariaLabel);
  if (newTab) { node.target = '_blank'; node.rel = 'noopener noreferrer'; }
  return node;
}

function copyButton(rawValue, label = 'کپی', ariaLabel = 'کپی مقدار') {
  const btn = el('button', label, 'button secondary small');
  btn.type = 'button';
  btn.setAttribute('aria-label', ariaLabel);
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(String(rawValue ?? ''));
      toast('مقدار کپی شد');
    } catch {
      toast('کپی در حافظه موقت ممکن نشد');
    }
  });
  return btn;
}

function table(container, headings, rows, options = {}) {
  const {
    caption = '',
    emptyTitle = 'هنوز موردی ثبت نشده',
    emptyMessage = 'با تغییر فیلترها می‌توانید موارد دیگر را ببینید',
    hasFilters = false,
    onClearFilters = null,
    tableClass = '',
    wrapRegionLabel = '',
    wrapFocusable = false,
    cellClasses = [],
    responsive = true,
  } = options;

  if (!rows.length) {
    if (hasFilters && onClearFilters) {
      return empty(container, 'موردی با این فیلترها پیدا نشد', 'برای دیدن همهٔ موارد می‌توانید فیلترها را پاک کنید', button('پاک کردن فیلترها', onClearFilters));
    }
    return empty(container, emptyTitle, emptyMessage);
  }

  const wrap = el('div', null, 'table-wrap' + (responsive ? ' table-responsive' : ''));
  if (wrapFocusable) wrap.tabIndex = 0;
  if (wrapRegionLabel) {
    wrap.setAttribute('role', 'region');
    wrap.setAttribute('aria-label', wrapRegionLabel);
  }
  const t = el('table', null, tableClass || null);
  if (caption) {
    t.append(el('caption', caption, 'sr-only'));
  }
  const head = el('thead');
  const tr = el('tr');
  headings.forEach((heading) => { const th = el('th', heading); th.scope = 'col'; tr.append(th); });
  head.append(tr);
  const body = el('tbody');
  rows.forEach((values) => {
    const row = el('tr');
    values.forEach((value, idx) => {
      const cell = el('td', null, cellClasses[idx] || null);
      const heading = headings[idx];
      if (responsive && heading) {
        const lbl = el('span', heading, 'cell-label');
        lbl.setAttribute('aria-hidden', 'true');
        const valSpan = el('span', null, 'cell-value');
        if (value instanceof Node) valSpan.append(value);
        else valSpan.textContent = value === null || value === undefined || value === '' ? '—' : String(value);
        cell.append(lbl, valSpan);
      } else if (value instanceof Node) {
        cell.append(value);
      } else {
        cell.textContent = value === null || value === undefined || value === '' ? '—' : String(value);
      }
      row.append(cell);
    });
    body.append(row);
  });
  t.append(head, body);
  wrap.append(t);
  container.replaceChildren(wrap);
}

function person(item) { return item.full_name || [item.first_name || item.user_first_name || item.name, item.last_name || item.user_last_name].filter(Boolean).join(' ') || item.user_id || 'کاربر'; }
function eventName(item) { return item.event_name || state.events.find((event) => String(event.id) === String(item.event_id))?.name || 'رویداد'; }
function userEventLabels(value) {
  const labels = String(value || '').split('، ').filter(Boolean);
  if (!labels.length) return '—';
  const list = el('div', null, 'user-event-labels');
  labels.forEach((name) => list.append(el('span', name, 'badge muted')));
  return list;
}

function query(path, params) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => { if (value !== '' && value !== undefined && value !== null) search.set(key, value); });
  return path + (search.size ? '?' + search.toString() : '');
}

function fillFilters() {
  document.querySelectorAll('.event-filter').forEach((select) => {
    const previous = select.value;
    const option = el('option', 'همه رویدادها'); option.value = '';
    select.replaceChildren(option);
    state.events.forEach((event) => { const item = el('option', event.name); item.value = event.id; select.append(item); });
    if (state.events.some((event) => String(event.id) === previous)) select.value = previous;
  });
  document.querySelectorAll('.audience-event-filter').forEach((select) => {
    const previous = select.value;
    const participantsFilter = select.id === 'users-event';
    const placeholder = select.dataset.placeholder;
    const all = new Option(select.dataset.allLabel || 'همه رویدادها', placeholder ? 'all' : '');
    if (placeholder) {
      const prompt = new Option(placeholder, '', true, true);
      prompt.disabled = true;
      select.replaceChildren(prompt, all);
    } else {
      select.replaceChildren(all);
    }
    if (participantsFilter) {
      const noEvent = el('option', 'بدون سابقهٔ شرکت در رویداد');
      noEvent.value = 'no-event'; select.append(noEvent);
    }
    const visibleEvents = state.audienceEvents.filter((event) => !participantsFilter || (!event.is_test && Number(event.participant_count) > 0));
    visibleEvents.forEach((event) => {
      const oldLabel = event.kind === 'legacy' ? ' · رویداد قدیمی' : '';
      const item = el('option', `${event.name} · ${number(event.participant_count)} نفر${oldLabel}`);
      item.value = event.audience_key; select.append(item);
    });
    if (previous === all.value || (participantsFilter && previous === 'no-event')) select.value = previous;
    else if (visibleEvents.some((event) => event.audience_key === previous)) select.value = previous;
  });
  const select = $('event-place');
  if (select) {
    const old = select.value;
    const option = el('option', 'بدون مکان مشخص'); option.value = '';
    select.replaceChildren(option);
    state.places.forEach((place) => { const item = el('option', place.name); item.value = place.id; select.append(item); });
    if (state.places.some((p) => String(p.id) === old)) select.value = old;
  }
}

async function allEvents() {
  const events = [];
  for (let offset = 0; ; offset += 200) {
    const page = array(await api(query('/api/events', { limit: 200, offset })), 'events');
    events.push(...page);
    if (page.length < 200) return events;
  }
}

async function allAudienceEvents() {
  const events = [];
  for (let offset = 0; ; offset += 200) {
    const page = array(await api(query('/api/audience-events', { limit: 200, offset })), 'events');
    events.push(...page);
    if (page.length < 200) return events;
  }
}

async function fetchPlaces() {
  return array(await api('/api/places'), 'places');
}

const CATALOG_FETCHERS = {
  events: allEvents,
  audienceEvents: allAudienceEvents,
  places: fetchPlaces,
};

function getCatalog(name) {
  const entry = catalogCache[name];
  if (entry.data !== null) return Promise.resolve(entry.data);
  if (entry.promise) return entry.promise;
  const startedVersion = entry.version;
  const promise = CATALOG_FETCHERS[name]().then((data) => {
    if (entry.version === startedVersion) {
      entry.data = data;
      state[name] = data;
      fillFilters();
    }
    return data;
  }).finally(() => {
    if (entry.promise === promise) entry.promise = null;
  });
  entry.promise = promise;
  return promise;
}

function invalidateCatalogs(...names) {
  for (const name of names) {
    const entry = catalogCache[name];
    if (!entry) continue;
    entry.version += 1;
    entry.data = null;
    entry.promise = null;
  }
}

function invalidateAllCaches() {
  invalidateCatalogs('events', 'audienceEvents', 'places');
  state.events = [];
  state.audienceEvents = [];
  state.places = [];
  state.ordersData = null;
  state.ticketsData = null;
}

async function ensureCatalogs(names) {
  if (!names?.length) return;
  await Promise.all(names.map((name) => getCatalog(name)));
}

function pager(container, key, count, loadPage = load) {
  const pageIndex = state.pages[key] || 0;
  if (pageIndex === 0 && count < 50) return;
  const row = el('div', null, 'pagination');
  const previous = button('صفحه قبل', async () => { state.pages[key] = Math.max(0, state.pages[key] - 1); await loadPage(); });
  const next = button('صفحه بعد', async () => { state.pages[key] += 1; await loadPage(); });
  previous.disabled = pageIndex === 0;
  next.disabled = count < 50;
  row.append(previous, el('span', 'صفحه ' + number(pageIndex + 1), 'muted'), next);
  container.append(row);
}

function eventRegistrationStats(event) {
  const stats = el('div', null, 'event-registration-stats');
  const cap = Number(event.capacity);
  const occ = Number(event.occupied);
  const rem = Number(event.remaining);
  const validCapacity = Number.isFinite(cap) && cap > 0 && Number.isFinite(occ) && Number.isFinite(rem);

  const summary = el('div', null, 'event-capacity-summary');
  if (!validCapacity) {
    summary.append(el('span', 'ظرفیت آزاد'), el('strong', 'ظرفیت در دسترس نیست'));
    stats.append(summary);
    return stats;
  }

  const clampedOcc = Math.min(cap, Math.max(0, occ));
  const clampedRem = Math.min(cap, Math.max(0, rem));
  summary.append(el('span', 'ظرفیت آزاد'), el('strong', `${number(clampedRem)} از ${number(cap)} نفر`));

  const meter = el('meter', null, 'event-capacity-meter');
  meter.min = 0;
  meter.max = cap;
  meter.value = clampedOcc;
  meter.setAttribute('aria-label', 'ظرفیت اشغال‌شده');

  const metrics = el('dl', null, 'event-registration-metrics');
  const values = yes(event.team_registration) ? [
    ['تیم قطعی', event.registered_users, 'تیم'],
    ['اعضای ثبت‌نام قطعی', event.approved_tickets, 'نفر'],
    ['حضور ثبت‌شده', event.checked_in_tickets, 'تیم'],
    ['رزرو موقت', event.held_tickets, 'نفر'],
  ] : [
    ['ثبت‌نام‌کنندهٔ قطعی', event.registered_users, 'نفر'],
    ['حضور ثبت‌شده', event.checked_in_tickets, 'نفر'],
    ['بلیت تأییدشده', event.approved_tickets, 'بلیت'],
    ['رزرو موقت', event.held_tickets, 'بلیت'],
  ];
  for (const [label, value, unit] of values) {
    const item = el('div');
    item.append(el('dt', label), el('dd', `${number(value)} ${unit}`));
    metrics.append(item);
  }
  stats.append(summary, meter, metrics);
  return stats;
}

async function openEventPublication(event) {
  const path = `/api/events/${event.id}/publication`;
  const publication = await api(path);
  const dialog = $('event-publication-dialog');
  const form = $('publication-form');
  const summary = form.elements.namedItem('summary');
  const submit = $('publication-submit');
  const stop = $('publication-stop');
  form.dataset.eventId = event.id;
  const render = ({ published, summary: text, path: publicPath }) => {
    summary.value = text;
    $('publication-status').textContent = published ? 'صفحه منتشر شده است.' : 'صفحه منتشر نشده است.';
    submit.textContent = published ? 'ذخیرهٔ معرفی عمومی' : 'انتشار صفحه';
    stop.hidden = !published;
    const links = $('publication-links');
    links.replaceChildren();
    if (published) {
      links.append(link('مشاهدهٔ صفحه', publicPath, 'button secondary small', true),
        copyButton(new URL(publicPath, location.origin).href, 'کپی لینک عمومی'));
    }
  };
  const save = async published => {
    if (submit.disabled || stop.disabled) return;
    submit.disabled = true;
    stop.disabled = true;
    try {
      const next = await api(path, { method: 'PATCH', body: { published, summary: summary.value } });
      if (form.dataset.eventId === String(event.id)) render(next);
    } finally {
      submit.disabled = false;
      stop.disabled = false;
    }
  };
  form.onsubmit = e => {
    e.preventDefault();
    action(null, () => save(true));
  };
  stop.onclick = () => action(null, () => save(false));
  $('publication-title').textContent = `صفحهٔ عمومی «${event.name}»`;
  render(publication);
  dialog.showModal();
}

function eventCard(event, editable) {
  const card = el('article', null, 'event-card');
  const head = el('div', null, 'event-card-head');

  if (event.poster_url) {
    const posterBox = el('div', null, 'event-card-poster-box');
    const posterImg = el('img', null, 'event-card-poster-thumb');
    posterImg.width = 96;
    posterImg.height = 120;
    posterImg.decoding = 'async';
    posterImg.loading = 'lazy';
    posterImg.alt = `پوستر ${event.name}`;
    posterImg.src = event.poster_url.startsWith('data:') || /^https?:\/\//i.test(event.poster_url)
      ? event.poster_url
      : `/api/events/${event.id}/poster`;
    posterImg.addEventListener('error', () => {
      posterBox.replaceChildren(el('span', 'پوستر در دسترس نیست', 'event-card-poster-fallback'));
    }, { once: true });
    posterBox.append(posterImg);
    head.append(posterBox);
  }

  const headBody = el('div', null, 'event-card-head-body');
  headBody.append(el('h3', event.name));

  const entranceYear = event.fum_student_entrance_year;
  const prices = event.pricing_mode === 'differentiated'
    ? `${entranceYear ? 'سایر شرکت‌کننده‌ها' : 'عموم'} ${number(event.price)} تومان · ${entranceYear ? `فردوسی ورودی ${persianNumber(entranceYear)}` : 'فردوسی'} ${number(event.fum_student_price)} تومان`
    : yes(event.is_paid) && Number(event.price) > 0 ? number(event.price) + ' تومان' : 'رایگان';
  const registrationOpen = yes(event.registration_open);
  const registrationStatus = registrationOpen ? 'رزرو فعال' : yes(event.active) ? 'مهلت ثبت‌نام گذشته' : 'رزرو غیرفعال';
  const statusBadge = badge(registrationOpen ? 'active' : yes(event.active) ? 'expired' : 'inactive', registrationStatus);

  const statusRow = el('div', null, 'event-card-status-row');
  statusRow.append(statusBadge, el('span', prices, 'event-card-price'));
  headBody.append(statusRow);
  head.append(headBody);
  card.append(head);

  const descText = event.description || 'توضیحی برای این رویداد ثبت نشده';
  const descWrap = el('div', null, 'event-desc-wrap');
  const descP = el('p', descText, 'description' + (event.description ? ' is-clamped' : ''));
  descWrap.append(descP);
  if (event.description) {
    const descId = `event-desc-${event.id}`;
    descP.id = descId;
    const toggleDesc = el('button', 'نمایش توضیحات', 'text-button');
    toggleDesc.type = 'button';
    toggleDesc.setAttribute('aria-expanded', 'false');
    toggleDesc.setAttribute('aria-controls', descId);
    toggleDesc.addEventListener('click', () => {
      const expanded = descP.classList.toggle('is-clamped') === false;
      toggleDesc.setAttribute('aria-expanded', String(expanded));
      toggleDesc.textContent = expanded ? 'بستن توضیحات' : 'نمایش توضیحات';
    });
    descWrap.append(toggleDesc);
  }
  card.append(descWrap);

  const meta = el('div', null, 'event-meta');
  const place = state.places.find((p) => String(p.id) === String(event.place_id));
  const fields = [
    ['زمان برگزاری', formatEventSchedule(event.starts_at, event.ends_at) || 'زمان تعیین نشده'],
    event.attendance_mode === 'online' ? ['نوع برگزاری', 'آنلاین'] : ['مکان', place?.name || event.place_name || 'تعیین نشده'],
    ['سقف هر نفر', number(event.max_per_user) + ' بلیت'],
  ];
  if (event.registration_closes_at) fields.push(['مهلت ثبت‌نام', date(event.registration_closes_at)]);
  for (const [label, value] of fields) {
    const cell = el('div', label);
    cell.append(el('strong', value));
    meta.append(cell);
  }
  card.append(meta, eventRegistrationStats(event));

  const actions = el('div', null, 'actions');
  if (editable) {
    if (state.me?.role === 'owner') actions.append(link('دسترسی تیم', '/event-team.html?event=' + event.id, 'button secondary small'));
    if (state.me?.role === 'owner') actions.append(link('گواهی حضور', '/event-certificates.html?event=' + event.id, 'button secondary small'));
    if(!yes(event.team_registration)) actions.append(link('فرم ثبت‌نام','/event-form.html?event='+event.id,'button secondary small'));
    actions.append(link('فراخوان و پرونده‌ها','/event-applications.html?event='+event.id,'button secondary small'));
    const editBtn = button('ویرایش', () => editEvent(event, { trigger: editBtn }), 'button small', `ویرایش رویداد ${event.name}`);
    actions.append(editBtn);

    if (yes(event.questions_enabled)) {
      actions.append(button('بررسی پرسش‌ها', () => openEventQuestions(event), 'button secondary small', `بررسی پرسش‌های ${event.name}`));
    }

    const details = el('details', null, 'event-options');
    const summary = el('summary', 'گزینه‌های رویداد');
    summary.setAttribute('aria-label', `گزینه‌های رویداد ${event.name}`);
    const menu = el('div', null, 'event-options-menu');

    const deadlinePassed = event.registration_closes_at != null && event.registration_closes_at <= Date.now() / 1000;
    const bookingAction = deadlinePassed ? 'باز کردن دوبارهٔ ثبت‌نام' : yes(event.active) ? 'توقف رزرو' : 'فعال کردن رزرو';
    const toggleBtn = button(bookingAction, async () => {
      const activating = !yes(event.active);
      if (deadlinePassed || (activating && !event.starts_at)) {
        editEvent(event, { trigger: toggleBtn });
        const form = $('event-form');
        form.dataset.requiresStart = 'true';
        form.dataset.reopening = String(deadlinePassed);
        form.elements.namedItem('active').checked = true;
        return;
      }
      await api('/api/events/' + encodeURIComponent(event.id), { method: 'PATCH', body: { active: activating } });
      invalidateCatalogs('events', 'audienceEvents');
      await load({ preserveContent: true });
      toast('وضعیت رزرو به‌روز شد');
    }, 'button secondary small');
    const copyBtn = button('کپی به پیش‌نویس', () => editEvent(event, { copy: true, trigger: copyBtn }));
    const deleteBtn = button('حذف', async () => {
      if (!confirm('این رویداد حذف شود؟ سوابق سفارش‌ها باید در سرور حفظ شوند')) return;
      await api('/api/events/' + encodeURIComponent(event.id), { method: 'DELETE' });
      invalidateCatalogs('events', 'audienceEvents');
      await load({ preserveContent: true });
      toast('رویداد حذف شد');
    }, 'button danger small');

    if (state.me?.event_publication_enabled) menu.append(button('صفحهٔ عمومی', () => openEventPublication(event)));
    menu.append(toggleBtn, copyBtn, deleteBtn);
    details.append(summary, menu);
    actions.append(details);
  } else {
    actions.append(button('مشاهده بلیت‌ها', async () => {
      $('tickets-event').value = event.id;
      state.pages.tickets = 0;
      await navigate('tickets');
    }));
    if (yes(event.questions_enabled)) {
      actions.append(button('بررسی پرسش‌ها', () => openEventQuestions(event), 'button secondary small', `بررسی پرسش‌های ${event.name}`));
    }
  }
  card.append(actions);
  return card;
}

const QUESTION_PAGE_SIZE = 25;
const questionApi = eventId => `/api/events/${encodeURIComponent(eventId)}/questions`;
async function questionFeedback(task, success = '') {
  const status = $('questions-status');
  status.textContent = '';
  try { await task(); status.textContent = success; }
  catch (error) { status.textContent = error.message || 'انجام درخواست ممکن نشد'; }
}
function renderEventQuestions(eventId, page, offset, status) {
  const container = $('question-list');
  const cards = page.items.map(question => {
    const card = el('article', null, 'question-item');
    const controls = el('div', null, 'question-controls');
    const topicLabel = el('label', 'موضوع');
    const topic = el('input'); topic.maxLength = 100; topic.value = question.topic;
    topicLabel.append(topic);
    const selectionLabel = el('label', null, 'check');
    const selected = el('input'); selected.type = 'checkbox'; selected.checked = yes(question.selected);
    selectionLabel.append(selected, document.createTextNode('تأیید برای خروجی'));
    controls.append(topicLabel, selectionLabel, button('ذخیره', () => questionFeedback(async () => {
      await api(`${questionApi(eventId)}/${question.id}`, { method: 'PATCH', body: { topic: topic.value.trim(), selected: selected.checked } });
      if (yes(question.selected) !== selected.checked && $('questions-filter').value === status) {
        await loadEventQuestions(eventId, offset);
      }
    }, 'سؤال به‌روز شد')));
    card.append(el('p', question.question, 'question-text'), controls);
    return card;
  });
  if (cards.length) container.replaceChildren(...cards);
  else empty(container, status === 'approved' ? 'هنوز سؤالی تأیید نشده' : 'سؤالی در انتظار تأیید نیست');
  if (!offset && !page.has_more) return;
  const pagerRow = el('div', null, 'pagination');
  const previous = button('صفحه قبل', () => questionFeedback(() => loadEventQuestions(eventId, offset - QUESTION_PAGE_SIZE)));
  const next = button('صفحه بعد', () => questionFeedback(() => loadEventQuestions(eventId, offset + QUESTION_PAGE_SIZE)));
  previous.disabled = offset === 0;
  next.disabled = !page.has_more;
  pagerRow.append(previous, next);
  container.append(pagerRow);
}
async function loadEventQuestions(eventId, offset = 0) {
  const status = $('questions-filter').value;
  const page = await api(query(questionApi(eventId), { limit: QUESTION_PAGE_SIZE, offset, status }));
  const dialog = $('questions-dialog');
  if (!dialog.open || dialog.dataset.eventId !== String(eventId)) return;
  if ($('questions-filter').value !== status) return;
  if (!page.items.length && offset) return loadEventQuestions(eventId, offset - QUESTION_PAGE_SIZE);
  renderEventQuestions(eventId, page, offset, status);
}
async function openEventQuestions(event) {
  const dialog = $('questions-dialog');
  dialog.dataset.eventId = event.id;
  $('questions-title').textContent = `پرسش‌های «${event.name}»`;
  $('questions-filter').value = 'pending';
  $('question-list').replaceChildren(el('p', 'در حال دریافت سؤال‌ها', 'muted'));
  $('questions-download').href = `${questionApi(event.id)}/export`;
  dialog.showModal();
  await questionFeedback(() => loadEventQuestions(event.id));
}

async function showOverview(snapshot, signal) {
  const [stats] = await Promise.all([
    api('/api/stats', { signal }),
    ensureCatalogs(['events', 'places']),
  ]);
  if (!isSnapshotCurrent(snapshot)) return;
  const data = stats.stats || stats;

  const statDefs = [
    ['pending', 'پرداخت در انتظار', data.pending ?? data.pending_orders ?? 0, async () => {
      $('order-status').value = 'pending';
      $('orders-event').value = '';
      state.pages.orders = 0;
      await navigate('orders');
    }],
    ['tickets', 'بلیت صادرشده', data.tickets ?? 0, () => navigate('tickets')],
    ['events', 'رویداد', data.events ?? 0, () => navigate('events')],
    ['users', 'شرکت‌کننده', data.users ?? 0, () => navigate('users')],
  ];

  $('stats').replaceChildren(...statDefs.map(([key, label, val, onClick]) => {
    const card = el('button', null, 'stat stat-link' + (key === 'pending' ? ' stat-priority' : ''));
    card.type = 'button';
    card.append(el('span', number(val), 'value'), el('span', label, 'label'));
    card.addEventListener('click', onClick);
    return card;
  }));

  if (!state.events.length) {
    const createBtn = button('ساخت رویداد', async () => {
      await navigate('events', { focusTitle: false });
      editEvent(null, { trigger: $('new-event') });
    }, 'button small');
    empty($('overview-events'), 'اولین رویداد را بسازید', 'با ثبت یک رویداد می‌توانید رزرو بلیت را شروع کنید', createBtn);
  } else {
    $('overview-events').replaceChildren(...state.events.slice(0, 6).map((event) => eventCard(event, false)));
  }

  const queueBox = $('overview-queue-health');
  if (queueBox) {
    const failedIn = Number(data.failed_inbox || 0);
    const failedOut = Number(data.failed_outbox || 0);
    queueBox.textContent = (failedIn + failedOut) === 0
      ? 'صف‌های پردازش ورودی و ارسال پیام بدون خطا و آمادهٔ کارند.'
      : `تعداد پیام ناموفق در صف: ${number(failedIn)} ورودی · ${number(failedOut)} خروجی`;
  }
  setupOverviewScrollReveal();
}

function showEvents() {
  if (!state.events.length) {
    const createBtn = button('ساخت رویداد', () => editEvent(null, { trigger: $('new-event') }), 'button small');
    empty($('events-list'), 'رویدادی ثبت نشده', 'با دکمه رویداد جدید شروع کنید', createBtn);
  } else {
    $('events-list').replaceChildren(...state.events.map((event) => eventCard(event, true)));
  }
}

function readQuestionFields() {
  return {
    enabled: $('questions-enabled').checked,
    day: $('questions-date').value.trim(),
    time: $('questions-time').value.trim(),
    maxQuestions: Number($('questions-max').value),
  };
}
function toggleQuestionFields() {
  $('questions-options').hidden = !$('questions-enabled').checked;
}
function fillDateTime(dateId, timeId, value) {
  const local = value ? tehranDateTime(value) : null;
  $(dateId).value = local ? formatJalaliDate(local) : '';
  $(timeId).value = local ? persianNumber(`${String(local.hour).padStart(2, '0')}:${String(local.minute).padStart(2, '0')}`) : '';
}

function clearEventFormErrors() {
  for (const id of ['event-form-error', 'event-venue-error', 'event-schedule-error', 'event-price-error', 'event-questions-error']) {
    const box = $(id);
    box.textContent = '';
    box.hidden = true;
  }
  $('event-form').querySelectorAll('[aria-invalid]').forEach((node) => node.removeAttribute('aria-invalid'));
}

function closeEventForm() {
  const form = $('event-form');
  form.hidden = true;
  clearEventFormErrors();
  if (eventFormTrigger && document.contains(eventFormTrigger)) eventFormTrigger.focus();
  else $('new-event').focus();
  eventFormTrigger = null;
}

function editEvent(event = null, { copy = false, trigger = null } = {}) {
  eventFormTrigger = trigger || document.activeElement;
  const form = $('event-form');
  form.reset();
  clearEventFormErrors();
  form.elements.namedItem('id').value = copy ? '' : event?.id || '';
  $('event-form-title').textContent = copy ? 'پیش‌نویس رویداد جدید' : event ? 'ویرایش رویداد' : 'رویداد جدید';
  ['name', 'description', 'place_id', 'capacity', 'max_per_user', 'price', 'payment_instructions'].forEach((key) => { form.elements.namedItem(key).value = event?.[key] ?? (key === 'max_per_user' ? 1 : key === 'price' ? 0 : ''); });
  $('event-attendance-mode').value = event?.attendance_mode ?? 'in_person';
  $('event-meeting-url').value = copy ? '' : event?.meeting_url ?? '';
  updateEventVenueFields();
  form.elements.namedItem('pending_booking_limit').value = event?.pending_booking_limit ?? '';
  $('team-registration').checked = !copy && yes(event?.team_registration);
  form.elements.namedItem('team_min_members').value = copy ? 1 : event?.team_min_members ?? 1;
  form.elements.namedItem('pricing_mode').value = event?.fum_student_entrance_year ? 'entrance_year' : event?.pricing_mode || 'fixed';
  form.elements.namedItem('public_price').value = event?.price ?? 0;
  form.elements.namedItem('fum_student_price').value = event?.fum_student_price ?? 0;
  form.elements.namedItem('fum_student_entrance_year').value = event?.fum_student_entrance_year ?? '';
  form.elements.namedItem('active').checked = copy ? false : event ? yes(event.active) : true;
  form.elements.namedItem('is_paid').checked = yes(event?.is_paid);
  const posterUrl = copy ? '' : event?.poster_url || '';
  if (copy) form.elements.namedItem('payment_instructions').value = '';
  $('event-poster-url').value = posterUrl;
  $('event-poster-url-input').value = /^https?:\/\//i.test(posterUrl) ? posterUrl : '';
  $('event-poster-file').value = '';
  if (posterUrl) {
    $('event-poster-preview').src = posterUrl.startsWith('data:') || /^https?:\/\//i.test(posterUrl)
      ? posterUrl
      : `/api/events/${event.id}/poster`;
    $('poster-preview-wrap').hidden = false;
  } else {
    $('poster-preview-wrap').hidden = true;
    $('event-poster-preview').src = '';
  }
  updateEventPricingFields();
  form.dataset.requiresStart = String(copy || !event || Boolean(event.starts_at));
  form.dataset.reopening = 'false';
  const schedule = copy ? null : event;
  fillDateTime('event-jalali-date', 'event-start-time', schedule?.starts_at);
  fillDateTime('event-end-date', 'event-end-time', schedule?.ends_at);
  fillDateTime('registration-date', 'registration-time', schedule?.registration_closes_at * 1000);
  fillDateTime('questions-date', 'questions-time', schedule?.questions_closes_at * 1000);
  $('questions-enabled').checked = yes(schedule?.questions_enabled);
  $('questions-max').value = event?.questions_max ?? 3;
  toggleQuestionFields();
  form.dataset.questionFields = JSON.stringify(readQuestionFields());
  form.hidden = false;
  form.scrollIntoView({ behavior: scrollBehaviour(), block: 'start' });
  form.elements.namedItem('name').focus();
}

function updateEventVenueFields() {
  const online = $('event-attendance-mode').value === 'online';
  $('event-place-field').hidden = online;
  $('event-place').disabled = online;
  $('event-meeting-field').hidden = !online;
  $('event-meeting-url').disabled = !online;
}

function updateEventPricingFields() {
  const team = $('team-registration').checked;
  const form = $('event-form');
  $('team-event-settings').hidden = !team;
  $('event-person-limit').hidden = team;
  form.elements.namedItem('max_per_user').disabled = team;
  if (team) {
    $('event-pricing-mode').value = 'fixed';
    form.elements.namedItem('is_paid').checked = true;
  }
  $('event-pricing-mode').disabled = team;
  form.elements.namedItem('is_paid').disabled = team;
  $('event-price-label').textContent = team ? 'هزینهٔ کل تیم به تومان' : 'قیمت هر بلیت به تومان';
  const mode = $('event-pricing-mode').value;
  const differentiated = mode !== 'fixed';
  const byEntranceYear = mode === 'entrance_year';
  $('fixed-price-fields').hidden = differentiated;
  $('differentiated-price-fields').hidden = !differentiated;
  $('is-paid-label').hidden = differentiated || team;
  $('fixed-price-fields').querySelectorAll('input').forEach((input) => { input.disabled = differentiated; });
  $('differentiated-price-fields').querySelectorAll('input').forEach((input) => { input.disabled = !differentiated; });
  $('event-entrance-year-field').hidden = !byEntranceYear;
  form.elements.namedItem('fum_student_entrance_year').disabled = !byEntranceYear;
  $('event-public-price-label').textContent = byEntranceYear ? 'قیمت هر بلیت برای سایر شرکت‌کننده‌ها (تومان)' : 'قیمت هر بلیت برای عموم (تومان)';
  $('event-student-price-label').textContent = byEntranceYear ? 'قیمت هر بلیت برای دانشجویان واجد شرایط (تومان)' : 'قیمت هر بلیت برای دانشجوی فردوسی (تومان)';
}

function showPlaces() {
  table($('places-list'), ['مکان', 'نشانی', 'نشان', 'ظرفیت', 'مدیریت'], state.places.map((place) => {
    const actions = el('div', null, 'actions');
    actions.append(
      button('ویرایش', () => {
        const form = $('place-form');
        ['id', 'name', 'capacity', 'address', 'map_url'].forEach((key) => { form.elements.namedItem(key).value = place[key] ?? ''; });
        $('place-form-title').textContent = 'ویرایش مکان';
        form.scrollIntoView({ behavior: scrollBehaviour(), block: 'start' });
        form.elements.namedItem('name').focus();
      }, 'button secondary small', `ویرایش مکان ${place.name}`),
      button('حذف', async () => {
        if (!confirm('این مکان حذف شود؟')) return;
        await api('/api/places/' + encodeURIComponent(place.id), { method: 'DELETE' });
        invalidateCatalogs('places');
        await load({ preserveContent: true });
      }, 'button danger small', `حذف مکان ${place.name}`),
    );
    const map = place.map_url ? el('a', 'باز کردن در نشان', 'receipt-link') : el('span', '—');
    if (place.map_url) { map.href = place.map_url; map.target = '_blank'; map.rel = 'noopener noreferrer'; }
    return [place.name, el('span', place.address || '', 'description'), map, number(place.capacity), actions];
  }), {
    caption: 'فهرست مکان‌های برگزاری',
    emptyTitle: 'مکانی ثبت نشده است',
    emptyMessage: 'از فرم بالا یک مکان جدید اضافه کنید',
    cellClasses: ['', 'cell-wrap', '', '', ''],
  });
}

function buildOrderViewModel(order) {
  const isTeam = yes(order.team_registration);
  const total = Number(order.unit_price) * (isTeam ? 1 : Number(order.quantity));
  const tariff = isTeam
    ? 'مبلغ کل تیم'
    : order.pricing_group === 'fum_student'
      ? `${order.fum_student_entrance_year ? `فردوسی ورودی ${persianNumber(order.fum_student_entrance_year)}` : 'فردوسی'} (خوداظهاری)`
      : order.pricing_group === 'general'
        ? 'عموم'
        : 'یکسان برای همه';
  let teamMembers = [];
  if (isTeam) {
    try { teamMembers = JSON.parse(order.team_members || '[]'); } catch { teamMembers = []; }
  }
  return {
    id: order.id,
    participantName: person(order),
    isTeam,
    teamName: order.team_name || '',
    teamMembers,
    eventTitle: eventName(order),
    quantityLabel: `${number(order.quantity)} ${isTeam ? 'نفر' : 'بلیت'}`,
    tariffLabel: tariff,
    total,
    amountText: `${number(total)} تومان`,
    status: order.status,
  };
}

function buildTeamMembersNode(vm) {
  if (!vm.isTeam) return null;
  const wrap = el('div');
  wrap.append(el('strong', vm.teamName));
  if (vm.teamMembers.length) {
    const details = el('details', null, 'order-team-details');
    details.append(el('summary', `اعضای تیم (${number(vm.teamMembers.length)})`), el('p', vm.teamMembers.join('، ')));
    wrap.append(details);
  }
  return wrap;
}

function orderActionButtons(order, vm, { onMutated = null, includeFinance = true } = {}) {
  const total = vm.total;
  const isTeam = vm.isTeam;
  const buttons = [];

  if (order.status === 'pending') {
    buttons.push(button('تأیید پرداخت', async () => {
      if (!confirm('واریز این مبلغ را در حساب مقصد بررسی کرده‌اید و پرداخت تأیید شود؟')) return;
      await api('/api/orders/' + encodeURIComponent(order.id) + '/review', { method: 'POST', body: { approve: true } });
      invalidateCatalogs('events', 'audienceEvents');
      await load({ preserveContent: true });
      if (onMutated) await onMutated();
      toast('پرداخت تأیید شد');
    }, 'button small', `تأیید پرداخت سفارش ${order.id}`));

    buttons.push(button('رد پرداخت', async () => {
      if (!confirm('رسید این سفارش رد شود؟')) return;
      await api('/api/orders/' + encodeURIComponent(order.id) + '/review', { method: 'POST', body: { approve: false } });
      invalidateCatalogs('events', 'audienceEvents');
      await load({ preserveContent: true });
      if (onMutated) await onMutated();
      toast('پرداخت رد شد');
    }, 'button danger small', `رد پرداخت سفارش ${order.id}`));
  }

  if (order.status === 'expired' && total > 0) {
    buttons.push(button('تأیید پرداخت و صدور بلیت', async () => {
      const details = `${isTeam ? order.team_name : person(order)} · ${eventName(order)}\n${number(order.quantity)} ${isTeam ? 'نفر' : 'بلیت'} · ${number(total)} تومان`;
      if (!confirm(`${details}\n\nواریز این مبلغ را در حساب مقصد بررسی کرده‌اید و بلیت صادر شود؟`)) return;
      const saved = await api('/api/orders/' + encodeURIComponent(order.id) + '/approve-expired-payment', { method: 'POST', body: { confirmed: true } });
      invalidateCatalogs('events', 'audienceEvents');
      await load({ preserveContent: true });
      if (onMutated) await onMutated();
      toast(saved.already_reviewed ? 'این سفارش قبلاً تأیید شده است' : 'بلیت صادر شد و پیام آن در صف ارسال قرار گرفت');
    }, 'button small', `تأیید پرداخت و صدور بلیت سفارش ${order.id}`));
  }

  if (isTeam) {
    if (['reserved', 'pending', 'approved'].includes(order.status)) {
      buttons.push(button('مدیریت اعضا', () => showTeamEditor(order.id), 'button secondary small', `مدیریت اعضا سفارش ${order.id}`));
    }
    if (order.team_document_name) {
      buttons.push(link('دانلود مستندات فنی', '/api/orders/' + encodeURIComponent(order.id) + '/team/document', 'button secondary small', false, `دانلود مستندات فنی سفارش ${order.id}`));
    }
  }

  if (includeFinance && state.me?.finance_enabled && vm.total > 0) {
    buttons.push(button('جزئیات مالی', async () => {
      const dlg = $('order-detail-dialog');
      if (dlg?.open) dlg.close();
      await navigate('finance', { focusTitle: false });
      if (!$('page-error').hidden || state.view !== 'finance') return;
      await openFinanceOrderView(order.id);
    }, 'button secondary small', `جزئیات مالی سفارش ${order.id}`));
  }

  return buttons;
}

function buildOrderFacts(order, vm) {
  const facts = el('dl', null, 'facts');
  const idRow = el('span', null, 'copy-row');
  idRow.append(ltr(vm.id), copyButton(vm.id, 'کپی شناسه', `کپی شماره سفارش ${vm.id}`));
  const rows = [
    ['شمارهٔ سفارش', idRow],
    ['شرکت‌کننده', vm.participantName],
    ['رویداد', vm.eventTitle],
    ['مبلغ سفارش', el('span', vm.amountText, 'numeric')],
    ['تعداد و تعرفه', `${vm.quantityLabel} · ${vm.tariffLabel}`],
    ['زمان ثبت', date(order.created_at)],
  ];
  if (order.reviewed_at) rows.push(['زمان بررسی', date(order.reviewed_at)]);
  if (vm.isTeam) {
    rows.push(['نام تیم', vm.teamName || '—']);
    if (vm.teamMembers.length) rows.push(['اعضای تیم', vm.teamMembers.join('، ')]);
  }
  for (const [label, val] of rows) {
    const dt = el('dt', label);
    const dd = el('dd');
    if (val instanceof Node) dd.append(val);
    else dd.textContent = val;
    facts.append(dt, dd);
  }
  return facts;
}

async function openOrderDetail(orderId, opener = null) {
  const dialog = $('order-detail-dialog');
  const body = $('order-detail-body');
  if (opener) orderDetailOpener = opener;
  else if (!dialog.open) orderDetailOpener = document.activeElement;

  body.replaceChildren(el('p', 'در حال دریافت جزئیات سفارش…', 'muted'));
  if (!dialog.open) dialog.showModal();

  try {
    const localOrder = state.ordersData?.find((o) => String(o.id) === String(orderId));
    const res = await api('/api/orders/' + encodeURIComponent(orderId));
    const order = res.order || localOrder;
    if (!order) throw new Error('سفارش پیدا نشد');
    const vm = buildOrderViewModel(order);

    const headSummary = el('div', null, 'detail-head-summary');
    headSummary.append(el('h3', vm.eventTitle), badge(vm.status));

    const receiptSection = el('section', null, 'detail-section');
    receiptSection.append(el('h4', 'رسید و پیوست پرداخت'));
    if (order.receipt_file_id) {
      const receiptUrl = '/api/orders/' + encodeURIComponent(order.id) + '/receipt';
      const receiptActions = el('div', null, 'actions');
      receiptActions.append(link('مشاهده رسید', receiptUrl, 'button secondary small', true, `مشاهده رسید سفارش ${order.id}`));
      if (!order.receipt_type || order.receipt_type === 'photo') {
        const previewContainer = el('div');
        const previewBtn = el('button', 'پیش‌نمایش تصویر رسید', 'button secondary small');
        previewBtn.type = 'button';
        previewBtn.addEventListener('click', () => {
          previewBtn.disabled = true;
          const statusNote = el('p', 'در حال بارگذاری تصویر رسید…', 'muted');
          const img = el('img', null, 'detail-receipt-preview');
          img.alt = `رسید سفارش ${order.id}`;
          img.decoding = 'async';
          img.addEventListener('load', () => statusNote.remove(), { once: true });
          img.addEventListener('error', () => {
            statusNote.textContent = 'پیش‌نمایش تصویر در دسترس نیست؛ از دکمهٔ «مشاهده رسید» استفاده کنید.';
            img.remove();
            previewBtn.disabled = false;
          }, { once: true });
          img.src = receiptUrl;
          previewContainer.replaceChildren(statusNote, img);
        });
        receiptActions.append(previewBtn);
        receiptSection.append(receiptActions, previewContainer);
      } else {
        receiptSection.append(el('p', `نوع پیوست: ${order.receipt_type}`, 'muted'), receiptActions);
      }
    } else {
      receiptSection.append(el('p', 'رسیدی برای این سفارش ثبت نشده است.', 'muted'));
    }

    const actionButtons = orderActionButtons(order, vm, {
      onMutated: () => openOrderDetail(order.id),
    });
    const actionSection = el('section', null, 'detail-section detail-section-action');
    actionSection.append(el('h4', 'اقدامات بررسی سفارش'));
    if (actionButtons.length) {
      const wrap = el('div', null, 'actions');
      wrap.append(...actionButtons);
      actionSection.append(wrap);
    } else {
      actionSection.append(el('p', 'اقدام تغییردهنده‌ای برای وضعیت فعلی این سفارش وجود ندارد.', 'muted'));
    }

    body.replaceChildren(headSummary, buildOrderFacts(order, vm), receiptSection, actionSection);
  } catch (error) {
    body.replaceChildren(el('p', error.message || 'دریافت جزئیات سفارش ممکن نشد', 'notice error'));
  }
}

function renderOrdersList() {
  const container = $('orders-list');
  const raw = state.ordersData || [];
  const searchVal = latinNumber(($('orders-search')?.value || '').trim()).toLowerCase();
  const data = searchVal
    ? raw.filter((order) => {
      const vm = buildOrderViewModel(order);
      const haystack = `${vm.id} ${vm.participantName} ${vm.eventTitle} ${vm.teamName}`.toLowerCase();
      return haystack.includes(searchVal);
    })
    : raw;

  const countEl = $('orders-count');
  if (countEl) {
    countEl.textContent = searchVal
      ? `${number(data.length)} از ${number(raw.length)} سفارش`
      : `${number(data.length)} سفارش`;
  }

  const hasFilters = Boolean($('order-status').value || $('orders-event').value || searchVal);
  const clearFilters = async () => {
    if ($('orders-search')) $('orders-search').value = '';
    const statusChanged = $('order-status').value !== '' || $('orders-event').value !== '';
    $('order-status').value = '';
    $('orders-event').value = '';
    state.pages.orders = 0;
    if (statusChanged) await load();
    else renderOrdersList();
  };

  table(container, ['رویداد و سفارش', 'شرکت‌کننده', 'مبلغ', 'وضعیت', 'عملیات'], data.map((order) => {
    const vm = buildOrderViewModel(order);
    const col1 = el('div');
    col1.append(el('strong', vm.eventTitle), ltr(vm.id, 'mono ref'));

    const col2 = el('div');
    col2.append(el('div', vm.participantName));
    const teamNode = buildTeamMembersNode(vm);
    if (teamNode) col2.append(teamNode);

    const col3 = el('div');
    col3.append(
      el('span', vm.amountText, 'order-amount-main'),
      el('span', `${vm.quantityLabel} · ${vm.tariffLabel}`, 'order-amount-sub'),
    );

    const actions = el('div', null, 'actions');
    const detailBtn = button('جزئیات', () => openOrderDetail(order.id, detailBtn), 'button secondary small', `جزئیات سفارش ${order.id}`);
    actions.append(detailBtn);
    if (order.status === 'pending') {
      actions.append(button('تأیید پرداخت', async () => {
        if (!confirm('واریز این مبلغ را در حساب مقصد بررسی کرده‌اید و پرداخت تأیید شود؟')) return;
        await api('/api/orders/' + encodeURIComponent(order.id) + '/review', { method: 'POST', body: { approve: true } });
        invalidateCatalogs('events', 'audienceEvents');
        await load({ preserveContent: true });
        toast('پرداخت تأیید شد');
      }, 'button small', `تأیید پرداخت سفارش ${order.id}`));
    }
    return [col1, col2, col3, badge(vm.status), actions];
  }), {
    caption: 'فهرست سفارش‌ها و پرداخت‌ها',
    tableClass: 'orders-table',
    cellClasses: ['cell-wrap', 'cell-wrap', '', '', ''],
    hasFilters,
    onClearFilters: clearFilters,
    emptyTitle: searchVal ? 'سفارشی با این جست‌وجو پیدا نشد' : 'سفارشی ثبت نشده',
    emptyMessage: searchVal ? 'عبارت دیگری جست‌وجو کنید یا فیلترها را پاک کنید' : 'با تغییر فیلترها می‌توانید سفارش‌های دیگر را ببینید',
  });
  pager(container, 'orders', raw.length);
}

async function renderFocusedOrder(signal) {
  const box = $('orders-focused');
  box.hidden = true;
  box.replaceChildren();
  if (!state.focusedOrderId) return;
  const targetId = state.focusedOrderId;
  state.focusedOrderId = null;
  if (signal?.aborted) return;
  await openOrderDetail(targetId);
}

async function showOrders(snapshot, signal) {
  const [, dataRes] = await Promise.all([
    ensureCatalogs(['events']),
    api(query('/api/orders', {
      status: snapshot.orderStatus,
      eventId: snapshot.ordersEvent,
      limit: 50,
      offset: snapshot.page * 50,
    }), { signal }),
    renderFocusedOrder(signal),
  ]);
  if (!isSnapshotCurrent(snapshot)) return;
  state.ordersData = array(dataRes, 'orders');
  renderOrdersList();
}

async function showTeamEditor(id) {
  const path = '/api/orders/' + encodeURIComponent(id) + '/team';
  const team = await api(path);
  const dialog = $('team-dialog');
  const [captain, ...teammates] = JSON.parse(team.members_json);
  dialog.dataset.path = path;
  dialog.dataset.expected = team.members_json;
  $('team-editor-title').textContent = `${team.name} · ${team.event_name}`;
  $('team-editor-captain').textContent = `سرپرست تیم: ${captain}`;
  $('team-editor-members').value = teammates.join('\n');
  $('team-editor-limit').textContent = `تعداد اعضا با سرپرست از ${number(team.team_min_members)} تا ۳ نفر است.`;
  dialog.showModal();
}

async function showSupport(snapshot, signal) {
  const data = await api(query('/api/support', { status: snapshot.supportFilter, limit: 50, offset: snapshot.page * 50 }), { signal });
  if (!isSnapshotCurrent(snapshot)) return;
  const rows = array(data, 'tickets');
  if ($('support-count')) $('support-count').textContent = `${number(rows.length)} تیکت`;
  table($('support-list'), ['تیکت', 'شرکت‌کننده', 'رویداد', 'وضعیت', 'مسئول رسیدگی', 'آخرین فعالیت', 'گفتگو'], rows.map(item => {
    const openBtn = button('باز کردن', () => openSupport(item.id, openBtn), 'button secondary small', `باز کردن تیکت ${item.id}`);
    return [
      ltr('#' + item.id),
      person(item),
      item.event_name,
      badge(item.status, supportStatuses[item.status] || item.status),
      item.assigned_to != null ? ltr(String(item.assigned_to)) : '—',
      date(item.updated_at),
      openBtn,
    ];
  }), {
    caption: 'فهرست تیکت‌های پشتیبانی',
    hasFilters: Boolean(snapshot.supportFilter),
    onClearFilters: async () => { $('support-filter').value = ''; state.pages.support = 0; await load(); },
    emptyTitle: 'تیکتی ثبت نشده است',
    emptyMessage: 'در این وضعیت تیکت پشتیبانی وجود ندارد',
    cellClasses: ['', 'cell-wrap', 'cell-wrap', '', '', '', ''],
  });
  pager($('support-list'), 'support', rows.length);
}

async function openSupport(id, opener = null) {
  supportOpener = opener || document.activeElement;
  const dialog = $('support-dialog');
  const form = $('support-reply');
  form.reset();
  form.dataset.requestKey = crypto.randomUUID();
  dialog.dataset.ticketId = String(id);
  await showSupportThread(id);
  dialog.showModal();
}

async function showSupportThread(id, offset = 0) {
  const path = '/api/support/' + id;
  const { ticket, messages, has_more: hasMore } = await api(query(path, { limit: 25, offset }));
  const dialog = $('support-dialog');
  if (dialog.dataset.ticketId !== String(id)) return;
  $('support-title').textContent = `تیکت #${id}`;
  const statusEl = $('support-status-badge');
  const statusNode = badge(ticket.status, supportStatuses[ticket.status] || ticket.status);
  statusEl.className = statusNode.className;
  statusEl.textContent = statusNode.textContent;
  statusEl.hidden = false;

  $('support-summary').replaceChildren(
    el('p', `${ticket.event_name} · ${person(ticket)}`),
    el('p', `سفارش ${ticket.order_id} · ${statusNames[ticket.order_status] || ticket.order_status} · ${number(ticket.unit_price * (yes(ticket.team_registration) ? 1 : ticket.quantity))} تومان`, 'muted support-order'),
  );
  const actions = $('support-actions');
  actions.replaceChildren();
  if (yes(ticket.team_registration)) actions.append(button('مدیریت اعضای تیم', () => showTeamEditor(ticket.order_id)));
  const mine = String(ticket.assigned_to) === String(state.me.user_id);
  const open = ticket.status !== 'closed';
  const apply = async operation => {
    await api(path + '/' + operation, { method: 'POST' });
    await Promise.all([showSupportThread(id), load({ preserveContent: true })]);
  };
  if (open && ticket.assigned_to == null) actions.append(button('رسیدگی با من', () => apply('claim')));
  if (open && ticket.assigned_to != null && (mine || state.me.role === 'owner')) actions.append(button('آزاد کردن مسئولیت', () => apply('release')));
  if (open && mine) actions.append(button('بستن تیکت', () => apply('close'), 'button danger small'));
  $('support-reply').hidden = !open || !mine;

  const list = $('support-thread');
  list.replaceChildren(...messages.slice().reverse().map(message => {
    const card = el('article', null, 'support-message' + (message.sender === 'admin' ? ' support-message-admin' : ''));
    const meta = el('div', null, 'support-message-meta');
    meta.append(el('strong', message.sender === 'admin' ? 'پشتیبانی' : 'شرکت‌کننده'), el('small', date(message.created_at), 'muted'));
    card.append(meta);
    if (message.text) card.append(el('p', message.text, 'question-text'));
    if (message.has_file) card.append(link('مشاهده پیوست رسید', path + '/attachments/' + message.id, 'button secondary small', true));
    return card;
  }));
  if (!messages.length) empty(list, 'پیامی در این صفحه نیست');
  if (offset || hasMore) {
    const controls = el('div', null, 'actions');
    if (hasMore) controls.append(button('پیام‌های قدیمی‌تر', () => showSupportThread(id, offset + 25)));
    if (offset) controls.append(button('پیام‌های تازه‌تر', () => showSupportThread(id, Math.max(0, offset - 25))));
    list.append(controls);
  }
}

function renderTicketsList() {
  const container = $('tickets-list');
  const data = state.ticketsData || [];
  if ($('tickets-count')) $('tickets-count').textContent = `${number(data.length)} بلیت`;
  const hasFilters = Boolean($('tickets-event').value);
  const clearFilters = async () => {
    $('tickets-event').value = '';
    state.pages.tickets = 0;
    await load();
  };

  const buildTicketAction = (ticket) => {
    const token = ticket.token || ticket.checkin_token || ticket.qr_token;
    const actions = el('div', null, 'actions');
    if (token && !ticket.checked_in_at && !ticket.attended_at && ticket.status !== 'attended') {
      const code = ticketCode(ticket.checkin_code) || ticket.id;
      actions.append(button('ثبت ورود', async () => {
        await navigate('checkin', { focusTitle: false });
        $('checkin-token').value = token;
        $('checkin-token').focus();
      }, 'button secondary small', `ثبت ورود بلیت ${code}`));
    }
    return actions;
  };

  table(container, ['بلیت', 'شرکت‌کننده', 'رویداد', 'وضعیت', 'زمان ورود', 'پذیرش'], data.map((ticket) => {
    const code = ticketCode(ticket.checkin_code) || ticket.id;
    const ticketStatus = ticket.checked_in_at || ticket.attended_at ? 'attended' : (ticket.status || 'issued');
    return [
      ltr(code),
      person(ticket),
      eventName(ticket),
      badge(ticketStatus),
      ticket.checked_in_at || ticket.attended_at ? date(ticket.checked_in_at || ticket.attended_at) : 'هنوز وارد نشده',
      buildTicketAction(ticket),
    ];
  }), {
    caption: 'فهرست بلیت‌ها',
    hasFilters,
    onClearFilters: clearFilters,
    emptyTitle: 'بليتی صادر نشده است',
    emptyMessage: 'پس از تأیید پرداخت، بلیت‌ها اینجا نمایش داده می‌شوند',
    cellClasses: ['', 'cell-wrap', 'cell-wrap', '', '', ''],
  });
  pager(container, 'tickets', data.length);
}

async function showTickets(snapshot, signal) {
  const eventId = snapshot.ticketsEvent;
  $('export-tickets').href = query('/api/export/tickets', { eventId });
  $('export-confirmed-tickets').href = query('/api/export/confirmed-participants', { audienceKey: eventId ? 'current:' + eventId : '' });
  $('print-tickets').href = query('/api/print', { eventId });
  const [, dataRes] = await Promise.all([
    ensureCatalogs(['events']),
    api(query('/api/tickets', { eventId, limit: 50, offset: snapshot.page * 50 }), { signal }),
  ]);
  if (!isSnapshotCurrent(snapshot)) return;
  state.ticketsData = array(dataRes, 'tickets');
  renderTicketsList();
}

async function showUsers(snapshot, signal) {
  const audienceKey = snapshot.usersEvent;
  $('export-confirmed-users').hidden = audienceKey === 'no-event';
  $('export-confirmed-users').href = query('/api/export/confirmed-participants', { audienceKey });
  const [, dataRes] = await Promise.all([
    ensureCatalogs(['audienceEvents']),
    api(query('/api/users', { limit: 50, offset: snapshot.page * 50, search: snapshot.usersSearch, audienceKey }), { signal }),
  ]);
  if (!isSnapshotCurrent(snapshot)) return;
  const data = array(dataRes, 'users');
  if ($('users-count')) $('users-count').textContent = `${number(data.length)} شرکت‌کننده`;
  const hasFilters = Boolean(snapshot.usersSearch || audienceKey);
  table($('users-list'), ['نام', 'شناسه تلگرام', 'نام کاربری', 'شماره تماس', 'رویدادهای مرتبط', 'ثبت‌نام'], data.map((user) => [
    person(user),
    ltr(user.telegram_id || user.user_id || user.id),
    user.username ? ltr('@' + user.username) : '—',
    user.phone ? ltr(user.phone) : '—',
    userEventLabels(user.event_names),
    date(user.created_at),
  ]), {
    caption: 'فهرست شرکت‌کنندگان',
    wrapRegionLabel: 'جدول شرکت‌کنندگان',
    wrapFocusable: true,
    hasFilters,
    onClearFilters: async () => {
      $('users-search').value = '';
      $('users-event').value = '';
      state.pages.users = 0;
      await load();
    },
    emptyTitle: 'شرکت‌کننده‌ای پیدا نشد',
    emptyMessage: 'با ثبت‌نام کاربران در ربات، فهرست اینجا تکمیل می‌شود',
    cellClasses: ['cell-wrap', '', '', '', 'cell-wrap', ''],
  });
  pager($('users-list'), 'users', data.length);
}

async function showAdmins(snapshot, signal) {
  const data = await api('/api/admins', { signal });
  if (!isSnapshotCurrent(snapshot)) return;
  table($('admins-list'), ['شناسه تلگرام', 'نقش', 'مدیریت'], array(data, 'admins').map((admin) => {
    const actions = el('div', null, 'actions');
    if (admin.role !== 'owner') {
      actions.append(button('حذف دسترسی', async () => {
        if (!confirm('دسترسی این مدیر حذف شود؟')) return;
        await api('/api/admins/' + encodeURIComponent(admin.user_id), { method: 'DELETE' });
        await load({ preserveContent: true });
        toast('دسترسی حذف شد');
      }, 'button danger small', `حذف دسترسی مدیر ${admin.user_id}`));
    }
    return [ltr(admin.user_id), roleNames[admin.role] || admin.role, actions];
  }), {
    caption: 'فهرست مدیران پنل',
  });
}

async function showTelegramAbuseBlocks(signal = undefined) {
  const data = await api(query('/api/telegram-abuse-blocks', { limit: 50, offset: state.pages.abuseBlocks * 50 }), { signal });
  const list = $('telegram-abuse-blocks');
  const rows = array(data, 'blocks');
  if (!rows.length && state.pages.abuseBlocks === 0) empty(list, 'حسابی در این صفحه مسدود نشده است');
  else table(list, ['حساب تلگرام', 'زمان مسدودسازی', 'پیام‌های بررسی‌شده', 'تکرار', 'مدیریت'], rows.map(entry => {
    const account = entry.username ? `@${entry.username} · ${entry.stream_key}` : entry.stream_key;
    const release = button('رفع مسدودسازی', async () => {
      if (!confirm('مسدودسازی خودکار این حساب برداشته شود؟')) return;
      await api('/api/telegram-abuse-blocks/' + encodeURIComponent(entry.stream_key), { method: 'DELETE' });
      await showTelegramAbuseBlocks();
      toast('مسدودسازی برداشته شد');
    }, 'button secondary small', `رفع مسدودسازی ${account}`);
    return [ltr(account), date(entry.blocked_at), number(entry.message_count), number(entry.repeated_count), release];
  }), { caption: 'مسدودسازی‌های خودکار تلگرام' });
  pager(list, 'abuseBlocks', rows.length, () => showTelegramAbuseBlocks());
}

function broadcastAudience() {
  const mode = $('broadcast-mode').value;
  if (mode === 'all') return { mode };
  if (mode === 'users' && broadcast.users.size) return { mode, user_ids: [...broadcast.users.keys()].sort((a, b) => a - b) };
  if (['events', 'exclude'].includes(mode) && broadcast.eventKeys.size) return { mode, event_keys: [...broadcast.eventKeys].sort() };
  return null;
}

function invalidateBroadcastPreview(markStale = true) {
  const wasPreviewed = broadcast.hadPreview || broadcast.preview !== null;
  broadcast.preview = null;
  const resultEl = $('broadcast-audience-result');
  if (markStale && wasPreviewed && $('broadcast-mode').value) {
    resultEl.textContent = 'پیش‌نمایش گیرنده‌ها به‌روز نیست';
    resultEl.classList.add('is-stale');
  } else {
    resultEl.textContent = '';
    resultEl.classList.remove('is-stale');
  }
  $('broadcast-preview-users').replaceChildren();
  $('broadcast-preview-users').hidden = true;
  $('broadcast-form').elements.confirm.checked = false;
}

function renderBroadcastEvents() {
  const search = $('broadcast-event-search').value.trim().toLowerCase();
  const count = $('broadcast-event-count');
  count.textContent = `${number(broadcast.eventKeys.size)} رویداد انتخاب شده`;
  const matches = state.audienceEvents.filter(item => item.name.toLowerCase().includes(search));
  $('broadcast-events').replaceChildren(...matches.map(item => {
    const label = el('label', null, 'check');
    const input = el('input');
    input.type = 'checkbox'; input.checked = broadcast.eventKeys.has(item.audience_key);
    input.addEventListener('change', () => {
      if (input.checked && broadcast.eventKeys.size >= 200) {
        input.checked = false;
        return toast('حداکثر ۲۰۰ رویداد را می‌توان انتخاب کرد');
      }
      if (input.checked) broadcast.eventKeys.add(item.audience_key);
      else broadcast.eventKeys.delete(item.audience_key);
      count.textContent = `${number(broadcast.eventKeys.size)} رویداد انتخاب شده`;
      invalidateBroadcastPreview(true);
    });
    const old = item.kind === 'legacy' ? ' · قدیمی' : '';
    label.append(input, el('span', item.name + old));
    return label;
  }));
  if (!matches.length) $('broadcast-events').append(el('span', 'رویدادی پیدا نشد', 'muted'));
}

function showBroadcastFields() {
  const mode = $('broadcast-mode').value;
  const later = $('broadcast-when').value === 'later';
  $('broadcast-event-fields').hidden = !['events', 'exclude'].includes(mode);
  $('broadcast-user-fields').hidden = mode !== 'users';
  $('broadcast-schedule').hidden = !later;
  $('broadcast-schedule-note').textContent = mode === 'users' ? 'ارسال برای همین فهرست انتخابی زمان‌بندی می‌شود.'
    : 'فهرست نهایی گیرنده‌ها هنگام ارسال از روی ثبت‌نام‌های همان زمان محاسبه می‌شود.';
  $('broadcast-submit').textContent = later ? 'ثبت زمان‌بندی' : 'ثبت در صف ارسال';
}

function broadcastUserLabel(user) {
  return `${person(user)}${user.username ? ` · @${user.username}` : ''} · ${user.id}`;
}

function renderBroadcastSelectedUsers() {
  const count = $('broadcast-selected-count');
  const list = $('broadcast-selected-users');
  count.hidden = list.hidden = broadcast.users.size === 0;
  count.textContent = `${number(broadcast.users.size)} کاربر انتخاب شده`;
  list.replaceChildren(...[...broadcast.users.values()].map(user => {
    const item = el('li');
    const remove = button('حذف', () => {
      broadcast.users.delete(user.id);
      const checkbox = $('broadcast-users').querySelector(`input[value="${user.id}"]`);
      if (checkbox) checkbox.checked = false;
      renderBroadcastSelectedUsers();
      invalidateBroadcastPreview(true);
      (list.querySelector('button') || $('broadcast-user-search')).focus();
    });
    remove.setAttribute('aria-label', `حذف ${broadcastUserLabel(user)} از گیرنده‌ها`);
    item.append(el('span', broadcastUserLabel(user)), remove);
    return item;
  }));
}

async function findBroadcastUsers() {
  const search = latinNumber($('broadcast-user-search').value.trim());
  if (!/^\d+$/.test(search) && search.replace(/^@/, '').length < 2) throw new Error('حداقل دو نویسه برای جستجو وارد کنید');
  const rows = await api(query('/api/broadcast/users', { search }));
  if (latinNumber($('broadcast-user-search').value.trim()) !== search) return;
  const list = $('broadcast-users');
  list.replaceChildren(...rows.map(user => {
    const label = el('label', null, 'check');
    const input = el('input');
    input.type = 'checkbox'; input.value = user.id;
    input.checked = broadcast.users.has(user.id);
    input.addEventListener('change', () => {
      if (input.checked && broadcast.users.size >= 1000) {
        input.checked = false;
        return toast('حداکثر ۱۰۰۰ کاربر را می‌توان انتخاب کرد');
      }
      if (input.checked) broadcast.users.set(user.id, user);
      else broadcast.users.delete(user.id);
      renderBroadcastSelectedUsers();
      invalidateBroadcastPreview(true);
    });
    label.append(input, el('span', broadcastUserLabel(user)));
    return label;
  }));
  if (!rows.length) list.append(el('span', 'کاربر ثبت‌نام‌شده‌ای پیدا نشد', 'muted'));
}

async function previewBroadcast() {
  const audience = broadcastAudience();
  if (!audience) throw new Error('گیرنده یا رویدادهای موردنظر را انتخاب کنید');
  const key = JSON.stringify(audience);
  const preview = await api('/api/broadcast/preview', { method: 'POST', body: { audience } });
  if (key !== JSON.stringify(broadcastAudience())) return;
  broadcast.preview = { ...preview, key };
  broadcast.hadPreview = true;
  const resultEl = $('broadcast-audience-result');
  resultEl.classList.remove('is-stale');
  resultEl.textContent = preview.recipients ? `${number(preview.count)} گیرنده در فهرست ارسال`
    : `${number(preview.count)} گیرنده · ${preview.label}`;
  const previewList = $('broadcast-preview-users');
  previewList.replaceChildren(...(preview.recipients || []).map(user => el('li', broadcastUserLabel(user))));
  previewList.hidden = !preview.recipients?.length;
}

function broadcastStatus(row) {
  if (row.cancelled_at) return badge('cancelled', 'لغوشده');
  if (row.completed_at) {
    if (row.failed || row.failed_pages) return badge('failed', 'پایان با خطا');
    return badge(row.sent ? 'approved' : 'muted', row.sent ? 'ارسال شد' : 'بدون گیرنده');
  }
  if (row.scheduled_at && row.scheduled_at * 1000 > Date.now()) return badge('pending', 'زمان‌بندی‌شده');
  return badge('pending', row.sent || row.processing ? 'در حال ارسال' : 'در صف');
}

async function showBroadcastHistory(signal = undefined) {
  const rows = array(await api(query('/api/broadcast', { limit: 50, offset: state.pages.broadcast * 50 }), { signal }), 'broadcasts');
  const list = $('broadcast-history');
  if (!rows.length && state.pages.broadcast === 0) empty(list, 'در این صفحه ارسالی ثبت نشده است');
  else table(list, ['پیام', 'گیرنده‌ها', 'زمان ثبت', 'زمان ارسال', 'وضعیت', 'ارسال‌شده', 'در صف', 'ناموفق یا تأییدنشده', 'لغوشده', ''], rows.map(row => {
    const message = el('details', null, 'broadcast-message');
    const excerpt = row.message.trim().split('\n')[0];
    message.append(el('summary', excerpt.length > 64 ? excerpt.slice(0, 64) + '…' : excerpt), el('p', row.message));
    const failed = el('span', number(row.failed));
    if (row.failed_pages) failed.append(el('small', 'خطا در ساخت بخشی از فهرست ارسال'));
    const cancel = row.cancelled_at || row.completed_at ? null : button('لغو ارسال', async () => {
      if (!confirm('ارسال پیام‌های باقی‌مانده لغو شود؟ پیام در حال ارسال ممکن است به گیرنده برسد.')) return;
      await api('/api/broadcast/' + row.id + '/cancel', { method: 'POST' });
      toast('ارسال‌های باقی‌مانده لغو شدند');
      await showBroadcastHistory();
    }, 'button danger small', `لغو ارسال ${row.id}`);
    const queued = row.pending + row.processing;
    const time = el('span', row.scheduled_at ? date(row.scheduled_at) : 'ارسال فوری');
    if (row.cancelled_at) time.append(el('small', `لغو ${date(row.cancelled_at)}`));
    else if (row.completed_at) time.append(el('small', `پایان ${date(row.completed_at)}`));
    return [message, el('span', row.audience_label, 'broadcast-history-audience'), date(row.created_at),
      time, broadcastStatus(row), number(row.sent),
      !queued && !row.completed_at ? '—' : number(queued), failed, number(row.cancelled), cancel];
  }), { caption: 'تاریخچه ارسال اطلاعیه‌ها' });
  pager(list, 'broadcast', rows.length, () => showBroadcastHistory());
}

async function loadFinanceModule() {
  if (financeModule) return financeModule;
  if (!financeModulePromise) {
    financeModulePromise = import('./finance.js').then((mod) => {
      mod.initFinance({
        api,
        action,
        toast,
        el,
        empty,
        table,
        badge,
        date,
        number,
        button,
        link,
        navigate,
        openJalaliCalendar,
        state,
        openOrderInOrdersView: async orderId => {
          state.focusedOrderId = orderId;
          await navigate('orders');
        },
      });
      financeModule = mod;
      return mod;
    }).catch((err) => {
      financeModulePromise = null;
      throw err;
    });
  }
  return financeModulePromise;
}

function clearFinanceSafe() {
  if (financeModule) financeModule.clearFinance();
}

async function openFinanceOrderView(orderId) {
  const mod = await loadFinanceModule();
  if (!state.me || state.me.role === 'checkin' || !state.me.finance_enabled) return;
  await mod.openFinanceOrder(orderId);
}

function captureSnapshot(id) {
  return {
    id,
    view: state.view,
    page: state.pages[state.view] ?? 0,
    orderStatus: $('order-status').value,
    ordersEvent: $('orders-event').value,
    ticketsEvent: $('tickets-event').value,
    usersSearch: $('users-search').value.trim(),
    usersEvent: $('users-event').value,
    supportFilter: $('support-filter').value,
  };
}

function isSnapshotCurrent(snapshot) {
  if (snapshot.id !== state.loading || snapshot.view !== state.view) return false;
  if ((state.pages[state.view] ?? 0) !== snapshot.page) return false;
  if (snapshot.view === 'orders') {
    return snapshot.orderStatus === $('order-status').value && snapshot.ordersEvent === $('orders-event').value;
  }
  if (snapshot.view === 'tickets') return snapshot.ticketsEvent === $('tickets-event').value;
  if (snapshot.view === 'users') {
    return snapshot.usersSearch === $('users-search').value.trim() && snapshot.usersEvent === $('users-event').value;
  }
  if (snapshot.view === 'support') return snapshot.supportFilter === $('support-filter').value;
  return true;
}

function setActivePanelBusy(busy) {
  document.querySelectorAll('[data-panel]').forEach((panel) => {
    if (panel.dataset.panel === state.view && busy) panel.setAttribute('aria-busy', 'true');
    else panel.removeAttribute('aria-busy');
  });
}

async function load({ preserveContent = false } = {}) {
  state.loadAbort?.abort();
  const controller = new AbortController();
  state.loadAbort = controller;
  const id = ++state.loading;
  const snapshot = captureSnapshot(id);

  if (!preserveContent) {
    const clearMap = { orders: 'orders-list', tickets: 'tickets-list', users: 'users-list', support: 'support-list' };
    if (clearMap[state.view]) $(clearMap[state.view]).replaceChildren();
  }

  $('loading').hidden = false;
  $('page-error').hidden = true;
  setActivePanelBusy(true);

  try {
    const { signal } = controller;
    switch (snapshot.view) {
      case 'overview':
        await showOverview(snapshot, signal);
        break;
      case 'events':
        await ensureCatalogs(['events', 'places']);
        if (isSnapshotCurrent(snapshot)) showEvents();
        break;
      case 'places':
        await ensureCatalogs(['places']);
        if (isSnapshotCurrent(snapshot)) showPlaces();
        break;
      case 'orders':
        await showOrders(snapshot, signal);
        break;
      case 'finance': {
        const mod = await loadFinanceModule();
        if (!state.me || state.me.role === 'checkin' || !state.me.finance_enabled) return;
        if (!isSnapshotCurrent(snapshot)) return;
        await mod.loadFinance();
        break;
      }
      case 'support':
        await showSupport(snapshot, signal);
        break;
      case 'tickets':
        await showTickets(snapshot, signal);
        break;
      case 'users':
        await showUsers(snapshot, signal);
        break;
      case 'broadcast':
        await Promise.all([
          showBroadcastHistory(signal),
          ensureCatalogs(['audienceEvents']).then(() => {
            if (isSnapshotCurrent(snapshot)) renderBroadcastEvents();
          }),
        ]);
        break;
      case 'admins':
        await showAdmins(snapshot, signal);
        break;
      case 'settings':
        await showTelegramAbuseBlocks(signal);
        break;
    }
  } catch (error) {
    if (error.name === 'AbortError' || id !== state.loading) return;
    $('page-error-text').textContent = error.message || 'خطا در دریافت اطلاعات';
    $('page-error').hidden = false;
  } finally {
    if (id === state.loading) {
      $('loading').hidden = true;
      setActivePanelBusy(false);
    }
  }
}

function restoreDesktopNav() {
  const sidebar = $('sidebar');
  const nav = $('nav');
  const footer = document.querySelector('.sidebar-footer');
  if (nav && nav.parentElement !== sidebar) sidebar.append(nav);
  if (footer && footer.parentElement !== sidebar) sidebar.append(footer);
}

function setMobileNavOpen(open, { returnFocus = true } = {}) {
  const menu = $('mobile-menu');
  const body = $('mobile-menu-body');
  const toggle = $('mobile-nav-toggle');
  const shouldOpen = mobileNavMQ.matches ? Boolean(open) : false;

  if (shouldOpen) {
    mobileMenuReturnFocus = true;
    const nav = $('nav');
    const footer = document.querySelector('.sidebar-footer');
    if (nav) body.append(nav);
    if (footer) body.append(footer);
    toggle.setAttribute('aria-expanded', 'true');
    if (!menu.open) menu.showModal();
    const activeLink = nav?.querySelector('.nav-button.active:not([hidden])');
    (activeLink || $('mobile-menu-close'))?.focus();
    return;
  }

  mobileMenuReturnFocus = returnFocus;
  if (menu.open) menu.close();
  else restoreDesktopNav();
  toggle.setAttribute('aria-expanded', 'false');
}

async function navigate(view, { focusTitle = true } = {}) {
  if (!Object.hasOwn(titles, view)) view = 'overview';
  if (state.me.role === 'checkin') view = 'checkin';
  if (view === 'admins' && state.me.role !== 'owner') view = 'overview';
  if (view === 'finance' && !state.me.finance_enabled) view = 'overview';
  const changed = state.view !== view;
  stopCamera();
  state.view = view;
  setMobileNavOpen(false, { returnFocus: false });
  document.querySelectorAll('[data-panel]').forEach((panel) => {
    const match = panel.dataset.panel === view;
    panel.classList.remove('panel-enter');
    panel.hidden = !match;
    if (match && changed && !reducedMotionMQ.matches) {
      void panel.offsetWidth;
      panel.classList.add('panel-enter');
    }
  });
  document.querySelectorAll('[data-view]').forEach((item) => {
    const active = item.dataset.view === view;
    item.classList.toggle('active', active);
    if (active) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  $('page-title').textContent = titles[view];
  $('mobile-nav-current').textContent = titles[view];
  if ($('overview-review-cta')) {
    $('overview-review-cta').hidden = view !== 'overview' || state.me?.role === 'checkin';
  }
  if (focusTitle && changed) $('page-title').focus();
  await load();
}

function showLogin(message) {
  state.loadAbort?.abort();
  stopCamera();
  clearFinanceSafe();
  setMobileNavOpen(false, { returnFocus: false });
  for (const id of ['jalali-dialog', 'time-dialog', 'questions-dialog', 'event-publication-dialog', 'support-dialog', 'team-dialog', 'order-detail-dialog', 'mobile-menu']) {
    if ($(id)?.open) $(id).close();
  }
  $('skip-link').setAttribute('href', '#login');
  $('app').hidden = true;
  $('login').hidden = false;
  $('login-message').textContent = message;
}

async function session() {
  $('login-message').textContent = 'در حال بررسی ورود شما';
  try {
    state.me = await api('/api/me');
    if (!roleNames[state.me.role]) throw new Error('این حساب دسترسی مدیریت ندارد');
    $('identity').textContent = roleNames[state.me.role] + ' · ' + state.me.user_id;
    const canFinance = state.me.role !== 'checkin' && Boolean(state.me.finance_enabled);
    if (!canFinance) clearFinanceSafe();
    document.querySelectorAll('[data-view]').forEach((node) => {
      node.hidden = (state.me.role === 'checkin' && node.dataset.view !== 'checkin')
        || (node.dataset.view === 'admins' && state.me.role !== 'owner')
        || (node.dataset.view === 'finance' && !canFinance);
    });
    document.querySelectorAll('.nav-group[data-nav-group]').forEach((group) => {
      group.hidden = ![...group.querySelectorAll('[data-view]')].some((btn) => !btn.hidden);
    });
    document.querySelectorAll('.finance-owner-only').forEach((node) => {
      node.hidden = !(state.me.role === 'owner' && canFinance);
    });
    $('skip-link').setAttribute('href', '#content');
    $('login').hidden = true;
    $('app').hidden = false;
    await navigate(state.me.role === 'checkin' ? 'checkin' : state.view, { focusTitle: false });
    return true;
  } catch (error) {
    showLogin(error.message || 'برای ورود یک لینک جدید از ربات بگیرید');
    return false;
  }
}

function extractToken(value) {
  const raw = String(value || '').trim();
  if (/^https?:\/\//i.test(raw)) {
    let url;
    try { url = new URL(raw); } catch { throw new Error('لینک بلیت معتبر نیست'); }
    const hash = new URLSearchParams(url.hash.slice(1));
    if (hash.has('ticket')) return hash.get('ticket');
    const match = url.pathname.match(/\/ticket\/([^/]+)\/?$/);
    if (match) return decodeURIComponent(match[1]);
    throw new Error('کد بلیت در این لینک پیدا نشد');
  }
  if (!raw || raw.length > 256 || /\s/.test(raw)) throw new Error('کد بلیت معتبر نیست');
  return raw;
}

async function checkin() {
  const result = $('checkin-result');
  try {
    const token = extractToken($('checkin-token').value);
    const data = await api('/api/check-in', { method: 'POST', body: { token } });
    const ticket = data.ticket || data;
    const already = Boolean(data.already_checked_in || data.already);
    result.className = 'panel scan-result ' + (already ? 'warn' : 'success');
    result.replaceChildren(
      el('span', already ? '!' : '✓', 'scan-symbol'),
      el('h2', already ? 'ورود قبلاً ثبت شده' : 'ورود ثبت شد'),
      el('p', person(ticket)),
      el('p', eventName(ticket)),
      el('p', ticket.code ? 'کد بلیت ' + ticket.code : 'بلیت معتبر است'),
    );
    if (ticket.team_name) result.append(el('p', `تیم ${ticket.team_name} · ${number(ticket.team_size)} نفر`));
    invalidateCatalogs('events', 'audienceEvents');
    $('checkin-token').value = '';
    $('checkin-token').focus();
  } catch (error) {
    result.className = 'panel scan-result failure';
    result.replaceChildren(el('span', '×', 'scan-symbol'), el('h2', 'ثبت ورود انجام نشد'), el('p', error.message));
  }
}

function stopCamera(announceStopped = false) {
  const wasActive = Boolean(state.camera || state.timer);
  clearTimeout(state.timer);
  state.timer = null;
  if (state.camera) state.camera.getTracks().forEach((track) => track.stop());
  state.camera = null;
  if ($('camera')) {
    $('camera').srcObject = null;
    $('camera').hidden = true;
    $('camera-stop').hidden = true;
    $('camera-start').hidden = false;
  }
  if (announceStopped && wasActive && $('camera-message')) {
    $('camera-message').textContent = 'دوربین متوقف شد';
  }
}

async function startCamera() {
  $('camera-message').textContent = '';
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) {
    $('camera-message').textContent = 'اسکن با دوربین در این مرورگر پشتیبانی نمی‌شود؛ کد یا لینک بلیت را دستی وارد کنید';
    return;
  }
  try {
    const supported = await BarcodeDetector.getSupportedFormats();
    if (!supported.includes('qr_code')) throw new Error('اسکن QR در این مرورگر پشتیبانی نمی‌شود؛ کد را دستی وارد کنید');
    const detector = new BarcodeDetector({ formats: ['qr_code'] });
    state.camera = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    if (state.view !== 'checkin') { stopCamera(); return; }
    const video = $('camera');
    video.srcObject = state.camera;
    video.hidden = false;
    $('camera-stop').hidden = false;
    $('camera-start').hidden = true;
    await video.play();
    const scan = async () => {
      if (!state.camera) return;
      try {
        const codes = video.readyState >= 2 ? await detector.detect(video) : [];
        if (codes.length) {
          $('checkin-token').value = codes[0].rawValue;
          stopCamera();
          await action($('checkin-form').querySelector('[type=submit]'), checkin);
          return;
        }
      } catch { /* A frame can be unavailable during camera initialization. */ }
      if (state.camera) state.timer = setTimeout(scan, 250);
    };
    scan();
  } catch (error) {
    stopCamera();
    $('camera-message').textContent = error.name === 'NotAllowedError'
      ? 'مجوز دسترسی به دوربین رد شد؛ می‌توانید کد یا لینک بلیت را دستی وارد کنید'
      : error.message || 'دوربین در دسترس نیست؛ کد یا لینک بلیت را دستی وارد کنید';
  }
}

// Navigation & shell listeners
$('mobile-nav-toggle').addEventListener('click', () => {
  setMobileNavOpen(!$('mobile-menu').open);
});
$('mobile-menu-close').addEventListener('click', () => setMobileNavOpen(false));
$('mobile-menu').addEventListener('click', (event) => {
  if (event.target === $('mobile-menu')) setMobileNavOpen(false);
});
$('mobile-menu').addEventListener('close', () => {
  restoreDesktopNav();
  $('mobile-nav-toggle').setAttribute('aria-expanded', 'false');
  const shouldReturn = mobileMenuReturnFocus;
  mobileMenuReturnFocus = true;
  if (shouldReturn && mobileNavMQ.matches) $('mobile-nav-toggle').focus();
});
mobileNavMQ.addEventListener('change', () => {
  if (!mobileNavMQ.matches) setMobileNavOpen(false, { returnFocus: false });
});
$('order-detail-dialog').addEventListener('click', (event) => {
  if (event.target === $('order-detail-dialog')) $('order-detail-dialog').close();
});
$('order-detail-dialog').addEventListener('close', () => {
  if (orderDetailOpener && document.contains(orderDetailOpener)) orderDetailOpener.focus();
  orderDetailOpener = null;
});
$('orders-search')?.addEventListener('input', () => {
  if (state.view === 'orders' && state.ordersData) renderOrdersList();
});
$('orders-clear')?.addEventListener('click', async () => {
  if ($('orders-search')) $('orders-search').value = '';
  const needLoad = $('order-status').value !== '' || $('orders-event').value !== '';
  $('order-status').value = '';
  $('orders-event').value = '';
  state.pages.orders = 0;
  if (needLoad) await load();
  else renderOrdersList();
});
$('support-dialog').addEventListener('click', (event) => {
  if (event.target === $('support-dialog')) $('support-dialog').close();
});
$('team-dialog').addEventListener('click', (event) => {
  if (event.target === $('team-dialog')) $('team-dialog').close();
});

document.querySelectorAll('[data-view]').forEach((node) => node.addEventListener('click', () => navigate(node.dataset.view, { focusTitle: true })));
document.querySelectorAll('[data-go]').forEach((node) => node.addEventListener('click', () => navigate(node.dataset.go, { focusTitle: true })));

$('refresh').addEventListener('click', () => action($('refresh'), async () => {
  const deps = VIEW_CATALOGS[state.view] || [];
  invalidateCatalogs(...deps);
  await load({ preserveContent: true });
}));
$('page-error-retry').addEventListener('click', () => action($('page-error-retry'), () => load({ preserveContent: true })));

$('retry-session').addEventListener('click', () => action($('retry-session'), session));
$('logout').addEventListener('click', () => action($('logout'), async () => {
  await api('/api/logout', { method: 'POST' });
  state.me = null;
  invalidateAllCaches();
  clearFinanceSafe();
  showLogin('از حساب خارج شدید؛ برای ورود دوباره لینک تازه بگیرید');
}));

$('new-event').addEventListener('click', () => editEvent(null, { trigger: $('new-event') }));
$('cancel-event').addEventListener('click', closeEventForm);
$('cancel-event-bottom').addEventListener('click', closeEventForm);
$('questions-enabled').addEventListener('change', toggleQuestionFields);
$('questions-filter').addEventListener('change', () => questionFeedback(() => loadEventQuestions($('questions-dialog').dataset.eventId)));

connectPicker('event-jalali-date', 'jalali-open', openJalaliCalendar);
connectPicker('event-start-time', 'time-open', openTimePicker);
connectPicker('event-end-date', 'end-date-open', openJalaliCalendar);
connectPicker('event-end-time', 'end-time-open', openTimePicker);
$('event-end-clear').addEventListener('click', () => fillDateTime('event-end-date', 'event-end-time'));
connectPicker('questions-date', 'questions-date-open', openJalaliCalendar);
connectPicker('questions-time', 'questions-time-open', openTimePicker);
connectPicker('registration-date', 'registration-date-open', openJalaliCalendar);
connectPicker('registration-time', 'registration-time-open', openTimePicker);
connectPicker('broadcast-date', 'broadcast-date-open', openJalaliCalendar);
connectPicker('broadcast-time', 'broadcast-time-open', openTimePicker);
$('registration-clear').addEventListener('click', () => fillDateTime('registration-date', 'registration-time'));

$('time-confirm').addEventListener('click', chooseTime);
$('time-cancel').addEventListener('click', () => $('time-dialog').close());
$('time-dialog').addEventListener('click', (event) => { if (event.target === $('time-dialog')) $('time-dialog').close(); });
$('time-dialog').addEventListener('close', () => {
  if (timeTrigger && document.contains(timeTrigger)) timeTrigger.focus();
  timeTrigger = null;
});

$('jalali-prev').addEventListener('click', () => shiftJalaliMonth(-1));
$('jalali-next').addEventListener('click', () => shiftJalaliMonth(1));
$('jalali-year').addEventListener('change', (event) => { calendar.year = Number(event.currentTarget.value); renderJalaliCalendar(); });
$('jalali-month').addEventListener('change', (event) => { calendar.month = Number(event.currentTarget.value); renderJalaliCalendar(); });
$('jalali-day').addEventListener('change', (event) => { calendar.day = Number(event.currentTarget.value); renderJalaliCalendar(); });
$('jalali-confirm').addEventListener('click', () => chooseJalaliDate(calendar.day));
$('jalali-today').addEventListener('click', () => { const today = tehranDateTime(); calendar.year = today.year; calendar.month = today.month; calendar.day = today.day; chooseJalaliDate(today.day); });
$('jalali-close').addEventListener('click', () => $('jalali-dialog').close());
$('jalali-dialog').addEventListener('click', (event) => { if (event.target === $('jalali-dialog')) $('jalali-dialog').close(); });
$('jalali-dialog').addEventListener('close', () => {
  if (dateTrigger && document.contains(dateTrigger)) dateTrigger.focus();
  dateTrigger = null;
});
$('jalali-dialog').addEventListener('keydown', (event) => {
  const current = document.activeElement?.dataset?.day;
  if (!current) return;
  const step = { ArrowLeft: 1, ArrowRight: -1, ArrowDown: 7, ArrowUp: -7 }[event.key];
  if (step === undefined) return;
  event.preventDefault();
  const next = Number(current) + step, length = jalaliMonthLength(calendar.year, calendar.month);
  if (next < 1) {
    const previousYear = calendar.month === 1 ? calendar.year - 1 : calendar.year;
    const previousMonth = calendar.month === 1 ? 12 : calendar.month - 1;
    if (previousYear >= 1200) shiftJalaliMonth(-1, jalaliMonthLength(previousYear, previousMonth) + next);
  }
  else if (next > length) shiftJalaliMonth(1, next - length);
  else { calendar.day = next; renderJalaliCalendar(next); }
});

$('support-dialog').addEventListener('close', () => {
  if (supportOpener && document.contains(supportOpener)) supportOpener.focus();
  supportOpener = null;
});

function setFieldValidationError(boxId, message, ...controls) {
  const box = $(boxId);
  box.textContent = message;
  box.hidden = false;
  for (const ctrl of controls) {
    if (ctrl) ctrl.setAttribute('aria-invalid', 'true');
  }
}

$('event-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  clearEventFormErrors();
  const values = new FormData(form);

  const reportFormError = (msg, boxId = null, ...controls) => {
    $('event-form-error').textContent = msg;
    $('event-form-error').hidden = false;
    if (boxId) setFieldValidationError(boxId, msg, ...controls);
    const target = controls.find(Boolean);
    if (target) target.focus();
  };

  action(event.submitter, async () => {
    try {
      const id = values.get('id');
      const name = String(values.get('name') || '').trim();
      if (!name) {
        reportFormError('نام رویداد را وارد کنید', null, form.elements.namedItem('name'));
        return;
      }
      const cap = Number(values.get('capacity'));
      if (!Number.isSafeInteger(cap) || cap < 1) {
        reportFormError('ظرفیت رویداد باید حداقل ۱ نفر باشد', null, form.elements.namedItem('capacity'));
        return;
      }
      const startDay = values.get('starts_at_jalali');
      const startTime = values.get('starts_at_time');
      let startsAt = '';
      if ((form.dataset.requiresStart === 'true' && values.has('active')) || startDay || startTime) {
        try {
          startsAt = jalaliTimeToIso(parseJalaliDate(startDay), startTime);
        } catch (err) {
          reportFormError(err.message, 'event-schedule-error', $('jalali-open'), $('time-open'));
          return;
        }
      }
      const endDay = values.get('ends_at_jalali');
      const endTime = values.get('ends_at_time');
      if (endDay && !endTime) {
        reportFormError('ساعت پایان را انتخاب کنید', 'event-schedule-error', $('end-time-open'));
        return;
      }
      if (endTime && !startsAt) {
        reportFormError('برای ثبت زمان پایان، زمان شروع را هم مشخص کنید', 'event-schedule-error', $('jalali-open'));
        return;
      }
      let endsAt = '';
      if (endTime) {
        try {
          endsAt = jalaliTimeToIso(parseJalaliDate(endDay || startDay), endTime);
        } catch (err) {
          reportFormError(err.message, 'event-schedule-error', $('end-date-open'), $('end-time-open'));
          return;
        }
      }
      const selectedPricingMode = values.get('pricing_mode') || 'fixed';
      const byEntranceYear = selectedPricingMode === 'entrance_year';
      const pricingMode = byEntranceYear ? 'differentiated' : selectedPricingMode;
      const entranceYear = byEntranceYear ? String(values.get('fum_student_entrance_year') || '').trim() : null;
      if (byEntranceYear && !/^(?:13\d{2}|14\d{2}|1500)$/.test(latinNumber(entranceYear))) {
        reportFormError('سال ورود شمسی را چهاررقمی وارد کنید، مثلاً ۱۴۰۵.', 'event-price-error', form.elements.namedItem('fum_student_entrance_year'));
        return;
      }
      const teamRegistration = values.has('team_registration');
      const fixedPaid = teamRegistration || values.has('is_paid');
      const publicPrice = pricingMode === 'differentiated' ? Number(values.get('public_price')) : fixedPaid ? Number(values.get('price')) : 0;
      const studentPrice = pricingMode === 'differentiated' ? Number(values.get('fum_student_price')) : 0;
      if (!Number.isSafeInteger(publicPrice) || publicPrice < 0) {
        const priceEl = pricingMode === 'differentiated' ? form.elements.namedItem('public_price') : form.elements.namedItem('price');
        reportFormError('مبلغ تعرفه باید عدد صحیح غیرمنفی باشد', 'event-price-error', priceEl);
        return;
      }
      if (!Number.isSafeInteger(studentPrice) || studentPrice < 0) {
        reportFormError('مبلغ تعرفه دانشجویی باید عدد صحیح غیرمنفی باشد', 'event-price-error', form.elements.namedItem('fum_student_price'));
        return;
      }
      const isPaid = pricingMode === 'differentiated' ? publicPrice > 0 || studentPrice > 0 : fixedPaid;
      const posterUrl = values.get('poster_url') || '';
      const body = { name, description: String(values.get('description') || '').trim(), place_id: values.get('place_id') ? Number(values.get('place_id')) : null, capacity: cap, max_per_user: Number(values.get('max_per_user')), price: publicPrice, fum_student_price: studentPrice, pricing_mode: pricingMode, poster_url: posterUrl, payment_instructions: String(values.get('payment_instructions') || '').trim(), starts_at: startsAt, ends_at: endsAt, is_paid: isPaid, active: values.has('active') };
      body.attendance_mode = values.get('attendance_mode');
      const meeting = $('event-meeting-url');
      body.meeting_url = String(values.get('meeting_url') || '').trim();
      if (body.meeting_url && (!meeting.validity.valid || !/^https:\/\//i.test(body.meeting_url))) {
        reportFormError('لینک جلسه باید یک نشانی معتبر با https:// باشد', 'event-venue-error', meeting);
        return;
      }
      body.fum_student_entrance_year = entranceYear;
      body.pending_booking_limit = values.get('pending_booking_limit') ? Number(values.get('pending_booking_limit')) : null;
      body.team_registration = teamRegistration;
      body.team_min_members = Number(values.get('team_min_members'));
      const registrationDay = $('registration-date').value, registrationTime = $('registration-time').value;
      if (registrationTime && !registrationDay) {
        reportFormError('تاریخ پایان ثبت‌نام را انتخاب کنید', 'event-schedule-error', $('registration-date-open'));
        return;
      }
      body.registration_closes_at = registrationDay ? Date.parse(jalaliTimeToIso(parseJalaliDate(registrationDay), registrationTime || '23:59')) / 1000 : null;
      if (form.dataset.reopening === 'true' && body.active && body.registration_closes_at != null && body.registration_closes_at <= Date.now() / 1000) {
        reportFormError('مهلت ثبت‌نام را به تاریخی در آینده تغییر دهید یا پاک کنید', 'event-schedule-error', $('registration-date-open'));
        return;
      }
      const questionFields = readQuestionFields();
      if (JSON.stringify(questionFields) !== form.dataset.questionFields) {
        const { enabled, day, time, maxQuestions } = questionFields;
        if (enabled && !day) {
          reportFormError('تاریخ پایان دریافت سؤال را انتخاب کنید', 'event-questions-error', $('questions-date-open'));
          return;
        }
        const closesAt = day ? Date.parse(jalaliTimeToIso(parseJalaliDate(day), time || '23:59')) / 1000 : null;
        body.question_settings = { enabled, closes_at: closesAt, max_questions: maxQuestions };
      }
      await api('/api/events' + (id ? '/' + encodeURIComponent(id) : ''), { method: id ? 'PATCH' : 'POST', body });
      invalidateCatalogs('events', 'audienceEvents');
      closeEventForm();
      await load({ preserveContent: true });
      toast('رویداد ذخیره شد');
    } catch (error) {
      $('event-form-error').textContent = error.message || 'ذخیره رویداد ممکن نشد';
      $('event-form-error').hidden = false;
      throw error;
    }
  });
});

$('event-pricing-mode').addEventListener('change', updateEventPricingFields);
$('event-attendance-mode').addEventListener('change', updateEventVenueFields);
$('team-registration').addEventListener('change', updateEventPricingFields);
$('team-editor-form').addEventListener('submit', event => {
  event.preventDefault();
  const dialog = $('team-dialog');
  const teammates = $('team-editor-members').value.split(/\r?\n/).map(name => name.trim()).filter(Boolean);
  action(event.submitter, async () => {
    await api(dialog.dataset.path, { method: 'PATCH', body: { expected: dialog.dataset.expected, teammates } });
    dialog.close();
    invalidateCatalogs('events', 'audienceEvents');
    if (state.view === 'orders') await load({ preserveContent: true });
    toast('فهرست اعضای تیم ذخیره شد');
  });
});

$('event-poster-file').addEventListener('change', () => {
  const file = $('event-poster-file').files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (e) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 1200;
      let w = img.width, h = img.height;
      if (w > maxDim || h > maxDim) {
        if (w > h) { h = Math.round((h * maxDim) / w); w = maxDim; }
        else { w = Math.round((w * maxDim) / h); h = maxDim; }
      }
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      $('event-poster-url').value = dataUrl;
      $('event-poster-url-input').value = '';
      $('event-poster-preview').src = dataUrl;
      $('poster-preview-wrap').hidden = false;
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
});

$('event-poster-url-input').addEventListener('input', () => {
  const val = $('event-poster-url-input').value.trim();
  if (val) {
    $('event-poster-url').value = val;
    $('event-poster-file').value = '';
    $('event-poster-preview').src = val;
    $('poster-preview-wrap').hidden = false;
  } else if (!$('event-poster-file').files?.length) {
    $('event-poster-url').value = '';
    $('poster-preview-wrap').hidden = true;
    $('event-poster-preview').src = '';
  }
});

$('event-poster-remove').addEventListener('click', () => {
  $('event-poster-url').value = '';
  $('event-poster-url-input').value = '';
  $('event-poster-file').value = '';
  $('poster-preview-wrap').hidden = true;
  $('event-poster-preview').src = '';
});

$('place-form').addEventListener('submit', (event) => {
  event.preventDefault(); const form = event.currentTarget; const data = new FormData(form);
  action(event.submitter, async () => {
    const id = data.get('id');
    await api('/api/places' + (id ? '/' + encodeURIComponent(id) : ''), { method: id ? 'PATCH' : 'POST', body: { name: data.get('name').trim(), address: data.get('address').trim(), map_url: data.get('map_url').trim(), capacity: Number(data.get('capacity')) } });
    form.reset(); form.elements.namedItem('id').value = ''; $('place-form-title').textContent = 'افزودن مکان';
    invalidateCatalogs('places');
    await load({ preserveContent: true });
    toast('مکان ذخیره شد');
  });
});

$('reset-place').addEventListener('click', () => { $('place-form').reset(); $('place-form').elements.namedItem('id').value = ''; $('place-form-title').textContent = 'افزودن مکان'; });
['order-status', 'orders-event', 'tickets-event'].forEach((id) => $(id).addEventListener('change', () => { state.pages[id === 'tickets-event' ? 'tickets' : 'orders'] = 0; load(); }));
$('support-filter').addEventListener('change', () => { state.pages.support = 0; load(); });

$('support-reply').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget, data = new FormData(form);
  const id = Number($('support-dialog').dataset.ticketId);
  action(event.submitter, async () => {
    await api('/api/support/' + id + '/reply', { method: 'POST', body: {
      text: data.get('text'), waitForUser: data.has('wait'), requestKey: form.dataset.requestKey,
    } });
    form.reset();
    form.dataset.requestKey = crypto.randomUUID();
    await Promise.all([showSupportThread(id), load({ preserveContent: true })]);
    toast('پاسخ در صف ارسال به ربات قرار گرفت');
  });
});

$('users-search').addEventListener('input', () => {
  clearTimeout(userSearchTimer); state.pages.users = 0;
  userSearchTimer = setTimeout(() => { if (state.view === 'users') load(); }, 300);
});
$('users-event').addEventListener('change', () => { state.pages.users = 0; load(); });
$('print-tickets').addEventListener('click', (event) => { if (!$('tickets-event').value) { event.preventDefault(); toast('برای چاپ ابتدا یک رویداد را انتخاب کنید'); } });
$('checkin-form').addEventListener('submit', (event) => { event.preventDefault(); stopCamera(); action(event.submitter, checkin); });
$('camera-start').addEventListener('click', () => action($('camera-start'), startCamera));
$('camera-stop').addEventListener('click', () => stopCamera(true));

$('broadcast-mode').addEventListener('change', () => { showBroadcastFields(); invalidateBroadcastPreview(true); });
$('broadcast-when').addEventListener('change', showBroadcastFields);
$('broadcast-event-search').addEventListener('input', renderBroadcastEvents);
$('broadcast-user-search').addEventListener('input', () => {
  $('broadcast-users').replaceChildren();
});
$('broadcast-user-search').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  action($('broadcast-find-user'), findBroadcastUsers);
});
$('broadcast-find-user').addEventListener('click', () => action($('broadcast-find-user'), findBroadcastUsers));
$('broadcast-preview').addEventListener('click', () => action($('broadcast-preview'), previewBroadcast));
$('broadcast-refresh').addEventListener('click', () => action($('broadcast-refresh'), () => showBroadcastHistory()));
$('broadcast-form').addEventListener('change', (event) => {
  if (['broadcast-when', 'broadcast-date', 'broadcast-time'].includes(event.target.id)) event.currentTarget.elements.confirm.checked = false;
});
$('broadcast-form').elements.text.addEventListener('input', () => { $('broadcast-form').elements.confirm.checked = false; });
$('broadcast-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  action($('broadcast-submit'), async () => {
    const audience = broadcastAudience();
    const text = form.elements.text.value.trim();
    if (!text) throw new Error('متن پیام را وارد کنید');
    if (!audience || broadcast.preview?.key !== JSON.stringify(audience)) throw new Error('ابتدا روی «بررسی گیرنده‌ها» بزنید');
    let scheduled_at = null;
    if ($('broadcast-when').value === 'later') {
      const day = $('broadcast-date').value, time = $('broadcast-time').value;
      if (!day || !time) throw new Error('تاریخ و ساعت ارسال را انتخاب کنید');
      scheduled_at = Date.parse(jalaliTimeToIso(parseJalaliDate(day), time)) / 1000;
    } else if (!broadcast.preview.count) {
      throw new Error('برای ارسال فوری حداقل یک گیرنده لازم است');
    }
    const body = { text, audience, scheduled_at };
    const key = JSON.stringify(body);
    if (broadcast.request?.key !== key) {
      if (scheduled_at !== null && scheduled_at * 1000 <= Date.now()) throw new Error('زمان ارسال باید در آینده باشد');
      broadcast.request = { key, id: crypto.randomUUID() };
    }
    form.inert = true;
    try { await api('/api/broadcast', { method: 'POST', body: { ...body, request_id: broadcast.request.id } }); }
    finally { form.inert = false; }
    form.reset();
    broadcast.request = null;
    broadcast.hadPreview = false;
    broadcast.users.clear();
    broadcast.eventKeys.clear();
    $('broadcast-users').replaceChildren();
    renderBroadcastSelectedUsers();
    invalidateBroadcastPreview(false);
    renderBroadcastEvents();
    showBroadcastFields();
    $('broadcast-result').textContent = scheduled_at ? `ارسال برای ${date(scheduled_at)} ثبت شد` : 'پیام در صف ارسال قرار گرفت';
    state.pages.broadcast = 0;
    await showBroadcastHistory();
  });
});

$('admin-form').addEventListener('submit', (event) => { event.preventDefault(); const form = event.currentTarget; const data = new FormData(form); action(event.submitter, async () => { await api('/api/admins', { method: 'POST', body: { user_id: Number(data.get('user_id')), role: data.get('role') } }); form.reset(); await load({ preserveContent: true }); toast('دسترسی ثبت شد'); }); });
$('expire').addEventListener('click', () => action($('expire'), async () => {
  const result = await api('/api/expire', { method: 'POST' });
  invalidateCatalogs('events', 'audienceEvents');
  $('expire-result').textContent = 'پاکسازی انجام شد' + (result.expired !== undefined ? ' تعداد رزرو آزادشده ' + number(result.expired) : '');
  toast('رزروهای منقضی بررسی شدند');
}));
window.addEventListener('pagehide', () => stopCamera());
document.addEventListener('visibilitychange', () => { if (document.hidden) stopCamera(); });

async function start() {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const loginToken = fragment.get('login');
  const ticket = fragment.get('ticket');
  const requestedView = fragment.get('view');
  const rawOrder = fragment.get('order');
  const requestedOrder = rawOrder && /^[a-zA-Z0-9_-]{1,100}$/.test(rawOrder) ? rawOrder : null;
  if (location.hash) history.replaceState(null, '', location.pathname);
  if (loginToken) {
    try { await api('/api/session', { method: 'POST', body: { token: loginToken } }); }
    catch (error) {
      const hint = requestedView === 'finance' ? ' یک لینک ورود تازه با /finance از ربات بگیرید' : ' یک لینک ورود جدید از ربات بگیرید';
      showLogin(error.message + hint);
      return;
    }
  }
  if (ticket) state.view = 'checkin';
  else if (requestedView && Object.hasOwn(titles, requestedView)) {
    state.view = requestedView;
    if (requestedView === 'orders' && requestedOrder) state.focusedOrderId = requestedOrder;
  }
  const loggedIn = await session();
  if (!loggedIn) return;
  if (ticket) { $('checkin-token').value = ticket; $('checkin-token').focus(); return; }
  if (requestedView === 'finance' && (state.me.role === 'checkin' || !state.me.finance_enabled)) {
    toast('دسترسی به بخش امور مالی برای این حساب مجاز یا فعال نیست');
    return;
  }
  if (requestedOrder) {
    if (state.view === 'finance' && state.me.finance_enabled) await openFinanceOrderView(requestedOrder);
  }
}
start();
