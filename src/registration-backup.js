import { registrationWorkbook } from './registration-workbook.js';

const excelContentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export async function registrationBackupForm(env, eventId, at = new Date()) {
  const snapshot = await env.DB.prepare(`WITH approved AS (
    SELECT user_id, MIN(created_at) AS first_order_at, SUM(quantity) AS ticket_count
    FROM orders WHERE event_id=? AND status='approved' GROUP BY user_id
  ), participants AS (
    SELECT CAST(u.id AS TEXT) AS telegram_id,u.first_name,u.last_name,u.username,u.phone,
      COALESCE(NULLIF(u.full_name,''),trim(u.first_name || ' ' || u.last_name)) AS full_name,
      a.first_order_at,a.ticket_count
    FROM approved a JOIN users u ON u.id=a.user_id WHERE u.is_deleted=0
  )
  SELECT e.id,e.name,e.starts_at,e.attendance_mode,p.*
  FROM event_registration_backups b JOIN events e ON e.id=b.event_id
  LEFT JOIN participants p ON 1=1 WHERE e.id=?
  ORDER BY p.first_order_at DESC,p.telegram_id`).bind(eventId,eventId).all();

  const [event] = snapshot.results;
  if (!event) return null;
  if (!env.BACKUP_CHAT) {
    const error = new Error('Event registration backup requires BACKUP_CHAT');
    error.permanent = true;
    throw error;
  }

  const rows = snapshot.results.filter(row => row.telegram_id !== null);
  const workbook = await registrationWorkbook(event, rows, at);
  const timestamp = at.toISOString().replace(/[-:.]/g, '');
  const filename = `event-${event.id}-registrations-${timestamp}.xlsx`;
  const form = new FormData();
  form.set('chat_id', String(env.BACKUP_CHAT));
  form.set('caption', `پشتیبان ثبت‌نام‌های قطعی\n${event.name}\n${rows.length.toLocaleString('fa-IR')} نفر`);
  form.set('document', new Blob([workbook], { type: excelContentType }), filename);
  return form;
}
