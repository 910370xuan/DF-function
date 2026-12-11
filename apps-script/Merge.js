/**
 * 一鍵列印：今天還沒列印的店家，出貨單從各批次 PDF 取出接成一個檔；貨運單把這些店家重排（每頁 3 家）
 * 合併 PDF 用 pdf-lib（從 jsDelivr 載入，固定版本）；Apps Script 沒有 setTimeout，先補一個
 */
var setTimeout = typeof setTimeout === 'function' ? setTimeout : function (fn) { fn(); return 0; };
var PDF_LIB_URL = 'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js';

function loadPdfLib_() {
  if (typeof PDFLib === 'undefined') (0, eval)(UrlFetchApp.fetch(PDF_LIB_URL).getContentText());
  return PDFLib;
}

/** 單一 PDF 的指定頁（0 起）接進合併檔 */
async function mergePdfPages_(parts, name) {
  var lib = loadPdfLib_();
  var out = await lib.PDFDocument.create();
  for (var i = 0; i < parts.length; i++) {
    var src = await lib.PDFDocument.load(new Uint8Array(parts[i].blob.getBytes()), { ignoreEncryption: true });
    var idx = parts[i].pages || src.getPageIndices();
    var pages = await out.copyPages(src, idx);
    pages.forEach(function (p) { out.addPage(p); });
  }
  var bytes = await out.save();
  return Utilities.newBlob(Array.prototype.slice.call(new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)), 'application/pdf', name);
}

/* ───── 列印紀錄：今天哪些店家的出貨單／貨運單已經寄出（寄出＝已列印） ───── */
function printState_(today) {
  var st = {};
  try { st = JSON.parse(PropertiesService.getScriptProperties().getProperty('printState') || '{}'); } catch (e) { st = {}; }
  if (st.date !== today) st = { date: today, inv: {}, lbl: {} };
  return st;
}
function markPrinted_(today, kind, keys) {
  var st = printState_(today);
  keys.forEach(function (k) { st[kind][k] = 1; });
  PropertiesService.getScriptProperties().setProperty('printState', JSON.stringify(st));
}

/** 今天的批次（依產生順序），含每批的店家順序（＝出貨單 PDF 頁序） */
function todayBatches_(today) {
  var rows = sheetRows_(mustSheet_(SHEET.BATCHES), 12).filter(function (r) { return isDate_(r[1]) && fmtDate_(r[1]) === today; });
  var orders = null, vendors = null;
  return rows.map(function (r) {
    var stores = String(r[11] || '').split('|').filter(String);
    if (!stores.length) { // 舊批次沒記店家：從出貨清單找回來
      orders = orders || readOrders_().rows; vendors = vendors || readVendorNames_();
      orders.filter(function (o) { return o.batch === String(r[0]); }).sort(function (a, b) { return a.rowIndex - b.rowIndex; })
        .forEach(function (o) { var n = Core.resolveVendor(o.store, vendors) || o.store; if (stores.indexOf(n) < 0) stores.push(n); });
    }
    return { id: String(r[0]), inv: String(r[5]), lbl: String(r[6]), stores: stores };
  });
}

/** 還沒列印的：[{ batch, index, store }] */
function unprinted_(today, kind, batches) {
  var st = printState_(today), out = [];
  (batches || todayBatches_(today)).forEach(function (b) {
    b.stores.forEach(function (s, i) { if (!st[kind][b.id + '#' + i]) out.push({ batch: b, index: i, store: s }); });
  });
  return out;
}

/**
 * 工作台「一鍵列印出貨單／貨運單」：還沒產單的先產單，再把今天還沒列印的店家合成一個 PDF 寄到信箱
 * kind：'inv' 出貨單（各批次 PDF 取出這些店家的頁）／'lbl' 貨運單（這些店家重排，每頁 3 家）
 */
async function wbPrintMerged(p) {
  var kind = p && p.kind === 'lbl' ? 'lbl' : 'inv', label = kind === 'lbl' ? '貨運單' : '出貨單';
  var today = fmtDate_(new Date());
  var pre = '';
  if (p && p.produce) {
    var r0 = runBatch_('補單', { manual: true, noMail: true });
    if (r0 && r0.ok === false) throw new Error(r0.message);
    if (r0 && r0.batchId) pre = r0.message + '；';
  }
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('系統正在產單，請稍後再按一次');
  var ss = SpreadsheetApp.getActive(), tmpSheets = [];
  OUTPUT_TMP_ = [];
  try {
    var cfg = readConfig_();
    var batches = todayBatches_(today);
    var todo = unprinted_(today, kind, batches);
    if (!todo.length) throw new Error(pre + '今天沒有尚未列印的' + label);
    var base = cfg['輸出資料夾ID'] ? DriveApp.getFolderById(cfg['輸出資料夾ID']) : DriveApp.getRootFolder();
    var folder = subfolder_(base, today.slice(0, 7));
    var name = label + '_' + today.replace(/-/g, '') + '_' + Utilities.formatDate(new Date(), TZ, 'HHmm') + '.pdf';
    var stores = [];
    todo.forEach(function (t) { if (stores.indexOf(t.store) < 0) stores.push(t.store); });
    var blob;
    if (kind === 'lbl') {
      var lblSS = buildLabels_(ss, stores, cfg, tmpSheets);
      var lblParams = printParams_(mustSheet_(SHEET.LABEL), Number(cfg['貨運單列印欄數']) || 9, cfg['貨運單縮放比例'], cfg);
      blob = exportBlob_(lblSS.getId(), 'pdf', lblParams).setName(name);
    } else {
      // 各批次的出貨單 PDF：一頁一家店；頁數對不上時整批放進去
      var byBatch = [];
      todo.forEach(function (t) {
        var last = byBatch[byBatch.length - 1];
        if (!last || last.batch !== t.batch) byBatch.push(last = { batch: t.batch, pages: [] });
        last.pages.push(t.index);
      });
      var parts = byBatch.map(function (x) {
        var id = wbFileId_(x.batch.inv);
        if (!id) throw new Error('批次 ' + x.batch.id + ' 找不到出貨單 PDF');
        return { blob: DriveApp.getFileById(id).getBlob(), pages: x.pages, count: x.batch.stores.length };
      });
      var lib = loadPdfLib_();
      for (var i = 0; i < parts.length; i++) {
        var n = (await lib.PDFDocument.load(new Uint8Array(parts[i].blob.getBytes()), { ignoreEncryption: true })).getPageCount();
        if (n !== parts[i].count) parts[i].pages = null; // 頁數和店家數不同：整批放進去
      }
      blob = (parts.length === 1 && !parts[0].pages) ? parts[0].blob.setName(name) : await mergePdfPages_(parts, name);
    }
    var file = folder.createFile(blob);
    var mailError = '';
    try {
      notify_('【出貨】' + today + ' ' + label + '：' + stores.length + ' 家店',
        '<p>今天還沒列印的' + label + '（' + stores.length + ' 家）：' + stores.map(esc_).join('、') + '</p><p>列印時請選「實際大小／100%」。</p>', [file.getBlob()]);
    } catch (e) { mailError = String(e && e.message || e); }
    // 寄出才算已列印；寄不出去時 PDF 仍可從連結開啟，下次按還會再包含這些店家
    if (!mailError) markPrinted_(today, kind, todo.map(function (t) { return t.batch.id + '#' + t.index; }));
    var res = { kind: kind, url: file.getUrl(), stores: stores, mailError: mailError,
      message: pre + label + ' ' + stores.length + ' 家店合併完成' + (mailError ? '；⚠ ' + mailError + '，PDF 可直接開啟列印' : '，已寄到 ' + notifyTo_()) };
    PropertiesService.getScriptProperties().setProperty('printResult', JSON.stringify(res));
    return res;
  } finally {
    tmpSheets.forEach(function (s) { try { ss.deleteSheet(s); } catch (e) { /* 已刪除 */ } });
    OUTPUT_TMP_.forEach(function (id) { try { DriveApp.getFileById(id).setTrashed(true); } catch (e) { /* 已刪除 */ } });
    OUTPUT_TMP_ = [];
    lock.releaseLock();
  }
}

/** 上一次一鍵列印的結果（工作台在完成後讀取） */
function wbPrintResult() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('printResult') || 'null'); } catch (e) { return null; }
}

/** 工作台顯示：今天還沒列印的店家 */
function wbUnprinted_(today) {
  var batches = todayBatches_(today);
  var names = function (list) { var o = []; list.forEach(function (t) { if (o.indexOf(t.store) < 0) o.push(t.store); }); return o; };
  return { inv: names(unprinted_(today, 'inv', batches)), lbl: names(unprinted_(today, 'lbl', batches)) };
}
