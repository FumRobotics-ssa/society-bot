import { Store } from './store.js';
import { handleUpdate, notifyOrder } from './bot.js';
import { now } from './auth.js';
import { runBackup } from './backup.js';
import { registrationBackupForm } from './registration-backup.js';
import { criticalTelegramUpdate, inspectTelegramBurst, TELEGRAM_PENDING_LIMIT } from './telegram-ingress.js';
import { telegramFetch } from './telegram-api.js';

const changes = result => result.meta?.changes || 0;
const receiptDeliveryUnconfirmed = 'Receipt delivery unconfirmed. Review the receipt in the admin panel.';
const broadcastDeliveryUnconfirmed = 'Telegram delivery unconfirmed';
const registrationBackupPrefix = 'event-registration-backup:';
const registrationBackupUnconfirmed = 'Registration backup Telegram delivery unconfirmed';
const criticalInboxReserve = 32;
const criticalStreamReserve = 2;
const outboxSoftLimit = 1024;
const activeOutbox = "status IN ('pending','processing')";
const outboxHasRoom = "NOT EXISTS (SELECT 1 FROM queue_control WHERE name='outbox' AND paused=1)";
export const outboxMetricsQuery = `WITH ordinary AS (
  SELECT created_at AS queued_at FROM outbox WHERE campaign_id IS NULL AND ${activeOutbox} ORDER BY created_at LIMIT ${outboxSoftLimit}
), campaign AS (
  SELECT available_at AS queued_at FROM outbox WHERE campaign_id IS NOT NULL AND ${activeOutbox}
    AND available_at<=unixepoch() ORDER BY available_at LIMIT ${outboxSoftLimit}
)
SELECT MIN(COUNT(*),${outboxSoftLimit}) AS depth,COALESCE(unixepoch()-MIN(queued_at),0) AS age
FROM (SELECT queued_at FROM ordinary UNION ALL SELECT queued_at FROM campaign)`;

export async function refreshOutboxPressure(env, depth) {
  const paused = Number(depth >= outboxSoftLimit);
  await env.DB.prepare("UPDATE queue_control SET paused=? WHERE name='outbox' AND paused<>?").bind(paused, paused).run();
}
function cleanError(error, env) {
  let text = String(error?.message || 'job failed').slice(0, 500);
  for (const key of ['BOT_TOKEN', 'WEBHOOK_SECRET', 'S3_SECRET_ACCESS_KEY', 'S3_ACCESS_KEY_ID']) {
    if (env[key]) text = text.replaceAll(env[key], '[redacted]');
  }
  return text;
}
function isBlockedTelegramUser(env, id) {
  return id != null && Boolean(env.BLOCKED_TELEGRAM_USER_IDS?.split(',').some(value => value.trim() === String(id)));
}

export async function receiveUpdate(env, update) {
  if (!Number.isSafeInteger(update?.update_id)) throw new Error('Invalid update');
  const actor = update.callback_query?.from?.id || update.message?.from?.id;
  if (isBlockedTelegramUser(env, actor)) {
    env.RECORD_QUEUE_EVENT?.('blocked');
    return null;
  }
  const streamKey = String(actor || update.update_id);
  const critical = await criticalTelegramUpdate(env, update, actor);
  let limited = false;
  if (!critical && actor && env.TELEGRAM_INGRESS_RATE) {
    try { limited = !(await env.TELEGRAM_INGRESS_RATE.limit({ key: streamKey })).success; }
    catch { console.warn('Telegram request limiter unavailable; using the database queue limit'); }
  }
  if (!limited) {
    if (!critical && env.TELEGRAM_GLOBAL_RATE) {
      try {
        if (!(await env.TELEGRAM_GLOBAL_RATE.limit({ key: 'telegram' })).success) {
          env.RECORD_QUEUE_EVENT?.('global_rate_limited');
          return null;
        }
      } catch (error) {
        if (!env.INBOX_CAPACITY) throw error;
        env.RECORD_QUEUE_EVENT?.('global_limiter_unavailable');
      }
    }
    const globalGuard = env.INBOX_CAPACITY ? `AND NOT EXISTS (
        SELECT 1 FROM inbox INDEXED BY inbox_stream_active WHERE status IN ('new','processing') LIMIT 1 OFFSET ?
      )` : '';
    const criticalGuard = critical ? `AND NOT EXISTS (
        SELECT 1 FROM inbox INDEXED BY inbox_stream_active WHERE stream_key=? AND status IN ('new','processing')
        AND priority=1 LIMIT 1 OFFSET ${criticalStreamReserve - 1}
      )` : '';
    const accepted = await env.DB.prepare(`INSERT OR IGNORE INTO inbox(update_id,stream_key,payload,priority)
      SELECT ?,?,?,? WHERE NOT EXISTS (
        SELECT 1 FROM telegram_abuse_blocks WHERE stream_key=? AND unblocked_at IS NULL
      ) AND NOT EXISTS (
        SELECT 1 FROM inbox INDEXED BY inbox_stream_active WHERE stream_key=? AND status IN ('new','processing')
        LIMIT 1 OFFSET ?
      ) ${globalGuard} ${criticalGuard}`).bind(update.update_id, streamKey, JSON.stringify(update), Number(critical), streamKey, streamKey,
        TELEGRAM_PENDING_LIMIT - 1 + (critical ? criticalStreamReserve : 0),
        ...(env.INBOX_CAPACITY ? [env.INBOX_CAPACITY - 1 + (critical ? criticalInboxReserve : 0)] : []),
        ...(critical ? [streamKey] : [])).run();
    if (accepted.meta.changes) return streamKey;
  }
  if (critical) {
    const acknowledged = await env.DB.prepare(`SELECT 1 FROM inbox WHERE update_id=? UNION ALL
      SELECT 1 FROM telegram_abuse_blocks WHERE stream_key=? AND unblocked_at IS NULL LIMIT 1`)
      .bind(update.update_id, streamKey).first();
    if (acknowledged) return null;
    env.RECORD_QUEUE_EVENT?.('critical_ingress_retry');
    const error = new Error('Telegram inbox temporarily busy');
    error.httpStatus = 503;
    throw error;
  }
  env.RECORD_QUEUE_EVENT?.(limited ? 'rate_limited' : 'not_enqueued');
  if (actor) {
    try { await inspectTelegramBurst(env, streamKey, update); }
    catch { console.error('Could not verify the Telegram burst'); }
  }
  return null;
}
export async function processInbox(env, limit = 1, streamKey = null) {
  const store = new Store(env.DB,{associationName:env.ASSOCIATION_NAME?.trim(),supportContact:env.ASSOCIATION_SUPPORT_CONTACT?.trim()});
  const active = "status IN ('new','processing')";
  const heads = streamKey === null
    ? `SELECT stream_key, MIN(update_id) AS update_id FROM inbox INDEXED BY inbox_stream_active WHERE ${active} GROUP BY stream_key`
    : `SELECT MIN(update_id) AS update_id FROM inbox INDEXED BY inbox_stream_active WHERE stream_key=? AND ${active}`;
  const target = streamKey === null ? [] : [streamKey];
  const fairBatch = streamKey === null && limit > 1;
  const served = new Set();
  const priority = fairBatch ? "h.stream_key IN (SELECT value FROM json_each(?)), " : "";
  const concurrencyGuard = env.INBOX_CONCURRENCY ? `AND (
    SELECT COUNT(*) FROM inbox WHERE status='processing' AND lease_until>=?
  ) < ?` : '';
  const backpressure = env.OUTBOX_BACKPRESSURE ? `AND (q.priority=1 OR ${outboxHasRoom})` : '';
  for (let i = 0; i < limit && !env.JOBS_STOPPING?.(); i++) {
    const at = now();
    // Find each stream's head using only active rows. A head in backoff still blocks later updates.
    const job = await env.DB.prepare(`WITH stream_heads AS (${heads})
    UPDATE inbox SET status='processing',lease_until=?,attempts=attempts+1
    WHERE update_id=(
      SELECT q.update_id FROM stream_heads h JOIN inbox q ON q.update_id=h.update_id
      WHERE ((q.status='new' AND q.available_at<=?) OR (q.status='processing' AND q.lease_until<?)) ${backpressure}
      ORDER BY q.priority DESC,${priority}q.update_id LIMIT 1
    ) ${concurrencyGuard} RETURNING *, EXISTS(SELECT 1 FROM telegram_abuse_blocks WHERE stream_key=inbox.stream_key AND unblocked_at IS NULL)
      AS automatically_blocked`).bind(...target, at + 90, at, at, ...(fairBatch ? [JSON.stringify([...served])] : []),
      ...(env.INBOX_CONCURRENCY ? [at, env.INBOX_CONCURRENCY] : [])).first();
    if (!job) return;
    if (fairBatch) served.add(job.stream_key);
    try {
      if (!job.automatically_blocked && !isBlockedTelegramUser(env, job.stream_key)) {
        await handleUpdate(JSON.parse(job.payload), env, store);
      }
      await env.DB.prepare("UPDATE inbox SET status='done',processed_at=?,last_error=NULL WHERE update_id=? AND lease_until=?").bind(now(), job.update_id, nowLease(job)).run();
    } catch (error) {
      await env.DB.prepare('UPDATE inbox SET status=?,available_at=?,last_error=? WHERE update_id=? AND lease_until=?')
        .bind(job.attempts >= 8 ? 'failed' : 'new', now() + Math.min(3600, 2 ** job.attempts * 5), cleanError(error, env), job.update_id, job.lease_until).run();
    }
  }
}
function nowLease(job) { return job.lease_until; }

async function broadcast(job, env) {
  const data = JSON.parse(job.payload);
  const cursor = Number(data.cursor || 0);
  const legacyAudience = /^legacy:([1-9]\d*)$/.exec(String(data.audience_key || ''));
  const currentAudience = /^current:([1-9]\d*)$/.exec(String(data.audience_key || ''));
  if (data.audience_key && !legacyAudience && !currentAudience) throw new Error('Invalid broadcast audience key');
  const eventId = currentAudience ? Number(currentAudience[1]) : data.event_id;
  const query = legacyAudience
    ? `SELECT DISTINCT u.id FROM users u JOIN legacy_event_participants ep ON ep.user_id=u.id WHERE u.id>? AND u.phone<>'' AND ep.legacy_event_id=? ORDER BY u.id LIMIT 20`
    : eventId
    ? `SELECT DISTINCT u.id FROM users u JOIN orders o ON o.user_id=u.id WHERE u.id>? AND u.phone<>'' AND o.event_id=? AND o.status='approved' ORDER BY u.id LIMIT 20`
    : `SELECT id FROM users WHERE id>? AND phone<>'' ORDER BY id LIMIT 20`;
  const args = legacyAudience ? [cursor, Number(legacyAudience[1])] : eventId ? [cursor, Number(eventId)] : [cursor];
  const rows = job.campaign_id
    ? await new Store(env.DB).broadcastRecipients(data.selector, cursor)
    : (await env.DB.prepare(query).bind(...args).all()).results;
  const enqueue = 'INSERT OR IGNORE INTO outbox(id,method,payload,dedupe_key,available_at,campaign_id) VALUES(?,?,?,?,?,?)';
  const statements = rows.map((row, index) => env.DB.prepare(enqueue)
    .bind(crypto.randomUUID(), 'sendMessage', JSON.stringify({ chat_id: row.id, text: data.text }),
      `${data.broadcast_id || job.id}:user:${row.id}`, now() + Math.floor(index / 10), job.campaign_id));
  if (rows.length === 20) {
    const last = rows.at(-1).id;
    statements.push(env.DB.prepare(enqueue)
      .bind(crypto.randomUUID(), '__broadcast', JSON.stringify({ ...data, broadcast_id: data.broadcast_id || job.id, cursor: last }),
        `${data.broadcast_id || job.id}:page:${last}`, now() + 3, job.campaign_id));
  }
  if (statements.length) await env.DB.batch(statements);
}
const posterFileIds = new Map();

async function telegram(method, data, env, timeout) {
  if (!/^[A-Za-z]+$/.test(method)) throw new Error('Unknown Telegram method');
  const { _documentText, filename, _eventPosterId, _fallbackToText, _optionalPoster, _attachPoster, _filePrompt, ...fields } = data;
  let poster;
  if (_eventPosterId) {
    const stored = await env.DB.prepare('SELECT poster_url FROM events WHERE id=?').bind(_eventPosterId).first('poster_url');
    const cached = posterFileIds.get(_eventPosterId);
    if (cached && cached.source === stored && cached.botToken === env.BOT_TOKEN) {
      try {
        const cachedFields = method === 'editMessageMedia'
          ? { ...fields, media: { ...fields.media, media: cached.fileId } }
          : { ...fields, photo: cached.fileId };
        return await sendTelegram(method, env, timeout, JSON.stringify(cachedFields), { 'Content-Type': 'application/json' });
      } catch (error) {
        if (!error.invalidPhoto || !/file (?:identifier|reference)|file_id/i.test(error.message)) throw error;
        posterFileIds.delete(_eventPosterId);
      }
    }
    const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(stored || '');
    if (!match || match[2].length % 4 !== 0) {
      const error = new Error('Stored event poster is missing or invalid');
      error.invalidPhoto = error.permanent = true;
      throw error;
    }
    const mime = match[1].toLowerCase();
    let bytes = Uint8Array.from(atob(match[2]), byte => byte.charCodeAt(0));
    if (mime === 'image/jpeg' && env.PREPARE_EVENT_POSTER) bytes = env.PREPARE_EVENT_POSTER(bytes);
    poster = { source: stored, file: new Blob([bytes], { type: mime }) };
  }
  let body, headers;
  if (_documentText !== undefined || poster) {
    body = new FormData();
    for (const [key, value] of Object.entries(fields)) body.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
    if (poster) body.set('photo', poster.file, `event-poster.${poster.file.type.split('/')[1]}`);
    else body.set('document', new Blob([_documentText], { type: filename?.endsWith('.csv') ? 'text/csv;charset=utf-8' : 'application/json' }), filename || 'export.json');
  } else { body = JSON.stringify(fields); headers = { 'Content-Type': 'application/json' }; }
  const result = await sendTelegram(method, env, timeout, body, headers);
  const fileId = result?.photo?.at(-1)?.file_id;
  if (poster && typeof fileId === 'string' && fileId) {
    if (!posterFileIds.has(_eventPosterId) && posterFileIds.size >= 24) {
      posterFileIds.delete(posterFileIds.keys().next().value);
    }
    posterFileIds.set(_eventPosterId, { source: poster.source, botToken: env.BOT_TOKEN, fileId });
  }
  return result;
}

async function sendTelegram(method, env, timeout, body, headers) {
  const response = await telegramFetch(env, method, { method: 'POST', headers, body, signal: AbortSignal.timeout(timeout) });
  const result = await response.json();
  if (!result.ok) {
    if (method === 'editMessageMedia' && result.error_code === 400 && /message is not modified/i.test(result.description || '')) return;
    const error = new Error(`Telegram ${result.error_code || response.status}: ${result.description || 'request failed'}`);
    error.retryAfter = result.parameters?.retry_after;
    error.safeToRetry = result.error_code === 429;
    error.permanent = [400, 403, 404].includes(result.error_code);
    error.invalidPhoto = ['sendPhoto','editMessageMedia'].includes(method) && result.error_code === 400;
    throw error;
  }
  return result.result;
}
const outboxLanes = new Set(['interactive', 'media', 'poster', 'bulk']);
const interactiveBatchSize = 12;
const interactiveClaimWindowMs = 16_000;

export async function processOutbox(env, limit = 8, lane = null, startBefore = Infinity) {
  if (lane !== null && !outboxLanes.has(lane)) throw new Error('Unknown outbox lane');
  const laneFilter = lane === null ? '' : 'AND queue_lane=?';
  const laneArgs = lane === null ? [] : [lane];
  const pendingIndex = lane === null ? '' : 'INDEXED BY outbox_ready_lane';
  const processingIndex = lane === null ? '' : 'INDEXED BY outbox_processing_lane';
  const concurrencyGuard = env.OUTBOX_LANE_CONCURRENCY ? `AND (
    SELECT COUNT(*) FROM outbox ${processingIndex} WHERE status='processing' AND lease_until>=? ${laneFilter}
  ) < ?` : '';
  const backpressure = env.OUTBOX_BACKPRESSURE && (lane === null || lane === 'bulk')
    ? `AND (method<>'__broadcast' OR ${outboxHasRoom})` : '';
  for (let i = 0; i < limit && Date.now() < startBefore && !env.JOBS_STOPPING?.(); i++) {
    const at = now();
    // An expired send lease can mean Telegram already received the message or attachment.
    const job = await env.DB.prepare(`WITH pending AS (
      SELECT id,available_at,created_at FROM outbox ${pendingIndex}
      WHERE status='pending' AND available_at<=? ${laneFilter} ${backpressure}
      ORDER BY available_at,created_at,id LIMIT 1
    ), expired AS (
      SELECT id,available_at,created_at FROM outbox ${processingIndex}
      WHERE status='processing' AND lease_until<? ${laneFilter} ${backpressure}
      ORDER BY available_at,created_at,id LIMIT 1
    ), candidate AS (
      SELECT * FROM pending UNION ALL SELECT * FROM expired ORDER BY available_at,created_at,id LIMIT 1
    ), next_job AS MATERIALIZED (
      SELECT o.id, o.method IN ('sendPhoto','sendDocument') AND COALESCE(o.dedupe_key,'') LIKE 'receipt:%'
        AND (o.status='processing' OR (o.last_error IS NOT NULL AND o.last_error NOT LIKE 'Telegram 429:%')) AS uncertain_receipt,
        o.campaign_id IS NOT NULL AND o.method='sendMessage' AND o.status='processing' AS uncertain_broadcast,
        o.method='sendDocument' AND COALESCE(o.dedupe_key,'') LIKE '${registrationBackupPrefix}%'
          AND o.status='processing' AS uncertain_registration_backup,
        c.cancelled_at IS NOT NULL OR (o.campaign_id IS NOT NULL AND o.method='sendMessage' AND NOT EXISTS (
          SELECT 1 FROM users WHERE id=json_extract(o.payload,'$.chat_id') AND is_deleted=0 AND phone<>''
        )) AS cancelled_campaign
      FROM outbox o LEFT JOIN broadcast_campaigns c ON c.id=o.campaign_id WHERE o.id=(SELECT id FROM candidate)
    )
    UPDATE outbox SET
      status=CASE WHEN next_job.cancelled_campaign THEN 'cancelled'
        WHEN next_job.uncertain_receipt OR next_job.uncertain_broadcast OR next_job.uncertain_registration_backup
          THEN 'failed' ELSE 'processing' END,
      lease_until=CASE WHEN next_job.cancelled_campaign OR next_job.uncertain_receipt OR next_job.uncertain_broadcast
        OR next_job.uncertain_registration_backup THEN 0 ELSE ? END,
      attempts=attempts + (NOT (next_job.cancelled_campaign OR next_job.uncertain_receipt OR next_job.uncertain_broadcast
        OR next_job.uncertain_registration_backup)),
      last_error=CASE WHEN next_job.uncertain_receipt THEN ? WHEN next_job.uncertain_broadcast THEN ?
        WHEN next_job.uncertain_registration_backup THEN ? ELSE last_error END
    FROM next_job WHERE outbox.id=next_job.id ${concurrencyGuard} RETURNING *`)
      .bind(at, ...laneArgs, at, ...laneArgs, at + 90, receiptDeliveryUnconfirmed, broadcastDeliveryUnconfirmed,
        registrationBackupUnconfirmed,
        ...(env.OUTBOX_LANE_CONCURRENCY ? [at, ...laneArgs, env.OUTBOX_LANE_CONCURRENCY] : [])).first();
    if (!job) return;
    if (job.status !== 'processing') continue;
    const receiptDelivery = job.dedupe_key?.startsWith('receipt:') && ['sendPhoto', 'sendDocument'].includes(job.method);
    const editingPoster = job.method === 'editMessageMedia';
    let payload;
    let sendingRegistrationBackup = false;
    try {
      if (job.method === '__broadcast') await broadcast(job, env);
      else if (job.method === 'sendDocument' && job.dedupe_key?.startsWith(registrationBackupPrefix)) {
        const { event_id } = JSON.parse(job.payload);
        const form = await registrationBackupForm(env, event_id);
        if (!form) {
          await env.DB.prepare("UPDATE outbox SET status='cancelled',lease_until=0 WHERE id=? AND lease_until=?")
            .bind(job.id,job.lease_until).run();
          continue;
        }
        sendingRegistrationBackup = true;
        await sendTelegram('sendDocument', env, 25000, form);
      } else if (job.method === '__backup') await runBackup(env, job.id);
      else if (job.method === '__notify_late_payment') {
        const store = new Store(env.DB);
        const { order_id } = JSON.parse(job.payload);
        const order = await store.getOrder(order_id);
        if (order?.status === 'approved') {
          await notifyOrder(order, env, store, job.dedupe_key, '✅ پرداخت شما تأیید شد و بلیت برای شما صادر شد.');
        }
      } else {
        payload = JSON.parse(job.payload);
        const waitlist = job.dedupe_key?.match(/^waitlist:(\d+)$/);
        if (waitlist && !await env.DB.prepare("SELECT 1 FROM event_waitlist WHERE id=? AND status='offered' AND offered_until>unixepoch()").bind(Number(waitlist[1])).first()) {
          await env.DB.prepare("UPDATE outbox SET status='cancelled',lease_until=0 WHERE id=? AND lease_until=?").bind(job.id,job.lease_until).run();
          continue;
        }
        const reminder = job.dedupe_key?.match(/^reminder:(\d+):(\d+):(.+)$/);
        if (reminder && !await env.DB.prepare(`SELECT 1 FROM event_reminders r JOIN events e ON e.id=r.event_id JOIN users u ON u.id=r.user_id
          WHERE r.event_id=? AND r.user_id=? AND e.starts_at=? AND e.archived=0 AND u.is_deleted=0
          AND unixepoch(e.starts_at)>unixepoch() AND EXISTS(SELECT 1 FROM orders o WHERE o.event_id=r.event_id AND o.user_id=r.user_id AND o.status='approved')`)
          .bind(Number(reminder[1]),Number(reminder[2]),reminder[3]).first()) {
          await env.DB.prepare("UPDATE outbox SET status='cancelled',lease_until=0 WHERE id=? AND lease_until=?").bind(job.id,job.lease_until).run();
          continue;
        }
        if ((editingPoster || payload._optionalPoster) && now() - job.created_at > 120) {
          const error = new Error('Event poster job expired');
          error.permanent = true;
          throw error;
        }
        const timeout = receiptDelivery || editingPoster || payload._optionalPoster ? 25000 : payload._fallbackToText ? 6000 : 10000;
        const result = await telegram(job.method, payload, env, timeout);
        if (job.method === 'sendMessage' && payload._filePrompt && Number.isSafeInteger(result?.message_id)) {
          const { kind, id } = payload._filePrompt;
          const target = kind === 'team'
            ? env.DB.prepare('UPDATE team_registrations SET document_prompt_id=? WHERE id=? AND captain_id=? AND order_id IS NULL')
            : env.DB.prepare("UPDATE orders SET receipt_prompt_id=? WHERE id=? AND user_id=? AND status='reserved'");
          await env.DB.batch([
            target.bind(result.message_id, id, payload.chat_id),
            env.DB.prepare("UPDATE outbox SET status='sent',sent_at=?,last_error=NULL WHERE id=? AND lease_until=?").bind(now(), job.id, job.lease_until),
          ]);
          continue;
        }
        if (job.method === 'sendMessage' && payload._attachPoster && Number.isSafeInteger(result?.message_id)) {
          const { photo, _eventPosterId } = payload._attachPoster;
          const edit = {
            chat_id: payload.chat_id, message_id: result.message_id, _eventPosterId,
            media: { type: 'photo', media: photo || 'attach://photo', caption: payload.text },
            reply_markup: payload.reply_markup,
          };
          await env.DB.prepare(`UPDATE outbox SET method='editMessageMedia',payload=?,status='pending',
            attempts=0,available_at=?,lease_until=0,last_error=NULL WHERE id=? AND lease_until=?`)
            .bind(JSON.stringify(edit), now(), job.id, job.lease_until).run();
          continue;
        }
      }
      await env.DB.prepare("UPDATE outbox SET status='sent',sent_at=?,last_error=NULL WHERE id=? AND lease_until=?").bind(now(), job.id, job.lease_until).run();
    } catch (error) {
      const uncertainReceipt = receiptDelivery && !error.permanent && !error.safeToRetry;
      const uncertainBroadcast = job.campaign_id && job.method === 'sendMessage' && !error.permanent && !error.safeToRetry;
      const uncertainRegistrationBackup = sendingRegistrationBackup && !error.permanent && !error.safeToRetry;
      const posterRetryExhausted = payload?._optionalPoster && (!error.safeToRetry || job.attempts >= 2);
      const failed = uncertainReceipt || uncertainBroadcast || uncertainRegistrationBackup || error.permanent || posterRetryExhausted
        || job.attempts >= (editingPoster ? 3 : 10);
      if (job.method === 'sendPhoto' && payload?._fallbackToText && (error.invalidPhoto || (!error.permanent && !error.safeToRetry))) {
        const { chat_id, caption: text, reply_markup } = payload;
        await env.DB.prepare(`UPDATE outbox SET method='sendMessage',payload=?,status='pending',
          attempts=0,available_at=?,lease_until=0,last_error=NULL WHERE id=? AND lease_until=?`)
          .bind(JSON.stringify({ chat_id, text, reply_markup }), now(), job.id, job.lease_until).run();
        continue;
      }
      const detail = cleanError(error, env);
      const deliveryError = uncertainReceipt ? `${receiptDeliveryUnconfirmed} ${detail}`
        : uncertainBroadcast ? `${broadcastDeliveryUnconfirmed}: ${detail}`
        : uncertainRegistrationBackup ? `${registrationBackupUnconfirmed}: ${detail}` : detail;
      await env.DB.prepare(`UPDATE outbox SET status=CASE WHEN ?='pending' AND EXISTS (
        SELECT 1 FROM broadcast_campaigns WHERE id=outbox.campaign_id AND cancelled_at IS NOT NULL
      ) THEN 'cancelled' ELSE ? END,available_at=?,last_error=? WHERE id=? AND lease_until=?`)
        .bind(failed ? 'failed' : 'pending', failed ? 'failed' : 'pending', now() + Math.max(2, Number(error.retryAfter || Math.min(3600, 2 ** job.attempts * 3))),
          deliveryError,
          job.id, job.lease_until).run();
    }
  }
}
export async function maintenance(env, at = new Date()) {
  const store = new Store(env.DB,{associationName:env.ASSOCIATION_NAME?.trim(),supportContact:env.ASSOCIATION_SUPPORT_CONTACT?.trim()});
  await store.expireOrders();
  await store.offerWaitlist(Boolean(env.VERIFICATION_CHAT));
  await store.queueEventReminders(Math.floor(at.getTime()/1000));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM login_codes WHERE expires_at<?').bind(now()),
    env.DB.prepare('DELETE FROM admin_sessions WHERE expires_at<?').bind(now()),
    env.DB.prepare('DELETE FROM web_registration_codes WHERE expires_at<?').bind(now()),
    env.DB.prepare('DELETE FROM web_registration_sessions WHERE expires_at<?').bind(now()),
    env.DB.prepare(`DELETE FROM inbox WHERE update_id IN (SELECT update_id FROM inbox INDEXED BY inbox_retention
      WHERE status='done' AND processed_at<? ORDER BY processed_at LIMIT 150)`).bind(now() - 7 * 86400),
    env.DB.prepare(`DELETE FROM outbox WHERE id IN (SELECT id FROM outbox INDEXED BY outbox_retention
      WHERE status='sent' AND sent_at<? AND (campaign_id IS NULL OR EXISTS (SELECT 1 FROM broadcast_campaigns
        WHERE id=outbox.campaign_id AND completed_at IS NOT NULL)) ORDER BY sent_at LIMIT 150)`).bind(now() - 7 * 86400),
    env.DB.prepare(`DELETE FROM inbox WHERE update_id IN (SELECT update_id FROM inbox INDEXED BY inbox_failed_retention
      WHERE status='failed' AND created_at<? ORDER BY created_at LIMIT 60)`).bind(now() - 30 * 86400),
    env.DB.prepare(`DELETE FROM outbox WHERE id IN (SELECT id FROM outbox INDEXED BY outbox_failed_retention
      WHERE status='failed' AND created_at<? AND (dedupe_key IS NULL OR (dedupe_key NOT LIKE 'receipt:%'
        AND dedupe_key NOT LIKE 'late-payment:%' AND dedupe_key NOT LIKE 'support-reply:%'))
      AND (campaign_id IS NULL OR EXISTS (SELECT 1 FROM broadcast_campaigns WHERE id=outbox.campaign_id AND completed_at IS NOT NULL))
      ORDER BY created_at LIMIT 60)`).bind(now() - 30 * 86400),
    env.DB.prepare(`DELETE FROM outbox WHERE id IN (SELECT id FROM outbox INDEXED BY outbox_cancelled_retention
      WHERE status='cancelled' AND created_at<? AND EXISTS (SELECT 1 FROM broadcast_campaigns
        WHERE id=outbox.campaign_id AND completed_at IS NOT NULL) ORDER BY created_at LIMIT 60)`).bind(now() - 7 * 86400),
  ]);
  // Queue once per UTC day on the first cron run, even if the midnight run was delayed.
  if (env.BACKUP_CHAT || env.S3_BUCKET) {
    await store.enqueue('__backup', {}, `backup:${at.toISOString().slice(0, 10)}`);
  }
}
export async function runJobs(env, { maintenance: maintain = false, inboxLimit = 1, streamKey = null, bulkLimit = 1 } = {}) {
  // Leave time for an in-flight Telegram send and its final database write before the HTTP Worker stops.
  const interactiveStartBefore = maintain ? Infinity : Date.now() + interactiveClaimWindowMs;
  if (maintain) await maintenance(env);
  await processInbox(env, inboxLimit, streamKey);
  if (env.QUEUE_LANES) {
    await Promise.all([
      processOutbox(env, interactiveBatchSize, 'interactive', interactiveStartBefore), processOutbox(env, 1, 'media'),
      processOutbox(env, 1, 'poster'), processOutbox(env, bulkLimit, 'bulk'),
    ]);
    return;
  }
  await processOutbox(env, Math.max(8, inboxLimit));
}
