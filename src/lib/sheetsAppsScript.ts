// The Google Apps Script the owner pastes into the sheet (Extensions → Apps Script) and
// deploys as a Web app. The settings page offers it with a copy button. Each order is one
// row, found again by its id, so an edited or re-sent order updates its row instead of
// adding a second one.
export const SHEETS_APPS_SCRIPT = String.raw`// مزامنة نظام الورشة → Google Sheets
// انشر: Deploy ← New deployment ← Web app، Execute as: Me، Who has access: Anyone.
const SHEET_NAME = 'أوامر العمل';
const COLUMNS = [
  ['seq', 'رقم الطلب'], ['date', 'التاريخ'], ['branch', 'الفرع'], ['status', 'الحالة'],
  ['client_name', 'اسم الزبون'], ['client_phone', 'الهاتف'], ['car', 'السيارة'],
  ['service_type', 'نوع الخدمة'], ['oil_type_viscosity', 'نوع الزيت واللزوجة'], ['liters', 'اللترات'],
  ['odometer', 'العداد'], ['future_odometer', 'العداد القادم'], ['price', 'السعر'],
  ['booklet_type', 'نوع الدفتر'], ['booklet_changes', 'تغييرات الدفتر'],
  ['shift', 'الشفت'], ['receptionist', 'الاستقبال'], ['supervisor', 'المشرف'], ['technician', 'الفني'],
  ['report_id', 'المعرّف'],
];
const TEXT_KEYS = ['client_phone', 'report_id'];

function doPost(e) {
  let data;
  try { data = JSON.parse(e.postData.contents); } catch (err) { return reply({ ok: false, error: 'bad-json' }); }
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sheet = getSheet();
    if (data.test) return reply({ ok: true, sheet: sheet.getName(), spreadsheet: SpreadsheetApp.getActive().getName() });
    if (!data.report_id) return reply({ ok: false, error: 'no-id' });
    const values = COLUMNS.map(function (c) { return data[c[0]] == null ? '' : data[c[0]]; });
    let at = 0;
    const last = sheet.getLastRow();
    if (last > 1) {
      const hit = sheet.getRange(2, COLUMNS.length, last - 1, 1)
        .createTextFinder(String(data.report_id)).matchEntireCell(true).findNext();
      if (hit) at = hit.getRow();
    }
    const updated = at > 0;
    if (!updated) {
      at = last + 1;
      if (at > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 1);
    }
    TEXT_KEYS.forEach(function (k) {
      const col = COLUMNS.findIndex(function (c) { return c[0] === k; }) + 1;
      sheet.getRange(at, col).setNumberFormat('@'); // keep the 0 of 07…
    });
    sheet.getRange(at, 1, 1, values.length).setValues([values]);
    return reply({ ok: true, row: at, updated: updated });
  } finally {
    lock.releaseLock();
  }
}

function doGet() {
  return reply({ ok: true, hint: 'الرابط شغال. النظام يرسل الطلبات إليه تلقائياً.' });
}

function getSheet() {
  const ss = SpreadsheetApp.getActive();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(COLUMNS.map(function (c) { return c[1]; }));
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, COLUMNS.length).setFontWeight('bold');
    sheet.setRightToLeft(true);
  }
  return sheet;
}

function reply(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
`;
