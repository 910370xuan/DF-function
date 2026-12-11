/**
 * 工作台：把「待確認訂單、待確認店家、新客戶、補單、今日概況」集中在一個視窗，用按鈕處理。
 * 畫面在 Workbench.html（打包時嵌入成 WB_HTML）；這裡是畫面呼叫的伺服器函式。
 * 原本在表格勾選的方式照樣可用，工作台只是另一個入口，兩邊寫的是同一份資料。
 * 訂單一律用「訂單ID」找列（不用列號），寫入前再確認狀態，避免兩個人同時處理。
 */

var WB_PENDING = ['待確認'];

function menuWorkbench() {
  var html = HtmlService.createHtmlOutput(typeof WB_HTML === 'string' ? WB_HTML : '請用打包後的程式（dist）')
    .setWidth(1180).setHeight(760);
  SpreadsheetApp.getUi().showModelessDialog(html, '華暉出貨：工作台');
}

/* ───────────── 讀取 ───────────── */

function wbData() {
  var t0 = Date.now(), last = t0, perf = [];
  function lap(name) { var n = Date.now(); perf.push([name, n - last]); last = n; }
  var cfg = readConfig_();
  var today = fmtDate_(new Date());
  var names = wbBindNames_();
  var orders = wbOrders_(names); lap('待確認訂單');
  var binds = wbBindings_(); lap('確認店家');
  var custs = wbCustomers_(); lap('新客戶');
  var sup = wbSupplementList_(today); lap('補單');
  var stores = readVendorNames_(), products = readProducts_(), combos = readCombos_(), pays = wbPays_(); lap('廠商與型號');
  var overview = wbOverview_(today); lap('今日概況');
  var now = Utilities.formatDate(new Date(), TZ, 'HH:mm');
  var d = {
    today: today,
    now: now,
    trial: truthy_(cfg['試跑模式']),
    mainDone: PropertiesService.getScriptProperties().getProperty('mainDone') === today,
    afterMain: now >= String(cfg['主批次時間'] || '10:00'),
    stores: stores, products: products, combos: combos, pays: pays,
    orders: orders, bindings: binds, customers: custs, supplement: sup, overview: overview,
    perf: { total: Date.now() - t0, parts: perf }
  };
  try {
    var json = JSON.stringify(d);
    if (json.length < 95000) CacheService.getScriptCache().put('wbData', json, 1800);
  } catch (e) { console.error(e); }
  console.log('工作台讀取 ' + d.perf.total + 'ms：' + perf.map(function (x) { return x[0] + ' ' + x[1]; }).join('、'));
  return d;
}

/** 開啟工作台時先顯示上次讀好的資料（幾乎不用等），再在背後更新 */
function wbCached() {
  try { var j = CacheService.getScriptCache().get('wbData'); return j ? JSON.parse(j) : null; } catch (e) { return null; }
}

/** 由每 5 分鐘的排程先讀好，打開工作台時就有資料 */
function wbWarm_() {
  var hm = Utilities.formatDate(new Date(), TZ, 'HH:mm');
  if (hm < '07:30' || hm > '18:30') return;
  try { wbData(); } catch (e) { console.error('工作台預讀失敗', e); }
}

/** 同一次讀取裡，出貨清單／LINE試跑只讀一次 */
function wbSheetValues_(name) {
  return memo_('wbvals|' + name, function () {
    var sh = SpreadsheetApp.getActive().getSheetByName(name);
    if (!sh || sh.getLastRow() < 2) return [];
    return sh.getRange(2, 1, sh.getLastRow() - 1, ORDER_HEADERS.length).getValues();
  });
}

function wbDateStr_(d) {
  if (isDate_(d)) return fmtDate_(d);
  return Core.normalizeDate(d) || '';
}

function wbBindNames_() {
  var sh = SpreadsheetApp.getActive().getSheetByName(LINE_SHEET.BIND);
  var map = {};
  if (!sh || sh.getLastRow() < 2) return map;
  sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r) { if (r[0]) map[r[0]] = String(r[1]); });
  return map;
}

/** 待確認訂單：同一段 LINE 訊息的多個品項合成一張卡 */
function wbOrders_(names) {
  var ss = SpreadsheetApp.getActive();
  var cards = [], byKey = {};
  [SHEET.ORDERS, LINE_SHEET.TRIAL].forEach(function (name) {
    wbSheetValues_(name).forEach(function (r) {
      if (WB_PENDING.indexOf(String(r[COL['狀態']]).trim()) < 0 || !r[COL['訂單ID']]) return;
      var src = String(r[COL['來源']] || '');
      var key = name + '|' + (src.indexOf('LINE|') === 0 ? src : r[COL['訂單ID']]);
      var card = byKey[key];
      if (!card) {
        var chat = src.indexOf('LINE|') === 0 ? src.split('|')[1] : '';
        var recv = r[COL['收單時間']];
        card = byKey[key] = {
          key: key, sheet: name, trialSheet: name === LINE_SHEET.TRIAL,
          store: String(r[COL['店家']] || '').trim(),
          ship: wbDateStr_(r[COL['出貨日']]),
          recv: isDate_(recv) ? Utilities.formatDate(recv, TZ, 'MM/dd HH:mm') : String(recv || ''),
          recvTs: isDate_(recv) ? recv.getTime() : 0,
          lineName: chat ? (names[chat] || '') : '',
          note: String(r[COL['附註']] || ''),
          sys: String(r[COL['系統訊息']] || ''),
          items: []
        };
        cards.push(card);
      }
      card.items.push({ id: String(r[COL['訂單ID']]), product: String(r[COL['型號']] || '').trim(), qty: r[COL['數量']] === '' ? '' : Number(r[COL['數量']]) || '', pin8: r[COL['8pin數']] === '' ? '' : Number(r[COL['8pin數']]) || '' });
    });
  });
  cards.sort(function (a, b) { return a.recvTs - b.recvTs; });
  return cards;
}

/** 還沒確認店家的 LINE 帳號（排除已勾非經銷） */
function wbBindings_() {
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(LINE_SHEET.BIND);
  if (!sh || sh.getLastRow() < 2) return [];
  var rows = sh.getRange(2, 1, sh.getLastRow() - 1, BIND_OK).getValues();
  var parked = {};
  var log = ss.getSheetByName(LINE_SHEET.LOG);
  // 訊息紀錄很大：只有在有待確認的帳號時才讀
  var open = rows.some(function (r) { return r[0] && r[BIND_OK - 1] !== true && r[6] !== true; });
  if (open && log && log.getLastRow() > 1) {
    // 只看最近 1500 則（等待中的訊息都是最近的），不讀整張
    var from = Math.max(2, log.getLastRow() - 1499);
    log.getRange(from, 1, log.getLastRow() - from + 1, LOG_COL['狀態'] + 1).getValues().forEach(function (r) {
      if (r[LOG_COL['狀態']] !== PARKED) return;
      var c = r[LOG_COL['對話ID（個人或群組）']];
      parked[c] = parked[c] || [];
      if (r[LOG_COL['類型']] === 'text') parked[c].push(String(r[LOG_COL['內容']]).slice(0, 120));
      else parked[c].push('（' + r[LOG_COL['類型']] + '）');
    });
  }
  var out = [];
  rows.forEach(function (r, i) {
    if (!r[0] || r[BIND_OK - 1] === true || r[6] === true) return;
    out.push({
      row: i + 2, chatId: String(r[0]), name: String(r[1] || ''), store: String(r[2] || '').trim(),
      note: String(r[4] || ''), suggest: String(r[5] || ''), last: String(r[7] || ''),
      parked: (parked[r[0]] || []).slice(-5), parkedCount: (parked[r[0]] || []).length
    });
  });
  // 有訊息在等的排前面
  out.sort(function (a, b) { return b.parkedCount - a.parkedCount; });
  return out;
}

var WB_CUST_FIELDS = ['店名', '聯絡人', '送貨地址', '電話', '統編', '店家區域', '價格組合', '收款條件', '發票樣式'];

function wbCustomers_() {
  var sh = SpreadsheetApp.getActive().getSheetByName(NEW_SHEET);
  if (!sh || sh.getLastRow() < 2) return [];
  var out = [];
  sh.getRange(2, 1, sh.getLastRow() - 1, NEW_HEADERS.length).getValues().forEach(function (r, i) {
    var st = String(r[NC['狀態']] || '');
    if (!r[NC['LINE對話ID']] || /^(已建檔|非經銷|已綁定)/.test(st)) return;
    var f = {};
    WB_CUST_FIELDS.forEach(function (k) { f[k] = String(r[NC[k]] || ''); });
    out.push({ row: i + 2, chatId: String(r[NC['LINE對話ID']]), name: String(r[NC['LINE名稱']] || ''), first: String(r[NC['第一則訊息']] || ''), status: st, fields: f });
  });
  return out;
}

function wbPays_() {
  var sh = SpreadsheetApp.getActive().getSheetByName(SHEET.VENDORS);
  if (!sh || sh.getLastRow() < 2) return [];
  return unique_(sh.getRange(2, 16, sh.getLastRow() - 1, 1).getValues().map(function (x) { return String(x[0]).trim(); })).filter(String);
}

/** 今天要出、還沒產單的訂單（主批次後就是「補單」） */
function wbSupplementList_(today) {
  var cfg = readConfig_();
  var built = Core.buildGroups(readOrders_(wbSheetValues_(SHEET.ORDERS).map(function (r) { return r.slice(); })).rows, {
    today: today, vendors: readVendorNames_(), products: readProducts_(), eligible: splitList_(cfg['10+1適用型號']), giftExcept: Core.parseGiftExcept(cfg['10+1例外'])
  });
  return {
    groups: built.groups.map(function (g) {
      return { store: g.store, lines: g.lines.map(function (l) { return l.product + ' × ' + l.qty + (l.note ? '（' + l.note + '）' : ''); }) };
    }),
    errors: built.errors.map(function (e) { return e.message; })
  };
}

function wbOverview_(today) {
  var ss = SpreadsheetApp.getActive();
  var batches = [];
  var bh = ss.getSheetByName(SHEET.BATCHES);
  if (bh && bh.getLastRow() > 1) {
    bh.getRange(2, 1, bh.getLastRow() - 1, 7).getValues().forEach(function (r) {
      if (!isDate_(r[1]) || fmtDate_(r[1]) !== today) return;
      batches.push({ id: String(r[0]), time: Utilities.formatDate(r[1], TZ, 'HH:mm'), type: String(r[2]), stores: r[3], nos: String(r[4]), inv: String(r[5]), lbl: String(r[6]) });
    });
  }
  var counts = { ready: 0, done: 0 };
  wbSheetValues_(SHEET.ORDERS).forEach(function (r) {
    var ds = wbDateStr_(r[COL['出貨日']]);
    if (ds !== today) return;
    if (r[COL['狀態']] === '待出貨') counts.ready++;
    if (r[COL['狀態']] === '已產單' || r[COL['狀態']] === '已出貨') counts.done++;
  });
  return { batches: batches, counts: counts };
}

/* ───────────── 訂單 ───────────── */

function wbLock_() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('系統正在處理其他工作（例如產單），請稍後再按一次');
  return lock;
}

function wbFindRows_(sh, ids) {
  var n = sh.getLastRow() - 1;
  var map = {};
  if (n < 1) return map;
  sh.getRange(2, 1, n, ORDER_HEADERS.length).getValues().forEach(function (r, i) {
    var id = String(r[COL['訂單ID']]);
    if (ids.indexOf(id) >= 0) map[id] = { row: i + 2, status: String(r[COL['狀態']]).trim(), sys: String(r[COL['系統訊息']] || '') };
  });
  return map;
}

function wbOrderSheet_(name) {
  if (name !== SHEET.ORDERS && name !== LINE_SHEET.TRIAL) throw new Error('工作表名稱不正確');
  return mustSheet_(name);
}

/**
 * 確認訂單：p = { sheet, store, ship:'yyyy-MM-dd', items:[{id, product, qty, pin8}], removed:[id] }
 * 品項改成「待出貨」；被移除的品項改成「取消」
 */
function wbConfirmOrder(p) {
  var stores = readVendorNames_(), products = readProducts_();
  var missing = [];
  if (!p.store) missing.push('店家');
  if (!p.ship) missing.push('出貨日');
  if (!p.items || !p.items.length) missing.push('品項');
  (p.items || []).forEach(function (it) {
    if (!it.product) missing.push('型號');
    if (!(Number(it.qty) > 0)) missing.push('數量');
  });
  if (missing.length) throw new Error('還缺：' + unique_(missing).join('、'));
  if (stores.indexOf(p.store) < 0) throw new Error('廠商清冊找不到「' + p.store + '」，請從清單選擇');
  p.items.forEach(function (it) { if (products.indexOf(it.product) < 0) throw new Error('型號「' + it.product + '」不在出貨單的型號清單'); });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.ship)) throw new Error('出貨日格式不正確');

  var sh = wbOrderSheet_(p.sheet);
  var removed = p.removed || [];
  var lock = wbLock_();
  try {
    var ids = p.items.map(function (it) { return it.id; }).concat(removed);
    var found = wbFindRows_(sh, ids);
    ids.forEach(function (id) {
      if (!found[id]) throw new Error('找不到這筆訂單（可能已被刪除），請按「重新整理」');
      if (WB_PENDING.indexOf(found[id].status) < 0) throw new Error('這筆訂單已被改成「' + found[id].status + '」，請按「重新整理」');
    });
    var stamp = Utilities.formatDate(new Date(), TZ, 'MM/dd HH:mm');
    var ship = p.ship.replace(/-/g, '/');
    p.items.forEach(function (it) {
      var row = found[it.id].row;
      sh.getRange(row, COL['出貨日'] + 1, 1, 5).setValues([[ship, p.store, it.product, Number(it.qty), Number(it.pin8) > 0 ? Number(it.pin8) : '']]);
      sh.getRange(row, COL['狀態'] + 1).setValue('待出貨');
      sh.getRange(row, COL['系統訊息'] + 1).setValue('✔ 工作台確認 ' + stamp + '\n' + found[it.id].sys);
    });
    removed.forEach(function (id) {
      sh.getRange(found[id].row, COL['狀態'] + 1).setValue('取消');
      sh.getRange(found[id].row, COL['系統訊息'] + 1).setValue('（工作台移除此品項 ' + stamp + '）\n' + found[id].sys);
    });
  } finally {
    lock.releaseLock();
  }
  return '已確認：' + p.store + '，' + p.items.length + ' 個品項改為待出貨（' + ship + '）';
}

/** 不是訂單／取消／暫緩：p = { sheet, ids:[], action:'not_order'|'cancel'|'hold' } */
function wbSetOrderStatus(p) {
  var act = { not_order: ['取消', '不是訂單'], cancel: ['取消', '取消訂單'], hold: ['暫緩', '暫緩'] }[p.action];
  if (!act) throw new Error('不支援的動作');
  var sh = wbOrderSheet_(p.sheet);
  var lock = wbLock_();
  try {
    var found = wbFindRows_(sh, p.ids);
    p.ids.forEach(function (id) {
      if (!found[id]) throw new Error('找不到這筆訂單，請按「重新整理」');
      if (WB_PENDING.indexOf(found[id].status) < 0) throw new Error('這筆訂單已被改成「' + found[id].status + '」，請按「重新整理」');
    });
    var stamp = Utilities.formatDate(new Date(), TZ, 'MM/dd HH:mm');
    p.ids.forEach(function (id) {
      sh.getRange(found[id].row, COL['狀態'] + 1).setValue(act[0]);
      sh.getRange(found[id].row, COL['系統訊息'] + 1).setValue('（工作台：' + act[1] + ' ' + stamp + '）\n' + found[id].sys);
    });
  } finally {
    lock.releaseLock();
  }
  return '已標記為「' + act[1] + '」';
}

/** 狀態改回待確認（給「復原」按鈕用） */
function wbUndoOrder(p) {
  var sh = wbOrderSheet_(p.sheet);
  var lock = wbLock_();
  try {
    var found = wbFindRows_(sh, p.ids);
    p.ids.forEach(function (id) {
      if (!found[id]) return;
      if (['待出貨', '取消', '暫緩'].indexOf(found[id].status) < 0) throw new Error('這筆已經是「' + found[id].status + '」，無法復原');
      sh.getRange(found[id].row, COL['狀態'] + 1).setValue('待確認');
      sh.getRange(found[id].row, COL['系統訊息'] + 1).setValue(found[id].sys.replace(/^(✔ 工作台確認|（工作台)[^\n]*\n/, ''));
    });
  } finally {
    lock.releaseLock();
  }
  return '已復原為待確認';
}

/** 在試算表中選取這筆訂單 */
function wbGoto(p) {
  var ss = SpreadsheetApp.getActive();
  if (p.kind === 'order') {
    var sh = wbOrderSheet_(p.sheet);
    var found = wbFindRows_(sh, [p.id]);
    if (!found[p.id]) throw new Error('找不到這筆訂單');
    ss.setActiveSheet(sh);
    sh.setActiveRange(sh.getRange(found[p.id].row, 1, 1, ORDER_HEADERS.length));
  } else {
    var name = p.kind === 'binding' ? LINE_SHEET.BIND : NEW_SHEET;
    var s2 = mustSheet_(name);
    ss.setActiveSheet(s2);
    s2.setActiveRange(s2.getRange(p.row, 1, 1, s2.getLastColumn()));
  }
  return '';
}

/* ───────────── 店家對照 ───────────── */

function wbBindRow_(row, chatId) {
  var sh = mustSheet_(LINE_SHEET.BIND);
  if (row >= 2 && row <= sh.getLastRow() && String(sh.getRange(row, 1).getValue()) === chatId) return { sh: sh, row: row };
  // 列號變了（有人插入或刪除列）：用對話ID找第一個還沒確認的列
  var vals = sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), BIND_OK).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0]) === chatId && vals[i][BIND_OK - 1] !== true) return { sh: sh, row: i + 2 };
  }
  throw new Error('找不到這個 LINE 帳號（可能已處理），請按「重新整理」');
}

/** 確認店家：p = { row, chatId, store } → 等待中的訊息立刻整理進出貨清單（試跑模式進 LINE試跑） */
function wbConfirmBinding(p) {
  if (readVendorNames_().indexOf(p.store) < 0) throw new Error('廠商清冊找不到「' + (p.store || '') + '」，請從清單選擇；新店家請按「新客戶建檔」');
  var b = wbBindRow_(p.row, p.chatId);
  if (b.sh.getRange(b.row, BIND_OK).getValue() === true) throw new Error('這個帳號已經確認過了，請按「重新整理」');
  b.sh.getRange(b.row, 3).setValue(p.store);
  b.sh.getRange(b.row, BIND_OK).setValue(true);
  b.sh.getRange(b.row, 5).setValue('已確認 ' + Utilities.formatDate(new Date(), TZ, 'MM/dd HH:mm'));
  applyBinding_(p.chatId, p.store);
  // 等待中的訊息只改回「未處理」，馬上回應畫面；整理（可能要問 AI）由工作台在背後另外呼叫
  releaseParked_(p.chatId, true);
  return '已確認「' + p.store + '」，等待中的訊息正在背後整理成訂單';
}

/** 不是經銷：之後這個帳號的訊息都不處理 */
function wbNonDealer(p) {
  var b = wbBindRow_(p.row, p.chatId);
  b.sh.getRange(b.row, 7).setValue(true);
  b.sh.getRange(b.row, 5).setValue('工作台標記非經銷 ' + Utilities.formatDate(new Date(), TZ, 'MM/dd HH:mm'));
  closeDraftAsNonDealer_(p.chatId);
  return '已標記為非經銷，之後不再處理這個帳號的訊息';
}

/** 從店家對照開新客戶草稿（已有草稿就沿用） */
function wbStartCustomer(p) {
  var b = wbBindRow_(p.row, p.chatId);
  var r = b.sh.getRange(b.row, 1, 1, 8).getValues()[0];
  draftNewCustomer_(p.chatId, String(r[7] || ''), {}, [], true);
  return '已建立新客戶草稿，請到「新客戶」分頁補齊資料';
}

/* ───────────── 新客戶 ───────────── */

function wbCustRow_(row, chatId) {
  var sh = mustSheet_(NEW_SHEET);
  if (row >= 2 && row <= sh.getLastRow() && String(sh.getRange(row, NC['LINE對話ID'] + 1).getValue()) === chatId) return { sh: sh, row: row };
  var vals = sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), NEW_HEADERS.length).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][NC['LINE對話ID']]) === chatId && !/^(已建檔|非經銷|已綁定)/.test(String(vals[i][NC['狀態']]))) return { sh: sh, row: i + 2 };
  }
  throw new Error('找不到這份草稿（可能已處理），請按「重新整理」');
}

function wbSaveCustomer_(p) {
  var c = wbCustRow_(p.row, p.chatId);
  var cur = c.sh.getRange(c.row, 1, 1, NEW_HEADERS.length).getValues()[0];
  WB_CUST_FIELDS.forEach(function (k) {
    if (p.fields && Object.prototype.hasOwnProperty.call(p.fields, k)) cur[NC[k]] = String(p.fields[k] || '').trim();
  });
  // 只寫回可編輯的欄位（店名～發票樣式是連續的 C:K）
  c.sh.getRange(c.row, NC['店名'] + 1, 1, NC['發票樣式'] - NC['店名'] + 1).setValues([cur.slice(NC['店名'], NC['發票樣式'] + 1)]);
  return c;
}

function wbSaveCustomer(p) {
  wbSaveCustomer_(p);
  return '已儲存';
}

/** 建檔：寫入主檔廠商清冊最後一列之後（只新增一列）並綁定 LINE */
function wbCreateCustomer(p) {
  var c = wbSaveCustomer_(p);
  var msg = confirmNewCustomer_(c.sh, c.row);
  c.sh.getRange(c.row, NC['狀態'] + 1).setValue(msg);
  return msg;
}

function wbCustomerNonDealer(p) {
  var c = wbCustRow_(p.row, p.chatId);
  c.sh.getRange(c.row, NC['狀態'] + 1).setValue('非經銷，不需建檔');
  var bind = SpreadsheetApp.getActive().getSheetByName(LINE_SHEET.BIND);
  if (bind && bind.getLastRow() > 1) {
    bind.getRange(2, 1, bind.getLastRow() - 1, 3).getValues().forEach(function (r, i) {
      if (String(r[0]) === p.chatId && !String(r[2]).trim()) bind.getRange(i + 2, 7).setValue(true);
    });
  }
  return '已標記為非經銷';
}

/* ───────────── 其他 ───────────── */

/** 產生補單：p.mail=true 寄到通知信箱；false 只產生 PDF，由工作台直接開啟列印 */
function wbSupplement(p) {
  var mail = !p || p.mail !== false;
  var res = runBatch_('補單', { manual: true, noMail: !mail, stores: p && p.store ? [String(p.store)] : null });
  if (res && res.ok === false) throw new Error(res.message);
  return { message: res && res.message ? res.message : '完成', inv: res && res.inv || '', lbl: res && res.lbl || '', batchId: res && res.batchId || '', mailError: res && res.mailError || '' };
}

/** 把已產生的批次 PDF（出貨單＋貨運單）寄到通知信箱 */
function wbMailBatch(p) {
  var bh = mustSheet_(SHEET.BATCHES);
  var rows = bh.getLastRow() > 1 ? bh.getRange(2, 1, bh.getLastRow() - 1, 7).getValues() : [];
  var r = null;
  for (var i = rows.length - 1; i >= 0; i--) if (String(rows[i][0]) === String(p.batchId)) { r = rows[i]; break; }
  if (!r) throw new Error('找不到批次 ' + p.batchId);
  var files = [r[5], r[6]].map(wbFileId_).filter(String).map(function (id) { return DriveApp.getFileById(id).getBlob(); });
  if (!files.length) throw new Error('這個批次沒有 PDF 檔');
  notify_('【出貨】' + r[2] + ' ' + r[0] + '：' + r[3] + ' 家店（PDF）',
    '<p>批次 ' + esc_(r[0]) + '（' + esc_(r[4]) + '），附件為出貨單與貨運單 PDF，列印時請選「實際大小／100%」。</p>', files);
  return '已把 ' + r[0] + ' 的 PDF 寄到 ' + notifyTo_();
}

function wbFileId_(url) {
  var m = String(url || '').match(/\/d\/([\w-]{10,})|[?&]id=([\w-]{10,})/);
  return m ? (m[1] || m[2]) : '';
}

function wbProcessLine() {
  return processLine_(true);
}
