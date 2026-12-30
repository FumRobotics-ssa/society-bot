import {
  gregorianToJalali,
  jalaliMonthLength,
  jalaliToGregorian,
  latinNumber,
  parseJalaliDate,
  tehranDateTime,
} from '../public/jalali.js';

export const MAX_AMOUNT_TOMAN = 1_000_000_000_000;
export const MAX_RANGE_DAYS = 366;
export const MAX_CSV_ROWS = 10_000;

export const INCOME_CATEGORIES = ['sponsor', 'membership', 'donation', 'other_income'];
export const EXPENSE_CATEGORIES = ['venue', 'equipment', 'hospitality', 'media', 'honorarium', 'transport', 'other_expense'];
export const ENTRY_KINDS = ['income', 'expense', 'transfer', 'refund'];
export const LEDGER_KINDS = ['all', 'order_cash', 'income', 'expense', 'refund', 'transfer', 'reversal'];
export const FOLLOW_UP_BUCKETS = ['pending_receipts', 'unfulfilled', 'unassigned', 'amount_mismatch'];
export const ACCOUNT_KINDS = ['bank', 'cash'];

export const CATEGORY_LABELS = {
  ticket_cash: 'فروش بلیت',
  sponsor: 'حمایت مالی',
  membership: 'حق عضویت',
  donation: 'کمک مالی',
  other_income: 'سایر ورودی‌ها',
  venue: 'مکان و سالن',
  equipment: 'تجهیزات و قطعات',
  hospitality: 'پذیرایی',
  media: 'تبلیغات و چاپ',
  honorarium: 'حق‌الزحمه مدرس یا داور',
  transport: 'حمل‌ونقل',
  other_expense: 'سایر هزینه‌ها',
  refund: 'استرداد وجه',
  transfer: 'انتقال بین حساب‌ها',
};

const TEHRAN_GREGORIAN = new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
  timeZone: 'Asia/Tehran',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ORDER_ID_RE = /^[a-zA-Z0-9_-]{1,100}$/;

function fail(message, status = 400, code = undefined) {
  const error = new Error(message);
  error.httpStatus = status;
  if (code) error.code = code;
  throw error;
}

export function isFinanceEnabled(env) {
  return String(env?.FINANCE_ENABLED || '') === '1';
}

function currentEpochSeconds() {
  return Math.floor(Date.now() / 1000);
}

function tehranGregorianKey(ms) {
  const parts = {};
  for (const part of TEHRAN_GREGORIAN.formatToParts(ms)) {
    if (part.type === 'year' || part.type === 'month' || part.type === 'day') {
      parts[part.type] = Number(part.value);
    }
  }
  return parts.year * 10000 + parts.month * 100 + parts.day;
}

export function formatJalaliLatin({ year, month, day }) {
  return `${String(year).padStart(4, '0')}/${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')}`;
}

export function parseJalaliYmd(value, label = 'تاریخ') {
  if (typeof value !== 'string') fail(`${label} معتبر نیست`);
  const normalized = latinNumber(value).trim();
  const match = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(normalized);
  if (!match) fail(`${label} باید با قالب YYYY/MM/DD باشد`);
  let parsed;
  try {
    parsed = parseJalaliDate(normalized);
  } catch {
    fail(`${label} شمسی معتبر نیست`);
  }
  return {
    ...parsed,
    formatted: formatJalaliLatin(parsed),
    key: parsed.year * 10000 + parsed.month * 100 + parsed.day,
  };
}

export function addJalaliDays(jalali, deltaDays) {
  const g = jalaliToGregorian(jalali.year, jalali.month, jalali.day);
  const shifted = new Date(Date.UTC(g.year, g.month - 1, g.day + deltaDays));
  return gregorianToJalali(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

export function tehranDayStartSeconds(jalali) {
  const g = jalaliToGregorian(jalali.year, jalali.month, jalali.day);
  const target = g.year * 10000 + g.month * 100 + g.day;
  let lo = Math.floor(Date.UTC(g.year, g.month - 1, g.day - 1, 12, 0, 0) / 1000);
  let hi = Math.floor(Date.UTC(g.year, g.month - 1, g.day, 12, 0, 0) / 1000);
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (tehranGregorianKey(mid * 1000) >= target) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export function tehranTodayJalali(nowSec = currentEpochSeconds()) {
  const t = tehranDateTime(new Date(nowSec * 1000));
  return {
    year: t.year,
    month: t.month,
    day: t.day,
    formatted: formatJalaliLatin(t),
    key: t.year * 10000 + t.month * 100 + t.day,
  };
}

export function epochToJalaliLatin(epochSec) {
  if (!Number.isFinite(Number(epochSec))) return '';
  const t = tehranDateTime(new Date(Number(epochSec) * 1000));
  return formatJalaliLatin(t);
}

function gregorianDaysInclusive(fromJ, toJ) {
  const g1 = jalaliToGregorian(fromJ.year, fromJ.month, fromJ.day);
  const g2 = jalaliToGregorian(toJ.year, toJ.month, toJ.day);
  return Math.round((Date.UTC(g2.year, g2.month - 1, g2.day) - Date.UTC(g1.year, g1.month - 1, g1.day)) / 86400000) + 1;
}

export function buildTrendBuckets(fromJ, toJ, days) {
  const buckets = [];
  if (days <= 31) {
    for (let i = 0; i < days; i++) {
      const d = addJalaliDays(fromJ, i);
      const next = addJalaliDays(d, 1);
      const formatted = formatJalaliLatin(d);
      buckets.push({
        idx: buckets.length,
        from: formatted,
        to: formatted,
        start_ts: tehranDayStartSeconds(d),
        end_ts: tehranDayStartSeconds(next),
      });
    }
    return buckets;
  }
  let y = fromJ.year;
  let m = fromJ.month;
  while (y < toJ.year || (y === toJ.year && m <= toJ.month)) {
    const bFrom = (y === fromJ.year && m === fromJ.month) ? fromJ : { year: y, month: m, day: 1 };
    const mLen = jalaliMonthLength(y, m);
    const bTo = (y === toJ.year && m === toJ.month) ? toJ : { year: y, month: m, day: mLen };
    const next = addJalaliDays(bTo, 1);
    buckets.push({
      idx: buckets.length,
      from: formatJalaliLatin(bFrom),
      to: formatJalaliLatin(bTo),
      start_ts: tehranDayStartSeconds(bFrom),
      end_ts: tehranDayStartSeconds(next),
    });
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return buckets;
}

export function parseReportFilters(searchParams, nowSec = currentEpochSeconds()) {
  const today = tehranTodayJalali(nowSec);
  const defaultFrom = { year: today.year, month: today.month, day: 1, formatted: formatJalaliLatin({ year: today.year, month: today.month, day: 1 }) };
  const rawFrom = searchParams.get('from');
  const rawTo = searchParams.get('to');
  const fromJ = rawFrom ? parseJalaliYmd(rawFrom, 'تاریخ شروع') : defaultFrom;
  const toJ = rawTo ? parseJalaliYmd(rawTo, 'تاریخ پایان') : today;
  const days = gregorianDaysInclusive(fromJ, toJ);
  if (days < 1) fail('تاریخ شروع نمی‌تواند بعد از تاریخ پایان باشد');
  if (days > MAX_RANGE_DAYS) fail('بازه گزارش حداکثر ۳۶۶ روز متوالی است');

  const rawEvent = searchParams.get('event_id');
  let eventId = 'all';
  if (rawEvent && rawEvent !== 'all') {
    if (rawEvent === 'none') eventId = 'none';
    else {
      const n = Number(latinNumber(rawEvent));
      if (!Number.isSafeInteger(n) || n < 1) fail('شناسه رویداد معتبر نیست');
      eventId = n;
    }
  }

  const rawAccount = searchParams.get('account_id');
  let accountId = 'all';
  if (rawAccount && rawAccount !== 'all') {
    const n = Number(latinNumber(rawAccount));
    if (!Number.isSafeInteger(n) || n < 1) fail('شناسه حساب معتبر نیست');
    accountId = n;
  }

  const startTs = tehranDayStartSeconds(fromJ);
  const endTs = tehranDayStartSeconds(addJalaliDays(toJ, 1));
  return {
    from: fromJ.formatted,
    to: toJ.formatted,
    fromJ,
    toJ,
    days,
    granularity: days <= 31 ? 'day' : 'month',
    start_ts: startTs,
    end_ts: endTs,
    event_id: eventId,
    account_id: accountId,
  };
}

export function parseAmountToman(raw, label = 'مبلغ') {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 1 || raw > MAX_AMOUNT_TOMAN) {
      fail(`${label} باید عدد صحیح مثبت به تومان تا ۱٬۰۰۰٬۰۰۰٬۰۰۰٬۰۰۰ باشد`);
    }
    return raw;
  }
  if (typeof raw !== 'string') fail(`${label} معتبر نیست`);
  const trimmed = raw.trim();
  if (!trimmed) fail(`${label} را وارد کنید`);
  if (/[+\-.\deE]/i.test(trimmed) && /[+\-.eE]|ریال|rial/i.test(trimmed)) {
    fail(`${label} باید عدد صحیح مثبت به تومان و بدون اعشار یا علامت باشد`);
  }
  const normalized = latinNumber(trimmed);
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,3}(?:٬\d{3})+)$/.test(normalized)) {
    fail(`${label} باید عدد صحیح مثبت به تومان باشد`);
  }
  const digitsOnly = normalized.replace(/[,٬]/g, '');
  if (digitsOnly.length > 13) fail(`${label} بیش از حد مجاز است`);
  const amount = Number(digitsOnly);
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > MAX_AMOUNT_TOMAN) {
    fail(`${label} باید بین ۱ تا ۱٬۰۰۰٬۰۰۰٬۰۰۰٬۰۰۰ تومان باشد`);
  }
  return amount;
}

function cleanText(raw, label, maxLen, required = false) {
  if (raw != null && typeof raw !== 'string') fail(`${label} معتبر نیست`);
  const trimmed = String(raw ?? '').trim();
  if (required && !trimmed) fail(`${label} الزامی است`);
  if (trimmed.length > maxLen) fail(`${label} نباید بیش از ${maxLen} نویسه باشد`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(trimmed)) fail(`${label} شامل نویسه غیرمجاز است`);
  return trimmed;
}

function positiveInt(raw, label) {
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1) fail(`${label} معتبر نیست`);
  return n;
}

function nonNegInt(raw, label) {
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0) fail(`${label} معتبر نیست`);
  return n;
}

function parseUuid(raw, label = 'شناسه درخواست') {
  if (typeof raw !== 'string' || !UUID_RE.test(raw.trim())) fail(`${label} باید UUID معتبر باشد`);
  return raw.trim().toLowerCase();
}

function parseManualDate(raw, nowSec) {
  const parsed = parseJalaliYmd(raw, 'تاریخ');
  const today = tehranTodayJalali(nowSec);
  if (parsed.key > today.key) fail('تاریخ تراکنش نمی‌تواند از فردا به بعد باشد');
  return { ...parsed, booked_at: tehranDayStartSeconds(parsed) };
}

export function normalizeSearch(value) {
  return latinNumber(String(value ?? ''))
    .replace(/ك/g, 'ک')
    .replace(/[يى]/g, 'ی')
    .replace(/ة/g, 'ه')
    .trim()
    .toLowerCase();
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, '\\$&');
}

function sqlNorm(expr) {
  const pairs = [
    ['ك', 'ک'], ['ي', 'ی'], ['ى', 'ی'], ['ة', 'ه'],
    ['۰', '0'], ['۱', '1'], ['۲', '2'], ['۳', '3'], ['۴', '4'],
    ['۵', '5'], ['۶', '6'], ['۷', '7'], ['۸', '8'], ['۹', '9'],
    ['٠', '0'], ['١', '1'], ['٢', '2'], ['٣', '3'], ['٤', '4'],
    ['٥', '5'], ['٦', '6'], ['٧', '7'], ['٨', '8'], ['٩', '9'],
  ];
  let out = `LOWER(COALESCE(${expr},''))`;
  for (const [from, to] of pairs) out = `REPLACE(${out},'${from}','${to}')`;
  return out;
}

function encodeCursor(payload) {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(token, expectedHash) {
  if (!token) return null;
  if (typeof token !== 'string' || token.length > 320 || !/^[A-Za-z0-9_-]+$/.test(token)) {
    fail('نشانگر صفحه‌بندی نامعتبر است');
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
  } catch {
    fail('نشانگر صفحه‌بندی نامعتبر است');
  }
  if (!parsed || typeof parsed !== 'object' || parsed.h !== expectedHash
    || !Number.isSafeInteger(parsed.b) || parsed.b < 0
    || typeof parsed.id !== 'string' || !parsed.id.length || parsed.id.length > 100) {
    fail('نشانگر صفحه‌بندی با فیلتر فعلی همخوانی ندارد');
  }
  return parsed;
}

function parseLimit(raw, defaultVal = 50, maxVal = 100) {
  if (raw == null || raw === '') return defaultVal;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1 || n > maxVal) fail(`تعداد ردیف صفحه باید بین ۱ تا ${maxVal} باشد`);
  return n;
}

function orderFilterParts(filters) {
  const clauses = [];
  const args = [];
  if (filters.event_id === 'none') {
    clauses.push('1=0');
  } else if (typeof filters.event_id === 'number') {
    clauses.push('o.event_id=?');
    args.push(filters.event_id);
  }
  if (typeof filters.account_id === 'number') {
    clauses.push('COALESCE(f.account_id,1)=?');
    args.push(filters.account_id);
  }
  return { sql: clauses.length ? ' AND ' + clauses.join(' AND ') : '', args };
}

function entryFilterParts(filters) {
  const clauses = [];
  const args = [];
  if (filters.event_id === 'none') {
    clauses.push('e.event_id IS NULL');
  } else if (typeof filters.event_id === 'number') {
    clauses.push('e.event_id=?');
    args.push(filters.event_id);
  }
  if (typeof filters.account_id === 'number') {
    clauses.push('(e.account_id=? OR e.to_account_id=?)');
    args.push(filters.account_id, filters.account_id);
  }
  return { sql: clauses.length ? ' AND ' + clauses.join(' AND ') : '', args };
}

// Builds the three mutually exclusive, index-friendly order branches covering all
// orders in finance_order_rows within [start_ts, end_ts).
function orderRowsCte(filters, { withDetails = false } = {}) {
  const ordF = orderFilterParts(filters);
  const extraCols = withDetails
    ? `,
      COALESCE(f.account_id,1) AS account_id,
      NULL AS to_account_id,
      o.event_id AS event_id,
      o.id AS order_id,
      COALESCE(f.reference,'') AS reference,
      COALESCE(f.note,'') AS note,
      o.created_at AS created_at,
      COALESCE(f.verified_by,o.reviewed_by) AS created_by,
      NULL AS reverses_id,
      NULL AS reversed_by_id,
      f.matched_at AS matched_at,
      f.verified_at AS verified_at,
      o.status AS order_status,
      'ticket_cash' AS category`
    : '';
  const selectCols = (bookedExpr, dateBasisExpr) => `
    SELECT
      'order:' || o.id AS row_id,
      'order_cash' AS kind,
      'order_cash' AS original_kind,
      ${bookedExpr} AS booked_at,
      ${dateBasisExpr} AS date_basis,
      COALESCE(f.actual_amount_toman, o.unit_price * CASE WHEN o.team_registration=1 THEN 1 ELSE o.quantity END) AS amount_toman,
      o.unit_price * CASE WHEN o.team_registration=1 THEN 1 ELSE o.quantity END AS expected_amount_toman,
      COALESCE(f.actual_amount_toman, o.unit_price * CASE WHEN o.team_registration=1 THEN 1 ELSE o.quantity END) AS inflow_delta,
      0 AS expense_delta,
      0 AS refund_delta,
      0 AS outflow_delta,
      CASE WHEN o.status='approved' THEN o.unit_price * CASE WHEN o.team_registration=1 THEN 1 ELSE o.quantity END ELSE 0 END AS ticket_sales_delta,
      CASE WHEN o.status='approved' THEN COALESCE(f.actual_amount_toman, o.unit_price * CASE WHEN o.team_registration=1 THEN 1 ELSE o.quantity END) ELSE 0 END AS ticket_cash_delta,
      CASE WHEN o.status<>'approved' AND f.verified_at IS NOT NULL THEN COALESCE(f.actual_amount_toman, o.unit_price * CASE WHEN o.team_registration=1 THEN 1 ELSE o.quantity END) ELSE 0 END AS unfulfilled_cash_delta,
      0 AS transfer_in_delta,
      0 AS transfer_out_delta${extraCols}`;

  const sql = `
    ${selectCols('o.reviewed_at', "'reviewed_at'")}
    FROM orders o
    LEFT JOIN finance_order_cash f ON f.order_id=o.id
    WHERE o.status='approved' AND o.unit_price>0
      AND f.received_at IS NULL AND f.verified_at IS NULL
      AND o.reviewed_at>=? AND o.reviewed_at<?
      ${ordF.sql}
    UNION ALL
    ${selectCols('o.created_at', "'estimated'")}
    FROM orders o
    LEFT JOIN finance_order_cash f ON f.order_id=o.id
    WHERE o.status='approved' AND o.unit_price>0
      AND f.received_at IS NULL AND f.verified_at IS NULL
      AND o.reviewed_at IS NULL
      AND o.created_at>=? AND o.created_at<?
      ${ordF.sql}
    UNION ALL
    ${selectCols('f.received_at', "'bank_date'")}
    FROM finance_order_cash f
    CROSS JOIN orders o ON o.id=f.order_id
    WHERE o.unit_price>0 AND (o.status='approved' OR f.verified_at IS NOT NULL)
      AND f.received_at>=? AND f.received_at<?
      ${ordF.sql}
    UNION ALL
    ${selectCols('f.verified_at', "'verified_at'")}
    FROM finance_order_cash f
    CROSS JOIN orders o ON o.id=f.order_id
    WHERE o.unit_price>0 AND (o.status='approved' OR f.verified_at IS NOT NULL)
      AND f.received_at IS NULL
      AND f.verified_at>=? AND f.verified_at<?
      ${ordF.sql}
  `;
  const args = [
    filters.start_ts, filters.end_ts, ...ordF.args,
    filters.start_ts, filters.end_ts, ...ordF.args,
    filters.start_ts, filters.end_ts, ...ordF.args,
    filters.start_ts, filters.end_ts, ...ordF.args,
  ];
  return { sql, args };
}

function entryRowsCte(filters, { withDetails = false } = {}) {
  const entF = entryFilterParts(filters);
  const aid = typeof filters.account_id === 'number' ? filters.account_id : null;
  const effKind = "COALESCE(orig.kind,e.kind)";
  const sign = "CASE WHEN e.kind='reversal' THEN -1 ELSE 1 END";
  const transferIn = aid == null ? '0' : `CASE WHEN ${effKind}='transfer' AND e.to_account_id=? THEN ${sign}*e.amount_toman ELSE 0 END`;
  const transferOut = aid == null ? '0' : `CASE WHEN ${effKind}='transfer' AND e.account_id=? THEN ${sign}*e.amount_toman ELSE 0 END`;
  const extraCols = withDetails
    ? `,
      e.account_id AS account_id,
      e.to_account_id AS to_account_id,
      e.event_id AS event_id,
      e.order_id AS order_id,
      e.reference AS reference,
      e.note AS note,
      e.created_at AS created_at,
      e.created_by AS created_by,
      e.reverses_id AS reverses_id,
      (SELECT r.id FROM finance_entries r WHERE r.reverses_id=e.id LIMIT 1) AS reversed_by_id,
      NULL AS matched_at,
      NULL AS verified_at,
      NULL AS order_status,
      e.category AS category`
    : '';
  const sql = `
    SELECT
      e.id AS row_id,
      e.kind AS kind,
      ${effKind} AS original_kind,
      e.booked_at AS booked_at,
      'manual' AS date_basis,
      e.amount_toman AS amount_toman,
      NULL AS expected_amount_toman,
      CASE WHEN ${effKind}='income' THEN ${sign}*e.amount_toman ELSE 0 END AS inflow_delta,
      CASE WHEN ${effKind}='expense' THEN ${sign}*e.amount_toman ELSE 0 END AS expense_delta,
      CASE WHEN ${effKind}='refund' THEN ${sign}*e.amount_toman ELSE 0 END AS refund_delta,
      CASE WHEN ${effKind} IN ('expense','refund') THEN ${sign}*e.amount_toman ELSE 0 END AS outflow_delta,
      0 AS ticket_sales_delta,
      0 AS ticket_cash_delta,
      0 AS unfulfilled_cash_delta,
      ${transferIn} AS transfer_in_delta,
      ${transferOut} AS transfer_out_delta${extraCols}
    FROM finance_entries e
    LEFT JOIN finance_entries orig ON orig.id=e.reverses_id
    WHERE e.booked_at>=? AND e.booked_at<?
      ${entF.sql}
  `;
  const args = [
    ...(aid == null ? [] : [aid, aid]),
    filters.start_ts, filters.end_ts, ...entF.args,
  ];
  return { sql, args };
}

function ledgerStatus(row) {
  if (row.kind === 'order_cash') {
    if (row.order_status !== 'approved' && row.verified_at != null) return 'unfulfilled';
    if (row.matched_at != null) return 'matched';
    if (Number(row.account_id) === 1) return 'unassigned';
    return 'unmatched';
  }
  if (row.kind === 'reversal') return 'reversal';
  if (row.reversed_by_id) return 'reversed';
  return 'recorded';
}

function formatLedgerRow(row, accountIdFilter = 'all') {
  const inflow = BigInt(row.inflow_delta);
  const outflow = BigInt(row.outflow_delta);
  const tIn = BigInt(row.transfer_in_delta || 0);
  const tOut = BigInt(row.transfer_out_delta || 0);
  const signedCash = typeof accountIdFilter === 'number'
    ? inflow - outflow + tIn - tOut
    : inflow - outflow;
  return {
    row_id: row.row_id,
    kind: row.kind,
    original_kind: row.original_kind,
    account_id: row.account_id,
    account_name: row.account_name || '',
    to_account_id: row.to_account_id,
    to_account_name: row.to_account_name || null,
    event_id: row.event_id,
    event_name: row.event_name || null,
    order_id: row.order_id,
    booked_at: row.booked_at,
    date_basis: row.date_basis,
    amount_toman: String(row.amount_toman),
    expected_amount_toman: row.expected_amount_toman == null ? null : String(row.expected_amount_toman),
    inflow_delta_toman: inflow.toString(),
    outflow_delta_toman: outflow.toString(),
    signed_cash_toman: signedCash.toString(),
    status: ledgerStatus(row),
    order_status: row.order_status || null,
    category: row.category,
    reference: row.reference || '',
    note: row.note || '',
    created_at: row.created_at,
    created_by: row.created_by,
    reverses_id: row.reverses_id || null,
    reversed_by_id: row.reversed_by_id || null,
    matched_at: row.matched_at ?? null,
    verified_at: row.verified_at ?? null,
  };
}

function eventDisplayStatus(event, nowSec) {
  if (event.outcome === 'held' || event.outcome === 'cancelled') return event.outcome;
  const refTime = event.ends_at || event.starts_at;
  if (!refTime) return 'undated';
  const ms = Date.parse(refTime);
  if (!Number.isFinite(ms)) return 'undated';
  return Math.floor(ms / 1000) < nowSec ? 'past_unrecorded' : 'upcoming';
}

export class FinanceStore {
  constructor(db, nowFn = currentEpochSeconds) {
    this.db = db;
    this.now = nowFn;
  }

  stmt(sql, ...args) { return this.db.prepare(sql).bind(...args); }
  async one(sql, ...args) { return this.stmt(sql, ...args).first(); }
  async all(sql, ...args) { return (await this.stmt(sql, ...args).all()).results || []; }

  async findDuplicateReferences({ accountId, bookedAt, reference, excludeRowId = null }) {
    const normRef = normalizeSearch(reference);
    if (!normRef || !Number.isSafeInteger(bookedAt)) return [];
    const targetDay = epochToJalaliLatin(bookedAt);
    const dayObj = parseJalaliYmd(targetDay);
    const dayStart = tehranDayStartSeconds(dayObj);
    const dayEnd = tehranDayStartSeconds(addJalaliDays(dayObj, 1));

    const orderMatches = await this.all(`
      SELECT 'order:' || o.id AS row_id, 'order_cash' AS kind, o.id AS order_id,
        COALESCE(f.received_at,f.verified_at,o.reviewed_at,o.created_at) AS booked_at,
        COALESCE(f.actual_amount_toman, o.unit_price * CASE WHEN o.team_registration=1 THEN 1 ELSE o.quantity END) AS amount_toman,
        f.reference, f.note
      FROM finance_order_cash f
      JOIN orders o ON o.id=f.order_id
      WHERE f.account_id=?
        AND COALESCE(f.received_at,f.verified_at,o.reviewed_at,o.created_at)>=?
        AND COALESCE(f.received_at,f.verified_at,o.reviewed_at,o.created_at)<?
        AND ${sqlNorm('f.reference')}=?
    `, accountId, dayStart, dayEnd, normRef);

    const entryMatches = await this.all(`
      SELECT e.id AS row_id, e.kind, NULL AS order_id, e.booked_at,
        e.amount_toman, e.reference, e.note
      FROM finance_entries e
      WHERE e.account_id=?
        AND e.kind<>'reversal'
        AND NOT EXISTS(SELECT 1 FROM finance_entries r WHERE r.reverses_id=e.id)
        AND e.booked_at>=? AND e.booked_at<?
        AND ${sqlNorm('e.reference')}=?
    `, accountId, dayStart, dayEnd, normRef);

    return [...orderMatches, ...entryMatches]
      .filter(r => r.row_id !== excludeRowId)
      .map(r => ({ ...r, amount_toman: String(r.amount_toman) }));
  }

  async summary(searchParams) {
    const nowSec = this.now();
    const filters = parseReportFilters(searchParams, nowSec);
    const buckets = buildTrendBuckets(filters.fromJ, filters.toJ, filters.days);
    const ord = orderRowsCte(filters);
    const ent = entryRowsCte(filters);
    const ledgerCte = `WITH ledger AS (${ord.sql} UNION ALL ${ent.sql})`;
    const ledgerArgs = [...ord.args, ...ent.args];

    const heldEventClause = filters.event_id === 'none'
      ? '1=0'
      : typeof filters.event_id === 'number'
        ? 'e.id=?'
        : '1=1';
    const heldEventArgs = typeof filters.event_id === 'number' ? [filters.event_id] : [];

    const unassignedAccountClause = filters.account_id === 'all' || filters.account_id === 1
      ? 'COALESCE(f.account_id,1)=1'
      : '1=0';

    const totalsSql = `
      ${ledgerCte}
      SELECT
        CAST(COALESCE(SUM(ticket_sales_delta),0) AS TEXT) AS ticket_sales_toman,
        CAST(COALESCE(SUM(ticket_cash_delta),0) AS TEXT) AS ticket_cash_toman,
        CAST(COALESCE(SUM(inflow_delta),0) AS TEXT) AS inflow_toman,
        CAST(COALESCE(SUM(expense_delta),0) AS TEXT) AS expense_toman,
        CAST(COALESCE(SUM(refund_delta),0) AS TEXT) AS refund_toman,
        CAST(COALESCE(SUM(outflow_delta),0) AS TEXT) AS outflow_toman,
        CAST(COALESCE(SUM(unfulfilled_cash_delta),0) AS TEXT) AS unfulfilled_cash_toman,
        CAST(COALESCE(SUM(transfer_in_delta),0) AS TEXT) AS transfer_in_toman,
        CAST(COALESCE(SUM(transfer_out_delta),0) AS TEXT) AS transfer_out_toman,
        (SELECT COUNT(*) FROM finance_event_outcomes fo
          JOIN events e ON e.id=fo.event_id
          WHERE fo.outcome='held' AND ${heldEventClause}
            AND NULLIF(COALESCE(NULLIF(e.ends_at,''),NULLIF(e.starts_at,'')),'') IS NOT NULL
            AND unixepoch(COALESCE(NULLIF(e.ends_at,''),NULLIF(e.starts_at,'')))>=?
            AND unixepoch(COALESCE(NULLIF(e.ends_at,''),NULLIF(e.starts_at,'')))<?) AS held_events_count,
        (SELECT COUNT(*) FROM orders
          WHERE status='pending' AND expires_at>? AND unit_price>0 AND COALESCE(receipt_file_id,'')<>'') AS pending_receipts_count,
        (SELECT COUNT(*) FROM orders o JOIN finance_order_cash f ON f.order_id=o.id
          WHERE o.unit_price>0 AND o.status<>'approved' AND f.verified_at IS NOT NULL
            AND COALESCE(f.received_at,f.verified_at)>=? AND COALESCE(f.received_at,f.verified_at)<?
            ${orderFilterParts(filters).sql}) AS unfulfilled_count,
        (SELECT COUNT(*) FROM orders o LEFT JOIN finance_order_cash f ON f.order_id=o.id
          WHERE o.unit_price>0 AND (o.status='approved' OR f.verified_at IS NOT NULL)
            AND ${unassignedAccountClause}
            AND COALESCE(f.received_at,f.verified_at,o.reviewed_at,o.created_at)>=?
            AND COALESCE(f.received_at,f.verified_at,o.reviewed_at,o.created_at)<?
            ${filters.event_id === 'none' ? 'AND 1=0' : typeof filters.event_id === 'number' ? 'AND o.event_id=?' : ''}) AS unassigned_count,
        (SELECT COUNT(*) FROM orders o JOIN finance_order_cash f ON f.order_id=o.id
          WHERE o.unit_price>0 AND (o.status='approved' OR f.verified_at IS NOT NULL)
            AND f.actual_amount_toman IS NOT NULL
            AND f.actual_amount_toman <> (o.unit_price * CASE WHEN o.team_registration=1 THEN 1 ELSE o.quantity END)
            AND COALESCE(f.received_at,f.verified_at,o.reviewed_at,o.created_at)>=?
            AND COALESCE(f.received_at,f.verified_at,o.reviewed_at,o.created_at)<?
            ${orderFilterParts(filters).sql}) AS amount_mismatch_count
      FROM ledger
    `;
    const ordF = orderFilterParts(filters);
    const totalsArgs = [
      ...ledgerArgs,
      ...heldEventArgs, filters.start_ts, filters.end_ts,
      nowSec,
      filters.start_ts, filters.end_ts, ...ordF.args,
      filters.start_ts, filters.end_ts, ...(typeof filters.event_id === 'number' ? [filters.event_id] : []),
      filters.start_ts, filters.end_ts, ...ordF.args,
    ];

    const bucketJson = JSON.stringify(buckets.map(b => ({ idx: b.idx, start: b.start_ts, end: b.end_ts })));
    const trendSql = `
      ${ledgerCte},
      buckets AS (
        SELECT
          CAST(json_extract(value,'$.idx') AS INTEGER) AS idx,
          CAST(json_extract(value,'$.start') AS INTEGER) AS start_ts,
          CAST(json_extract(value,'$.end') AS INTEGER) AS end_ts
        FROM json_each(?)
      )
      SELECT
        b.idx,
        CAST(COALESCE(SUM(l.inflow_delta),0) AS TEXT) AS inflow_toman,
        CAST(COALESCE(SUM(l.expense_delta),0) AS TEXT) AS expense_toman,
        CAST(COALESCE(SUM(l.refund_delta),0) AS TEXT) AS refund_toman,
        CAST(COALESCE(SUM(l.outflow_delta),0) AS TEXT) AS outflow_toman
      FROM buckets b
      LEFT JOIN ledger l ON l.booked_at>=b.start_ts AND l.booked_at<b.end_ts
      GROUP BY b.idx
      ORDER BY b.idx
    `;
    const trendArgs = [...ledgerArgs, bucketJson];

    const eventsPreviewSql = `
      ${ledgerCte},
      by_event AS (
        SELECT
          event_id,
          CAST(COALESCE(SUM(ticket_cash_delta + inflow_delta),0) AS TEXT) AS inflow_toman,
          CAST(COALESCE(SUM(outflow_delta),0) AS TEXT) AS outflow_toman
        FROM (
          SELECT o.event_id AS event_id,
            COALESCE(f.actual_amount_toman, o.unit_price * CASE WHEN o.team_registration=1 THEN 1 ELSE o.quantity END) AS ticket_cash_delta,
            0 AS inflow_delta, 0 AS outflow_delta
          FROM orders o LEFT JOIN finance_order_cash f ON f.order_id=o.id
          WHERE o.unit_price>0 AND (o.status='approved' OR f.verified_at IS NOT NULL)
            AND COALESCE(f.received_at,f.verified_at,o.reviewed_at,o.created_at)>=?
            AND COALESCE(f.received_at,f.verified_at,o.reviewed_at,o.created_at)<?
            ${ordF.sql}
          UNION ALL
          SELECT e.event_id AS event_id,
            0 AS ticket_cash_delta,
            CASE WHEN COALESCE(orig.kind,e.kind)='income' THEN (CASE WHEN e.kind='reversal' THEN -1 ELSE 1 END)*e.amount_toman ELSE 0 END AS inflow_delta,
            CASE WHEN COALESCE(orig.kind,e.kind) IN ('expense','refund') THEN (CASE WHEN e.kind='reversal' THEN -1 ELSE 1 END)*e.amount_toman ELSE 0 END AS outflow_delta
          FROM finance_entries e LEFT JOIN finance_entries orig ON orig.id=e.reverses_id
          WHERE e.booked_at>=? AND e.booked_at<?
            ${entryFilterParts(filters).sql}
        )
        GROUP BY event_id
      )
      SELECT be.event_id, COALESCE(ev.name,'بدون رویداد') AS event_name,
        ev.starts_at, ev.ends_at, ev.archived, fo.outcome,
        be.inflow_toman, be.outflow_toman
      FROM by_event be
      LEFT JOIN events ev ON ev.id=be.event_id
      LEFT JOIN finance_event_outcomes fo ON fo.event_id=be.event_id
      ORDER BY (be.event_id IS NULL) ASC, ev.id DESC
      LIMIT 6
    `;
    const entF = entryFilterParts(filters);
    const eventsPreviewArgs = [
      ...ledgerArgs,
      filters.start_ts, filters.end_ts, ...ordF.args,
      filters.start_ts, filters.end_ts, ...entF.args,
    ];

    const [totalsRes, trendRes, eventsRes] = await this.db.batch([
      this.stmt(totalsSql, ...totalsArgs),
      this.stmt(trendSql, ...trendArgs),
      this.stmt(eventsPreviewSql, ...eventsPreviewArgs),
    ]);

    const t = totalsRes.results[0];
    const inflow = BigInt(t.inflow_toman);
    const outflow = BigInt(t.outflow_toman);
    const net = inflow - outflow;
    const transferIn = BigInt(t.transfer_in_toman);
    const transferOut = BigInt(t.transfer_out_toman);
    const accountChange = typeof filters.account_id === 'number'
      ? (net + transferIn - transferOut).toString()
      : null;

    const trendMap = new Map(trendRes.results.map(r => [Number(r.idx), r]));
    const trend = buckets.map(b => {
      const r = trendMap.get(b.idx) || { inflow_toman: '0', expense_toman: '0', refund_toman: '0', outflow_toman: '0' };
      const bNet = (BigInt(r.inflow_toman) - BigInt(r.outflow_toman)).toString();
      return {
        from: b.from,
        to: b.to,
        inflow_toman: r.inflow_toman,
        expense_toman: r.expense_toman,
        refund_toman: r.refund_toman,
        outflow_toman: r.outflow_toman,
        net_toman: bNet,
      };
    });

    return {
      range: {
        from: filters.from,
        to: filters.to,
        days: filters.days,
        granularity: filters.granularity,
      },
      filters: {
        event_id: filters.event_id,
        account_id: filters.account_id,
      },
      totals: {
        ticket_sales_toman: t.ticket_sales_toman,
        ticket_cash_toman: t.ticket_cash_toman,
        inflow_toman: t.inflow_toman,
        expense_toman: t.expense_toman,
        refund_toman: t.refund_toman,
        outflow_toman: t.outflow_toman,
        net_toman: net.toString(),
        unfulfilled_cash_toman: t.unfulfilled_cash_toman,
        held_events_count: Number(t.held_events_count),
        transfer_in_toman: t.transfer_in_toman,
        transfer_out_toman: t.transfer_out_toman,
        account_change_toman: accountChange,
      },
      trend,
      follow_up_counts: {
        pending_receipts: Number(t.pending_receipts_count),
        unfulfilled: Number(t.unfulfilled_count),
        unassigned: Number(t.unassigned_count),
        amount_mismatch: Number(t.amount_mismatch_count),
      },
      events_preview: eventsRes.results.map(ev => ({
        ...ev,
        display_status: ev.event_id ? eventDisplayStatus(ev, nowSec) : null,
        net_toman: (BigInt(ev.inflow_toman) - BigInt(ev.outflow_toman)).toString(),
      })),
    };
  }

  buildLedgerQuery(searchParams, { limit = 50, useCursor = true } = {}) {
    const nowSec = this.now();
    const filters = parseReportFilters(searchParams, nowSec);
    const kind = searchParams.get('kind') || 'all';
    if (!LEDGER_KINDS.includes(kind)) fail('نوع تراکنش معتبر نیست');
    const rawQ = searchParams.get('q') || '';
    if (rawQ.length > 100) fail('عبارت جست‌وجو بیش از حد طولانی است');
    const normQ = normalizeSearch(rawQ);
    const filterHash = `${filters.from}|${filters.to}|${filters.event_id}|${filters.account_id}|${kind}|${normQ}`;
    const cursor = useCursor ? decodeCursor(searchParams.get('cursor'), filterHash) : null;

    const ord = orderRowsCte(filters, { withDetails: true });
    const ent = entryRowsCte(filters, { withDetails: true });

    const whereClauses = [];
    const whereArgs = [];
    if (kind !== 'all') {
      whereClauses.push('l.kind=?');
      whereArgs.push(kind);
    }
    if (normQ) {
      const pat = `%${escapeLike(normQ)}%`;
      whereClauses.push(`(${sqlNorm('l.row_id')} LIKE ? ESCAPE '\\' OR ${sqlNorm('l.order_id')} LIKE ? ESCAPE '\\' OR ${sqlNorm('l.reference')} LIKE ? ESCAPE '\\' OR ${sqlNorm('l.note')} LIKE ? ESCAPE '\\')`);
      whereArgs.push(pat, pat, pat, pat);
    }
    if (cursor) {
      whereClauses.push('(l.booked_at < ? OR (l.booked_at = ? AND l.row_id < ?))');
      whereArgs.push(cursor.b, cursor.b, cursor.id);
    }
    const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const sql = `
      WITH ledger AS (${ord.sql} UNION ALL ${ent.sql})
      SELECT l.*,
        a1.name AS account_name,
        a2.name AS to_account_name,
        ev.name AS event_name
      FROM ledger l
      LEFT JOIN finance_accounts a1 ON a1.id=l.account_id
      LEFT JOIN finance_accounts a2 ON a2.id=l.to_account_id
      LEFT JOIN events ev ON ev.id=l.event_id
      ${whereSql}
      ORDER BY l.booked_at DESC, l.row_id DESC
      LIMIT ?
    `;
    const args = [...ord.args, ...ent.args, ...whereArgs, limit + 1];
    return { sql, args, filters, filterHash };
  }

  async listEntries(searchParams) {
    const limit = parseLimit(searchParams.get('limit'), 50, 100);
    const { sql, args, filters, filterHash } = this.buildLedgerQuery(searchParams, { limit, useCursor: true });
    const rows = await this.all(sql, ...args);
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const items = pageRows.map(r => formatLedgerRow(r, filters.account_id));
    const last = pageRows.at(-1);
    const next_cursor = hasMore && last ? encodeCursor({ b: last.booked_at, id: last.row_id, h: filterHash }) : null;
    return { items, next_cursor };
  }

  async exportCsvRows(searchParams) {
    const { sql, args, filters } = this.buildLedgerQuery(searchParams, { limit: MAX_CSV_ROWS, useCursor: false });
    const rows = await this.all(sql, ...args);
    if (rows.length > MAX_CSV_ROWS) {
      fail('تعداد ردیف‌ها بیش از ۱۰٬۰۰۰ است؛ بازه گزارش را کوچک‌تر کنید', 413);
    }
    return {
      filters,
      rows: rows.map(raw => {
        const row = formatLedgerRow(raw, filters.account_id);
        return {
          row_id: row.row_id,
          local_date: epochToJalaliLatin(row.booked_at),
          date_basis: row.date_basis,
          kind: row.kind,
          category: row.category,
          event_id: row.event_id ?? '',
          event_name: row.event_name || (row.event_id == null ? 'بدون رویداد' : ''),
          order_id: row.order_id || '',
          account: row.account_name,
          transfer_to: row.to_account_name || '',
          inflow_toman: row.inflow_delta_toman,
          outflow_toman: row.outflow_delta_toman,
          signed_cash_toman: row.signed_cash_toman,
          reconciliation_status: row.status,
          reference: row.reference,
          note: row.note,
        };
      }),
    };
  }

  async getEntry(id) {
    const entryId = parseUuid(id, 'شناسه ردیف مالی');
    const row = await this.one(`
      SELECT e.*,
        COALESCE(orig.kind,e.kind) AS original_kind,
        a1.name AS account_name, a2.name AS to_account_name, ev.name AS event_name,
        (SELECT r.id FROM finance_entries r WHERE r.reverses_id=e.id LIMIT 1) AS reversed_by_id
      FROM finance_entries e
      LEFT JOIN finance_entries orig ON orig.id=e.reverses_id
      LEFT JOIN finance_accounts a1 ON a1.id=e.account_id
      LEFT JOIN finance_accounts a2 ON a2.id=e.to_account_id
      LEFT JOIN events ev ON ev.id=e.event_id
      WHERE e.id=?
    `, entryId);
    if (!row) fail('ردیف مالی پیدا نشد', 404);

    const effKind = row.original_kind;
    const sign = row.kind === 'reversal' ? -1n : 1n;
    const amt = BigInt(row.amount_toman);
    const inflow = effKind === 'income' ? (sign * amt).toString() : '0';
    const outflow = (effKind === 'expense' || effKind === 'refund') ? (sign * amt).toString() : '0';

    const [reversedEntry, reversalEntry, duplicates, audit] = await Promise.all([
      row.reverses_id
        ? this.one('SELECT id,kind,amount_toman,booked_at,note,created_at FROM finance_entries WHERE id=?', row.reverses_id)
        : Promise.resolve(null),
      row.reversed_by_id
        ? this.one('SELECT id,kind,amount_toman,booked_at,note,created_at FROM finance_entries WHERE id=?', row.reversed_by_id)
        : Promise.resolve(null),
      row.kind !== 'reversal' && !row.reversed_by_id
        ? this.findDuplicateReferences({ accountId: row.account_id, bookedAt: row.booked_at, reference: row.reference, excludeRowId: row.id })
        : Promise.resolve([]),
      this.all('SELECT id,actor_id,action,target_id,before_json,after_json,created_at FROM finance_audit WHERE target_id=? ORDER BY id DESC LIMIT 20', entryId),
    ]);

    return {
      entry: {
        row_id: row.id,
        id: row.id,
        kind: row.kind,
        original_kind: row.original_kind,
        amount_toman: String(row.amount_toman),
        inflow_delta_toman: inflow,
        outflow_delta_toman: outflow,
        account_id: row.account_id,
        account_name: row.account_name,
        to_account_id: row.to_account_id,
        to_account_name: row.to_account_name || null,
        event_id: row.event_id,
        event_name: row.event_name || null,
        order_id: row.order_id || null,
        category: row.category,
        booked_at: row.booked_at,
        local_date: epochToJalaliLatin(row.booked_at),
        reference: row.reference,
        note: row.note,
        status: row.kind === 'reversal' ? 'reversal' : row.reversed_by_id ? 'reversed' : 'recorded',
        reverses_id: row.reverses_id || null,
        reversed_by_id: row.reversed_by_id || null,
        created_at: row.created_at,
        created_by: row.created_by,
        can_reverse: row.kind !== 'reversal' && !row.reversed_by_id,
      },
      reversed_entry: reversedEntry ? { ...reversedEntry, amount_toman: String(reversedEntry.amount_toman) } : null,
      reversal_entry: reversalEntry ? { ...reversalEntry, amount_toman: String(reversalEntry.amount_toman) } : null,
      duplicate_references: duplicates,
      audit,
    };
  }

  async getOrderDetail(rawOrderId) {
    if (typeof rawOrderId !== 'string' || !ORDER_ID_RE.test(rawOrderId)) fail('شناسه سفارش معتبر نیست');
    const row = await this.one(`
      SELECT o.id, o.event_id, o.quantity, o.unit_price, o.pricing_group, o.fum_student_entrance_year, o.status,
        o.expires_at, o.reviewed_by, o.reviewed_at, o.created_at, o.team_registration,
        (COALESCE(o.receipt_file_id,'') <> '') AS has_receipt,
        e.name AS event_name, e.archived AS event_archived,
        tr.name AS team_name,
        COALESCE(NULLIF(u.full_name,''),trim(u.first_name || ' ' || u.last_name)) AS participant_name,
        f.account_id AS cash_account_id, f.received_at, f.actual_amount_toman,
        f.reference, f.note, f.verified_at, f.verified_by, f.matched_at, f.matched_by,
        f.revision, f.updated_at AS cash_updated_at, f.updated_by AS cash_updated_by,
        COALESCE(a.name, 'حساب مشخص نشده') AS account_name
      FROM orders o
      JOIN events e ON e.id=o.event_id
      JOIN users u ON u.id=o.user_id
      LEFT JOIN team_registrations tr ON tr.order_id=o.id
      LEFT JOIN finance_order_cash f ON f.order_id=o.id
      LEFT JOIN finance_accounts a ON a.id=COALESCE(f.account_id, 1)
      WHERE o.id=?
    `, rawOrderId);
    if (!row) fail('سفارش پیدا نشد', 404);

    const expected = BigInt(row.unit_price) * BigInt(row.team_registration ? 1 : row.quantity);
    const inLedger = row.unit_price > 0 && (row.status === 'approved' || row.verified_at != null);
    const actualOrExpected = inLedger
      ? (row.actual_amount_toman != null ? BigInt(row.actual_amount_toman) : expected)
      : 0n;
    const bookedAt = inLedger
      ? (row.received_at ?? row.verified_at ?? row.reviewed_at ?? row.created_at)
      : null;
    const dateBasis = !inLedger ? null
      : row.received_at != null ? 'bank_date'
        : row.verified_at != null ? 'verified_at'
          : row.reviewed_at != null ? 'reviewed_at'
            : 'estimated';

    const [refundRows, audit, duplicates] = await Promise.all([
      this.all(`
        SELECT e.id, e.kind, e.amount_toman, e.account_id, a.name AS account_name,
          e.booked_at, e.reference, e.note, e.reverses_id, e.created_at, e.created_by,
          (SELECT r.id FROM finance_entries r WHERE r.reverses_id=e.id LIMIT 1) AS reversed_by_id
        FROM finance_entries e
        LEFT JOIN finance_accounts a ON a.id=e.account_id
        WHERE e.order_id=?
        ORDER BY e.created_at DESC, e.id DESC
      `, rawOrderId),
      this.all('SELECT id,actor_id,action,target_id,before_json,after_json,created_at FROM finance_audit WHERE target_id=? ORDER BY id DESC LIMIT 20', rawOrderId),
      inLedger && row.reference
        ? this.findDuplicateReferences({
          accountId: row.cash_account_id ?? 1,
          bookedAt,
          reference: row.reference,
          excludeRowId: `order:${row.id}`,
        })
        : Promise.resolve([]),
    ]);

    let refunded = 0n;
    for (const r of refundRows) {
      if (r.kind === 'refund' && !r.reversed_by_id) refunded += BigInt(r.amount_toman);
    }
    const refundable = inLedger && actualOrExpected > refunded ? actualOrExpected - refunded : 0n;
    const accountId = row.cash_account_id ?? 1;

    return {
      order_id: row.id,
      row_id: `order:${row.id}`,
      event_id: row.event_id,
      event_name: row.event_name,
      event_archived: Boolean(row.event_archived),
      participant_name: row.participant_name || '',
      team_registration: Boolean(row.team_registration),
      team_name: row.team_name || null,
      status: row.status,
      pricing_group: row.pricing_group,
      fum_student_entrance_year: row.fum_student_entrance_year,
      unit_price: String(row.unit_price),
      quantity: Number(row.quantity),
      paid_units: row.team_registration ? 1 : Number(row.quantity),
      expected_amount_toman: expected.toString(),
      amount_toman: inLedger ? actualOrExpected.toString() : null,
      amount_basis: !inLedger ? 'none' : row.actual_amount_toman != null ? 'actual' : 'expected',
      actual_amount_toman: row.actual_amount_toman == null ? null : String(row.actual_amount_toman),
      booked_at: bookedAt,
      local_date: bookedAt != null ? epochToJalaliLatin(bookedAt) : null,
      date_basis: dateBasis,
      account_id: accountId,
      account_name: row.account_name,
      received_at: row.received_at ?? null,
      received_date: row.received_at != null ? epochToJalaliLatin(row.received_at) : null,
      reference: row.reference || '',
      note: row.note || '',
      verified_at: row.verified_at ?? null,
      verified_by: row.verified_by ?? null,
      matched_at: row.matched_at ?? null,
      matched_by: row.matched_by ?? null,
      reconciliation_status: !inLedger ? 'not_in_ledger'
        : row.status !== 'approved' ? 'unfulfilled'
          : row.matched_at != null ? 'matched'
            : accountId === 1 ? 'unassigned' : 'unmatched',
      revision: row.revision ?? 0,
      has_receipt: Boolean(row.has_receipt),
      expires_at: row.expires_at ?? null,
      created_at: row.created_at,
      reviewed_at: row.reviewed_at ?? null,
      reviewed_by: row.reviewed_by ?? null,
      refunded_toman: refunded.toString(),
      refundable_toman: refundable.toString(),
      refunds: refundRows.map(r => ({ ...r, amount_toman: String(r.amount_toman), local_date: epochToJalaliLatin(r.booked_at) })),
      duplicate_references: duplicates,
      audit,
      can_verify_without_ticket: row.unit_price > 0 && ['pending', 'expired', 'rejected', 'cancelled'].includes(row.status) && row.verified_at == null,
      can_match: inLedger,
      can_refund: inLedger && refundable > 0n,
      can_cancel_refunded: row.status === 'approved' && row.matched_at != null && row.actual_amount_toman != null &&
        refunded === actualOrExpected,
      can_approve_expired: row.unit_price > 0 && row.status === 'expired',
      can_review_pending: row.unit_price > 0 && row.status === 'pending' && Number(row.expires_at || 0) > this.now(),
    };
  }

  async cancelRefundedOrder(rawOrderId, actorId) {
    const orderId=String(rawOrderId);
    const nowSec=this.now();
    const [changed]=await this.db.batch([
      this.stmt(`UPDATE orders SET status='cancelled',updated_at=? WHERE id=? AND status='approved' AND unit_price>0
        AND NOT EXISTS(SELECT 1 FROM tickets WHERE order_id=orders.id AND checked_in_at IS NOT NULL)
        AND EXISTS(SELECT 1 FROM finance_order_cash f WHERE f.order_id=orders.id AND f.matched_at IS NOT NULL
          AND f.actual_amount_toman IS NOT NULL AND f.actual_amount_toman=COALESCE((
            SELECT SUM(r.amount_toman) FROM finance_entries r WHERE r.order_id=orders.id AND r.kind='refund'
              AND NOT EXISTS(SELECT 1 FROM finance_entries v WHERE v.reverses_id=r.id)),0))`,nowSec,orderId),
      this.stmt(`UPDATE finance_order_cash SET verified_at=COALESCE(verified_at,?),verified_by=COALESCE(verified_by,?),
        revision=revision+1,updated_at=?,updated_by=? WHERE order_id=? AND changes()>0`,nowSec,actorId,nowSec,actorId,orderId),
      this.stmt(`INSERT INTO finance_audit(actor_id,action,target_id,before_json,after_json,created_at)
        SELECT ?,'order.cancel_refunded',?,'{"status":"approved"}','{"status":"cancelled"}',? WHERE changes()>0`,actorId,orderId,nowSec),
    ]);
    if (!changed.meta.changes && !await this.one("SELECT 1 FROM finance_audit WHERE action='order.cancel_refunded' AND target_id=? LIMIT 1",orderId))
      fail('لغو فقط پس از تطبیق مالی، استرداد کامل و پیش از ثبت ورود ممکن است',409);
    return {cancelled:true,duplicate:!changed.meta.changes};
  }
  async updateOrderCash(rawOrderId, data, actorId) {
    if (typeof rawOrderId !== 'string' || !ORDER_ID_RE.test(rawOrderId)) fail('شناسه سفارش معتبر نیست');
    const nowSec = this.now();
    const mode = data?.mode;
    if (!['verify_without_ticket', 'match'].includes(mode)) fail('نوع عملیات مالی سفارش معتبر نیست');
    const expectedRevision = nonNegInt(data?.expected_revision, 'نسخه اطلاعات مالی');
    const existingOrder = await this.one('SELECT id,status,unit_price,quantity,team_registration FROM orders WHERE id=?', rawOrderId);
    if (!existingOrder) fail('سفارش پیدا نشد', 404);
    const existingCash = await this.one('SELECT * FROM finance_order_cash WHERE order_id=?', rawOrderId);
    const expectedAmount = BigInt(existingOrder.unit_price) * BigInt(existingOrder.team_registration ? 1 : existingOrder.quantity);

    if (mode === 'verify_without_ticket') {
      if (existingCash?.verified_at != null) fail('وصول این سفارش قبلاً ثبت شده است؛ از فرم تطبیق استفاده کنید', 409);
      if (existingCash != null) fail('برای این سفارش سابقه مالی ثبت شده است', 409);
      if (expectedRevision !== 0) fail('نسخه اطلاعات مالی تغییر کرده است', 409);
      if (existingOrder.unit_price <= 0 || !['pending', 'expired', 'rejected', 'cancelled'].includes(existingOrder.status)) {
        fail('ثبت واریز بدون بلیت فقط برای سفارش پولی تأییدنشده مجاز است', 409);
      }
      const accountId = positiveInt(data?.account_id, 'حساب مقصد');
      if (accountId === 1) fail('برای ثبت واریز باید حساب واقعی فعال انتخاب شود');
      const account = await this.one('SELECT id,active FROM finance_accounts WHERE id=?', accountId);
      if (!account || !account.active) fail('حساب انتخاب‌شده فعال نیست');
      const received = parseManualDate(data?.received_date, nowSec);
      const actualAmount = parseAmountToman(data?.actual_amount_toman, 'مبلغ واقعی واریز');
      const reference = cleanText(data?.reference, 'مرجع سند یا کد پیگیری', 120, true);
      const reason = cleanText(data?.reason, 'دلیل ثبت بدون بلیت', 240, true);
      const note = cleanText(data?.note, 'توضیحات', 500, false);

      const afterSnapshot = {
        account_id: accountId,
        received_at: received.booked_at,
        actual_amount_toman: actualAmount,
        reference,
        note,
        reason,
        verified_at: nowSec,
        matched_at: nowSec,
      };
      try {
        const [inserted] = await this.db.batch([
          this.stmt(`
            INSERT INTO finance_order_cash(
              order_id, account_id, received_at, actual_amount_toman, reference, note,
              verified_at, verified_by, matched_at, matched_by, revision, updated_at, updated_by
            )
            SELECT o.id, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?
            FROM orders o
            JOIN finance_accounts a ON a.id=? AND a.active=1 AND a.id<>1
            WHERE o.id=? AND o.unit_price>0 AND o.status IN ('pending','expired','rejected','cancelled')
              AND NOT EXISTS(SELECT 1 FROM finance_order_cash c WHERE c.order_id=o.id)
          `, accountId, received.booked_at, actualAmount, reference, note, nowSec, actorId, nowSec, actorId, nowSec, actorId, accountId, rawOrderId),
          this.stmt(`
            INSERT INTO finance_audit(actor_id, action, target_id, before_json, after_json, created_at)
            SELECT ?, 'order.verify_without_ticket', ?, NULL, ?, ? WHERE changes()>0
          `, actorId, rawOrderId, JSON.stringify(afterSnapshot), nowSec),
        ]);
        if (Number(inserted?.meta?.changes) !== 1) {
          fail('وضعیت سفارش یا اطلاعات مالی تغییر کرده است', 409);
        }
      } catch (error) {
        if (String(error?.message || '').includes('UNIQUE') || String(error?.message || '').includes('PRIMARY KEY')) {
          fail('وصول این سفارش قبلاً ثبت شده است', 409);
        }
        throw error;
      }
      return this.getOrderDetail(rawOrderId);
    }

    // mode === 'match'
    if (existingOrder.unit_price <= 0 || (existingOrder.status !== 'approved' && existingCash?.verified_at == null)) {
      fail('تطبیق مالی فقط برای سفارش تأییدشده یا دارای وصول ثبت‌شده مجاز است', 409);
    }
    const currentRevision = existingCash?.revision ?? 0;
    if (expectedRevision !== currentRevision) {
      fail('اطلاعات مالی این سفارش هم‌زمان تغییر کرده است؛ صفحه را به‌روز کنید', 409);
    }
    const matched = data?.matched !== false;
    if (!matched && !existingCash) fail('برای حذف تطبیق باید سابقه تطبیق وجود داشته باشد', 409);

    const beforeSnapshot = existingCash ? {
      account_id: existingCash.account_id,
      received_at: existingCash.received_at,
      actual_amount_toman: existingCash.actual_amount_toman,
      reference: existingCash.reference,
      note: existingCash.note,
      matched_at: existingCash.matched_at,
      revision: existingCash.revision,
    } : null;

    if (!matched) {
      const reason = cleanText(data?.reason, 'دلیل لغو تطبیق', 240, true);
      const afterSnapshot = { ...beforeSnapshot, matched_at: null, reason, revision: currentRevision + 1 };
      const [updated] = await this.db.batch([
        this.stmt(`
          UPDATE finance_order_cash
          SET matched_at=NULL, matched_by=NULL, revision=revision+1, updated_at=?, updated_by=?
          WHERE order_id=? AND revision=?
        `, nowSec, actorId, rawOrderId, expectedRevision),
        this.stmt(`
          INSERT INTO finance_audit(actor_id, action, target_id, before_json, after_json, created_at)
          SELECT ?, 'order.match', ?, ?, ?, ? WHERE changes()>0
        `, actorId, rawOrderId, JSON.stringify(beforeSnapshot), JSON.stringify(afterSnapshot), nowSec),
      ]);
      if (Number(updated?.meta?.changes) !== 1) fail('اطلاعات مالی سفارش تغییر کرده است', 409);
      return this.getOrderDetail(rawOrderId);
    }

    const accountId = positiveInt(data?.account_id, 'حساب بانکی یا صندوق');
    if (accountId === 1) fail('برای تطبیق باید یک حساب واقعی فعال انتخاب کنید');
    const account = await this.one('SELECT id,active FROM finance_accounts WHERE id=?', accountId);
    if (!account || !account.active) fail('حساب انتخاب‌شده فعال نیست');
    const received = parseManualDate(data?.received_date, nowSec);
    const hasActual = data?.actual_amount_toman !== undefined && data?.actual_amount_toman !== null && data?.actual_amount_toman !== '';
    const actualAmount = hasActual ? parseAmountToman(data.actual_amount_toman, 'مبلغ واقعی دریافتی') : null;
    const reference = cleanText(data?.reference, 'مرجع سند یا کد پیگیری', 120, true);
    const note = cleanText(data?.note, 'توضیحات', 500, false);
    const amountDiffers = actualAmount !== null && BigInt(actualAmount) !== expectedAmount;
    const reasonRequired = expectedRevision > 0 || amountDiffers;
    const reason = cleanText(data?.reason, 'دلیل تغییر یا تطبیق', 240, reasonRequired);

    const effectiveAmount = actualAmount !== null ? BigInt(actualAmount) : expectedAmount;
    const refundedRow = await this.one(`
      SELECT CAST(COALESCE(SUM(e.amount_toman),0) AS TEXT) AS total
      FROM finance_entries e
      WHERE e.order_id=? AND e.kind='refund'
        AND NOT EXISTS(SELECT 1 FROM finance_entries r WHERE r.reverses_id=e.id)
    `, rawOrderId);
    if (effectiveAmount < BigInt(refundedRow.total)) {
      fail('مبلغ وجه نمی‌تواند کمتر از مجموع بازپرداخت‌های ثبت‌شده روی این سفارش باشد', 409);
    }

    const actionName = expectedRevision > 0 && (
      existingCash.actual_amount_toman !== actualAmount ||
      existingCash.account_id !== accountId ||
      existingCash.received_at !== received.booked_at
    ) ? 'order.update_cash' : 'order.match';

    const afterSnapshot = {
      account_id: accountId,
      received_at: received.booked_at,
      actual_amount_toman: actualAmount,
      reference,
      note,
      reason,
      matched_at: nowSec,
      revision: currentRevision + 1,
    };

    try {
      if (expectedRevision === 0) {
        const [inserted] = await this.db.batch([
          this.stmt(`
            INSERT INTO finance_order_cash(
              order_id, account_id, received_at, actual_amount_toman, reference, note,
              verified_at, verified_by, matched_at, matched_by, revision, updated_at, updated_by
            )
            SELECT o.id, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, 1, ?, ?
            FROM orders o
            JOIN finance_accounts a ON a.id=? AND a.active=1 AND a.id<>1
            WHERE o.id=? AND o.unit_price>0 AND o.status='approved'
              AND NOT EXISTS(SELECT 1 FROM finance_order_cash c WHERE c.order_id=o.id)
              AND ? >= COALESCE((
                SELECT SUM(e.amount_toman) FROM finance_entries e
                WHERE e.order_id=o.id AND e.kind='refund'
                  AND NOT EXISTS(SELECT 1 FROM finance_entries r WHERE r.reverses_id=e.id)
              ), 0)
          `, accountId, received.booked_at, actualAmount, reference, note, nowSec, actorId, nowSec, actorId, accountId, rawOrderId, Number(effectiveAmount)),
          this.stmt(`
            INSERT INTO finance_audit(actor_id, action, target_id, before_json, after_json, created_at)
            SELECT ?, ?, ?, NULL, ?, ? WHERE changes()>0
          `, actorId, actionName, rawOrderId, JSON.stringify(afterSnapshot), nowSec),
        ]);
        if (Number(inserted?.meta?.changes) !== 1) fail('امکان ثبت تطبیق در وضعیت فعلی وجود ندارد', 409);
      } else {
        const [updated] = await this.db.batch([
          this.stmt(`
            UPDATE finance_order_cash
            SET account_id=?, received_at=?, actual_amount_toman=?, reference=?, note=?,
              matched_at=?, matched_by=?, revision=revision+1, updated_at=?, updated_by=?
            WHERE order_id=? AND revision=?
              AND EXISTS(SELECT 1 FROM finance_accounts a WHERE a.id=? AND a.active=1 AND a.id<>1)
              AND ? >= COALESCE((
                SELECT SUM(e.amount_toman) FROM finance_entries e
                WHERE e.order_id=? AND e.kind='refund'
                  AND NOT EXISTS(SELECT 1 FROM finance_entries r WHERE r.reverses_id=e.id)
              ), 0)
          `, accountId, received.booked_at, actualAmount, reference, note, nowSec, actorId, nowSec, actorId,
          rawOrderId, expectedRevision, accountId, Number(effectiveAmount), rawOrderId),
          this.stmt(`
            INSERT INTO finance_audit(actor_id, action, target_id, before_json, after_json, created_at)
            SELECT ?, ?, ?, ?, ?, ? WHERE changes()>0
          `, actorId, actionName, rawOrderId, JSON.stringify(beforeSnapshot), JSON.stringify(afterSnapshot), nowSec),
        ]);
        if (Number(updated?.meta?.changes) !== 1) fail('اطلاعات مالی سفارش هم‌زمان تغییر کرده یا از سقف استرداد کمتر است', 409);
      }
    } catch (error) {
      if (String(error?.message || '').includes('REFUND_EXCEEDS_CASH')) {
        fail('مبلغ وجه نمی‌تواند کمتر از مجموع بازپرداخت‌های ثبت‌شده روی این سفارش باشد', 409);
      }
      throw error;
    }

    return this.getOrderDetail(rawOrderId);
  }

  async createEntry(data, actorId) {
    const nowSec = this.now();
    const id = parseUuid(data?.id, 'شناسه تراکنش');
    const kind = data?.kind;
    if (!ENTRY_KINDS.includes(kind)) fail('نوع تراکنش دستی معتبر نیست');
    const amount = parseAmountToman(data?.amount_toman, 'مبلغ');
    const parsedDate = parseManualDate(data?.date, nowSec);
    const accountId = positiveInt(data?.account_id, 'حساب');
    if (accountId === 1) fail('حساب مشخص نشده برای تراکنش دستی مجاز نیست');

    let toAccountId = null;
    let eventId = null;
    let orderId = null;
    let category;
    let reference;
    let note;

    if (kind === 'income') {
      category = data?.category;
      if (!INCOME_CATEGORIES.includes(category)) fail('دسته‌بندی ورودی معتبر نیست');
      if (data?.event_id != null && data.event_id !== '') eventId = positiveInt(data.event_id, 'شناسه رویداد');
      reference = cleanText(data?.reference, 'مرجع سند یا کد پیگیری', 120, false);
      note = cleanText(data?.note, 'شرح', 500, true);
    } else if (kind === 'expense') {
      category = data?.category;
      if (!EXPENSE_CATEGORIES.includes(category)) fail('دسته‌بندی هزینه معتبر نیست');
      if (data?.event_id != null && data.event_id !== '') eventId = positiveInt(data.event_id, 'شناسه رویداد');
      reference = cleanText(data?.reference, 'مرجع سند یا کد پیگیری', 120, false);
      note = cleanText(data?.note, 'شرح', 500, true);
    } else if (kind === 'transfer') {
      category = 'transfer';
      toAccountId = positiveInt(data?.to_account_id, 'حساب مقصد');
      if (toAccountId === 1) fail('حساب مشخص نشده برای انتقال مجاز نیست');
      if (toAccountId === accountId) fail('حساب مبدأ و مقصد انتقال باید متفاوت باشند');
      reference = cleanText(data?.reference, 'مرجع سند یا کد پیگیری', 120, false);
      note = cleanText(data?.note, 'شرح انتقال', 500, true);
    } else if (kind === 'refund') {
      category = 'refund';
      if (typeof data?.order_id !== 'string' || !ORDER_ID_RE.test(data.order_id)) fail('شناسه سفارش معتبر نیست');
      orderId = data.order_id;
      reference = cleanText(data?.reference, 'مرجع پرداخت استرداد', 120, true);
      note = cleanText(data?.note, 'دلیل استرداد', 500, true);
      const order = await this.one(`
        SELECT o.id, o.event_id, o.status, o.unit_price, f.verified_at
        FROM orders o LEFT JOIN finance_order_cash f ON f.order_id=o.id
        WHERE o.id=?
      `, orderId);
      if (!order) fail('سفارش پیدا نشد', 404);
      if (order.unit_price <= 0 || (order.status !== 'approved' && order.verified_at == null)) {
        fail('برای سفارش بدون وجه ثبت‌شده امکان ثبت استرداد وجود ندارد', 409);
      }
      eventId = order.event_id;
    }

    // Check existing entry by id first for clean idempotency vs conflict handling,
    // while still using ON CONFLICT(id) DO NOTHING inside batch for concurrency safety.
    const existingById = await this.one('SELECT * FROM finance_entries WHERE id=?', id);
    if (existingById) {
      if (
        existingById.kind === kind &&
        Number(existingById.amount_toman) === amount &&
        Number(existingById.account_id) === accountId &&
        (existingById.to_account_id ?? null) === toAccountId &&
        (existingById.event_id ?? null) === eventId &&
        (existingById.order_id ?? null) === orderId &&
        existingById.category === category &&
        Number(existingById.booked_at) === parsedDate.booked_at &&
        existingById.reference === reference &&
        existingById.note === note
      ) {
        return { ...(await this.getEntry(id)), duplicate: true };
      }
      fail('شناسه درخواست قبلاً برای تراکنش دیگری استفاده شده است', 409);
    }

    const account = await this.one('SELECT id,active FROM finance_accounts WHERE id=?', accountId);
    if (!account) fail('حساب انتخاب‌شده پیدا نشد', 404);
    if (!account.active) fail('حساب انتخاب‌شده غیرفعال است', 400);
    if (toAccountId != null) {
      const dest = await this.one('SELECT id,active FROM finance_accounts WHERE id=?', toAccountId);
      if (!dest) fail('حساب مقصد پیدا نشد', 404);
      if (!dest.active) fail('حساب مقصد غیرفعال است', 400);
    }
    if (eventId != null && kind !== 'refund') {
      const ev = await this.one('SELECT id FROM events WHERE id=?', eventId);
      if (!ev) fail('رویداد انتخاب‌شده پیدا نشد', 404);
    }

    const auditAfter = {
      kind, amount_toman: amount, account_id: accountId, to_account_id: toAccountId,
      event_id: eventId, order_id: orderId, category, booked_at: parsedDate.booked_at, reference, note,
    };

    let inserted;
    try {
      if (kind === 'refund') {
        [inserted] = await this.db.batch([
          this.stmt(`
            INSERT INTO finance_entries(
              id, kind, amount_toman, account_id, to_account_id, event_id, order_id,
              reverses_id, category, booked_at, reference, note, created_at, created_by
            )
            SELECT ?, 'refund', ?, ?, NULL, o.event_id, o.id, NULL, 'refund', ?, ?, ?, ?, ?
            FROM orders o
            LEFT JOIN finance_order_cash f ON f.order_id=o.id
            JOIN finance_accounts a ON a.id=? AND a.active=1 AND a.id<>1
            WHERE o.id=? AND o.unit_price>0 AND (o.status='approved' OR f.verified_at IS NOT NULL)
              AND ? + COALESCE((
                SELECT SUM(e.amount_toman) FROM finance_entries e
                WHERE e.order_id=o.id AND e.kind='refund'
                  AND NOT EXISTS(SELECT 1 FROM finance_entries r WHERE r.reverses_id=e.id)
              ), 0) <= COALESCE(f.actual_amount_toman, o.unit_price * CASE WHEN o.team_registration=1 THEN 1 ELSE o.quantity END)
            ON CONFLICT(id) DO NOTHING
          `, id, amount, accountId, parsedDate.booked_at, reference, note, nowSec, actorId, accountId, orderId, amount),
          this.stmt(`
            INSERT INTO finance_audit(actor_id, action, target_id, before_json, after_json, created_at)
            SELECT ?, 'entry.create', ?, NULL, ?, ? WHERE changes()>0
          `, actorId, id, JSON.stringify(auditAfter), nowSec),
        ]);
      } else {
        [inserted] = await this.db.batch([
          this.stmt(`
            INSERT INTO finance_entries(
              id, kind, amount_toman, account_id, to_account_id, event_id, order_id,
              reverses_id, category, booked_at, reference, note, created_at, created_by
            )
            SELECT ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?
            WHERE EXISTS(SELECT 1 FROM finance_accounts WHERE id=? AND active=1 AND id<>1)
              AND (? IS NULL OR EXISTS(SELECT 1 FROM finance_accounts WHERE id=? AND active=1 AND id<>1))
              AND (? IS NULL OR EXISTS(SELECT 1 FROM events WHERE id=?))
            ON CONFLICT(id) DO NOTHING
          `, id, kind, amount, accountId, toAccountId, eventId, category, parsedDate.booked_at, reference, note, nowSec, actorId,
          accountId, toAccountId, toAccountId, eventId, eventId),
          this.stmt(`
            INSERT INTO finance_audit(actor_id, action, target_id, before_json, after_json, created_at)
            SELECT ?, 'entry.create', ?, NULL, ?, ? WHERE changes()>0
          `, actorId, id, JSON.stringify(auditAfter), nowSec),
        ]);
      }
    } catch (error) {
      if (String(error?.message || '').includes('REFUND_EXCEEDS_CASH')) {
        fail('جمع بازپرداخت‌های فعال از وجه ثبت‌شده این سفارش بیشتر می‌شود', 409);
      }
      throw error;
    }

    if (Number(inserted?.meta?.changes) === 1) {
      return { ...(await this.getEntry(id)), duplicate: false };
    }

    const raceRow = await this.one('SELECT * FROM finance_entries WHERE id=?', id);
    if (raceRow) {
      if (
        raceRow.kind === kind &&
        Number(raceRow.amount_toman) === amount &&
        Number(raceRow.account_id) === accountId &&
        (raceRow.to_account_id ?? null) === toAccountId &&
        (raceRow.event_id ?? null) === eventId &&
        (raceRow.order_id ?? null) === orderId &&
        raceRow.category === category &&
        Number(raceRow.booked_at) === parsedDate.booked_at &&
        raceRow.reference === reference &&
        raceRow.note === note
      ) {
        return { ...(await this.getEntry(id)), duplicate: true };
      }
      fail('شناسه درخواست قبلاً برای تراکنش دیگری استفاده شده است', 409);
    }

    if (kind === 'refund') fail('جمع بازپرداخت‌های فعال از وجه ثبت‌شده این سفارش بیشتر می‌شود', 409);
    fail('امکان ثبت تراکنش وجود ندارد', 409);
  }

  async reverseEntry(origId, data, actorId) {
    const nowSec = this.now();
    const targetId = parseUuid(origId, 'شناسه ردیف اصلی');
    const reversalId = parseUuid(data?.id, 'شناسه درخواست برگشت');
    const reason = cleanText(data?.reason, 'دلیل برگشت ثبت', 240, true);

    const orig = await this.one('SELECT * FROM finance_entries WHERE id=?', targetId);
    if (!orig) fail('ردیف مالی پیدا نشد', 404);
    if (orig.kind === 'reversal') fail('امکان ثبت برگشت روی ردیف برگشت وجود ندارد', 409);

    const existingReq = await this.one('SELECT * FROM finance_entries WHERE id=?', reversalId);
    if (existingReq) {
      if (existingReq.kind === 'reversal' && existingReq.reverses_id === targetId && existingReq.note === reason) {
        return { ...(await this.getEntry(reversalId)), duplicate: true };
      }
      fail('شناسه درخواست قبلاً برای تراکنش دیگری استفاده شده است', 409);
    }

    const auditAfter = { reverses_id: targetId, reason, amount_toman: orig.amount_toman, booked_at: orig.booked_at };
    let inserted;
    try {
      [inserted] = await this.db.batch([
        this.stmt(`
          INSERT INTO finance_entries(
            id, kind, amount_toman, account_id, to_account_id, event_id, order_id,
            reverses_id, category, booked_at, reference, note, created_at, created_by
          )
          SELECT ?, 'reversal', orig.amount_toman, orig.account_id, orig.to_account_id, orig.event_id, orig.order_id,
            orig.id, orig.category, orig.booked_at, orig.reference, ?, ?, ?
          FROM finance_entries orig
          WHERE orig.id=? AND orig.kind<>'reversal'
            AND NOT EXISTS(SELECT 1 FROM finance_entries r WHERE r.reverses_id=orig.id)
          ON CONFLICT(id) DO NOTHING
        `, reversalId, reason, nowSec, actorId, targetId),
        this.stmt(`
          INSERT INTO finance_audit(actor_id, action, target_id, before_json, after_json, created_at)
          SELECT ?, 'entry.reverse', ?, ?, ?, ? WHERE changes()>0
        `, actorId, targetId, JSON.stringify({ id: targetId, kind: orig.kind }), JSON.stringify({ reversal_id: reversalId, ...auditAfter }), nowSec),
      ]);
    } catch (error) {
      if (String(error?.message || '').includes('UNIQUE')) {
        const race = await this.one('SELECT * FROM finance_entries WHERE id=?', reversalId);
        if (race && race.kind === 'reversal' && race.reverses_id === targetId && race.note === reason) {
          return { ...(await this.getEntry(reversalId)), duplicate: true };
        }
        fail('برای این ردیف قبلاً برگشت ثبت شده است', 409);
      }
      throw error;
    }

    if (Number(inserted?.meta?.changes) === 1) {
      return { ...(await this.getEntry(reversalId)), duplicate: false };
    }
    const race = await this.one('SELECT * FROM finance_entries WHERE id=?', reversalId);
    if (race && race.kind === 'reversal' && race.reverses_id === targetId && race.note === reason) {
      return { ...(await this.getEntry(reversalId)), duplicate: true };
    }
    fail('برای این ردیف قبلاً برگشت ثبت شده است', 409);
  }

  async listEvents(searchParams) {
    const nowSec = this.now();
    const section = searchParams.get('section') || 'calendar';
    if (!['catalog', 'calendar', 'cashflow'].includes(section)) fail('بخش گزارش رویداد معتبر نیست');
    const limit = parseLimit(searchParams.get('limit'), 50, 100);
    const rawQ = searchParams.get('q') || '';
    if (rawQ.length > 100) fail('عبارت جست‌وجو بیش از حد طولانی است');
    const normQ = normalizeSearch(rawQ);

    if (section === 'catalog') {
      const filterHash = `catalog|${normQ}`;
      const cursor = decodeCursor(searchParams.get('cursor'), filterHash);
      const clauses = [];
      const args = [];
      if (normQ) {
        const pat = `%${escapeLike(normQ)}%`;
        clauses.push(`(${sqlNorm('name')} LIKE ? ESCAPE '\\' OR CAST(id AS TEXT) LIKE ? ESCAPE '\\')`);
        args.push(pat, pat);
      }
      if (cursor) {
        clauses.push('(id < ?)');
        args.push(cursor.b);
      }
      const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const rows = await this.all(`
        SELECT id, name, archived FROM events ${whereSql} ORDER BY id DESC LIMIT ?
      `, ...args, limit + 1);
      const hasMore = rows.length > limit;
      const items = (hasMore ? rows.slice(0, limit) : rows).map(r => ({
        id: r.id, name: r.name, archived: Boolean(r.archived),
      }));
      const last = items.at(-1);
      return {
        items,
        next_cursor: hasMore && last ? encodeCursor({ b: last.id, id: String(last.id), h: filterHash }) : null,
      };
    }

    const filters = parseReportFilters(searchParams, nowSec);
    const filterHash = `${section}|${filters.from}|${filters.to}|${filters.event_id}|${filters.account_id}|${normQ}`;
    const cursor = decodeCursor(searchParams.get('cursor'), filterHash);
    const ordF = orderFilterParts(filters);
    const entF = entryFilterParts(filters);

    const cashflowSql = `
      WITH scoped_orders AS (
        SELECT o.event_id,
          CASE WHEN o.fum_student_entrance_year IS NULL THEN o.pricing_group
            ELSE 'fum_student_' || o.fum_student_entrance_year END AS tariff_key,
          COUNT(*) AS payment_count,
          SUM(COALESCE(f.actual_amount_toman, o.unit_price * CASE WHEN o.team_registration=1 THEN 1 ELSE o.quantity END)) AS ticket_cash_delta,
          SUM(CASE WHEN o.status='approved' THEN o.unit_price * CASE WHEN o.team_registration=1 THEN 1 ELSE o.quantity END ELSE 0 END) AS ticket_sales_delta
        FROM orders o LEFT JOIN finance_order_cash f ON f.order_id=o.id
        WHERE o.unit_price>0 AND (o.status='approved' OR f.verified_at IS NOT NULL)
          AND COALESCE(f.received_at,f.verified_at,o.reviewed_at,o.created_at)>=?
          AND COALESCE(f.received_at,f.verified_at,o.reviewed_at,o.created_at)<?
          ${ordF.sql}
        GROUP BY o.event_id, tariff_key
      ),
      scoped_entries AS (
        SELECT e.event_id,
          CASE WHEN COALESCE(orig.kind,e.kind)='income' THEN (CASE WHEN e.kind='reversal' THEN -1 ELSE 1 END)*e.amount_toman ELSE 0 END AS manual_income_delta,
          CASE WHEN COALESCE(orig.kind,e.kind)='expense' THEN (CASE WHEN e.kind='reversal' THEN -1 ELSE 1 END)*e.amount_toman ELSE 0 END AS expense_delta,
          CASE WHEN COALESCE(orig.kind,e.kind)='refund' THEN (CASE WHEN e.kind='reversal' THEN -1 ELSE 1 END)*e.amount_toman ELSE 0 END AS refund_delta
        FROM finance_entries e LEFT JOIN finance_entries orig ON orig.id=e.reverses_id
        WHERE e.booked_at>=? AND e.booked_at<?
          AND COALESCE(orig.kind,e.kind)<>'transfer'
          ${entF.sql}
      ),
      event_money AS (
        SELECT event_id,
          CAST(COALESCE(SUM(ticket_cash_delta),0) AS TEXT) AS ticket_cash_toman,
          CAST(COALESCE(SUM(ticket_sales_delta),0) AS TEXT) AS ticket_sales_toman,
          json_group_object(pricing_group, json_object(
            'payment_count', payment_count, 'amount_toman', CAST(ticket_cash_delta AS TEXT)
          )) FILTER (WHERE pricing_group IS NOT NULL) AS ticket_cash_by_tariff,
          CAST(COALESCE(SUM(manual_income_delta),0) AS TEXT) AS manual_income_toman,
          CAST(COALESCE(SUM(expense_delta),0) AS TEXT) AS expense_toman,
          CAST(COALESCE(SUM(refund_delta),0) AS TEXT) AS refund_toman
        FROM (
          SELECT event_id, tariff_key AS pricing_group, payment_count, ticket_cash_delta, ticket_sales_delta,
            0 AS manual_income_delta, 0 AS expense_delta, 0 AS refund_delta
          FROM scoped_orders
          UNION ALL
          SELECT event_id, NULL, 0, 0, 0, manual_income_delta, expense_delta, refund_delta FROM scoped_entries
        )
        GROUP BY event_id
      ),
      reg_orders AS (
        SELECT event_id,
          COUNT(*) AS approved_orders_count,
          COALESCE(SUM(quantity),0) AS approved_seats_count
        FROM orders WHERE status='approved' GROUP BY event_id
      ),
      reg_tickets AS (
        SELECT o.event_id,
          COUNT(*) AS issued_tickets_count,
          COUNT(t.checked_in_at) AS checked_in_tickets_count
        FROM tickets t JOIN orders o ON o.id=t.order_id
        WHERE o.status='approved' GROUP BY o.event_id
      )
    `;

    const baseArgs = [
      filters.start_ts, filters.end_ts, ...ordF.args,
      filters.start_ts, filters.end_ts, ...entF.args,
    ];

    let outerSql;
    let outerArgs;
    if (section === 'calendar') {
      const clauses = [
        "NULLIF(e.starts_at,'') IS NOT NULL",
        'unixepoch(e.starts_at)>=? AND unixepoch(e.starts_at)<?',
      ];
      const args = [filters.start_ts, filters.end_ts];
      if (filters.event_id === 'none') clauses.push('1=0');
      else if (typeof filters.event_id === 'number') { clauses.push('e.id=?'); args.push(filters.event_id); }
      if (normQ) {
        const pat = `%${escapeLike(normQ)}%`;
        clauses.push(`(${sqlNorm('e.name')} LIKE ? ESCAPE '\\' OR CAST(e.id AS TEXT) LIKE ? ESCAPE '\\')`);
        args.push(pat, pat);
      }
      if (cursor) {
        clauses.push('e.id < ?');
        args.push(cursor.b);
      }
      outerSql = `
        ${cashflowSql}
        SELECT
          e.id AS event_id, e.name AS event_name, e.starts_at, e.ends_at, e.active, e.archived, e.team_registration, e.pricing_mode,
          e.fum_student_entrance_year,
          fo.outcome, COALESCE(fo.note,'') AS outcome_note, COALESCE(fo.revision,0) AS outcome_revision,
          COALESCE(ro.approved_orders_count,0) AS approved_orders_count,
          COALESCE(ro.approved_seats_count,0) AS approved_seats_count,
          COALESCE(rt.issued_tickets_count,0) AS issued_tickets_count,
          COALESCE(rt.checked_in_tickets_count,0) AS checked_in_tickets_count,
          COALESCE(em.ticket_cash_toman,'0') AS ticket_cash_toman,
          COALESCE(em.ticket_sales_toman,'0') AS ticket_sales_toman,
          em.ticket_cash_by_tariff,
          COALESCE(em.manual_income_toman,'0') AS manual_income_toman,
          COALESCE(em.expense_toman,'0') AS expense_toman,
          COALESCE(em.refund_toman,'0') AS refund_toman
        FROM events e
        LEFT JOIN finance_event_outcomes fo ON fo.event_id=e.id
        LEFT JOIN reg_orders ro ON ro.event_id=e.id
        LEFT JOIN reg_tickets rt ON rt.event_id=e.id
        LEFT JOIN event_money em ON em.event_id=e.id
        WHERE ${clauses.join(' AND ')}
        ORDER BY e.id DESC
        LIMIT ?
      `;
      outerArgs = [...baseArgs, ...args, limit + 1];
    } else {
      // cashflow section (includes NULL event_id row for "بدون رویداد" using sort key 0)
      const clauses = [];
      const args = [];
      if (normQ) {
        const pat = `%${escapeLike(normQ)}%`;
        clauses.push(`(${sqlNorm("COALESCE(e.name,'بدون رویداد')")} LIKE ? ESCAPE '\\' OR CAST(COALESCE(em.event_id,0) AS TEXT) LIKE ? ESCAPE '\\')`);
        args.push(pat, pat);
      }
      if (cursor) {
        clauses.push('COALESCE(em.event_id,0) < ?');
        args.push(cursor.b);
      }
      const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      outerSql = `
        ${cashflowSql}
        SELECT
          em.event_id AS event_id,
          COALESCE(e.name,'بدون رویداد') AS event_name,
          e.starts_at, e.ends_at, COALESCE(e.active,0) AS active, COALESCE(e.archived,0) AS archived,
          COALESCE(e.team_registration,0) AS team_registration, e.pricing_mode, e.fum_student_entrance_year,
          fo.outcome, COALESCE(fo.note,'') AS outcome_note, COALESCE(fo.revision,0) AS outcome_revision,
          COALESCE(ro.approved_orders_count,0) AS approved_orders_count,
          COALESCE(ro.approved_seats_count,0) AS approved_seats_count,
          COALESCE(rt.issued_tickets_count,0) AS issued_tickets_count,
          COALESCE(rt.checked_in_tickets_count,0) AS checked_in_tickets_count,
          em.ticket_cash_toman, em.ticket_sales_toman, em.ticket_cash_by_tariff,
          em.manual_income_toman, em.expense_toman, em.refund_toman
        FROM event_money em
        LEFT JOIN events e ON e.id=em.event_id
        LEFT JOIN finance_event_outcomes fo ON fo.event_id=em.event_id
        LEFT JOIN reg_orders ro ON ro.event_id=em.event_id
        LEFT JOIN reg_tickets rt ON rt.event_id=em.event_id
        ${whereSql}
        ORDER BY COALESCE(em.event_id,0) DESC
        LIMIT ?
      `;
      outerArgs = [...baseArgs, ...args, limit + 1];
    }

    const rows = await this.all(outerSql, ...outerArgs);
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const items = pageRows.map(r => {
      const net = BigInt(r.ticket_cash_toman) + BigInt(r.manual_income_toman) - BigInt(r.expense_toman) - BigInt(r.refund_toman);
      return {
        event_id: r.event_id,
        event_name: r.event_name,
        starts_at: r.starts_at || null,
        ends_at: r.ends_at || null,
        active: Boolean(r.active),
        archived: Boolean(r.archived),
        team_registration: Boolean(r.team_registration),
        pricing_mode: r.pricing_mode,
        fum_student_entrance_year: r.fum_student_entrance_year,
        outcome: r.outcome || null,
        outcome_note: r.outcome_note || '',
        outcome_revision: Number(r.outcome_revision || 0),
        display_status: r.event_id ? eventDisplayStatus(r, nowSec) : null,
        approved_orders_count: Number(r.approved_orders_count),
        approved_seats_count: Number(r.approved_seats_count),
        issued_tickets_count: Number(r.issued_tickets_count),
        checked_in_tickets_count: Number(r.checked_in_tickets_count),
        ticket_cash_toman: r.ticket_cash_toman,
        ticket_sales_toman: r.ticket_sales_toman,
        ticket_cash_by_tariff: JSON.parse(r.ticket_cash_by_tariff ?? '{}'),
        manual_income_toman: r.manual_income_toman,
        expense_toman: r.expense_toman,
        refund_toman: r.refund_toman,
        net_toman: net.toString(),
      };
    });
    const last = items.at(-1);
    const next_cursor = hasMore && last
      ? encodeCursor({ b: last.event_id ?? 0, id: String(last.event_id ?? 0), h: filterHash })
      : null;
    return { items, next_cursor };
  }

  async setEventOutcome(rawEventId, data, actorId) {
    const nowSec = this.now();
    const eventId = positiveInt(rawEventId, 'شناسه رویداد');
    const event = await this.one('SELECT id,name,starts_at FROM events WHERE id=?', eventId);
    if (!event) fail('رویداد پیدا نشد', 404);
    const outcome = data?.outcome;
    if (!['held', 'cancelled'].includes(outcome)) fail('وضعیت نتیجه باید برگزار شد یا لغو شد باشد');
    const expectedRevision = nonNegInt(data?.expected_revision, 'نسخه نتیجه رویداد');
    const note = cleanText(data?.note, 'توضیح یا دلیل تغییر نتیجه', 240, expectedRevision > 0);

    if (outcome === 'held' && event.starts_at) {
      const startMs = Date.parse(event.starts_at);
      if (Number.isFinite(startMs) && Math.floor(startMs / 1000) > nowSec) {
        fail('رویدادی که زمان شروع آن در آینده است نمی‌تواند «برگزار شد» ثبت شود');
      }
    }

    const existing = await this.one('SELECT * FROM finance_event_outcomes WHERE event_id=?', eventId);
    const currentRev = existing?.revision ?? 0;
    if (expectedRevision !== currentRev) {
      fail('نتیجه این رویداد هم‌زمان تغییر کرده است؛ صفحه را به‌روز کنید', 409);
    }

    const before = existing ? { outcome: existing.outcome, note: existing.note, revision: existing.revision } : null;
    const after = { outcome, note, revision: currentRev + 1 };

    if (expectedRevision === 0) {
      const [inserted] = await this.db.batch([
        this.stmt(`
          INSERT INTO finance_event_outcomes(event_id, outcome, note, revision, updated_at, updated_by)
          SELECT ?, ?, ?, 1, ?, ?
          WHERE NOT EXISTS(SELECT 1 FROM finance_event_outcomes WHERE event_id=?)
        `, eventId, outcome, note, nowSec, actorId, eventId),
        this.stmt(`
          INSERT INTO finance_audit(actor_id, action, target_id, before_json, after_json, created_at)
          SELECT ?, 'event.outcome', ?, NULL, ?, ? WHERE changes()>0
        `, actorId, `event:${eventId}`, JSON.stringify(after), nowSec),
      ]);
      if (Number(inserted?.meta?.changes) !== 1) fail('نتیجه رویداد هم‌زمان ثبت شده است', 409);
    } else {
      const [updated] = await this.db.batch([
        this.stmt(`
          UPDATE finance_event_outcomes
          SET outcome=?, note=?, revision=revision+1, updated_at=?, updated_by=?
          WHERE event_id=? AND revision=?
        `, outcome, note, nowSec, actorId, eventId, expectedRevision),
        this.stmt(`
          INSERT INTO finance_audit(actor_id, action, target_id, before_json, after_json, created_at)
          SELECT ?, 'event.outcome', ?, ?, ?, ? WHERE changes()>0
        `, actorId, `event:${eventId}`, JSON.stringify(before), JSON.stringify(after), nowSec),
      ]);
      if (Number(updated?.meta?.changes) !== 1) fail('نتیجه رویداد هم‌زمان تغییر کرده است', 409);
    }

    return {
      event_id: eventId,
      outcome,
      note,
      revision: currentRev + 1,
      updated_at: nowSec,
      updated_by: actorId,
    };
  }

  async followUp(searchParams) {
    const nowSec = this.now();
    const bucket = searchParams.get('bucket');
    if (!FOLLOW_UP_BUCKETS.includes(bucket)) fail('بخش پیگیری معتبر نیست');
    const limit = parseLimit(searchParams.get('limit'), 50, 100);

    if (bucket === 'pending_receipts') {
      const filterHash = 'pending_receipts';
      const cursor = decodeCursor(searchParams.get('cursor'), filterHash);
      const cursorSql = cursor ? 'AND (o.expires_at > ? OR (o.expires_at = ? AND o.id > ?))' : '';
      const cursorArgs = cursor ? [cursor.b, cursor.b, cursor.id] : [];
      const rows = await this.all(`
        SELECT o.id AS order_id, o.event_id, e.name AS event_name, o.quantity, o.unit_price,
          o.team_registration, o.expires_at, o.created_at,
          o.unit_price * CASE WHEN o.team_registration=1 THEN 1 ELSE o.quantity END AS expected_amount_toman
        FROM orders o
        JOIN events e ON e.id=o.event_id
        WHERE o.status='pending' AND o.expires_at>? AND o.unit_price>0 AND COALESCE(o.receipt_file_id,'')<>''
          ${cursorSql}
        ORDER BY o.expires_at ASC, o.id ASC
        LIMIT ?
      `, nowSec, ...cursorArgs, limit + 1);
      const hasMore = rows.length > limit;
      const items = (hasMore ? rows.slice(0, limit) : rows).map(r => ({
        order_id: r.order_id,
        event_id: r.event_id,
        event_name: r.event_name,
        quantity: Number(r.quantity),
        unit_price: String(r.unit_price),
        team_registration: Boolean(r.team_registration),
        expected_amount_toman: String(r.expected_amount_toman),
        expires_at: r.expires_at,
        created_at: r.created_at,
        has_receipt: true,
      }));
      const last = items.at(-1);
      return {
        bucket,
        items,
        next_cursor: hasMore && last ? encodeCursor({ b: last.expires_at, id: last.order_id, h: filterHash }) : null,
      };
    }

    const filters = parseReportFilters(searchParams, nowSec);
    const filterHash = `${bucket}|${filters.from}|${filters.to}|${filters.event_id}|${filters.account_id}`;
    const cursor = decodeCursor(searchParams.get('cursor'), filterHash);
    const ordF = orderFilterParts(filters);
    const extraClauses = [];
    if (bucket === 'unfulfilled') {
      extraClauses.push("o.status<>'approved' AND f.verified_at IS NOT NULL");
    } else if (bucket === 'unassigned') {
      extraClauses.push('COALESCE(f.account_id,1)=1');
    } else if (bucket === 'amount_mismatch') {
      extraClauses.push('f.actual_amount_toman IS NOT NULL AND f.actual_amount_toman <> (o.unit_price * CASE WHEN o.team_registration=1 THEN 1 ELSE o.quantity END)');
    }
    const cursorSql = cursor ? 'AND (booked_at < ? OR (booked_at = ? AND order_id < ?))' : '';
    const cursorArgs = cursor ? [cursor.b, cursor.b, cursor.id] : [];

    const rows = await this.all(`
      SELECT * FROM (
        SELECT o.id AS order_id, o.event_id, e.name AS event_name, o.status AS order_status,
          o.quantity, o.unit_price, o.team_registration,
          COALESCE(f.account_id,1) AS account_id, COALESCE(a.name,'حساب مشخص نشده') AS account_name,
          COALESCE(f.received_at,f.verified_at,o.reviewed_at,o.created_at) AS booked_at,
          o.unit_price * CASE WHEN o.team_registration=1 THEN 1 ELSE o.quantity END AS expected_amount_toman,
          COALESCE(f.actual_amount_toman, o.unit_price * CASE WHEN o.team_registration=1 THEN 1 ELSE o.quantity END) AS amount_toman,
          f.actual_amount_toman, f.reference, f.verified_at, f.matched_at
        FROM orders o
        JOIN events e ON e.id=o.event_id
        LEFT JOIN finance_order_cash f ON f.order_id=o.id
        LEFT JOIN finance_accounts a ON a.id=COALESCE(f.account_id,1)
        WHERE o.unit_price>0 AND (o.status='approved' OR f.verified_at IS NOT NULL)
          AND ${extraClauses.join(' AND ')}
          ${ordF.sql}
      )
      WHERE booked_at>=? AND booked_at<? ${cursorSql}
      ORDER BY booked_at DESC, order_id DESC
      LIMIT ?
    `, ...ordF.args, filters.start_ts, filters.end_ts, ...cursorArgs, limit + 1);

    const hasMore = rows.length > limit;
    const items = (hasMore ? rows.slice(0, limit) : rows).map(r => ({
      order_id: r.order_id,
      event_id: r.event_id,
      event_name: r.event_name,
      order_status: r.order_status,
      quantity: Number(r.quantity),
      team_registration: Boolean(r.team_registration),
      account_id: r.account_id,
      account_name: r.account_name,
      booked_at: r.booked_at,
      local_date: epochToJalaliLatin(r.booked_at),
      expected_amount_toman: String(r.expected_amount_toman),
      amount_toman: String(r.amount_toman),
      actual_amount_toman: r.actual_amount_toman == null ? null : String(r.actual_amount_toman),
      reference: r.reference || '',
      verified_at: r.verified_at ?? null,
      matched_at: r.matched_at ?? null,
    }));
    const last = items.at(-1);
    return {
      bucket,
      items,
      next_cursor: hasMore && last ? encodeCursor({ b: last.booked_at, id: last.order_id, h: filterHash }) : null,
    };
  }

  async listAccounts(searchParams) {
    const nowSec = this.now();
    const filters = parseReportFilters(searchParams, nowSec);
    const rows = await this.all(`
      SELECT a.id, a.name, a.kind, a.active, a.created_at, a.created_by,
        CASE WHEN a.id=1 THEN (
          SELECT COUNT(*) FROM orders o LEFT JOIN finance_order_cash f ON f.order_id=o.id
          WHERE o.unit_price>0 AND (o.status='approved' OR f.verified_at IS NOT NULL)
            AND COALESCE(f.account_id,1)=1
            AND COALESCE(f.received_at,f.verified_at,o.reviewed_at,o.created_at)>=?
            AND COALESCE(f.received_at,f.verified_at,o.reviewed_at,o.created_at)<?
        ) ELSE 0 END AS unassigned_count_in_range
      FROM finance_accounts a
      ORDER BY a.id ASC
    `, filters.start_ts, filters.end_ts);
    return {
      range: { from: filters.from, to: filters.to },
      items: rows.map(r => ({
        id: r.id,
        name: r.name,
        kind: r.kind,
        active: Boolean(r.active),
        is_system: r.id === 1,
        created_at: r.created_at,
        created_by: r.created_by,
        unassigned_count_in_range: Number(r.unassigned_count_in_range || 0),
      })),
    };
  }

  async createAccount(data, actorId) {
    const nowSec = this.now();
    const name = cleanText(data?.name, 'نام حساب', 60, true);
    const kind = data?.kind;
    if (!ACCOUNT_KINDS.includes(kind)) fail('نوع حساب باید بانکی یا صندوق باشد');
    const dup = await this.one('SELECT id FROM finance_accounts WHERE name=?', name);
    if (dup) fail('حسابی با این نام از قبل وجود دارد', 409);

    let inserted;
    try {
      [inserted] = await this.db.batch([
        this.stmt('INSERT INTO finance_accounts(name, kind, active, created_at, created_by) VALUES(?, ?, 1, ?, ?)', name, kind, nowSec, actorId),
        this.stmt(`INSERT INTO finance_audit(actor_id, action, target_id, before_json, after_json, created_at)
          SELECT ?, 'account.create', 'account:' || last_insert_rowid(), NULL, ?, ? WHERE changes()>0`,
        actorId, JSON.stringify({ name, kind, active: true }), nowSec),
      ]);
    } catch (error) {
      if (String(error?.message || '').includes('UNIQUE')) fail('حسابی با این نام از قبل وجود دارد', 409);
      throw error;
    }
    const created = await this.one('SELECT * FROM finance_accounts WHERE id=?', inserted.meta.last_row_id);
    return { ...created, active: Boolean(created.active), is_system: false };
  }

  async updateAccount(rawId, data, actorId) {
    const nowSec = this.now();
    const id = positiveInt(rawId, 'شناسه حساب');
    if (id === 1) fail('حساب سیستمی قابل تغییر نیست', 409);
    const existing = await this.one('SELECT * FROM finance_accounts WHERE id=?', id);
    if (!existing) fail('حساب پیدا نشد', 404);

    if (typeof data?.expected_name !== 'string' || typeof data?.expected_active !== 'boolean') {
      fail('مقادیر قبلی حساب برای جلوگیری از تداخل هم‌زمان الزامی است');
    }
    if (existing.name !== data.expected_name || Boolean(existing.active) !== data.expected_active) {
      fail('مشخصات این حساب هم‌زمان تغییر کرده است؛ صفحه را به‌روز کنید', 409);
    }

    const name = data?.name !== undefined ? cleanText(data.name, 'نام حساب', 60, true) : existing.name;
    const active = data?.active !== undefined ? Boolean(data.active) : Boolean(existing.active);
    if (data?.active !== undefined && typeof data.active !== 'boolean') fail('وضعیت فعال بودن حساب معتبر نیست');

    if (name !== existing.name) {
      const dup = await this.one('SELECT id FROM finance_accounts WHERE name=? AND id<>?', name, id);
      if (dup) fail('حسابی با این نام از قبل وجود دارد', 409);
    }

    const before = { name: existing.name, active: Boolean(existing.active) };
    const after = { name, active };
    try {
      const [updated] = await this.db.batch([
        this.stmt('UPDATE finance_accounts SET name=?, active=? WHERE id=? AND name=? AND active=?',
          name, Number(active), id, data.expected_name, Number(data.expected_active)),
        this.stmt(`INSERT INTO finance_audit(actor_id, action, target_id, before_json, after_json, created_at)
          SELECT ?, 'account.update', ?, ?, ?, ? WHERE changes()>0`,
        actorId, `account:${id}`, JSON.stringify(before), JSON.stringify(after), nowSec),
      ]);
      if (Number(updated?.meta?.changes) !== 1) fail('مشخصات حساب هم‌زمان تغییر کرده است', 409);
    } catch (error) {
      if (String(error?.message || '').includes('UNIQUE')) fail('حسابی با این نام از قبل وجود دارد', 409);
      throw error;
    }

    const saved = await this.one('SELECT * FROM finance_accounts WHERE id=?', id);
    return { ...saved, active: Boolean(saved.active), is_system: false };
  }
}
