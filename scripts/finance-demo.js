import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '../src/sqlite.js';
import { createLoginCode, ownerIds } from '../src/auth.js';
import { parseJalaliYmd, tehranDayStartSeconds } from '../src/finance.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const loginOnly = process.argv.includes('--login-only');
const demoMarker = 'robotics-society-finance-demo-v1';
const previousDemoMarker = 'siahe-finance-demo-v1';

const rawDbPath = process.env.DB_PATH;
if (!rawDbPath) {
  console.error('Error: DB_PATH must be explicitly set to a dedicated demo SQLite path.');
  process.exit(1);
}
const dbPath = resolve(rawDbPath);
const defaultProdPath = resolve(root, 'data/robotics-society.sqlite');
if (dbPath === defaultProdPath) {
  console.error('Error: Refusing to run finance demo against default data/robotics-society.sqlite.');
  process.exit(1);
}

const publicUrl = String(process.env.PUBLIC_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
const parsedUrl = new URL(publicUrl);
if (!['127.0.0.1', 'localhost'].includes(parsedUrl.hostname)) {
  console.error('Error: finance-demo.js only issues login links for localhost / 127.0.0.1.');
  process.exit(1);
}

const owners = ownerIds(process.env);
const ownerId = Number(owners[0] || '900001');
if (!Number.isSafeInteger(ownerId) || ownerId <= 0) {
  console.error('Error: OWNER_IDS must contain a valid numeric Telegram user ID.');
  process.exit(1);
}

if (loginOnly) {
  if (!existsSync(dbPath)) {
    console.error('Error: Demo database does not exist yet at DB_PATH.');
    process.exit(1);
  }
  const db = createDatabase(dbPath);
  try {
    const marker = await db.prepare('SELECT marker FROM _finance_demo_marker WHERE marker IN (?,?)')
      .bind(demoMarker, previousDemoMarker).first().catch(() => null);
    if (!marker) {
      console.error('Error: Target database is not a Robotics Society finance demo database.');
      process.exit(1);
    }
    const token = await createLoginCode(db, ownerId);
    console.log(`${publicUrl}/admin#login=${token}&view=finance`);
  } finally {
    db.close();
  }
  process.exit(0);
}

if ([dbPath, `${dbPath}-wal`, `${dbPath}-shm`, `${dbPath}-journal`].some(existsSync)) {
  console.error(`Error: DB_PATH already exists (${dbPath}). Provide a fresh DB_PATH or use --login-only.`);
  process.exit(1);
}

const db = createDatabase(dbPath);
try {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations(name TEXT PRIMARY KEY)');
  for (const filename of readdirSync(resolve(root, 'migrations')).filter(x => x.endsWith('.sql')).sort()) {
    db.native.exec('BEGIN IMMEDIATE');
    try {
      db.exec(readFileSync(resolve(root, 'migrations', filename), 'utf8'));
      db.native.prepare('INSERT INTO schema_migrations(name) VALUES(?)').run(filename);
      db.native.exec('COMMIT');
    } catch (error) {
      db.native.exec('ROLLBACK');
      throw error;
    }
  }

  const ts = jDate => tehranDayStartSeconds(parseJalaliYmd(jDate));
  const d02 = ts('1405/09/02');
  const d04 = ts('1405/09/04');
  const d05 = ts('1405/09/05');
  const d07 = ts('1405/09/07');
  const d08 = ts('1405/09/08');
  const d10 = ts('1405/09/10');
  const d12 = ts('1405/09/12');
  const d14 = ts('1405/09/14');
  const d15 = ts('1405/09/15');
  const d16 = ts('1405/09/16');
  const d17 = ts('1405/09/17');
  const d18 = ts('1405/09/18');

  db.exec(`
    CREATE TABLE _finance_demo_marker (marker TEXT PRIMARY KEY, created_at INTEGER NOT NULL);
  `);

  await db.batch([
      db.prepare('INSERT INTO _finance_demo_marker(marker, created_at) VALUES(?, unixepoch())').bind(demoMarker),
      db.prepare("INSERT INTO places(id, name, address, capacity) VALUES(1, 'تالار مهندسی فردوسی', 'دانشگاه فردوسی مشهد، دانشکده مهندسی', 120)"),
      db.prepare("INSERT INTO users(id, username, first_name, last_name, full_name, phone) VALUES(910001, 'sara_ahmadi', 'سارا', 'احمدی', 'سارا احمدی', '+989151110001')"),
      db.prepare("INSERT INTO users(id, username, first_name, last_name, full_name, phone) VALUES(910002, 'reza_karimi', 'رضا', 'کریمی', 'رضا کریمی', '+989151110002')"),
      db.prepare("INSERT INTO users(id, username, first_name, last_name, full_name, phone) VALUES(910003, 'maryam_hosseini', 'مریم', 'حسینی', 'مریم حسینی', '+989151110003')"),
      db.prepare("INSERT INTO users(id, username, first_name, last_name, full_name, phone) VALUES(910004, 'ali_nouri', 'علی', 'نوری', 'علی نوری', '+989151110004')"),
      db.prepare("INSERT INTO users(id, username, first_name, last_name, full_name, phone) VALUES(910005, 'mina_rad', 'مینا', 'راد', 'مینا راد', '+989151110005')"),
      db.prepare("INSERT INTO users(id, username, first_name, last_name, full_name, phone) VALUES(910006, 'omid_zarei', 'امید', 'زارعی', 'امید زارعی', '+989151110006')"),

      // E1: held inside 1405/09
      db.prepare("INSERT INTO events(id, name, description, place_id, capacity, max_per_user, is_paid, price, starts_at, ends_at, active, archived) VALUES(101, 'کارگاه رباتیک صنعتی (E1)', 'کارگاه عملی کنترل بازوی رباتیک', 1, 50, 4, 1, 120000, '2026-11-26T06:30:00Z', '2026-11-26T12:30:00Z', 1, 0)"),
      // E2: upcoming inside 1405/09 (scheduled for 1405/09/25 = 2026-12-16)
      db.prepare("INSERT INTO events(id, name, description, place_id, capacity, max_per_user, is_paid, price, starts_at, ends_at, active, archived, team_registration, team_min_members) VALUES(102, 'مسابقه ربات‌های مسیریاب (E2)', 'رقابت تیمی دانشجویی', 1, 60, 3, 1, 450000, '2026-12-16T06:30:00Z', '2026-12-16T14:30:00Z', 1, 0, 1, 2)"),
      // E3: archived & outside range (1405/05)
      db.prepare("INSERT INTO events(id, name, description, place_id, capacity, max_per_user, is_paid, price, starts_at, ends_at, active, archived) VALUES(103, 'سمینار تاریخی مکاترونیک (E3)', 'رویداد بایگانی‌شده فصل گذشته', 1, 40, 2, 1, 90000, '2026-08-10T06:30:00Z', '2026-08-10T10:30:00Z', 0, 1)"),

      // Accounts A and B
      db.prepare("INSERT INTO finance_accounts(id, name, kind, active, created_at, created_by) VALUES(2, 'حساب بانک انجمن (A)', 'bank', 1, ?, ?)").bind(d02, ownerId),
      db.prepare("INSERT INTO finance_accounts(id, name, kind, active, created_at, created_by) VALUES(3, 'صندوق انجمن (B)', 'cash', 1, ?, ?)").bind(d02, ownerId),

      // E1 outcome = held
      db.prepare("INSERT INTO finance_event_outcomes(event_id, outcome, note, revision, updated_at, updated_by) VALUES(101, 'held', 'برگزاری کامل در تالار مهندسی', 1, ?, ?)").bind(d05, ownerId),

      // 1. Single order 2 x 120,000 = 240,000 (E1, A)
      db.prepare("INSERT INTO orders(id, request_key, user_id, event_id, quantity, unit_price, pricing_group, status, receipt_file_id, receipt_type, reviewed_by, reviewed_at, created_at, updated_at) VALUES('demo-order-single', 'demo-req-1', 910001, 101, 2, 120000, 'fixed', 'approved', 'demo-receipt-1', 'photo', ?, ?, ?, ?)").bind(ownerId, d04, d04, d04),
      db.prepare("INSERT INTO tickets(id, token, checkin_code, order_id, checked_in_at, checked_in_by, created_at) VALUES('demo-t-1a', ?, '11110001', 'demo-order-single', ?, ?, ?)").bind('1'.repeat(64), d05, ownerId, d04),
      db.prepare("INSERT INTO tickets(id, token, checkin_code, order_id, created_at) VALUES('demo-t-1b', ?, '11110002', 'demo-order-single', ?)").bind('2'.repeat(64), d04),
      db.prepare("INSERT INTO finance_order_cash(order_id, account_id, received_at, actual_amount_toman, reference, note, matched_at, matched_by, revision, updated_at, updated_by) VALUES('demo-order-single', 2, ?, NULL, 'REF-1001', 'واریز کارت‌به‌کارت بلیت تکی', ?, ?, 1, ?, ?)").bind(d04, d04, ownerId, d04, ownerId),

      // 2. Team order 3 members, 1 ticket, 450,000 (E2, A)
      db.prepare("INSERT INTO orders(id, request_key, user_id, event_id, quantity, unit_price, pricing_group, status, receipt_file_id, receipt_type, reviewed_by, reviewed_at, created_at, updated_at, team_registration) VALUES('demo-order-team', 'demo-req-2', 910002, 102, 3, 450000, 'fixed', 'approved', 'demo-receipt-2', 'photo', ?, ?, ?, ?, 1)").bind(ownerId, d07, d07, d07),
      db.prepare("INSERT INTO team_registrations(id, event_id, captain_id, order_id, name, members_json, members_ready, document_file_id, document_name) VALUES('demo-team-1', 102, 910002, 'demo-order-team', 'تیم فردوسی ربات', '[\"رضا کریمی\",\"محمد رضایی\",\"کیانوش فرهادی\"]', 1, 'demo-doc-1', 'proposal.pdf')"),
      db.prepare("INSERT INTO tickets(id, token, checkin_code, order_id, created_at) VALUES('demo-t-2', ?, '22220001', 'demo-order-team', ?)").bind('3'.repeat(64), d07),
      db.prepare("INSERT INTO finance_order_cash(order_id, account_id, received_at, actual_amount_toman, reference, note, matched_at, matched_by, revision, updated_at, updated_by) VALUES('demo-order-team', 2, ?, NULL, 'REF-1002', 'واریز ثبت‌نام تیمی', ?, ?, 1, ?, ?)").bind(d07, d07, ownerId, d07, ownerId),

      // 3. Expired order later approved = 160,000 (E1, A)
      db.prepare("INSERT INTO orders(id, request_key, user_id, event_id, quantity, unit_price, pricing_group, status, reviewed_by, reviewed_at, created_at, updated_at) VALUES('demo-order-late-ok', 'demo-req-3', 910003, 101, 1, 160000, 'general', 'approved', ?, ?, ?, ?)").bind(ownerId, d08, d07, d08),
      db.prepare("INSERT INTO tickets(id, token, checkin_code, order_id, created_at) VALUES('demo-t-3', ?, '33330001', 'demo-order-late-ok', ?)").bind('4'.repeat(64), d08),
      db.prepare("INSERT INTO finance_order_cash(order_id, account_id, received_at, actual_amount_toman, reference, note, matched_at, matched_by, revision, updated_at, updated_by) VALUES('demo-order-late-ok', 2, ?, NULL, 'REF-1003', 'تأیید واریز سفارش منقضی', ?, ?, 1, ?, ?)").bind(d08, d08, ownerId, d08, ownerId),

      // 4. Historical approved order without reviewed_at and without receipt = 90,000 (E3, account 1)
      db.prepare("INSERT INTO orders(id, request_key, user_id, event_id, quantity, unit_price, pricing_group, status, receipt_file_id, reviewed_by, reviewed_at, created_at, updated_at) VALUES('demo-order-legacy', 'demo-req-4', 910004, 103, 1, 90000, 'fixed', 'approved', NULL, NULL, NULL, ?, ?)").bind(d10, d10),
      db.prepare("INSERT INTO tickets(id, token, checkin_code, order_id, created_at) VALUES('demo-t-4', ?, '44440001', 'demo-order-legacy', ?)").bind('5'.repeat(64), d10),

      // 5. Free approved, rejected, pending receipt
      db.prepare("INSERT INTO orders(id, request_key, user_id, event_id, quantity, unit_price, pricing_group, status, reviewed_at, created_at, updated_at) VALUES('demo-order-free', 'demo-req-5a', 910005, 101, 1, 0, 'fum_student', 'approved', ?, ?, ?)").bind(d12, d12, d12),
      db.prepare("INSERT INTO orders(id, request_key, user_id, event_id, quantity, unit_price, pricing_group, status, receipt_file_id, reviewed_by, reviewed_at, created_at, updated_at) VALUES('demo-order-rejected', 'demo-req-5b', 910006, 101, 1, 120000, 'fixed', 'rejected', 'demo-receipt-rej', ?, ?, ?, ?)").bind(ownerId, d12, d12, d12),
      db.prepare("INSERT INTO orders(id, request_key, user_id, event_id, quantity, unit_price, pricing_group, status, expires_at, receipt_file_id, receipt_type, created_at, updated_at) VALUES('demo-order-pending', 'demo-req-5c', 910004, 101, 1, 120000, 'fixed', 'pending', unixepoch() + 86400, 'demo-receipt-pending', 'photo', ?, ?)").bind(d18, d18),

      // 6. Expired unfulfilled order: expected 180,000, actual 200,000 (E2, B, verified_without_ticket)
      db.prepare("INSERT INTO orders(id, request_key, user_id, event_id, quantity, unit_price, pricing_group, status, expires_at, created_at, updated_at) VALUES('demo-order-unfulfilled', 'demo-req-6', 910005, 102, 1, 180000, 'fixed', 'expired', ?, ?, ?)").bind(d12, d10, d12),
      db.prepare("INSERT INTO finance_order_cash(order_id, account_id, received_at, actual_amount_toman, reference, note, verified_at, verified_by, matched_at, matched_by, revision, updated_at, updated_by) VALUES('demo-order-unfulfilled', 3, ?, 200000, 'REF-1006', 'واریز با تاخیر و مبلغ اضافه در صندوق B', ?, ?, ?, ?, 1, ?, ?)").bind(d14, d14, ownerId, d14, ownerId, d14, ownerId),

      // 7. Manual sponsor income +300,000 (E1, A)
      db.prepare("INSERT INTO finance_entries(id, kind, amount_toman, account_id, event_id, category, booked_at, reference, note, created_at, created_by) VALUES('11111111-1111-4111-8111-111111111101', 'income', 300000, 2, 101, 'sponsor', ?, 'SP-01', 'حمایت مالی شرکت ربات‌سازان توس', ?, ?)").bind(d14, d14, ownerId),
      // 8. Manual membership income +100,000 (no event, B)
      db.prepare("INSERT INTO finance_entries(id, kind, amount_toman, account_id, event_id, category, booked_at, reference, note, created_at, created_by) VALUES('11111111-1111-4111-8111-111111111102', 'income', 100000, 3, NULL, 'membership', ?, 'MEM-09', 'حق عضویت اعضای جدید آذرماه', ?, ?)").bind(d15, d15, ownerId),
      // 9. Expenses: -260,000 (E1, A) and -110,000 (no event, B)
      db.prepare("INSERT INTO finance_entries(id, kind, amount_toman, account_id, event_id, category, booked_at, reference, note, created_at, created_by) VALUES('11111111-1111-4111-8111-111111111103', 'expense', 260000, 2, 101, 'venue', ?, 'EXP-101', 'هزینه سالن و پذیرایی کارگاه', ?, ?)").bind(d15, d15, ownerId),
      db.prepare("INSERT INTO finance_entries(id, kind, amount_toman, account_id, event_id, category, booked_at, reference, note, created_at, created_by) VALUES('11111111-1111-4111-8111-111111111104', 'expense', 110000, 3, NULL, 'equipment', ?, 'EXP-102', 'خرید قطعات و سنسورهای آزمایشگاه', ?, ?)").bind(d16, d16, ownerId),
      // 10. Erroneous expense -35,000 & its reversal +35,000 (E1, A)
      db.prepare("INSERT INTO finance_entries(id, kind, amount_toman, account_id, event_id, category, booked_at, reference, note, created_at, created_by) VALUES('11111111-1111-4111-8111-111111111105', 'expense', 35000, 2, 101, 'media', ?, 'ERR-35', 'ثبت تکراری هزینه چاپ پوستر', ?, ?)").bind(d16, d16, ownerId),
      db.prepare("INSERT INTO finance_entries(id, kind, amount_toman, account_id, event_id, reverses_id, category, booked_at, reference, note, created_at, created_by) VALUES('11111111-1111-4111-8111-111111111106', 'reversal', 35000, 2, 101, '11111111-1111-4111-8111-111111111105', 'media', ?, 'ERR-35', 'برگشت ثبت تکراری', ?, ?)").bind(d16, d16, ownerId),
      // 11. Refunds: -70,000 on single order (E1, A) & -50,000 on team order (E2, A)
      db.prepare("INSERT INTO finance_entries(id, kind, amount_toman, account_id, event_id, order_id, category, booked_at, reference, note, created_at, created_by) VALUES('11111111-1111-4111-8111-111111111107', 'refund', 70000, 2, 101, 'demo-order-single', 'refund', ?, 'REFUND-1', 'استرداد جزئی به شرکت‌کننده', ?, ?)").bind(d17, d17, ownerId),
      db.prepare("INSERT INTO finance_entries(id, kind, amount_toman, account_id, event_id, order_id, category, booked_at, reference, note, created_at, created_by) VALUES('11111111-1111-4111-8111-111111111108', 'refund', 50000, 2, 102, 'demo-order-team', 'refund', ?, 'REFUND-2', 'استرداد توافقی بخشی از هزینه تیم', ?, ?)").bind(d17, d17, ownerId),
      // 12. Transfer A -> B 400,000
      db.prepare("INSERT INTO finance_entries(id, kind, amount_toman, account_id, to_account_id, event_id, category, booked_at, reference, note, created_at, created_by) VALUES('11111111-1111-4111-8111-111111111109', 'transfer', 400000, 2, 3, NULL, 'transfer', ?, 'TRF-01', 'تنخواه نقدی از بانک به صندوق انجمن', ?, ?)").bind(d18, d18, ownerId),
    ]);

  const token = await createLoginCode(db, ownerId);
  console.log(`${publicUrl}/admin#login=${token}&view=finance`);
} finally {
  db.close();
}
