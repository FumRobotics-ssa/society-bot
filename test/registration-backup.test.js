import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createDatabase } from '../src/sqlite.js';
import { Store } from '../src/store.js';
import { processOutbox } from '../src/jobs.js';

const migrations = new URL('../migrations/', import.meta.url);
const schema = readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()
  .map(name => readFileSync(new URL(name, migrations), 'utf8')).join('\n');

async function setup(t) {
  const db = createDatabase();
  t.after(() => db.close());
  db.exec(schema);
  const store = new Store(db);
  await store.upsertUser({ id: 1, first_name: 'First', phone: '09120000001' });
  await store.upsertUser({ id: 2, first_name: 'Second', phone: '+989120000002' });
  const event = await store.saveEvent({ name: 'Event with backups', capacity: 5 });
  return { db, store, event, env: { DB: db, BACKUP_CHAT: '-1001234', BOT_TOKEN: 'fixture' } };
}

function enable(db, event) {
  db.native.prepare('INSERT INTO event_registration_backups(event_id) VALUES (?)').run(event.id);
}

function backupJobs(db) {
  return db.native.prepare("SELECT * FROM outbox WHERE dedupe_key LIKE 'event-registration-backup:%' ORDER BY rowid").all();
}

test('backs up only opted-in new approvals, with a single queued job per order', async t => {
  const { db, store, event } = await setup(t);
  const paid = await store.saveEvent({ name: 'Paid', capacity: 5, is_paid: true, price: 10000 });
  const other = await store.saveEvent({ name: 'Other', capacity: 5 });
  await store.reserve(1, event.id, 1, 'before-activation');
  enable(db, event);
  enable(db, paid);
  await store.reserve(2, other.id, 1, 'other-event');
  assert.equal(backupJobs(db).length, 0);

  const free = await store.reserve(2, event.id, 1, 'new-free');
  await store.reserve(2, event.id, 1, 'new-free');
  assert.deepEqual(backupJobs(db).map(job => [job.dedupe_key, JSON.parse(job.payload), job.queue_lane]), [
    [`event-registration-backup:${free.order.id}`, { event_id: event.id }, 'media'],
  ]);

  const reserved = await store.reserve(1, paid.id, 1, 'new-paid');
  await store.submitReceipt(reserved.order.id, 1, 'receipt');
  assert.equal(backupJobs(db).length, 1);
  await store.reviewOrder(reserved.order.id, true, 1);
  await store.reviewOrder(reserved.order.id, true, 1);
  assert.deepEqual(backupJobs(db).map(job => JSON.parse(job.payload).event_id), [event.id, paid.id]);
});

test('sends an Excel attachment to the existing backup chat through the media lane', async t => {
  const { db, store, event, env } = await setup(t);
  await store.reserve(1, event.id, 1, 'existing-roster');
  enable(db, event);
  await store.reserve(2, event.id, 1, 'new-roster');

  const telegram = t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    assert.equal(new URL(url).pathname, '/botfixture/sendDocument');
    assert.ok(body instanceof FormData);
    assert.equal(body.get('chat_id'), env.BACKUP_CHAT);
    assert.match(body.get('caption'), /Event with backups\n۲ نفر$/);
    const file = body.get('document');
    assert.match(file.name, new RegExp(`^event-${event.id}-registrations-.+\\.xlsx$`));
    assert.equal(file.type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    assert.deepEqual(new Uint8Array(await file.slice(0, 4).arrayBuffer()), Uint8Array.of(80, 75, 3, 4));
    return Response.json({ ok: true, result: { message_id: 100 } });
  });
  await processOutbox(env, 8, 'media');
  await processOutbox(env, 8, 'media');
  assert.equal(telegram.mock.callCount(), 1);
  assert.equal(backupJobs(db)[0].status, 'sent');
});

test('retries a definite rate limit, and does not resend after an uncertain upload', async t => {
  const { db, store, event, env } = await setup(t);
  enable(db, event);
  await store.reserve(1, event.id, 1, 'registration');
  const telegram = t.mock.method(globalThis, 'fetch', async () => Response.json({
    ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 2 },
  }));
  await processOutbox(env, 1, 'media');
  assert.equal(backupJobs(db)[0].status, 'pending');

  db.native.prepare("UPDATE outbox SET available_at=0 WHERE dedupe_key LIKE 'event-registration-backup:%'").run();
  telegram.mock.mockImplementation(async () => { throw new Error('Upload connection interrupted'); });
  await processOutbox(env, 8, 'media');
  assert.equal(backupJobs(db)[0].status, 'failed');
  assert.match(backupJobs(db)[0].last_error, /delivery unconfirmed/);

  const second = await store.reserve(2, event.id, 1, 'second-registration');
  db.native.prepare("UPDATE outbox SET status='processing',lease_until=1 WHERE dedupe_key=?")
    .run(`event-registration-backup:${second.order.id}`);
  await processOutbox(env, 8, 'media');
  assert.equal(backupJobs(db)[1].status, 'failed');
  assert.match(backupJobs(db)[1].last_error, /delivery unconfirmed/);
  assert.equal(telegram.mock.callCount(), 2);
});
