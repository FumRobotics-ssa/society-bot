import {
  formatJalaliDate,
  gregorianToJalali,
  jalaliMonthLength,
  jalaliToGregorian,
  latinNumber,
  parseJalaliDate,
  persianNumber,
  tehranDateTime,
} from './jalali.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const faInt = new Intl.NumberFormat('fa-IR');

const INCOME_CATS = [
  ['sponsor', 'حمایت مالی'],
  ['membership', 'حق عضویت'],
  ['donation', 'کمک مالی'],
  ['other_income', 'سایر ورودی‌ها'],
];
const EXPENSE_CATS = [
  ['venue', 'مکان و سالن'],
  ['equipment', 'تجهیزات و قطعات'],
  ['hospitality', 'پذیرایی'],
  ['media', 'تبلیغات و چاپ'],
  ['honorarium', 'حق‌الزحمه مدرس یا داور'],
  ['transport', 'حمل‌ونقل'],
  ['other_expense', 'سایر هزینه‌ها'],
];
const CATEGORY_NAMES = {
  ticket_cash: 'فروش بلیت',
  refund: 'استرداد وجه',
  transfer: 'انتقال بین حساب‌ها',
  ...Object.fromEntries(INCOME_CATS),
  ...Object.fromEntries(EXPENSE_CATS),
};
const DATE_BASIS_NAMES = {
  bank_date: 'تاریخ بانکی ثبت‌شده',
  verified_at: 'زمان ثبت وصول بدون بلیت',
  reviewed_at: 'زمان تأیید پرداخت',
  estimated: 'تاریخ تقریبی سفارش قدیمی',
  manual: 'تاریخ ثبت دستی',
};
const ORDER_STATUS_NAMES = {
  reserved: 'رزروشده',
  pending: 'در انتظار بررسی',
  approved: 'تأییدشده',
  rejected: 'ردشده',
  cancelled: 'لغوشده',
  expired: 'منقضی‌شده',
};
const ROW_STATUS_NAMES = {
  unfulfilled: 'وصول‌شده، بدون صدور بلیت',
  matched: 'تطبیق‌شده با سند حساب',
  unassigned: 'حساب نامشخص',
  unmatched: 'تطبیق‌نشده',
  recorded: 'ثبت‌شده',
  reversed: 'برگشت‌خورده',
  reversal: 'برگشت ثبت',
};
const EVENT_STATUS_NAMES = {
  held: 'برگزار شد',
  cancelled: 'لغو شد',
  past_unrecorded: 'زمان گذشته · نتیجه ثبت نشده',
  upcoming: 'پیشِ‌رو',
  undated: 'بدون تاریخ',
};
const AUDIT_ACTION_NAMES = {
  'entry.create': 'ثبت تراکنش دستی',
  'entry.reverse': 'ثبت برگشت تراکنش',
  'order.verify_without_ticket': 'ثبت واریز بدون صدور بلیت',
  'order.match': 'تغییر وضعیت تطبیق حساب',
  'order.update_cash': 'اصلاح مبلغ یا مشخصات وصول سفارش',
  'event.outcome': 'ثبت نتیجه رویداد',
  'account.create': 'ایجاد حساب',
  'account.update': 'ویرایش حساب',
};

const fin = {
  tab: 'overview',
  bucket: 'pending_receipts',
  from: '',
  to: '',
  eventId: 'all',
  accountId: 'all',
  ledgerKind: 'all',
  ledgerQ: '',
  accounts: [],
  catalogEvents: [],
  cursors: {
    ledger: { current: null, stack: [], next: null },
    calendar: { current: null, stack: [], next: null },
    cashflow: { current: null, stack: [], next: null },
    followUp: { current: null, stack: [], next: null },
  },
  reqId: 0,
  initialized: false,
  lastEntryTrigger: null,
  lastOrderTrigger: null,
  lastDetailTrigger: null,
  lastOutcomeTrigger: null,
  lastRenameTrigger: null,
  ctx: null,
};

const $ = id => document.getElementById(id);

function formatBigInt(value) {
  try {
    return faInt.format(BigInt(value ?? 0));
  } catch {
    return faInt.format(0);
  }
}

function formatToman(value) {
  return `${formatBigInt(value)} تومان`;
}

function toLatinYmd(input) {
  const parsed = parseJalaliDate(input);
  return `${String(parsed.year).padStart(4, '0')}/${String(parsed.month).padStart(2, '0')}/${String(parsed.day).padStart(2, '0')}`;
}

function shiftGregorianDays(jalali, delta) {
  const g = jalaliToGregorian(jalali.year, jalali.month, jalali.day);
  const d = new Date(Date.UTC(g.year, g.month - 1, g.day + delta));
  return gregorianToJalali(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

function applyPresetRange(preset) {
  const today = tehranDateTime();
  let from;
  let to = { year: today.year, month: today.month, day: today.day };
  if (preset === 'current_month') {
    from = { year: today.year, month: today.month, day: 1 };
  } else if (preset === 'last_7') {
    from = shiftGregorianDays(to, -6);
  } else if (preset === 'last_30') {
    from = shiftGregorianDays(to, -29);
  } else if (preset === 'prev_month') {
    const py = today.month === 1 ? today.year - 1 : today.year;
    const pm = today.month === 1 ? 12 : today.month - 1;
    from = { year: py, month: pm, day: 1 };
    to = { year: py, month: pm, day: jalaliMonthLength(py, pm) };
  } else {
    return;
  }
  fin.from = `${String(from.year).padStart(4, '0')}/${String(from.month).padStart(2, '0')}/${String(from.day).padStart(2, '0')}`;
  fin.to = `${String(to.year).padStart(4, '0')}/${String(to.month).padStart(2, '0')}/${String(to.day).padStart(2, '0')}`;
  $('fin-from').value = formatJalaliDate(from);
  $('fin-to').value = formatJalaliDate(to);
}

function resetCursors() {
  for (const key of Object.keys(fin.cursors)) {
    fin.cursors[key] = { current: null, stack: [], next: null };
  }
}

function sharedParams(extra = {}) {
  return {
    from: fin.from,
    to: fin.to,
    event_id: fin.eventId,
    account_id: fin.accountId,
    ...extra,
  };
}

function queryUrl(path, params) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== '' && v !== undefined && v !== null) search.set(k, String(v));
  });
  return path + (search.size ? `?${search.toString()}` : '');
}

function announce(text) {
  const node = $('fin-live-status');
  if (node) node.textContent = text;
}

function kindBadge(row) {
  const { el } = fin.ctx;
  if (row.kind === 'order_cash') return el('span', 'دریافت بلیت', 'badge fin-badge-ticket');
  if (row.kind === 'income' || row.kind === 'expense') return el('span', 'ثبت دستی', 'badge fin-badge-manual');
  if (row.kind === 'refund') return el('span', 'استرداد', 'badge warn fin-badge-refund');
  if (row.kind === 'transfer') return el('span', 'انتقال', 'badge muted fin-badge-transfer');
  return el('span', 'برگشت ثبت', 'badge error fin-badge-reversal');
}

function rowStatusBadge(row) {
  const { el } = fin.ctx;
  const label = ROW_STATUS_NAMES[row.status] || row.status;
  let cls = 'badge';
  if (row.status === 'unfulfilled' || row.status === 'unassigned') cls += ' warn';
  else if (row.status === 'reversed' || row.status === 'reversal') cls += ' error';
  else if (row.status === 'unmatched') cls += ' muted';
  return el('span', label, cls);
}

function renderAuditList(audit) {
  const { el, date } = fin.ctx;
  const wrap = el('div', null, 'fin-audit-list');
  if (!audit?.length) {
    wrap.append(el('p', 'سابقه‌ای در گزارش ممیزی مالی ثبت نشده است.', 'muted'));
    return wrap;
  }
  for (const item of audit) {
    const card = el('div', null, 'fin-audit-item');
    card.append(
      el('strong', AUDIT_ACTION_NAMES[item.action] || item.action),
      el('span', ` · شناسه مجری: ${persianNumber(item.actor_id)} · ${date(item.created_at)}`, 'muted'),
    );
    if (item.after_json) {
      try {
        const after = JSON.parse(item.after_json);
        const parts = [];
        if (after.reason) parts.push(`دلیل: ${after.reason}`);
        if (after.amount_toman != null) parts.push(`مبلغ: ${formatToman(after.amount_toman)}`);
        if (after.actual_amount_toman != null) parts.push(`وجه واقعی: ${formatToman(after.actual_amount_toman)}`);
        if (after.reference) parts.push(`مرجع: ${after.reference}`);
        if (after.outcome) parts.push(`نتیجه: ${EVENT_STATUS_NAMES[after.outcome] || after.outcome}`);
        if (after.name) parts.push(`نام: ${after.name}`);
        if (parts.length) card.append(el('div', parts.join(' · '), 'muted'));
      } catch { /* ignore malformed audit preview */ }
    }
    wrap.append(card);
  }
  return wrap;
}

function renderCursorPager(container, cursorKey, onMove) {
  const { el, button } = fin.ctx;
  const state = fin.cursors[cursorKey];
  if (!state.stack.length && !state.next) {
    container.replaceChildren();
    return;
  }
  const prev = button('صفحه قبل', async () => {
    state.current = state.stack.pop() ?? null;
    await onMove();
  });
  prev.disabled = state.stack.length === 0 && state.current === null;
  const next = button('صفحه بعد', async () => {
    if (!state.next) return;
    state.stack.push(state.current);
    state.current = state.next;
    await onMove();
  });
  next.disabled = !state.next;
  container.replaceChildren(prev, el('span', `صفحه ${persianNumber(state.stack.length + 1)}`, 'muted'), next);
}

async function refreshSelectors(searchQuery = '') {
  const { api, el } = fin.ctx;
  const [accountsRes, catalogRes] = await Promise.all([
    api(queryUrl('/api/finance/accounts', { from: fin.from, to: fin.to, event_id: fin.eventId })),
    api(queryUrl('/api/finance/events', { section: 'catalog', q: searchQuery, limit: 100 })),
  ]);
  fin.accounts = accountsRes.items || [];
  fin.catalogEvents = catalogRes.items || [];

  const accSelect = $('fin-filter-account');
  const prevAcc = fin.accountId;
  const allAcc = new Option('همه حساب‌ها', 'all');
  accSelect.replaceChildren(allAcc);
  for (const acc of fin.accounts) {
    const suffix = acc.is_system ? '' : acc.active ? '' : ' (غیرفعال)';
    accSelect.append(new Option(acc.name + suffix, String(acc.id)));
  }
  accSelect.value = fin.accounts.some(a => String(a.id) === String(prevAcc)) ? String(prevAcc) : 'all';
  fin.accountId = accSelect.value;

  const evSelect = $('fin-filter-event');
  const prevEv = fin.eventId;
  evSelect.replaceChildren(new Option('همه رویدادها', 'all'), new Option('بدون رویداد', 'none'));
  for (const ev of fin.catalogEvents) {
    const label = ev.archived ? `${ev.name} (بایگانی)` : ev.name;
    evSelect.append(new Option(label, String(ev.id)));
  }
  if (prevEv === 'all' || prevEv === 'none' || fin.catalogEvents.some(e => String(e.id) === String(prevEv))) {
    evSelect.value = String(prevEv);
  } else {
    evSelect.value = 'all';
    fin.eventId = 'all';
  }
}

function chartElement(tag, attributes) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

function chartScale(max) {
  const approximateStep = (max + 4n) / 5n;
  const magnitude = 10n ** BigInt(String(approximateStep).length - 1);
  const step = [magnitude, 2n * magnitude, 5n * magnitude / 2n, 5n * magnitude, 10n * magnitude]
    .find(candidate => candidate >= approximateStep);
  const ticks = Number((max + step - 1n) / step);
  return { step, ticks, ceiling: step * BigInt(ticks) };
}

function chartDateLabels(count, limit) {
  const labels = Math.min(count, limit);
  return new Set(Array.from({ length: labels }, (_, i) =>
    labels === 1 ? 0 : Math.round(i * (count - 1) / (labels - 1))));
}

function renderChart(trend) {
  const { el, table } = fin.ctx;
  const wrap = $('fin-chart-wrap');
  const readout = $('fin-chart-focus-readout');
  const tableBox = $('fin-chart-table');
  const tableDetails = tableBox.closest('details');

  readout.hidden = tableDetails.hidden = !trend?.length;
  if (!trend?.length) {
    wrap.replaceChildren(el('p', 'داده‌ای برای نمایش نمودار در این بازه وجود ندارد.', 'muted'));
    tableBox.replaceChildren();
    return;
  }

  const values = trend.map(bucket => [BigInt(bucket.inflow_toman), BigInt(bucket.outflow_toman)]);
  let max = 0n;
  for (const series of values) {
    for (const value of series) if (value > max) max = value;
  }

  const height = 200;
  const width = 640;
  const count = trend.length;
  const slot = width / count;
  const barWidth = Math.min(20, slot * .31);
  const gap = Math.min(5, slot * .12);
  const { step, ticks, ceiling } = chartScale(max || 4n);
  const frame = el('div', null, 'fin-chart-frame');
  const axis = el('div', null, 'fin-chart-axis');
  const dates = el('div', null, 'fin-chart-dates');
  axis.setAttribute('aria-hidden', 'true');
  dates.setAttribute('aria-hidden', 'true');

  const svg = chartElement('svg', {
    viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none', class: 'fin-svg',
    role: 'group', 'aria-label': 'نمودار ستونی ورود و خروج وجه به تومان',
  });
  const defs = chartElement('defs', {});
  const pattern = chartElement('pattern', {
    id: 'fin-outflow-hatch', width: 7, height: 7,
    patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)',
  });
  pattern.append(
    chartElement('rect', { width: 7, height: 7, class: 'fin-hatch-bg' }),
    chartElement('path', { d: 'M 0 0 V 7', class: 'fin-hatch-stripe' }),
  );
  defs.append(pattern);
  svg.append(defs);

  const compact = new Intl.NumberFormat('fa-IR', { notation: 'compact', maximumFractionDigits: 2 });
  for (let i = 0; i <= ticks; i++) {
    const position = (ticks - i) / ticks;
    const label = el('span', compact.format(step * BigInt(i)));
    label.style.top = `${position * 100}%`;
    axis.append(label);
    svg.append(chartElement('line', {
      x1: 0, x2: width, y1: position * height, y2: position * height, 'aria-hidden': 'true',
      class: i === 0 ? 'fin-svg-baseline' : 'fin-svg-grid',
    }));
  }

  const summaryDate = $('fin-chart-date');
  const summaryInflow = $('fin-chart-inflow');
  const summaryOutflow = $('fin-chart-outflow');
  const summaryNet = $('fin-chart-net');
  const desktopLabels = chartDateLabels(count, 7);
  const mobileLabels = chartDateLabels(count, 4);
  let selectedGroup;
  let initialSelection;
  let latestActivity;
  trend.forEach((bucket, index) => {
    const center = slot * (index + .5);
    const rangeLabel = bucket.from === bucket.to
      ? persianNumber(bucket.from)
      : `${persianNumber(bucket.from)} تا ${persianNumber(bucket.to)}`;
    const group = chartElement('g', {
      class: 'fin-bar-group', tabindex: 0, role: 'button', 'aria-pressed': 'false',
      'aria-label': `${rangeLabel}: ورودی ${formatToman(bucket.inflow_toman)}، خروجی ${formatToman(bucket.outflow_toman)}، خالص ${formatToman(bucket.net_toman)}`,
    });
    group.append(chartElement('rect', {
      x: slot * index + 1, y: 1, width: slot - 2, height: height - 2,
      rx: 4, class: 'fin-bar-hit', 'aria-hidden': 'true',
    }));
    values[index].forEach((value, series) => {
      if (value <= 0n) return;
      const barHeight = Number((value * BigInt(height) * 1000n) / ceiling) / 1000;
      group.append(chartElement('rect', {
        x: series ? center + gap / 2 : center - gap / 2 - barWidth,
        y: height - barHeight, width: barWidth, height: barHeight, rx: 2,
        class: series ? 'fin-bar-out' : 'fin-bar-in', 'aria-hidden': 'true',
      }));
    });

    const select = () => {
      if (selectedGroup === group) return;
      selectedGroup?.setAttribute('aria-pressed', 'false');
      group.setAttribute('aria-pressed', 'true');
      selectedGroup = group;
      summaryDate.textContent = rangeLabel;
      summaryInflow.textContent = formatBigInt(bucket.inflow_toman);
      summaryOutflow.textContent = formatBigInt(bucket.outflow_toman);
      summaryNet.textContent = formatBigInt(bucket.net_toman);
    };
    group.addEventListener('focus', select);
    group.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') select(); });
    group.addEventListener('click', select);
    group.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        select();
      }
    });
    svg.append(group);
    initialSelection = select;
    if (values[index].some(value => value > 0n)) latestActivity = select;

    if (desktopLabels.has(index) || mobileLabels.has(index)) {
      const label = el('span', bucket.from === bucket.to
        ? persianNumber(bucket.from.slice(5))
        : persianNumber(bucket.from.slice(0, 7)));
      label.style.setProperty('--date-position', `${100 * center / width}%`);
      if (!mobileLabels.has(index)) label.classList.add('fin-date-wide');
      if (!desktopLabels.has(index)) label.classList.add('fin-date-narrow');
      if (count > 1 && index === 0) label.classList.add('fin-date-first');
      if (count > 1 && index === count - 1) label.classList.add('fin-date-last');
      dates.append(label);
    }
  });

  frame.append(axis, svg, dates);
  wrap.replaceChildren(frame);
  (latestActivity || initialSelection)();

  table(tableBox, ['بازه (شمسی)', 'ورودی (تومان)', 'هزینه (تومان)', 'استرداد (تومان)', 'کل خروجی (تومان)', 'خالص (تومان)'],
    trend.map(b => [
      b.from === b.to ? persianNumber(b.from) : `${persianNumber(b.from)} تا ${persianNumber(b.to)}`,
      formatBigInt(b.inflow_toman),
      formatBigInt(b.expense_toman),
      formatBigInt(b.refund_toman),
      formatBigInt(b.outflow_toman),
      formatBigInt(b.net_toman),
    ]));
}

async function loadOverview(reqId) {
  const { api, el, empty, button } = fin.ctx;
  const data = await api(queryUrl('/api/finance/summary', sharedParams()));
  if (reqId !== fin.reqId) return;

  $('fin-range-label').textContent = `بازه: ${persianNumber(data.range.from)} تا ${persianNumber(data.range.to)} (${persianNumber(data.range.days)} روز)`;

  const totals = data.totals;
  const kpis = [
    { label: 'فروش بلیت', value: formatToman(totals.ticket_sales_toman), sub: `وجه بلیت‌های تأییدشده: ${formatToman(totals.ticket_cash_toman)}` },
    { label: 'کل ورودی', value: formatToman(totals.inflow_toman), sub: `رویدادهای برگزارشده در بازه: ${persianNumber(totals.held_events_count)}` },
    { label: 'کل خروجی', value: formatToman(totals.outflow_toman), sub: `هزینه: ${formatToman(totals.expense_toman)} · استرداد: ${formatToman(totals.refund_toman)}` },
    { label: 'خالص دوره', value: formatToman(totals.net_toman), sub: totals.account_change_toman !== null ? `تغییر ثبت‌شدهٔ حساب: ${formatToman(totals.account_change_toman)}` : 'بدون اثر انتقال داخلی' },
  ];
  const kpiBox = $('fin-kpis');
  kpiBox.replaceChildren(...kpis.map(k => {
    const card = el('div', null, 'stat');
    card.append(el('span', k.value, 'value'), el('span', k.label, 'label'), el('span', k.sub, 'fin-kpi-sub'));
    return card;
  }));

  renderChart(data.trend);

  const fu = data.follow_up_counts;
  const fuLinks = [
    ['pending_receipts', 'در انتظار بررسی (صف باز)', `${persianNumber(fu.pending_receipts)} مورد`],
    ['unfulfilled', 'وصول بدون بلیت', `${persianNumber(fu.unfulfilled)} مورد · ${formatToman(totals.unfulfilled_cash_toman)}`],
    ['unassigned', 'حساب نامشخص', `${persianNumber(fu.unassigned)} مورد`],
    ['amount_mismatch', 'اختلاف مبلغ', `${persianNumber(fu.amount_mismatch)} مورد`],
  ];
  $('fin-follow-up-links').replaceChildren(...fuLinks.map(([bucket, label, countText]) => {
    const btn = el('button', null, 'fin-follow-btn');
    btn.type = 'button';
    btn.append(el('span', label), el('strong', countText));
    btn.addEventListener('click', async () => {
      fin.bucket = bucket;
      await switchFinanceTab('follow-up');
    });
    return btn;
  }));

  const evWrap = $('fin-overview-events');
  if (!data.events_preview?.length) {
    empty(evWrap, 'گردشی برای رویدادها در این بازه ثبت نشده', 'با تغییر بازه یا ثبت تراکنش می‌توانید این بخش را ببینید');
  } else {
    const list = el('div', null, 'fin-overview-event-list');
    for (const ev of data.events_preview) {
      const item = el('div', null, 'fin-overview-event-item');
      const left = el('div');
      left.append(el('strong', ev.event_name));
      if (ev.display_status) left.append(el('div', EVENT_STATUS_NAMES[ev.display_status] || ev.display_status, 'muted'));
      const right = el('strong', formatToman(ev.net_toman));
      item.append(left, right);
      list.append(item);
    }
    evWrap.replaceChildren(list);
  }
}

async function loadLedger(reqId) {
  const { api, el, table, button } = fin.ctx;
  const cursorState = fin.cursors.ledger;
  const params = sharedParams({
    kind: fin.ledgerKind,
    q: fin.ledgerQ,
    limit: 50,
    cursor: cursorState.current,
  });
  $('fin-export-csv').href = queryUrl('/api/finance/export.csv', sharedParams({ kind: fin.ledgerKind, q: fin.ledgerQ }));

  const data = await api(queryUrl('/api/finance/entries', params));
  if (reqId !== fin.reqId) return;

  cursorState.next = data.next_cursor;
  const hasLedgerFilters = fin.ledgerKind !== 'all' || Boolean(fin.ledgerQ);
  table(
    $('fin-ledger-list'),
    ['تاریخ مالی', 'شرح / دسته', 'رویداد', 'حساب', 'نوع', 'ورود (تومان)', 'خروج (تومان)', 'وضعیت', 'جزئیات'],
    (data.items || []).map(row => {
      const desc = el('div');
      const catLabel = CATEGORY_NAMES[row.category] || row.category;
      desc.append(el('strong', row.note || catLabel));
      const subParts = [catLabel];
      if (row.reference) subParts.push(`مرجع: ${row.reference}`);
      if (row.date_basis === 'estimated') subParts.push('تاریخ تقریبی سفارش قدیمی');
      desc.append(el('small', subParts.join(' · ')));

      const accCell = row.to_account_name ? `${row.account_name} ← ${row.to_account_name}` : row.account_name;
      const detailBtn = button('جزئیات', async () => {
        if (row.kind === 'order_cash') await openFinanceOrder(row.order_id, detailBtn);
        else await openEntryDetail(row.row_id, detailBtn);
      });
      return [
        persianNumber(toLatinYmdFromEpoch(row.booked_at)),
        desc,
        row.event_name || (row.event_id == null ? 'بدون رویداد' : `#${row.event_id}`),
        accCell,
        kindBadge(row),
        el('span', BigInt(row.inflow_delta_toman) !== 0n ? formatBigInt(row.inflow_delta_toman) : '۰', 'numeric'),
        el('span', BigInt(row.outflow_delta_toman) !== 0n ? formatBigInt(row.outflow_delta_toman) : '۰', 'numeric'),
        rowStatusBadge(row),
        detailBtn,
      ];
    }),
    {
      caption: 'گردش مالی ثبت‌شده',
      hasFilters: hasLedgerFilters,
      onClearFilters: () => {
        fin.ledgerKind = 'all';
        fin.ledgerQ = '';
        $('fin-ledger-kind').value = 'all';
        $('fin-ledger-q').value = '';
        fin.cursors.ledger = { current: null, stack: [], next: null };
        return loadActiveTab();
      },
      emptyTitle: 'گردشی در این بازه و فیلتر ثبت نشده',
      emptyMessage: 'فیلتر نوع، جست‌وجو یا بازهٔ زمانی را تغییر دهید',
      cellClasses: ['', 'cell-wrap', 'cell-wrap', '', '', '', '', '', ''],
    },
  );
  renderCursorPager($('fin-ledger-pager'), 'ledger', () => loadActiveTab());
}

function toLatinYmdFromEpoch(epochSec) {
  const t = tehranDateTime(new Date(Number(epochSec) * 1000));
  return `${String(t.year).padStart(4, '0')}/${String(t.month).padStart(2, '0')}/${String(t.day).padStart(2, '0')}`;
}

function renderEventTicketCash(event) {
  const { el } = fin.ctx;
  const total = el('span', formatBigInt(event.ticket_cash_toman), 'numeric');
  const breakdown = event.ticket_cash_by_tariff || {};
  const cohorts = new Set(Object.keys(breakdown).filter(group => /^fum_student_\d{4}$/.test(group)));
  if (event.fum_student_entrance_year) cohorts.add('fum_student_' + event.fum_student_entrance_year);
  if (event.pricing_mode !== 'differentiated' && !breakdown.fum_student && !breakdown.general && !cohorts.size) return total;

  const tariffs = [...cohorts].sort().map(group => [group, 'فردوسی ورودی ' + persianNumber(group.slice(-4))]);
  if (!event.fum_student_entrance_year || breakdown.fum_student) tariffs.push(['fum_student', 'فردوسی']);
  tariffs.push(['general', 'عمومی']);
  if (breakdown.fixed) tariffs.push(['fixed', 'تعرفهٔ یکسان']);
  const list = el('ul', null, 'fin-tariff-breakdown');
  for (const [group, label] of tariffs) {
    const { payment_count = 0, amount_toman = '0' } = breakdown[group] ?? {};
    list.append(el('li', `${label} · ${persianNumber(payment_count)} پرداخت · ${formatBigInt(amount_toman)}`));
  }
  const cell = el('div');
  cell.append(total, list);
  return cell;
}

function renderEventSection(containerId, pagerId, cursorKey, items, emptyTitle) {
  const { el, empty, table, button } = fin.ctx;
  const container = $(containerId);
  if (!items.length) {
    empty(container, emptyTitle, 'با تغییر بازه یا فیلتر می‌توانید موارد دیگر را ببینید');
    renderCursorPager($(pagerId), cursorKey, () => loadActiveTab());
    return;
  }

  table(
    container,
    ['رویداد', 'تاریخ', 'وضعیت', 'سفارش قطعی', 'صندلی قطعی', 'بلیت', 'پذیرش', 'وجه بلیت', 'ورودی دستی', 'هزینه', 'استرداد', 'خالص', 'عملیات'],
    items.map(ev => {
      const actions = el('div', null, 'actions');
      actions.append(button('گردش این رویداد', async () => {
        fin.eventId = ev.event_id == null ? 'none' : String(ev.event_id);
        $('fin-filter-event').value = fin.eventId;
        resetCursors();
        await switchFinanceTab('ledger');
      }));
      if (ev.event_id != null) {
        const outcomeBtn = button('ثبت نتیجه', () => openOutcomeDialog(ev, outcomeBtn));
        actions.append(outcomeBtn);
      }
      const evTitle = el('div', ev.event_name);
      if (ev.event_id != null) {
        const flags = [];
        flags.push(ev.active ? 'ثبت‌نام فعال' : 'ثبت‌نام متوقف');
        if (ev.archived) flags.push('بایگانی');
        evTitle.append(el('small', flags.join(' · ')));
      }
      const checkinCell = ev.team_registration
        ? `${persianNumber(ev.checked_in_tickets_count)} (پذیرش بلیت تیم)`
        : persianNumber(ev.checked_in_tickets_count);
      const dateText = ev.starts_at ? persianNumber(toLatinYmdFromEpoch(Math.floor(Date.parse(ev.starts_at) / 1000))) : 'بدون تاریخ';
      const statusText = ev.display_status ? (EVENT_STATUS_NAMES[ev.display_status] || ev.display_status) : 'عمومی';
      return [
        evTitle,
        dateText,
        el('span', statusText, 'badge' + (ev.display_status === 'cancelled' ? ' error' : ev.display_status === 'past_unrecorded' ? ' warn' : '')),
        el('span', persianNumber(ev.approved_orders_count), 'numeric'),
        el('span', persianNumber(ev.approved_seats_count), 'numeric'),
        el('span', persianNumber(ev.issued_tickets_count), 'numeric'),
        checkinCell,
        renderEventTicketCash(ev),
        el('span', formatBigInt(ev.manual_income_toman), 'numeric'),
        el('span', formatBigInt(ev.expense_toman), 'numeric'),
        el('span', formatBigInt(ev.refund_toman), 'numeric'),
        el('span', formatBigInt(ev.net_toman), 'numeric'),
        actions,
      ];
    }),
    {
      caption: emptyTitle,
      tableClass: 'fin-events-table',
      wrapRegionLabel: emptyTitle,
      wrapFocusable: true,
      cellClasses: ['cell-wrap', '', '', '', '', '', '', '', '', '', '', '', ''],
    },
  );
  renderCursorPager($(pagerId), cursorKey, () => loadActiveTab());
}

async function loadEventsTab(reqId) {
  const { api } = fin.ctx;
  const [cal, cf] = await Promise.all([
    api(queryUrl('/api/finance/events', sharedParams({ section: 'calendar', limit: 50, cursor: fin.cursors.calendar.current }))),
    api(queryUrl('/api/finance/events', sharedParams({ section: 'cashflow', limit: 50, cursor: fin.cursors.cashflow.current }))),
  ]);
  if (reqId !== fin.reqId) return;
  fin.cursors.calendar.next = cal.next_cursor;
  fin.cursors.cashflow.next = cf.next_cursor;
  renderEventSection('fin-events-calendar', 'fin-events-calendar-pager', 'calendar', cal.items || [], 'رویدادی در این بازه برنامه‌ریزی نشده است');
  renderEventSection('fin-events-cashflow', 'fin-events-cashflow-pager', 'cashflow', cf.items || [], 'رویدادی در این بازه گردش مالی نداشته است');
}

async function loadFollowUp(reqId) {
  const { api, el, table, button } = fin.ctx;
  document.querySelectorAll('[data-fin-bucket]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.finBucket === fin.bucket);
  });
  const notes = {
    pending_receipts: 'صف عملیاتی رسیدهای در انتظار بررسی دارای مهلت معتبر (مستقل از بازهٔ گزارش، مرتب‌شده از قدیمی‌ترین مهلت).',
    unfulfilled: 'سفارش‌هایی که وصول بانکی آن‌ها ثبت شده ولی بلیت برایشان صادر نشده است.',
    unassigned: 'سفارش‌های پولی تأییدشده که هنوز به حساب بانکی یا صندوق واقعی منتسب نشده‌اند.',
    amount_mismatch: 'سفارش‌هایی که مبلغ واقعی ثبت‌شدهٔ آن‌ها با مبلغ مورد انتظار سفارش تفاوت دارد.',
  };
  $('fin-follow-up-note').textContent = notes[fin.bucket] || '';

  const cursorState = fin.cursors.followUp;
  const data = await api(queryUrl('/api/finance/follow-up', sharedParams({
    bucket: fin.bucket,
    limit: 50,
    cursor: cursorState.current,
  })));
  if (reqId !== fin.reqId) return;
  cursorState.next = data.next_cursor;

  if (fin.bucket === 'pending_receipts') {
    table(
      $('fin-follow-up-list'),
      ['سفارش', 'رویداد', 'تعداد', 'مبلغ مورد انتظار', 'مهلت بررسی', 'اقدام'],
      (data.items || []).map(item => {
        const actions = el('div', null, 'actions');
        const finBtn = button('جزئیات مالی', () => openFinanceOrder(item.order_id, finBtn));
        actions.append(
          button('بررسی سفارش', () => fin.ctx.openOrderInOrdersView(item.order_id), 'button small'),
          finBtn,
        );
        const orderBdi = el('bdi', item.order_id, 'mono');
        orderBdi.dir = 'ltr';
        return [
          orderBdi,
          item.event_name,
          item.team_registration ? `تیم (${persianNumber(item.quantity)} نفر)` : persianNumber(item.quantity),
          el('span', formatToman(item.expected_amount_toman), 'numeric'),
          fin.ctx.date(item.expires_at),
          actions,
        ];
      }),
      {
        caption: 'رسیدهای در انتظار بررسی',
        emptyTitle: 'موردی در این گروه وجود ندارد',
        emptyMessage: 'همهٔ رسیدهای فعلی بررسی شده‌اند',
        cellClasses: ['', 'cell-wrap', '', '', '', ''],
      },
    );
  } else {
    table(
      $('fin-follow-up-list'),
      ['سفارش', 'رویداد', 'تاریخ مالی', 'حساب', 'مورد انتظار', 'وجه ثبت‌شده', 'مرجع', 'اقدام'],
      (data.items || []).map(item => {
        const actions = el('div', null, 'actions');
        const label = fin.bucket === 'unassigned' ? 'تطبیق و تعیین حساب' : 'جزئیات مالی';
        const finBtn = button(label, () => openFinanceOrder(item.order_id, finBtn), 'button small');
        actions.append(finBtn);
        if (item.order_status === 'expired' || item.order_status === 'pending') {
          actions.append(button('بررسی سفارش', () => fin.ctx.openOrderInOrdersView(item.order_id)));
        }
        const orderBdi = el('bdi', item.order_id, 'mono');
        orderBdi.dir = 'ltr';
        return [
          orderBdi,
          item.event_name,
          persianNumber(item.local_date),
          item.account_name,
          el('span', formatToman(item.expected_amount_toman), 'numeric'),
          el('span', formatToman(item.amount_toman), 'numeric'),
          item.reference || '—',
          actions,
        ];
      }),
      {
        caption: 'موارد نیازمند پیگیری مالی',
        emptyTitle: 'موردی در این گروه وجود ندارد',
        emptyMessage: 'در بازه و فیلتر فعلی مورد نیازمند پیگیری ثبت نشده است',
        cellClasses: ['', 'cell-wrap', '', '', '', '', '', ''],
      },
    );
  }
  renderCursorPager($('fin-follow-up-pager'), 'followUp', () => loadActiveTab());
}

async function loadAccounts(reqId) {
  const { api, el, table, button, toast, state } = fin.ctx;
  const data = await api(queryUrl('/api/finance/accounts', { from: fin.from, to: fin.to }));
  if (reqId !== fin.reqId) return;
  fin.accounts = data.items || [];
  const isOwner = state.me?.role === 'owner';

  table(
    $('fin-accounts-list'),
    ['برچسب حساب', 'نوع', 'وضعیت', 'توضیح دوره', 'مدیریت'],
    fin.accounts.map(acc => {
      const kindText = acc.kind === 'unknown' ? 'سیستمی' : acc.kind === 'bank' ? 'بانکی' : 'صندوق';
      const statusBadge = acc.is_system
        ? el('span', 'سیستمی (ثابت)', 'badge muted')
        : el('span', acc.active ? 'فعال' : 'غیرفعال', acc.active ? 'badge' : 'badge muted');
      const rangeNote = acc.is_system
        ? `${persianNumber(acc.unassigned_count_in_range)} وجه بی‌حساب در بازه`
        : 'حساب عملیاتی';

      const actions = el('div', null, 'actions');
      actions.append(button('گردش این حساب', async () => {
        fin.accountId = String(acc.id);
        $('fin-filter-account').value = fin.accountId;
        resetCursors();
        await switchFinanceTab('ledger');
      }));

      if (isOwner && !acc.is_system) {
        const renameBtn = button('تغییر نام', () => openAccountRenameDialog(acc, renameBtn));
        actions.append(renameBtn);
        actions.append(button(acc.active ? 'غیرفعال کردن' : 'فعال کردن', async () => {
          await api(`/api/finance/accounts/${acc.id}`, {
            method: 'PATCH',
            body: { name: acc.name, active: !acc.active, expected_name: acc.name, expected_active: acc.active },
          });
          toast(acc.active ? 'حساب غیرفعال شد' : 'حساب فعال شد');
          await refreshSelectors($('fin-event-search').value.trim());
          await loadActiveTab();
        }));
      }
      return [acc.name, kindText, statusBadge, rangeNote, actions];
    }),
  );
}

async function loadActiveTab() {
  const reqId = ++fin.reqId;
  $('fin-error-box').hidden = true;
  try {
    if (!fin.accounts.length) {
      await refreshSelectors($('fin-event-search').value.trim());
      if (reqId !== fin.reqId) return;
    }
    if (fin.tab === 'overview') await loadOverview(reqId);
    else if (fin.tab === 'ledger') await loadLedger(reqId);
    else if (fin.tab === 'events') await loadEventsTab(reqId);
    else if (fin.tab === 'follow-up') await loadFollowUp(reqId);
    else if (fin.tab === 'accounts') await loadAccounts(reqId);
  } catch (error) {
    if (reqId !== fin.reqId) return;
    $('fin-error-text').textContent = error.message || 'خطا در دریافت اطلاعات مالی';
    $('fin-error-box').hidden = false;
  }
}

async function switchFinanceTab(tab) {
  fin.tab = tab;
  document.querySelectorAll('[data-fin-tab]').forEach(btn => {
    const active = btn.dataset.finTab === tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('[data-fin-panel]').forEach(panel => {
    panel.hidden = panel.dataset.finPanel !== tab;
  });
  await loadActiveTab();
}

function updateEntryFormFields() {
  const kind = $('fin-entry-kind').value;
  const catWrap = $('fin-entry-cat-wrap');
  const catSelect = $('fin-entry-category');
  const toWrap = $('fin-entry-to-wrap');
  const evWrap = $('fin-entry-event-wrap');
  const accLabel = $('fin-entry-acc-label');

  if (kind === 'transfer') {
    catWrap.hidden = true;
    toWrap.hidden = false;
    evWrap.hidden = true;
    accLabel.textContent = 'حساب مبدأ';
    $('fin-entry-to-account').required = true;
  } else {
    catWrap.hidden = false;
    toWrap.hidden = true;
    evWrap.hidden = false;
    accLabel.textContent = 'حساب';
    $('fin-entry-to-account').required = false;
    const cats = kind === 'income' ? INCOME_CATS : EXPENSE_CATS;
    const prev = catSelect.value;
    catSelect.replaceChildren(...cats.map(([v, lbl]) => new Option(lbl, v)));
    if (cats.some(([v]) => v === prev)) catSelect.value = prev;
  }
}

function populateActiveAccountSelect(select, selectedId = null) {
  const activeAccounts = fin.accounts.filter(a => !a.is_system && a.active);
  select.replaceChildren(...activeAccounts.map(a => new Option(a.name, String(a.id))));
  if (selectedId && activeAccounts.some(a => String(a.id) === String(selectedId))) {
    select.value = String(selectedId);
  }
  return activeAccounts.length;
}

function openEntryDialog(triggerButton) {
  fin.lastEntryTrigger = triggerButton;
  const form = $('fin-entry-form');
  form.reset();
  form.dataset.requestId = crypto.randomUUID();
  $('fin-entry-error').hidden = true;
  $('fin-entry-date').value = formatJalaliDate(tehranDateTime());
  const activeCount = populateActiveAccountSelect($('fin-entry-account'));
  populateActiveAccountSelect($('fin-entry-to-account'));
  const evSel = $('fin-entry-event');
  evSel.replaceChildren(new Option('بدون رویداد', ''));
  for (const ev of fin.catalogEvents) {
    evSel.append(new Option(ev.archived ? `${ev.name} (بایگانی)` : ev.name, String(ev.id)));
  }
  updateEntryFormFields();
  if (!activeCount) {
    $('fin-entry-error').textContent = 'ابتدا در تب «حساب‌ها» یک حساب بانکی یا صندوق فعال تعریف کنید.';
    $('fin-entry-error').hidden = false;
  }
  $('fin-entry-dialog').showModal();
  $('fin-entry-kind').focus();
}

function openOutcomeDialog(ev, triggerButton = null) {
  fin.lastOutcomeTrigger = triggerButton || document.activeElement;
  $('fin-outcome-event-id').value = String(ev.event_id);
  $('fin-outcome-rev').value = String(ev.outcome_revision || 0);
  $('fin-outcome-event-name').textContent = `${ev.event_name} (نسخه فعلی: ${persianNumber(ev.outcome_revision || 0)})`;
  $('fin-outcome-value').value = ev.outcome || 'held';
  $('fin-outcome-note').value = ev.outcome_note || '';
  $('fin-outcome-error').hidden = true;
  $('fin-outcome-dialog').showModal();
  $('fin-outcome-value').focus();
}

function openAccountRenameDialog(acc, triggerButton = null) {
  fin.lastRenameTrigger = triggerButton || document.activeElement;
  $('fin-rename-acc-id').value = String(acc.id);
  $('fin-rename-expected-name').value = acc.name;
  $('fin-rename-expected-active').value = acc.active ? '1' : '0';
  $('fin-rename-acc-name').value = acc.name;
  $('fin-rename-error').hidden = true;
  $('fin-account-rename-dialog').showModal();
  $('fin-rename-acc-name').focus();
}

function buildOrderCashForm(detail, mode) {
  const { el, api, toast } = fin.ctx;
  const form = el('form', null, 'fin-section-box fin-mutation-box');
  const isVerify = mode === 'verify_without_ticket';
  form.append(el('h3', isVerify ? 'ثبت واریز بدون صدور بلیت' : 'تطبیق با سند حساب / اصلاح وجه'));

  const grid = el('div', null, 'form-grid');
  const accSel = el('select');
  const activeCount = populateActiveAccountSelect(accSel, detail.account_id !== 1 ? detail.account_id : null);
  const accLbl = el('label', 'حساب واقعی فعال');
  accLbl.append(accSel);

  const dateInput = el('input');
  dateInput.type = 'text';
  dateInput.dir = 'ltr';
  dateInput.readOnly = true;
  dateInput.required = true;
  const initialDate = detail.received_date ? parseJalaliDate(detail.received_date) : tehranDateTime();
  dateInput.value = formatJalaliDate(initialDate);
  const dateBtn = el('button', 'تقویم', 'button secondary small');
  dateBtn.type = 'button';
  dateBtn.addEventListener('click', () => fin.ctx.openJalaliCalendar(dateInput));
  dateInput.addEventListener('click', () => fin.ctx.openJalaliCalendar(dateInput));
  const dateRow = el('div', null, 'jalali-input-row');
  dateRow.append(dateInput, dateBtn);
  const dateWrap = el('div', null, 'jalali-field');
  dateWrap.append(el('label', 'تاریخ وصول بانکی (شمسی)'), dateRow);

  const amtInput = el('input');
  amtInput.inputMode = 'numeric';
  amtInput.required = isVerify;
  amtInput.value = detail.actual_amount_toman ?? (isVerify ? detail.expected_amount_toman : '');
  amtInput.placeholder = isVerify ? '' : `پیش‌فرض سفارش: ${detail.expected_amount_toman}`;
  const amtLbl = el('label', isVerify ? 'مبلغ واقعی دریافتی (تومان)' : 'مبلغ واقعی دریافتی (تومان، خالی = مبلغ سفارش)');
  amtLbl.append(amtInput);

  const refInput = el('input');
  refInput.maxLength = 120;
  refInput.required = true;
  refInput.value = detail.reference || '';
  const refLbl = el('label', 'مرجع سند یا کد پیگیری');
  refLbl.append(refInput);

  const reasonInput = el('input');
  reasonInput.maxLength = 240;
  reasonInput.required = isVerify || detail.revision > 0;
  const reasonLbl = el('label', isVerify ? 'دلیل ثبت بدون صدور بلیت' : 'دلیل تطبیق یا اصلاح');
  reasonLbl.append(reasonInput);

  const noteInput = el('textarea');
  noteInput.rows = 2;
  noteInput.maxLength = 500;
  noteInput.value = detail.note || '';
  const noteLbl = el('label', 'یادداشت (اختیاری)', 'full');
  noteLbl.append(noteInput);

  grid.append(accLbl, dateWrap, amtLbl, refLbl, reasonLbl, noteLbl);
  const preview = el('div', null, 'fin-preview-box');
  const updatePreview = () => {
    const accName = accSel.selectedOptions[0]?.textContent || '—';
    const amtText = amtInput.value.trim() || detail.expected_amount_toman;
    preview.textContent = isVerify
      ? `پیش‌نمایش: ${amtText} تومان در تاریخ ${dateInput.value} به «${accName}» ثبت می‌شود. وضعیت بلیت و ظرفیت تغییر نمی‌کند.`
      : `پیش‌نمایش: تطبیق برای حساب «${accName}» در تاریخ ${dateInput.value} ثبت می‌شود.`;
  };
  [accSel, dateInput, amtInput].forEach(ctrl => ctrl.addEventListener('change', updatePreview));
  amtInput.addEventListener('input', updatePreview);
  updatePreview();

  const errBox = el('p', null, 'notice error');
  errBox.hidden = true;
  errBox.setAttribute('role', 'alert');

  const actions = el('div', null, 'form-actions');
  const submitBtn = el('button', isVerify ? 'ثبت واریز بدون صدور بلیت' : 'ثبت تطبیق مالی', 'button small');
  submitBtn.type = 'submit';
  submitBtn.disabled = !activeCount;
  actions.append(submitBtn);

  if (!isVerify && detail.matched_at != null) {
    const unmatchBtn = el('button', 'لغو نشان تطبیق', 'button danger small');
    unmatchBtn.type = 'button';
    unmatchBtn.addEventListener('click', async () => {
      errBox.hidden = true;
      if (!reasonInput.value.trim()) {
        errBox.textContent = 'برای لغو تطبیق، دلیل را وارد کنید.';
        errBox.hidden = false;
        reasonInput.focus();
        return;
      }
      await fin.ctx.action(unmatchBtn, async () => {
        await api(`/api/finance/orders/${encodeURIComponent(detail.order_id)}/cash`, {
          method: 'PATCH',
          body: {
            mode: 'match',
            expected_revision: detail.revision,
            matched: false,
            reason: reasonInput.value.trim(),
          },
        });
        toast('نشان تطبیق پاک شد');
        announce('نشان تطبیق سفارش پاک شد');
        await Promise.all([openFinanceOrder(detail.order_id), loadActiveTab()]);
      });
    });
    actions.append(unmatchBtn);
  }

  form.append(grid, preview, errBox, actions);
  form.addEventListener('submit', event => {
    event.preventDefault();
    errBox.hidden = true;
    fin.ctx.action(submitBtn, async () => {
      form.inert = true;
      try {
        await api(`/api/finance/orders/${encodeURIComponent(detail.order_id)}/cash`, {
          method: 'PATCH',
          body: {
            mode,
            expected_revision: detail.revision,
            account_id: Number(accSel.value),
            received_date: toLatinYmd(dateInput.value),
            actual_amount_toman: amtInput.value.trim() ? amtInput.value.trim() : null,
            reference: refInput.value.trim(),
            note: noteInput.value.trim(),
            reason: reasonInput.value.trim(),
            matched: true,
          },
        });
      } catch (error) {
        errBox.textContent = error.message;
        errBox.hidden = false;
        throw error;
      } finally {
        form.inert = false;
      }
      toast(isVerify ? 'واریز بدون صدور بلیت ثبت شد' : 'تطبیق مالی ذخیره شد');
      announce('اطلاعات مالی سفارش ذخیره شد');
      await Promise.all([openFinanceOrder(detail.order_id), loadActiveTab()]);
    });
  });
  return form;
}

function buildRefundForm(detail) {
  const { el, api, toast } = fin.ctx;
  const form = el('form', null, 'fin-section-box fin-mutation-box');
  form.dataset.requestId = crypto.randomUUID();
  form.append(
    el('h3', 'ثبت بازپرداخت دستی'),
    el('p', 'این عملیات فقط بازپرداخت انجام‌شده را ثبت می‌کند. اعتبار بلیت از این فرم تغییر نمی‌کند.', 'notice'),
  );
  const grid = el('div', null, 'form-grid');
  const accSel = el('select');
  const activeCount = populateActiveAccountSelect(accSel, detail.account_id !== 1 ? detail.account_id : null);
  const accLbl = el('label', 'حساب پرداخت‌کننده');
  accLbl.append(accSel);

  const dateInput = el('input');
  dateInput.type = 'text';
  dateInput.dir = 'ltr';
  dateInput.readOnly = true;
  dateInput.required = true;
  dateInput.value = formatJalaliDate(tehranDateTime());
  const dateBtn = el('button', 'تقویم', 'button secondary small');
  dateBtn.type = 'button';
  dateBtn.addEventListener('click', () => fin.ctx.openJalaliCalendar(dateInput));
  dateInput.addEventListener('click', () => fin.ctx.openJalaliCalendar(dateInput));
  const dateRow = el('div', null, 'jalali-input-row');
  dateRow.append(dateInput, dateBtn);
  const dateWrap = el('div', null, 'jalali-field');
  dateWrap.append(el('label', 'تاریخ خروج وجه (شمسی)'), dateRow);

  const amtInput = el('input');
  amtInput.inputMode = 'numeric';
  amtInput.required = true;
  amtInput.placeholder = `حداکثر ${formatToman(detail.refundable_toman)}`;
  const amtLbl = el('label', 'مبلغ بازپرداخت (تومان)');
  amtLbl.append(amtInput);

  const refInput = el('input');
  refInput.maxLength = 120;
  refInput.required = true;
  const refLbl = el('label', 'مرجع پرداخت استرداد');
  refLbl.append(refInput);

  const noteInput = el('textarea');
  noteInput.rows = 2;
  noteInput.maxLength = 500;
  noteInput.required = true;
  const noteLbl = el('label', 'دلیل استرداد', 'full');
  noteLbl.append(noteInput);

  grid.append(accLbl, dateWrap, amtLbl, refLbl, noteLbl);
  const preview = el('div', null, 'fin-preview-box');
  const updatePreview = () => {
    const accName = accSel.selectedOptions[0]?.textContent || '—';
    preview.textContent = `پیش‌نمایش: خروج ${amtInput.value.trim() || '۰'} تومان در ${dateInput.value} از «${accName}» (مانده مجاز: ${formatToman(detail.refundable_toman)})`;
  };
  [accSel, dateInput, amtInput].forEach(c => c.addEventListener('change', updatePreview));
  amtInput.addEventListener('input', updatePreview);
  updatePreview();

  const errBox = el('p', null, 'notice error');
  errBox.hidden = true;
  errBox.setAttribute('role', 'alert');
  const submitBtn = el('button', 'ثبت بازپرداخت', 'button small');
  submitBtn.type = 'submit';
  submitBtn.disabled = !activeCount;
  const actions = el('div', null, 'form-actions');
  actions.append(submitBtn);

  form.append(grid, preview, errBox, actions);
  form.addEventListener('submit', event => {
    event.preventDefault();
    errBox.hidden = true;
    fin.ctx.action(submitBtn, async () => {
      form.inert = true;
      try {
        await api('/api/finance/entries', {
          method: 'POST',
          body: {
            id: form.dataset.requestId,
            kind: 'refund',
            order_id: detail.order_id,
            account_id: Number(accSel.value),
            date: toLatinYmd(dateInput.value),
            amount_toman: amtInput.value.trim(),
            reference: refInput.value.trim(),
            note: noteInput.value.trim(),
          },
        });
      } catch (error) {
        errBox.textContent = error.message;
        errBox.hidden = false;
        throw error;
      } finally {
        form.inert = false;
      }
      form.dataset.requestId = crypto.randomUUID();
      toast('بازپرداخت دستی ثبت شد');
      announce('بازپرداخت دستی ثبت شد');
      await Promise.all([openFinanceOrder(detail.order_id), loadActiveTab()]);
    });
  });
  return form;
}

export async function openFinanceOrder(orderId, triggerButton = null) {
  const { api, el, link, button } = fin.ctx;
  const dlg = $('fin-order-dialog');
  if (triggerButton) fin.lastOrderTrigger = triggerButton;
  else if (!dlg.open) fin.lastOrderTrigger = document.activeElement;
  if (!fin.accounts.length) await refreshSelectors();
  const detail = await api(`/api/finance/orders/${encodeURIComponent(orderId)}`);
  const body = $('fin-order-body');

  const meta = el('dl', null, 'fin-detail-grid');
  const items = [
    ['شناسه سفارش', detail.order_id],
    ['رویداد', detail.event_name + (detail.event_archived ? ' (بایگانی)' : '')],
    ['وضعیت سفارش', ORDER_STATUS_NAMES[detail.status] || detail.status],
    ['قیمت تثبیت‌شده', formatToman(detail.unit_price)],
    ['تعداد واحد پولی', detail.team_registration ? `۱ تیم (${persianNumber(detail.quantity)} عضو)` : `${persianNumber(detail.paid_units)} بلیت`],
    ['مبلغ مورد انتظار', formatToman(detail.expected_amount_toman)],
    ['مبلغ واقعی / مبنای وجه', detail.amount_toman != null ? `${formatToman(detail.amount_toman)} (${detail.amount_basis === 'actual' ? 'مبلغ واقعی ثبت‌شده' : 'بر مبنای سفارش'})` : 'در گردش ثبت نشده'],
    ['تاریخ مالی و مبنا', detail.local_date ? `${persianNumber(detail.local_date)} (${DATE_BASIS_NAMES[detail.date_basis] || detail.date_basis})` : '—'],
    ['حساب', detail.account_name],
    ['آخرین تطبیق', detail.matched_at ? fin.ctx.date(detail.matched_at) : 'تطبیق نشده'],
    ['مرجع سند', detail.reference || '—'],
    ['استردادها / مانده قابل استرداد', `${formatToman(detail.refunded_toman)} / ${formatToman(detail.refundable_toman)}`],
  ];
  for (const [k, v] of items) {
    const box = el('div');
    const dd = el('dd');
    if (k === 'شناسه سفارش' || k === 'مرجع سند') {
      const b = el('bdi', v, v === '—' ? '' : 'mono');
      if (v !== '—') b.dir = 'ltr';
      dd.append(b);
    } else {
      dd.textContent = v;
    }
    box.append(el('dt', k), dd);
    meta.append(box);
  }

  const children = [meta];
  if (detail.date_basis === 'estimated') {
    children.push(el('p', 'نشان: تاریخ تقریبی سفارش قدیمی (بر اساس زمان ثبت سفارش)', 'badge warn'));
  }
  if (detail.duplicate_references?.length) {
    children.push(el('p', `مرجع تکراری، بررسی کنید (${persianNumber(detail.duplicate_references.length)} مورد مشابه در همین حساب و روز)`, 'notice error'));
  }

  const topActions = el('div', null, 'actions');
  if (detail.has_receipt) {
    topActions.append(link('مشاهده رسید', `/api/orders/${encodeURIComponent(detail.order_id)}/receipt`, 'button secondary small', true));
  } else {
    topActions.append(el('span', 'رسید در دسترس نیست', 'muted'));
  }
  topActions.append(button('بررسی سفارش در بخش پرداخت‌ها', () => {
    $('fin-order-dialog').close();
    fin.ctx.openOrderInOrdersView(detail.order_id);
  }));
  children.push(topActions);

  if (detail.can_verify_without_ticket) children.push(buildOrderCashForm(detail, 'verify_without_ticket'));
  if (detail.can_match) children.push(buildOrderCashForm(detail, 'match'));
  if (detail.can_refund) children.push(buildRefundForm(detail));
  if (detail.can_cancel_refunded) children.push(button('لغو بلیت پس از استرداد کامل', async () => {
    if (!confirm('تمام وجه ثبت و بازپرداخت شده است؟ بلیت‌های این سفارش باطل می‌شوند.')) return;
    await api('/api/finance/orders/'+encodeURIComponent(detail.order_id)+'/cancel-refunded',{method:'POST',body:{}});
    $('fin-order-dialog').close();
    await Promise.all([openFinanceOrder(detail.order_id), loadActiveTab()]);
  }));

  if (detail.refunds?.length) {
    const refBox = el('div', null, 'fin-section-box');
    refBox.append(el('h3', 'بازپرداخت‌های ثبت‌شده روی این سفارش'));
    for (const r of detail.refunds) {
      const row = el('div', null, 'fin-audit-item');
      row.append(
        el('strong', `${r.kind === 'reversal' ? 'برگشت استرداد' : 'استرداد'}: ${formatToman(r.amount_toman)}`),
        el('span', ` · ${persianNumber(r.local_date)} · ${r.account_name} · مرجع: ${r.reference}`, 'muted'),
      );
      if (r.kind === 'refund' && !r.reversed_by_id) {
        const openBtn = button('جزئیات / برگشت', () => {
          $('fin-order-dialog').close();
          openEntryDetail(r.id);
        });
        row.append(document.createTextNode(' '), openBtn);
      }
      refBox.append(row);
    }
    children.push(refBox);
  }

  const auditBox = el('div', null, 'fin-section-box');
  auditBox.append(el('h3', 'سابقه تغییرات مالی سفارش (۲۰ عمل آخر)'), renderAuditList(detail.audit));
  children.push(auditBox);

  body.replaceChildren(...children);
  $('fin-order-dialog').showModal();
}

async function openEntryDetail(entryId, triggerButton = null) {
  const { api, el, button, toast } = fin.ctx;
  const dlg = $('fin-detail-dialog');
  if (triggerButton) fin.lastDetailTrigger = triggerButton;
  else if (!dlg.open) fin.lastDetailTrigger = document.activeElement;
  const data = await api(`/api/finance/entries/${encodeURIComponent(entryId)}`);
  const entry = data.entry;
  const body = $('fin-detail-body');

  const meta = el('dl', null, 'fin-detail-grid');
  const pairs = [
    ['شناسه ردیف', entry.id],
    ['نوع', CATEGORY_NAMES[entry.category] || entry.kind],
    ['مبلغ', formatToman(entry.amount_toman)],
    ['تاریخ مالی', persianNumber(entry.local_date)],
    ['حساب', entry.to_account_name ? `${entry.account_name} ← ${entry.to_account_name}` : entry.account_name],
    ['رویداد', entry.event_name || 'بدون رویداد'],
    ['سفارش مرتبط', entry.order_id || '—'],
    ['مرجع', entry.reference || '—'],
    ['شرح', entry.note],
    ['وضعیت', ROW_STATUS_NAMES[entry.status] || entry.status],
  ];
  for (const [k, v] of pairs) {
    const box = el('div');
    const dd = el('dd');
    if (k === 'شناسه ردیف' || k === 'سفارش مرتبط' || k === 'مرجع') {
      const b = el('bdi', v, v === '—' ? '' : 'mono');
      if (v !== '—') b.dir = 'ltr';
      dd.append(b);
    } else {
      dd.textContent = v;
    }
    box.append(el('dt', k), dd);
    meta.append(box);
  }

  const children = [meta];
  if (data.duplicate_references?.length) {
    children.push(el('p', `مرجع تکراری، بررسی کنید (${persianNumber(data.duplicate_references.length)} مورد مشابه در همین حساب و روز)`, 'notice error'));
  }
  const navActions = el('div', null, 'actions');
  if (entry.order_id) {
    navActions.append(button('باز کردن جزئیات مالی سفارش', () => {
      $('fin-detail-dialog').close();
      openFinanceOrder(entry.order_id);
    }));
  }
  if (data.reversed_entry) {
    navActions.append(button('مشاهده ردیف اصلی', () => openEntryDetail(data.reversed_entry.id)));
  }
  if (data.reversal_entry) {
    navActions.append(button('مشاهده ردیف برگشت', () => openEntryDetail(data.reversal_entry.id)));
  }
  if (navActions.childElementCount) children.push(navActions);

  if (entry.can_reverse) {
    const revForm = el('form', null, 'fin-section-box fin-mutation-box');
    revForm.dataset.requestId = crypto.randomUUID();
    revForm.append(el('h3', 'ثبت برگشت ثبت (Reversal)'));
    const reasonInput = el('textarea');
    reasonInput.rows = 2;
    reasonInput.maxLength = 240;
    reasonInput.required = true;
    reasonInput.placeholder = 'دلیل برگشت این ثبت را بنویسید';
    const lbl = el('label', 'دلیل برگشت');
    lbl.append(reasonInput);
    const errBox = el('p', null, 'notice error');
    errBox.hidden = true;
    const submitBtn = el('button', 'ثبت برگشت', 'button danger small');
    submitBtn.type = 'submit';
    const acts = el('div', null, 'form-actions');
    acts.append(submitBtn);
    revForm.append(lbl, errBox, acts);
    revForm.addEventListener('submit', event => {
      event.preventDefault();
      errBox.hidden = true;
      fin.ctx.action(submitBtn, async () => {
        revForm.inert = true;
        try {
          await api(`/api/finance/entries/${encodeURIComponent(entry.id)}/reverse`, {
            method: 'POST',
            body: { id: revForm.dataset.requestId, reason: reasonInput.value.trim() },
          });
        } catch (error) {
          errBox.textContent = error.message;
          errBox.hidden = false;
          throw error;
        } finally {
          revForm.inert = false;
        }
        toast('برگشت ثبت با موفقیت ایجاد شد');
        announce('برگشت ثبت با موفقیت ایجاد شد');
        await Promise.all([openEntryDetail(entry.id), loadActiveTab()]);
      });
    });
    children.push(revForm);
  }

  const auditBox = el('div', null, 'fin-section-box');
  auditBox.append(el('h3', 'سابقه تغییرات مالی (۲۰ عمل آخر)'), renderAuditList(data.audit));
  children.push(auditBox);

  body.replaceChildren(...children);
  $('fin-detail-dialog').showModal();
}

export function clearFinance() {
  fin.accounts = [];
  fin.catalogEvents = [];
  $('fin-chart-focus-readout').hidden = true;
  resetCursors();
  for (const id of ['fin-entry-dialog', 'fin-order-dialog', 'fin-detail-dialog', 'fin-outcome-dialog', 'fin-account-rename-dialog']) {
    const dlg = $(id);
    if (dlg?.open) dlg.close();
  }
  for (const id of [
    'fin-kpis', 'fin-chart-wrap', 'fin-chart-table', 'fin-chart-date',
    'fin-chart-inflow', 'fin-chart-outflow', 'fin-chart-net', 'fin-follow-up-links',
    'fin-overview-events', 'fin-ledger-list', 'fin-events-calendar',
    'fin-events-cashflow', 'fin-follow-up-list', 'fin-accounts-list',
    'fin-order-body', 'fin-detail-body',
  ]) {
    const node = $(id);
    if (node) node.replaceChildren();
  }
}

export function initFinance(ctx) {
  fin.ctx = ctx;
  if (fin.initialized) return;
  fin.initialized = true;

  applyPresetRange('current_month');

  document.querySelectorAll('[data-fin-tab]').forEach(btn => {
    btn.addEventListener('click', () => switchFinanceTab(btn.dataset.finTab));
  });

  document.querySelectorAll('[data-fin-bucket]').forEach(btn => {
    btn.addEventListener('click', async () => {
      fin.bucket = btn.dataset.finBucket;
      fin.cursors.followUp = { current: null, stack: [], next: null };
      await loadActiveTab();
    });
  });

  $('fin-go-events').addEventListener('click', () => switchFinanceTab('events'));

  $('fin-range-preset').addEventListener('change', event => {
    const val = event.currentTarget.value;
    if (val !== 'custom') {
      applyPresetRange(val);
      resetCursors();
      loadActiveTab();
    }
  });

  const bindDateInput = (inputId, btnId) => {
    const input = $(inputId);
    const open = () => ctx.openJalaliCalendar(input);
    $(btnId).addEventListener('click', open);
    input.addEventListener('click', open);
    input.addEventListener('change', () => {
      if (inputId === 'fin-from' || inputId === 'fin-to') {
        $('fin-range-preset').value = 'custom';
        try {
          fin.from = toLatinYmd($('fin-from').value);
          fin.to = toLatinYmd($('fin-to').value);
        } catch { /* wait until valid */ }
      }
    });
  };
  bindDateInput('fin-from', 'fin-from-open');
  bindDateInput('fin-to', 'fin-to-open');
  bindDateInput('fin-entry-date', 'fin-entry-date-open');

  let eventSearchTimer;
  $('fin-event-search').addEventListener('input', () => {
    clearTimeout(eventSearchTimer);
    eventSearchTimer = setTimeout(() => {
      refreshSelectors($('fin-event-search').value.trim()).catch(() => {});
    }, 300);
  });

  $('fin-filter-event').addEventListener('change', event => {
    fin.eventId = event.currentTarget.value;
    resetCursors();
    loadActiveTab();
  });

  $('fin-filter-account').addEventListener('change', event => {
    fin.accountId = event.currentTarget.value;
    resetCursors();
    loadActiveTab();
  });

  $('fin-apply-filters').addEventListener('click', () => {
    try {
      fin.from = toLatinYmd($('fin-from').value);
      fin.to = toLatinYmd($('fin-to').value);
    } catch (error) {
      ctx.toast(error.message);
      return;
    }
    resetCursors();
    loadActiveTab();
  });

  $('fin-reset-filters')?.addEventListener('click', async () => {
    $('fin-range-preset').value = 'current_month';
    applyPresetRange('current_month');
    $('fin-event-search').value = '';
    fin.eventId = 'all';
    fin.accountId = 'all';
    $('fin-filter-event').value = 'all';
    $('fin-filter-account').value = 'all';
    resetCursors();
    await refreshSelectors('');
    await loadActiveTab();
  });

  $('fin-retry-load').addEventListener('click', () => loadActiveTab());

  $('fin-ledger-kind').addEventListener('change', event => {
    fin.ledgerKind = event.currentTarget.value;
    fin.cursors.ledger = { current: null, stack: [], next: null };
    loadActiveTab();
  });

  $('fin-ledger-search-btn').addEventListener('click', () => {
    fin.ledgerQ = $('fin-ledger-q').value.trim();
    fin.cursors.ledger = { current: null, stack: [], next: null };
    loadActiveTab();
  });
  $('fin-ledger-q').addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      fin.ledgerQ = $('fin-ledger-q').value.trim();
      fin.cursors.ledger = { current: null, stack: [], next: null };
      loadActiveTab();
    }
  });

  $('fin-new-entry').addEventListener('click', event => openEntryDialog(event.currentTarget));
  $('fin-entry-kind').addEventListener('change', updateEntryFormFields);

  const bindDialogReturnFocus = (dialogId, triggerKey) => {
    const dlg = $(dialogId);
    if (!dlg) return;
    dlg.addEventListener('click', event => {
      if (event.target === dlg) dlg.close();
    });
    dlg.addEventListener('close', () => {
      const trig = fin[triggerKey];
      fin[triggerKey] = null;
      if (trig && document.contains(trig)) trig.focus();
    });
  };
  bindDialogReturnFocus('fin-entry-dialog', 'lastEntryTrigger');
  bindDialogReturnFocus('fin-order-dialog', 'lastOrderTrigger');
  bindDialogReturnFocus('fin-detail-dialog', 'lastDetailTrigger');
  bindDialogReturnFocus('fin-outcome-dialog', 'lastOutcomeTrigger');
  bindDialogReturnFocus('fin-account-rename-dialog', 'lastRenameTrigger');

  $('fin-entry-form').addEventListener('submit', event => {
    event.preventDefault();
    const form = event.currentTarget;
    const errBox = $('fin-entry-error');
    errBox.hidden = true;
    ctx.action($('fin-entry-submit'), async () => {
      form.inert = true;
      try {
        const kind = $('fin-entry-kind').value;
        const payload = {
          id: form.dataset.requestId,
          kind,
          date: toLatinYmd($('fin-entry-date').value),
          amount_toman: $('fin-entry-amount').value.trim(),
          account_id: Number($('fin-entry-account').value),
          reference: $('fin-entry-reference').value.trim(),
          note: $('fin-entry-note').value.trim(),
        };
        if (kind === 'transfer') {
          payload.to_account_id = Number($('fin-entry-to-account').value);
        } else {
          payload.category = $('fin-entry-category').value;
          if ($('fin-entry-event').value) payload.event_id = Number($('fin-entry-event').value);
        }
        await ctx.api('/api/finance/entries', { method: 'POST', body: payload });
      } catch (error) {
        errBox.textContent = error.message;
        errBox.hidden = false;
        throw error;
      } finally {
        form.inert = false;
      }
      form.dataset.requestId = crypto.randomUUID();
      $('fin-entry-dialog').close();
      ctx.toast('تراکنش با موفقیت ثبت شد');
      announce('تراکنش با موفقیت ثبت شد');
      resetCursors();
      await loadActiveTab();
    });
  });

  $('fin-outcome-form').addEventListener('submit', event => {
    event.preventDefault();
    const errBox = $('fin-outcome-error');
    errBox.hidden = true;
    const eventId = $('fin-outcome-event-id').value;
    ctx.action(event.submitter, async () => {
      try {
        await ctx.api(`/api/finance/events/${encodeURIComponent(eventId)}/outcome`, {
          method: 'PATCH',
          body: {
            outcome: $('fin-outcome-value').value,
            note: $('fin-outcome-note').value.trim(),
            expected_revision: Number($('fin-outcome-rev').value),
          },
        });
      } catch (error) {
        errBox.textContent = error.message;
        errBox.hidden = false;
        throw error;
      }
      $('fin-outcome-dialog').close();
      ctx.toast('نتیجه رویداد ثبت شد');
      announce('نتیجه رویداد ثبت شد');
      await loadActiveTab();
    });
  });

  $('fin-account-form').addEventListener('submit', event => {
    event.preventDefault();
    const form = event.currentTarget;
    ctx.action(event.submitter, async () => {
      await ctx.api('/api/finance/accounts', {
        method: 'POST',
        body: {
          name: $('fin-acc-name').value.trim(),
          kind: $('fin-acc-kind').value,
        },
      });
      form.reset();
      ctx.toast('حساب جدید ایجاد شد');
      announce('حساب جدید ایجاد شد');
      await refreshSelectors($('fin-event-search').value.trim());
      await loadActiveTab();
    });
  });

  $('fin-account-rename-form')?.addEventListener('submit', event => {
    event.preventDefault();
    const errBox = $('fin-rename-error');
    errBox.hidden = true;
    const accId = $('fin-rename-acc-id').value;
    const expectedName = $('fin-rename-expected-name').value;
    const expectedActive = $('fin-rename-expected-active').value === '1';
    const nextName = $('fin-rename-acc-name').value.trim();
    if (!nextName) {
      errBox.textContent = 'برچسب حساب را وارد کنید.';
      errBox.hidden = false;
      $('fin-rename-acc-name').focus();
      return;
    }
    if (nextName === expectedName) {
      $('fin-account-rename-dialog').close();
      return;
    }
    ctx.action(event.submitter, async () => {
      try {
        await ctx.api(`/api/finance/accounts/${encodeURIComponent(accId)}`, {
          method: 'PATCH',
          body: { name: nextName, active: expectedActive, expected_name: expectedName, expected_active: expectedActive },
        });
      } catch (error) {
        errBox.textContent = error.message;
        errBox.hidden = false;
        throw error;
      }
      $('fin-account-rename-dialog').close();
      ctx.toast('نام حساب به‌روز شد');
      announce('نام حساب به‌روز شد');
      await refreshSelectors($('fin-event-search').value.trim());
      await loadActiveTab();
    });
  });
}

export async function loadFinance() {
  if (!fin.from || !fin.to) applyPresetRange('current_month');
  await refreshSelectors($('fin-event-search').value.trim());
  await loadActiveTab();
}
