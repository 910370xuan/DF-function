/**
 * 追蹤事項：回收、保固／故障、退換貨。
 * 這些訊息不是新訂單，處理時間又不固定（客戶寄回要幾天、會計不在無法馬上轉帳、下次叫貨才補給或折抵），
 * 很容易被後面的訊息蓋過去而忘記。這裡另外記一份清單，處理完才關閉：
 *   - LINE 訊息判斷為回收／保固／退換貨時自動新增（同一段訊息只建一筆）
 *   - 到了提醒日還沒處理，整點信與 16:00 的信會提醒
 *   - 這家店下次叫貨時，訂單標成待確認並列出追蹤事項；在工作台確認出貨時可勾選「這次一起處理」
 */

var TRACK_SHEET = '追蹤事項';
var TRACK_HEADERS = ['追蹤ID', '建立時間', '店家', '類型', '內容', '金額', '處理方式', '狀態', '提醒日', '來源', '原文', '處理紀錄'];
var TC = {}; TRACK_HEADERS.forEach(function (h, i) { TC[h] = i; });
var TRACK_TYPES = ['回收', '保固／故障', '退換貨', '其他'];
var TRACK_METHODS = ['待決定', '轉帳退款', '下次叫貨折抵', '下次叫貨補給', '換新寄出', '其他'];
var TRACK_STATUSES = ['等待寄回', '待處理', '已完成', '取消'];

/** 建立工作表與下拉選單（setup 時呼叫） */
function setupTrackSheet_() {
  var sh = ensureSheet_(TRACK_SHEET, TRACK_HEADERS);
  var n = sh.getMaxRows() - 1;
  var list = function (arr) { return SpreadsheetApp.newDataValidation().requireValueInList(arr, true).setAllowInvalid(true).build(); };
  sh.getRange(2, TC['類型'] + 1, n, 1).setDataValidation(list(TRACK_TYPES));
  sh.getRange(2, TC['處理方式'] + 1, n, 1).setDataValidation(list(TRACK_METHODS));
  sh.getRange(2, TC['狀態'] + 1, n, 1).setDataValidation(list(TRACK_STATUSES));
  sh.getRange(2, TC['提醒日'] + 1, n, 1).setNumberFormat('yyyy-mm-dd');
  sh.getRange(2, TC['金額'] + 1, n, 1).setNumberFormat('#,##0');
  sh.setFrozenRows(1);
  return sh;
}

function trackSheet_() {
  return SpreadsheetApp.getActive().getSheetByName(TRACK_SHEET) || setupTrackSheet_();
}

function trackDateStr_(v) {
  if (isDate_(v)) return fmtDate_(v);
  return Core.normalizeDate(v) || '';
}

/** 全部追蹤事項（含列號） */
function readTracks_() {
  return memo_('tracks', function () {
    var sh = SpreadsheetApp.getActive().getSheetByName(TRACK_SHEET);
    if (!sh || sh.getLastRow() < 2) return [];
    return sh.getRange(2, 1, sh.getLastRow() - 1, TRACK_HEADERS.length).getValues().map(function (r, i) {
      var created = r[TC['建立時間']];
      return {
        row: i + 2, id: String(r[TC['追蹤ID']]), store: String(r[TC['店家']] || '').trim(), type: String(r[TC['類型']] || ''),
        content: String(r[TC['內容']] || ''), amount: r[TC['金額']] === '' ? '' : Number(r[TC['金額']]) || '',
        method: String(r[TC['處理方式']] || '待決定'), status: String(r[TC['狀態']] || '').trim(),
        remind: trackDateStr_(r[TC['提醒日']]), source: String(r[TC['來源']] || ''),
        orig: String(r[TC['原文']] || ''), log: String(r[TC['處理紀錄']] || ''),
        created: isDate_(created) ? fmtDate_(created) : String(created || '').slice(0, 10)
      };
    }).filter(function (t) { return t.id; });
  });
}

function trackDays_(status, cfg) {
  var key = status === '等待寄回' ? '寄回提醒天數' : '追蹤提醒天數';
  var n = Number(cfg[key]);
  return n >= 0 && cfg[key] !== '' ? n : (status === '等待寄回' ? 7 : 2);
}

/**
 * 新增一筆追蹤事項。source 相同（同一段 LINE 訊息）就不重複建立，回傳既有那筆。
 * o = { store, type, content, amount, method, status, source, orig, log }
 */
function addTrack_(o) {
  var sh = trackSheet_();
  if (o.source) {
    var dup = readTracks_().filter(function (t) { return t.source === o.source; })[0];
    if (dup) return dup;
  }
  var cfg = readConfig_();
  var status = TRACK_STATUSES.indexOf(o.status) >= 0 ? o.status : '待處理';
  var remind = o.remind || Core.addDays(fmtDate_(new Date()), trackDays_(status, cfg));
  var id = 'T' + Utilities.getUuid().slice(0, 7);
  var row = [id, new Date(), o.store || '', o.type || '其他', o.content || '', o.amount || '', o.method || '待決定', status,
    remind.replace(/-/g, '/'), o.source || '', String(o.orig || '').slice(0, 300), o.log || ''];
  sh.getRange(sh.getLastRow() + 1, 1, 1, TRACK_HEADERS.length).setValues([row]);
  memoClear_('tracks');
  return { id: id, store: o.store, type: o.type, content: o.content, status: status, remind: remind };
}

/** LINE 訊息：回收／保固／退換貨自動建立追蹤事項 */
function trackFromLine_(text, store, items, source) {
  var f = Core.classifyFollowUp(text);
  if (!f) return null;
  var content = (items || []).filter(function (it) { return it.product || it.qty; })
    .map(function (it) { return (it.product || '品項未定') + (it.qty ? ' × ' + it.qty : ''); }).join('、');
  try {
    return addTrack_({
      store: store, type: f.type, status: f.status, method: '待決定', source: source, orig: text,
      content: content || String(text).replace(/\s+/g, ' ').slice(0, 40),
      log: Utilities.formatDate(new Date(), TZ, 'MM/dd HH:mm') + ' 由 LINE 訊息自動建立'
    });
  } catch (e) {
    console.error('建立追蹤事項失敗', e);
    dayNote_('⚠ 追蹤事項建立失敗（' + esc_(store || '') + '「' + esc_(String(text).slice(0, 40)) + '」）：' + esc_(e && e.message || e) + '，請手動新增');
    return null;
  }
}

/** 這家店下次叫貨要一起處理的事項（給訂單的待確認原因用） */
function trackReasonFor_(store) {
  var open = Core.openTracksFor(readTracks_(), store);
  if (!open.length) return '';
  var next = open.filter(function (t) { return Core.isNextOrderMethod(t.method); });
  var list = (next.length ? next : open).map(function (t) { return t.type + '：' + t.content + (t.method !== '待決定' ? '（' + t.method + (t.amount ? ' ' + t.amount + ' 元' : '') + '）' : ''); });
  return next.length
    ? '這家店有要在這次叫貨一起處理的追蹤事項：' + list.join('；') + '，確認出貨時請勾選「這次一起處理」'
    : '';
}

/* ───────────── 工作台 ───────────── */

function wbTracks_(today) {
  return readTracks_().filter(function (t) { return Core.isTrackOpen(t.status); }).map(function (t) {
    return {
      id: t.id, store: t.store, type: t.type, content: t.content, amount: t.amount, method: t.method, status: t.status,
      remind: t.remind, created: t.created, orig: t.orig, log: t.log, due: Core.isTrackDue(t, today),
      age: t.created ? Math.max(0, Math.round((new Date(today) - new Date(t.created)) / 86400000)) : 0
    };
  }).sort(function (a, b) { return (b.due - a.due) || (a.created < b.created ? -1 : 1); });
}

function wbTrackRow_(sh, id) {
  var t = readTracks_().filter(function (x) { return x.id === id; })[0];
  if (!t) throw new Error('找不到這筆追蹤事項（可能已被刪除），請按「重新整理」');
  return t;
}

function trackLog_(t, text) {
  return (t.log ? t.log + '\n' : '') + Utilities.formatDate(new Date(), TZ, 'MM/dd HH:mm') + ' ' + text;
}

function checkTrackFields_(p) {
  if (p.type && TRACK_TYPES.indexOf(p.type) < 0) throw new Error('類型不正確');
  if (p.method && TRACK_METHODS.indexOf(p.method) < 0) throw new Error('處理方式不正確');
  if (p.remind && !/^\d{4}-\d{2}-\d{2}$/.test(p.remind)) throw new Error('提醒日格式不正確');
  if (p.amount !== '' && p.amount != null && !(Number(p.amount) >= 0)) throw new Error('金額要是數字');
}

/** 新增：p = { store, type, content, amount, method, status, remind } */
function wbAddTrack(p) {
  if (!p.store) throw new Error('請填店家');
  if (!p.content) throw new Error('請填內容（例如：GPB-2000 × 2 故障，寄回檢測）');
  checkTrackFields_(p);
  var lock = wbLock_();
  try {
    var t = addTrack_({ store: p.store, type: p.type, content: p.content, amount: p.amount === '' ? '' : Number(p.amount), method: p.method,
      status: p.status, remind: p.remind, log: Utilities.formatDate(new Date(), TZ, 'MM/dd HH:mm') + ' 工作台新增' });
    return '已新增追蹤：' + t.store + '｜' + t.content;
  } finally { lock.releaseLock(); }
}

/** 儲存修改：p = { id, type, content, amount, method, remind } */
function wbSaveTrack(p) {
  checkTrackFields_(p);
  var sh = trackSheet_();
  var lock = wbLock_();
  try {
    var t = wbTrackRow_(sh, p.id);
    if (!Core.isTrackOpen(t.status)) throw new Error('這筆已被處理（' + t.status + '），請按「重新整理」');
    var r = t.row;
    sh.getRange(r, TC['類型'] + 1, 1, 4).setValues([[p.type || t.type, p.content || t.content, p.amount === '' || p.amount == null ? '' : Number(p.amount), p.method || t.method]]);
    if (p.remind) sh.getRange(r, TC['提醒日'] + 1).setValue(p.remind.replace(/-/g, '/'));
    sh.getRange(r, TC['處理紀錄'] + 1).setValue(trackLog_(t, '修改：' + (p.method || t.method) + (p.amount ? ' ' + p.amount + ' 元' : '')));
    memoClear_('tracks');
  } finally { lock.releaseLock(); }
  return '已儲存';
}

/** 狀態變更：p = { id, action:'received'|'done'|'cancel', note } */
function wbTrackStatus(p) {
  var sh = trackSheet_();
  var cfg = readConfig_();
  var lock = wbLock_();
  try {
    var t = wbTrackRow_(sh, p.id);
    if (!Core.isTrackOpen(t.status)) throw new Error('這筆已被處理（' + t.status + '），請按「重新整理」');
    var r = t.row, msg;
    if (p.action === 'received') {
      sh.getRange(r, TC['狀態'] + 1).setValue('待處理');
      sh.getRange(r, TC['提醒日'] + 1).setValue(Core.addDays(fmtDate_(new Date()), trackDays_('待處理', cfg)).replace(/-/g, '/'));
      sh.getRange(r, TC['處理紀錄'] + 1).setValue(trackLog_(t, '已收到寄回' + (p.note ? '：' + p.note : '')));
      msg = '已標記收到寄回，接著處理' + (t.method !== '待決定' ? '「' + t.method + '」' : '轉帳、折抵或補給');
    } else if (p.action === 'done' || p.action === 'cancel') {
      var st = p.action === 'done' ? '已完成' : '取消';
      sh.getRange(r, TC['狀態'] + 1).setValue(st);
      sh.getRange(r, TC['處理紀錄'] + 1).setValue(trackLog_(t, st + (p.note ? '：' + p.note : '')));
      msg = '已' + (st === '取消' ? '取消' : '完成') + '：' + t.store + '｜' + t.content;
    } else throw new Error('不支援的動作');
    memoClear_('tracks');
    return msg;
  } finally { lock.releaseLock(); }
}

/** 復原（改回原本的狀態）：p = { id, status } */
function wbTrackUndo(p) {
  if (!Core.isTrackOpen(p.status)) throw new Error('狀態不正確');
  var sh = trackSheet_();
  var lock = wbLock_();
  try {
    var t = wbTrackRow_(sh, p.id);
    sh.getRange(t.row, TC['狀態'] + 1).setValue(p.status);
    sh.getRange(t.row, TC['處理紀錄'] + 1).setValue(trackLog_(t, '復原為「' + p.status + '」'));
    memoClear_('tracks');
  } finally { lock.releaseLock(); }
  return '已復原';
}

/**
 * 確認出貨時一起處理（在 wbConfirmOrder 的鎖裡呼叫）：
 * 補給 → 寫進訂單附註（出貨單上看得到）；折抵且有金額 → 加到折讓金額；追蹤事項改為已完成
 */
function applyTracksToOrder_(ids, sh, firstRow, store, ship) {
  if (!ids || !ids.length) return '';
  var tsh = trackSheet_();
  var all = readTracks_();
  var notes = [], discount = 0, done = [];
  ids.forEach(function (id) {
    var t = all.filter(function (x) { return x.id === id; })[0];
    if (!t || !Core.isTrackOpen(t.status)) return;
    if (t.method === '下次叫貨折抵' && Number(t.amount) > 0) { discount += Number(t.amount); notes.push(t.type + '折抵' + t.amount); }
    else notes.push((t.method === '下次叫貨補給' ? '補給：' : t.type + '：') + t.content);
    tsh.getRange(t.row, TC['狀態'] + 1).setValue('已完成');
    tsh.getRange(t.row, TC['處理紀錄'] + 1).setValue(trackLog_(t, '併入 ' + ship + ' ' + store + ' 的出貨'));
    done.push(t.content);
  });
  if (!done.length) return '';
  var noteCell = sh.getRange(firstRow, COL['附註'] + 1);
  var old = String(noteCell.getValue() || '');
  noteCell.setValue((old ? old + '/' : '') + notes.join('/'));
  if (discount) {
    var dCell = sh.getRange(firstRow, COL['折讓金額'] + 1);
    dCell.setValue((Number(dCell.getValue()) || 0) + discount);
  }
  memoClear_('tracks');
  return '；一起處理 ' + done.length + ' 筆追蹤事項' + (discount ? '（折讓 ' + discount + ' 元）' : '');
}

/* ───────────── 信件 ───────────── */

function trackTable_(list, today) {
  return '<table border="1" cellpadding="4" style="border-collapse:collapse"><tr><th>店家</th><th>類型</th><th>內容</th><th>處理方式</th><th>狀態</th><th>建立</th></tr>' +
    list.map(function (t) {
      var late = Core.isTrackDue(t, today);
      return '<tr><td>' + esc_(t.store || '（未綁定）') + '</td><td>' + esc_(t.type) + '</td><td>' + esc_(t.content) + '</td><td>' + esc_(t.method + (t.amount ? ' ' + t.amount + ' 元' : '')) +
        '</td><td>' + (late ? '<b style="color:#b3362b">' + esc_(t.status) + '（已到提醒日）</b>' : esc_(t.status)) + '</td><td>' + esc_(String(t.created).slice(5).replace('-', '/')) + '</td></tr>';
    }).join('') + '</table>';
}

/** 整點信用：新增的、到了提醒日還沒提醒過的 */
function trackMailItems_(st, today) {
  st.track = st.track || {}; st.trackDue = st.trackDue || {};
  var open = readTracks_().filter(function (t) { return Core.isTrackOpen(t.status); });
  return {
    fresh: open.filter(function (t) { return t.created === today && !st.track[t.id]; }),
    due: open.filter(function (t) { return Core.isTrackDue(t, today) && !st.trackDue[t.id] && !(t.created === today && !st.track[t.id]); })
  };
}
