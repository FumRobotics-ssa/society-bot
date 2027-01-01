import assert from 'node:assert/strict';
import test from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { registrationWorkbook } from '../src/registration-workbook.js';

const at = new Date('2027-01-01T21:00:00Z');
const event = {
  id: 18, name: 'وبینار <Arduino> & دوستان', starts_at: '2027-01-03T13:30:00Z', attendance_mode: 'online',
};
const participant = {
  full_name: '=نام نمونه', phone: '09120000000', username: '@demo', telegram_id: '10000000000000001',
  first_order_at: at.getTime() / 1000, ticket_count: 2, first_name: 'نام', last_name: 'نمونه',
};

test('registration workbook preserves literal contact text and supports filtering in Persian', () => {
  const files = unzipSync(registrationWorkbook(event, [participant, {
    ...participant, phone: '', telegram_id: '10000000000000002', ticket_count: 1,
  }], at));
  const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
  const table = strFromU8(files['xl/tables/table1.xml']);
  assert.match(sheet, /rightToLeft="1"/);
  assert.match(sheet, /<pane ySplit="8"[^>]*state="frozen"/);
  assert.match(table, /<autoFilter ref="B8:I10"\/>/);
  assert.match(sheet, /&lt;Arduino&gt; &amp;/);
  assert.match(sheet, /r="B9"[^>]*t="inlineStr"[^]*?>=نام نمونه<\/t>/);
  assert.match(sheet, /r="C9"[^>]*t="inlineStr"[^]*?>09120000000<\/t>/);
  assert.match(sheet, /r="G9"[^>]*t="inlineStr"[^]*?>10000000000000001<\/t>/);
  assert.match(sheet, /r="E9"[^>]*t="n"/);
  assert.match(sheet, /<f>COUNTA\(C9:C10\)<\/f><v>1<\/v>/);
  assert.match(sheet, /<f>SUM\(F9:F10\)<\/f><v>3<\/v>/);
});

test('an empty snapshot still contains valid table headers and zero totals', () => {
  const files = unzipSync(registrationWorkbook(event, [], at));
  const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
  const table = strFromU8(files['xl/tables/table1.xml']);
  assert.match(table, /<autoFilter ref="B8:I9"\/>/);
  assert.match(sheet, /<f>COUNTA\(G9:G9\)<\/f><v>0<\/v>/);
  assert.match(sheet, /<f>SUM\(F9:F9\)<\/f><v>0<\/v>/);
});
