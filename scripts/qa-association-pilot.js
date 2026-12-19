import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = new URL('../', import.meta.url);
const tempRoot = resolve(tmpdir());
const work = await mkdtemp(join(tempRoot, 'robotics-society-pilot-qa-'));
const children = [];

async function until(read, label) {
  const end = Date.now() + 12000;
  while (Date.now() < end) {
    const result = await read();
    if (result) return result;
    await pause(75);
  }
  throw new Error(`Timed out: ${label}`);
}

async function start(name, label, dbPath = join(work, name, 'pilot.sqlite'), lastUpdateId = 0) {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const secret = (name + '_').repeat(32).slice(0, 40);
  const child = fork(fileURLToPath(new URL('src/server.js', root)), {
    execArgv: ['--import', pathToFileURL(join(work, 'telegram-stub.mjs')).href],
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      HOST: '127.0.0.1', PORT: String(port), PUBLIC_URL: base, DB_PATH: dbPath,
      PILOT_ASSOCIATION_NAME: label, BOT_TOKEN: name, OWNER_IDS: '99', WEBHOOK_SECRET: secret,
    },
  });
  const exit = once(child, 'exit');
  const messages = [];
  child.on('message', item => messages.push(item));
  children.push({ child, exit });
  let updateId = lastUpdateId;
  const request = (path, options) => fetch(base + path, { ...options, signal: AbortSignal.timeout(2000) });
  await until(() => request('/health').then(res => res.ok).catch(() => false), name + ' startup');
  assert.match(await (await request('/admin')).text(), /association-pilot/);
  assert.ok((await (await request('/admin')).text()).includes(label));
  const post = (path, data, cookie = '') => request(path, {
    method: 'POST', headers: { Origin: base, Cookie: cookie }, body: JSON.stringify(data),
  });
  const update = async (id, fields, callback, webhookSecret = secret) => {
    const from = { id }, chat = { id, type: 'private' };
    const payload = callback
      ? { callback_query: { id: String(updateId), from, message: { chat }, data: callback } }
      : { message: { from, chat, date: Math.floor(Date.now() / 1000), ...fields } };
    return request('/telegram', {
      method: 'POST', headers: { 'X-Telegram-Bot-Api-Secret-Token': webhookSecret },
      body: JSON.stringify({ update_id: ++updateId, ...payload }),
    });
  };
  const next = async (id, match, send) => {
    const offset = messages.length;
    assert.equal((await send()).status, 200);
    return until(() => messages.slice(offset).find(item => item.chat_id === id && match(item)), name + ' Telegram response');
  };
  const login = async id => {
    const reply = await next(id, item => item.reply_markup?.inline_keyboard?.[0]?.[0]?.url, () => update(id, { text: '/admin' }));
    const url = new URL(reply.reply_markup.inline_keyboard[0][0].url);
    assert.equal(url.origin, base);
    const response = await post('/api/session', { token: new URLSearchParams(url.hash.slice(1)).get('login') });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  };
  return { dbPath, secret, base, request, post, update, next, login };
}

async function registration(app, id, event) {
  const message = (text, match) => app.next(id, match, () => app.update(id, { text }));
  const callback = (value, match) => app.next(id, match, () => app.update(id, {}, value));
  const buttons = item => item.reply_markup?.inline_keyboard?.flat() || [];
  await message(`/start getTicket_${event.id}`, item => buttons(item).some(btn => btn.callback_data === `register:${event.id}`));
  await callback(`register:${event.id}`, item => item.text?.includes('نام و نام خانوادگی'));
  await message('سارا آزمون', item => item.text?.includes('شمارهٔ تماس'));
  await app.next(id, item => item.text?.includes('تعداد بلیت'), () => app.update(id, { contact: { user_id: id, phone_number: '09120000000' } }));
  const quote = await message('1', item => buttons(item).some(btn => btn.callback_data?.startsWith('rq:y:')));
  return { confirm: buttons(quote).find(btn => btn.callback_data?.startsWith('rq:y:')).callback_data, callback };
}

try {
  await writeFile(join(work, 'telegram-stub.mjs'), `
const localFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname !== 'api.telegram.org') return localFetch(input, init);
  const method = url.pathname.split('/').at(-1);
  if (method === 'getMe') return Response.json({ ok: true, result: { username: process.env.BOT_TOKEN + '_QA_Bot' } });
  if (method === 'sendMessage') process.send(JSON.parse(init.body));
  return Response.json({ ok: true, result: { message_id: 1 } });
};
`);
  const first = await start('first', 'انجمن اول آزمایشی');
  const second = await start('second', 'انجمن دوم آزمایشی');
  const [owner, otherOwner] = await Promise.all([first.login(99), second.login(99)]);
  assert.equal((await second.request('/api/me', { headers: { Cookie: owner } })).status, 401);
  assert.equal((await second.update(99, { text: '/admin' }, null, first.secret)).status, 403);
  const [event, otherEvent] = await Promise.all([
    first.post('/api/events', { name: 'کارگاه اول', capacity: 1 }, owner).then(r => r.json()),
    second.post('/api/events', { name: 'نشست دوم', capacity: 2 }, otherOwner).then(r => r.json()),
  ]);
  assert.equal(event.id, otherEvent.id);
  assert.ok(event.id);
  const link = await first.next(99, item => item.text?.includes('https://t.me/'), () => first.update(99, { text: `/event_link ${event.id}` }));
  assert.ok(link.text.includes(`https://t.me/first_QA_Bot?start=getTicket_${event.id}`));
  console.log('PASS two isolated Node/SQLite instances, published bot link, and independent credentials');

  const contenders = await Promise.all([registration(first, 1, event), registration(first, 2, event)]);
  const outcome = await Promise.all(contenders.map(({ confirm, callback }) => callback(confirm,
    item => /\/ticket\/|ظرفیت رویداد/.test(JSON.stringify(item)))));
  const tokens = outcome.flatMap(item => JSON.stringify(item).match(/\/ticket\/[0-9a-f]{64}/g) || []);
  const links = [...new Set(tokens)];
  assert.equal(links.length, 1);
  assert.equal(outcome.filter(item => /ظرفیت رویداد/.test(item.text || '')).length, 1);
  const [ticketPath] = links;
  assert.equal((await first.request(ticketPath)).status, 200);
  assert.equal((await second.request(ticketPath)).status, 404);
  assert.equal((await first.request(ticketPath + '/qr.svg')).status, 200);
  assert.equal((await first.post('/api/admins', { user_id: 5, role: 'checkin' }, owner)).status, 200);
  const checker = await first.login(5);
  assert.equal((await (await first.post('/api/check-in', { token: first.base + ticketPath }, checker)).json()).already_checked_in, false);
  assert.equal((await (await first.post('/api/check-in', { token: first.base + ticketPath }, checker)).json()).already_checked_in, true);
  const exportPath = `/api/export/confirmed-participants?audienceKey=current:${event.id}`;
  assert.equal((await first.request(exportPath, { headers: { Cookie: checker } })).status, 403);
  const csv = await (await first.request(exportPath, { headers: { Cookie: owner } })).text();
  assert.equal(csv.match(/سارا آزمون/g)?.length, 1);
  console.log('PASS one winner for the last seat, one check-in per ticket, and role-scoped CSV');

  const snapshot = join(work, 'snapshot.sqlite');
  const source = new DatabaseSync(first.dbPath, { readOnly: true });
  try { await backup(source, snapshot); } finally { source.close(); }
  const restoredPath = join(work, 'recovered', 'pilot.sqlite');
  await mkdir(dirname(restoredPath));
  const restoreResult = execFileSync(process.execPath, [fileURLToPath(new URL('scripts/restore-sqlite.js', root)), snapshot, restoredPath], { encoding: 'utf8' });
  assert.equal(JSON.parse(restoreResult).restored, true);
  const restored = await start('recovered', 'انجمن بازیابی‌شده', restoredPath, 1000000);
  const restoredOwner = await restored.login(99);
  assert.equal((await restored.request(ticketPath)).status, 200);
  assert.deepEqual(await (await restored.request(exportPath, { headers: { Cookie: restoredOwner } })).text(), csv);
  assert.equal((await (await restored.post('/api/check-in', { token: restored.base + ticketPath }, restoredOwner)).json()).already_checked_in, true);
  console.log('PASS SQLite snapshot restored to a new instance and preserved ticket, CSV, and check-in');
} finally {
  for (const { child } of children) child.kill();
  await Promise.allSettled(children.map(({ exit }) => exit));
  if (dirname(work) === tempRoot) await rm(work, { recursive: true, force: true });
}
