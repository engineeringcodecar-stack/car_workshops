// The Google Apps Script the owner adds to the team's sheet (Extensions → Apps Script, as a
// second file beside their Excel-upload Code.gs) and deploys as a Web app. The settings page
// offers it with a copy button.
//
// It writes each order into its branch's sheet («القطاع», «الصناعية», else a sheet named after
// the branch), filling the columns by their header names, so the sheet keeps the team's own
// layout. An id column «المعرّف» is added at the end; an edited or re-sent order updates its
// row by that id instead of adding a second one. Every global name starts with SYNC_/sync so
// it cannot clash with the team's Code.gs.
export const SHEETS_APPS_SCRIPT = String.raw`// ========================================
// مزامنة نظام الورشة → هذا الشيت (ملف منفصل، لا تمسح Code.gs)
// انشر: Deploy ← New deployment ← Web app، Execute as: Me، Who has access: Anyone.
// ========================================
const SYNC_DEFAULT_HEADER = [
  'التسلسل','اسم الزبون','رقم الهاتف','السيارة','الموديل',
  'التاريخ','نوع الخدمة','نوع الزيت','لزوجة الزيت','عدد اللترات',
  'الخدمات الاضافية','دفتر الخدمة','عدد التبديلات',
  'الشفت','موظف الاستقبال','مشرف الفرع','اسم الفني','السعر'
];
const SYNC_ID_HEADER = 'المعرّف';
// Header (normalised) → field the system sends.
const SYNC_FIELDS = {
  'التسلسل': 'seq', '#': 'seq', 'رقمالطلب': 'seq',
  'اسمالزبون': 'client_name', 'الزبون': 'client_name',
  'رقمالهاتف': 'client_phone', 'الهاتف': 'client_phone',
  'السياره': 'car', 'نوعالسياره': 'car', 'الموديل': 'car_model',
  'التاريخ': 'date',
  'نوعالخدمه': 'service_type',
  'نوعالزيت': 'oil_type', 'لزوجهالزيت': 'oil_viscosity', 'درجهاللزوجه': 'oil_viscosity',
  'نوعالزيتواللزوجه': 'oil_type_viscosity',
  'عدداللترات': 'liters', 'اللترات': 'liters',
  'الخدماتالاضافيه': 'extra_services',
  'دفترالخدمه': 'booklet_type', 'عددالتبديلات': 'booklet_changes',
  'الشفت': 'shift',
  'موظفالاستقبال': 'receptionist', 'اسمموظفالاستقبال': 'receptionist', 'الاستقبال': 'receptionist',
  'مشرفالفرع': 'supervisor', 'مشرفالشفت': 'supervisor', 'المشرف': 'supervisor',
  'اسمالفني': 'technician', 'الفني': 'technician',
  'السعر': 'price', 'السعر(دع)': 'price',
  'العداد': 'odometer', 'العدادالحالي': 'odometer', 'العداد(كم)': 'odometer',
  'العدادالقادم': 'future_odometer', 'العدادالمستقبلي': 'future_odometer',
  'الفرع': 'branch', 'الحاله': 'status'
};
const SYNC_TEXT_FIELDS = ['client_phone', 'report_id'];

function syncNorm(h) {
  return String(h || '').replace(/[\s.]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
}

function syncSheetName(branch) {
  const b = String(branch || '');
  if (b.indexOf('القطاع') >= 0) return 'القطاع';
  if (b.indexOf('الصناعية') >= 0) return 'الصناعية';
  return b.trim() || 'أوامر العمل';
}

function doPost(e) {
  let data;
  try { data = JSON.parse(e.postData.contents); } catch (err) { return syncReply({ ok: false, error: 'bad-json' }); }
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActive();
    if (data.test) return syncReply({ ok: true, spreadsheet: ss.getName() });
    if (!data.report_id) return syncReply({ ok: false, error: 'no-id' });

    const name = syncSheetName(data.branch);
    let sheet = ss.getSheetByName(name);
    if (!sheet) sheet = ss.insertSheet(name);
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(SYNC_DEFAULT_HEADER.concat([SYNC_ID_HEADER]));
      sheet.setFrozenRows(1);
      sheet.getRange(1, 1, 1, SYNC_DEFAULT_HEADER.length + 1).setFontWeight('bold');
      sheet.setRightToLeft(true);
    }
    let header = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getValues()[0];
    let idCol = header.indexOf(SYNC_ID_HEADER) + 1;
    if (!idCol) {
      // The Excel upload rewrites the sheet without this column; put it back at the end.
      idCol = header.length + 1;
      if (idCol > sheet.getMaxColumns()) sheet.insertColumnAfter(sheet.getMaxColumns());
      sheet.getRange(1, idCol).setValue(SYNC_ID_HEADER).setFontWeight('bold');
      header = header.concat([SYNC_ID_HEADER]);
    }
    const keys = header.map(function (h) { return h === SYNC_ID_HEADER ? 'report_id' : (SYNC_FIELDS[syncNorm(h)] || null); });
    // A sheet with its own «الموديل» / «لزوجة» column gets the make and the oil type alone.
    const splitCar = keys.indexOf('car_model') >= 0, splitOil = keys.indexOf('oil_viscosity') >= 0;
    const value = function (k) {
      if (k === 'car') k = splitCar ? 'car_make' : 'car';
      if (k === 'oil_type' && !splitOil) k = 'oil_type_viscosity';
      return data[k] == null ? '' : data[k];
    };

    let at = 0;
    const last = sheet.getLastRow();
    if (last > 1) {
      const hit = sheet.getRange(2, idCol, last - 1, 1)
        .createTextFinder(String(data.report_id)).matchEntireCell(true).findNext();
      if (hit) at = hit.getRow();
    }
    const updated = at > 0;
    let row;
    if (updated) {
      row = sheet.getRange(at, 1, 1, header.length).getValues()[0];
    } else {
      at = last + 1;
      if (at > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 1);
      row = header.map(function () { return ''; });
    }
    keys.forEach(function (k, i) {
      if (!k) return; // a column the system does not know keeps what the team wrote
      if (SYNC_TEXT_FIELDS.indexOf(k) >= 0) sheet.getRange(at, i + 1).setNumberFormat('@'); // keep the 0 of 07…
      row[i] = value(k);
    });
    sheet.getRange(at, 1, 1, row.length).setValues([row]);
    return syncReply({ ok: true, sheet: name, row: at, updated: updated });
  } finally {
    lock.releaseLock();
  }
}

function doGet() {
  return syncReply({ ok: true, hint: 'الرابط شغال. النظام يرسل الطلبات إليه تلقائياً.' });
}

function syncReply(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
`;
