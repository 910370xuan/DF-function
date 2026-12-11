/**
 * 列印與寄送（工作台）
 *   列印：伺服器把今天「還沒列印」的出貨單／貨運單 PDF 傳給工作台，工作台在自己的視窗裡畫出來並叫出列印畫面
 *   寄送：同樣的 PDF 寄到通知信箱，讓其他人開啟列印
 * 「還沒列印」以批次為單位記錄：寄出或送去列印就算印過（10:00 主批次寄信後也算）。
 */

/* ───── 列印紀錄：今天哪些批次的出貨單／貨運單已經印過或寄出 ───── */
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
function batchKeys_(b) { return b.stores.map(function (s, i) { return b.id + '#' + i; }); }

/** 今天的批次（依產生順序），含每批的店家順序 */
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

/** 還沒列印的批次（任何一家沒印過就算） */
function unprintedBatches_(today, kind, batches) {
  var st = printState_(today);
  return (batches || todayBatches_(today)).filter(function (b) {
    return b.stores.length && b.stores.some(function (s, i) { return !st[kind][b.id + '#' + i]; });
  });
}
function storesOf_(batches) {
  var out = [];
  batches.forEach(function (b) { b.stores.forEach(function (s) { if (out.indexOf(s) < 0) out.push(s); }); });
  return out;
}

/** 工作台顯示：今天還沒列印的店家 */
function wbUnprinted_(today) {
  var batches = todayBatches_(today);
  return { inv: storesOf_(unprintedBatches_(today, 'inv', batches)), lbl: storesOf_(unprintedBatches_(today, 'lbl', batches)) };
}

/** 這些店家的貨運單重新排版（每頁 3 家），存一份到雲端硬碟 */
function buildLabelPdf_(stores, today, cfg) {
  var ss = SpreadsheetApp.getActive(), tmpSheets = [];
  OUTPUT_TMP_ = [];
  try {
    var lblSS = buildLabels_(ss, stores, cfg, tmpSheets);
    var params = printParams_(mustSheet_(SHEET.LABEL), Number(cfg['貨運單列印欄數']) || 9, cfg['貨運單縮放比例'], cfg);
    var base = cfg['輸出資料夾ID'] ? DriveApp.getFolderById(cfg['輸出資料夾ID']) : DriveApp.getRootFolder();
    var name = '貨運單_' + today.replace(/-/g, '') + '_' + Utilities.formatDate(new Date(), TZ, 'HHmm') + '.pdf';
    return subfolder_(base, today.slice(0, 7)).createFile(exportBlob_(lblSS.getId(), 'pdf', params).setName(name));
  } finally {
    tmpSheets.forEach(function (s) { try { ss.deleteSheet(s); } catch (e) { /* 已刪除 */ } });
    OUTPUT_TMP_.forEach(function (id) { try { DriveApp.getFileById(id).setTrashed(true); } catch (e) { /* 已刪除 */ } });
    OUTPUT_TMP_ = [];
  }
}

/**
 * 工作台：列印或寄送今天還沒列印的單
 *   p.kind：'inv' 出貨單／'lbl' 貨運單／'both'
 *   p.mode：'print' 回傳 PDF 給工作台畫出來列印／'mail' 寄到通知信箱
 *   p.produce：還有沒產單的店家時先產單
 */
function wbPrintJob(p) {
  p = p || {};
  // 同一次按鍵只做一次：Google 偶爾會把執行很久的呼叫再送一次，第二次會看到「都印過了」而把真正的結果蓋掉
  // → 用工作台給的 job 編號排隊；第二次等第一次做完，直接回傳第一次的結果
  if (!p.job) return wbPrintJobRun_(p);
  var cache = CacheService.getUserCache(), key = 'printjob:' + p.job;
  var ulock = LockService.getUserLock();
  if (!ulock.tryLock(300000)) throw new Error('系統正在處理上一個列印，請稍後再按一次');
  try {
    var done = cache.get(key);
    if (done) return wbJobResult_(JSON.parse(done));
    var res = wbPrintJobRun_(p);
    var keep = { message: res.message, stores: res.stores, urls: res.urls, ids: res.ids, kinds: res.kinds, mode: p.mode };
    try { cache.put(key, JSON.stringify(keep), 21600); } catch (e) { console.error(e); }
    return res;
  } finally {
    ulock.releaseLock();
  }
}
/** 重送的呼叫：用第一次記下的檔案重新組回結果 */
function wbJobResult_(k) {
  var res = { message: k.message, stores: k.stores, urls: k.urls };
  if (k.mode !== 'mail') res.files = k.ids.map(function (id, i) {
    var f = DriveApp.getFileById(id);
    return { kind: k.kinds[i], name: f.getName(), b64: Utilities.base64Encode(f.getBlob().getBytes()) };
  });
  return res;
}

function wbPrintJobRun_(p) {
  var today = fmtDate_(new Date()), pre = '';
  if (p.produce) {
    var r0 = runBatch_('補單', { manual: true, noMail: true });
    if (r0 && r0.ok === false) throw new Error(r0.message);
    if (r0 && r0.batchId) pre = r0.message + '；';
    else if (r0 && r0.message) pre = '沒有產生新的單：' + String(r0.message).split('\n')[0] + '。';
  }
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('系統正在產單，請稍後再按一次');
  try {
    var cfg = readConfig_();
    var batches = todayBatches_(today);
    var kinds = p.kind === 'both' ? ['inv', 'lbl'] : [p.kind === 'lbl' ? 'lbl' : 'inv'];
    var files = [], marks = [], stores = [];
    kinds.forEach(function (kind) {
      var todo = unprintedBatches_(today, kind, batches);
      if (!todo.length) return;
      storesOf_(todo).forEach(function (s) { if (stores.indexOf(s) < 0) stores.push(s); });
      if (kind === 'lbl') {
        files.push({ kind: kind, file: buildLabelPdf_(storesOf_(todo), today, cfg) });
      } else {
        todo.forEach(function (b) {
          var id = wbFileId_(b.inv);
          if (!id) throw new Error('批次 ' + b.id + ' 找不到出貨單 PDF');
          files.push({ kind: kind, file: DriveApp.getFileById(id) });
        });
      }
      todo.forEach(function (b) { marks.push([kind, batchKeys_(b)]); });
    });
    var label = kinds.length > 1 ? '出貨單、貨運單' : kinds[0] === 'lbl' ? '貨運單' : '出貨單';
    if (!files.length) throw new Error(pre + (pre ? '所以' : '') + '今天沒有還沒列印的' + label);
    var res = { stores: stores, urls: files.map(function (f) { return f.file.getUrl(); }),
      ids: files.map(function (f) { return f.file.getId(); }), kinds: files.map(function (f) { return f.kind; }) };
    if (p.mode === 'mail') {
      notify_('【出貨】' + today + ' 請列印' + label + '：' + stores.length + ' 家店',
        '<p>今天還沒列印的' + label + '（' + stores.length + ' 家）：' + stores.map(esc_).join('、') + '</p>' +
        '<p>附件請開啟後列印，印表機設定選「實際大小／100%」。</p>', files.map(function (f) { return f.file.getBlob(); }));
      res.message = pre + label + ' ' + stores.length + ' 家已寄到 ' + notifyTo_();
    } else {
      res.files = files.map(function (f) { return { kind: f.kind, name: f.file.getName(), b64: Utilities.base64Encode(f.file.getBlob().getBytes()) }; });
      res.message = pre + label + ' ' + stores.length + ' 家';
    }
    marks.forEach(function (m) { markPrinted_(today, m[0], m[1]); });
    return res;
  } finally {
    lock.releaseLock();
  }
}

/** 重印：指定批次的 PDF（今日概況用），只回傳 PDF，不改列印紀錄 */
function wbBatchPdf(p) {
  var id = wbFileId_(p && p.url);
  if (!id) throw new Error('找不到 PDF 檔案');
  var f = DriveApp.getFileById(id);
  return { files: [{ name: f.getName(), b64: Utilities.base64Encode(f.getBlob().getBytes()) }] };
}
