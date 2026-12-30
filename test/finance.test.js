import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '../src/sqlite.js';
import { Store } from '../src/store.js';
import { handleRequest, csv } from '../src/app.js';
import { handleUpdate } from '../src/bot.js';
import { createLoginCode, exchangeLogin, SESSION_COOKIE } from '../src/auth.js';
import { runBackup } from '../src/backup.js';
import { formatJalaliDate, tehranDateTime } from '../public/jalali.js';
import {
  buildTrendBuckets,
  FinanceStore,
  parseJalaliYmd,
  tehranDayStartSeconds,
} from '../src/finance.js';

const schema = readdirSync(new URL('../migrations/', import.meta.url))
  .filter(name => name.endsWith('.sql'))
  .sort()
  .map(name => readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8'))
  .join('\n');

function fixture({ financeEnabled = '1' } = {}) {
  const db = createDatabase();
  db.exec(schema);
  const env = {
    DB: db,
    OWNER_IDS: '99',
    PUBLIC_URL: 'https://example.test',
    WEBHOOK_SECRET: 'a'.repeat(40),
    BOT_TOKEN: 'fake',
    VERIFICATION_CHAT: '-10077',
    FINANCE_ENABLED: financeEnabled,
    ASSETS: { fetch: async () => new Response('asset') },
  };
  const store = new Store(db);
  const request = (path, init = {}) => handleRequest(new Request(env.PUBLIC_URL + path, init), env, { waitUntil() {} });
  return { db, env, store, request };
}

async function cookie(db, userId) {
  const session = await exchangeLogin(db, await createLoginCode(db, userId));
  return `${SESSION_COOKIE}=${session.token}`;
}

function jTs(ymd) {
  return tehranDayStartSeconds(parseJalaliYmd(ymd));
}

async function seedAcceptanceFixtures(db, store) {
  const ownerId = 99;
  const d02 = jTs('1405/09/02');
  const d04 = jTs('1405/09/04');
  const d05 = jTs('1405/09/05');
  const d07 = jTs('1405/09/07');
  const d08 = jTs('1405/09/08');
  const d10 = jTs('1405/09/10');
  const d12 = jTs('1405/09/12');
  const d14 = jTs('1405/09/14');
  const d15 = jTs('1405/09/15');
  const d16 = jTs('1405/09/16');
  const d17 = jTs('1405/09/17');
  const d18 = jTs('1405/09/18');

  await store.savePlace({ name: 'تالار', address: 'دانشگاه فردوسی', capacity: 200 });
  for (let i = 1; i <= 6; i++) {
    await store.upsertUser({ id: 500 + i, phone: `0915000000${i}`, full_name: `کاربر ${i}` });
  }

  await db.batch([
    db.prepare("INSERT INTO events(id,name,place_id,capacity,max_per_user,is_paid,price,starts_at,ends_at,active,archived) VALUES(101,'E1 کارگاه',1,50,5,1,120000,'2026-11-26T06:30:00Z','2026-11-26T12:30:00Z',1,0)"),
    db.prepare("INSERT INTO events(id,name,place_id,capacity,max_per_user,is_paid,price,starts_at,ends_at,active,archived,team_registration,team_min_members) VALUES(102,'E2 مسابقه',1,50,3,1,450000,'2026-12-16T06:30:00Z','2026-12-16T14:30:00Z',1,0,1,2)"),
    db.prepare("INSERT INTO events(id,name,place_id,capacity,max_per_user,is_paid,price,starts_at,ends_at,active,archived) VALUES(103,'E3 بایگانی',1,40,2,1,90000,'2026-08-10T06:30:00Z','2026-08-10T10:30:00Z',0,1)"),

    db.prepare("INSERT INTO finance_accounts(id,name,kind,active,created_at,created_by) VALUES(2,'حساب A','bank',1,?,?)").bind(d02, ownerId),
    db.prepare("INSERT INTO finance_accounts(id,name,kind,active,created_at,created_by) VALUES(3,'صندوق B','cash',1,?,?)").bind(d02, ownerId),

    db.prepare("INSERT INTO finance_event_outcomes(event_id,outcome,note,revision,updated_at,updated_by) VALUES(101,'held','برگزار شد',1,?,?)").bind(d05, ownerId),

    // Single order 2 x 120,000 = 240,000 (E1, A)
    db.prepare("INSERT INTO orders(id,request_key,user_id,event_id,quantity,unit_price,pricing_group,status,receipt_file_id,reviewed_by,reviewed_at,created_at,updated_at) VALUES('ord-single','rk-1',501,101,2,120000,'fixed','approved','rcpt-1',?,?,?,?)").bind(ownerId, d04, d04, d04),
    db.prepare("INSERT INTO tickets(id,token,checkin_code,order_id,checked_in_at,checked_in_by,created_at) VALUES('tk-1a',?,'11110001','ord-single',?,?,?)").bind('a'.repeat(64), d05, ownerId, d04),
    db.prepare("INSERT INTO tickets(id,token,checkin_code,order_id,created_at) VALUES('tk-1b',?,'11110002','ord-single',?)").bind('b'.repeat(64), d04),
    db.prepare("INSERT INTO finance_order_cash(order_id,account_id,received_at,actual_amount_toman,reference,note,matched_at,matched_by,revision,updated_at,updated_by) VALUES('ord-single',2,?,NULL,'REF-SINGLE','تکی',?,?,1,?,?)").bind(d04, d04, ownerId, d04, ownerId),

    // Team order 3 seats, 1 ticket, 450,000 (E2, A)
    db.prepare("INSERT INTO orders(id,request_key,user_id,event_id,quantity,unit_price,pricing_group,status,receipt_file_id,reviewed_by,reviewed_at,created_at,updated_at,team_registration) VALUES('ord-team','rk-2',502,102,3,450000,'fixed','approved','rcpt-2',?,?,?,?,1)").bind(ownerId, d07, d07, d07),
    db.prepare("INSERT INTO team_registrations(id,event_id,captain_id,order_id,name,members_json,members_ready,document_file_id,document_name) VALUES('tm-1',102,502,'ord-team','تیم یک','[\"A\",\"B\",\"C\"]',1,'doc-1','doc.pdf')"),
    db.prepare("INSERT INTO tickets(id,token,checkin_code,order_id,checked_in_at,checked_in_by,created_at) VALUES('tk-2',?,'22220001','ord-team',?,?,?)").bind('c'.repeat(64), d08, ownerId, d07),
    db.prepare("INSERT INTO finance_order_cash(order_id,account_id,received_at,actual_amount_toman,reference,note,matched_at,matched_by,revision,updated_at,updated_by) VALUES('ord-team',2,?,NULL,'REF-TEAM','تیمی',?,?,1,?,?)").bind(d07, d07, ownerId, d07, ownerId),

    // Expired order approved via late path = 160,000 (E1, A)
    db.prepare("INSERT INTO orders(id,request_key,user_id,event_id,quantity,unit_price,pricing_group,status,reviewed_by,reviewed_at,created_at,updated_at) VALUES('ord-late-ok','rk-3',503,101,1,160000,'general','approved',?,?,?,?)").bind(ownerId, d08, d07, d08),
    db.prepare("INSERT INTO tickets(id,token,checkin_code,order_id,created_at) VALUES('tk-3',?,'33330001','ord-late-ok',?)").bind('d'.repeat(64), d08),
    db.prepare("INSERT INTO finance_order_cash(order_id,account_id,received_at,actual_amount_toman,reference,note,matched_at,matched_by,revision,updated_at,updated_by) VALUES('ord-late-ok',2,?,NULL,'REF-LATE','منقضی تاییدشده',?,?,1,?,?)").bind(d08, d08, ownerId, d08, ownerId),

    // Historical approved order without reviewed_at & without receipt = 90,000 (E3, account 1)
    db.prepare("INSERT INTO orders(id,request_key,user_id,event_id,quantity,unit_price,pricing_group,status,receipt_file_id,reviewed_by,reviewed_at,created_at,updated_at) VALUES('ord-legacy','rk-4',504,103,1,90000,'fixed','approved',NULL,NULL,NULL,?,?)").bind(d10, d10),
    db.prepare("INSERT INTO tickets(id,token,checkin_code,order_id,created_at) VALUES('tk-4',?,'44440001','ord-legacy',?)").bind('e'.repeat(64), d10),

    // Free, rejected, pending
    db.prepare("INSERT INTO orders(id,request_key,user_id,event_id,quantity,unit_price,pricing_group,status,reviewed_at,created_at,updated_at) VALUES('ord-free','rk-5a',505,101,1,0,'fum_student','approved',?,?,?)").bind(d12, d12, d12),
    db.prepare("INSERT INTO orders(id,request_key,user_id,event_id,quantity,unit_price,pricing_group,status,receipt_file_id,reviewed_by,reviewed_at,created_at,updated_at) VALUES('ord-rej','rk-5b',506,101,1,120000,'fixed','rejected','rcpt-rej',?,?,?,?)").bind(ownerId, d12, d12, d12),
    db.prepare("INSERT INTO orders(id,request_key,user_id,event_id,quantity,unit_price,pricing_group,status,expires_at,receipt_file_id,receipt_type,created_at,updated_at) VALUES('ord-pend','rk-5c',504,101,1,120000,'fixed','pending',?,'rcpt-pend','photo',?,?)").bind(jTs('1405/09/25'), d18, d18),

    // Expired order with cash without ticket: expected 180,000, actual 200,000 (E2, B)
    db.prepare("INSERT INTO orders(id,request_key,user_id,event_id,quantity,unit_price,pricing_group,status,expires_at,created_at,updated_at) VALUES('ord-unfulfilled','rk-6',505,102,1,180000,'fixed','expired',?,?,?)").bind(d12, d10, d12),
    db.prepare("INSERT INTO finance_order_cash(order_id,account_id,received_at,actual_amount_toman,reference,note,verified_at,verified_by,matched_at,matched_by,revision,updated_at,updated_by) VALUES('ord-unfulfilled',3,?,200000,'REF-UNFULFILLED','وصول بدون بلیت',?,?,?,?,1,?,?)").bind(d14, d14, ownerId, d14, ownerId, d14, ownerId),

    // Manual entries
    db.prepare("INSERT INTO finance_entries(id,kind,amount_toman,account_id,event_id,category,booked_at,reference,note,created_at,created_by) VALUES('11111111-1111-4111-8111-111111111101','income',300000,2,101,'sponsor',?,'SP-1','حمایت مالی',?,?)").bind(d14, d14, ownerId),
    db.prepare("INSERT INTO finance_entries(id,kind,amount_toman,account_id,event_id,category,booked_at,reference,note,created_at,created_by) VALUES('11111111-1111-4111-8111-111111111102','income',100000,3,NULL,'membership',?,'MEM-1','حق عضویت',?,?)").bind(d15, d15, ownerId),
    db.prepare("INSERT INTO finance_entries(id,kind,amount_toman,account_id,event_id,category,booked_at,reference,note,created_at,created_by) VALUES('11111111-1111-4111-8111-111111111103','expense',260000,2,101,'venue',?,'EXP-1','مکان',?,?)").bind(d15, d15, ownerId),
    db.prepare("INSERT INTO finance_entries(id,kind,amount_toman,account_id,event_id,category,booked_at,reference,note,created_at,created_by) VALUES('11111111-1111-4111-8111-111111111104','expense',110000,3,NULL,'equipment',?,'EXP-2','تجهیزات',?,?)").bind(d16, d16, ownerId),
    db.prepare("INSERT INTO finance_entries(id,kind,amount_toman,account_id,event_id,category,booked_at,reference,note,created_at,created_by) VALUES('11111111-1111-4111-8111-111111111105','expense',35000,2,101,'media',?,'ERR-1','اشتباه',?,?)").bind(d16, d16, ownerId),
    db.prepare("INSERT INTO finance_entries(id,kind,amount_toman,account_id,event_id,reverses_id,category,booked_at,reference,note,created_at,created_by) VALUES('11111111-1111-4111-8111-111111111106','reversal',35000,2,101,'11111111-1111-4111-8111-111111111105','media',?,'ERR-1','برگشت اشتباه',?,?)").bind(d16, d16, ownerId),
    db.prepare("INSERT INTO finance_entries(id,kind,amount_toman,account_id,event_id,order_id,category,booked_at,reference,note,created_at,created_by) VALUES('11111111-1111-4111-8111-111111111107','refund',70000,2,101,'ord-single','refund',?,'REFUND-1','استرداد تکی',?,?)").bind(d17, d17, ownerId),
    db.prepare("INSERT INTO finance_entries(id,kind,amount_toman,account_id,event_id,order_id,category,booked_at,reference,note,created_at,created_by) VALUES('11111111-1111-4111-8111-111111111108','refund',50000,2,102,'ord-team','refund',?,'REFUND-2','استرداد تیمی',?,?)").bind(d17, d17, ownerId),
    db.prepare("INSERT INTO finance_entries(id,kind,amount_toman,account_id,to_account_id,event_id,category,booked_at,reference,note,created_at,created_by) VALUES('11111111-1111-4111-8111-111111111109','transfer',400000,2,3,NULL,'transfer',?,'TRF-1','انتقال A به B',?,?)").bind(d18, d18, ownerId),
  ]);
}

test('Section 9 acceptance matrix matches exact totals, per-event, per-account, and late approval transition', async t => {
  const { db, store, request } = fixture();
  t.after(() => db.close());
  // Freeze time at 1405/09/20 12:00 Tehran
  t.mock.timers.enable({ apis: ['Date'], now: jTs('1405/09/20') * 1000 + 43200_000 });

  await seedAcceptanceFixtures(db, store);
  const auth = await cookie(db, 99);

  const sumRes = await request('/api/finance/summary?from=1405/09/01&to=1405/09/30', { headers: { Cookie: auth } });
  assert.equal(sumRes.status, 200);
  const sum = await sumRes.json();
  assert.equal(sum.totals.ticket_sales_toman, '940000');
  assert.equal(sum.totals.inflow_toman, '1540000');
  assert.equal(sum.totals.expense_toman, '370000');
  assert.equal(sum.totals.refund_toman, '120000');
  assert.equal(sum.totals.outflow_toman, '490000');
  assert.equal(sum.totals.net_toman, '1050000');
  assert.equal(sum.totals.unfulfilled_cash_toman, '200000');
  assert.equal(sum.totals.held_events_count, 1);

  assert.deepEqual(sum.follow_up_counts, {
    pending_receipts: 1,
    unfulfilled: 1,
    unassigned: 1,
    amount_mismatch: 1,
  });

  // Sum of trend buckets == totals
  const trendIn = sum.trend.reduce((a, b) => a + BigInt(b.inflow_toman), 0n);
  const trendOut = sum.trend.reduce((a, b) => a + BigInt(b.outflow_toman), 0n);
  const trendNet = sum.trend.reduce((a, b) => a + BigInt(b.net_toman), 0n);
  assert.equal(trendIn.toString(), '1540000');
  assert.equal(trendOut.toString(), '490000');
  assert.equal(trendNet.toString(), '1050000');

  // Account A & B
  const sumA = await (await request('/api/finance/summary?from=1405/09/01&to=1405/09/30&account_id=2', { headers: { Cookie: auth } })).json();
  assert.equal(sumA.totals.net_toman, '770000');
  assert.equal(sumA.totals.account_change_toman, '370000');

  const sumB = await (await request('/api/finance/summary?from=1405/09/01&to=1405/09/30&account_id=3', { headers: { Cookie: auth } })).json();
  assert.equal(sumB.totals.net_toman, '190000');
  assert.equal(sumB.totals.account_change_toman, '590000');

  // Events cashflow report (includes E1, E2, E3, none; seat/ticket counts without multiplication)
  const evCf = await (await request('/api/finance/events?section=cashflow&from=1405/09/01&to=1405/09/30', { headers: { Cookie: auth } })).json();
  const byId = new Map(evCf.items.map(e => [e.event_id, e]));
  assert.equal(byId.get(101).net_toman, '370000');
  assert.equal(byId.get(101).approved_orders_count, 3);
  assert.equal(byId.get(101).approved_seats_count, 4);
  assert.equal(byId.get(102).net_toman, '600000');
  assert.equal(byId.get(102).approved_orders_count, 1);
  assert.equal(byId.get(102).approved_seats_count, 3);
  assert.equal(byId.get(102).issued_tickets_count, 1);
  assert.equal(byId.get(102).checked_in_tickets_count, 1);
  assert.equal(byId.get(103).net_toman, '90000');
  assert.equal(byId.get(null).net_toman, '-10000');

  // Approve the unfulfilled expired order via existing approve-expired-payment endpoint
  const approveRes = await request('/api/orders/ord-unfulfilled/approve-expired-payment', {
    method: 'POST',
    headers: { Cookie: auth, Origin: 'https://example.test' },
    body: JSON.stringify({ confirmed: true }),
  });
  assert.equal(approveRes.status, 200);

  const sumAfter = await (await request('/api/finance/summary?from=1405/09/01&to=1405/09/30', { headers: { Cookie: auth } })).json();
  assert.equal(sumAfter.totals.ticket_sales_toman, '1120000');
  assert.equal(sumAfter.totals.inflow_toman, '1540000');
  assert.equal(sumAfter.totals.unfulfilled_cash_toman, '0');

  const unfulfilledDetail = await (await request('/api/finance/orders/ord-unfulfilled', { headers: { Cookie: auth } })).json();
  assert.equal(unfulfilledDetail.expected_amount_toman, '180000');
  assert.equal(unfulfilledDetail.amount_toman, '200000');
  assert.equal(unfulfilledDetail.actual_amount_toman, '200000');
  assert.equal(unfulfilledDetail.date_basis, 'bank_date');
});

test('bot and web approval paths produce one ledger row and changing event.price never alters history', async t => {
  const { db, env, store, request } = fixture();
  t.after(() => db.close());
  const firstDay = formatJalaliDate(tehranDateTime());

  await store.upsertUser({ id: 10, phone: '09151112233', full_name: 'خریدار اول' });
  await store.upsertUser({ id: 11, phone: '09151112244', full_name: 'خریدار دوم' });
  const event = await store.saveEvent({ name: 'کارگاه وب و بات', capacity: 5, max_per_user: 2, is_paid: true, price: 150000 });

  const { order: ordWeb } = await store.reserve(10, event.id, 1, 'k-web');
  await store.submitReceipt(ordWeb.id, 10, 'rcpt-web', 'photo', 'r-web');
  const { order: ordBot } = await store.reserve(11, event.id, 1, 'k-bot');
  await store.submitReceipt(ordBot.id, 11, 'rcpt-bot', 'photo', 'r-bot');

  const auth = await cookie(db, 99);
  // Web approval + duplicate web approval
  assert.equal((await request(`/api/orders/${ordWeb.id}/review`, {
    method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' }, body: JSON.stringify({ approve: true }),
  })).status, 200);
  assert.equal((await request(`/api/orders/${ordWeb.id}/review`, {
    method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' }, body: JSON.stringify({ approve: true }),
  })).status, 200);

  // Bot callback approval + duplicate callback
  const botCb = {
    update_id: 1,
    callback_query: { id: 'cb1', from: { id: 99 }, data: `r:${ordBot.id}:y`, message: { chat: { id: Number(env.VERIFICATION_CHAT) }, message_id: 500 } },
  };
  await handleUpdate(botCb, env, store);
  await handleUpdate({ ...botCb, update_id: 2 }, env, store);

  // Also test cross-order: web tries to re-approve bot-approved order
  await request(`/api/orders/${ordBot.id}/review`, {
    method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' }, body: JSON.stringify({ approve: true }),
  });

  // Change event price to 500,000 after orders approved!
  await store.saveEvent({ price: 500000 }, event.id);

  const dateRange = `from=${firstDay}&to=${formatJalaliDate(tehranDateTime())}`;
  const ledger = await (await request('/api/finance/entries?' + dateRange, { headers: { Cookie: auth } })).json();
  assert.equal(ledger.items.length, 2);
  assert.equal(ledger.items[0].amount_toman, '150000');
  assert.equal(ledger.items[1].amount_toman, '150000');

  const summary = await (await request('/api/finance/summary?' + dateRange, { headers: { Cookie: auth } })).json();
  assert.equal(summary.totals.ticket_sales_toman, '300000');
  assert.equal(summary.totals.inflow_toman, '300000');
  assert.equal((await store.getOrder(ordWeb.id)).tickets.length, 1);
  assert.equal((await store.getOrder(ordBot.id)).tickets.length, 1);
});

test('event tariff breakdown counts paid orders and follows the financial filters', async t => {
  const { db, store, request } = fixture();
  t.after(() => db.close());
  await seedAcceptanceFixtures(db, store);
  db.exec(`
    UPDATE orders SET event_id=101, pricing_group='fum_student' WHERE id='ord-unfulfilled';
    UPDATE orders SET pricing_group='general' WHERE id IN ('ord-rej','ord-pend');
  `);
  const auth = await cookie(db, 99);

  const getEvent = async (section, filters = 'to=1405/09/30') => {
    const response = await request(`/api/finance/events?section=${section}&event_id=101&from=1405/09/01&${filters}`, {
      headers: { Cookie: auth },
    });
    assert.equal(response.status, 200);
    const { items } = await response.json();
    assert.equal(items.length, 1);
    return items[0];
  };

  const breakdown = {
    fum_student: { payment_count: 1, amount_toman: '200000' },
    general: { payment_count: 1, amount_toman: '160000' },
    fixed: { payment_count: 1, amount_toman: '240000' },
  };
  for (const section of ['calendar', 'cashflow']) {
    const event = await getEvent(section);
    assert.equal(event.pricing_mode, 'fixed');
    assert.equal(event.ticket_cash_toman, '600000');
    assert.equal(event.approved_seats_count, 4);
    assert.deepEqual(event.ticket_cash_by_tariff, breakdown);
  }

  const filtered = await getEvent('cashflow', 'to=1405/09/30&account_id=2');
  assert.deepEqual(filtered.ticket_cash_by_tariff, { general: breakdown.general, fixed: breakdown.fixed });
  const beforeReceipt = await getEvent('calendar', 'to=1405/09/10');
  assert.deepEqual(beforeReceipt.ticket_cash_by_tariff, { general: breakdown.general, fixed: breakdown.fixed });

  db.exec(`
    UPDATE orders SET fum_student_entrance_year=1405 WHERE id='ord-unfulfilled';
    UPDATE events SET pricing_mode='differentiated', fum_student_entrance_year=1406 WHERE id=101;
  `);
  const historical = await getEvent('cashflow');
  assert.equal(historical.fum_student_entrance_year, 1406);
  assert.deepEqual(historical.ticket_cash_by_tariff, {
    fum_student_1405: breakdown.fum_student, general: breakdown.general, fixed: breakdown.fixed,
  });
  const empty = await getEvent('calendar', 'to=1405/09/10&account_id=3');
  assert.equal(empty.pricing_mode, 'differentiated');
  assert.equal(empty.ticket_cash_toman, '0');
  assert.deepEqual(empty.ticket_cash_by_tariff, {});
});

test('verify_without_ticket works at full capacity and preserves cash row on subsequent approval', async t => {
  const { db, store, request } = fixture();
  t.after(() => db.close());
  t.mock.timers.enable({ apis: ['Date'], now: (jTs('1405/09/15') + 3600) * 1000 });

  await store.upsertUser({ id: 1, phone: '09150001111' });
  await store.upsertUser({ id: 2, phone: '09150002222' });
  const event = await store.saveEvent({ name: 'رویداد پر', capacity: 1, max_per_user: 1, is_paid: true, price: 180000 });
  const { order: expiredOrd } = await store.reserve(1, event.id, 1, 'exp-1');
  await db.prepare("UPDATE orders SET status='expired', expires_at=1 WHERE id=?").bind(expiredOrd.id).run();
  // Fill remaining capacity with user 2!
  const { order: fullOrd } = await store.reserve(2, event.id, 1, 'fill-1');
  await store.submitReceipt(fullOrd.id, 2, 'rcpt-fill');
  await store.reviewOrder(fullOrd.id, true, 99);
  assert.equal((await store.getEvent(event.id)).remaining, 0);

  const auth = await cookie(db, 99);
  const acc = await (await request('/api/finance/accounts', {
    method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' }, body: JSON.stringify({ name: 'بانک', kind: 'bank' }),
  })).json();

  // Verify without ticket succeeds even with capacity full
  const verRes = await request(`/api/finance/orders/${expiredOrd.id}/cash`, {
    method: 'PATCH',
    headers: { Cookie: auth, Origin: 'https://example.test' },
    body: JSON.stringify({
      mode: 'verify_without_ticket',
      expected_revision: 0,
      account_id: acc.id,
      received_date: '1405/09/14',
      actual_amount_toman: '200٬000',
      reference: 'BNK-99',
      reason: 'ظرفیت پر بود ولی واریز شده',
    }),
  });
  assert.equal(verRes.status, 200);
  const detail = await verRes.json();
  assert.equal(detail.reconciliation_status, 'unfulfilled');
  assert.equal(detail.amount_toman, '200000');

  // Second verify_without_ticket returns 409
  const ver2 = await request(`/api/finance/orders/${expiredOrd.id}/cash`, {
    method: 'PATCH',
    headers: { Cookie: auth, Origin: 'https://example.test' },
    body: JSON.stringify({
      mode: 'verify_without_ticket',
      expected_revision: 0,
      account_id: acc.id,
      received_date: '1405/09/14',
      actual_amount_toman: 200000,
      reference: 'BNK-99',
      reason: 'دوباره',
    }),
  });
  assert.equal(ver2.status, 409);

  // Late payment approval fails when capacity is full (EVENT_FULL) without losing cash record
  const lateFail = await request(`/api/orders/${expiredOrd.id}/approve-expired-payment`, {
    method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' }, body: JSON.stringify({ confirmed: true }),
  });
  assert.equal(lateFail.status, 409);

  // Increase capacity and approve -> preserves row_id and actual_amount_toman
  await store.saveEvent({ capacity: 2 }, event.id);
  const lateOk = await request(`/api/orders/${expiredOrd.id}/approve-expired-payment`, {
    method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' }, body: JSON.stringify({ confirmed: true }),
  });
  assert.equal(lateOk.status, 200);
  const afterDetail = await (await request(`/api/finance/orders/${expiredOrd.id}`, { headers: { Cookie: auth } })).json();
  assert.equal(afterDetail.amount_toman, '200000');
  assert.equal(afterDetail.received_date, '1405/09/14');
  assert.equal(afterDetail.status, 'approved');
});

test('auth, role enforcement, feature gate, revocation, /finance bot command, and ticket links', async t => {
  const { db, env, store, request } = fixture({ financeEnabled: '1' });
  t.after(() => db.close());

  await store.setAdmin(200, 'admin');
  await store.setAdmin(201, 'checkin');

  // Group /finance sends no link/OTP/numbers
  await handleUpdate({
    update_id: 10,
    message: { from: { id: 99 }, chat: { id: -1001, type: 'group' }, text: '/finance' },
  }, env, store);
  const grpOut = await store.all("SELECT payload FROM outbox WHERE dedupe_key LIKE 'update:10:%'");
  assert.equal(grpOut.length, 1);
  const grpPayload = JSON.parse(grpOut[0].payload);
  assert.equal(grpPayload.text, 'این دستور را در گفت‌وگوی خصوصی با ربات بفرستید.');
  assert.equal(grpPayload.reply_markup, undefined);

  // Private /finance for checkin denied; for admin issues OTP with view=finance
  await handleUpdate({
    update_id: 11,
    message: { from: { id: 201 }, chat: { id: 201, type: 'private' }, text: '/finance' },
  }, env, store);
  const chkMsg = JSON.parse((await store.one("SELECT payload FROM outbox WHERE dedupe_key='update:11:reply'")).payload);
  assert.match(chkMsg.text, /فقط برای مدیران/);

  await handleUpdate({
    update_id: 12,
    message: { from: { id: 200 }, chat: { id: 200, type: 'private' }, text: '/finance' },
  }, env, store);
  const admMsg = JSON.parse((await store.one("SELECT payload FROM outbox WHERE dedupe_key='update:12:reply'")).payload);
  assert.match(admMsg.reply_markup.inline_keyboard[0][0].url, /\/admin#login=[a-f0-9]{64}&view=finance$/);

  // /help and /admin_help include /finance for admin when enabled
  await handleUpdate({ update_id: 13, message: { from: { id: 200 }, chat: { id: 200, type: 'private' }, text: '/admin_help' } }, env, store);
  assert.match(JSON.parse((await store.one("SELECT payload FROM outbox WHERE dedupe_key='update:13:reply'")).payload).text, /\/finance/);

  // HTTP auth checks
  assert.equal((await request('/api/finance/summary')).status, 401);
  const chkCookie = await cookie(db, 201);
  assert.equal((await request('/api/finance/summary', { headers: { Cookie: chkCookie } })).status, 403);
  const chkMe = await (await request('/api/me', { headers: { Cookie: chkCookie } })).json();
  assert.equal('finance_enabled' in chkMe, false);

  const admCookie = await cookie(db, 200);
  const admMe = await (await request('/api/me', { headers: { Cookie: admCookie } })).json();
  assert.equal(admMe.finance_enabled, true);

  // Admin cannot create account or download finance backup (403)
  assert.equal((await request('/api/finance/accounts', {
    method: 'POST', headers: { Cookie: admCookie, Origin: 'https://example.test' }, body: JSON.stringify({ name: 'حساب', kind: 'bank' }),
  })).status, 403);
  assert.equal((await request('/api/finance/backup.json', { headers: { Cookie: admCookie } })).status, 403);

  // Cross-origin write -> 403
  const ownCookie = await cookie(db, 99);
  assert.equal((await request('/api/finance/accounts', {
    method: 'POST', headers: { Cookie: ownCookie, Origin: 'https://evil.test' }, body: JSON.stringify({ name: 'حساب', kind: 'bank' }),
  })).status, 403);

  // Role revocation immediately blocks existing session
  await store.removeAdmin(200);
  assert.equal((await request('/api/finance/summary', { headers: { Cookie: admCookie } })).status, 401);

  // Expired/used token fails, /ticket route remains valid
  const tok = await createLoginCode(db, 99);
  assert.equal((await request('/api/session', { method: 'POST', headers: { Origin: 'https://example.test' }, body: JSON.stringify({ token: tok }) })).status, 200);
  assert.equal((await request('/api/session', { method: 'POST', headers: { Origin: 'https://example.test' }, body: JSON.stringify({ token: tok }) })).status, 401);

  // Feature disabled -> 404 for /api/finance/* and no OTP for /finance
  env.FINANCE_ENABLED = '0';
  assert.equal((await request('/api/finance/summary', { headers: { Cookie: ownCookie } })).status, 404);
  const ownMeOff = await (await request('/api/me', { headers: { Cookie: ownCookie } })).json();
  assert.equal(ownMeOff.finance_enabled, false);
  const codesBefore = (await store.one('SELECT COUNT(*) AS n FROM login_codes')).n;
  await handleUpdate({ update_id: 14, message: { from: { id: 99 }, chat: { id: 99, type: 'private' }, text: '/finance' } }, env, store);
  assert.equal((await store.one('SELECT COUNT(*) AS n FROM login_codes')).n, codesBefore);
});

test('full reconciled refund cancels unused tickets once while preserving received cash',async t=>{
  const {db,store,request}=fixture();t.after(()=>db.close());
  const event=await store.saveEvent({name:'Refund fixture',capacity:1,is_paid:true,price:100000});
  await store.upsertUser({id:1});
  const {order}=await store.reserve(1,event.id,1,'refund-cancel');
  await store.submitReceipt(order.id,1,'receipt');await store.reviewOrder(order.id,true,99);
  const auth=await cookie(db,99);
  const path='/api/finance/orders/'+order.id+'/cancel-refunded';
  const call=()=>request(path,{method:'POST',headers:{Cookie:auth,Origin:'https://example.test'},body:'{}'});
  assert.equal((await call()).status,409);
  const at=Math.floor(Date.now()/1000);
  await store.run("INSERT INTO finance_accounts(id,name,kind,created_by) VALUES(2,'Bank','bank',99)");
  await store.run("INSERT INTO finance_order_cash(order_id,account_id,received_at,actual_amount_toman,reference,matched_at,matched_by) VALUES(?,2,?,100000,'bank-ref',?,99)",order.id,at,at);
  await store.run("INSERT INTO finance_entries(id,kind,amount_toman,account_id,event_id,order_id,category,booked_at,reference,note,created_by) VALUES(?, 'refund',100000,2,?,?,'refund',?,'refund-ref','returned',99)",crypto.randomUUID(),event.id,order.id,at);
  const [ticket]=await store.getTicketsByOrder(order.id);
  await store.checkIn(ticket.token,99);
  assert.equal((await call()).status,409);
  await store.undoCheckIn(ticket.token,99);
  const responses=await Promise.all([call(),call()]);
  assert.ok(responses.every(r=>r.status===200));
  assert.deepEqual((await Promise.all(responses.map(r=>r.json()))).map(x=>x.duplicate).sort(),[false,true]);
  assert.equal((await store.getOrder(order.id)).status,'cancelled');
  assert.ok((await store.one('SELECT verified_at FROM finance_order_cash WHERE order_id=?',order.id)).verified_at);
  assert.equal((await store.getEvent(event.id)).remaining,1);
  assert.equal((await store.all("SELECT 1 FROM finance_audit WHERE action='order.cancel_refunded'")).length,1);
  const detail=await new FinanceStore(db).getOrderDetail(order.id);
  assert.equal(detail.amount_toman,'100000');
  assert.equal(detail.refunded_toman,'100000');
  assert.equal(detail.refundable_toman,'0');
});
test('idempotency, conflict, concurrent refunds, CAS revision, unmatch, and validation', async t => {
  const { db, store, request } = fixture();
  t.after(() => db.close());
  t.mock.timers.enable({ apis: ['Date'], now: (jTs('1405/09/20') + 3600) * 1000 });

  await store.upsertUser({ id: 1, phone: '09151110000' });
  const ev = await store.saveEvent({ name: 'رویداد تست', capacity: 5, is_paid: true, price: 100000 });
  const { order } = await store.reserve(1, ev.id, 1, 'ord-1');
  await store.submitReceipt(order.id, 1, 'r1');
  await store.reviewOrder(order.id, true, 99);

  const auth = await cookie(db, 99);
  const acc = await (await request('/api/finance/accounts', {
    method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' }, body: JSON.stringify({ name: 'بانک اول', kind: 'bank' }),
  })).json();

  // Amount validation rejections
  for (const badAmt of ['100.5', '-100', '+100', '1e5', '100 ریال', '1234,567', '0']) {
    const r = await request('/api/finance/entries', {
      method: 'POST',
      headers: { Cookie: auth, Origin: 'https://example.test' },
      body: JSON.stringify({ id: crypto.randomUUID(), kind: 'expense', amount_toman: badAmt, date: '1405/09/10', account_id: acc.id, category: 'venue', note: 'تست' }),
    });
    assert.equal(r.status, 400, `Expected 400 for amount ${badAmt}`);
  }
  // Future date rejected
  assert.equal((await request('/api/finance/entries', {
    method: 'POST',
    headers: { Cookie: auth, Origin: 'https://example.test' },
    body: JSON.stringify({ id: crypto.randomUUID(), kind: 'expense', amount_toman: '10٬000', date: '1405/09/21', account_id: acc.id, category: 'venue', note: 'فردا' }),
  })).status, 400);

  // Idempotent retry & conflict
  const reqId = crypto.randomUUID();
  const payload = { id: reqId, kind: 'expense', amount_toman: '۲۵٬۰۰۰', date: '1405/09/10', account_id: acc.id, event_id: ev.id, category: 'venue', reference: 'INV-1', note: 'هزینه سالن' };
  const c1 = await request('/api/finance/entries', { method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' }, body: JSON.stringify(payload) });
  assert.equal(c1.status, 201);
  const c2 = await request('/api/finance/entries', { method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' }, body: JSON.stringify(payload) });
  assert.equal(c2.status, 200);
  assert.equal((await store.all('SELECT id FROM finance_audit WHERE target_id=?', reqId)).length, 1);

  const cConflict = await request('/api/finance/entries', {
    method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' }, body: JSON.stringify({ ...payload, amount_toman: '30000' }),
  });
  assert.equal(cConflict.status, 409);

  // Reversal + double reversal 409
  const revId = crypto.randomUUID();
  const rev1 = await request(`/api/finance/entries/${reqId}/reverse`, {
    method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' }, body: JSON.stringify({ id: revId, reason: 'اشتباه' }),
  });
  assert.equal(rev1.status, 201);
  assert.equal((await request(`/api/finance/entries/${reqId}/reverse`, {
    method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' }, body: JSON.stringify({ id: revId, reason: 'اشتباه' }),
  })).status, 200);
  assert.equal((await request(`/api/finance/entries/${reqId}/reverse`, {
    method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' }, body: JSON.stringify({ id: crypto.randomUUID(), reason: 'برگشت دوم' }),
  })).status, 409);

  // Concurrent refunds exceeding cap: only one wins
  const [rf1, rf2] = await Promise.all([
    request('/api/finance/entries', {
      method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' },
      body: JSON.stringify({ id: crypto.randomUUID(), kind: 'refund', order_id: order.id, account_id: acc.id, date: '1405/09/15', amount_toman: 70000, reference: 'RF1', note: 'اول' }),
    }),
    request('/api/finance/entries', {
      method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' },
      body: JSON.stringify({ id: crypto.randomUUID(), kind: 'refund', order_id: order.id, account_id: acc.id, date: '1405/09/15', amount_toman: 70000, reference: 'RF2', note: 'دوم' }),
    }),
  ]);
  assert.deepEqual([rf1.status, rf2.status].sort(), [201, 409]);

  // Match order & try reducing cash below 70,000 -> 409
  const m1 = await request(`/api/finance/orders/${order.id}/cash`, {
    method: 'PATCH', headers: { Cookie: auth, Origin: 'https://example.test' },
    body: JSON.stringify({ mode: 'match', expected_revision: 0, account_id: acc.id, received_date: '1405/09/10', reference: 'M-1', note: 'تطبیق', matched: true }),
  });
  assert.equal(m1.status, 200);

  // Stale revision -> 409
  assert.equal((await request(`/api/finance/orders/${order.id}/cash`, {
    method: 'PATCH', headers: { Cookie: auth, Origin: 'https://example.test' },
    body: JSON.stringify({ mode: 'match', expected_revision: 0, account_id: acc.id, received_date: '1405/09/10', reference: 'M-2', reason: 'stale', matched: true }),
  })).status, 409);

  // Reduce actual_amount_toman below 70,000 refund -> 409
  assert.equal((await request(`/api/finance/orders/${order.id}/cash`, {
    method: 'PATCH', headers: { Cookie: auth, Origin: 'https://example.test' },
    body: JSON.stringify({ mode: 'match', expected_revision: 1, account_id: acc.id, received_date: '1405/09/10', actual_amount_toman: 50000, reference: 'M-1', reason: 'کاهش اشتباه', matched: true }),
  })).status, 409);

  // Unmatch clears matched_at without clearing received_date/reference
  const unm = await request(`/api/finance/orders/${order.id}/cash`, {
    method: 'PATCH', headers: { Cookie: auth, Origin: 'https://example.test' },
    body: JSON.stringify({ mode: 'match', expected_revision: 1, matched: false, reason: 'بازبینی مجدد سند' }),
  });
  assert.equal(unm.status, 200);
  const unmData = await unm.json();
  assert.equal(unmData.matched_at, null);
  assert.equal(unmData.received_date, '1405/09/10');
  assert.equal(unmData.reference, 'M-1');
});

test('Tehran DST boundaries, Esfand/Nowruz range, trend bucketing, and search normalization', async t => {
  const { db, store, request } = fixture();
  t.after(() => db.close());

  // 1401/01/01..1401/01/03 in Tehran (historical DST spring-forward at 1401/01/02 00:00 -> 01:00)
  const dEsfandEnd = jTs('1400/12/29');
  const dNowruz1 = jTs('1401/01/01');
  const dNowruz2 = jTs('1401/01/02'); // DST transition day
  const dNowruz3 = jTs('1401/01/03');
  assert.equal(dNowruz3 - dNowruz2, 23 * 3600); // 23-hour day in Tehran!
  assert.equal(dNowruz2 - dNowruz1, 24 * 3600);
  assert.equal(dNowruz1 - dEsfandEnd, 24 * 3600);

  // Monthly buckets when > 31 days
  const mBuckets = buildTrendBuckets(parseJalaliYmd('1404/12/15'), parseJalaliYmd('1405/01/20'), 35);
  assert.equal(mBuckets.length, 2);
  assert.equal(mBuckets[0].from, '1404/12/15');
  assert.equal(mBuckets[0].to, '1404/12/29');
  assert.equal(mBuckets[1].from, '1405/01/01');
  assert.equal(mBuckets[1].to, '1405/01/20');

  const auth = await cookie(db, 99);
  const acc = await (await request('/api/finance/accounts', {
    method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' }, body: JSON.stringify({ name: 'حساب اصلی', kind: 'bank' }),
  })).json();
  const ev = await store.saveEvent({ name: 'رویداد نوروزی', capacity: 10, max_per_user: 5, is_paid: true, price: 50000 });
  await store.upsertUser({ id: 1, phone: '09151111111' });

  // Boundary orders: one at exact start of 1405/09/01, one at exact start of 1405/10/01 (excluded from 1405/09/01..1405/09/30)
  const tStart = jTs('1405/09/01');
  const tEndExcl = jTs('1405/10/01');
  await db.batch([
    db.prepare("INSERT INTO orders(id,request_key,user_id,event_id,quantity,unit_price,status,reviewed_at,created_at,updated_at) VALUES('b-in','bk-1',1,?,1,50000,'approved',?,?,?)").bind(ev.id, tStart, tStart, tStart),
    db.prepare("INSERT INTO orders(id,request_key,user_id,event_id,quantity,unit_price,status,reviewed_at,created_at,updated_at) VALUES('b-out','bk-2',1,?,1,50000,'approved',?,?,?)").bind(ev.id, tEndExcl, tEndExcl, tEndExcl),
  ]);

  const bSum = await (await request('/api/finance/summary?from=1405/09/01&to=1405/09/30', { headers: { Cookie: auth } })).json();
  assert.equal(bSum.totals.inflow_toman, '50000');

  // Arabic/Persian chars & wildcard escaping in search
  await request('/api/finance/entries', {
    method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' },
    body: JSON.stringify({ id: crypto.randomUUID(), kind: 'income', amount_toman: 12000, date: '1405/09/05', account_id: acc.id, category: 'donation', reference: 'كود-۱۲۳', note: '100%_تست' }),
  });
  // Search with Persian ک and Latin 123
  const qRes1 = await (await request('/api/finance/entries?from=1405/09/01&to=1405/09/30&q=' + encodeURIComponent('کود-123'), { headers: { Cookie: auth } })).json();
  assert.equal(qRes1.items.length, 1);
  // Wildcard '%' must not match everything
  const qRes2 = await (await request('/api/finance/entries?from=1405/09/01&to=1405/09/30&q=' + encodeURIComponent('100%_تست'), { headers: { Cookie: auth } })).json();
  assert.equal(qRes2.items.length, 1);
  const qRes3 = await (await request('/api/finance/entries?from=1405/09/01&to=1405/09/30&q=' + encodeURIComponent('%%%'), { headers: { Cookie: auth } })).json();
  assert.equal(qRes3.items.length, 0);

  // Range > 366 days -> 400
  assert.equal((await request('/api/finance/summary?from=1404/01/01&to=1405/09/30', { headers: { Cookie: auth } })).status, 400);
});

test('CSV formula safety, numeric columns, and full backup/restore parity with Telegram exclusion', async t => {
  const { db, env, store, request } = fixture();
  t.after(() => db.close());
  t.mock.timers.enable({ apis: ['Date'], now: (jTs('1405/09/20') + 3600) * 1000 });

  await seedAcceptanceFixtures(db, store);
  const auth = await cookie(db, 99);

  // Add formula-injection test entry
  await request('/api/finance/entries', {
    method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' },
    body: JSON.stringify({ id: crypto.randomUUID(), kind: 'expense', amount_toman: 1000, date: '1405/09/18', account_id: 2, category: 'other_expense', reference: ' =cmd|calc', note: '=1+1' }),
  });

  const csvRes = await request('/api/finance/export.csv?from=1405/09/01&to=1405/09/30', { headers: { Cookie: auth } });
  assert.equal(csvRes.status, 200);
  const csvBytes = new Uint8Array(await csvRes.arrayBuffer());
  assert.deepEqual([...csvBytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const csvText = new TextDecoder('utf-8', { ignoreBOM: true }).decode(csvBytes);
  assert.ok(csvText.startsWith('\uFEFF'));
  assert.match(csvText, /"'=cmd\|calc"/);
  assert.match(csvText, /"'=1\+1"/);
  // Server-generated negative signed_cash_toman stays raw numeric (without ')
  assert.match(csvText, /"-260000"/);
  assert.equal(csvText.includes('rcpt-1'), false);

  const rawCsv = csv(
    [{ text: ' =cmd', num: '-25000', fakeNum: ' =1+1' }],
    ['text', 'num', 'fakeNum'],
    { numericColumns: ['num', 'fakeNum'] },
  );
  assert.match(rawCsv, /"' =cmd"/);
  assert.match(rawCsv, /"-25000"/);
  assert.match(rawCsv, /"' =1\+1"/);

  // Backup endpoint & S3/Telegram backup isolation
  let s3Body;
  t.mock.method(globalThis, 'fetch', async (_url, opts) => {
    s3Body = opts.body;
    return new Response(null, { status: 200 });
  });
  await runBackup({
    ...env,
    BACKUP_CHAT: '-100888',
    S3_BUCKET: 'priv',
    S3_ENDPOINT: 'https://s3.example.test',
    S3_ACCESS_KEY_ID: 'id',
    S3_SECRET_ACCESS_KEY: 'sec',
  }, 'fin-test');

  const s3Json = JSON.parse(s3Body);
  assert.ok('finance_entries' in s3Json.tables);
  const tgPayload = JSON.parse((await store.one("SELECT payload FROM outbox WHERE method='sendDocument'")).payload);
  const tgJson = JSON.parse(tgPayload._documentText);
  for (const tbl of ['finance_accounts', 'finance_order_cash', 'finance_entries', 'finance_event_outcomes', 'finance_audit']) {
    assert.equal(tbl in tgJson.tables, false);
  }

  // Restore via scripts/restore-backup.py and compare summary totals
  const finBackupRes = await request('/api/finance/backup.json', { headers: { Cookie: auth } });
  assert.equal(finBackupRes.status, 200);
  const backupJsonText = await finBackupRes.text();

  const dir = mkdtempSync(join(tmpdir(), 'fin-restore-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const srcPath = join(dir, 'backup.json');
  const outSqlPath = join(dir, 'restore.sql');
  writeFileSync(srcPath, backupJsonText);

  const py = spawnSync('python', [fileURLToPath(new URL('../scripts/restore-backup.py', import.meta.url)), srcPath, outSqlPath], { encoding: 'utf8' });
  assert.equal(py.status, 0, py.stderr);

  const restored = createDatabase();
  t.after(() => restored.close());
  restored.exec(schema);
  restored.exec(readFileSync(outSqlPath, 'utf8'));
  const integrity = restored.native.prepare('PRAGMA integrity_check').all();
  assert.equal(integrity.length, 1);
  assert.equal(integrity[0].integrity_check, 'ok');
  assert.equal(restored.native.prepare('PRAGMA foreign_key_check').get(), undefined);

  const beforeSummary = await new FinanceStore(db).summary(new URLSearchParams('from=1405/09/01&to=1405/09/30'));
  const afterSummary = await new FinanceStore(restored).summary(new URLSearchParams('from=1405/09/01&to=1405/09/30'));
  assert.deepEqual(afterSummary.totals, beforeSummary.totals);
});

test('event archiving preserves financial history and deactivating account preserves reversals', async t => {
  const { db, store, request } = fixture();
  t.after(() => db.close());
  t.mock.timers.enable({ apis: ['Date'], now: (jTs('1405/09/20') + 3600) * 1000 });

  const auth = await cookie(db, 99);
  const acc = await (await request('/api/finance/accounts', {
    method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' }, body: JSON.stringify({ name: 'حساب موقت', kind: 'cash' }),
  })).json();
  const ev = await store.saveEvent({ name: 'رویداد قابل بایگانی', capacity: 5, starts_at: '2026-12-01T10:00:00Z' });

  const entryId = crypto.randomUUID();
  await request('/api/finance/entries', {
    method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' },
    body: JSON.stringify({ id: entryId, kind: 'expense', amount_toman: 80000, date: '1405/09/10', account_id: acc.id, event_id: ev.id, category: 'venue', note: 'هزینه' }),
  });
  await request(`/api/finance/events/${ev.id}/outcome`, {
    method: 'PATCH', headers: { Cookie: auth, Origin: 'https://example.test' },
    body: JSON.stringify({ outcome: 'held', note: 'برگزار شد', expected_revision: 0 }),
  });

  // Delete event -> archives instead of cascading delete
  assert.equal((await request(`/api/events/${ev.id}`, { method: 'DELETE', headers: { Cookie: auth, Origin: 'https://example.test' } })).status, 200);
  // Deactivate account -> cannot use in new entry, CAN reverse existing entry
  assert.equal((await request(`/api/finance/accounts/${acc.id}`, {
    method: 'PATCH', headers: { Cookie: auth, Origin: 'https://example.test' },
    body: JSON.stringify({ name: acc.name, active: false, expected_name: acc.name, expected_active: true }),
  })).status, 200);
  assert.equal((await request('/api/finance/entries', {
    method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' },
    body: JSON.stringify({ id: crypto.randomUUID(), kind: 'expense', amount_toman: 1000, date: '1405/09/11', account_id: acc.id, category: 'venue', note: 'رد شود' }),
  })).status, 400);
  assert.equal((await request(`/api/finance/entries/${entryId}/reverse`, {
    method: 'POST', headers: { Cookie: auth, Origin: 'https://example.test' },
    body: JSON.stringify({ id: crypto.randomUUID(), reason: 'اصلاح با حساب غیرفعال' }),
  })).status, 201);

  const evReport = await (await request('/api/finance/events?section=cashflow&from=1405/09/01&to=1405/09/30', { headers: { Cookie: auth } })).json();
  assert.equal(evReport.items[0].archived, true);
  assert.equal(evReport.items[0].net_toman, '0');
});

test('10,000 orders and 2,500 manual entries query plan uses indexes and responds fast', async t => {
  const { db, request } = fixture();
  t.after(() => db.close());
  t.mock.timers.enable({ apis: ['Date'], now: (jTs('1405/09/25') + 3600) * 1000 });

  const baseTs = jTs('1405/01/01');
  const decStart = jTs('1405/09/01');
  db.native.exec('BEGIN IMMEDIATE');
  const insUser = db.native.prepare("INSERT INTO users(id,phone,full_name) VALUES(?,?,?)");
  for (let u = 1; u <= 200; u++) insUser.run(u, `0915000${String(u).padStart(4, '0')}`, `کاربر ${u}`);
  db.native.prepare("INSERT INTO events(id,name,capacity,max_per_user,is_paid,price) VALUES(1,'رویداد بزرگ',20000,100,1,10000)").run();
  db.native.prepare("INSERT INTO finance_accounts(id,name,kind,active) VALUES(2,'حساب بانک','bank',1)").run();
  const insOrder = db.native.prepare("INSERT INTO orders(id,request_key,user_id,event_id,quantity,unit_price,status,reviewed_by,reviewed_at,created_at,updated_at) VALUES(?,?,?,1,1,10000,'approved',99,?,?,?)");
  for (let i = 0; i < 10000; i++) {
    const ts = i < 9500 ? baseTs + (i * 1800) : decStart + ((i - 9500) * 600);
    insOrder.run(`o-${i}`, `rk-${i}`, (i % 200) + 1, ts, ts, ts);
  }
  const insEntry = db.native.prepare("INSERT INTO finance_entries(id,kind,amount_toman,account_id,event_id,category,booked_at,reference,note,created_at,created_by) VALUES(?,'expense',5000,2,1,'venue',?,'','هزینه آزمایشی',?,99)");
  for (let i = 0; i < 2500; i++) {
    const ts = i < 2300 ? baseTs + (i * 7200) : decStart + ((i - 2300) * 1200);
    insEntry.run(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, ts, ts);
  }
  db.native.exec('COMMIT');
  db.native.exec('ANALYZE');

  // Verify EXPLAIN QUERY PLAN does not scan orders table without index
  const finStore = new FinanceStore(db);
  const { sql, args } = finStore.buildLedgerQuery(new URLSearchParams('from=1405/09/01&to=1405/09/30'));
  const plan = db.native.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map(r => r.detail).join('\n');
  assert.match(plan, /orders_finance_approved/);
  assert.match(plan, /finance_entries_booked/);
  assert.doesNotMatch(plan, /\bSCAN (?:o|orders)\b/);

  const auth = await cookie(db, 99);
  const t0 = performance.now();
  const sumRes = await request('/api/finance/summary?from=1405/09/01&to=1405/09/30', { headers: { Cookie: auth } });
  const listRes = await request('/api/finance/entries?from=1405/09/01&to=1405/09/30&limit=50', { headers: { Cookie: auth } });
  const elapsedMs = performance.now() - t0;
  console.info(`# 10k-row finance summary+entries elapsed: ${elapsedMs.toFixed(1)}ms`);
  console.info(`# EXPLAIN QUERY PLAN:\n# ${plan.replace(/\n/g, '\n# ')}`);
  assert.equal(sumRes.status, 200);
  assert.equal(listRes.status, 200);
  assert.equal((await sumRes.json()).totals.ticket_sales_toman, String(500 * 10000));
  assert.ok(elapsedMs < 1000, `Expected fast response, took ${elapsedMs}ms`);
});
