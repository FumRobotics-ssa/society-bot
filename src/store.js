import { configuredStudentNumberLength, isFumStudent, normalizeDigits, normalizeEntranceYear, resolveEventPricing } from './pricing.js';

export const DEFAULT_ASSOCIATION_NAME = 'انجمن رباتیک دانشگاه فردوسی';
export const SUPPORT_CONTACT = `به اکانت پشتیبانی ${DEFAULT_ASSOCIATION_NAME} @FUMrs_admin پیام بدهید.`;
export const SUPPORT_STATUSES = { new: 'جدید', in_review: 'در حال بررسی', waiting_user: 'منتظر پاسخ شما', closed: 'بسته' };
const USER_FULL_NAME = "COALESCE(NULLIF(u.full_name,''),trim(u.first_name || ' ' || u.last_name))";
const BROADCAST_USER_FIELDS = `u.id,u.username,${USER_FULL_NAME} AS full_name`;
const BROADCAST_ACTIVE_USER = "u.is_deleted=0 AND u.phone<>''";
const SUPPORT_TICKET = `SELECT s.*, o.user_id, o.status AS order_status, o.quantity, o.unit_price,o.team_registration,
  e.name AS event_name, u.first_name, u.last_name, ${USER_FULL_NAME} AS full_name
  FROM support_tickets s JOIN orders o ON o.id=s.order_id JOIN events e ON e.id=o.event_id
  JOIN users u ON u.id=o.user_id`;

export function displayName(user) {
  return user.full_name || [user.first_name, user.last_name].filter(Boolean).join(' ');
}
export function orderAmount(order) { return Number(order.unit_price) * (order.team_registration ? 1 : Number(order.quantity)); }

const OCCUPIED = "(status='approved' OR (status IN ('reserved','pending') AND expires_at>unixepoch()))";
const PENDING_SEATS = `COALESCE((SELECT SUM(quantity) FROM orders WHERE event_id=e.id
  AND status IN ('reserved','pending') AND expires_at>unixepoch()),0)`;
const PENDING_LIMIT = 'MIN(e.capacity,COALESCE(e.pending_booking_limit,MAX(e.max_per_user,(e.capacity*3+3)/4)))';
const REGISTRATION_OPEN = `e.archived=0 AND e.active=1 AND (e.registration_closes_at IS NULL OR e.registration_closes_at>unixepoch())
  AND (e.team_registration=0 OR COALESCE(unixepoch(NULLIF(e.starts_at,'')),unixepoch()+1)>unixepoch())`;
const QUESTIONS_OPEN = 'e.archived=0 AND s.enabled=1 AND s.closes_at>unixepoch()';
const QUESTION_WINDOW = `EXISTS (
  SELECT 1 FROM event_question_settings s WHERE s.event_id=e.id AND ${QUESTIONS_OPEN}
)`;
const QUESTION_ACCESS = `FROM events e JOIN event_question_settings s ON s.event_id=e.id
  JOIN users u ON u.id=? AND u.is_deleted=0
  WHERE e.id=? AND ${QUESTIONS_OPEN} AND EXISTS (
    SELECT 1 FROM orders o WHERE o.event_id=e.id AND o.user_id=u.id AND o.status='approved'
  )`;
const QUESTIONS_USED = '(SELECT COUNT(*) FROM event_questions q WHERE q.event_id=e.id AND q.user_id=u.id)';
const TEST_EVENT_NAME = /(?:^|[^\p{L}\p{N}])(?:test(?:ing)?|demo|sample|تست(?:ی)?|آزمایش(?:ی)?|نمونه(?:ی)?)(?=$|[^\p{L}\p{N}])/iu;
const ERRORS = {
  EVENT_FULL: 'ظرفیت رویداد تکمیل شده است',
  PENDING_RESERVATION_LIMIT: 'سقف رزروهای در انتظار این رویداد پر شده است. کمی بعد دوباره امتحان کنید.',
  USER_LIMIT: 'تعداد بلیت از سقف مجاز هر نفر بیشتر است',
  CAPACITY_BELOW_RESERVED: 'ظرفیت نمیتواند از تعداد بلیتهای رزرو شده کمتر باشد',
  USER_LIMIT_BELOW_RESERVED: 'سقف هر نفر نمیتواند از خریدهای قبلی کمتر باشد',
  STUDENT_PROFILE_INCOMPLETE: 'برای محاسبه تعرفه دانشجویی، شماره دانشجویی را در اطلاعات حساب تکمیل کنید',
  ENTRANCE_YEAR_REQUIRED: 'برای محاسبه تعرفه، وضعیت دانشجویی و سال ورود را در ربات تکمیل کنید',
  PRICE_CHANGED: 'تعرفه این رویداد از زمان نمایش خلاصه سفارش تغییر کرده است؛ مبلغ جدید را بررسی کنید',
  QUESTION_UNAVAILABLE: 'ارسال سؤال برای این رویداد بسته است یا ثبت‌نام شما در آن تأیید نشده است',
  QUESTION_LIMIT: 'به سقف تعداد سؤال‌های این رویداد رسیده‌اید',
  TEAM_EXISTS: 'برای این رویداد یک تیم فعال دارید. از «بلیت‌های من» همان سفارش را باز کنید.',
  TEAM_EVENT_LOCKED: 'نوع ثبت‌نام و حداقل اعضا پس از ثبت اولین سفارش قابل تغییر نیست.',
  TEAM_DRAFT_CHANGED: 'اطلاعات تیم تغییر کرده است. خلاصهٔ تازه را بررسی کنید.',
};

export function domainError(code, message) {
  return Object.assign(new Error(message || ERRORS[code] || 'امکان انجام این عملیات وجود ندارد'), { code });
}
const parse = (value) => { try { return JSON.parse(value || '{}'); } catch { return {}; } };
const userRow = (row) => row ? { ...row, profile: parse(row.profile_json) } : null;
function randomCheckinCode() {
  const value = new Uint32Array(1);
  const range = 90_000_000;
  const limit = Math.floor(0x100000000 / range) * range;
  do { crypto.getRandomValues(value); } while (value[0] >= limit);
  return String(10_000_000 + (value[0] % range));
}
function ticketBatch(quantity) {
  const used = new Set();
  return Array.from({ length: quantity }, () => {
    let checkin_code;
    do { checkin_code = randomCheckinCode(); } while (used.has(checkin_code));
    used.add(checkin_code);
    return { id: crypto.randomUUID(), token: crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', ''), checkin_code };
  });
}
function audienceKey(value) {
  const match = /^(current|legacy):([1-9]\d*)$/.exec(String(value || ''));
  if (!match || !Number.isSafeInteger(Number(match[2]))) return null;
  return { kind: match[1], id: Number(match[2]) };
}
const int = (v, name, max = Number.MAX_SAFE_INTEGER) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw domainError('INVALID_INPUT', `${name} معتبر نیست`);
  return n;
};
const flag = (v) => v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0;
function questionSettingsValues(data) {
  if (typeof data?.enabled !== 'boolean') throw domainError('INVALID_INPUT', 'وضعیت دریافت سؤال را مشخص کنید');
  const closesAt = data.closes_at == null ? null : int(data.closes_at, 'مهلت ارسال سؤال', 253402300799);
  const maxQuestions = data.max_questions == null ? null : int(data.max_questions, 'سقف سؤال هر نفر', 3);
  if (data.enabled && (!closesAt || closesAt <= Math.floor(Date.now() / 1000))) {
    throw domainError('INVALID_INPUT', 'برای فعال کردن دریافت سؤال، مهلتی در آینده انتخاب کنید');
  }
  return [Number(data.enabled), closesAt, maxQuestions];
}
const string = (v, name, max, required = false) => {
  if (v != null && typeof v !== 'string') throw domainError('INVALID_INPUT', `${name} معتبر نیست`);
  const result = (v || '').trim();
  if ((required && !result) || result.length > max) throw domainError('INVALID_INPUT', `${name} معتبر نیست`);
  return result;
};
export function neshanUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const url = new URL(value.trim());
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.username || url.password || !(
      host === 'neshan.org' || host.endsWith('.neshan.org') ||
      host === 'nshn.ir' || host.endsWith('.nshn.ir')
    )) return '';
    return url.href;
  } catch { return ''; }
}

export function onlineMeetingUrl(value) {
  if (typeof value !== 'string' || !/^https:\/\//i.test(value)) return '';
  try {
    const url = new URL(value);
    return url.username || url.password || url.href.length > 2000 ? '' : url.href;
  } catch { return ''; }
}
const paging = (limit, offset) => [Math.min(int(limit, 'تعداد', 1000), 1000), Math.max(0, Number.isSafeInteger(Number(offset)) ? Number(offset) : 0)];
const mapDbError = (e) => {
  for (const code of Object.keys(ERRORS).sort((a, b) => b.length - a.length)) if (String(e.message).includes(code)) return domainError(code);
  return e;
};

export class Store {
  constructor(db,{associationName='',supportContact=''}={}) { this.db = db; this.associationName=associationName;this.supportContact=supportContact|| (associationName?'با مسئول پشتیبانی همین انجمن تماس بگیرید.':SUPPORT_CONTACT); }
  stmt(sql, ...args) { return this.db.prepare(sql).bind(...args); }
  async one(sql, ...args) { return this.stmt(sql, ...args).first(); }
  async all(sql, ...args) { return (await this.stmt(sql, ...args).all()).results || []; }
  async run(sql, ...args) { try { return await this.stmt(sql, ...args).run(); } catch (e) { throw mapDbError(e); } }

  async getUser(id) { return userRow(await this.one('SELECT * FROM users WHERE id=? AND is_deleted=0', Number(id))); }
  async upsertUser(data) {
    const id = int(data.id, 'شناسه کاربر');
    const old = await this.getUser(id);
    const merged = { ...(old || {}), ...data };
    const profile = { ...(old?.profile || {}), ...(data.profile || {}) };
    if (profile.student_number != null) profile.student_number = String(normalizeDigits(profile.student_number)).trim();
    const json = JSON.stringify(profile);
    if (json.length > 20000) throw domainError('INVALID_INPUT', 'اطلاعات حساب بیش از حد طولانی است');
    await this.run(`INSERT INTO users(id,username,first_name,last_name,phone,profile_json,full_name) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET username=excluded.username,first_name=excluded.first_name,
      last_name=excluded.last_name,phone=excluded.phone,profile_json=excluded.profile_json,
      full_name=excluded.full_name,is_deleted=0,updated_at=unixepoch()`,
      id, string(merged.username, 'نام کاربری', 64), string(merged.first_name, 'نام', 100),
      string(merged.last_name, 'نام خانوادگی', 100), string(merged.phone, 'تلفن', 30), json,
      string(merged.full_name, 'نام و نام خانوادگی', 160));
    return this.getUser(id);
  }
  async deleteUser(id) {
    await this.db.batch([
      this.stmt("UPDATE users SET username='',first_name='کاربر حذف شده',last_name='',full_name='',phone='',profile_json='{}',is_deleted=1,updated_at=unixepoch() WHERE id=?", Number(id)),
      this.stmt('DELETE FROM conversation_states WHERE user_id=?', Number(id)),
    ]);
    return { deleted: true };
  }
  async listUsers({ limit = 100, offset = 0, search = '', audienceKey: selectedAudience = '', confirmedOnly = false } = {}) {
    const where = ['u.is_deleted=0'], values = [];
    const term = normalizeDigits(string(search, 'جستجو', 100)).replace(/^@/, '').toLowerCase();
    if (term) {
      const pattern = `%${term}%`;
      const fields = [
        'CAST(u.id AS TEXT)', 'LOWER(u.username)', 'LOWER(u.first_name)', 'LOWER(u.last_name)',
        `LOWER(${USER_FULL_NAME})`, 'u.phone',
        "CAST(json_extract(u.profile_json,'$.student_number') AS TEXT)",
        "LOWER(json_extract(u.profile_json,'$.student_major'))",
        "LOWER(json_extract(u.profile_json,'$.fum_faculty'))",
        "LOWER(json_extract(u.profile_json,'$.university_name'))",
      ];
      where.push(`(${fields.map(field => `${field} LIKE ?`).join(' OR ')})`);
      values.push(...fields.map(() => pattern));
      const numeric = term.replace(/\D/g, '');
      if (numeric) {
        where.push("(CAST(u.id AS TEXT) LIKE ? OR replace(replace(replace(u.phone,'+',''),' ',''),'-','') LIKE ? OR ('0' || substr(replace(u.phone,'+',''),3)) LIKE ?)");
        values.push(`%${numeric}%`, `%${numeric}%`, `%${numeric}%`);
      }
    }
    if (confirmedOnly && selectedAudience === 'no-event') throw domainError('INVALID_INPUT', 'برای خروجی قطعی یک رویداد یا همهٔ رویدادها را انتخاب کنید');
    if (selectedAudience === 'no-event') {
      where.push(`NOT EXISTS (SELECT 1 FROM orders o WHERE o.user_id=u.id AND o.status='approved')
        AND NOT EXISTS (SELECT 1 FROM legacy_event_participants ep WHERE ep.user_id=u.id)`);
    } else if (selectedAudience) {
      const selected = audienceKey(selectedAudience);
      if (!selected) throw domainError('INVALID_INPUT', 'دسته رویداد معتبر نیست');
      if (selected.kind === 'legacy') {
        where.push(`EXISTS (SELECT 1 FROM legacy_event_participants ep WHERE ep.legacy_event_id=? AND ep.user_id=u.id)`);
      } else {
        where.push(`EXISTS (SELECT 1 FROM orders o WHERE o.event_id=? AND o.user_id=u.id AND o.status='approved')`);
      }
      values.push(selected.id);
    } else if (confirmedOnly) {
      where.push(`(EXISTS (SELECT 1 FROM orders o WHERE o.user_id=u.id AND o.status='approved')
        OR EXISTS (SELECT 1 FROM legacy_event_participants ep WHERE ep.user_id=u.id))`);
    }
    if (confirmedOnly) {
      return this.all(`SELECT u.id,u.first_name,u.last_name,u.username,u.phone,${USER_FULL_NAME} AS full_name
        FROM users u WHERE ${where.join(' AND ')} ORDER BY u.created_at DESC,u.id LIMIT ? OFFSET ?`,
        ...values, ...paging(limit, offset));
    }
    const eventNames = `(
      SELECT GROUP_CONCAT(label, '، ') FROM (
        SELECT DISTINCT e.name AS label FROM orders o JOIN events e ON e.id=o.event_id
        WHERE o.user_id=u.id AND o.status='approved'
        UNION
        SELECT DISTINCT le.name AS label FROM legacy_event_participants ep
        JOIN legacy_events le ON le.id=ep.legacy_event_id WHERE ep.user_id=u.id
      )`;
    return (await this.all(`SELECT u.*,${eventNames}) AS event_names
      FROM users u WHERE ${where.join(' AND ')}
      ORDER BY u.created_at DESC,u.id LIMIT ? OFFSET ?`, ...values, ...paging(limit, offset)))
      .map(row => ({ ...userRow(row), full_name: displayName(row) }));
  }
  async listAudienceEvents({ limit = 1000, offset = 0 } = {}) {
    const events = await this.all(`SELECT audience_key,id,name,kind,participant_count FROM (
      SELECT 'current:' || e.id AS audience_key,e.id,e.name,'current' AS kind,
        (SELECT COUNT(DISTINCT o.user_id) FROM orders o JOIN users u ON u.id=o.user_id
          WHERE o.event_id=e.id AND o.status='approved' AND u.phone<>'') AS participant_count
      FROM events e WHERE e.archived=0
      UNION ALL
      SELECT 'legacy:' || le.id,le.id,le.name,'legacy',
        (SELECT COUNT(DISTINCT ep.user_id) FROM legacy_event_participants ep JOIN users u ON u.id=ep.user_id
          WHERE ep.legacy_event_id=le.id AND u.phone<>'')
      FROM legacy_events le
    ) ORDER BY kind,id DESC LIMIT ? OFFSET ?`, ...paging(limit, offset));
    return events.map(event => ({ ...event, is_test: TEST_EVENT_NAME.test(String(event.name || '')) }));
  }
  async getAudienceEvent(key) {
    const selected = audienceKey(key);
    if (!selected) return null;
    return selected.kind === 'legacy'
      ? this.one('SELECT id,name FROM legacy_events WHERE id=?', selected.id)
      : this.one('SELECT id,name FROM events WHERE id=? AND archived=0', selected.id);
  }
  async findBroadcastUsers(input) {
    const search = input.trim().replace(/^@/, '').slice(0, 100);
    const columns = `SELECT ${BROADCAST_USER_FIELDS} FROM users u WHERE ${BROADCAST_ACTIVE_USER}`;
    if (/^\d+$/.test(search)) {
      const id = Number(search);
      return Number.isSafeInteger(id) ? this.all(`${columns} AND u.id=?`, id) : [];
    }
    if (search.length < 2) return [];
    return this.all(`${columns} AND (instr(lower(${USER_FULL_NAME}),lower(?))>0 OR instr(lower(u.username),lower(?))>0)
      ORDER BY u.id LIMIT 10`, search, search);
  }
  async broadcastAudience(input) {
    if (input?.mode === 'all') return { selector: { mode: 'all' }, label: 'همه کاربران ثبت‌نام‌شده' };
    if (['user', 'users'].includes(input?.mode)) {
      const requested = input.mode === 'user' ? [int(input.user_id, 'شناسه کاربر')] : input.user_ids;
      if (!Array.isArray(requested) || !requested.length || requested.length > 1000)
        throw domainError('INVALID_INPUT', 'بین ۱ تا ۱۰۰۰ کاربر را انتخاب کنید');
      if (requested.some(id => !Number.isSafeInteger(id) || id < 1))
        throw domainError('INVALID_INPUT', 'شناسهٔ یک یا چند کاربر معتبر نیست');
      const ids = [...new Set(requested)].sort((a, b) => a - b);
      const recipients = await this.all(`SELECT ${BROADCAST_USER_FIELDS} FROM users u WHERE ${BROADCAST_ACTIVE_USER}
        AND u.id IN (SELECT value FROM json_each(?)) ORDER BY u.id`, JSON.stringify(ids));
      if (recipients.length !== ids.length) {
        const found = new Set(recipients.map(user => user.id));
        const missing = ids.filter(id => !found.has(id));
        const excerpt = missing.slice(0, 5).join('، ') + (missing.length > 5 ? '، …' : '');
        throw domainError('INVALID_INPUT', `کاربران با شناسه‌های ${excerpt} در دسترس نیستند. آن‌ها را از انتخاب‌ها بردارید.`);
      }
      if (recipients.length === 1) {
        const [user] = recipients;
        return { selector: { mode: 'user', user_id: user.id }, label: `${user.full_name || 'کاربر'} (${user.id})`, recipients };
      }
      return {
        selector: { mode: 'users', user_ids: ids },
        label: `${new Intl.NumberFormat('fa-IR').format(ids.length)} کاربر انتخابی`,
        recipients,
      };
    }
    if (!['events', 'exclude'].includes(input?.mode) || !Array.isArray(input.event_keys) || input.event_keys.length > 200) {
      throw domainError('INVALID_INPUT', 'دریافت‌کنندگان را مشخص کنید');
    }
    const keys = [...new Set(input.event_keys)].sort();
    if (!keys.length || keys.some(key => typeof key !== 'string' || !audienceKey(key))) {
      throw domainError('INVALID_INPUT', 'حداقل یک رویداد معتبر را انتخاب کنید');
    }
    const events = await this.all(`SELECT key.value AS audience_key, COALESCE(e.name,l.name) AS name
      FROM json_each(?) key
      LEFT JOIN events e ON substr(key.value,1,8)='current:' AND e.id=CAST(substr(key.value,9) AS INTEGER) AND e.archived=0
      LEFT JOIN legacy_events l ON substr(key.value,1,7)='legacy:' AND l.id=CAST(substr(key.value,8) AS INTEGER)
      WHERE e.id IS NOT NULL OR l.id IS NOT NULL`, JSON.stringify(keys));
    if (events.length !== keys.length) throw domainError('INVALID_INPUT', 'یک یا چند رویداد در دسترس نیستند');
    const names = events.map(event => event.name).join('، ');
    return { selector: { mode: input.mode, event_keys: keys }, label: input.mode === 'exclude' ? `همه به‌جز ${names}` : names };
  }
  async broadcastRecipients(selector, cursor = null, limit = 20) {
    let where = BROADCAST_ACTIVE_USER;
    const values = [];
    if (selector.mode === 'user') {
      where += ' AND u.id=?';
      values.push(selector.user_id);
    } else if (selector.mode === 'users') {
      where += ' AND u.id IN (SELECT value FROM json_each(?))';
      values.push(JSON.stringify(selector.user_ids));
    } else if (selector.mode === 'events' || selector.mode === 'exclude') {
      const events = selector.event_keys.map(audienceKey);
      const ids = kind => JSON.stringify(events.filter(event => event.kind === kind).map(event => event.id));
      const membership = `(EXISTS (SELECT 1 FROM orders o WHERE o.user_id=u.id AND o.status='approved'
          AND o.event_id IN (SELECT value FROM json_each(?)))
        OR EXISTS (SELECT 1 FROM legacy_event_participants p WHERE p.user_id=u.id
          AND p.legacy_event_id IN (SELECT value FROM json_each(?))))`;
      where += selector.mode === 'events' ? ` AND ${membership}` : ` AND NOT ${membership}`;
      values.push(ids('current'), ids('legacy'));
    } else if (selector.mode !== 'all') {
      throw domainError('INVALID_INPUT', 'دریافت‌کنندگان معتبر نیستند');
    }
    if (cursor === null) return (await this.one(`SELECT COUNT(*) AS count FROM users u WHERE ${where}`, ...values)).count;
    return this.all(`SELECT u.id FROM users u WHERE u.id>? AND ${where} ORDER BY u.id LIMIT ?`, cursor, ...values, limit);
  }
  async createBroadcast(id, text, audience, scheduledAt, actor) {
    const selector = JSON.stringify(audience.selector);
    const job = audience.selector.mode === 'user' ? 'sendMessage' : '__broadcast';
    const payload = job === 'sendMessage' ? { chat_id: audience.selector.user_id, text }
      : { text, actor_id: actor, broadcast_id: id, selector: audience.selector };
    const key = job === 'sendMessage' ? `${id}:direct:${audience.selector.user_id}` : id;
    const [created] = await this.db.batch([
      this.stmt(`INSERT INTO broadcast_campaigns(id,actor_id,message,audience_json,audience_label,scheduled_at)
        SELECT ?,?,?,?,?,? WHERE ? IS NULL OR ?>unixepoch() ON CONFLICT(id) DO NOTHING`, id, actor, text, selector, audience.label,
        scheduledAt, scheduledAt, scheduledAt),
      this.stmt(`INSERT INTO outbox(id,method,payload,dedupe_key,available_at,campaign_id)
        SELECT ?,?,?,?,COALESCE(?,unixepoch()),? WHERE changes()>0`, crypto.randomUUID(), job, JSON.stringify(payload), key, scheduledAt, id),
      this.stmt(`INSERT INTO audit_log(actor_id,action,target,details_json)
        SELECT ?,'broadcast',?,? WHERE changes()>0`, actor, id, JSON.stringify({ audience: audience.selector, scheduled_at: scheduledAt })),
    ]);
    if (!created.meta.changes) {
      const existing = await this.one(`SELECT 1 FROM broadcast_campaigns WHERE id=? AND actor_id=? AND message=?
        AND audience_json=? AND scheduled_at IS ?`, id, actor, text, selector, scheduledAt);
      if (!existing) throw domainError('BROADCAST_CONFLICT', 'زمان ارسال گذشته است یا درخواست ارسال تغییر کرده است');
    }
    return { queued: true, id };
  }
  async listBroadcasts({ limit = 20, offset = 0 } = {}) {
    const rows = await this.all(`SELECT c.id,c.message,c.audience_label,c.created_at,c.scheduled_at,c.cancelled_at,c.completed_at,
      COALESCE(c.summary_json,(SELECT json_object(
        'sent', COUNT(*) FILTER (WHERE o.method='sendMessage' AND o.status='sent'),
        'failed', COUNT(*) FILTER (WHERE o.method='sendMessage' AND o.status='failed'),
        'cancelled', COUNT(*) FILTER (WHERE o.method='sendMessage' AND o.status='cancelled'),
        'pending', COUNT(*) FILTER (WHERE o.method='sendMessage' AND o.status='pending'),
        'processing', COUNT(*) FILTER (WHERE o.method='sendMessage' AND o.status='processing'),
        'failed_pages', COUNT(*) FILTER (WHERE o.method='__broadcast' AND o.status='failed'))
        FROM outbox o WHERE o.campaign_id=c.id)) AS summary
      FROM broadcast_campaigns c ORDER BY c.created_at DESC,c.id DESC LIMIT ? OFFSET ?`, ...paging(Math.min(limit, 50), offset));
    return rows.map(({ summary, ...row }) => ({ ...row, ...JSON.parse(summary) }));
  }
  async cancelBroadcast(id, actor) {
    const [cancelled] = await this.db.batch([
      this.stmt(`UPDATE broadcast_campaigns SET cancelled_at=unixepoch()
        WHERE id=? AND completed_at IS NULL AND cancelled_at IS NULL`, id),
      this.stmt(`INSERT INTO audit_log(actor_id,action,target)
        SELECT ?,'broadcast.cancel',? WHERE changes()>0`, actor, id),
      this.stmt(`UPDATE outbox SET status='cancelled',lease_until=0
        WHERE campaign_id=? AND status='pending' AND changes()>0`, id),
    ]);
    if (!cancelled.meta.changes && !await this.one('SELECT 1 FROM broadcast_campaigns WHERE id=? AND cancelled_at IS NOT NULL', id)) {
      throw domainError('BROADCAST_CANNOT_CANCEL', 'این ارسال در صف نیست یا به پایان رسیده است');
    }
    return { cancelled: true };
  }
  async getState(userId) {
    const row = await this.one('SELECT * FROM conversation_states WHERE user_id=?', Number(userId));
    return row ? { ...row, data: parse(row.data_json) } : null;
  }
  async setState(userId, step, data = {}) {
    await this.run(`INSERT INTO conversation_states(user_id,step,data_json) VALUES(?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET step=excluded.step,data_json=excluded.data_json,updated_at=unixepoch()`,
      int(userId, 'شناسه کاربر'), string(step, 'مرحله', 100, true), JSON.stringify(data));
  }
  async clearState(userId) { await this.run('DELETE FROM conversation_states WHERE user_id=?', Number(userId)); }

  async listPlaces() { return this.all('SELECT * FROM places ORDER BY id DESC'); }
  async savePlace(data, id = null) {
    const old = id ? await this.one('SELECT * FROM places WHERE id=?', int(id, 'شناسه مکان')) : null;
    if (id && !old) throw domainError('NOT_FOUND', 'مکان پیدا نشد');
    const v = { ...(old || {}), ...data };
    const rawMapUrl = string(v.map_url, 'لینک نشان', 1000);
    const mapUrl = neshanUrl(rawMapUrl);
    if (rawMapUrl && !mapUrl) throw domainError('INVALID_INPUT', 'لینک نشان باید HTTPS و متعلق به نشان باشد');
    const values = [string(v.name, 'نام مکان', 200, true), string(v.address, 'نشانی', 1000), int(v.capacity, 'ظرفیت', 1000000), mapUrl];
    if (id) await this.run('UPDATE places SET name=?,address=?,capacity=?,map_url=? WHERE id=?', ...values, Number(id));
    else {
      const r = await this.run('INSERT INTO places(name,address,capacity,map_url) VALUES(?,?,?,?)', ...values);
      id = r.meta.last_row_id;
    }
    return this.one('SELECT * FROM places WHERE id=?', Number(id));
  }
  async deletePlace(id) {
    try { await this.run('DELETE FROM places WHERE id=?', int(id, 'شناسه مکان')); }
    catch (e) {
      if (String(e.message).includes('FOREIGN KEY')) throw domainError('PLACE_IN_USE', 'این مکان برای یک رویداد استفاده شده است');
      throw e;
    }
    return { deleted: true };
  }
  eventSelect() {
    return `SELECT e.*,p.name AS place_name,p.address AS place_address,p.map_url AS place_map_url,
      (${REGISTRATION_OPEN}) AS registration_open,
      ${QUESTION_WINDOW} AS questions_open,
      COALESCE((SELECT SUM(quantity) FROM orders WHERE event_id=e.id AND ${OCCUPIED}),0) AS occupied,
      e.capacity-COALESCE((SELECT SUM(quantity) FROM orders WHERE event_id=e.id AND ${OCCUPIED}),0) AS remaining
      FROM events e LEFT JOIN places p ON p.id=e.place_id`;
  }
  async listEvents({ activeOnly = false, limit = 100, offset = 0 } = {}) {
    return this.all(`${this.eventSelect()} WHERE ${activeOnly ? REGISTRATION_OPEN : 'e.archived=0'} ORDER BY e.id DESC LIMIT ? OFFSET ?`, ...paging(limit, offset));
  }
  async listEventsWithRegistrationStats({ limit = 100, offset = 0 } = {}) {
    return this.all(`WITH page AS (
      SELECT * FROM events WHERE archived=0 ORDER BY id DESC LIMIT ? OFFSET ?
    ), reservations AS (
      SELECT o.event_id, SUM(o.quantity) AS occupied,
        SUM(CASE WHEN o.status='approved' THEN o.quantity ELSE 0 END) AS approved_tickets,
        COUNT(DISTINCT CASE WHEN o.status='approved' THEN o.user_id END) AS registered_users
      FROM page e JOIN orders o ON o.event_id=e.id
      WHERE ${OCCUPIED}
      GROUP BY o.event_id
    ), attendance AS (
      SELECT o.event_id, COUNT(*) AS checked_in_tickets
      FROM page e JOIN orders o ON o.event_id=e.id
      JOIN tickets t ON t.order_id=o.id
      WHERE o.status='approved' AND t.checked_in_at IS NOT NULL
      GROUP BY o.event_id
    )
    SELECT e.*,p.name AS place_name,p.address AS place_address,p.map_url AS place_map_url,
      (${REGISTRATION_OPEN}) AS registration_open,
      COALESCE(s.enabled,0) AS questions_enabled,s.closes_at AS questions_closes_at,
      COALESCE(s.max_questions,3) AS questions_max,
      COALESCE(r.occupied,0) AS occupied, e.capacity-COALESCE(r.occupied,0) AS remaining,
      COALESCE(r.registered_users,0) AS registered_users, COALESCE(r.approved_tickets,0) AS approved_tickets,
      COALESCE(r.occupied-r.approved_tickets,0) AS held_tickets, COALESCE(a.checked_in_tickets,0) AS checked_in_tickets
    FROM page e
    LEFT JOIN places p ON p.id=e.place_id
    LEFT JOIN event_question_settings s ON s.event_id=e.id
    LEFT JOIN reservations r ON r.event_id=e.id
    LEFT JOIN attendance a ON a.event_id=e.id
    ORDER BY e.id DESC`, ...paging(limit, offset));
  }
  async listEventSummaries({ limit = 100, offset = 0 } = {}) {
    return this.all(`SELECT id,name,active,(${REGISTRATION_OPEN}) AS registration_open FROM events e WHERE archived=0 ORDER BY id DESC LIMIT ? OFFSET ?`, ...paging(limit, offset));
  }
  async getEventSummary(id) {
    return this.one(`SELECT id,name,active,(${REGISTRATION_OPEN}) AS registration_open FROM events e WHERE id=? AND archived=0`, Number(id));
  }
  async getEvent(id) { return this.one(`${this.eventSelect()} WHERE e.id=?`, Number(id)); }
  async getEventPublication(id) {
    return this.one(`SELECT pub.slug,pub.published,pub.summary
      FROM events e LEFT JOIN event_publications pub ON pub.event_id=e.id
      WHERE e.id=? AND e.archived=0`, int(id, 'شناسه رویداد'));
  }
  async publishEvent(id, summary) {
    const slug = crypto.randomUUID().replaceAll('-', '');
    const text = string(summary, 'معرفی عمومی رویداد', 1000);
    return this.one(`INSERT INTO event_publications(event_id,slug,published,summary)
      SELECT id,?,1,? FROM events WHERE id=? AND archived=0 AND active=1
      ON CONFLICT(event_id) DO UPDATE SET published=1,summary=excluded.summary
      RETURNING slug,published,summary`, slug, text, int(id, 'شناسه رویداد'));
  }
  async unpublishEvent(id) {
    return this.one(`UPDATE event_publications SET published=0 WHERE event_id=?
      RETURNING slug,published,summary`, int(id, 'شناسه رویداد'));
  }
  async getPublicEvent(slug) {
    return this.one(`SELECT e.id,e.name,e.starts_at,e.ends_at,e.registration_closes_at,e.attendance_mode,
      e.price,e.is_paid,e.pricing_mode,e.fum_student_price,e.fum_student_entrance_year,e.team_registration,e.active,
      (${REGISTRATION_OPEN}) AS registration_open,
      e.capacity < (CASE WHEN e.team_registration=1 THEN e.team_min_members ELSE 1 END)
        + COALESCE((SELECT SUM(quantity) FROM orders WHERE event_id=e.id AND ${OCCUPIED}),0)
        + COALESCE((SELECT SUM(quantity) FROM event_waitlist WHERE event_id=e.id AND status='offered' AND offered_until>unixepoch()),0) AS full,
      p.name AS place_name,p.address AS place_address,p.map_url AS place_map_url,pub.summary
      FROM event_publications pub JOIN events e ON e.id=pub.event_id
      LEFT JOIN places p ON p.id=e.place_id
      WHERE pub.slug=? AND pub.published=1 AND e.archived=0`, slug);
  }
  async saveEvent(data, id = null) {
    const old = id ? await this.getEvent(int(id, 'شناسه رویداد')) : null;
    if (id && !old) throw domainError('NOT_FOUND', 'رویداد پیدا نشد');
    const v = { active: 1, max_per_user: 1, is_paid: 0, price: 0, team_min_members: 1, attendance_mode: 'in_person', ...(old || {}), ...data };
    const attendanceMode = v.attendance_mode;
    if (!['in_person', 'online'].includes(attendanceMode)) throw domainError('INVALID_INPUT', 'نوع برگزاری رویداد معتبر نیست');
    const rawMeetingUrl = attendanceMode === 'online' ? string(v.meeting_url, 'لینک جلسه', 2000) : '';
    const meetingUrl = onlineMeetingUrl(rawMeetingUrl);
    if (rawMeetingUrl && !meetingUrl) throw domainError('INVALID_INPUT', 'لینک جلسه باید یک نشانی معتبر با https:// باشد');
    const placeId = attendanceMode === 'in_person' && v.place_id ? int(v.place_id, 'شناسه مکان') : null;
    const place = placeId ? await this.one('SELECT * FROM places WHERE id=?', placeId) : null;
    if (placeId && !place) throw domainError('NOT_FOUND', 'مکان پیدا نشد');
    const capacity = int(v.capacity ?? place?.capacity, 'ظرفیت', 1000000);
    const pendingLimit = v.pending_booking_limit == null || v.pending_booking_limit === ''
      ? null : int(v.pending_booking_limit, 'سقف رزروهای تأییدنشده', capacity);
    const pricingMode = String(v.pricing_mode || 'fixed');
    if(this.associationName&&pricingMode!=='fixed')throw domainError('INVALID_INPUT','تعرفه عمومی ثابت برای این انجمن قابل تعریف است.');
    if (!['fixed', 'differentiated'].includes(pricingMode)) throw domainError('INVALID_INPUT', 'مدل قیمت‌گذاری معتبر نیست');
    let fumStudentEntranceYear = null;
    if (pricingMode === 'differentiated' && v.fum_student_entrance_year != null) {
      fumStudentEntranceYear = normalizeEntranceYear(v.fum_student_entrance_year);
      if (fumStudentEntranceYear == null) throw domainError('INVALID_INPUT', 'سال ورود شمسی را چهاررقمی وارد کنید، مثلاً ۱۴۰۵.');
    }
    const checkedPrice = value => {
      const amount = Number(value || 0);
      if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1000000000000) throw domainError('INVALID_INPUT', 'مبلغ معتبر نیست');
      return amount;
    };
    const submittedPrice = checkedPrice(v.price);
    const fumStudentPrice = pricingMode === 'differentiated' ? checkedPrice(v.fum_student_price) : 0;
    const paid = pricingMode === 'differentiated'
      ? Number(submittedPrice > 0 || fumStudentPrice > 0)
      : flag(v.is_paid);
    const price = pricingMode === 'differentiated' ? submittedPrice : paid ? submittedPrice : 0;
    const teamRegistration = flag(v.team_registration);
    const teamMin = teamRegistration ? int(v.team_min_members, 'حداقل اعضای تیم', Math.min(3, capacity)) : 1;
    if (teamRegistration && (pricingMode !== 'fixed' || price <= 0))
      throw domainError('INVALID_INPUT', 'برای ثبت‌نام تیمی یک مبلغ ثابت و غیرصفر برای کل تیم تعیین کنید');
    const startsAt = string(v.starts_at, 'زمان رویداد', 100);
    if (startsAt && !Number.isFinite(Date.parse(startsAt))) throw domainError('INVALID_INPUT', 'زمان رویداد معتبر نیست');
    const endsAt = string(v.ends_at, 'زمان پایان رویداد', 100);
    if (endsAt) {
      const endTime = Date.parse(endsAt);
      if (!Number.isFinite(endTime)) throw domainError('INVALID_INPUT', 'زمان پایان رویداد معتبر نیست');
      if (!startsAt) throw domainError('INVALID_INPUT', 'برای ثبت زمان پایان، زمان شروع را هم مشخص کنید');
      if (endTime <= Date.parse(startsAt)) throw domainError('INVALID_INPUT', 'زمان پایان باید بعد از زمان شروع باشد');
    }
    const posterUrl = string(v.poster_url || '', 'پوستر رویداد', 500000);
    const registrationClosesAt = v.registration_closes_at == null ? null : int(v.registration_closes_at, 'مهلت ثبت‌نام', 253402300799);
    if (teamRegistration && !registrationClosesAt && !startsAt)
      throw domainError('INVALID_INPUT', 'برای ثبت‌نام تیمی تاریخ شروع یا مهلت ثبت‌نام رویداد را مشخص کنید');
    const values = [string(v.name, 'نام رویداد', 200, true), string(v.description, 'توضیحات', 3500), placeId, capacity,
      teamRegistration ? 3 : int(v.max_per_user, 'سقف هر نفر', 100), paid, price, pricingMode, fumStudentPrice, fumStudentEntranceYear,
      string(v.payment_instructions, 'دستور پرداخت', 1500), startsAt, endsAt, posterUrl, flag(v.active), registrationClosesAt, pendingLimit, teamRegistration, teamMin,
      attendanceMode, meetingUrl];
    const settings = data.question_settings === undefined ? null : questionSettingsValues(data.question_settings);
    const event = id
      ? this.stmt(`UPDATE events SET name=?,description=?,place_id=?,capacity=?,max_per_user=?,is_paid=?,price=?,
        pricing_mode=?,fum_student_price=?,fum_student_entrance_year=?,payment_instructions=?,starts_at=?,ends_at=?,poster_url=?,active=?,registration_closes_at=?,pending_booking_limit=?,team_registration=?,team_min_members=?,attendance_mode=?,meeting_url=?,updated_at=unixepoch()
        WHERE id=?${settings ? ' AND archived=0' : ''}`, ...values, Number(id))
      : this.stmt(`INSERT INTO events(name,description,place_id,capacity,max_per_user,is_paid,price,pricing_mode,fum_student_price,fum_student_entrance_year,payment_instructions,starts_at,ends_at,poster_url,active,registration_closes_at,pending_booking_limit,team_registration,team_min_members,attendance_mode,meeting_url)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ...values);
    let saved, savedSettings;
    try {
      if (settings) {
        // On create, the second statement uses the id inserted by the first in the same transaction.
        const [eventResult, questionResult] = await this.db.batch([event, this.eventQuestionSettingsStatement(id, settings)]);
        saved = eventResult;
        savedSettings = questionResult.results[0];
      } else {
        saved = await event.run();
      }
    } catch (error) { throw mapDbError(error); }
    if (settings && !savedSettings) throw domainError('NOT_FOUND', 'رویداد پیدا نشد');
    const item = await this.getEvent(id || saved.meta.last_row_id);
    return savedSettings ? { ...item, question_settings: savedSettings } : item;
  }
  async deleteEvent(id) {
    await this.run('UPDATE events SET archived=1,active=0,updated_at=unixepoch() WHERE id=?', int(id, 'شناسه رویداد'));
    return { archived: true };
  }
  async getEventQuestionSettings(eventId) {
    const settings = await this.one(`SELECT e.id,e.name,COALESCE(s.enabled,0) AS enabled,s.closes_at,
      COALESCE(s.max_questions,3) AS max_questions
      FROM events e LEFT JOIN event_question_settings s ON s.event_id=e.id WHERE e.id=? AND e.archived=0`,
    int(eventId, 'شناسه رویداد'));
    if (!settings) throw domainError('NOT_FOUND', 'رویداد پیدا نشد');
    return settings;
  }
  eventQuestionSettingsStatement(eventId, [enabled, closesAt, maxQuestions]) {
    return this.stmt(`INSERT INTO event_question_settings(event_id,enabled,closes_at,max_questions)
      SELECT id,?,?,COALESCE(?,3) FROM events WHERE id=${eventId ? '?' : 'last_insert_rowid()'} AND archived=0
      ON CONFLICT(event_id) DO UPDATE SET enabled=excluded.enabled,closes_at=excluded.closes_at,
        max_questions=COALESCE(?,event_question_settings.max_questions)
      RETURNING enabled,closes_at,max_questions`, enabled, closesAt, maxQuestions,
      ...(eventId ? [Number(eventId)] : []), maxQuestions);
  }
  async saveEventQuestionSettings(eventId, data) {
    const settings = await this.eventQuestionSettingsStatement(int(eventId, 'شناسه رویداد'), questionSettingsValues(data)).first();
    if (!settings) throw domainError('NOT_FOUND', 'رویداد پیدا نشد');
    return settings;
  }
  async getEventQuestionAccess(eventId, userId) {
    return this.one(`SELECT e.name, s.max_questions-${QUESTIONS_USED} AS remaining ${QUESTION_ACCESS}`,
      int(userId, 'شناسه کاربر'), int(eventId, 'شناسه رویداد'));
  }
  async submitEventQuestion(eventId, userId, question, requestKey) {
    const id = int(eventId, 'شناسه رویداد');
    const user = int(userId, 'شناسه کاربر');
    const text = string(question, 'متن سؤال', 1000, true);
    const key = string(requestKey, 'شناسه درخواست', 200, true);
    const result = await this.run(`INSERT INTO event_questions(event_id,user_id,request_key,question)
      SELECT e.id,u.id,?,? ${QUESTION_ACCESS} AND ${QUESTIONS_USED}<s.max_questions
      ON CONFLICT(request_key) DO NOTHING`, key, text, user, id);
    if (result.meta.changes) return;
    const existing = await this.one('SELECT 1 FROM event_questions WHERE request_key=? AND event_id=? AND user_id=?', key, id, user);
    if (existing) return;
    const access = await this.getEventQuestionAccess(id, user);
    if (access?.remaining <= 0) throw domainError('QUESTION_LIMIT');
    throw domainError('QUESTION_UNAVAILABLE');
  }
  async listEventQuestions(eventId, { limit = 50, offset = 0, status } = {}) {
    const selected = status === 'approved' ? 1 : status === 'pending' ? 0 : null;
    return this.all(`SELECT id,question,topic,selected,created_at FROM event_questions
      WHERE event_id=? AND (? IS NULL OR selected=?) ORDER BY id DESC LIMIT ? OFFSET ?`,
    int(eventId, 'شناسه رویداد'), selected, selected, ...paging(limit, offset));
  }
  async selectEventQuestion(eventId, questionId, data) {
    const result = await this.run(`UPDATE event_questions SET topic=?,selected=? WHERE event_id=? AND id=?
      AND EXISTS(SELECT 1 FROM events WHERE id=event_questions.event_id AND archived=0)`,
    string(data.topic, 'موضوع سؤال', 100), flag(data.selected), int(eventId, 'شناسه رویداد'), int(questionId, 'شناسه سؤال'));
    if (!result.meta.changes) throw domainError('NOT_FOUND', 'سؤال پیدا نشد');
  }
  async selectedEventQuestions(eventId) {
    return this.all('SELECT question,topic FROM event_questions WHERE event_id=? AND selected=1 ORDER BY topic,id',
      int(eventId, 'شناسه رویداد'));
  }

  orderSelect() {
    return `SELECT o.*,e.name AS event_name,e.description AS event_description,e.payment_instructions,e.starts_at,
      ${QUESTION_WINDOW} AS questions_open,
      e.is_paid,e.price,e.capacity,e.max_per_user,e.attendance_mode,p.name AS place_name,p.address AS place_address,p.map_url AS place_map_url,
      u.first_name,u.last_name,u.phone,u.username,${USER_FULL_NAME} AS full_name,
      tr.name AS team_name,tr.members_json AS team_members,tr.document_name AS team_document_name
      FROM orders o JOIN events e ON e.id=o.event_id
      JOIN users u ON u.id=o.user_id LEFT JOIN places p ON p.id=e.place_id
      LEFT JOIN team_registrations tr ON tr.order_id=o.id`;
  }
  async getEventPricing(userId, eventId, exactStudentNumberLength = null, { requirePhone = false, allowGuest = false } = {}) {
    userId = int(userId, 'شناسه کاربر'); eventId = int(eventId, 'شناسه رویداد');
    const [user, event] = await Promise.all([this.getUser(userId), this.getEvent(eventId)]);
    if (!event?.registration_open) throw domainError('EVENT_INACTIVE', 'این رویداد موجود نیست یا ثبت‌نام آن متوقف شده است');
    if (!user || (requirePhone && !user.phone)) {
      if (allowGuest) return { event, account_required: true };
      throw domainError('ACCOUNT_REQUIRED', 'ابتدا حساب کاربری بسازید');
    }
    return { event, profile: user.profile, ...resolveEventPricing(event, user.profile, configuredStudentNumberLength(exactStudentNumberLength)),
      requires_tariff_choice: event.pricing_mode === 'differentiated'
        && (event.fum_student_entrance_year != null || user.profile.short_registration === true)
        && !Object.hasOwn(user.profile, 'is_fum_student') };
  }
  async quoteOrder(userId, eventId, quantity, exactStudentNumberLength = null, team = false) {
    quantity = int(quantity, 'تعداد بلیت', 100);
    const pricing = await this.getEventPricing(userId, eventId, exactStudentNumberLength);
    return this.orderQuote(pricing, quantity, team);
  }
  orderQuote(pricing, quantity, team) {
    if (pricing.requires_student_number) throw domainError('STUDENT_PROFILE_INCOMPLETE');
    const entranceYear = pricing.event.fum_student_entrance_year;
    if (pricing.requires_entrance_year || (entranceYear != null && pricing.requires_tariff_choice))
      throw domainError('ENTRANCE_YEAR_REQUIRED');
    if (Boolean(pricing.event.team_registration) !== team)
      throw domainError('INVALID_INPUT', 'برای ادامه از دکمهٔ ثبت‌نام همین رویداد استفاده کنید');
    const total_price = pricing.unit_price * (team ? 1 : quantity);
    if (!Number.isSafeInteger(total_price)) throw domainError('INVALID_INPUT', 'مبلغ کل معتبر نیست');
    return { event_id: pricing.event.id, quantity, pricing_group: pricing.pricing_group, unit_price: pricing.unit_price, total_price,
      ...(entranceYear != null && pricing.pricing_group === 'fum_student' ? { fum_student_entrance_year: entranceYear } : {}),
      ...(team ? { team_registration: 1 } : {}) };
  }
  async reserve(userId, eventId, quantity, key, expectedQuote = null, exactStudentNumberLength = null, teamDraft = null) {
    userId = int(userId, 'شناسه کاربر'); eventId = int(eventId, 'شناسه رویداد'); quantity = int(quantity, 'تعداد بلیت', 100);
    key = string(key, 'شناسه درخواست', 200, true);
    const existing = await this.one('SELECT id,user_id,event_id,quantity FROM orders WHERE request_key=?', key);
    if (existing) return this.existingReservation(existing, userId, eventId, quantity);
    const team = Number(Boolean(teamDraft));
    const form=team?{revision:0,fields:[]}:await this.getRegistrationForm(eventId);
    const response=expectedQuote?.registration_form;
    if(form.fields.length && (!response || response.revision!==form.revision)) throw domainError('FORM_CHANGED','فرم ثبت‌نام تغییر کرده است. دوباره ثبت‌نام کنید.');
    const answers=form.fields.map((field,i)=>({...field,answer:this.validateRegistrationAnswer(field,response?.answers?.[i])}));
    const pricing = await this.getEventPricing(userId, eventId, exactStudentNumberLength);
    const quote = this.orderQuote(pricing, quantity, Boolean(team));
    if (expectedQuote && (expectedQuote.pricing_group !== quote.pricing_group || Number(expectedQuote.unit_price) !== quote.unit_price
      || Number(expectedQuote.quantity) !== quantity
      || (expectedQuote.fum_student_entrance_year ?? null) !== (quote.fum_student_entrance_year ?? null))) {
      throw domainError('PRICE_CHANGED');
    }
    const id = crypto.randomUUID();
    const fumFlag = "COALESCE(json_extract(u.profile_json,'$.is_fum_student'),0) IN (1,'1','true')";
    const studentNumber = "CAST(json_extract(u.profile_json,'$.student_number') AS TEXT)";
    let pricingGuard;
    let pricingValues;
    if (quote.pricing_group === 'fixed') {
      pricingGuard = "e.pricing_mode='fixed' AND (CASE WHEN e.is_paid=1 THEN e.price ELSE 0 END)=?";
      pricingValues = [quote.unit_price];
    } else if (quote.pricing_group === 'general') {
      pricingGuard = `e.pricing_mode='differentiated' AND e.price=? AND (${fumFlag})=?`;
      pricingValues = [quote.unit_price, Number(isFumStudent(pricing.profile))];
    } else {
      pricingGuard = `e.pricing_mode='differentiated' AND e.fum_student_price=? AND (${fumFlag})
        AND length(${studentNumber})=? AND ${studentNumber} NOT GLOB '*[^0-9۰-۹٠-٩]*'`;
      pricingValues = [quote.unit_price, configuredStudentNumberLength(exactStudentNumberLength)];
    }
    if (quote.pricing_group !== 'fixed') {
      const eventYear = pricing.event.fum_student_entrance_year;
      pricingGuard += ' AND e.fum_student_entrance_year IS ?';
      pricingValues.push(eventYear);
      if (eventYear != null && isFumStudent(pricing.profile)) {
        // Compare the source value so legacy profiles with localized digits also work.
        pricingGuard += " AND CAST(json_extract(u.profile_json,'$.entrance_year') AS TEXT) IS ?";
        pricingValues.push(String(pricing.profile.entrance_year));
      }
    }
    let tickets;
    for (let attempt = 0; attempt < 5; attempt++) {
      tickets = ticketBatch(team ? 1 : quantity);
      try {
        const results = await this.db.batch([
          this.stmt(`INSERT INTO orders(id,request_key,user_id,event_id,quantity,unit_price,pricing_group,fum_student_entrance_year,status,expires_at,team_registration)
            SELECT ?,?,u.id,e.id,?,?,?,?,?,CASE WHEN ?>0 THEN unixepoch()+900 ELSE NULL END,?
            FROM events e,users u WHERE e.id=? AND u.id=? AND ${REGISTRATION_OPEN} AND u.is_deleted=0 AND e.team_registration=? AND ${pricingGuard}
              AND (?=0 OR ${PENDING_SEATS}+?<=${PENDING_LIMIT})
              AND (?=1 OR COALESCE((SELECT revision FROM event_registration_forms WHERE event_id=e.id),0)=?)
              ${team ? `AND u.phone<>'' AND ? BETWEEN e.team_min_members AND 3 AND EXISTS(
                SELECT 1 FROM team_registrations WHERE id=? AND captain_id=u.id AND event_id=e.id AND order_id IS NULL
                  AND members_ready=1 AND name<>'' AND name=? AND members_json=? AND document_file_id<>'' AND document_file_id=? AND json_array_length(members_json)=?)` : ''}`,
            id, key, quantity, quote.unit_price, quote.pricing_group, quote.fum_student_entrance_year ?? null,
            quote.unit_price > 0 ? 'reserved' : 'approved', quote.unit_price, team,
            eventId, userId, team, ...pricingValues, quote.unit_price, quantity, team,form.revision,
            ...(team ? [quantity, teamDraft.id, teamDraft.name, teamDraft.members_json, teamDraft.document_file_id, quantity] : [])),
          ...(team ? [this.stmt(`UPDATE team_registrations SET order_id=?,document_prompt_id=NULL,updated_at=unixepoch()
            WHERE id=? AND changes()>0`, id, teamDraft.id)] : []),
          this.stmt(`INSERT INTO tickets(id,token,checkin_code,order_id)
            SELECT json_extract(value,'$.id'),json_extract(value,'$.token'),json_extract(value,'$.checkin_code'),? FROM json_each(?)
            WHERE EXISTS(SELECT 1 FROM orders WHERE id=?)`, id, JSON.stringify(tickets), id),
          ...(answers.length?[this.stmt('INSERT INTO order_registration_answers(order_id,form_revision,answers_json) SELECT id,?,? FROM orders WHERE id=?',form.revision,JSON.stringify(answers),id)]:[]),
        ]);
        if (Number(results[0]?.meta?.changes) !== 1) {
          const event = await this.getEvent(eventId);
          if(!team && (await this.getRegistrationForm(eventId)).revision!==form.revision) throw domainError('FORM_CHANGED','فرم ثبت‌نام تغییر کرده است. دوباره ثبت‌نام کنید.');
          if (!event?.registration_open) throw domainError('EVENT_INACTIVE', 'این رویداد موجود نیست یا ثبت‌نام آن متوقف شده است');
          if (quote.unit_price > 0) {
            const pending = await this.one(`SELECT ${PENDING_SEATS}+?>${PENDING_LIMIT} AS is_full FROM events e WHERE e.id=?`, quantity, eventId);
            if (pending?.is_full) throw domainError(event.remaining < quantity ? 'EVENT_FULL' : 'PENDING_RESERVATION_LIMIT');
          }
          throw domainError(team ? 'TEAM_DRAFT_CHANGED' : 'PRICE_CHANGED');
        }
        break;
      } catch (e) {
        // A retry racing the original request returns its booking; only short-code collisions are retried.
        const retry = await this.one('SELECT id,user_id,event_id,quantity FROM orders WHERE request_key=?', key);
        if (retry) return this.existingReservation(retry, userId, eventId, quantity);
        if (!/tickets\.checkin_code/i.test(String(e)) || attempt === 4) throw mapDbError(e);
      }
    }
    const order = await this.getOrder(id);
    if (!order) {
      if (!await this.getUser(userId)) throw domainError('ACCOUNT_REQUIRED', 'ابتدا حساب کاربری بسازید');
      throw domainError('EVENT_INACTIVE', 'رویداد پیدا نشد یا فعال نیست');
    }
    return { order, tickets: order.tickets };
  }
  async existingReservation(existing, userId, eventId, quantity) {
    if (existing.user_id !== userId || existing.event_id !== eventId || existing.quantity !== quantity)
      throw domainError('IDEMPOTENCY_CONFLICT', 'شناسه درخواست قبلا برای رزرو دیگری استفاده شده است');
    const order = await this.getOrder(existing.id);
    return { order, tickets: order.tickets, duplicate: true };
  }
  async getOrder(id) {
    const row = await this.one(`${this.orderSelect()} WHERE o.id=?`, String(id));
    return row ? { ...row, tickets: await this.getTicketsByOrder(id) } : null;
  }
  async countApprovedTickets(userId, eventId) {
    const row = await this.one("SELECT COALESCE(SUM(quantity),0) AS count FROM orders WHERE user_id=? AND event_id=? AND status='approved'", Number(userId), Number(eventId));
    return Number(row?.count || 0);
  }
  async listOrders({ eventId, status, userId, limit = 100, offset = 0 } = {}) {
    const where = [], values = [];
    if (eventId != null) { where.push('o.event_id=?'); values.push(Number(eventId)); }
    if (status) { where.push('o.status=?'); values.push(String(status)); }
    if (userId != null) { where.push('o.user_id=?'); values.push(Number(userId)); }
    return this.all(`${this.orderSelect()} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY o.created_at DESC,o.id LIMIT ? OFFSET ?`, ...values, ...paging(limit, offset));
  }
  async submitReceipt(orderId, userId, fileId, type = 'photo', key = '') {
    if (!['photo', 'document'].includes(type)) throw domainError('INVALID_INPUT', 'نوع رسید معتبر نیست');
    const order = await this.getOrder(orderId);
    if (!order || order.user_id !== Number(userId)) throw domainError('NOT_FOUND', 'رزرو پیدا نشد');
    if (order.status === 'pending' && order.receipt_file_id === fileId) return { ...order, duplicate: true };
    const r = await this.run(`UPDATE orders SET status='pending',receipt_file_id=?,receipt_type=?,receipt_key=?,
      expires_at=unixepoch()+86400,updated_at=unixepoch() WHERE id=? AND user_id=? AND status='reserved' AND expires_at>unixepoch()`,
      string(fileId, 'رسید', 1000, true), type, String(key), String(orderId), Number(userId));
    if (!r.meta.changes) throw domainError('ORDER_EXPIRED', 'رزرو منقضی شده یا قبلا بررسی شده است');
    return this.getOrder(orderId);
  }
  async reviewOrder(id, approve, actorId) {
    const next = approve ? 'approved' : 'rejected';
    const r = await this.run(`UPDATE orders SET status=?,reviewed_by=?,reviewed_at=unixepoch(),
      expires_at=NULL,updated_at=unixepoch() WHERE id=? AND status='pending' AND expires_at>unixepoch()`,
      next, Number(actorId), String(id));
    const order = await this.getOrder(id);
    if (!order) throw domainError('NOT_FOUND', 'رزرو پیدا نشد');
    if (!r.meta.changes) {
      if (order.status === next) return { ...order, already_reviewed: true, previous_status: next };
      if (['reserved', 'pending'].includes(order.status) && order.expires_at <= Math.floor(Date.now() / 1000))
        throw domainError('ORDER_EXPIRED', 'مهلت رزرو تمام شده است و امکان تایید آن وجود ندارد');
      throw domainError('ORDER_ALREADY_REVIEWED', 'این رزرو آماده بررسی نیست یا قبلا تعیین تکلیف شده است');
    }
    await this.audit(actorId, approve ? 'approve_order' : 'reject_order', id, { quantity: order.quantity });
    return { ...order, previous_status: 'pending', already_reviewed: false };
  }
  async approveExpiredPayment(id, actorId) {
    const order = await this.getOrder(id);
    if (!order) throw domainError('NOT_FOUND', 'سفارش پیدا نشد');
    if (order.status === 'approved') return { ...order, already_reviewed: true };
    if (order.status !== 'expired' || order.unit_price <= 0) {
      throw domainError('ORDER_NOT_EXPIRED', 'فقط پرداخت سفارش‌های منقضی دارای هزینه را می‌توان از این مسیر تأیید کرد');
    }
    const ticketCount = order.team_registration ? 1 : order.quantity;
    if (order.tickets.length > ticketCount) {
      throw domainError('ORDER_TICKETS_MISMATCH', 'تعداد بلیت‌های سفارش با تعداد خرید یکسان نیست');
    }
    const actor = int(actorId, 'شناسه مدیر');
    const missing = ticketCount - order.tickets.length;
    const notification = `late-payment:${order.id}`;
    for (let attempt = 0; attempt < 5; attempt++) {
      const tickets = ticketBatch(missing);
      const steps = [this.stmt(`UPDATE orders SET status='approved',reviewed_by=?,reviewed_at=unixepoch(),
        expires_at=NULL,updated_at=unixepoch()
        WHERE id=? AND status='expired' AND unit_price>0
          AND EXISTS(SELECT 1 FROM users WHERE id=orders.user_id AND is_deleted=0)`, actor, order.id)];
      if (missing) {
        steps.push(this.stmt(`INSERT INTO tickets(id,token,checkin_code,order_id)
          SELECT json_extract(value,'$.id'),json_extract(value,'$.token'),json_extract(value,'$.checkin_code'),?
          FROM json_each(?) WHERE changes()>0`, order.id, JSON.stringify(tickets)));
      }
      steps.push(
        this.stmt(`INSERT INTO audit_log(actor_id,action,target,details_json)
          SELECT ?,'approve_expired_payment',?,json_object('quantity',?,'amount',?) WHERE changes()>0`,
          actor, order.id, order.quantity, orderAmount(order)),
        this.stmt(`INSERT INTO outbox(id,method,payload,dedupe_key)
          SELECT ?,'__notify_late_payment',json_object('order_id',?),? WHERE changes()>0
          ON CONFLICT(dedupe_key) DO NOTHING`, notification, order.id, notification),
      );
      let updated;
      try {
        [updated] = await this.db.batch(steps);
      } catch (error) {
        if (attempt < 4 && /tickets\.checkin_code/i.test(String(error))) continue;
        const expected = mapDbError(error);
        if (expected !== error) throw expected;
        throw new Error('Could not approve the expired payment', { cause: error });
      }
      const current = await this.getOrder(order.id);
      if (current?.status !== 'approved') {
        throw domainError('ORDER_UNAVAILABLE', 'وضعیت سفارش یا حساب کاربر دیگر برای تأیید در دسترس نیست');
      }
      return { ...current, already_reviewed: !updated.meta.changes };
    }
  }
  async cancelOrder(id, userId) {
    const r = await this.run(`UPDATE orders SET status='cancelled',updated_at=unixepoch() WHERE id=? AND user_id=? AND status IN ('reserved','pending')`, String(id), Number(userId));
    const order = await this.getOrder(id);
    if (!order || order.user_id !== Number(userId)) throw domainError('NOT_FOUND', 'رزرو پیدا نشد');
    if (!r.meta.changes && order.status !== 'cancelled') throw domainError('CANNOT_CANCEL', 'امکان لغو این رزرو وجود ندارد');
    return order;
  }
  ticketSelect(includeMeeting = false) {
    const meeting = includeMeeting ? "CASE WHEN o.status='approved' THEN e.meeting_url ELSE '' END AS meeting_url," : '';
    return `SELECT t.*,o.user_id,o.event_id,o.quantity,o.status AS order_status,o.expires_at,o.unit_price,o.pricing_group,
      o.team_registration,tr.name AS team_name,
      CASE WHEN t.checked_in_at IS NOT NULL THEN 'attended' ELSE o.status END AS status,
      e.name AS event_name,e.starts_at,e.poster_url,e.attendance_mode,${meeting}p.name AS place_name,p.address AS place_address,p.map_url AS place_map_url,
      u.first_name,u.last_name,u.phone,u.username,${USER_FULL_NAME} AS full_name
      FROM tickets t JOIN orders o ON o.id=t.order_id JOIN events e ON e.id=o.event_id
      JOIN users u ON u.id=o.user_id LEFT JOIN places p ON p.id=e.place_id LEFT JOIN team_registrations tr ON tr.order_id=o.id`;
  }
  async getTicketsByOrder(id) { return this.all(`${this.ticketSelect()} WHERE t.order_id=? ORDER BY t.rowid`, String(id)); }
  async getPublicTicket(token) { return this.one(`${this.ticketSelect(true)} WHERE t.token=?`, token); }
  async listTickets({ eventId, userId, limit = 100, offset = 0 } = {}) {
    const where = [], values = [];
    if (eventId != null) { where.push('o.event_id=?'); values.push(Number(eventId)); }
    if (userId != null) { where.push('o.user_id=?'); values.push(Number(userId)); }
    return this.all(`${this.ticketSelect()} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY t.created_at DESC,t.rowid DESC LIMIT ? OFFSET ?`, ...values, ...paging(limit, offset));
  }
  async getTicket(tokenOrId) {
    // Full tokens remain the private ticket-link credential; numeric codes are for authenticated check-in.
    const input = String(tokenOrId || '').trim();
    const exact = await this.one(`${this.ticketSelect()} WHERE t.token=? OR t.id=? LIMIT 1`, input, input);
    if (exact) return exact;
    const code = normalizeDigits(input).replace(/\D/g, '');
    if (/^\d{8}$/.test(code)) {
      const coded = await this.one(`${this.ticketSelect()} WHERE t.checkin_code=? LIMIT 1`, code);
      if (coded) return coded;
    }
    return this.one(`${this.ticketSelect()} WHERE t.legacy_code=? LIMIT 1`, input);
  }
  async checkIn(tokenOrId, actorId, scopedEventId = null) {
    const ticket = await this.getTicket(tokenOrId);
    if (!ticket || (scopedEventId !== null && Number(ticket.event_id) !== Number(scopedEventId))) throw domainError('NOT_FOUND', 'بلیت پیدا نشد');
    if (scopedEventId !== null && !await this.getEventAccess(scopedEventId, actorId)) throw domainError('NOT_FOUND', 'بلیت پیدا نشد');
    const r = await this.run(`UPDATE tickets SET checked_in_at=unixepoch(),checked_in_by=? WHERE id=? AND checked_in_at IS NULL
      AND EXISTS(SELECT 1 FROM orders WHERE id=tickets.order_id AND status='approved')
      AND (? IS NULL OR EXISTS(SELECT 1 FROM event_access a JOIN events e ON e.id=a.event_id
        WHERE a.event_id=? AND a.user_id=? AND a.expires_at>unixepoch() AND e.archived=0))`,
      Number(actorId), ticket.id, scopedEventId, scopedEventId, Number(actorId));
    if (scopedEventId !== null && !await this.getEventAccess(scopedEventId, actorId)) throw domainError('NOT_FOUND', 'بلیت پیدا نشد');
    const current = await this.getTicket(ticket.id);
    if (current.order_status !== 'approved') throw domainError('INVALID_TICKET', 'این بلیت تایید نشده یا لغو شده است');
    if (r.meta.changes) await this.audit(actorId, 'checkin', ticket.id, {});
    return { ...current, already_checked_in: !r.meta.changes };
  }
  async undoCheckIn(tokenOrId, actorId) {
    const ticket = await this.getTicket(tokenOrId);
    if (!ticket) throw domainError('NOT_FOUND', 'بلیت پیدا نشد');
    await this.run('UPDATE tickets SET checked_in_at=NULL,checked_in_by=NULL WHERE id=?', ticket.id);
    await this.audit(actorId, 'undo_checkin', ticket.id, {});
    return this.getTicket(ticket.id);
  }
  async deleteTicket() { throw domainError('USE_ORDER_CANCELLATION', 'برای حفظ سوابق بلیت را حذف نمیکنیم و رزرو باید لغو یا رد شود'); }
  async flushReserves(eventId, actorId) {
    const result = await this.run("UPDATE orders SET status='cancelled',updated_at=unixepoch() WHERE event_id=? AND status IN ('reserved','pending')", int(eventId, 'شناسه رویداد'));
    await this.audit(actorId, 'flush_reserves', String(eventId), { orders: result.meta.changes });
    return { cancelled: result.meta.changes };
  }
  async expireOrders() {
    const cutoff = Math.floor(Date.now() / 1000);
    const notice = `⏳ مهلت ارسال رسید برای «%s» تمام شد و جای رزروشده آزاد شد.\n\nاگر مبلغ را واریز کرده‌اید، «پیگیری پرداخت» را بزنید. در صورت اختلال ربات، ${this.supportContact.replaceAll('%','%%')}\n\nاگر هنوز پرداخت نکرده‌اید، می‌توانید از «رویدادها» دوباره برای ثبت‌نام اقدام کنید.`;
    const [, expired] = await this.db.batch([
      this.stmt(`INSERT INTO outbox(id,method,payload,dedupe_key)
        SELECT 'receipt-expired:' || o.id,'sendMessage',json_object('chat_id',o.user_id,'text',printf(?,e.name),
          'reply_markup',json_object('inline_keyboard',json_array(json_array(
            json_object('text','پیگیری پرداخت','callback_data','sp:o:' || o.id))))),
          'receipt-expired:' || o.id
        FROM orders o JOIN users u ON u.id=o.user_id JOIN events e ON e.id=o.event_id
        WHERE o.status='reserved' AND o.expires_at<=? AND u.is_deleted=0
        ON CONFLICT(dedupe_key) DO NOTHING`, notice, cutoff),
      this.stmt(`UPDATE orders SET status='expired',updated_at=unixepoch()
        WHERE status IN ('reserved','pending') AND expires_at<=?`, cutoff),
    ]);
    return { expired: expired.meta.changes };
  }
  async getSupportOrder(orderId, userId) {
    return this.one(`SELECT o.id,o.team_registration,e.name AS event_name,s.id AS ticket_id FROM orders o
      JOIN events e ON e.id=o.event_id JOIN users u ON u.id=o.user_id AND u.is_deleted=0
      LEFT JOIN support_tickets s ON s.order_id=o.id
      WHERE o.id=? AND o.user_id=? AND o.unit_price>0 AND (o.status='expired' OR o.team_registration=1 OR s.id IS NOT NULL)`,
      String(orderId), int(userId, 'شناسه کاربر'));
  }
  async getSupportTicket(ticketId, userId = null) {
    const own = userId != null ? 'AND o.user_id=? AND u.is_deleted=0' : '';
    return this.one(`${SUPPORT_TICKET} WHERE s.id=? ${own}`, int(ticketId, 'شماره تیکت'),
      ...(userId != null ? [int(userId, 'شناسه کاربر')] : []));
  }
  async listSupportTickets({ userId = null, status = '', limit = 25, offset = 0 } = {}) {
    const where = [], args = [];
    if (userId != null) { where.push('o.user_id=? AND u.is_deleted=0'); args.push(int(userId, 'شناسه کاربر')); }
    if (Object.hasOwn(SUPPORT_STATUSES, status)) { where.push('s.status=?'); args.push(status); }
    return this.all(`${SUPPORT_TICKET} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY s.updated_at DESC,s.id DESC LIMIT ? OFFSET ?`, ...args, ...paging(limit, offset));
  }
  async listSupportMessages(ticketId, { limit = 25, offset = 0 } = {}) {
    return this.all(`SELECT id,sender,text,file_id<>'' AS has_file,created_at
      FROM support_messages WHERE ticket_id=? ORDER BY id DESC LIMIT ? OFFSET ?`,
      int(ticketId, 'شماره تیکت'), ...paging(limit, offset));
  }
  async getSupportAttachment(ticketId, messageId) {
    return this.one('SELECT file_id FROM support_messages WHERE ticket_id=? AND id=?',
      int(ticketId, 'شماره تیکت'), int(messageId, 'شناسه پیام'));
  }
  async submitSupportMessage(orderId, userId, { text, fileId, requestKey }) {
    const id = String(orderId), actor = int(userId, 'شناسه کاربر');
    const message = string(text, 'متن تیکت', 1000), file = string(fileId, 'پیوست تیکت', 1000);
    const key = string(requestKey, 'شناسه درخواست', 200, true);
    if (!message && !file) throw domainError('INVALID_INPUT', 'توضیح یا فایل رسید را بفرستید');
    await this.db.batch([
      this.stmt(`INSERT INTO support_tickets(order_id)
        SELECT o.id FROM orders o JOIN users u ON u.id=o.user_id AND u.is_deleted=0
        WHERE o.id=? AND o.user_id=? AND o.unit_price>0 AND (o.status='expired' OR o.team_registration=1)
        ON CONFLICT(order_id) DO NOTHING`, id, actor),
      this.stmt(`INSERT INTO support_messages(ticket_id,sender,actor_id,request_key,text,file_id)
        SELECT s.id,'user',o.user_id,?,?,? FROM support_tickets s
        JOIN orders o ON o.id=s.order_id JOIN users u ON u.id=o.user_id AND u.is_deleted=0
        WHERE s.order_id=? AND o.user_id=?
        ON CONFLICT(request_key) DO NOTHING`, key, message, file, id, actor),
      this.stmt(`UPDATE support_tickets SET status=CASE
        WHEN status IN ('waiting_user','closed') THEN CASE WHEN assigned_to IS NULL THEN 'new' ELSE 'in_review' END
        ELSE status END, updated_at=unixepoch()
        WHERE order_id=? AND changes()>0`, id),
    ]);
    const result = await this.one(`SELECT m.ticket_id AS id FROM support_messages m JOIN support_tickets s ON s.id=m.ticket_id
      WHERE m.request_key=? AND m.sender='user' AND m.actor_id=? AND s.order_id=?`, key, actor, id);
    if (!result) throw domainError('NOT_FOUND', 'سفارش برای پیگیری در دسترس نیست');
    return result.id;
  }
  async changeSupportTicket(ticketId, actorId, action, isOwner = false) {
    const id = int(ticketId, 'شماره تیکت'), actor = int(actorId, 'شناسه مدیر');
    const actions = {
      claim: [`assigned_to=?,status=CASE WHEN status='new' THEN 'in_review' ELSE status END`,
        '(assigned_to IS NULL OR assigned_to=?)', [actor], [actor]],
      release: ['assigned_to=NULL', '(assigned_to=? OR ?=1)', [], [actor, Number(isOwner)]],
      close: ["status='closed'", 'assigned_to=?', [], [actor]],
    };
    if (!Object.hasOwn(actions, action)) throw domainError('INVALID_INPUT', 'عملیات تیکت معتبر نیست');
    const [update, guard, values, conditions] = actions[action];
    const updated = await this.one(`UPDATE support_tickets SET ${update},updated_at=unixepoch()
      WHERE id=? AND status<>'closed' AND ${guard} RETURNING id`, ...values, id, ...conditions);
    if (!updated) throw domainError('SUPPORT_UNAVAILABLE', 'تیکت بسته است یا در اختیار مدیر دیگری است');
    await this.audit(actor, `support.${action}`, id);
  }
  async replyToSupportTicket(ticketId, actorId, { text, requestKey, waitForUser }) {
    const id = int(ticketId, 'شماره تیکت'), actor = int(actorId, 'شناسه مدیر');
    const message = string(text, 'متن پاسخ', 1000, true);
    if (!/^[a-f0-9-]{36}$/.test(String(requestKey || ''))) throw domainError('INVALID_INPUT', 'شناسه پاسخ معتبر نیست');
    const key = `support-reply:${actor}:${requestKey}`;
    const [saved] = await this.db.batch([
      this.stmt(`INSERT INTO support_messages(ticket_id,sender,actor_id,request_key,text)
        SELECT s.id,'admin',?,?,? FROM support_tickets s JOIN orders o ON o.id=s.order_id
        JOIN users u ON u.id=o.user_id AND u.is_deleted=0
        WHERE s.id=? AND s.assigned_to=? AND s.status<>'closed'
        ON CONFLICT(request_key) DO NOTHING`, actor, key, message, id, actor),
      this.stmt(`INSERT INTO outbox(id,method,payload,dedupe_key)
        SELECT ?, 'sendMessage', json_object('chat_id',o.user_id,'text',?,
          'reply_markup',json_object('inline_keyboard',json_array(json_array(
            json_object('text','مشاهده و پاسخ','callback_data',?))))), ?
        FROM support_tickets s JOIN orders o ON o.id=s.order_id
        WHERE s.id=? AND changes()>0`, key, `💬 پاسخ پشتیبانی به تیکت #${id}\n\n${message}`, `sp:v:${id}:0`, key, id),
      this.stmt('UPDATE support_tickets SET status=?,updated_at=unixepoch() WHERE id=? AND changes()>0',
        waitForUser ? 'waiting_user' : 'in_review', id),
    ]);
    if (!saved.meta.changes && !await this.one('SELECT id FROM support_messages WHERE ticket_id=? AND request_key=?', id, key)) {
      throw domainError('SUPPORT_UNAVAILABLE', 'برای پاسخ، تیکت باز را به خودتان اختصاص دهید و دسترسی کاربر را بررسی کنید');
    }
  }
  async listAdmins() { return this.all('SELECT * FROM admins ORDER BY user_id'); }
  async recordGateScan(eventId,actorId,data,scoped=false){
    if(!data||typeof data!=='object')throw domainError('INVALID_INPUT','اسکن نامعتبر است.');
    const event=Number(eventId),actor=Number(actorId),id=string(data.id,'شناسه اسکن',36,true),ticket=string(data.ticket_id,'شناسه بلیت',100,true),gate=string(data.gate,'نام ورودی',60,true);
    if(!/^[a-f0-9-]{36}$/.test(id)||!Number.isSafeInteger(data.observed_at)||data.observed_at<Date.now()/1000-86400||data.observed_at>Date.now()/1000+300)throw domainError('INVALID_INPUT','زمان یا شناسه اسکن معتبر نیست.');
    const at=data.observed_at;
    await this.db.batch([
      this.stmt(`UPDATE tickets SET checked_in_at=unixepoch(),checked_in_by=? WHERE id=? AND checked_in_at IS NULL
        AND EXISTS(SELECT 1 FROM orders o JOIN events e ON e.id=o.event_id WHERE o.id=tickets.order_id AND o.event_id=? AND o.status='approved' AND e.archived=0)
        AND NOT EXISTS(SELECT 1 FROM gate_scans WHERE id=?)
        AND (?=0 OR EXISTS(SELECT 1 FROM event_access WHERE event_id=? AND user_id=? AND expires_at>unixepoch()))`,actor,ticket,event,id,Number(scoped),event,actor),
      this.stmt(`INSERT OR IGNORE INTO gate_scans(id,event_id,ticket_id,actor_id,gate,observed_at,result)
        SELECT ?,o.event_id,t.id,?,?,?,CASE WHEN changes()>0 THEN 'accepted' WHEN o.status='approved' AND t.checked_in_at IS NOT NULL THEN 'duplicate' ELSE 'invalid' END
        FROM tickets t JOIN orders o ON o.id=t.order_id JOIN events e ON e.id=o.event_id
        WHERE t.id=? AND o.event_id=? AND e.archived=0 AND (?=0 OR EXISTS(SELECT 1 FROM event_access WHERE event_id=? AND user_id=? AND expires_at>unixepoch()))`,id,actor,gate,at,ticket,event,Number(scoped),event,actor),
    ]);
    const row=await this.one('SELECT * FROM gate_scans WHERE id=?',id);
    if(!row)return {id,result:'invalid'};
    if(row.actor_id!==actor||row.event_id!==event||row.ticket_id!==ticket||row.gate!==gate||row.observed_at!==at)throw domainError('IDEMPOTENCY_CONFLICT','شناسه اسکن قبلاً استفاده شده است.');
    return {id,result:row.result};
  }
  async listGateScans(eventId,{limit=100,offset=0}={}){
    return this.all('SELECT id,ticket_id,gate,observed_at,received_at,result FROM gate_scans WHERE event_id=? ORDER BY received_at DESC,id LIMIT ? OFFSET ?',Number(eventId),...paging(limit,offset));
  }
  async getEventCall(eventId){
    return this.one('SELECT * FROM event_calls WHERE event_id=?',Number(eventId));
  }
  async saveEventCall(eventId,data,actorId){
    if(typeof data.enabled!=='boolean'||!Number.isSafeInteger(data.closes_at)||data.closes_at<=0||
      (data.enabled&&data.closes_at<=Date.now()/1000))throw domainError('INVALID_INPUT','مهلت فراخوان معتبر نیست.');
    if(!await this.getEventSummary(eventId))throw domainError('NOT_FOUND','رویداد پیدا نشد');
    await this.run('INSERT INTO event_calls(event_id,enabled,closes_at,prompt) VALUES(?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET enabled=excluded.enabled,closes_at=excluded.closes_at,prompt=excluded.prompt',Number(eventId),Number(data.enabled),data.closes_at,string(data.prompt,'متن فراخوان',1000,true));
    await this.audit(actorId,'event.call.update',eventId);
    return this.getEventCall(eventId);
  }
  async submitApplication(eventId,userId,description,fileId,key){
    const text=string(description,'شرح پرونده',2000,true);
    const file=fileId?string(fileId,'شناسه فایل',512,true):null;
    await this.run(`INSERT OR IGNORE INTO event_applications(event_id,user_id,description,file_id,request_key)
      SELECT e.id,u.id,?,?,? FROM events e JOIN event_calls c ON c.event_id=e.id JOIN users u ON u.id=?
      WHERE e.id=? AND e.archived=0 AND c.enabled=1 AND c.closes_at>unixepoch() AND u.is_deleted=0 AND u.phone<>''`,text,file,key,userId,eventId);
    const row=await this.one('SELECT id,status FROM event_applications WHERE event_id=? AND user_id=?',Number(eventId),Number(userId));
    if(!row)throw domainError('INVALID_INPUT','مهلت فراخوان گذشته است یا حساب معتبر نیست.');
    return row;
  }
  async userApplications(userId){
    return this.all('SELECT a.id,e.name,a.status,a.review_note FROM event_applications a JOIN events e ON e.id=a.event_id WHERE a.user_id=? ORDER BY a.id DESC LIMIT 50',Number(userId));
  }
  async listApplications(eventId,{limit=100,offset=0}={}){
    return this.all(`SELECT a.id,a.user_id,${USER_FULL_NAME} AS full_name,a.description,a.file_id IS NOT NULL AS has_file,a.status,a.review_note
      FROM event_applications a JOIN users u ON u.id=a.user_id WHERE a.event_id=? ORDER BY a.id DESC LIMIT ? OFFSET ?`,Number(eventId),...paging(limit,offset));
  }
  async reviewApplication(eventId,applicationId,decision,note,actorId,scoped=false){
    if(!['accepted','rejected'].includes(decision))throw domainError('INVALID_INPUT','وضعیت بررسی معتبر نیست.');
    const text=string(note,'نظر بررسی',1000);
    const [changed]=await this.db.batch([
      this.stmt(`UPDATE event_applications SET status=?,review_note=?,reviewed_by=?,reviewed_at=unixepoch()
        WHERE id=? AND event_id=? AND status='submitted' AND (?=0 OR EXISTS(SELECT 1 FROM event_access a
          WHERE a.event_id=event_applications.event_id AND a.user_id=? AND a.role='manager' AND a.expires_at>unixepoch()))`,decision,text,actorId,Number(applicationId),Number(eventId),Number(scoped),actorId),
      this.stmt(`INSERT INTO audit_log(actor_id,action,target,details_json) SELECT ?,'application.review',?,? WHERE changes()>0`,actorId,String(applicationId),JSON.stringify({event_id:Number(eventId),decision})),
      this.stmt(`INSERT OR IGNORE INTO outbox(id,method,payload,dedupe_key)
        SELECT lower(hex(randomblob(16))),'sendMessage',json_object('chat_id',user_id,'text','نتیجه پرونده فراخوان: '||CASE status WHEN 'accepted' THEN 'پذیرفته شد' ELSE 'رد شد' END||char(10)||review_note),'application-review:'||id
        FROM event_applications a WHERE a.id=? AND a.event_id=? AND a.reviewed_by=? AND a.status=? AND changes()>0 AND EXISTS(SELECT 1 FROM users u WHERE u.id=a.user_id AND u.is_deleted=0)`,Number(applicationId),Number(eventId),actorId,decision),
    ]);
    if(!changed.meta.changes)throw domainError('INVALID_INPUT','پرونده قبلاً بررسی شده یا در دسترس نیست.');
    return {ok:true};
  }
  async getRegistrationForm(eventId) {
    const row=await this.one('SELECT revision,fields_json FROM event_registration_forms WHERE event_id=?',Number(eventId));
    return row?{revision:row.revision,fields:JSON.parse(row.fields_json)}:{revision:0,fields:[]};
  }
  async saveRegistrationForm(eventId,fields,actorId) {
    const event=await this.getEvent(eventId);
    if(!event||event.archived||event.team_registration)throw domainError('INVALID_INPUT','فرم فقط برای رویداد فردی موجود قابل تعریف است.');
    if(!Array.isArray(fields)||fields.length>5)throw domainError('INVALID_INPUT','حداکثر پنج پرسش مجاز است.');
    const clean=fields.map(field=>{
      if(!['text','number','yesno'].includes(field?.type)||typeof field.required!=='boolean')throw domainError('INVALID_INPUT','نوع پرسش معتبر نیست.');
      return {label:string(field.label,'عنوان پرسش',140,true),type:field.type,required:field.required};
    });
    await this.run('INSERT INTO event_registration_forms(event_id,fields_json) VALUES(?,?) ON CONFLICT(event_id) DO UPDATE SET revision=revision+1,fields_json=excluded.fields_json',Number(eventId),JSON.stringify(clean));
    await this.audit(actorId,'event.form.update',eventId,{count:clean.length});
    return this.getRegistrationForm(eventId);
  }
  validateRegistrationAnswer(field,answer) {
    const value=typeof answer==='string'?answer.trim():'';
    if(!value && !field.required)return '';
    if(!value || value.length>200 || (field.type==='number'&&!/^\d{1,12}$/.test(normalizeDigits(value))) ||
      (field.type==='yesno'&&!['بله','خیر'].includes(value))) throw domainError('INVALID_INPUT','پاسخ پرسش معتبر نیست.');
    return field.type==='number'?normalizeDigits(value):value;
  }
  async listRegistrationAnswers(eventId) {
    return this.all(`SELECT o.id AS order_id,${USER_FULL_NAME} AS full_name,a.answers_json FROM order_registration_answers a
      JOIN orders o ON o.id=a.order_id JOIN users u ON u.id=o.user_id WHERE o.event_id=? AND o.status='approved' ORDER BY o.created_at`,Number(eventId));
  }
  async joinWaitlist(eventId,userId,quantity=1,allowPaid=false) {
    const id=int(eventId,'شناسه رویداد');
    quantity=int(quantity,'تعداد',100);
    const existing=await this.one("SELECT id FROM event_waitlist WHERE event_id=? AND user_id=? AND status IN ('waiting','offered')",id,userId);
    if(existing)return {joined:true,duplicate:true};
    const r=await this.run(`INSERT OR IGNORE INTO event_waitlist(event_id,user_id,quantity)
      SELECT e.id,u.id,? FROM events e JOIN users u ON u.id=? WHERE e.id=? AND ${REGISTRATION_OPEN}
        AND (?=1 OR e.is_paid=0) AND u.is_deleted=0 AND u.phone<>''
        AND ((e.team_registration=0 AND ?<=e.max_per_user) OR (e.team_registration=1 AND ? BETWEEN e.team_min_members AND 3))
        AND NOT EXISTS(SELECT 1 FROM orders WHERE event_id=e.id AND user_id=u.id AND ${OCCUPIED})
        AND e.capacity<?+(SELECT COALESCE(SUM(quantity),0) FROM orders WHERE event_id=e.id AND ${OCCUPIED})+
          (SELECT COALESCE(SUM(quantity),0) FROM event_waitlist WHERE event_id=e.id AND status='offered' AND offered_until>unixepoch())`,quantity,userId,id,Number(allowPaid),quantity,quantity,quantity);
    return {joined:Boolean(r.meta.changes)};
  }
  async leaveWaitlist(eventId,userId) {
    await this.run("UPDATE event_waitlist SET status='withdrawn' WHERE event_id=? AND user_id=? AND status IN ('waiting','offered')",Number(eventId),Number(userId));
  }
  async otherWaitlistHold(eventId,userId) {
    return Number((await this.one("SELECT COALESCE(SUM(quantity),0) AS count FROM event_waitlist WHERE event_id=? AND user_id<>? AND status='offered' AND offered_until>unixepoch()",Number(eventId),Number(userId))).count);
  }
  async offerWaitlist(allowPaid=false) {
    await this.db.batch([
      this.stmt(`UPDATE event_waitlist SET status='expired' WHERE status='offered' AND offered_until<=unixepoch()`),
      this.stmt(`UPDATE event_waitlist SET status='withdrawn' WHERE status IN ('waiting','offered') AND EXISTS(
        SELECT 1 FROM events e WHERE e.id=event_waitlist.event_id AND (e.archived=1 OR
          (e.team_registration=0 AND event_waitlist.quantity>e.max_per_user) OR (e.team_registration=1 AND event_waitlist.quantity NOT BETWEEN e.team_min_members AND 3)))`),
      this.stmt(`UPDATE event_waitlist SET status='offered',offered_until=unixepoch()+900
        WHERE id IN (SELECT MIN(w.id) FROM event_waitlist w JOIN events e ON e.id=w.event_id JOIN users u ON u.id=w.user_id
          WHERE w.status='waiting' AND u.is_deleted=0 AND ${REGISTRATION_OPEN}
           AND (?=1 OR e.is_paid=0)
           AND NOT EXISTS(SELECT 1 FROM event_waitlist a WHERE a.event_id=e.id AND a.status='offered')
           AND e.capacity>=w.quantity+(SELECT COALESCE(SUM(quantity),0) FROM orders WHERE event_id=e.id AND ${OCCUPIED})
           AND NOT EXISTS(SELECT 1 FROM orders WHERE event_id=e.id AND user_id=w.user_id AND ${OCCUPIED})
          GROUP BY e.id)`,Number(allowPaid)),
      this.stmt(`INSERT OR IGNORE INTO outbox(id,method,payload,dedupe_key)
        SELECT lower(hex(randomblob(16))),'sendMessage',json_object('chat_id',w.user_id,'text',w.quantity||' جای خالی برای رویداد «'||e.name||'» تا ۱۵ دقیقه برای شما نگه داشته شد. برای ثبت‌نام: /start getTicket_'||e.id),
        'waitlist:'||w.id FROM event_waitlist w JOIN events e ON e.id=w.event_id WHERE w.status='offered' AND w.offered_until>unixepoch()`),
    ]);
  }
  async issueCertificates(eventId,actorId) {
    const id=int(eventId,'شناسه رویداد');
    const result=await this.run(`INSERT OR IGNORE INTO event_certificates(event_id,user_id,token,holder_name,event_name,starts_at)
      SELECT e.id,u.id,lower(hex(randomblob(24))),${USER_FULL_NAME},e.name,e.starts_at
      FROM events e JOIN orders o ON o.event_id=e.id JOIN users u ON u.id=o.user_id
      WHERE e.id=? AND e.archived=0 AND o.status='approved' AND o.team_registration=0 AND u.is_deleted=0 AND ${USER_FULL_NAME}<>''
      AND EXISTS(SELECT 1 FROM tickets t WHERE t.order_id=o.id AND t.checked_in_at IS NOT NULL)`,id);
    await this.audit(actorId,'certificate.issue',id,{count:result.meta.changes});
    return {issued:result.meta.changes};
  }
  async listCertificates(eventId) {
    return this.all('SELECT token,holder_name,event_name,starts_at,issued_at,revoked_at FROM event_certificates WHERE event_id=? ORDER BY holder_name,token',Number(eventId));
  }
  async listUserCertificates(userId) {
    return this.all('SELECT token,event_name FROM event_certificates WHERE user_id=? AND revoked_at IS NULL ORDER BY issued_at DESC LIMIT 50',Number(userId));
  }
  async revokeCertificate(eventId,token,actorId) {
    const changed=await this.run('UPDATE event_certificates SET revoked_at=unixepoch() WHERE event_id=? AND token=? AND revoked_at IS NULL',Number(eventId),token);
    if(changed.meta.changes) await this.audit(actorId,'certificate.revoke',eventId,{token});
    return {revoked:Boolean(changed.meta.changes)};
  }
  async getCertificate(token) {
    return this.one(`SELECT c.holder_name,c.event_name,c.starts_at,c.issued_at,
      (c.revoked_at IS NULL AND u.is_deleted=0 AND EXISTS(SELECT 1 FROM orders o JOIN tickets t ON t.order_id=o.id
        WHERE o.user_id=c.user_id AND o.event_id=c.event_id AND o.status='approved' AND o.team_registration=0 AND t.checked_in_at IS NOT NULL)) AS valid
      FROM event_certificates c JOIN users u ON u.id=c.user_id WHERE c.token=?`,token);
  }
  async setEventReminder(eventId,userId,enabled) {
    const id=int(eventId,'شناسه رویداد');
    if (!enabled) {
      await this.db.batch([
        this.stmt('DELETE FROM event_reminders WHERE event_id=? AND user_id=?',id,userId),
        this.stmt("DELETE FROM outbox WHERE status='pending' AND dedupe_key LIKE ?",'reminder:'+id+':'+userId+':%'),
      ]);
      return true;
    }
    const result=await this.run(`INSERT OR IGNORE INTO event_reminders(event_id,user_id)
      SELECT e.id,? FROM events e WHERE e.id=? AND e.archived=0 AND EXISTS(
        SELECT 1 FROM orders WHERE event_id=e.id AND user_id=? AND status='approved')`,userId,id,userId);
    return Boolean(result.meta.changes || await this.one('SELECT 1 FROM event_reminders WHERE event_id=? AND user_id=?',id,userId));
  }
  async queueEventReminders(at) {
    await this.db.batch([
      this.stmt(`INSERT OR IGNORE INTO outbox(id,method,payload,dedupe_key)
        SELECT lower(hex(randomblob(16))),'sendMessage',json_object('chat_id',r.user_id,'text','یادآوری رویداد «'||e.name||'» تا کمتر از ۲۴ ساعت دیگر برگزار می‌شود. برای جزئیات به بلیت‌های من مراجعه کنید. /unremind '||e.id),
        'reminder:'||e.id||':'||r.user_id||':'||e.starts_at
        FROM event_reminders r JOIN events e ON e.id=r.event_id JOIN users u ON u.id=r.user_id
        WHERE e.archived=0 AND u.is_deleted=0 AND unixepoch(e.starts_at)>? AND unixepoch(e.starts_at)<=?
          AND COALESCE(r.sent_for_start,'')<>e.starts_at AND EXISTS(SELECT 1 FROM orders o WHERE o.event_id=e.id AND o.user_id=r.user_id AND o.status='approved')`,at,at+86400),
      this.stmt(`UPDATE event_reminders SET sent_for_start=(SELECT starts_at FROM events WHERE id=event_id)
        WHERE EXISTS(SELECT 1 FROM events e JOIN outbox o ON o.dedupe_key='reminder:'||e.id||':'||event_reminders.user_id||':'||e.starts_at
          WHERE e.id=event_reminders.event_id)`),
    ]);
  }
  async hasEventAccess(userId) {
    return Boolean(await this.one('SELECT 1 FROM event_access a JOIN events e ON e.id=a.event_id WHERE a.user_id=? AND a.expires_at>unixepoch() AND e.archived=0 LIMIT 1', Number(userId)));
  }
  async getEventAccess(eventId, userId) {
    return this.one('SELECT a.role FROM event_access a JOIN events e ON e.id=a.event_id WHERE a.event_id=? AND a.user_id=? AND a.expires_at>unixepoch() AND e.archived=0', Number(eventId), Number(userId));
  }
  async listAccessibleEvents(userId) {
    return this.all('SELECT e.id,e.name,e.active,a.role,a.expires_at FROM event_access a JOIN events e ON e.id=a.event_id WHERE a.user_id=? AND a.expires_at>unixepoch() AND e.archived=0 ORDER BY e.id DESC', Number(userId));
  }
  async listEventAccess(eventId) {
    return this.all('SELECT user_id,role,expires_at FROM event_access WHERE event_id=? ORDER BY user_id', Number(eventId));
  }
  async grantEventAccess(eventId, userId, role, expiresAt, actorId) {
    const id = int(eventId, 'شناسه رویداد'), user = int(userId, 'شناسه کاربر');
    const expiry = int(expiresAt, 'مهلت دسترسی');
    if (!['manager','checkin'].includes(role) || expiry <= Date.now()/1000 || expiry > Date.now()/1000+366*86400)
      throw domainError('INVALID_INPUT', 'نقش یا مهلت دسترسی معتبر نیست');
    if (!await this.getEventSummary(id)) throw domainError('NOT_FOUND', 'رویداد پیدا نشد');
    await this.db.batch([
      this.stmt('INSERT INTO event_access(event_id,user_id,role,expires_at,granted_by) VALUES(?,?,?,?,?) ON CONFLICT(event_id,user_id) DO UPDATE SET role=excluded.role,expires_at=excluded.expires_at,granted_by=excluded.granted_by',id,user,role,expiry,actorId),
      this.stmt('INSERT INTO audit_log(actor_id,action,target,details_json) VALUES(?,?,?,?)',actorId,'event.access.grant',String(id),JSON.stringify({user_id:user,role,expires_at:expiry})),
    ]);
  }
  async revokeEventAccess(eventId,userId,actorId) {
    await this.db.batch([
      this.stmt('DELETE FROM event_access WHERE event_id=? AND user_id=?',Number(eventId),Number(userId)),
      this.stmt('INSERT INTO audit_log(actor_id,action,target,details_json) VALUES(?,?,?,?)',actorId,'event.access.revoke',String(eventId),JSON.stringify({user_id:Number(userId)})),
    ]);
  }
  async listTelegramAbuseBlocks({ limit = 50, offset = 0 } = {}) {
    return this.all(`SELECT stream_key,username,message_count,repeated_count,blocked_at
      FROM telegram_abuse_blocks WHERE unblocked_at IS NULL
      ORDER BY blocked_at DESC,stream_key LIMIT ? OFFSET ?`, ...paging(limit, offset));
  }
  async unblockTelegramAbuse(userId, actorId) {
    const streamKey = String(int(userId, 'شناسه تلگرام'));
    await this.db.batch([
      this.stmt('UPDATE telegram_abuse_blocks SET unblocked_at=unixepoch() WHERE stream_key=? AND unblocked_at IS NULL', streamKey),
      this.stmt(`INSERT INTO audit_log(actor_id,action,target,details_json)
        SELECT ?,'telegram_abuse.unblock',?,'{}' WHERE changes()>0`, int(actorId, 'شناسه مدیر'), streamKey),
    ]);
  }
  async getAdmin(userId) { return this.one('SELECT * FROM admins WHERE user_id=?', Number(userId)); }
  async setAdmin(userId, role = 'admin') {
    if (!['admin', 'checkin'].includes(role)) throw domainError('INVALID_INPUT', 'نقش معتبر نیست');
    await this.run('INSERT INTO admins(user_id,role) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET role=excluded.role', int(userId, 'شناسه مدیر'), role);
    return this.getAdmin(userId);
  }
  async removeAdmin(userId) { await this.run('DELETE FROM admins WHERE user_id=?', int(userId, 'شناسه مدیر')); return { deleted: true }; }
  async stats() {
    return this.one(`SELECT
      (SELECT COUNT(*) FROM users WHERE is_deleted=0) AS users,
      (SELECT COUNT(*) FROM events WHERE archived=0) AS events,
      (SELECT COUNT(*) FROM events e WHERE ${REGISTRATION_OPEN}) AS active_events,
      (SELECT COUNT(*) FROM orders WHERE status='pending' AND expires_at>unixepoch()) AS pending_orders,
      (SELECT COUNT(*) FROM tickets t JOIN orders o ON o.id=t.order_id WHERE o.status='approved') AS tickets,
      (SELECT COUNT(*) FROM tickets t JOIN orders o ON o.id=t.order_id WHERE o.status='approved' AND t.checked_in_at IS NOT NULL) AS attended,
      (SELECT COALESCE(SUM(unit_price*CASE WHEN team_registration=1 THEN 1 ELSE quantity END),0) FROM orders WHERE status='approved') AS revenue`);
  }
  async audit(actorId, action, target = '', details = {}) {
    await this.run('INSERT INTO audit_log(actor_id,action,target,details_json) VALUES(?,?,?,?)', actorId == null ? null : Number(actorId), String(action), String(target), JSON.stringify(details));
  }
  async enqueue(method, payload, dedupeKey = null) {
    const id = crypto.randomUUID();
    await this.run('INSERT OR IGNORE INTO outbox(id,method,payload,dedupe_key) VALUES(?,?,?,?)', id, method, JSON.stringify(payload), dedupeKey);
    return id;
  }
}
