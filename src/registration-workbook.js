import { strToU8, zipSync } from 'fflate';

const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRelationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const sheetName = 'ثبت‌نام‌ها';
const headerRow = 8;
const firstRow = headerRow + 1;
const columns = [
  { letter: 'B', name: 'نام و نام خانوادگی', width: 35 },
  { letter: 'C', name: 'شماره تماس', width: 21 },
  { letter: 'D', name: 'نام کاربری تلگرام', width: 23 },
  { letter: 'E', name: 'زمان ثبت سفارش به وقت تهران', width: 30 },
  { letter: 'F', name: 'تعداد بلیت', width: 15 },
  { letter: 'G', name: 'شناسهٔ تلگرام', width: 22 },
  { letter: 'H', name: 'نام', width: 19 },
  { letter: 'I', name: 'نام خانوادگی', width: 23 },
];

const style = {
  title: 1, subtitle: 2, label: 3, value: 4, metricLabel: 5, metric: 6, heading: 7,
  name: 8, contact: 9, identifier: 10, registrationTime: 11, quantity: 12, footnote: 13, phoneMissing: 14,
};

const persianNumber = new Intl.NumberFormat('fa-IR', { useGrouping: false });
const persianDate = new Intl.DateTimeFormat('fa-IR', {
  timeZone: 'Asia/Tehran', year: 'numeric', month: 'short', day: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const localClock = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

function xml(value) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/[&<>"']/g, character => entities[character]);
}

function dateLabel(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? persianDate.format(date) : '';
}

function excelDate(timestamp) {
  if (!Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp * 1000);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = Object.fromEntries(localClock.formatToParts(date)
    .filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) / 86_400_000 + 25_569;
}

function textCell(address, value, cellStyle) {
  if (value == null || value === '') return `<c r="${address}" s="${cellStyle}"/>`;
  return `<c r="${address}" s="${cellStyle}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
}

function numberCell(address, value, cellStyle, formula = '') {
  if (!Number.isFinite(value)) return `<c r="${address}" s="${cellStyle}"/>`;
  return `<c r="${address}" s="${cellStyle}" t="n">${formula ? `<f>${xml(formula)}</f>` : ''}<v>${value}</v></c>`;
}

function sheetRow(index, height, cells) {
  return `<row r="${index}" ht="${height}" customHeight="1">${cells.join('')}</row>`;
}

function workbookStyles() {
  const font = (size, color, emphasis = '') => `<font>${emphasis}<sz val="${size}"/><color rgb="FF${color}"/><name val="Tahoma"/></font>`;
  const solid = color => `<fill><patternFill patternType="solid"><fgColor rgb="FF${color}"/><bgColor indexed="64"/></patternFill></fill>`;
  const cellStyle = (fontId, fillId, horizontal, readingOrder, numFmtId = 0, wrap = false, borderId = 0) =>
    `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${horizontal}" vertical="center" readingOrder="${readingOrder}"${wrap ? ' wrapText="1"' : ''}/></xf>`;
  const fonts = [
    font(10, '112E43'), font(16, '112E43', '<b/>'), font(10, '465D6E'),
    font(12, '0D6E6D', '<b/>'), font(10, 'FFFFFF', '<b/>'), font(10, '112E43', '<b/>'),
    font(10, '0D6E6D'), font(9, '465D6E', '<i/>'),
  ];
  const cellStyles = [
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    cellStyle(1, 0, 'right', 2, 0, false, 1), cellStyle(2, 0, 'right', 2),
    cellStyle(2, 0, 'right', 2), cellStyle(0, 0, 'right', 2), cellStyle(5, 2, 'right', 2),
    cellStyle(3, 2, 'center', 1), cellStyle(4, 3, 'center', 2, 0, true),
    cellStyle(5, 0, 'right', 2, 49, true), cellStyle(6, 0, 'center', 1, 49),
    cellStyle(0, 0, 'center', 1, 49), cellStyle(0, 0, 'center', 1, 164),
    cellStyle(0, 0, 'center', 1), cellStyle(7, 0, 'right', 2), cellStyle(0, 4, 'center', 1, 49),
  ];
  return `<styleSheet xmlns="${spreadsheet}">
    <numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm"/></numFmts>
    <fonts count="${fonts.length}">${fonts.join('')}</fonts>
    <fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${solid('E8F5F3')}${solid('112E43')}${solid('FFF1DC')}</fills>
    <borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FF0D6E6D"/></bottom><diagonal/></border></borders>
    <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
    <cellXfs count="${cellStyles.length}">${cellStyles.join('')}</cellXfs>
    <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
  </styleSheet>`;
}

function workbookSheet(event, rows, at, lastRow) {
  const phoneCount = rows.filter(row => typeof row.phone === 'string' && row.phone.trim()).length;
  const tickets = rows.reduce((total, row) => total + row.ticket_count, 0);
  const headingCells = columns.map(column => textCell(column.letter + headerRow, column.name, style.heading));
  const roster = rows.map((person, index) => {
    const row = firstRow + index;
    return sheetRow(row, 24, [
      textCell(`B${row}`, person.full_name, style.name),
      textCell(`C${row}`, person.phone?.trim() ? person.phone : '', person.phone?.trim() ? style.contact : style.phoneMissing),
      textCell(`D${row}`, person.username, style.identifier),
      numberCell(`E${row}`, excelDate(person.first_order_at), style.registrationTime),
      numberCell(`F${row}`, person.ticket_count, style.quantity),
      textCell(`G${row}`, person.telegram_id, style.identifier),
      textCell(`H${row}`, person.first_name, style.name),
      textCell(`I${row}`, person.last_name, style.name),
    ]);
  });
  const body = [
    sheetRow(1, 9, []),
    sheetRow(2, 32, [textCell('B2', event.name, style.title)]),
    sheetRow(3, 22, [textCell('B3', 'فهرست ثبت‌نام‌های قطعی', style.subtitle),
      textCell('C3', `شناسهٔ رویداد ${persianNumber.format(event.id)}`, style.subtitle)]),
    sheetRow(4, 7, []),
    sheetRow(5, 25, [textCell('B5', 'شروع رویداد به وقت تهران', style.label),
      textCell('C5', dateLabel(event.starts_at), style.value), textCell('D5', 'شیوهٔ برگزاری', style.label),
      textCell('E5', event.attendance_mode === 'online' ? 'آنلاین' : 'حضوری', style.value),
      textCell('F5', 'زمان دریافت', style.label), textCell('G5', dateLabel(at), style.value)]),
    sheetRow(6, 28, [textCell('B6', 'ثبت‌نام قطعی', style.metricLabel),
      numberCell('C6', rows.length, style.metric, `COUNTA(G${firstRow}:G${lastRow})`),
      textCell('D6', 'دارای شماره تماس', style.metricLabel),
      numberCell('E6', phoneCount, style.metric, `COUNTA(C${firstRow}:C${lastRow})`),
      textCell('F6', 'تعداد بلیت', style.metricLabel), numberCell('G6', tickets, style.metric, `SUM(F${firstRow}:F${lastRow})`),
      textCell('H6', 'فاقد شماره تماس', style.metricLabel), numberCell('I6', rows.length - phoneCount, style.metric, 'C6-E6')]),
    sheetRow(7, 10, []),
    sheetRow(headerRow, 32, headingCells),
    ...(roster.length ? roster : [sheetRow(firstRow, 24, [])]),
    sheetRow(lastRow + 2, 22, [textCell(`B${lastRow + 2}`, 'منبع داده‌ها سامانه ثبت‌نام انجمن رباتیک است.', style.footnote),
      textCell(`E${lastRow + 2}`, 'زمان ثبت، زمان نخستین سفارش تأییدشده است.', style.footnote)]),
  ];
  return `<worksheet xmlns="${spreadsheet}" xmlns:r="${relationships}">
    <dimension ref="A1:I${lastRow + 2}"/>
    <sheetViews><sheetView workbookViewId="0" showGridLines="0" rightToLeft="1">
      <pane ySplit="${headerRow}" topLeftCell="A${firstRow}" activePane="bottomLeft" state="frozen"/>
      <selection pane="bottomLeft" activeCell="B${firstRow}" sqref="B${firstRow}"/>
    </sheetView></sheetViews>
    <sheetFormatPr defaultRowHeight="18"/>
    <cols><col min="1" max="1" width="2" customWidth="1"/>${columns.map(({ width }, index) =>
      `<col min="${index + 2}" max="${index + 2}" width="${width}" customWidth="1"/>`).join('')}</cols>
    <sheetData>${body.join('')}</sheetData>
    <mergeCells count="3"><mergeCell ref="B2:I2"/><mergeCell ref="B${lastRow + 2}:D${lastRow + 2}"/><mergeCell ref="E${lastRow + 2}:I${lastRow + 2}"/></mergeCells>
    <tableParts count="1"><tablePart r:id="rId1"/></tableParts>
  </worksheet>`;
}

function workbookTable(lastRow) {
  const ref = `B${headerRow}:I${lastRow}`;
  return `<table xmlns="${spreadsheet}" id="1" name="ConfirmedRegistrations" displayName="ConfirmedRegistrations" ref="${ref}" totalsRowShown="0">
    <autoFilter ref="${ref}"/>
    <tableColumns count="${columns.length}">${columns.map(({ name }, index) => `<tableColumn id="${index + 1}" name="${xml(name)}"/>`).join('')}</tableColumns>
    <tableStyleInfo name="TableStyleMedium2" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/>
  </table>`;
}

export function registrationWorkbook(event, rows, at) {
  const lastRow = Math.max(firstRow, headerRow + rows.length);
  const files = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${mime}.sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${mime}.worksheet+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="${mime}.styles+xml"/>
      <Override PartName="/xl/tables/table1.xml" ContentType="${mime}.table+xml"/>
    </Types>`,
    '_rels/.rels': `<Relationships xmlns="${packageRelationships}"><Relationship Id="rId1" Type="${relationships}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${spreadsheet}" xmlns:r="${relationships}"><bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets><calcPr fullCalcOnLoad="1"/></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${packageRelationships}"><Relationship Id="rId1" Type="${relationships}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${relationships}/styles" Target="styles.xml"/></Relationships>`,
    'xl/worksheets/_rels/sheet1.xml.rels': `<Relationships xmlns="${packageRelationships}"><Relationship Id="rId1" Type="${relationships}/table" Target="../tables/table1.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': workbookSheet(event, rows, at, lastRow),
    'xl/styles.xml': workbookStyles(),
    'xl/tables/table1.xml': workbookTable(lastRow),
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([path, document]) => [path, strToU8(header + document)])));
}
