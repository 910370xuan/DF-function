/**
 * 第二階段：LINE 訊息 → 訂單
 * Cloudflare Worker 驗證簽章後轉送到這裡（doPost），每 5 分鐘由 tick 合併、解析、寫入。
 * 系統不會傳任何訊息給客戶。
 */

var LINE_SHEET = { LOG: '訊息紀錄', BIND: 'LINE帳號對照', TRIAL: 'LINE試跑', RECYCLE: '回收紀錄' };
var RECYCLE_HEADERS = ['收到時間', '店家', '型號', '數量', '原文', '來源', '狀態', '備註'];
var LOG_HEADERS = ['收到時間', '事件ID', '對話ID（個人或群組）', '類型', '內容', '訊息ID', '狀態', '段落ID', '判斷', '發話者ID', '發話者名稱', '引用訊息ID'];
var BIND_HEADERS = ['LINE對話ID（個人或群組）', 'LINE名稱', '店家', '第一次出現', '備註', '系統建議店家', '非經銷（勾選＝不處理）', '最近訊息', '確認店家（勾選後訂單進出貨清單）'];
var BIND_OK = 9; // 「確認店家」欄（第 I 欄）
var PARKED = '等待確認店家';
var LOG_COL = {}; LOG_HEADERS.forEach(function (h, i) { LOG_COL[h] = i; });
LOG_COL['LINE使用者ID'] = LOG_COL['對話ID（個人或群組）']; // 舊名稱相容

/* ───────────── 接收 ───────────── */

function doPost(e) {
  var data;
  try { data = JSON.parse(e.postData.contents); } catch (err) { return text_('bad request'); }
  var secret = PropertiesService.getScriptProperties().getProperty('FORWARD_SECRET');
  if (!secret || data.secret !== secret) return text_('forbidden');
  var body;
  try { body = JSON.parse(data.body); } catch (err) { return text_('bad body'); }
  storeEvents_(body.events || []);
  return text_('ok');
}

function doGet() { return text_('華暉出貨自動化：運作中'); }

function text_(s) { return ContentService.createTextOutput(s); }

function storeEvents_(events) {
  var cache = CacheService.getScriptCache();
  var log = ensureSheet_(LINE_SHEET.LOG, LOG_HEADERS);
  var staff = null;
  events.forEach(function (ev) {
    var src = ev.source || {};
    if (ev.type !== 'message' || ['user', 'group', 'room'].indexOf(src.type) < 0) return;
    var id = ev.webhookEventId || (ev.message && ev.message.id);
    if (cache.get('ev:' + id)) return; // LINE 重送的同一事件
    cache.put('ev:' + id, '1', 21600);
    var m = ev.message;
    var content = m.type === 'text' ? m.text : m.type === 'file' ? '[檔案] ' + (m.fileName || '') : ({ image: '[圖片]', sticker: '[貼圖]', video: '[影片]', audio: '[語音]', file: '[檔案]', location: '[位置]' }[m.type] || '[' + m.type + ']');
    var chat = src.groupId || src.roomId || src.userId;
    var sender = src.userId || '';
    var senderName = '', status = '未處理';
    if (src.type !== 'user') {
      // 群組：記下是誰說的；公司同事在群組講的話不當成訂單
      senderName = sender ? lineMemberName_(src, sender) : '';
      staff = staff || splitList_(readConfig_()['本公司人員']);
      if (senderName && staff.some(function (n) { return senderName.indexOf(n) >= 0; })) status = '本公司';
    }
    // 客戶用 LINE「回覆」引用之前的訊息（例如自己傳過的圖片）：記下被引用的訊息 ID
    log.appendRow([new Date(ev.timestamp), id, chat, m.type, content, m.id, status, '', status === '本公司' ? '本公司人員' : '', sender, senderName, m.quotedMessageId || '']);
    // 帳號對照不在這裡建立：等訊息被判斷為訂單／回收才建，閒聊、一般消費者不會進對照表
  });
}

/**
 * 個人帳號、群組各一列；同一個對話可以有多列＝綁多家店
 * 只在訊息看起來是訂單或回收時才建立（經銷店家才需要對照）
 */
function ensureBinding_(chatId, text) {
  var sh = ensureSheet_(LINE_SHEET.BIND, BIND_HEADERS);
  if (sh.getLastRow() > 1) {
    var rows = sh.getRange(2, 1, sh.getLastRow() - 1, 6).getValues();
    var mine = [];
    rows.forEach(function (r, i) { if (r[0] === chatId) mine.push(i); });
    if (mine.length) {
      mine.forEach(function (i) {
        if (text) sh.getRange(i + 2, 8).setValue(String(text).slice(0, 120));
        // 之前沒取得名稱：再試一次
        if (!String(rows[i][1]).trim() || /^（無法取得/.test(String(rows[i][1]))) sh.getRange(i + 2, 2).setValue(chatDisplayName_(chatId));
      });
      // 還沒綁定、也還沒有建議：用新訊息再試一次
      var i0 = mine[0];
      if (mine.length === 1 && !String(rows[i0][2]).trim() && !String(rows[i0][5]).trim() && text) {
        var nm = /^（無法取得/.test(String(rows[i0][1])) ? '' : rows[i0][1];
        var sug = guessStore_(nm, text);
        if (sug) sh.getRange(i0 + 2, 6).setValue(sug);
        var one = guessStoreName_(nm, text);
        if (one) sh.getRange(i0 + 2, 3).setValue(one);
      }
      return;
    }
  }
  var name = chatDisplayName_(chatId);
  var nm2 = /^（無法取得/.test(name) ? '' : name;
  // 店家欄先填系統建議（只對到一家時），人工核對後勾「確認店家」
  sh.appendRow([chatId, name, guessStoreName_(nm2, text), new Date(), '', guessStore_(nm2, text), false, String(text || '').slice(0, 120), false]);
  sh.getRange(sh.getLastRow(), 7).insertCheckboxes();
  sh.getRange(sh.getLastRow(), BIND_OK).insertCheckboxes();
}

/**
 * 系統建議店家：先用 LINE 名稱比對廠商清冊「負責人」，再用店名或地址；一律由人工在「店家」欄確認
 */
function guessStore_(lineName, text) {
  var vendors = readVendorInfo_();
  var name = String(lineName || '').replace(/^群組：/, '');
  var hay = [name, text || ''].join(' ');
  var byContact = Parser.matchContact(name, vendors);
  if (byContact.length === 1) return byContact[0] + '（負責人相符）';
  if (byContact.length > 1) {
    // 負責人有多家店：用訊息裡的店名／地址縮小範圍
    var pick = Parser.matchStore(hay, vendors, byContact);
    return pick ? pick + '（負責人＋店名／地址相符）' : '負責人相符多家：' + byContact.slice(0, 4).join('、') + '，請選擇';
  }
  return Parser.matchStore(hay, vendors) || '';
}

/**
 * 本公司人員（業務）用個人 LINE 代訂：帳號對照還沒有這個人時，用 LINE 名稱比對「本公司人員」
 * 是的話建立對照列（之後每則訊息各自判斷店家）
 */
function addStaffChats_(data, agents) {
  var staff = splitList_(readConfig_()['本公司人員']);
  if (!staff.length) return;
  var bound = readBindings_(), checked = {};
  var cache = CacheService.getScriptCache();
  data.forEach(function (r) {
    var chat = String(r[LOG_COL['對話ID（個人或群組）']] || '');
    if (r[LOG_COL['狀態']] !== '未處理' || !/^U/.test(chat) || agents[chat] || checked[chat]) return;
    checked[chat] = true;
    if (bound[chat]) return; // 已綁店家的一般客戶
    var name = cache.get('prof:' + chat);
    if (name === null) { name = lineProfileName_(chat) || ''; cache.put('prof:' + chat, name, 21600); }
    if (name && staff.some(function (n) { return n && name.indexOf(n) >= 0; })) {
      ensureBinding_(chat, '');
      agents[chat] = true;
    }
  });
}

/** 勾「非經銷」：這個帳號的新客戶草稿不需要建檔 */
function closeDraftAsNonDealer_(chatId) {
  var draft = SpreadsheetApp.getActive().getSheetByName(NEW_SHEET);
  if (!chatId || !draft || draft.getLastRow() < 2) return;
  draft.getRange(2, 1, draft.getLastRow() - 1, NEW_HEADERS.length).getValues().forEach(function (r, i) {
    if (r[NC['LINE對話ID']] === chatId && String(r[NC['狀態']]).indexOf('已建檔') !== 0) {
      draft.getRange(i + 2, NC['狀態'] + 1).setValue('非經銷，不需建檔');
    }
  });
}

/** 只對到一家時回傳店名（預先填入店家欄），否則空白 */
function guessStoreName_(lineName, text) {
  var vendors = readVendorInfo_();
  var name = String(lineName || '').replace(/^群組：/, '');
  var hay = [name, text || ''].join(' ');
  var byContact = Parser.matchContact(name, vendors);
  if (byContact.length === 1) return byContact[0];
  if (byContact.length > 1) return Parser.matchStore(hay, vendors, byContact) || '';
  return Parser.matchStore(hay, vendors) || '';
}

/**
 * 勾「確認店家」：綁定生效，等待中的訊息重新處理，訂單進出貨清單（試跑模式則進 LINE試跑）
 */
function confirmBinding_(sh, row) {
  var r = sh.getRange(row, 1, 1, BIND_OK).getValues()[0];
  var store = String(r[2]).trim();
  if (!store) {
    sh.getRange(row, BIND_OK).setValue(false);
    sh.getRange(row, 5).setValue('請先在「店家」欄選擇店家，再勾確認');
    return;
  }
  sh.getRange(row, 5).setValue('已確認 ' + Utilities.formatDate(new Date(), TZ, 'MM/dd HH:mm'));
  applyBinding_(r[0], store);
  releaseParked_(r[0]);
}

/** 把等待確認店家的訊息改回「未處理」並立即處理 */
function releaseParked_(chatId, noProcess) {
  var log = SpreadsheetApp.getActive().getSheetByName(LINE_SHEET.LOG);
  if (!log || log.getLastRow() < 2) return 0;
  var data = log.getRange(2, 1, log.getLastRow() - 1, LOG_HEADERS.length).getValues();
  var n = 0;
  data.forEach(function (r, i) {
    if (r[LOG_COL['對話ID（個人或群組）']] === chatId && r[LOG_COL['狀態']] === PARKED) {
      log.getRange(i + 2, LOG_COL['狀態'] + 1, 1, 3).setValues([['未處理', '', '']]);
      n++;
    }
  });
  if (n && !noProcess) processLine_(true);
  return n;
}

/** 舊版對照表沒有「確認店家」欄：已選店家的列視為已確認 */
function migrateBindConfirm_(sh) {
  if (String(sh.getRange(1, BIND_OK).getValue()).trim()) return;
  sh.getRange(1, 1, 1, BIND_HEADERS.length).setValues([BIND_HEADERS]).setFontWeight('bold');
  if (sh.getLastRow() < 2) return;
  var n = sh.getLastRow() - 1;
  var st = sh.getRange(2, 3, n, 1).getValues();
  sh.getRange(2, BIND_OK, n, 1).insertCheckboxes().setValues(st.map(function (r) { return [!!String(r[0]).trim()]; }));
}

/** 勾了「非經銷」的對話：訊息一律不處理 */
function readIgnoredChats_() {
  var sh = SpreadsheetApp.getActive().getSheetByName(LINE_SHEET.BIND);
  var out = {};
  if (!sh || sh.getLastRow() < 2 || sh.getLastColumn() < 7) return out;
  sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues().forEach(function (r) {
    if (r[0] && r[6] === true && !String(r[2]).trim()) out[r[0]] = true;
  });
  return out;
}

/**
 * 整理 LINE帳號對照：刪掉「沒綁店家、沒勾非經銷、也沒有任何訂單或新客戶草稿」的列
 * 只動這張對照表，不會碰主檔與訂單
 */
function menuTidyBindings() {
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(LINE_SHEET.BIND);
  if (!sh || sh.getLastRow() < 2) { showResult_({ message: '對照表沒有資料' }); return; }
  var used = {};
  [SHEET.ORDERS, LINE_SHEET.TRIAL].forEach(function (name) {
    var o = ss.getSheetByName(name);
    if (!o || o.getLastRow() < 2) return;
    o.getRange(2, COL['來源'] + 1, o.getLastRow() - 1, 1).getValues().forEach(function (r) {
      var m = String(r[0]).match(/^LINE\|([^|]+)/);
      if (m) used[m[1]] = true;
    });
  });
  var draft = ss.getSheetByName(NEW_SHEET);
  if (draft && draft.getLastRow() > 1) {
    draft.getRange(2, NC['LINE對話ID'] + 1, draft.getLastRow() - 1, 1).getValues().forEach(function (r) { if (r[0]) used[r[0]] = true; });
  }
  var cols = Math.max(6, Math.min(7, sh.getLastColumn()));
  var rows = sh.getRange(2, 1, sh.getLastRow() - 1, cols).getValues();
  var removed = [];
  for (var i = rows.length - 1; i >= 0; i--) {
    var r = rows[i];
    if (String(r[2]).trim() || r[6] === true || /業務|代訂/.test(String(r[4])) || used[r[0]]) continue;
    removed.push(r[1] || r[0]);
    sh.deleteRow(i + 2);
  }
  var fixed = refreshBindingNames_();
  showResult_({ message: (removed.length ? '已移除 ' + removed.length + ' 個沒有訂單的 LINE 帳號：\n' + removed.reverse().join('、') : '沒有需要移除的列') +
    (fixed ? '\n已補上 ' + fixed + ' 列的 LINE 名稱／最近訊息' : '') });
}

/** 補上空白或取得失敗的 LINE 名稱，與「最近訊息」 */
function refreshBindingNames_() {
  var sh = SpreadsheetApp.getActive().getSheetByName(LINE_SHEET.BIND);
  if (!sh || sh.getLastRow() < 2) return 0;
  if (String(sh.getRange(1, 8).getValue()) !== '最近訊息') sh.getRange(1, 1, 1, BIND_HEADERS.length).setValues([BIND_HEADERS]).setFontWeight('bold');
  var latest = {};
  var log = SpreadsheetApp.getActive().getSheetByName(LINE_SHEET.LOG);
  if (log && log.getLastRow() > 1) {
    log.getRange(2, 1, log.getLastRow() - 1, LOG_HEADERS.length).getValues().forEach(function (r) {
      if (r[LOG_COL['類型']] === 'text' && r[LOG_COL['判斷']] !== '本公司人員') latest[r[LOG_COL['對話ID（個人或群組）']]] = String(r[LOG_COL['內容']]).slice(0, 120);
    });
  }
  var rows = sh.getRange(2, 1, sh.getLastRow() - 1, 8).getValues();
  var n = 0;
  rows.forEach(function (r, i) {
    if (!r[0]) return;
    var changed = false;
    if (!String(r[1]).trim() || /^（無法取得/.test(String(r[1]))) {
      var name = chatDisplayName_(r[0]);
      if (name !== r[1]) { sh.getRange(i + 2, 2).setValue(name); changed = true; }
    }
    if (!String(r[7]).trim() && latest[r[0]]) { sh.getRange(i + 2, 8).setValue(latest[r[0]]); changed = true; }
    if (changed) n++;
  });
  return n;
}

/**
 * 對照表顯示用名稱；取不到時寫出原因，方便排除（例如沒設定 token、token 是測試帳號的）
 */
function chatDisplayName_(chatId) {
  var id = String(chatId);
  if (/^R/.test(id)) return '多人聊天';
  var token = PropertiesService.getScriptProperties().getProperty('LINE_TOKEN');
  if (!token) return '（無法取得：未設定 LINE token，請按 華暉出貨→設定金鑰）';
  var url = /^C/.test(id) ? 'https://api.line.me/v2/bot/group/' + encodeURIComponent(id) + '/summary'
    : 'https://api.line.me/v2/bot/profile/' + encodeURIComponent(id);
  var res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true });
  var code = res.getResponseCode();
  if (code === 200) {
    var j = JSON.parse(res.getContentText());
    return /^C/.test(id) ? '群組：' + (j.groupName || '') : (j.displayName || '');
  }
  if (code === 401) return '（無法取得：LINE token 無效，請重新發行正式帳號的 token 並設定金鑰）';
  if (code === 404) return '（無法取得：對方未加官方帳號好友、已封鎖，或 token 不是這個官方帳號的）';
  return '（無法取得：LINE 回應 ' + code + '）';
}

function lineGroupName_(groupId) {
  var token = PropertiesService.getScriptProperties().getProperty('LINE_TOKEN');
  if (!token) return '';
  var res = UrlFetchApp.fetch('https://api.line.me/v2/bot/group/' + encodeURIComponent(groupId) + '/summary', {
    headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true
  });
  return res.getResponseCode() === 200 ? JSON.parse(res.getContentText()).groupName : '';
}

/** 群組成員名稱（快取 6 小時） */
function lineMemberName_(src, userId) {
  var cache = CacheService.getScriptCache();
  var key = 'mem:' + userId;
  var hit = cache.get(key);
  if (hit) return hit;
  var token = PropertiesService.getScriptProperties().getProperty('LINE_TOKEN');
  if (!token) return '';
  var path = src.type === 'group' ? 'group/' + encodeURIComponent(src.groupId) : 'room/' + encodeURIComponent(src.roomId);
  var res = UrlFetchApp.fetch('https://api.line.me/v2/bot/' + path + '/member/' + encodeURIComponent(userId), {
    headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true
  });
  var name = res.getResponseCode() === 200 ? JSON.parse(res.getContentText()).displayName : '';
  if (name) cache.put(key, name, 21600);
  return name;
}

function lineProfileName_(userId) {
  var token = PropertiesService.getScriptProperties().getProperty('LINE_TOKEN');
  if (!token) return '';
  var res = UrlFetchApp.fetch('https://api.line.me/v2/bot/profile/' + encodeURIComponent(userId), {
    headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true
  });
  return res.getResponseCode() === 200 ? JSON.parse(res.getContentText()).displayName : '';
}

/** 從訊息紀錄找出指定 ID 的訊息（類型、內容） */
function findLoggedMessages_(log, ids) {
  var out = {};
  if (!ids.length || log.getLastRow() < 2) return out;
  log.getRange(2, 1, log.getLastRow() - 1, LOG_HEADERS.length).getValues().forEach(function (r) {
    var id = String(r[LOG_COL['訊息ID']]);
    if (ids.indexOf(id) >= 0) out[id] = { type: r[LOG_COL['類型']], text: String(r[LOG_COL['內容']]) };
  });
  return out;
}

function lineContent_(messageId) {
  var token = PropertiesService.getScriptProperties().getProperty('LINE_TOKEN');
  if (!token) return null;
  var res = UrlFetchApp.fetch('https://api-data.line.me/v2/bot/message/' + encodeURIComponent(messageId) + '/content', {
    headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true
  });
  return res.getResponseCode() === 200 ? res.getBlob() : null;
}

/* ───────────── 合併與解析（tick 每 5 分鐘） ───────────── */

function menuProcessLine() { showResult_({ message: processLine_(true) }); } // 手動執行不等待合併時間

/**
 * 同一時間只允許一個整理在跑：5 分鐘排程、確認店家、工作台、選單可能同時觸發，
 * 沒鎖的話兩邊會讀到同一批「未處理」訊息，各寫一次訂單（重複列）。
 */
function processLine_(force) {
  var lock = LockService.getDocumentLock();
  if (lock && !lock.tryLock(25000)) return '另一個整理正在進行中，稍後會自動處理';
  try { return processLineLocked_(force); }
  finally { if (lock) lock.releaseLock(); }
}

function processLineLocked_(force) {
  var cfg = readConfig_();
  var log = ensureSheet_(LINE_SHEET.LOG, LOG_HEADERS);
  if (log.getLastRow() < 2) return '沒有 LINE 訊息';
  var data = log.getRange(2, 1, log.getLastRow() - 1, LOG_HEADERS.length).getValues();
  var seen = {}, msgs = [];
  var agents = readAgentChats_();
  var ignored = readIgnoredChats_();
  addStaffChats_(data, agents);
  data.forEach(function (r, i) {
    if (r[LOG_COL['狀態']] !== '未處理') return;
    var eid = r[LOG_COL['事件ID']];
    if (seen[eid]) { log.getRange(i + 2, LOG_COL['狀態'] + 1).setValue('重複'); return; }
    seen[eid] = true;
    var chat = r[LOG_COL['對話ID（個人或群組）']], sender = r[LOG_COL['發話者ID']] || '';
    if (ignored[chat]) { log.getRange(i + 2, LOG_COL['狀態'] + 1, 1, 3).setValues([['已處理', '', '非經銷（不處理）']]); return; }
    var isGroup = /^[CR]/.test(String(chat)); // 群組 ID 以 C 開頭、多人聊天以 R 開頭
    msgs.push({
      row: i + 2, ts: new Date(r[LOG_COL['收到時間']]).getTime(),
      // 合併訊息的單位：個人；群組裡依發話者分開；業務代訂帳號每則訊息各自處理（每則可能是不同店家）
      userId: agents[chat] ? chat + '|m' + (i + 2) : isGroup && sender ? chat + '|' + sender : chat,
      chat: chat, type: r[LOG_COL['類型']], text: String(r[LOG_COL['內容']]), messageId: r[LOG_COL['訊息ID']], quoted: String(r[LOG_COL['引用訊息ID']] || '')
    });
  });
  if (!msgs.length) return '沒有待處理的訊息';

  var hm = Utilities.formatDate(new Date(), TZ, 'HH:mm');
  var forceNow = force || (hm >= cfg['強制合併時間'] && hm < cfg['當日截止時間']);
  var segs = Core.readySegments(msgs, Date.now(), (Number(cfg['合併等待分鐘']) || 10) * 60000, forceNow);
  var ctx = {
    cfg: cfg, aliases: readAliases_(), products: unique_(readProducts_()), holidays: readHolidays_(),
    bindings: readBindings_(), vendorInfo: readVendorInfo_(), agents: agents, history: null, today: fmtDate_(new Date())
  };
  var counts = { order: 0, unclear: 0, not_order: 0, recycle: 0, parked: 0, dup: 0 };
  segs.forEach(function (seg) {
    var kind = handleSegment_(seg, ctx, log);
    counts[kind]++;
  });
  return '處理 ' + segs.length + ' 段對話：明確 ' + counts.order + '、待確認 ' + counts.unclear + '、非訂單 ' + counts.not_order + '、回收 ' + counts.recycle + (counts.parked ? '、等待確認店家 ' + counts.parked : '') + (counts.dup ? '、重複略過 ' + counts.dup : '') +
    (msgs.length && !segs.length ? '（客戶可能還在輸入，' + (cfg['合併等待分鐘'] || 10) + ' 分鐘沒有新訊息後才會處理）' : '');
}

function handleSegment_(seg, ctx, log) {
  var cfg = ctx.cfg;
  var first = seg.msgs[0];
  var segId = seg.userId.slice(-6) + '-' + first.ts;
  var text = seg.msgs.filter(function (m) { return m.type === 'text'; }).map(function (m) { return m.text; }).join('\n');
  var images = seg.msgs.filter(function (m) { return m.type === 'image'; });
  var recvDate = fmtDate_(new Date(first.ts));
  var recvHm = Utilities.formatDate(new Date(first.ts), TZ, 'HH:mm');
  var extraReasons = [];
  // PDF 交給 AI 讀；其他檔案、影片、語音系統讀不到，請人工查看
  seg.msgs.forEach(function (m) {
    if (m.type === 'file' && /\.pdf\s*$/i.test(m.text)) images.push({ messageId: m.messageId, kind: 'pdf' });
    else if (m.type === 'file') extraReasons.push('客戶傳了檔案「' + m.text.replace(/^\[檔案\]\s*/, '') + '」，系統讀不到內容，請人工查看');
    else if (m.type === 'video' || m.type === 'audio') extraReasons.push('客戶傳了' + (m.type === 'video' ? '影片' : '語音') + '，系統讀不到內容，請人工查看');
  });
  // 用 LINE「回覆」引用之前的訊息：引用的是客戶自己傳過的圖片／PDF → 一起判讀；文字 → 附上提醒；找不到 → 請人工確認
  var quotedIds = unique_(seg.msgs.map(function (m) { return m.quoted; }).filter(String));
  if (quotedIds.length) {
    var q = findLoggedMessages_(log, quotedIds);
    quotedIds.forEach(function (qid) {
      var hit = q[qid];
      if (!hit) extraReasons.push('客戶引用了一則系統看不到的訊息（可能是客服傳的圖片或很久以前的訊息），請到 LINE 查看');
      else if (hit.type === 'image') images.push({ messageId: qid, quoted: true });
      else if (hit.type === 'file' && /\.pdf\s*$/i.test(hit.text)) images.push({ messageId: qid, kind: 'pdf', quoted: true });
      else extraReasons.push('客戶引用了之前的訊息：「' + String(hit.text).slice(0, 40) + '」，請確認是否與這筆訂單有關');
    });
  }

  var res = Parser.parse(text, { aliases: ctx.aliases, hasImage: images.length > 0 || extraReasons.length > 0, today: recvDate, invoiceCombo: cfg['開發票價格組合'] });
  extraReasons.forEach(function (x) { res.reasons.push(x); });
  if (extraReasons.length && res.kind !== 'recycle') res.kind = 'unclear';
  var mark = function (kindText) {
    seg.msgs.forEach(function (m) {
      log.getRange(m.row, LOG_COL['狀態'] + 1, 1, 3).setValues([['已處理', segId, kindText]]);
    });
  };
  var chat = seg.msgs[0].chat || seg.userId;
  var source = 'LINE|' + seg.userId + '|' + segId;
  var vendorNames = ctx.vendors || (ctx.vendors = readVendorNames_());
  // 廠商清冊改名（例如加上「(午後收貨)」）後仍對得上
  var bound = (ctx.bindings[chat] || []).map(function (b) { return Core.resolveVendor(b, vendorNames) || b; });
  var store = '', storeNote = '';
  var agent = !!(ctx.agents && ctx.agents[chat]);
  if (agent) {
    // 業務代訂：每則訊息從店名或地址判斷是哪一家
    store = Parser.matchStore(text, ctx.vendorInfo);
    if (!store) storeNote = '業務代訂：訊息中找不到廠商清冊上的店名，請選擇店家';
  } else if (bound.length === 1) {
    store = bound[0];
  } else if (bound.length > 1) {
    // 多店帳號／群組：從訊息裡的分店名或地址判斷
    store = Parser.matchStore(text, ctx.vendorInfo, bound);
    if (!store) storeNote = '這個帳號／群組綁了多家店（' + bound.join('、') + '），訊息沒寫是哪一家，請選擇店家';
  }
  var unbound = !agent && !bound.length;
  // 回收／保固／退換貨：不是新訂單，另外記到「追蹤事項」，處理完才關閉（避免被後面的訊息蓋過去而忘記）
  var followStore = function () {
    if (store) return store;
    var m = Parser.matchStore(text, ctx.vendorInfo, bound.length > 1 ? bound : null);
    if (m) return m;
    if (bound.length === 1) return bound[0];
    var nm = bindingName_(chat);
    return nm ? 'LINE：' + nm : '';
  };
  var follow = function (its) { return Core.classifyFollowUp(text) ? trackFromLine_(text, followStore(), its, source) : null; };
  if (res.kind === 'not_order') {
    var fu = follow(res.items);
    mark(fu ? '非訂單（已記追蹤事項：' + fu.type + '）' : '非訂單');
    return 'not_order';
  }
  var park = function () {
    // 還沒確認店家：訊息先保留，人工在「LINE帳號對照」勾「確認店家」後才產生訂單
    ensureBinding_(chat, text);
    var nm = bindingName_(chat);
    nm = /^（無法取得/.test(nm) ? '' : nm;
    if (!guessStore_(nm, text)) draftNewCustomer_(chat, text, res, res.items);
    seg.msgs.forEach(function (m) {
      log.getRange(m.row, LOG_COL['狀態'] + 1, 1, 3).setValues([[PARKED, segId, '等待確認店家']]);
    });
    return 'parked';
  };
  if (res.kind === 'recycle') {
    // 回收不是訂單：寫入主檔當月回收統計（日期、客戶、數量），打勾留給人工
    if (unbound && !Parser.matchStore(text, ctx.vendorInfo)) return park();
    ensureBinding_(chat, text);
    follow(res.items);
    if (!truthy_(cfg['記錄回收'])) { mark('回收（不處理，已記追蹤事項）'); return 'recycle'; }
    var rStore = store || Parser.matchStore(text, ctx.vendorInfo) || (text.split('回收')[0] || '').trim();
    var qty = res.items.reduce(function (a, it) { return a + it.qty; }, 0);
    var p = recvDate.split('-').map(Number);
    try {
      var where = recordRecycle_(new Date(p[0], p[1] - 1, p[2]), rStore, qty);
      mark('回收：已寫入 ' + where);
    } catch (e) {
      mark('回收：寫入失敗');
      dayNote_('⚠ 回收未能寫入主檔：' + esc_(rStore + ' 回收 ' + qty + ' 個：' + (e && e.message || e)) + '，原文「' + esc_(text.slice(0, 60)) + '」，請手動登記到回收統計');
    }
    return 'recycle';
  }
  var items = res.items.slice(), reasons = res.reasons.slice(), notes = res.notes.slice();
  var kind = res.kind;

  // 只說「小電池／幫我出10+1」：先查上一筆訂單，沒有再用累計最常買的型號（都免費）
  // 也處理「備用電池x3 直流x1」這種一部分有型號、一部分沒寫的
  var inferred = false;
  if (res.vague && store) {
    var sug = suggestVague_(store, ctx, { small: res.vague.small, skip: items.map(function (it) { return it.product; }) });
    inferred = !!sug;
    if (sug) {
      items = items.concat([{ product: sug.product, qty: res.vague.qty, pin8: 0 }]);
      // 只有寫「小電池／備用電池／電池」才可能直接判定；「老樣子」「同上次」「10+1」這類模糊說法一律請人工確認
      if (sug.consistent && res.vague.small && truthy_(cfg['歷史一致自動判定']) && items.length === 1) {
        // 一直買同一款：直接判定，附註留下依據
        reasons = reasons.filter(function (x) { return !/^沒寫型號/.test(x); });
        notes.push('型號依' + sug.why);
        if (!reasons.length && kind === 'unclear') kind = 'order';
      } else {
        reasons.push('型號依' + sug.why + '推測：' + sug.product + '，請確認');
      }
    } else if (res.vague.small) {
      // 沒有歷史可查：「小電池／備用電池」先填一般款，避免這個品項整個漏掉
      items = items.concat([{ product: 'GPB-2000', qty: res.vague.qty, pin8: 0 }]);
      inferred = true;
      reasons.push('這家店沒有歷史訂單可參考，「' + res.vague.qty + ' 個小電池」暫填 GPB-2000，請確認型號');
    } else {
      reasons.push('這家店沒有歷史訂單可參考，請確認型號');
    }
  }
  // 還是判斷不了（沒有品項、或有圖片）才交給 Claude
  var aiUsed = false;
  if (kind === 'unclear' && truthy_(cfg['AI判讀']) && (!items.length || images.length || (res.missing && res.missing.length))) { // 有品項沒數量也交給 AI，避免多品項只抓到一項
    aiUsed = true;
    var ai = askClaude_(text, images, ctx, store);
    if (ai.error) {
      reasons.push('AI 判讀失敗：' + ai.error);
    } else if (!ai.is_order && !ai.items.length && !items.some(function (it) { return Number(it.qty) > 0; })) {
      // AI 判斷是詢問／道謝等，規則也沒抓到數量：當成非訂單，不建單、不建帳號對照、不建新客戶草稿（確認郵件仍會列出）
      var fa = follow(items);
      mark('非訂單（AI 判斷' + (ai.concerns.length ? '：' + ai.concerns[0] : '') + '）' + (fa ? '，已記追蹤事項' : ''));
      return 'not_order';
    } else {
      if (ai.items.length) items = mergeItems_(ai.items);
      ai.concerns.forEach(function (c) { reasons.push('AI：' + c); });
      if (ai.notes) notes.push(ai.notes);
      if (!ai.is_order) reasons.push('AI 判斷可能不是訂單');
      reasons.push('品項由 AI 判讀，請核對');
    }
  }
  if (unbound) return park();
  if (storeNote) reasons.push(storeNote);
  else if (!store && !agent) {
    var hint = guessStore_(bindingName_(chat), text);
    reasons.push('LINE 帳號尚未綁定店家，請到「LINE帳號對照」選擇店家' + (hint ? '（系統建議：' + hint + '）' : '（廠商清冊找不到相符店名或地址，可能是新客戶，已建立「新客戶待建檔」草稿）'));
    if (!hint) draftNewCustomer_(chat, text, res, items);
  }

  var ship = Core.inferShipDate(recvDate, recvHm, {
    holidays: ctx.holidays, shipSaturday: truthy_(cfg['週六出貨']), cutoff: cfg['當日截止時間'],
    nearMinutes: Number(cfg['接近截止提醒分鐘'])
  });
  if (res.shipDate) {
    // 客戶指定日期：直接當出貨日；不合理才請客服確認
    var sd = res.shipDate;
    if (sd < recvDate) reasons.push('指定日期 ' + sd + ' 已經過了，請確認出貨日');
    else if (!Core.isShippingDay(sd, ctx.holidays, truthy_(cfg['週六出貨']))) reasons.push('指定日期 ' + sd + ' 不是出貨日，請確認');
    else if (sd === recvDate && ship.date !== recvDate) reasons.push('指定今天出貨，但已過 ' + cfg['當日截止時間'] + ' 截止，請確認');
    ship = { date: sd, nearCutoff: sd === recvDate && ship.nearCutoff };
  }
  if (ship.nearCutoff) reasons.push('接近 ' + cfg['當日截止時間'] + ' 截止，請確認今天是否來得及出貨');

  var trial = truthy_(cfg['試跑模式']);
  var target = ensureSheet_(trial ? LINE_SHEET.TRIAL : SHEET.ORDERS, ORDER_HEADERS);
  // 同一段訊息整理過了（例如確認店家時又整理一次）：保留最新的判讀
  if (dropDuplicateRows_(target, 'LINE|' + seg.userId + '|' + segId).keepOld) { mark('重複（已有訂單，略過）'); return 'dup'; }
  var recvAt = new Date(first.ts);
  var stamp = Utilities.formatDate(recvAt, TZ, 'MM/dd HH:mm');

  // 改單／追加／取消：比對同一個 LINE 帳號還沒出貨的訂單
  var prev = findOpenOrders_(target, agent ? chat : seg.userId, segId, recvDate, store);
  var mod = res.modification;
  var implicit = false;
  if (!mod && prev.pending.length && items.length) {
    if (kind === 'order' && !aiUsed && !inferred && !reasons.length) {
      implicit = true; // 沒寫「改成」「再加」，但同一客戶已有未出貨的單
      var oldProducts = prev.pending.map(function (p) { return p.product; });
      mod = items.some(function (it) { return oldProducts.indexOf(it.product) >= 0; }) ? 'replace' : 'add';
    } else {
      // 這筆本身不明確（例如寄回、詢問、AI 判讀）：不自動取消舊單，只提醒
      reasons.push('這個客戶還有未出貨的訂單（舊單未更動），請確認這筆是追加、改單或不是訂單');
    }
  }
  if (mod === 'cancel') {
    if (prev.pending.length) {
      prev.pending.forEach(function (p) {
        target.getRange(p.row, COL['狀態'] + 1).setValue('待確認');
        target.getRange(p.row, COL['系統訊息'] + 1).setValue('⚠ 客戶 ' + stamp + ' 要求取消，確認後請把狀態改成「取消」\n' + p.sys);
      });
      mark('取消要求');
      return 'unclear';
    }
    reasons.push('客戶要求取消，但找不到未產單的訂單' + (prev.printed.length ? '（可能已產單：' + prev.printed[0].batch + '）' : '') + '，請確認');
  } else if (mod === 'replace') {
    if (prev.pending.length) {
      prev.pending.forEach(function (p) {
        target.getRange(p.row, COL['狀態'] + 1).setValue('取消');
        target.getRange(p.row, COL['系統訊息'] + 1).setValue('（已被 ' + stamp + ' 的改單取代）\n' + p.sys);
      });
      reasons.push((implicit ? '同一客戶又傳了訂單，判斷為改單' : '改單') + '：已依最新訊息更新、舊單已取消，請確認');
    } else if (prev.printed.length) {
      reasons.push('改單：原訂單已產單（批次 ' + prev.printed[0].batch + '），需重印出貨單，請確認');
    } else {
      reasons.push('改單：找不到原訂單，已當成新訂單，請確認');
    }
  } else if (mod === 'add') {
    reasons.push((implicit ? '同一客戶又傳了訂單，判斷為追加' : '追加訂單') + '，原訂單保留，請確認');
  }

  // 售後訊息也夾著品項：一樣記追蹤事項；這家店有「下次叫貨折抵／補給」的追蹤事項：提醒這次一起處理
  var ft = follow(items);
  if (ft) reasons.push('已記到「追蹤事項」（' + ft.type + '）；如果這則只是寄回或售後、不是新訂單，請按「不是訂單」');
  if (store) { var tr = trackReasonFor_(store); if (tr) reasons.push(tr); }

  var unclear = kind === 'unclear' || reasons.length > 0;
  var status = unclear ? '待確認' : (trial ? '建議' : '待出貨');
  var sys = (reasons.length ? '⚠ ' + unique_(reasons).join('；') + '\n' : '') + '原文：' + text.slice(0, 300) +
    (images.length ? '\n（含 ' + images.length + ' 張圖片）' : '');
  var shipText = ship.date.replace(/-/g, '/');
  var lines = items.length ? items : [{ product: '', qty: '', pin8: 0 }];
  var rows = lines.map(function (it) {
    return [Utilities.getUuid().slice(0, 8), recvAt, shipText, store, it.product, it.qty, it.pin8 || '', unique_(notes).join('/'),
      status, '', '', source, sys, '', '', trial ? '' : false, res.priceCombo || ''];
  });
  target.getRange(target.getLastRow() + 1, 1, rows.length, ORDER_HEADERS.length).setValues(rows);
  mark(unclear ? '待確認' : '明確訂單');
  return unclear ? 'unclear' : 'order';
}

/**
 * 同一段訊息（來源相同）已經寫過訂單：
 * 舊列還沒人處理（建議／待確認）→ 刪掉，改寫最新判讀；舊列已確認、暫緩或已產單 → 保留舊的，不再新增
 */
function dropDuplicateRows_(sh, source) {
  var n = sh.getLastRow() - 1;
  if (n < 1) return { keepOld: false, removed: 0 };
  var vals = sh.getRange(2, 1, n, ORDER_HEADERS.length).getValues();
  var del = [], keep = false;
  vals.forEach(function (r, i) {
    if (String(r[COL['來源']]) !== source) return;
    var st = String(r[COL['狀態']]).trim();
    if (st === '建議' || st === '待確認') del.push(i + 2);
    else if (st !== '取消') keep = true;
  });
  if (keep) return { keepOld: true, removed: 0 };
  for (var k = del.length - 1; k >= 0; k--) sh.deleteRow(del[k]);
  return { keepOld: false, removed: del.length };
}

/**
 * 清除已經產生的重複列（維護選單）：同一段訊息、同型號同數量出現多次時只留一筆
 * 有人處理過的（待出貨、暫緩、已產單…）優先保留，否則留最新的；只刪「建議／待確認」的列，取消的列不動
 */
function menuDedupeOrders() {
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('清除重複的 LINE 訂單', '同一則 LINE 訊息被整理成多筆相同的訂單時，只保留一筆（優先保留已確認的，否則保留最新的）。\n只會刪除狀態為「建議」或「待確認」的重複列。要繼續嗎？', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  var lines = [];
  [SHEET.ORDERS, LINE_SHEET.TRIAL].forEach(function (name) {
    var sh = SpreadsheetApp.getActive().getSheetByName(name);
    if (!sh) return;
    var n = dedupeSheet_(sh);
    if (n) lines.push(name + '：刪除 ' + n + ' 列');
  });
  showResult_({ message: lines.length ? lines.join('\n') : '沒有重複的訂單' });
}

function dedupeSheet_(sh) {
  var n = sh.getLastRow() - 1;
  if (n < 1) return 0;
  var vals = sh.getRange(2, 1, n, ORDER_HEADERS.length).getValues();
  var groups = {};
  vals.forEach(function (r, i) {
    var src = String(r[COL['來源']]);
    var st = String(r[COL['狀態']]).trim();
    if (src.indexOf('LINE|') !== 0 || st === '取消') return;
    var key = src + '|' + r[COL['型號']] + '|' + r[COL['數量']] + '|' + r[COL['8pin數']];
    (groups[key] = groups[key] || []).push({ row: i + 2, pending: st === '建議' || st === '待確認' });
  });
  var del = [];
  Object.keys(groups).forEach(function (k) {
    var g = groups[k];
    if (g.length < 2) return;
    var handled = g.filter(function (x) { return !x.pending; });
    var keepRow = handled.length ? handled[handled.length - 1].row : g[g.length - 1].row;
    g.forEach(function (x) { if (x.pending && x.row !== keepRow) del.push(x.row); });
  });
  del.sort(function (a, b) { return b - a; }).forEach(function (r) { sh.deleteRow(r); });
  return del.length;
}

/**
 * 誤關「試跑模式」時：把某天收到的 LINE 訂單從出貨清單移回 LINE試跑，並重新打開試跑模式
 * 還沒產單的列：搬走（出貨清單刪除）；已產單／已手打的列：複製一份到 LINE試跑做紀錄，出貨清單保留不動
 */
function menuMoveToTrial() {
  var ui = SpreadsheetApp.getUi();
  var today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  var ans = ui.prompt('移回 LINE試跑', '要移回哪一天收到的 LINE 訂單？\n直接按「確定」＝今天（' + today + '），或輸入日期，例如 12/14', ui.ButtonSet.OK_CANCEL);
  if (ans.getSelectedButton() !== ui.Button.OK) return;
  var day = parseDayInput_(ans.getResponseText(), today);
  if (!day) { ui.alert('看不懂這個日期，請輸入像 12/14 或 2026-12-14 的格式'); return; }
  var res = moveLineOrdersToTrial_(day);
  if (!res.total) { ui.alert(day + ' 在出貨清單沒有 LINE 訂單，不用移動。'); return; }
  if (ui.alert('移回 LINE試跑', day + ' 收到的 LINE 訂單共 ' + res.total + ' 列：\n' +
    '・還沒產單 ' + res.move + ' 列：移到 LINE試跑，從出貨清單刪除\n' +
    (res.keep ? '・已產單或已手打 ' + res.keep + ' 列：複製一份到 LINE試跑，出貨清單保留（單已經印過）\n' : '') +
    '完成後會重新勾選「試跑模式」。要繼續嗎？', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { ui.alert('系統正在整理訊息，請稍後再試'); return; }
  try {
    res = moveLineOrdersToTrial_(day, true);
    setConfig_('試跑模式', true);
  } finally { lock.releaseLock(); }
  ui.alert('完成：移回 ' + res.move + ' 列' + (res.keep ? '、複製 ' + res.keep + ' 列（' + res.keepStores.join('、') + ' 已產單，請自行確認是否要處理）' : '') + '。\n「試跑模式」已重新勾選。');
}

function parseDayInput_(s, today) {
  s = String(s || '').trim();
  if (!s) return today;
  var m = s.match(/^(?:(\d{4})\s*[\/\-.]\s*)?(\d{1,2})\s*[\/\-.]\s*(\d{1,2})$/);
  if (!m) return '';
  var y = m[1] || today.slice(0, 4);
  return y + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
}

/** apply=false 只計算；apply=true 實際搬移 */
function moveLineOrdersToTrial_(day, apply) {
  var ss = SpreadsheetApp.getActive();
  var src = ss.getSheetByName(SHEET.ORDERS);
  var out = { total: 0, move: 0, keep: 0, keepStores: [] };
  if (!src || src.getLastRow() < 2) return out;
  var vals = src.getRange(2, 1, src.getLastRow() - 1, ORDER_HEADERS.length).getValues();
  var moveRows = [], copies = [];
  vals.forEach(function (r, i) {
    if (String(r[COL['來源']]).indexOf('LINE|') !== 0) return;
    var t = r[COL['收單時間']];
    var d = t instanceof Date ? Utilities.formatDate(t, TZ, 'yyyy-MM-dd') : '';
    if (d !== day) return;
    out.total++;
    var st = String(r[COL['狀態']]).trim();
    var row = r.slice();
    var printed = st === '已產單' || st === '已手打' || st === '已出貨';
    row[COL['狀態']] = st === '待出貨' || printed ? '建議' : st;
    row[COL['批次']] = ''; row[COL['單據編號']] = ''; row[COL['確認']] = '';
    row[COL['系統訊息']] = '（試跑模式誤關，' + (printed ? '出貨清單為「' + st + '」，此為紀錄複本' : '從出貨清單移回') + '）\n' + r[COL['系統訊息']];
    copies.push(row);
    if (printed) { out.keep++; if (out.keepStores.indexOf(r[COL['店家']]) < 0) out.keepStores.push(r[COL['店家']]); }
    else { out.move++; moveRows.push(i + 2); }
  });
  if (!apply || !copies.length) return out;
  var trial = ensureSheet_(LINE_SHEET.TRIAL, ORDER_HEADERS);
  trial.getRange(trial.getLastRow() + 1, 1, copies.length, ORDER_HEADERS.length).setValues(copies);
  for (var k = moveRows.length - 1; k >= 0; k--) src.deleteRow(moveRows[k]);
  return out;
}

/** 同一 LINE 帳號、出貨日還沒到的訂單：未產單（可改）與已產單（需重印） */
function findOpenOrders_(sh, userId, segId, today, store) {
  var out = { pending: [], printed: [] };
  if (sh.getLastRow() < 2) return out;
  var data = sh.getRange(2, 1, sh.getLastRow() - 1, ORDER_HEADERS.length).getValues();
  data.forEach(function (r, i) {
    var src = String(r[COL['來源']]);
    if (src.indexOf('LINE|' + userId + '|') !== 0 || src === 'LINE|' + userId + '|' + segId) return;
    var d = r[COL['出貨日']];
    var ds = isDate_(d) ? fmtDate_(d) : Core.normalizeDate(d);
    if (ds && ds < today) return;
    // 只比對同一家店（代訂帳號、多店帳號底下會有不同店家的單）
    if (store && r[COL['店家']] && Core.storeKey(r[COL['店家']]) !== Core.storeKey(store)) return;
    var item = { row: i + 2, product: r[COL['型號']], batch: r[COL['批次']], sys: String(r[COL['系統訊息']] || '') };
    var st = r[COL['狀態']];
    if (st === '建議' || st === '待確認' || st === '待出貨') out.pending.push(item);
    else if (st === '已產單') out.printed.push(item);
  });
  return out;
}

/** 業務代訂帳號：LINE 名稱在「本公司人員」裡，或備註寫「業務／代訂」 */
function readAgentChats_() {
  var sh = SpreadsheetApp.getActive().getSheetByName(LINE_SHEET.BIND);
  var out = {};
  if (!sh || sh.getLastRow() < 2) return out;
  var staff = splitList_(readConfig_()['本公司人員']);
  sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues().forEach(function (r) {
    if (!r[0] || /^[CR]/.test(String(r[0]))) return; // 群組不算
    var name = String(r[1]), note = String(r[4]);
    if (/業務|代訂/.test(note) || staff.some(function (n) { return n && name.indexOf(n) >= 0; })) out[r[0]] = true;
  });
  return out;
}

function readBindings_() {
  var sh = ensureSheet_(LINE_SHEET.BIND, BIND_HEADERS);
  var map = {};
  migrateBindConfirm_(sh);
  if (sh.getLastRow() < 2) return map;
  sh.getRange(2, 1, sh.getLastRow() - 1, BIND_OK).getValues().forEach(function (r) {
    var st = String(r[2]).trim();
    if (!r[0] || !st || r[BIND_OK - 1] !== true) return; // 要勾「確認店家」才生效
    map[r[0]] = map[r[0]] || [];
    if (map[r[0]].indexOf(st) < 0) map[r[0]].push(st);
  });
  return map;
}

/** 綁定店家後，把這個帳號尚未填店家的訂單列補上 */
function applyBinding_(userId, store) {
  // 直接綁定舊客戶時，這個對話的新客戶草稿就不需要了
  var draft = SpreadsheetApp.getActive().getSheetByName(NEW_SHEET);
  if (draft && draft.getLastRow() > 1) {
    draft.getRange(2, 1, draft.getLastRow() - 1, NEW_HEADERS.length).getValues().forEach(function (r, i) {
      if (r[NC['LINE對話ID']] === userId && String(r[NC['狀態']]).indexOf('已建檔') !== 0) {
        draft.getRange(i + 2, NC['狀態'] + 1).setValue('已綁定既有店家「' + store + '」，不需建檔');
      }
    });
  }
  var all = readBindings_()[userId] || [];
  if (all.length > 1) return; // 多店帳號：每筆訂單的店家要個別確認，不自動補
  [SHEET.ORDERS, LINE_SHEET.TRIAL].forEach(function (name) {
    var sh = SpreadsheetApp.getActive().getSheetByName(name);
    if (!sh || sh.getLastRow() < 2) return;
    var n = sh.getLastRow() - 1;
    var data = sh.getRange(2, 1, n, ORDER_HEADERS.length).getValues();
    data.forEach(function (r, i) {
      if (!r[COL['店家']] && String(r[COL['來源']]).indexOf('LINE|' + userId + '|') === 0) {
        sh.getRange(i + 2, COL['店家'] + 1).setValue(store);
      }
    });
  });
}

/** 新的、尚未綁定的 LINE 帳號：寄一次通知 */
/* ───────────── 主動寄信：10:00 產單信 → 之後每小時（有新的才寄）→ 16:00 庫存登記完成 ───────────── */

/** 今天已經通知過的項目（同一件事一天只提醒一次；隔天重新計算） */
function mailState_(today) {
  var props = PropertiesService.getScriptProperties();
  var st = {};
  try { st = JSON.parse(props.getProperty('mailState') || '{}'); } catch (e) { st = {}; }
  if (st.date !== today) st = { date: today, orders: {}, sup: {}, binds: {}, drafts: {}, track: {}, trackDue: {} };
  return st;
}
function saveMailState_(st) { PropertiesService.getScriptProperties().setProperty('mailState', JSON.stringify(st)); }

/** 不急的事（回收表建立、回收寫入失敗…）先記下來，16:00 的信一起附上 */
function dayNote_(html) {
  var props = PropertiesService.getScriptProperties();
  var today = fmtDate_(new Date());
  var n = {};
  try { n = JSON.parse(props.getProperty('dayNotes') || '{}'); } catch (e) { n = {}; }
  if (n.date !== today) n = { date: today, items: [] };
  n.items.push(Utilities.formatDate(new Date(), TZ, 'HH:mm') + ' ' + html);
  props.setProperty('dayNotes', JSON.stringify(n).slice(0, 8500));
}
function readDayNotes_(today) {
  try { var n = JSON.parse(PropertiesService.getScriptProperties().getProperty('dayNotes') || '{}'); return n.date === today ? n.items : []; } catch (e) { return []; }
}

/**
 * 每小時一封（主批次後到截止時間前）：只有出現「新的」需要處理的事才寄
 *   新的待確認訂單、新的待補單店家、新的待確認店家 LINE 帳號、新的新客戶草稿
 * 已經通知過、已確認或已產單的不會再提醒；都沒有新的就不寄。
 */
function hourlyConfirmMail_(today, hm) {
  var st = mailState_(today);
  var ss = SpreadsheetApp.getActive();
  var cfg = readConfig_();

  var pending = pendingConfirmList_();
  var newPending = pending.filter(function (x) { return !st.orders[x[6]]; });
  var oldPending = pending.length - newPending.length;

  var built = Core.buildGroups(readOrders_().rows, {
    today: today, vendors: readVendorNames_(), products: readProducts_(), eligible: splitList_(cfg['10+1適用型號']), giftExcept: Core.parseGiftExcept(cfg['10+1例外'])
  });
  var newSup = built.groups.filter(function (g) { return g.rowIds.some(function (id) { return !st.sup[id]; }); });

  var newBinds = [], bsh = ss.getSheetByName(LINE_SHEET.BIND);
  if (bsh && bsh.getLastRow() > 1) {
    var agents = readAgentChats_();
    bsh.getRange(2, 1, bsh.getLastRow() - 1, BIND_OK).getValues().forEach(function (r) {
      if (r[0] && r[BIND_OK - 1] !== true && r[6] !== true && !agents[r[0]] && !/業務|代訂/.test(String(r[4])) && !st.binds[r[0]]) newBinds.push(r);
    });
  }
  var newDrafts = [], dsh = ss.getSheetByName(NEW_SHEET);
  if (dsh && dsh.getLastRow() > 1) {
    dsh.getRange(2, 1, dsh.getLastRow() - 1, NEW_HEADERS.length).getValues().forEach(function (r) {
      if (r[NC['LINE對話ID']] && !/^(已建檔|非經銷|已綁定)/.test(String(r[NC['狀態']])) && !st.drafts[r[NC['LINE對話ID']]]) newDrafts.push(r);
    });
  }
  var tm = { fresh: [], due: [] };
  try { tm = trackMailItems_(st, today); } catch (e) { console.error('讀取追蹤事項失敗', e); }
  if (!newPending.length && !newSup.length && !newBinds.length && !newDrafts.length && !tm.fresh.length && !tm.due.length) return false;

  var T = '<table border="1" cellpadding="4" style="border-collapse:collapse">';
  var html = '<p>以下是 ' + hm.slice(0, 2) + ':00 前新出現、需要處理的項目，請打開工作台（選單「華暉出貨 → 🧰 開啟工作台」）處理：</p>';
  if (newSup.length) {
    html += '<h3>🖨 待補單 ' + newSup.length + ' 家店</h3>' + groupsTable_(newSup) +
      '<p>需要出貨：工作台 →「補單」→ 右上角「一鍵列印出貨單」「一鍵列印貨運單」，會產單並把還沒列印的合成一個 PDF 寄到信箱。</p>';
  }
  if (newPending.length) {
    html += '<h3>📝 待確認訂單 ' + newPending.length + ' 筆</h3>' + T + '<tr><th>店家</th><th>品項</th><th>出貨日</th><th>原因／原文</th></tr>' +
      newPending.map(function (x) { return '<tr><td>' + esc_(x[1]) + '</td><td>' + esc_((x[2] || '?') + ' × ' + (x[3] || '?')) + '</td><td>' + esc_(x[5]) + '</td><td>' + esc_(x[4]).replace(/\n/g, '<br>') + '</td></tr>'; }).join('') + '</table>';
  }
  if (oldPending) html += '<p>（另有 ' + oldPending + ' 筆之前通知過、仍待確認）</p>';
  if (newBinds.length) {
    html += '<h3>🏪 待確認店家 ' + newBinds.length + ' 個 LINE 帳號</h3><ul>' + newBinds.map(function (r) {
      return '<li>' + esc_(r[1] || '（未取得名稱）') + '：「' + esc_(String(r[7] || '').slice(0, 40)) + '」' + (r[5] ? '　→ 系統建議：<b>' + esc_(r[5]) + '</b>' : '　→ 找不到相符店家') + '</li>';
    }).join('') + '</ul><p>確認店家後，這個帳號的訂單才會出現。</p>';
  }
  if (newDrafts.length) {
    html += '<h3>🆕 新客戶待建檔 ' + newDrafts.length + ' 筆</h3><ul>' + newDrafts.map(function (r) {
      return '<li>' + esc_(r[NC['店名']] || r[NC['LINE名稱']] || '未知店名') + '：「' + esc_(String(r[NC['第一則訊息']] || '').slice(0, 40)) + '」</li>';
    }).join('') + '</ul>';
  }
  if (tm.due.length) {
    html += '<h3>⏰ 追蹤事項到了提醒日還沒處理 ' + tm.due.length + ' 筆</h3>' + trackTable_(tm.due, today) +
      '<p>收到寄回、已轉帳或已折抵後，請到工作台「📌 追蹤」按「已收到」或「完成」，不然每天都會再提醒一次。</p>';
  }
  if (tm.fresh.length) {
    html += '<h3>📌 新的追蹤事項 ' + tm.fresh.length + ' 筆</h3>' + trackTable_(tm.fresh, today) +
      '<p>回收、保固、退換貨不是新訂單，已另外記下來。請在工作台「📌 追蹤」選處理方式（轉帳退款、下次叫貨折抵、下次叫貨補給…）。</p>';
  }
  html += '<p><a href="' + ss.getUrl() + '">開啟華暉出貨自動化</a></p>';
  var parts = [];
  if (newSup.length) parts.push(newSup.length + ' 家店待補單');
  if (newPending.length) parts.push('待確認訂單 ' + newPending.length + ' 筆');
  if (newBinds.length) parts.push('待確認店家 ' + newBinds.length);
  if (newDrafts.length) parts.push('新客戶 ' + newDrafts.length);
  if (tm.due.length) parts.push('追蹤事項到期 ' + tm.due.length);
  if (tm.fresh.length) parts.push('新追蹤事項 ' + tm.fresh.length);
  if (!notifyQuiet_('【出貨】' + hm.slice(0, 2) + ':00 ' + parts.join('、'), html, [])) return false; // 沒寄出就不標記，下個小時再試

  newPending.forEach(function (x) { st.orders[x[6]] = 1; });
  newSup.forEach(function (g) { g.rowIds.forEach(function (id) { st.sup[id] = 1; }); });
  newBinds.forEach(function (r) { st.binds[r[0]] = 1; });
  newDrafts.forEach(function (r) { st.drafts[r[NC['LINE對話ID']]] = 1; });
  tm.fresh.forEach(function (t) { st.track[t.id] = 1; });
  tm.due.forEach(function (t) { st.trackDue[t.id] = 1; });
  saveMailState_(st);
  return true;
}

/** 16:00（當日截止時間）：庫存登記完成確認信，今天最後一封 */
function dayEndMail_(today) {
  var ss = SpreadsheetApp.getActive();
  // 今天改成「已手打」的單，也在這時候寫進庫存管理
  try { var manual = ledgerManual_(today); if (manual) addDayLedger_('<p><b>手打的單</b>：</p>' + manual); }
  catch (e) { addDayLedger_('<p>⚠ 手打的單寫入庫存管理失敗，請手動登記：' + esc_(e && e.message || e) + '</p>'); }
  var batches = [];
  var bh = ss.getSheetByName(SHEET.BATCHES);
  if (bh && bh.getLastRow() > 1) {
    bh.getRange(2, 1, bh.getLastRow() - 1, 7).getValues().forEach(function (r) {
      if (isDate_(r[1]) && fmtDate_(r[1]) === today) batches.push(r);
    });
  }
  var ledger = readDayLedger_(today);
  var pending = pendingConfirmList_().length;
  var left = 0;
  readOrders_().rows.forEach(function (r) { if (r.status === '待出貨' && r.shipDate && r.shipDate <= today) left++; });
  var html = '<p>今天（' + today + '）的出貨單與庫存登記結果：</p>';
  if (!batches.length) html += ledger.length ? '<p>今天系統沒有產生出貨單。</p>' : '<p>今天沒有產生出貨單，庫存管理沒有新增出庫。</p>';
  else html += '<table border="1" cellpadding="4" style="border-collapse:collapse"><tr><th>時間</th><th>批次</th><th>店家數</th><th>單據編號</th></tr>' +
    batches.map(function (r) { return '<tr><td>' + Utilities.formatDate(r[1], TZ, 'HH:mm') + '</td><td>' + esc_(r[2] + ' ' + r[0]) + '</td><td>' + esc_(r[3]) + '</td><td>' + esc_(r[4]) + '</td></tr>'; }).join('') + '</table>';
  if (ledger.length) html += '<h3>庫存管理登記</h3>' + ledger.join('');
  var warn = ledger.some(function (h) { return /⚠/.test(h); });
  if (left) html += '<p>⚠ 還有 <b>' + left + '</b> 筆今天（含之前）要出、但沒有產單的訂單，所以沒有登記庫存，請到工作台「補單」確認。</p>';
  if (pending) html += '<p>⚠ 還有 <b>' + pending + '</b> 筆待確認訂單沒處理。</p>';
  var openTracks = [];
  try { openTracks = readTracks_().filter(function (t) { return Core.isTrackOpen(t.status); }); } catch (e) { console.error(e); }
  if (openTracks.length) {
    var dueN = openTracks.filter(function (t) { return Core.isTrackDue(t, today); }).length;
    html += '<h3>📌 還沒處理完的追蹤事項 ' + openTracks.length + ' 筆' + (dueN ? '（' + dueN + ' 筆已到提醒日）' : '') + '</h3>' + trackTable_(openTracks, today) +
      '<p>回收款要轉帳、下次叫貨要折抵或補給的，處理後請到工作台「📌 追蹤」按「完成」。</p>';
  }
  var notes = readDayNotes_(today);
  if (notes.length) html += '<h3>其他通知</h3><ul>' + notes.map(function (n) { return '<li>' + n + '</li>'; }).join('') + '</ul>';
  var non = nonOrdersSince_(today, 0);
  if (non.length) html += '<h3>今天判斷為「不是訂單」的訊息</h3><p>請掃一眼，有漏判的再補單：</p><ul>' + non.map(function (t) { return '<li>' + esc_(t) + '</li>'; }).join('') + '</ul>';
  html += '<p><a href="' + ss.getUrl() + '">開啟華暉出貨自動化</a></p>';
  var subj = '【出貨】' + today.slice(5).replace('-', '/') + ' ' + (warn || left ? '庫存登記（有項目需要確認）' : batches.length || ledger.length ? '庫存登記完成' : '今天沒有產單');
  return notifyQuiet_(subj, html, []);
}

/** 每個批次寫入庫存管理的結果（16:00 的信用） */
function addDayLedger_(html) {
  var props = PropertiesService.getScriptProperties();
  var today = fmtDate_(new Date());
  var n = {};
  try { n = JSON.parse(props.getProperty('dayLedger') || '{}'); } catch (e) { n = {}; }
  if (n.date !== today) n = { date: today, items: [] };
  n.items.push(html);
  props.setProperty('dayLedger', JSON.stringify(n).slice(0, 8500));
}
function readDayLedger_(today) {
  try { var n = JSON.parse(PropertiesService.getScriptProperties().getProperty('dayLedger') || '{}'); return n.date === today ? n.items : []; } catch (e) { return []; }
}

function pendingConfirmList_() {
  var list = [];
  [SHEET.ORDERS, LINE_SHEET.TRIAL].forEach(function (name) {
    var sh = SpreadsheetApp.getActive().getSheetByName(name);
    if (!sh || sh.getLastRow() < 2) return;
    sh.getRange(2, 1, sh.getLastRow() - 1, ORDER_HEADERS.length).getValues().forEach(function (r) {
      if (r[COL['狀態']] !== '待確認') return;
      var d = r[COL['出貨日']], ds = isDate_(d) ? fmtDate_(d) : Core.normalizeDate(d);
      list.push([name, r[COL['店家']] || '（未綁定）', r[COL['型號']], r[COL['數量']], r[COL['系統訊息']], ds ? ds.slice(5).replace('-', '/') : '', String(r[COL['訂單ID']])]);
    });
  });
  return list;
}

function nonOrdersSince_(today, since) {
  var out = [];
  var log = SpreadsheetApp.getActive().getSheetByName(LINE_SHEET.LOG);
  if (!log || log.getLastRow() < 2) return out;
  log.getRange(2, 1, log.getLastRow() - 1, LOG_HEADERS.length).getValues().forEach(function (r) {
    var t = new Date(r[LOG_COL['收到時間']]);
    if (String(r[LOG_COL['判斷']]).indexOf('非訂單') === 0 && fmtDate_(t) === today && t.getTime() > since && r[LOG_COL['類型']] === 'text') {
      out.push(String(r[LOG_COL['內容']]).slice(0, 60));
    }
  });
  return out;
}

/* ───────────── Claude 判讀 ───────────── */

var AI_SYSTEM_PROMPT = [
  '你是華暉興業（Gogoro 周邊電池供應商）的訂單助理，負責從店家在 LINE 傳來的訊息中整理訂單。',
  '只根據訊息與圖片中明確寫出的內容抽取品項與數量，不要猜測；不確定的地方寫進 concerns，由客服確認。',
  '規則：',
  '- 品項只能從提供的型號清單中選擇。',
  '- 訊息裡訂的每一種品項都要列出來，不要只列第一個；同型號不同 pin 數合併成一項，數量為總數，8pin 的數量填進 pin8。',
  '- 「10+1」代表訂 10 個，贈品由系統另外計算，數量填 10，不要自己加 1。',
  '- DCB-6000 沒寫 pin 數就是 4pin，pin8 填 0；明確寫 8pin 的數量才填進 pin8。',
  '- 「不需工具／不用工具」是備註，不是訂購工具；「工具」指小電池工具組。',
  '- 型號可能打錯字（GBP-2000＝GPB-2000、GPB-6000＝DCB-6000）、數量可能是中文（十顆、兩顆）或和型號分在不同行，請合在一起判斷。',
  '- 「小電池」「小電」「備用電池」「電池」都指 GPB 系列（GPB-2000／2000A／2000S、GPB-3600），絕對不是 DCB-6000（直流電力盒、直流、4p／8p）。',
  '- 「小電池」「小電」「備用電池」「電池」「一次20個」「幫我出10+1」等沒有型號的部分：',
  '  若有提供這家店最近的訂單，「小電池／小電／備用電池／電池」以最近一筆 GPB 系列型號當作品項；只寫「老樣子」「10+1」等沒提到電池的，以最近一筆電池類型號；數量照這次訊息，並在 concerns 寫「依歷史訂單推測型號」；',
  '  同一則訊息已明確寫出的品項（例如「4p直流電力盒3個」）要另外列出，不可拿來當成沒寫型號那部分的答案；',
  '  沒有歷史訂單可參考時，items 留空，concerns 寫明「沒有型號」。',
  '- 圖片若是促銷文宣，請依文宣上的型號與方案判斷，並在 concerns 說明依據。',
  '- 詢問、道謝、匯款通知、催貨、客訴不是訂單：is_order 為 false、items 留空。',
  '- 指定日期、送貨時間、統編發票、記帳、改單等特殊要求，寫進 concerns。',
  'concerns 與 notes 請用繁體中文、簡短。'
].join('\n');

function aiSchema_(products) {
  return {
    type: 'object', additionalProperties: false,
    required: ['is_order', 'items', 'concerns', 'notes'],
    properties: {
      is_order: { type: 'boolean' },
      items: {
        type: 'array',
        items: {
          type: 'object', additionalProperties: false,
          required: ['product', 'qty', 'pin8', 'evidence'],
          properties: {
            product: { type: 'string', enum: products },
            qty: { type: 'integer' },
            pin8: { type: 'integer' },
            evidence: { type: 'string' }
          }
        }
      },
      concerns: { type: 'array', items: { type: 'string' } },
      notes: { type: 'string' }
    }
  };
}

/** 同型號合併成一列（例：8pin 電力盒 4 個＋4pin 1 個 → DCB-6000 × 5、8pin 4） */
function mergeItems_(items) {
  var out = [];
  items.forEach(function (it) {
    var m = out.filter(function (x) { return x.product === it.product; })[0];
    if (m) { m.qty += Number(it.qty) || 0; m.pin8 = (Number(m.pin8) || 0) + (Number(it.pin8) || 0); }
    else out.push({ product: it.product, qty: Number(it.qty) || 0, pin8: Number(it.pin8) || 0 });
  });
  return out;
}

/** 回傳 { is_order, items, concerns, notes } 或 { error } */
function askClaude_(text, images, ctx, store, imageBlobs) {
  var key = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
  if (!key) return { error: '尚未設定 Claude API 金鑰' };
  var budget = Number(ctx.cfg['AI每月上限美元']);
  if (budget > 0 && aiMonthCost_() >= budget) return { error: '本月 AI 預算 US$' + budget + ' 已用完，請客服判斷' };
  var model = String(ctx.cfg['AI模型'] || 'claude-opus-5-5').trim();
  var aliasText = '型號清單：' + ctx.products.join('、') + '\n客戶常用說法：' +
    ctx.aliases.map(function (a) { return a.alias + '→' + a.product + (a.pin ? '（' + a.pin + 'pin）' : ''); }).join('、');

  var content = [];
  (imageBlobs || []).slice(0, 3).forEach(function (blob) {
    content.push({ type: 'image', source: { type: 'base64', media_type: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) } });
  });
  images.slice(0, 3).forEach(function (img) {
    var blob = lineContent_(img.messageId);
    if (!blob) return; // LINE 只保存一段時間，太舊的圖片下載不到
    if (img.kind === 'pdf') content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: Utilities.base64Encode(blob.getBytes()) } });
    else content.push({ type: 'image', source: { type: 'base64', media_type: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) } });
  });
  // 只附這家店最近 3 筆訂單當參考（幾十個 token），不送整份歷史
  var recent = '';
  if (store) {
    ctx.history = ctx.history || readHistory_();
    var r = Parser.recentFor(store, ctx.history, 3);
    if (r.length) recent = '這家店最近的訂單（僅供參考，以這次訊息為準）：' + r.map(function (h) { return h.date + ' ' + h.product + ' × ' + h.qty; }).join('；') + '\n';
  }
  content.push({ type: 'text', text: recent + '以下是同一位店家連續傳來的訊息（已合併）：\n' + (text || '（只有圖片）') });

  var body = {
    model: model,
    max_tokens: 8000,
    system: [{ type: 'text', text: AI_SYSTEM_PROMPT + '\n\n' + aliasText }],
    messages: [{ role: 'user', content: content }],
    output_config: { effort: String(ctx.cfg['AI思考強度'] || 'low').trim(), format: { type: 'json_schema', schema: aiSchema_(ctx.products) } }
  };
  var headers = { 'x-api-key': key, 'anthropic-version': '2026-10-21' };
  if (/^claude-(fable-5-[12]|opus-5-5|opus-5|sonnet-5-5)$/.test(model)) {
    headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
    body.fallbacks = 'default'; // 安全分類器拒答時自動改用其他模型
  }
  var res;
  try {
    res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
      method: 'post', contentType: 'application/json', headers: headers, payload: JSON.stringify(body), muteHttpExceptions: true
    });
  } catch (e) {
    return { error: '連線失敗' };
  }
  var code = res.getResponseCode();
  if (code !== 200) {
    console.error('Claude API ' + code + ': ' + res.getContentText().slice(0, 500));
    return { error: 'HTTP ' + code };
  }
  var json = JSON.parse(res.getContentText());
  var usedCost = recordAiUsage_(json, model, text);
  if (json.stop_reason === 'refusal') return { error: 'AI 拒絕判讀' };
  if (json.stop_reason === 'max_tokens') return { error: '回應過長被截斷' };
  var block = (json.content || []).filter(function (b) { return b.type === 'text'; })[0];
  if (!block) return { error: '沒有回應內容' };
  var out;
  try { out = JSON.parse(block.text); } catch (e) { return { error: '回應格式錯誤' }; }

  var valid = [], concerns = (out.concerns || []).slice();
  (out.items || []).forEach(function (it) {
    var q = Number(it.qty), p8 = Number(it.pin8) || 0;
    if (ctx.products.indexOf(it.product) < 0 || !(q > 0) || Math.floor(q) !== q || p8 < 0 || p8 > q) {
      concerns.push('略過不合理的品項：' + it.product + ' × ' + it.qty);
      return;
    }
    valid.push({ product: it.product, qty: q, pin8: it.product === 'DCB-6000' ? p8 : 0 });
  });
  return { is_order: !!out.is_order, items: valid, concerns: concerns, notes: String(out.notes || '').trim(), model: json.model || model, cost: usedCost || 0 };
}

/* ───────────── AI 費用控管 ───────────── */

// 每百萬 tokens 的美元價格（輸入、輸出）；其他模型以 Opus 計，寧可高估
var AI_PRICES = {
  'claude-opus-5-5': [4, 20], 'claude-sonnet-5-5': [2, 10], 'claude-haiku-5-5': [0.10, 0.50]
};
var AI_LOG_HEADERS = ['時間', '模型', '輸入tokens', '輸出tokens', '估計費用USD', '訊息摘要'];

function aiCostOf_(usage, model) {
  var p = AI_PRICES[model] || AI_PRICES['claude-opus-5-5'];
  var u = usage || {};
  var input = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) * 1.25 + (u.cache_read_input_tokens || 0) * 0.1;
  return (input * p[0] + (u.output_tokens || 0) * p[1]) / 1e6;
}

function recordAiUsage_(json, model, text) {
  try {
    var u = json.usage || {};
    var cost = aiCostOf_(u, json.model || model);
    var props = PropertiesService.getScriptProperties();
    var key = 'aiCost:' + Utilities.formatDate(new Date(), TZ, 'yyyy-MM');
    props.setProperty(key, String((Number(props.getProperty(key)) || 0) + cost));
    ensureSheet_('AI使用紀錄', AI_LOG_HEADERS).appendRow([new Date(), json.model || model, u.input_tokens || 0, u.output_tokens || 0,
      Math.round(cost * 10000) / 10000, String(text || '').slice(0, 60)]);
    return cost;
  } catch (e) { console.error('記錄 AI 用量失敗', e); return 0; }
}

function aiMonthCost_() {
  return Number(PropertiesService.getScriptProperties().getProperty('aiCost:' + Utilities.formatDate(new Date(), TZ, 'yyyy-MM'))) || 0;
}

/** 選單：用範例訊息實際呼叫一次，確認金鑰與設定可用 */
function menuTestAi() {
  var cfg = readConfig_();
  var ctx = { cfg: cfg, aliases: readAliases_(), products: unique_(readProducts_()), history: [] };
  var sample = '老闆我要訂小電池A款十顆，另外直流的也來兩顆8pin，不用工具';
  var started = Date.now();
  var r = askClaude_(sample, [], ctx, '');
  var secs = ((Date.now() - started) / 1000).toFixed(1);
  if (r.error) { showResult_({ message: '❌ AI 呼叫失敗：' + r.error + '\n\n請確認「設定金鑰」裡的 Claude 金鑰，以及 Claude Console 是否已儲值。' }); return; }
  showResult_({ message: '✅ AI 連線正常（' + secs + ' 秒）\n\n範例：' + sample + '\n判讀：' +
    (r.items.map(function (it) { return it.product + ' × ' + it.qty + (it.pin8 ? '（8pin ' + it.pin8 + '）' : ''); }).join('、') || '（無品項）') +
    (r.concerns.length ? '\n疑點：' + r.concerns.join('；') : '') +
    '\n\n設定的模型：' + (cfg['AI模型'] || 'claude-opus-5-5') + '　實際回應：' + r.model + '　這次費用：US$' + r.cost.toFixed(4) + '\n本月累計估計費用：US$' + aiMonthCost_().toFixed(4) +
    '（上限 US$' + (Number(cfg['AI每月上限美元']) || '不限') + '）' });
}

/* ───────────── 金鑰 ───────────── */

function menuSetKeys() {
  var ui = SpreadsheetApp.getUi();
  var props = PropertiesService.getScriptProperties();
  var ask = function (title, prop) {
    var r = ui.prompt(title, '貼上後按「確定」；不更改請直接按「取消」。（金鑰只存在 Apps Script，不會出現在試算表）', ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() === ui.Button.OK && r.getResponseText().trim()) props.setProperty(prop, r.getResponseText().trim());
  };
  ask('LINE Channel access token（長期）', 'LINE_TOKEN');
  ask('Claude API 金鑰（可先略過）', 'ANTHROPIC_API_KEY');
  if (!props.getProperty('FORWARD_SECRET')) props.setProperty('FORWARD_SECRET', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  ui.alert('轉送密鑰（請貼到 Cloudflare 的 FORWARD_SECRET）', props.getProperty('FORWARD_SECRET') +
    '\n\n目前狀態：LINE token ' + (props.getProperty('LINE_TOKEN') ? '已設定' : '未設定') +
    '；Claude 金鑰 ' + (props.getProperty('ANTHROPIC_API_KEY') ? '已設定' : '未設定'), ui.ButtonSet.OK);
}

/** 訊息紀錄：已處理且超過 days 天的移到「訊息紀錄封存」，主表保持精簡 */
function archiveLog_(days) {
  var log = SpreadsheetApp.getActive().getSheetByName(LINE_SHEET.LOG);
  if (!log || log.getLastRow() < 2) return 0;
  var cutoff = Date.now() - days * 86400000;
  var data = log.getRange(2, 1, log.getLastRow() - 1, LOG_HEADERS.length).getValues();
  var old = [], oldRows = [];
  data.forEach(function (r, i) {
    var t = new Date(r[LOG_COL['收到時間']]).getTime();
    if (r[LOG_COL['狀態']] !== '未處理' && t < cutoff) { old.push(r); oldRows.push(i + 2); }
  });
  if (!old.length) return 0;
  // 先複製到封存表，再只刪除已封存的列（未處理的訊息完全不動）
  var arc = ensureSheet_(LINE_SHEET.LOG + '封存', LOG_HEADERS);
  arc.getRange(arc.getLastRow() + 1, 1, old.length, LOG_HEADERS.length).setValues(old);
  // 由下往上、把連續的列一次刪除
  for (var k = oldRows.length - 1; k >= 0;) {
    var end = oldRows[k], start = end;
    while (k - 1 >= 0 && oldRows[k - 1] === start - 1) { k--; start--; }
    log.deleteRows(start, end - start + 1);
    k--;
  }
  return old.length;
}

function unique_(arr) { return arr.filter(function (x, i) { return x !== '' && arr.indexOf(x) === i; }); }
