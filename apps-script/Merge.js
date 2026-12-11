/**
 * 合併今日單據：今天各批次的出貨單接成一個 PDF；貨運單用今天全部店家重排（每頁 3 家，不會有半空的頁）
 * 合併 PDF 用 pdf-lib（從 jsDelivr 載入，固定版本）；Apps Script 沒有 setTimeout，先補一個
 */
var setTimeout = typeof setTimeout === 'function' ? setTimeout : function (fn) { fn(); return 0; };
var PDF_LIB_URL = 'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js';

function loadPdfLib_() {
  if (typeof PDFLib === 'undefined') (0, eval)(UrlFetchApp.fetch(PDF_LIB_URL).getContentText());
  return PDFLib;
}

/** 多個 PDF（Blob）接成一個；回傳 Promise<Blob> */
async function mergePdfBlobs_(blobs, name) {
  var lib = loadPdfLib_();
  var out = await lib.PDFDocument.create();
  for (var i = 0; i < blobs.length; i++) {
    var src = await lib.PDFDocument.load(new Uint8Array(blobs[i].getBytes()), { ignoreEncryption: true });
    var pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach(function (p) { out.addPage(p); });
  }
  var bytes = await out.save();
  return Utilities.newBlob(Array.prototype.slice.call(new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)), 'application/pdf', name);
}

/** 今天的批次（依產生順序） */
function todayBatches_(today) {
  return sheetRows_(mustSheet_(SHEET.BATCHES), 7).filter(function (r) { return isDate_(r[1]) && fmtDate_(r[1]) === today; })
    .map(function (r) { return { id: String(r[0]), inv: String(r[5]), lbl: String(r[6]) }; });
}

/** 工作台「合併今日單據」：產生合併的出貨單、貨運單 PDF，寄到信箱 */
async function wbMergeToday() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('系統正在產單，請稍後再按一次');
  var ss = SpreadsheetApp.getActive(), tmpSheets = [];
  OUTPUT_TMP_ = [];
  try {
    var cfg = readConfig_();
    var today = fmtDate_(new Date());
    var batches = todayBatches_(today);
    if (!batches.length) throw new Error('今天還沒有產生任何出貨單');
    var ids = {};
    batches.forEach(function (b, i) { ids[b.id] = i + 1; });

    // 今天出貨的店家（依批次順序、同批依出貨清單順序）
    var stores = [], vendors = readVendorNames_();
    readOrders_().rows.filter(function (r) { return ids[r.batch] && r.status !== '取消'; })
      .sort(function (a, b) { return ids[a.batch] - ids[b.batch] || a.rowIndex - b.rowIndex; })
      .forEach(function (r) { var s = Core.resolveVendor(r.store, vendors) || r.store; if (stores.indexOf(s) < 0) stores.push(s); });
    if (!stores.length) throw new Error('找不到今天已產單的店家');

    var base = cfg['輸出資料夾ID'] ? DriveApp.getFolderById(cfg['輸出資料夾ID']) : DriveApp.getRootFolder();
    var folder = subfolder_(base, today.slice(0, 7));
    var tag = today.replace(/-/g, '') + '_' + Utilities.formatDate(new Date(), TZ, 'HHmm');

    // 貨運單：今天全部店家重排
    var lblSS = buildLabels_(ss, stores, cfg, tmpSheets);
    var lblParams = printParams_(mustSheet_(SHEET.LABEL), Number(cfg['貨運單列印欄數']) || 9, cfg['貨運單縮放比例'], cfg);
    var lblFile = folder.createFile(exportBlob_(lblSS.getId(), 'pdf', lblParams).setName('今日貨運單_' + tag + '.pdf'));

    // 出貨單：各批次 PDF 依序接起來（只有一批就直接用原檔）
    var invBlobs = batches.map(function (b) { return wbFileId_(b.inv); }).filter(String).map(function (id) { return DriveApp.getFileById(id).getBlob(); });
    if (!invBlobs.length) throw new Error('今天的批次找不到出貨單 PDF');
    var invBlob = invBlobs.length === 1 ? invBlobs[0].setName('今日出貨單_' + tag + '.pdf') : await mergePdfBlobs_(invBlobs, '今日出貨單_' + tag + '.pdf');
    var invFile = folder.createFile(invBlob);

    var mailError = '';
    try {
      notify_('【出貨】' + today + ' 今日單據合併：' + stores.length + ' 家店',
        '<p>今天 ' + batches.length + ' 個批次（' + batches.map(function (b) { return esc_(b.id); }).join('、') + '）的單據合併：</p>' +
        '<ul><li>出貨單：' + stores.length + ' 家店，一個 PDF</li><li>貨運單：重新排版，每頁 3 家</li></ul>' +
        '<p>列印時請選「實際大小／100%」。</p>', [invFile.getBlob(), lblFile.getBlob()]);
    } catch (e) { mailError = String(e && e.message || e); }
    var res = {
      inv: invFile.getUrl(), lbl: lblFile.getUrl(), stores: stores.length, batches: batches.length, mailError: mailError,
      message: '今日單據合併完成：' + batches.length + ' 個批次、' + stores.length + ' 家店' + (mailError ? '；⚠ ' + mailError + '，PDF 可直接開啟列印' : '，已寄到 ' + notifyTo_())
    };
    PropertiesService.getScriptProperties().setProperty('mergeResult', JSON.stringify(res));
    return res;
  } finally {
    tmpSheets.forEach(function (s) { try { ss.deleteSheet(s); } catch (e) { /* 已刪除 */ } });
    OUTPUT_TMP_.forEach(function (id) { try { DriveApp.getFileById(id).setTrashed(true); } catch (e) { /* 已刪除 */ } });
    OUTPUT_TMP_ = [];
    lock.releaseLock();
  }
}

/** 上一次合併的結果（工作台在合併完成後讀取） */
function wbMergeResult() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('mergeResult') || 'null'); } catch (e) { return null; }
}
