import { displayName, domainError } from './store.js';

const open = `e.team_registration=1 AND e.archived=0 AND e.active=1
  AND COALESCE(e.registration_closes_at,unixepoch(NULLIF(e.starts_at,'')))>unixepoch()
  AND COALESCE(unixepoch(NULLIF(e.starts_at,'')),unixepoch()+1)>unixepoch()`;
const occupies = "(o.status='approved' OR (o.status IN ('reserved','pending') AND o.expires_at>unixepoch()))";
export const MAX_TEAM_PDF_BYTES = 10 * 1024 * 1024;
const clean = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ');
function validName(value, limit, message) {
  const name = clean(value);
  if (!name || name.length > limit || /[\p{Cc}]/u.test(name)) throw domainError('INVALID_INPUT', message);
  return name;
}

export function teamMembers(captain, teammates, min = 1) {
  if (!Array.isArray(teammates) || teammates.length + 1 < min || teammates.length > 2)
    throw domainError('INVALID_INPUT', `تعداد اعضای تیم با سرپرست باید بین ${min} و ۳ نفر باشد.`);
  const members = [captain, ...teammates].map(value => validName(value, 100, 'نام و نام خانوادگی هر عضو را حداکثر در ۱۰۰ نویسه وارد کنید.'));
  if (new Set(members.map(name => name.toLowerCase())).size !== members.length)
    throw domainError('INVALID_INPUT', 'نام‌های تکراری را از فهرست اعضا بردارید.');
  return members;
}

export async function teamTag(...values) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(values)));
  return Array.from(new Uint8Array(digest).subarray(0, 6), byte => byte.toString(16).padStart(2, '0')).join('');
}

export class TeamRegistrations {
  constructor(store) { this.store = store; }

  async openDraft(eventId, user) {
    const active = await this.store.one(`SELECT o.id FROM orders o WHERE o.event_id=? AND o.user_id=?
      AND o.team_registration=1 AND ${occupies}`, eventId, user.id);
    if (active) return { order_id: active.id };
    const name = validName(displayName(user), 100, 'ابتدا نام و نام خانوادگی حسابتان را تکمیل کنید.');
    await this.store.run(`INSERT INTO team_registrations(id,event_id,captain_id,members_json)
      SELECT ?,e.id,?,json_array(?) FROM events e WHERE e.id=? AND ${open}
      ON CONFLICT(event_id,captain_id) WHERE order_id IS NULL DO NOTHING`, crypto.randomUUID(), user.id, name, eventId);
    const draft = await this.store.one(`SELECT tr.*,e.name AS event_name,e.price,e.team_min_members
      FROM team_registrations tr JOIN events e ON e.id=tr.event_id
      WHERE tr.event_id=? AND tr.captain_id=? AND tr.order_id IS NULL AND ${open}`, eventId, user.id);
    if (!draft) throw domainError('EVENT_INACTIVE', 'ثبت‌نام تیمی این رویداد بسته است.');
    return draft;
  }

  async getDraft(id, actor) {
    const draft = await this.store.one(`SELECT tr.*,e.name AS event_name,e.price,e.team_min_members
      FROM team_registrations tr JOIN events e ON e.id=tr.event_id
      WHERE tr.id=? AND tr.captain_id=? AND tr.order_id IS NULL AND ${open}`, id, actor);
    if (!draft) throw domainError('NOT_FOUND', 'این پیش‌نویس تیمی در دسترس نیست.');
    return draft;
  }

  async submittedOrder(id, actor) {
    return this.store.one('SELECT order_id FROM team_registrations WHERE id=? AND captain_id=? AND order_id IS NOT NULL', id, actor);
  }

  async saveDraft(draft, values) {
    const name = values.name === undefined ? draft.name : validName(values.name, 100, 'نام تیم را حداکثر در ۱۰۰ نویسه وارد کنید.');
    const members = values.teammates === undefined ? draft.members_json
      : JSON.stringify(teamMembers(JSON.parse(draft.members_json)[0], values.teammates, draft.team_min_members));
    const membersReady = values.teammates === undefined ? draft.members_ready : 1;
    const changed = await this.store.run(`UPDATE team_registrations SET name=?,members_json=?,members_ready=?,updated_at=unixepoch()
      WHERE id=? AND captain_id=? AND order_id IS NULL AND EXISTS (SELECT 1 FROM events e WHERE e.id=event_id AND ${open})`,
      name, members, membersReady, draft.id, draft.captain_id);
    if (!changed.meta.changes) throw domainError('TEAM_DRAFT_CHANGED');
    return { ...draft, name, members_json: members, members_ready: membersReady };
  }

  async receiveDocument(id, actor, messageId, file) {
    if (!file?.file_id || file.mime_type !== 'application/pdf' || !/\.pdf$/i.test(file.file_name || '') ||
        !Number.isSafeInteger(file.file_size) || file.file_size <= 0 || file.file_size > MAX_TEAM_PDF_BYTES)
      throw domainError('INVALID_INPUT', 'مستندات را در قالب یک فایل PDF تا ۱۰ مگابایت بفرستید.');
    const fileName = clean(file.file_name).slice(0, 140);
    const changed = await this.store.run(`UPDATE team_registrations SET document_file_id=?,document_name=?,updated_at=unixepoch()
      WHERE id=? AND captain_id=? AND order_id IS NULL AND name<>'' AND members_ready=1 AND document_prompt_id=?
        AND EXISTS(SELECT 1 FROM events e WHERE e.id=event_id AND ${open})`, file.file_id, fileName, id, actor, messageId);
    if (!changed.meta.changes) throw domainError('TEAM_DRAFT_CHANGED');
    return this.getDraft(id, actor);
  }

  async promptTarget(actor, replyId) {
    return this.store.one(`SELECT 'team' AS kind,id FROM team_registrations WHERE captain_id=? AND document_prompt_id=?
      UNION ALL SELECT 'receipt',id FROM orders WHERE user_id=? AND receipt_prompt_id=?`,
      actor, replyId, actor, replyId);
  }

  async needsReceiptPrompt(actor) {
    const match = await this.store.one(`SELECT 1 FROM team_registrations tr JOIN events e ON e.id=tr.event_id
      WHERE tr.captain_id=? AND tr.order_id IS NULL AND tr.members_ready=1 AND ${open}
      UNION ALL SELECT 1 FROM orders o WHERE o.user_id=? AND o.team_registration=1 AND o.status='reserved' AND o.expires_at>unixepoch()
      LIMIT 1`, actor, actor);
    return Boolean(match);
  }

  async getOrderTeam(orderId, actor = null) {
    const item = await this.store.one(`SELECT tr.*,o.status,o.quantity,o.expires_at,e.name AS event_name,e.team_min_members,
      (${open}) AS editing_open, EXISTS(SELECT 1 FROM tickets WHERE order_id=o.id AND checked_in_at IS NOT NULL) AS checked_in
      FROM team_registrations tr JOIN orders o ON o.id=tr.order_id JOIN events e ON e.id=tr.event_id
      WHERE tr.order_id=? AND (? IS NULL OR tr.captain_id=?)`, orderId, actor, actor);
    if (!item) throw domainError('NOT_FOUND', 'تیم این سفارش در دسترس نیست.');
    return item;
  }

  async changeMembers(team, teammates, actor, isAdmin = false) {
    const members = teamMembers(JSON.parse(team.members_json)[0], teammates, team.team_min_members);
    const json = JSON.stringify(members);
    if (json === team.members_json) return members;
    try {
      const steps = [
        this.store.stmt(`UPDATE orders AS o SET quantity=?,updated_at=unixepoch()
          WHERE o.id=? AND o.team_registration=1 AND ${occupies}
          AND EXISTS(SELECT 1 FROM team_registrations tr JOIN events e ON e.id=tr.event_id WHERE tr.order_id=o.id
            AND e.archived=0 AND tr.members_json=? AND ? BETWEEN e.team_min_members AND 3
            AND (o.status='approved' OR ?<=o.quantity OR ?+COALESCE((SELECT SUM(other.quantity) FROM orders other
              WHERE other.event_id=e.id AND other.id<>o.id AND other.status IN ('reserved','pending') AND other.expires_at>unixepoch()),0)
              <=MIN(e.capacity,COALESCE(e.pending_booking_limit,MAX(e.max_per_user,(e.capacity*3+3)/4))))
            AND (?=1 OR (tr.captain_id=? AND ${open})))
          AND NOT EXISTS(SELECT 1 FROM tickets WHERE order_id=o.id AND checked_in_at IS NOT NULL)`,
          members.length, team.order_id, team.members_json, members.length, members.length, members.length, Number(isAdmin), actor),
        this.store.stmt(`UPDATE team_registrations SET members_json=?,updated_at=unixepoch()
          WHERE order_id=? AND changes()>0`, json, team.order_id),
      ];
      if (isAdmin) steps.push(this.store.stmt(`INSERT INTO audit_log(actor_id,action,target,details_json)
        SELECT ?,'team.members',?,json_object('count',?) WHERE changes()>0`, actor, team.order_id, members.length));
      const [changed] = await this.store.db.batch(steps);
      if (!changed.meta.changes) throw domainError('TEAM_EDIT_UNAVAILABLE', 'ویرایش تیم در دسترس نیست. وضعیت سفارش و مهلت ویرایش را بررسی کنید.');
    } catch (error) {
      if (/EVENT_FULL/.test(error.message)) throw domainError('EVENT_FULL');
      throw error;
    }
    return members;
  }
}
