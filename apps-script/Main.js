/**
 * 華暉出貨自動化（第一階段）：出貨清單 → 出貨單、貨運單 PDF → Email
 * 綁定在獨立的「華暉出貨自動化」試算表，不改動日常作業的主檔。
 */

var SHEET = {
  CONFIG: '設定',
  ORDERS: '出貨清單',
  BATCHES: '批次紀錄',
  HOLIDAYS: '假日',
  INVOICE: '出貨單',
  LABEL: '貨運單',
  VENDORS: '廠商清冊',
  ALIASES: '型號對照',
  PARSE_TEST: '解析測試'
};
var ALIAS_HEADERS = ['客戶說法', '型號', 'pin（4 或 8，可空白）'];
var PARSE_HEADERS = ['訊息（貼上客戶訊息）', '店家（可空白）', '有圖片', '判斷', '品項', '備註', '需確認原因', '上一筆訂單建議',
  '正確答案（選填，例：GPB-2000A*10, DCB-6000*10, 8pin*2；4pin 與 8pin 分開寫）', '模型A', 'A判讀', 'A費用', '模型B', 'B判讀', 'B費用', '比對',
  '圖片（雲端硬碟連結，選填）'];

var ORDER_HEADERS = ['訂單ID', '收單時間', '出貨日', '店家', '型號', '數量', '8pin數', '附註', '狀態', '批次', '單據編號', '來源', '系統訊息', '折讓金額', '已收金額', '確認', '價格組合'];
var COL = {}; ORDER_HEADERS.forEach(function (h, i) { COL[h] = i; });
var STATUSES = ['待出貨', '待確認', '建議', '已產單', '已手打', '暫緩', '取消', '已出貨'];
var BATCH_HEADERS = ['批次ID', '產生時間', '類型', '店家數', '單據編號', '出貨單PDF', '貨運單PDF', '出貨單Excel', '執行者', '貨運單Excel', '耗時', '店家'];
var TZ = 'Asia/Taipei';
var SUPPLEMENT_KEY = '產生補單（勾選執行）';

/** 設定預設值：[鍵, 值, 說明] */
var CONFIG_DEFAULTS = [
  ['通知Email', '', '多個以逗號分隔'],
  ['輸出資料夾ID', '', 'Google 雲端硬碟資料夾網址最後那串 ID；空白則放在我的雲端硬碟根目錄'],
  ['主檔試算表ID', '', '日常的「庫存管理及出貨單」試算表 ID；可填多個用逗號分隔（今年在前、去年在後）。第一個用來同步廠商清冊，全部用來查歷史訂單'],
  ['單據編號月份', '', '例：2026-11（系統自動維護）'],
  ['單據編號最後流水號', 0, '本月已用到的最後號碼；手打出貨單時也請改這裡，避免撞號'],
  ['主批次時間', '10:00', ''],
  ['當日截止時間', '16:00', '這個時間寄「庫存登記完成」確認信，之後不再寄信，等隔天主批次'],
  ['週六出貨', false, ''],
  ['歷史一致自動判定', true, '只寫「小電池／備用電池／電池×N」時，這家店最近 3 筆小電池訂單都是同一型號就直接判定；「老樣子」「同上次」「10+1」一律待確認；取消勾選＝全部待確認'],
  ['自動國定假日', true, '自動排除國定假日與補假（人事行政總處辦公日曆）；「假日」工作表只要填公司額外休假'],
  ['10+1適用型號', 'GPB-2000,GPB-2000A,GPB-2000S,DCB-6000', '逗號分隔；空白代表所有型號'],
  ['10+1例外', '森山:DCB-6000；格錸:DCB-6000；豪大:DCB-6000', '這些店的指定型號不送 10+1。格式：店名關鍵字:型號，多組用；分隔；型號省略＝這家店全部不送'],
  ['開發票價格組合', 'D(稅外加)', '客戶訊息提到統編／發票時，這張單改用的價格組合'],
  ['出貨單列印列', '1-57', '第一聯＋第二聯印在同一頁（對應原本第 57 列的分頁符號）'],
  ['出貨單列印欄數', 9, 'A～I 欄'],
  ['出貨單清空欄位', 'B17,E17', '模板上手動輸入的欄位（折讓金額、已收金額），產單前清空；是公式則不動'],
  ['貨運單第一頁列', '1-41', '對應原本第 41 列的分頁符號'],
  ['貨運單第二頁列', '42-84', ''],
  ['貨運單列印欄數', 9, 'A～I 欄'],
  ['出貨單縮放比例', 68, '%；與 Google 試算表列印的「依分頁符號自動調整（68%）」相同'],
  ['合併出貨單與貨運單', '否', '是：每一批的出貨單和貨運單合成一個 PDF（兩者欄寬、縮放相同才會合併）；工作台的「一鍵列印出貨單／貨運單」會把今天還沒列印的店家各合成一個 PDF'],
  ['貨運單縮放比例', 68, '%；貼紙對不準時微調，例如 67 或 69'],
  ['貨運單粗體', true, '貨運單文字全部加粗'],
  ['列印上下邊界', 0.75, '英吋；Google「標準」邊界＝上下 0.75'],
  ['水平對齊', '置中', '置中 或 靠左（與 Google 列印「格式設定 → 對齊 → 橫向」相同）'],
  ['列印左邊界', 0.7, '英吋；只有「靠左」時使用'],
  ['水平微調', 0, '英吋；置中時整體往右移（正數）或往左移（負數），貼紙對位微調用'],
  [SUPPLEMENT_KEY, false, '勾選後立即產生補單（手機也可以）'],
  ['試跑模式', true, 'LINE 訂單寫到「LINE試跑」，不會產單；確認準確後取消勾選，改寫入出貨清單'],
  ['合併等待分鐘', 10, '客戶停止傳訊幾分鐘後，把連續訊息合併成一段處理'],
  ['強制合併時間', '15:50', '這個時間到當日截止之間，不等待、直接處理所有訊息'],
  ['接近截止提醒分鐘', 30, '截止前幾分鐘內下的單標成待確認'],
  ['寄回提醒天數', 7, '追蹤事項「等待寄回」（回收、保固寄回）建立後幾天還沒收到，就在信裡提醒；之後每天提醒一次直到處理'],
  ['追蹤提醒天數', 2, '追蹤事項「待處理」（要轉帳、折抵、補給）幾天沒處理就在信裡提醒；之後每天提醒一次直到處理'],
  ['記錄回收', true, '「XX回收電力盒*N」寫入主檔「N月電力盒回收統計」（日期、客戶、數量）；備註「折貨款」且未打勾的，下次產單自動折抵'],
  ['自動寫入庫存管理', true, '產單後把出庫（含 10+1 特贈）接在主檔「庫存管理」最後面，建檔人員為「系統」；不會修改既有資料'],
  ['新客戶價格組合', 'A', '新客戶建檔草稿的預設價格組合'],
  ['新客戶要工具價格組合', 'B', '新客戶第一張訂單要工具時'],
  ['新客戶要發票價格組合', 'D(稅外加)', '新客戶不用工具但要統編發票時'],
  ['本公司人員', '', '公司同事的 LINE 名稱（逗號分隔），例如：李宗光,Jessica Tsai。他們在群組講的話不當訂單；他們私訊官方帳號替店家下單時，自動用「業務代訂」逐則判斷店家'],
  ['AI判讀', false, '勾選後，規則判斷不了的訊息交給 Claude 判讀（需先設定金鑰）'],
  ['AI模型', 'claude-haiku-5-5', 'claude-haiku-5-5（便宜、快）或 claude-opus-5-5（較準、約貴 40 倍）'],
  ['AI思考強度', 'low', 'low / medium / high'],
  ['AI比較模型', '', '「AI 模型比較」時要一起比較的第二個模型；空白＝只測「AI模型」'],
  ['AI每月上限美元', 5, '本月 AI 估計費用超過這個金額就停止呼叫，改由客服判斷；0＝不限制（費用明細見「AI使用紀錄」）']
];

/* ───────────── 選單與觸發 ───────────── */

function onOpen() {
  var ui = SpreadsheetApp.getUi();
  ui.createMenu('華暉出貨')
    .addItem('🧰 開啟工作台（確認訂單、店家、補單都在這裡）', 'menuWorkbench')
    .addItem('📖 使用說明', 'menuHelp')
    .addSeparator()
    .addItem('🖨 補印今天的出貨單（10:00 後新增的訂單）', 'menuSupplement')
    .addItem('🔄 立刻整理 LINE 訊息（不用等 5 分鐘）', 'menuProcessLine')
    .addItem('🔢 取得下一個單據編號（手打出貨單時）', 'reserveOrderNo')
    .addSeparator()
    .addSubMenu(ui.createMenu('🧪 測試（管理者）')
      .addItem('解析測試（貼訊息試辨識）', 'runParseTest')
      .addItem('AI 判讀測試（解析測試的訊息）', 'menuCompareModels')
      .addItem('AI 連線測試', 'menuTestAi'))
    .addSubMenu(ui.createMenu('⚙ 維護（管理者）')
      .addItem('重新產生今日主批次（10:00 沒產單時）', 'menuMainBatch')
      .addItem('同步廠商清冊', 'syncVendors')
      .addItem('更新國定假日', 'menuRefreshHolidays')
      .addItem('整理 LINE帳號對照', 'menuTidyBindings')
      .addItem('清除重複的 LINE 訂單', 'menuDedupeOrders')
      .addItem('把某天的 LINE 訂單移回 LINE試跑（誤關試跑模式時）', 'menuMoveToTrial')
      .addItem('整理表格外觀', 'menuFormatSheets')
      .addItem('清理產單暫存試算表', 'cleanupTempSheets')
      .addItem('設定金鑰（LINE／Claude）', 'menuSetKeys')
      .addItem('初始化／修復工作表與排程', 'menuSetup'))
    .addToUi();
}

/** 給第一次使用的同事看的說明 */
function menuHelp() {
  var html = '<div style="font-family:Arial,\'Noto Sans TC\',sans-serif;font-size:14px;line-height:1.7">' +
    '<p style="background:#e3ebf8;padding:8px 10px;border-radius:6px">💡 最簡單的方式：選單「華暉出貨 → <b>🧰 開啟工作台</b>」，' +
    '待確認的訂單、店家、新客戶、補單都在裡面，用按鈕處理即可。下面是直接在表格操作的方式，兩種都可以。</p>' +
    '<h3 style="margin:0 0 8px">每天只要做這些</h3>' +
    '<ol>' +
    '<li><b>照常回 LINE。</b>系統每 5 分鐘自動把訂單整理進「出貨清單」。</li>' +
    '<li><b>10:00</b> 自動產生出貨單／貨運單 PDF 並寄 Email → 列印、出貨。</li>' +
    '<li><b>10:00 之後每小時</b>，有<b>新的</b>需要確認或補單才會收到 Email（通知過的不會重複）：<ul>' +
    '<li>「出貨清單」黃色＝<b>待確認</b>：核對店家、型號、數量（都可下拉選），沒問題就勾最右邊「確認」。</li>' +
    '<li>問要不要<b>補單</b>：需要就按選單「補印今天的出貨單」。</li></ul></li>' +
    '<li><b>LINE帳號對照</b>：新的 LINE 帳號下單時，系統用 LINE 名稱比對廠商清冊的聯絡人，先填好店家；' +
    '核對後勾「<b>確認店家</b>」，這個帳號的訂單才會進出貨清單。不是經銷店家就勾「非經銷」。</li>' +
    '<li><b>新客戶待建檔</b>：補齊資料後勾「確認建檔」，會寫進主檔廠商清冊並綁定 LINE。</li>' +
    '</ol>' +
    '<h3 style="margin:12px 0 8px">狀態代表什麼</h3>' +
    '<ul><li>待出貨：10:00 會產單</li><li>待確認：系統不確定，請核對後勾「確認」</li><li>已產單：已印過</li>' +
    '<li>已手打／暫緩／取消：不會產單</li></ul>' +
    '<p style="color:#666">「測試」「維護」選單是管理者用的，平常不用按。</p></div>';
  SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput(html).setWidth(560).setHeight(560), '華暉出貨：使用說明');
}

function menuMainBatch() { showResult_(runBatch_('主批次', { manual: true })); }
function menuSupplement() { showResult_(runBatch_('補單', { manual: true })); }

/** 每 5 分鐘：處理 LINE 訊息；10:00 主批次（寄產單信）；之後每小時有新的待處理才寄；16:00 寄庫存登記完成 */
function tick() {
  var cfg = readConfig_();
  var now = new Date();
  var today = fmtDate_(now);
  var hm = Utilities.formatDate(now, TZ, 'HH:mm');
  var props = PropertiesService.getScriptProperties();
  try { processLine_(false); } catch (err) { console.error('LINE 訊息處理失敗', err); }
  MEMO = {};
  wbWarm_(); // 先把工作台的資料讀好放快取，打開就不用等
  if (!Core.isShippingDay(today, readHolidays_(), truthy_(cfg['週六出貨']))) return;

  if (hm >= cfg['主批次時間'] && props.getProperty('archiveDone') !== today) {
    props.setProperty('archiveDone', today);
    try { archiveLog_(30); } catch (err) { console.error('封存失敗', err); }
  }
  // 主動寄信只有三種：10:00 產單信（主批次）→ 之後每小時，有「新的」需要處理才寄 → 16:00 庫存登記完成，之後等隔天
  var mainDone = props.getProperty('mainDone') === today;
  var cutoff = cfg['當日截止時間'] || '16:00';
  if (mainDone && hm >= cutoff && props.getProperty('dayEndDone') !== today) {
    props.setProperty('dayEndDone', today);
    try { dayEndMail_(today); } catch (err) { console.error('16:00 確認信失敗', err); }
    return;
  }
  var slot = today + '|' + hm.slice(0, 2);
  if (mainDone && hm.slice(0, 2) > String(cfg['主批次時間']).slice(0, 2) && hm < cutoff && props.getProperty('confirmSlot') !== slot) {
    props.setProperty('confirmSlot', slot);
    try { hourlyConfirmMail_(today, hm); } catch (err) { console.error('每小時確認信失敗', err); }
  }
  if (hm >= cfg['主批次時間'] && props.getProperty('mainDone') !== today) {
    // 先標記，失敗時只寄一次失敗通知，不會每 5 分鐘重試；可用選單手動重跑
    props.setProperty('mainDone', today);
    runBatch_('主批次', {});
    return;
  }
}

/** 可安裝的 onEdit：勾選「產生補單」 */
function onEditInstalled(e) {
  var r = e.range;
  if (r.getSheet().getName() === NEW_SHEET && r.getColumn() <= NC['確認建檔'] + 1 && r.getLastColumn() >= NC['確認建檔'] + 1) {
    handleNewCustomerEdit_(r);
    return;
  }
  if (r.getSheet().getName() === SHEET.ORDERS && r.getColumn() <= COL['確認'] + 1 && r.getLastColumn() >= COL['確認'] + 1) {
    handleConfirmEdit_(r);
    return;
  }
  if (r.getSheet().getName() === LINE_SHEET.BIND && r.getColumn() === 7 && r.getRow() > 1 && r.getValue() === true) {
    closeDraftAsNonDealer_(r.getSheet().getRange(r.getRow(), 1).getValue());
    return;
  }
  if (r.getSheet().getName() === LINE_SHEET.BIND && r.getColumn() === BIND_OK && r.getRow() > 1 && r.getValue() === true) {
    confirmBinding_(r.getSheet(), r.getRow());
    return;
  }
  if (r.getSheet().getName() !== SHEET.CONFIG || r.getColumn() !== 2) return;
  if (r.getSheet().getRange(r.getRow(), 1).getValue() !== SUPPLEMENT_KEY || r.getValue() !== true) return;
  r.setValue(false);
  var res = runBatch_('補單', { manual: true });
  r.setNote(Utilities.formatDate(new Date(), TZ, 'MM/dd HH:mm') + ' ' + res.message);
}

/* ───────────── 批次 ───────────── */

function runBatch_(type, opts) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { ok: false, message: '另一個批次正在執行，請稍後再試' };
  var ss = SpreadsheetApp.getActive();
  var tmpSheets = [];
  OUTPUT_TMP_ = [];
  var t0 = Date.now(), tl = t0, laps = [];
  var lap = function (n) { var x = Date.now(); laps.push(n + ' ' + ((x - tl) / 1000).toFixed(1)); tl = x; };
  try {
    var cfg = readConfig_();
    // 廠商清冊 30 分鐘內同步過就不再同步（新客戶建檔時會立刻同步）
    var props = PropertiesService.getScriptProperties();
    if (cfg['主檔試算表ID'] && Date.now() - Number(props.getProperty('vendorSyncAt') || 0) > 30 * 60000) syncVendors();
    lap('同步廠商');
    var today = fmtDate_(new Date());
    var orders = readOrders_();
    var built = Core.buildGroups(orders.rows, {
      today: today,
      vendors: readVendorNames_(),
      products: readProducts_(),
      combos: readCombos_(),
      eligible: splitList_(cfg['10+1適用型號']), giftExcept: Core.parseGiftExcept(cfg['10+1例外'])
    });
    writeRowMessages_(orders, built.errors);
    // 工作台「單一店家列印」：只產這幾家
    if (opts.stores && opts.stores.length) built.groups = built.groups.filter(function (g) { return opts.stores.indexOf(g.store) >= 0; });

    if (!built.groups.length) {
      var msg = type + '：今日無待出貨訂單' + (built.errors.length ? '（另有 ' + built.errors.length + ' 筆資料有誤，請看「系統訊息」欄）' : '') +
        '\n\n診斷：' + Core.describeDiagnosis(Core.diagnose(orders.rows, today), today);
      if (!opts.manual || built.errors.length) notifyQuiet_('【出貨】' + today + ' ' + type + '：今日無待出貨訂單', '<p>' + esc_(msg).replace(/\n/g, '<br>') + '</p>', []);
      return { ok: true, message: msg };
    }

    // 重印：整張單的每一列原本就有批次編號（已產單後被改回待出貨）→ 不再寫庫存、不再折抵回收
    var byId = {};
    orders.rows.forEach(function (r) { byId[r.id] = r; });
    built.groups.forEach(function (g) { g.reprint = g.rowIds.every(function (id) { return byId[id] && byId[id].batch; }); });
    var fresh = built.groups.filter(function (g) { return !g.reprint; });
    var recycleNote = truthy_(cfg['記錄回收']) && mainIds_()[0] ? applyRecycleCredits_(fresh) : '';
    lap('讀取回收');
    var batchId = Core.nextBatchId(today, readBatchIds_());
    var state = { month: String(cfg['單據編號月份'] || ''), last: Number(cfg['單據編號最後流水號']) || 0 };
    built.groups.forEach(function (g) {
      var r = Core.nextOrderNo(state, today);
      g.orderNo = r.orderNo; state = r.state;
    });

    var base = cfg['輸出資料夾ID'] ? DriveApp.getFolderById(cfg['輸出資料夾ID']) : DriveApp.getRootFolder();
    var folder = subfolder_(base, today.slice(0, 7)); // 每月一個資料夾，例如 2026-11
    var name = batchId + '_' + type;
    var invParams = printParams_(mustSheet_(SHEET.INVOICE), Number(cfg['出貨單列印欄數']) || 9, cfg['出貨單縮放比例'], cfg);
    var lblParams = printParams_(mustSheet_(SHEET.LABEL), Number(cfg['貨運單列印欄數']) || 9, cfg['貨運單縮放比例'], cfg);
    // 出貨單與貨運單的寬度、縮放一樣時，放進同一份試算表一次匯出：一個 PDF（先出貨單、後貨運單），列印只要按一次
    var mergeOn = /^(是|TRUE|Y|YES|1)$/i.test(String(cfg['合併出貨單與貨運單']).trim());
    var merge = mergeOn && invParams === lblParams;
    var mergeNote = mergeOn && !merge ? '（出貨單和貨運單的欄寬或縮放比例不同，分成兩個 PDF）' : '';
    var invSS = buildInvoices_(ss, built.groups, today, cfg, tmpSheets);
    lap('出貨單 ' + built.groups.length + ' 家');
    var lblSS = buildLabels_(ss, built.groups.map(function (g) { return g.store; }), cfg, tmpSheets, merge ? invSS : null);
    lap('貨運單');
    var invPdf, lblPdf = null;
    if (merge) {
      invPdf = folder.createFile(exportBlob_(invSS.getId(), 'pdf', invParams).setName('出貨單+貨運單_' + name + '.pdf'));
    } else {
      // 兩份 PDF 同時匯出
      var blobs = exportPdfs_([[invSS.getId(), invParams], [lblSS.getId(), lblParams]]);
      invPdf = folder.createFile(blobs[0].setName('出貨單_' + name + '.pdf'));
      lblPdf = folder.createFile(blobs[1].setName('貨運單_' + name + '.pdf'));
    }
    lap('匯出PDF');
    var url = function (f) { return f ? f.getUrl() : ''; };
    var attachments = [invPdf, lblPdf].filter(Boolean).map(function (f) { return f.getBlob(); });

    // 全部成功才寫回：編號、訂單狀態、批次紀錄
    setConfig_('單據編號月份', state.month);
    setConfig_('單據編號最後流水號', state.last);
    markGenerated_(orders, built.groups, batchId);
    ss.getSheetByName(SHEET.BATCHES).appendRow([
      batchId, new Date(), type, built.groups.length,
      built.groups.map(function (g) { return g.orderNo; }).join(', '),
      url(invPdf), url(lblPdf), '',
      Session.getEffectiveUser().getEmail(), '', '',
      built.groups.map(function (g) { return g.store; }).join('|') // 店家順序＝出貨單 PDF 的頁序（合併列印用）
    ]);
    var batchRow = ss.getSheetByName(SHEET.BATCHES).getLastRow();

    try { markRecycleUsed_(fresh, today); } catch (e) { recycleNote += '<p>⚠ 回收統計備註註明失敗，請手動註明已折抵：' + esc_(e && e.message || e) + '</p>'; }
    var ledgerNote = recycleNote;
    if (truthy_(cfg['自動寫入庫存管理']) && mainIds_()[0]) {
      try {
        ledgerNote += fresh.length ? '<p>已寫入主檔「庫存管理」' + appendLedger_(fresh, today, batchId, cfg) + ' 列（建檔人員：系統）。</p>' : '';
        var re = built.groups.filter(function (g) { return g.reprint; }).map(function (g) { return g.store; });
        if (re.length) ledgerNote += '<p>重印：' + re.map(esc_).join('、') + '（之前已產單），沒有再寫入庫存管理、沒有再折抵回收。</p>';
      }
      catch (e) { ledgerNote = '<p>⚠ 寫入庫存管理失敗，請手動登記：' + esc_(e && e.message || e) + '</p>'; }
    }
    // 工作台「一鍵列印」不寄信（PDF 直接開啟）；排程與其他入口照常寄出
    // 單已經產好了：寄信失敗不能讓整批算失敗（否則會以為沒產單又重產），只回報原因
    lap('寫庫存管理');
    addDayLedger_('<p><b>' + type + ' ' + batchId + '</b>（' + built.groups.length + ' 家店）：</p>' + (ledgerNote || '<p>沒有設定自動寫入庫存管理。</p>'));
    var mailError = '';
    try {
      if (!opts.noMail) {
        notify_('【出貨】' + today + ' ' + type + ' ' + batchId + '：' + built.groups.length + ' 家店',
          summaryHtml_(built, batchId, ss.getUrl()) + ledgerNote, attachments);
        // 已寄出＝已列印：之後「一鍵列印」不會再把這批印一次
        markPrinted_(today, 'inv', built.groups.map(function (g, i) { return batchId + '#' + i; }));
        markPrinted_(today, 'lbl', built.groups.map(function (g, i) { return batchId + '#' + i; }));
      }
      else if (/⚠/.test(ledgerNote)) notify_('【出貨】' + today + ' ' + type + ' ' + batchId + '：主檔寫入結果', ledgerNote, []);
    } catch (e) { mailError = String(e && e.message || e); console.error(mailError); }
    if (!opts.noMail) lap('寄信');
    var perf = ((Date.now() - t0) / 1000).toFixed(1) + ' 秒：' + laps.join('、');
    console.log(type + ' ' + batchId + ' 耗時 ' + perf);
    try { ss.getSheetByName(SHEET.BATCHES).getRange(batchRow, 11).setValue(perf); } catch (e) { /* 只是紀錄 */ }
    return { ok: true, perf: perf, batchId: batchId, inv: url(invPdf), lbl: url(lblPdf), mailError: mailError,
      message: type + ' ' + batchId + ' 完成：' + built.groups.length + ' 家店' + mergeNote +
        (mailError ? '；⚠ ' + mailError + '，PDF 可直接開啟列印' : opts.noMail ? '' : '，PDF 已寄到 ' + notifyTo_()) };
  } catch (err) {
    try { notify_('【出貨】產單失敗', '<p>' + type + ' 產單失敗，訂單狀態與單據編號都沒有變更。</p><pre>' + esc_(err && err.stack || err) + '</pre>', []); } catch (x) { console.error(x); }
    throw err;
  } finally {
    tmpSheets.forEach(function (s) { try { ss.deleteSheet(s); } catch (e) { /* 已刪除 */ } });
    // 產 PDF 用的暫存試算表用完就丟進垃圾桶（30 天內可從垃圾桶還原）
    OUTPUT_TMP_.forEach(function (id) { try { DriveApp.getFileById(id).setTrashed(true); } catch (e) { /* 已刪除 */ } });
    OUTPUT_TMP_ = [];
    lock.releaseLock();
  }
}

/** 每家店：複製模板 → 填值 → 跨表公式轉成值 → 一張工作表（第一聯＋第二聯同一頁） */
function buildInvoices_(ss, groups, today, cfg, tmpSheets) {
  var tpl = mustSheet_(SHEET.INVOICE);
  var out = newOutput_(ss, '出貨單_' + today + '_' + Date.now());
  var page = Core.parseRowRange(cfg['出貨單列印列']);
  var lastCol = Number(cfg['出貨單列印欄數']) || 9;
  var lastRow = Math.max(page.end, 70);
  // 要清空的欄位：模板上有公式的不清（每家店都一樣，先判斷一次，不用每張單重讀）
  var clearCells = splitList_(cfg['出貨單清空欄位']).filter(function (a) { return !tpl.getRange(a).getFormula(); });
  var dateText = today.replace(/-/g, '/'); // 以文字寫入，由試算表依自身時區解析成日期，不受腳本時區影響

  groups.forEach(function (g, i) {
    var tmp = tpl.copyTo(ss).setName('_tmp_inv_' + i + '_' + Date.now());
    tmpSheets.push(tmp);
    tmp.getRange('L3').setValue(dateText);
    tmp.getRange('M3').setValue(g.store);
    tmp.getRange('H5').setValue(g.orderNo);
    if (clearCells.length) tmp.getRangeList(clearCells).clearContent(); // 清掉上一張單留下的手動輸入（例如折讓金額）
    if (g.discount > 0) tmp.getRange('B17').setValue(g.discount);
    if (g.paid > 0) tmp.getRange('E17').setValue(g.paid);
    var cd = [], h = [];
    for (var k = 0; k < Core.INVOICE_MAX_LINES; k++) {
      var line = g.lines[k];
      cd.push(line ? [line.product, line.qty] : ['', '']);
      h.push([line ? line.note : '']);
    }
    tmp.getRange('C9:D15').setValues(cd);
    tmp.getRange('H9:H15').setValues(h);
    SpreadsheetApp.flush();
    freezeCrossSheet_(tmp, lastRow, tmp.getLastColumn()); // 含 N3 價格組合
    if (g.priceCombo) { tmp.getRange('N3').setValue(g.priceCombo); SpreadsheetApp.flush(); } // 這張單指定的價格組合（例如開發票）
    // 記下各行小計與收款條件，產單成功後寫入庫存管理
    var calc = tmp.getRange('C9:G15').getValues();
    g.pay = tmp.getRange('E4').getDisplayValue();
    g.lines.forEach(function (l, k) { l.subtotal = calc[k] ? calc[k][4] : ''; });

    var s = tmp.copyTo(out).setName((i + 1) + '_' + g.store);
    freezeAll_(s, page, lastCol);
    showOnly_(s, page, lastCol);
  });
  dropDefaultSheet_(out);
  return out;
}

/** 貨運單：每 6 家一張模板（L3:L8），每 3 家一頁 */
function buildLabels_(ss, stores, cfg, tmpSheets, into) {
  var tpl = mustSheet_(SHEET.LABEL);
  var out = into || newOutput_(ss, '貨運單_' + Date.now()); // into：接在出貨單後面（合併成一個 PDF）
  var pages = [Core.parseRowRange(cfg['貨運單第一頁列']), Core.parseRowRange(cfg['貨運單第二頁列'])];
  var lastRow = Math.max(pages[0].end, pages[1].end);
  var lastCol = Number(cfg['貨運單列印欄數']) || 9;

  Core.chunkLabels(stores).forEach(function (chunk, ci) {
    var tmp = tpl.copyTo(ss).setName('_tmp_lbl_' + ci + '_' + Date.now());
    tmpSheets.push(tmp);
    var names = [];
    for (var k = 0; k < Core.LABELS_PER_SHEET; k++) names.push([chunk[k] || '']);
    tmp.getRange('L3:L8').setValues(names);
    SpreadsheetApp.flush();
    freezeCrossSheet_(tmp, lastRow, tmp.getLastColumn());
    for (var p = 0; p < Core.labelPagesFor(chunk.length); p++) {
      var s = tmp.copyTo(out).setName('標籤_' + (ci * 2 + p + 1));
      applyFont_(s, pages[p], lastCol, '', truthy_(cfg['貨運單粗體']));
      showOnly_(s, pages[p], lastCol);
    }
  });
  dropDefaultSheet_(out);
  return out;
}

/**
 * 產單用的新試算表：地區設定、時區、主題字型都跟原本的試算表一樣。
 * 新建的試算表預設地區可能不是台灣，中文字會被換成別的字型，所以要先對齊。
 */
var OUTPUT_TMP_ = [];

function newOutput_(ss, name) {
  var out = SpreadsheetApp.create(name);
  OUTPUT_TMP_.push(out.getId());
  out.setSpreadsheetLocale(ss.getSpreadsheetLocale());
  out.setSpreadsheetTimeZone(ss.getSpreadsheetTimeZone());
  try {
    var theme = ss.getSpreadsheetTheme();
    if (theme) {
      var t = out.resetSpreadsheetTheme();
      t.setFontFamily(theme.getFontFamily());
    }
  } catch (e) { /* 主題不支援時沿用預設 */ }
  return out;
}

/** 出貨單列印範圍內的公式全部轉成值（匯出時不會重算出不同結果，例如 DATEVALUE） */
function freezeAll_(sheet, page, lastCol) {
  var rng = sheet.getRange(page.start, 1, page.end - page.start + 1, lastCol);
  var f = rng.getFormulas();
  if (!f.some(function (r) { return r.some(String); })) return;
  rng.setValues(rng.getValues());
}

/** 出庫紀錄接在主檔「庫存管理」最後一筆資料之後（只寫入空白列） */
function appendLedger_(groups, today, batchId, cfg) {
  var sh = mainSS_().getSheetByName('庫存管理');
  if (!sh) throw new Error('主檔找不到「庫存管理」');
  var p = today.split('-').map(Number);
  var date = new Date(p[0], p[1] - 1, p[2]);
  var eligible = splitList_(cfg['10+1適用型號']);
  var rows = [];
  groups.forEach(function (g) {
    rows = rows.concat(Core.ledgerRows({ store: g.store, orderNo: g.orderNo, lines: g.lines }, date, { eligible: eligible, giftExcept: Core.parseGiftExcept(cfg['10+1例外']), pay: g.pay, batchId: batchId }));
  });
  if (!rows.length) return 0;
  var data = sh.getRange(1, 1, sh.getLastRow(), 11).getValues();
  var last = 0;
  data.forEach(function (r, i) { if (String(r[0]).trim() || String(r[2]).trim() || String(r[3]).trim()) last = i + 1; });
  var target = last + 1;
  if (target + rows.length - 1 <= data.length) {
    var busy = data.slice(target - 1, target - 1 + rows.length).some(function (r) { return r.some(function (v) { return String(v).trim() !== ''; }); });
    if (busy) throw new Error('庫存管理第 ' + target + ' 列之後不是空白，為避免覆蓋資料已停止');
  }
  sh.getRange(target, 1, rows.length, 11).setValues(rows);
  return rows.length;
}

/**
 * 16:00 統整時：出貨清單裡今天出貨、狀態改成「已手打」的訂單，一併寫進主檔「庫存管理」
 * 寫過的列在「批次」欄註記「手打登記」，之後不會重複寫；只處理出貨日是今天的列（不回頭補以前的）
 */
function ledgerManual_(today) {
  var cfg = readConfig_();
  if (!truthy_(cfg['自動寫入庫存管理']) || !mainIds_()[0]) return '';
  var orders = readOrders_();
  var picked = orders.rows.filter(function (r) { return r.status === '已手打' && !r.batch && r.shipDate === today && r.store && r.product; });
  if (!picked.length) return '';
  var built = Core.buildGroups(picked.map(function (r) { return Object.assign({}, r, { status: '待出貨' }); }), {
    today: today, vendors: readVendorNames_(), products: readProducts_(),
    eligible: splitList_(cfg['10+1適用型號']), giftExcept: Core.parseGiftExcept(cfg['10+1例外'])
  });
  var pay = {};
  vendorRows_().forEach(function (r) { var n = String(r[2]).trim(); if (n) pay[n] = String(r[15] || '').trim(); });
  var noById = {};
  picked.forEach(function (r) { noById[r.id] = r.orderNo; });
  built.groups.forEach(function (g) {
    // 有在「單據編號」欄填手打的編號就用它，沒填寫「手打」
    var nos = g.rowIds.map(function (id) { return noById[id]; }).filter(String);
    g.orderNo = nos.length ? nos.filter(function (x, i) { return nos.indexOf(x) === i; }).join('、') + '（手打）' : '手打';
    g.pay = pay[g.store] || '';
  });
  var html = '';
  if (built.groups.length) {
    var n = appendLedger_(built.groups, today, '手打-' + today.replace(/-/g, ''), cfg);
    var ok = {};
    built.groups.forEach(function (g) { g.rowIds.forEach(function (id) { ok[id] = 1; }); });
    var tag = '手打登記 ' + today.slice(5).replace('-', '/');
    orders.rows.forEach(function (r) { if (ok[r.id]) orders.sheet.getRange(r.rowIndex, COL['批次'] + 1).setValue(tag); });
    html += '<p>已把手打的單寫入主檔「庫存管理」' + n + ' 列：' + built.groups.map(function (g) { return esc_(g.store); }).join('、') + '（小計留白；單據編號欄有填的會一起寫入）。</p>';
  }
  if (built.errors.length) html += '<p>⚠ 以下手打的單資料有誤，沒有寫入庫存管理，請手動登記：' + built.errors.map(function (e) { return esc_(e.message); }).join('；') + '</p>';
  return html;
}

/** 手打出貨單時：取號並記錄，避免與系統撞號 */
function reserveOrderNo() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { showResult_({ message: '系統正在產單，請稍後再試' }); return; }
  try {
    var cfg = readConfig_();
    var r = Core.nextOrderNo({ month: String(cfg['單據編號月份'] || ''), last: Number(cfg['單據編號最後流水號']) || 0 }, fmtDate_(new Date()));
    setConfig_('單據編號月份', r.state.month);
    setConfig_('單據編號最後流水號', r.state.last);
    showResult_({ message: '這張手打出貨單請用：\n\n' + r.orderNo + '\n\n（已記錄，系統下一張會自動接續）' });
  } finally { lock.releaseLock(); }
}

function subfolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

/** 清掉之前版本留下的產單暫存試算表（只比對系統產生的檔名格式） */
function cleanupTempSheets() {
  var re = /^(出貨單_\d{4}-\d{2}-\d{2}_\d{10,}|貨運單_\d{10,})$/;
  var it = DriveApp.searchFiles("mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false and 'me' in owners and (title contains '出貨單_' or title contains '貨運單_')");
  var n = 0;
  while (it.hasNext()) {
    var f = it.next();
    if (re.test(f.getName())) { f.setTrashed(true); n++; }
  }
  showResult_({ message: '已把 ' + n + ' 個暫存試算表移到垃圾桶（30 天內可還原）。PDF 檔不受影響。' });
}

/** 只把引用其他工作表（廠商清冊）的公式轉成值；同表公式（價格、聯單、圖片）保留 */
function freezeCrossSheet_(sheet, lastRow, lastCol) {
  var rng = sheet.getRange(1, 1, lastRow, lastCol);
  var formulas = rng.getFormulas(), values = rng.getValues();
  for (var r = 0; r < formulas.length; r++) {
    for (var c = 0; c < formulas[r].length; c++) {
      if (formulas[r][c] && formulas[r][c].indexOf('!') >= 0) {
        sheet.getRange(r + 1, c + 1).setValue(values[r][c]);
      }
    }
  }
  SpreadsheetApp.flush();
}

/** 列印時只顯示指定列與欄（隱藏的列欄不會出現在 PDF）；列印範圍外的浮動圖片移除 */
/** 只套用在產出的 PDF，不會改到模板 */
function applyFont_(sheet, page, lastCol, font, bold) {
  var rng = sheet.getRange(page.start, 1, page.end - page.start + 1, lastCol);
  if (String(font || '').trim()) rng.setFontFamily(String(font).trim());
  if (bold) rng.setFontWeight('bold');
}

function showOnly_(sheet, page, lastCol) {
  sheet.getImages().forEach(function (img) {
    var a = img.getAnchorCell();
    if (a.getColumn() > lastCol || a.getRow() < page.start || a.getRow() > page.end) img.remove();
  });
  var maxR = sheet.getMaxRows(), maxC = sheet.getMaxColumns();
  if (maxC > lastCol) sheet.hideColumns(lastCol + 1, maxC - lastCol);
  if (page.start > 1) sheet.hideRows(1, page.start - 1);
  if (maxR > page.end) sheet.hideRows(page.end + 1, maxR - page.end);
}

/**
 * 固定縮放比例：PDF 匯出只能「符合寬度」，所以用欄寬算出右邊界，
 * 讓 A～I 欄縮放後剛好等於指定比例（A4 寬 8.27 英吋，96 像素＝1 英吋）。
 */
function printParams_(tplSheet, lastCol, pct, cfg) {
  var px = 0;
  for (var c = 1; c <= lastCol; c++) px += tplSheet.getColumnWidth(c);
  var scale = (Number(pct) || 68) / 100;
  var tb = Number(cfg['列印上下邊界']);
  if (isNaN(tb)) tb = 0.75;
  var contentW = px * scale / 96; // 縮放後內容寬度（英吋）
  var left;
  if (String(cfg['水平對齊']).trim() === '靠左') {
    left = Number(cfg['列印左邊界']);
    if (isNaN(left)) left = 0.7;
  } else {
    // 置中：左右留白相同，再加上微調
    left = (8.27 - contentW) / 2 + (Number(cfg['水平微調']) || 0);
  }
  var right = 8.27 - left - contentW;
  if (left < 0 || right < 0) throw new Error('縮放 ' + pct + '% 時內容超出紙張，請調小縮放比例或水平微調');
  return 'size=A4&portrait=true&scale=2&top_margin=' + tb + '&bottom_margin=' + tb +
    '&left_margin=' + left.toFixed(3) + '&right_margin=' + right.toFixed(3) + '&horizontal_alignment=CENTER&vertical_alignment=TOP';
}

/** 多份 PDF 同時匯出（UrlFetchApp.fetchAll 平行送出） */
function exportPdfs_(list) {
  var token = ScriptApp.getOAuthToken();
  var reqs = list.map(function (x) {
    return { url: 'https://docs.google.com/spreadsheets/d/' + x[0] + '/export?format=pdf&gridlines=false&printtitle=false&sheetnames=false&pagenum=UNDEFINED&fzr=false&' + (x[1] || ''),
      headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true };
  });
  return UrlFetchApp.fetchAll(reqs).map(function (res, i) {
    if (res.getResponseCode() === 200) return res.getBlob();
    // 同時匯出偶爾會被限流（429）：改成一份一份重試
    Utilities.sleep(1500);
    return exportBlob_(list[i][0], 'pdf', list[i][1]);
  });
}

function exportBlob_(ssId, format, params) {
  var url = 'https://docs.google.com/spreadsheets/d/' + ssId + '/export?format=' + format +
    (format === 'pdf' ? '&gridlines=false&printtitle=false&sheetnames=false&pagenum=UNDEFINED&fzr=false&' + (params || '') : '');
  var res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('匯出 ' + format + ' 失敗：HTTP ' + res.getResponseCode());
  return res.getBlob();
}

/* ───────────── 讀寫工作表 ───────────── */

/**
 * 同一次執行內重複讀取的資料只讀一次（每次執行開始時自動清空）
 * 寫入時記得更新：setConfig_ 會同步更新、syncVendors 會清掉廠商快取
 */
var MEMO = {};
function memo_(key, fn) {
  if (!Object.prototype.hasOwnProperty.call(MEMO, key)) MEMO[key] = fn();
  return MEMO[key];
}
function memoClear_(key) { delete MEMO[key]; }

function readConfig_() { return memo_('cfg', readConfigRaw_); }

function readConfigRaw_() {
  var vals = sheetRows_(mustSheet_(SHEET.CONFIG), 2);
  var cfg = {};
  CONFIG_DEFAULTS.forEach(function (d) { cfg[d[0]] = d[1]; });
  vals.forEach(function (r) {
    if (!r[0]) return;
    var v = r[1];
    if (isDate_(v)) v = Utilities.formatDate(v, TZ, r[0].indexOf('時間') >= 0 ? 'HH:mm' : 'yyyy-MM');
    cfg[r[0]] = v;
  });
  return cfg;
}

function setConfig_(key, value) {
  var sh = mustSheet_(SHEET.CONFIG);
  var keys = sh.getRange(1, 1, sh.getLastRow(), 1).getValues();
  for (var i = 0; i < keys.length; i++) {
    if (keys[i][0] === key) {
      var cell = sh.getRange(i + 1, 2);
      if (key === '單據編號月份') cell.setNumberFormat('@');
      cell.setValue(value);
      if (MEMO.cfg) MEMO.cfg[key] = value;
      return;
    }
  }
  sh.appendRow([key, value, '']);
}

function readOrders_(prefetched) {
  var sh = mustSheet_(SHEET.ORDERS);
  var data = prefetched || (sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, ORDER_HEADERS.length).getValues() : []);
  var n = data.length;
  var changedIds = false;
  var rows = data.map(function (r, i) {
    if (!r[COL['訂單ID']] && r[COL['店家']]) { r[COL['訂單ID']] = Utilities.getUuid().slice(0, 8); changedIds = true; }
    if (!r[COL['狀態']] && r[COL['店家']]) { r[COL['狀態']] = '待出貨'; changedIds = true; }
    var d = r[COL['出貨日']];
    return {
      id: String(r[COL['訂單ID']]),
      rowIndex: i + 2,
      shipDate: isDate_(d) ? fmtDate_(d) : Core.normalizeDate(d),
      store: String(r[COL['店家']] || '').trim(),
      product: String(r[COL['型號']] || '').trim(),
      qty: r[COL['數量']],
      pin8: r[COL['8pin數']],
      note: String(r[COL['附註']] || '').trim(),
      priceCombo: String(r[COL['價格組合']] || '').trim(),
      discount: r[COL['折讓金額']],
      paid: r[COL['已收金額']],
      status: String(r[COL['狀態']] || '').trim(),
      batch: String(r[COL['批次']] || '').trim(),
      orderNo: String(r[COL['單據編號']] || '').trim()
    };
  });
  if (changedIds) {
    sh.getRange(2, COL['訂單ID'] + 1, n, 1).setValues(data.map(function (r) { return [r[COL['訂單ID']]]; }));
    sh.getRange(2, COL['狀態'] + 1, n, 1).setValues(data.map(function (r) { return [r[COL['狀態']]]; }));
  }
  return { sheet: sh, rows: rows };
}

function writeRowMessages_(orders, errors) {
  var msgById = {};
  errors.forEach(function (e) { msgById[e.rowId] = e.message; });
  if (!orders.rows.length) return;
  var col = orders.sheet.getRange(2, COL['系統訊息'] + 1, orders.rows.length, 1);
  var current = col.getValues();
  col.setValues(orders.rows.map(function (r, i) {
    if (msgById[r.id]) return ['⚠ ' + msgById[r.id]];
    return [r.status === '待出貨' ? '' : current[i][0]];
  }));
}

function markGenerated_(orders, groups, batchId) {
  var byId = {};
  orders.rows.forEach(function (r) { byId[r.id] = r; });
  groups.forEach(function (g) {
    g.rowIds.forEach(function (id) {
      var row = byId[id].rowIndex;
      orders.sheet.getRange(row, COL['狀態'] + 1).setValue('已產單');
      orders.sheet.getRange(row, COL['批次'] + 1, 1, 2).setValues([[batchId, g.orderNo]]);
      orders.sheet.getRange(row, COL['系統訊息'] + 1).setValue(g.duplicateVendor ? '⚠ 廠商清冊有同名店家，已套用第一筆資料，請核對' : '');
    });
  });
}

/** 廠商清冊：只採用 A 欄有序號的店家（沒有序號的視為停用或重複資料） */
function readVendorInfo_() { return memo_('vendors', readVendorInfoRaw_); }

function readVendorInfoRaw_() {
  return vendorRows_()
    .filter(function (r) { return String(r[0]).trim() !== '' && !isNaN(Number(r[0])) && String(r[2]).trim(); })
    .map(function (r) { return { no: Number(r[0]), name: String(r[2]).trim(), contact: String(r[3]).trim(), address: String(r[4]).trim(), phone: String(r[5]).trim() }; });
}

/** 廠商清冊整張（同一次執行只讀一次；工作台的收款條件也從這裡取） */
function vendorRows_() { return memo_('vendorRows', function () { return sheetRows_(mustSheet_(SHEET.VENDORS), 16); }); }

function readVendorNames_() {
  return readVendorInfo_().map(function (v) { return v.name; });
}

/** 出貨單 O3:P103（價格組合、型號）一次讀 */
function invoiceLists_() { return memo_('invoiceOP', function () { return mustSheet_(SHEET.INVOICE).getRange('O3:P103').getValues(); }); }

function readCombos_() {
  return invoiceLists_().map(function (r) { return String(r[0]).trim(); }).filter(String);
}

function readProducts_() { return memo_('products', readProductsRaw_); }

function readProductsRaw_() {
  return invoiceLists_().map(function (r) { return String(r[1]).trim(); }).filter(String);
}

/** 不出貨日＝「假日」工作表 A 欄（公司額外休假）＋自動抓的國定假日 */
function readHolidays_() { return memo_('holidays', readHolidaysRaw_); }

function readHolidaysRaw_() {
  var sh = mustSheet_(SHEET.HOLIDAYS);
  var manual = sh.getLastRow() < 2 ? [] : sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues()
    .map(function (r) { return isDate_(r[0]) ? fmtDate_(r[0]) : Core.normalizeDate(r[0]); }).filter(String);
  if (!truthy_(readConfig_()['自動國定假日'])) return manual;
  var auto = [];
  try { auto = autoHolidays_().map(function (h) { return h.date; }); } catch (e) { console.error('國定假日讀取失敗', e); }
  return manual.concat(auto);
}

var TW_CAL_URL = 'https://cdn.jsdelivr.net/gh/ruyut/TaiwanCalendar/data/';

/**
 * 今年與明年的國定假日：存在指令碼屬性，7 天更新一次；抓不到就沿用上次的資料
 * （明年的日曆通常年中才公布，還沒公布時不影響今年）
 */
function autoHolidays_(force) {
  var props = PropertiesService.getScriptProperties();
  var y = Number(Utilities.formatDate(new Date(), TZ, 'yyyy'));
  var all = [], changed = false;
  [y, y + 1].forEach(function (year) {
    var key = 'twHol' + year;
    var saved = null;
    try { saved = JSON.parse(props.getProperty(key) || 'null'); } catch (e) { saved = null; }
    var stale = !saved || force || Date.now() - (saved.at || 0) > 7 * 86400000;
    if (stale) {
      var got = null;
      try {
        var res = UrlFetchApp.fetch(TW_CAL_URL + year + '.json', { muteHttpExceptions: true });
        if (res.getResponseCode() === 200) got = Core.parseTwCalendar(JSON.parse(res.getContentText()));
      } catch (e) { console.error('國定假日下載失敗', year, e); }
      if (got && got.length) { saved = { at: Date.now(), days: got }; changed = true; }
      else if (saved) saved.at = Date.now() - 6 * 86400000; // 失敗：明天再試
      else saved = { at: Date.now() - 6 * 86400000, days: [] };
      props.setProperty(key, JSON.stringify(saved));
    }
    all = all.concat(saved.days || []);
  });
  if (changed || force) showAutoHolidays_(all);
  return all;
}

/** 在「假日」工作表 D～E 欄顯示系統自動抓的國定假日（只供查看） */
function showAutoHolidays_(list) {
  var sh = SpreadsheetApp.getActive().getSheetByName(SHEET.HOLIDAYS);
  if (!sh) return;
  var last = Math.max(sh.getLastRow(), 2);
  sh.getRange(1, 4, last, 2).clearContent();
  sh.getRange(1, 4, 1, 2).setValues([['國定假日（系統自動，不用填）', '名稱']]).setFontWeight('bold');
  if (list.length) sh.getRange(2, 4, list.length, 2).setValues(list.map(function (h) { return [h.date, h.name]; })).setFontColor('#6b7280');
  else sh.getRange(2, 4).setValue('（尚未取得，請按「華暉出貨 → 更新國定假日」）');
}

function menuRefreshHolidays() {
  var list = autoHolidays_(true);
  showResult_({ message: list.length ? '已取得 ' + list.length + ' 個國定假日／補假（顯示在「假日」工作表 D～E 欄）' : '目前抓不到國定假日資料，請稍後再試；這段期間請在 A 欄手動填國定假日' });
}

function readBatchIds_() {
  var sh = mustSheet_(SHEET.BATCHES);
  if (sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().map(function (r) { return String(r[0]); });
}

/** 從主檔同步廠商清冊（只同步值） */
function mainIds_() {
  return String(readConfig_()['主檔試算表ID'] || '').split(/[,，\s]+/).map(function (x) { return x.trim(); }).filter(String);
}

/** 主檔只開一次（同一次執行內共用） */
function mainSS_() {
  return memo_('mainSS', function () {
    var id = mainIds_()[0];
    if (!id) throw new Error('請先在「設定」填入主檔試算表ID');
    return SpreadsheetApp.openById(id);
  });
}

function syncVendors() {
  delete MEMO.vendors; // 同步後重新讀取
  var id = mainIds_()[0];
  if (!id) throw new Error('請先在「設定」填入主檔試算表ID');
  var src = mainSS_().getSheetByName(SHEET.VENDORS);
  if (!src) throw new Error('主檔找不到「廠商清冊」工作表');
  var values = src.getRange(1, 1, src.getLastRow(), src.getLastColumn()).getValues();
  if (values.length < 2) throw new Error('主檔廠商清冊是空的，已停止同步（避免清掉這裡的資料）');
  var dst = mustSheet_(SHEET.VENDORS);
  if (dst.getMaxColumns() < values[0].length) dst.insertColumnsAfter(dst.getMaxColumns(), values[0].length - dst.getMaxColumns());
  if (dst.getMaxRows() < values.length) dst.insertRowsAfter(dst.getMaxRows(), values.length - dst.getMaxRows());
  // 先寫入新資料，再清掉多出來的舊列與舊欄（過程中不會有空白的時候）
  dst.getRange(1, 1, values.length, values[0].length).setValues(values);
  var oldRows = dst.getLastRow(), oldCols = dst.getLastColumn();
  if (oldRows > values.length) dst.getRange(values.length + 1, 1, oldRows - values.length, Math.max(oldCols, 1)).clearContent();
  if (oldCols > values[0].length) dst.getRange(1, values[0].length + 1, values.length, oldCols - values[0].length).clearContent();
  delete MEMO.vendorRows;
  PropertiesService.getScriptProperties().setProperty('vendorSyncAt', String(Date.now()));
}

/* ───────────── 訊息解析（第二階段的規則層，先提供測試用） ───────────── */

function readAliases_() { return memo_('aliases', readAliasesRaw_); }

function readAliasesRaw_() {
  var sh = SpreadsheetApp.getActive().getSheetByName(SHEET.ALIASES);
  if (!sh || sh.getLastRow() < 2) return Parser.DEFAULT_ALIASES;
  return sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues()
    .filter(function (r) { return String(r[0]).trim() && String(r[1]).trim(); })
    .map(function (r) { return { alias: String(r[0]).trim(), product: String(r[1]).trim(), pin: Number(r[2]) || 0 }; });
}

/** 歷史訂單：出貨清單 ＋（有設定主檔時）主檔「庫存管理」的出庫紀錄 */
function readHistory_() {
  var hist = readOrders_().rows
    .filter(function (r) { return r.store && r.product; })
    .map(function (r) { return { store: r.store, product: r.product, qty: r.qty, date: r.shipDate }; });
  mainIds_().forEach(function (id) {
    try {
      var sh = SpreadsheetApp.openById(id).getSheetByName('庫存管理');
      if (!sh || sh.getLastRow() <= 2) return;
      // A 日期、C 出庫、D 商品名稱、E 數量、G 出貨渠道、H 客戶名稱
      sh.getRange(3, 1, sh.getLastRow() - 2, 8).getValues().forEach(function (r) {
        if (r[2] !== '出庫' || !r[7] || !r[3] || r[6] === '特贈') return;
        hist.push({ store: String(r[7]).trim(), product: String(r[3]).trim(), qty: r[4], date: isDate_(r[0]) ? fmtDate_(r[0]) : Core.normalizeDate(r[0]) });
      });
    } catch (e) { console.error('讀取主檔歷史失敗 ' + id, e); }
  });
  return hist;
}

/** 主檔「分析表單」AA 欄起：每家店各型號累計數量（多個主檔加總） */
function readTopTable_() {
  var byStore = {}, headers = [];
  mainIds_().forEach(function (id) {
    try {
      var sh = SpreadsheetApp.openById(id).getSheetByName('分析表單');
      if (!sh || sh.getLastRow() < 4) return;
      var data = sh.getRange(3, 27, sh.getLastRow() - 2, 8).getValues(); // AA:AH，第 3 列是型號標題
      var head = data[0].slice(1).map(function (h) { return String(h).trim(); });
      data.slice(1).forEach(function (r) {
        var store = String(r[0]).trim();
        if (!store || store === '總和') return;
        byStore[store] = byStore[store] || {};
        head.forEach(function (h, i) {
          if (!h || h === '總和') return;
          if (headers.indexOf(h) < 0) headers.push(h);
          byStore[store][h] = (byStore[store][h] || 0) + (Number(r[i + 1]) || 0);
        });
      });
    } catch (e) { console.error('讀取分析表單失敗 ' + id, e); }
  });
  return { headers: headers, rows: Object.keys(byStore).map(function (st) { return [st].concat(headers.map(function (h) { return byStore[st][h] || 0; })); }) };
}

/** 模糊品項（小電池／10+1）的建議：先查上一筆，沒有再用累計最常買的型號 */
/**
 * opts.small：訊息寫的是「小電池／小電／備用電池／電池」→ 只從 GPB 系列找（不會是 DCB-6000 直流電力盒）
 * opts.skip：同一則訊息已經寫出的型號（例：「直流電力盒3個、小電池3顆」的小電池不會是直流）
 */
function suggestVague_(store, ctx, opts) {
  opts = opts || {};
  var skip = opts.skip || [];
  var bad = function (p) { return skip.indexOf(p) >= 0 || (opts.small && /DCB|直流/i.test(p)); };
  var prefer = splitList_(ctx.cfg['10+1適用型號']).filter(function (p) { return !bad(p); });
  var exclude = { test: function (p) { return /工具|起子|批頭|線組/.test(p) || bad(p); } };
  ctx.history = ctx.history || readHistory_();
  var same = Parser.consistentProduct(store, ctx.history, prefer, 3, exclude);
  if (same) return { product: same, why: '最近 3 筆訂單（都是 ' + same + '）', consistent: true };
  var sug = Parser.suggestFromHistory(store, ctx.history, exclude, prefer);
  if (sug) return { product: sug.product, why: '上一筆訂單（' + sug.date + '）' };
  ctx.top = ctx.top || readTopTable_();
  var top = Parser.topProduct(store, ctx.top, prefer);
  return top ? { product: top, why: '這家店累計最常買的型號' } : null;
}

/** 解析測試手填的店家（可能是簡稱）→ 廠商清冊上的完整店名 */
function resolveStoreInput_(name) {
  if (!name) return '';
  var vendors = readVendorNames_();
  return Core.resolveVendor(name, vendors) || Parser.matchStore(name, readVendorInfo_()) || name;
}

/** 把品項整理成可比對的文字：型號×數量（8pin n），依型號排序 */
function itemsKey_(items) {
  return (items || []).map(function (it) { return it.product + '×' + it.qty + (it.pin8 ? '(8pin' + it.pin8 + ')' : ''); }).sort().join(', ');
}

/**
 * 解析測試表的每則訊息，分別交給兩個模型判讀，並與「正確答案」比對。
 * 一次最多處理 15 則（避免超過執行時間），已有結果的列會略過；要重跑請清空 K～P 欄。
 */
function menuCompareModels() {
  var cfg = readConfig_();
  if (!PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY')) { showResult_({ message: '請先用「設定金鑰」貼上 Claude 金鑰' }); return; }
  var sh = ensureSheet_(SHEET.PARSE_TEST, PARSE_HEADERS);
  sh.getRange(1, 1, 1, PARSE_HEADERS.length).setValues([PARSE_HEADERS]).setFontWeight('bold');
  var n = sh.getLastRow() - 1;
  if (n < 1) { showResult_({ message: '請先在「解析測試」A 欄貼上客戶訊息（一格一段），I 欄可填正確答案' }); return; }
  var models = [String(cfg['AI模型'] || 'claude-haiku-5-5').trim(), String(cfg['AI比較模型'] || '').trim()].filter(String);
  var base = { aliases: readAliases_(), products: unique_(readProducts_()), history: null };
  var data = sh.getRange(2, 1, n, PARSE_HEADERS.length).getValues();
  var done = 0, score = [0, 0], graded = 0, cost = [0, 0], started = Date.now();
  for (var i = 0; i < data.length && done < 15 && Date.now() - started < 270000; i++) {
    var text = String(data[i][0]).trim();
    if (!text || String(data[i][10]).trim()) continue;
    var store = resolveStoreInput_(String(data[i][1]).trim());
    var expected = String(data[i][8]).trim();
    var expKey = expected ? itemsKey_(Parser.parse(expected, { aliases: base.aliases }).items) : '';
    var out = [];
    var blobs = [];
    var link = String(data[i][16] || '').trim();
    if (link) {
      var fid = (link.match(/[-\w]{25,}/) || [])[0];
      try { if (fid) blobs.push(DriveApp.getFileById(fid).getBlob()); } catch (e) { out.push('', '❌ 圖片讀取失敗：請確認連結是雲端硬碟檔案且你有權限', ''); }
    }
    models.forEach(function (m, k) {
      var c = Object.assign({}, base, { cfg: Object.assign({}, cfg, { 'AI模型': m }) });
      var r = askClaude_(text, [], c, store, blobs);
      if (r.error) { out.push(m, '❌ ' + r.error, ''); return; }
      var key = itemsKey_(r.items);
      cost[k] += r.cost;
      out.push(r.model, (key || '（無品項）') + (r.concerns.length ? '\n疑點：' + r.concerns.join('；') : ''), Math.round(r.cost * 10000) / 10000);
      if (expKey) { if (key === expKey) score[k]++; out[out.length - 2] = (key === expKey ? '✅ ' : '❌ ') + out[out.length - 2]; }
    });
    while (out.length < 6) out.push('');
    out = out.slice(0, 6);
    var verdict = !expKey ? '（未填正確答案）' : (out[1].indexOf('✅') === 0 ? 'A對' : 'A錯') + (models[1] ? '／' + (out[4].indexOf('✅') === 0 ? 'B對' : 'B錯') : '');
    if (expKey) graded++;
    sh.getRange(i + 2, 10, 1, 7).setValues([out.concat([verdict])]);
    done++;
  }
  sh.getRange(2, 11, n, 1).setWrap(true);
  sh.getRange(2, 14, n, 1).setWrap(true);
  var msg = '本次比較 ' + done + ' 則訊息\n\n' +
    'A：' + models[0] + (graded ? '　答對 ' + score[0] + '/' + graded : '') + '　費用 US$' + cost[0].toFixed(4) +
    (models[1] ? '\nB：' + models[1] + (graded ? '　答對 ' + score[1] + '/' + graded : '') + '　費用 US$' + cost[1].toFixed(4) : '') +
    (done === 15 ? '\n\n還有沒比較的訊息，請再執行一次。' : '') +
    '\n\n在 I 欄填正確答案就能自動評分；要重跑某一列，清空那一列的 J～P 欄。';
  showResult_({ message: msg });
}

function runParseTest() {
  var sh = ensureSheet_(SHEET.PARSE_TEST, PARSE_HEADERS);
  var n = sh.getLastRow() - 1;
  if (n < 1) { showResult_({ message: '請在「解析測試」A 欄貼上客戶訊息（一格一段對話），再執行一次' }); return; }
  var aliases = readAliases_(), today = fmtDate_(new Date());
  var history = null;
  var kindText = { order: '✅ 明確訂單', unclear: '⚠ 待確認', not_order: '— 不是訂單' };
  var input = sh.getRange(2, 1, n, 3).getValues();
  var out = input.map(function (r) {
    if (!String(r[0]).trim()) return ['', '', '', '', ''];
    var res = Parser.parse(r[0], { aliases: aliases, hasImage: r[2] === true, today: today });
    var sug = '';
    if (res.vague && String(r[1]).trim()) {
      history = history || { cfg: readConfig_() };
      var st = resolveStoreInput_(String(r[1]).trim());
      var h = mainIds_().length ? suggestVague_(st, history) : null;
      sug = !mainIds_().length ? '未設定主檔試算表ID，無法查歷史訂單' :
        h ? h.product + '（' + h.why + (st !== String(r[1]).trim() ? '；店家：' + st : '') + '）' : '查無「' + st + '」的歷史訂單';
    }
    return [
      kindText[res.kind],
      res.items.map(function (it) { return it.product + ' × ' + it.qty + (it.pin8 ? '（8pin ' + it.pin8 + '）' : ''); }).join('\n'),
      res.notes.join('、'),
      res.reasons.join('\n'),
      sug
    ];
  });
  sh.getRange(2, 4, n, 5).setValues(out);
  showResult_({ message: '解析完成：' + out.filter(function (o) { return o[0]; }).length + ' 筆' });
}

/* ───────────── 初始化 ───────────── */

/**
 * 初始化：每個步驟各自執行，某一步出錯也會繼續做完其他步驟，最後列出結果。
 * 從 Apps Script 編輯器執行時，結果會顯示在下方「執行記錄」。
 */
function setup() {
  var results = [];
  var step = function (name, fn) {
    try { fn(); results.push('✅ ' + name); }
    catch (e) { results.push('❌ ' + name + '：' + (e && e.message || e)); console.error(name, e && e.stack || e); }
  };
  step('建立工作表、設定、排程', setupCore_);
  step('追蹤事項工作表', setupTrackSheet_);
  formatSheets_().forEach(function (r) { results.push(r); });
  var text = '版本：' + (typeof APP_VERSION !== 'undefined' ? APP_VERSION : '開發版') + '\n' + results.join('\n');
  console.log(text);
  return text;
}

function menuSetup() { showResult_({ message: setup() }); }

function setupCore_() {
  var ss = SpreadsheetApp.getActive();
  ss.setSpreadsheetTimeZone(TZ);
  [SHEET.INVOICE, SHEET.LABEL, SHEET.VENDORS].forEach(function (n) {
    if (!ss.getSheetByName(n)) throw new Error('缺少「' + n + '」工作表：請從主檔用「複製到 → 現有試算表」複製過來，並把名稱改回「' + n + '」');
  });

  var cfg = ensureSheet_(SHEET.CONFIG, ['項目', '值', '說明']);
  var obsolete = ['確認郵件開始時間', '確認郵件結束時間', '輸出Excel', 'Excel字型', '輸出PDF', '待確認提醒時間', '出貨單第一聯列', '出貨單第二聯列', '列印欄數', '出貨單PDF參數', '貨運單PDF參數', '出貨單列印設定', '貨運單列印設定', 'PDF字型', '出貨單字型', '貨運單字型'];
  // 舊版預設的貨運單欄數 10 改為 9（A～I）
  for (var rj = 2; rj <= cfg.getLastRow(); rj++) {
    if (cfg.getRange(rj, 1).getValue() === '貨運單列印欄數' && Number(cfg.getRange(rj, 2).getValue()) === 10) cfg.getRange(rj, 2, 1, 2).setValues([[9, 'A～I 欄']]);
  }
  for (var ri = cfg.getLastRow(); ri >= 2; ri--) {
    if (obsolete.indexOf(cfg.getRange(ri, 1).getValue()) >= 0) cfg.deleteRow(ri);
  }
  var existing = cfg.getLastRow() > 1 ? cfg.getRange(2, 1, cfg.getLastRow() - 1, 1).getValues().map(function (r) { return r[0]; }) : [];
  CONFIG_DEFAULTS.forEach(function (d) { if (existing.indexOf(d[0]) < 0) cfg.appendRow(d); });
  var keys = cfg.getRange(1, 1, cfg.getLastRow(), 1).getValues();
  keys.forEach(function (k, i) {
    if ([SUPPLEMENT_KEY, '週六出貨', '歷史一致自動判定', '自動國定假日', '試跑模式', 'AI判讀', '貨運單粗體', '自動寫入庫存管理', '記錄回收'].indexOf(k[0]) >= 0) cfg.getRange(i + 1, 2).insertCheckboxes();
    if (k[0] === '單據編號月份' || String(k[0]).indexOf('時間') >= 0) cfg.getRange(i + 1, 2).setNumberFormat('@');
  });

  var orders = ensureSheet_(SHEET.ORDERS, ORDER_HEADERS);
  // 舊版工作表補上新增的欄位標題（只加在最後，不移動既有資料）
  var have = orders.getRange(1, 1, 1, Math.max(orders.getLastColumn(), 1)).getValues()[0];
  ORDER_HEADERS.forEach(function (h, i) {
    if (have[i] !== h) {
      if (have[i]) throw new Error('「出貨清單」第 ' + (i + 1) + ' 欄標題應為「' + h + '」，目前是「' + have[i] + '」，請勿移動欄位順序');
      orders.getRange(1, i + 1).setValue(h).setFontWeight('bold');
    }
  });
  orders.getRange(2, COL['折讓金額'] + 1, orders.getMaxRows() - 1, 2).setNumberFormat('#,##0');
  var maxR = orders.getMaxRows() - 1;
  orders.getRange(2, COL['出貨日'] + 1, maxR, 1).setNumberFormat('yyyy-mm-dd')
    .setDataValidation(SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(false).build());
  orders.getRange(2, COL['店家'] + 1, maxR, 1).setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInRange(ss.getSheetByName(SHEET.VENDORS).getRange('C2:C'), true).setAllowInvalid(false).build());
  orders.getRange(2, COL['型號'] + 1, maxR, 1).setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInRange(ss.getSheetByName(SHEET.INVOICE).getRange('P3:P103'), true).setAllowInvalid(false).build());
  orders.getRange(2, COL['價格組合'] + 1, maxR, 1).setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInRange(ss.getSheetByName(SHEET.INVOICE).getRange('O3:O103'), true).setAllowInvalid(false)
    .setHelpText('空白＝用廠商清冊的價格組合；要開發票選 D(稅外加)').build());
  orders.getRange(2, COL['狀態'] + 1, maxR, 1).setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInList(STATUSES, true).setAllowInvalid(false).build());
  orders.setFrozenRows(1);

  var bh = ensureSheet_(SHEET.BATCHES, BATCH_HEADERS);
  bh.getRange(1, 1, 1, BATCH_HEADERS.length).setValues([BATCH_HEADERS]).setFontWeight('bold');
  var al = ensureSheet_(SHEET.ALIASES, ALIAS_HEADERS);
  if (al.getLastRow() < 2) {
    al.getRange(2, 1, Parser.DEFAULT_ALIASES.length, 3).setValues(Parser.DEFAULT_ALIASES.map(function (a) { return [a.alias, a.product, a.pin || '']; }));
  } else {
    var haveAlias = al.getRange(2, 1, al.getLastRow() - 1, 1).getValues().map(function (r) { return String(r[0]).trim().toUpperCase(); });
    Parser.DEFAULT_ALIASES.forEach(function (a) {
      if (Parser.ADDED_ALIASES.indexOf(a.alias) >= 0 && haveAlias.indexOf(a.alias.toUpperCase()) < 0) al.appendRow([a.alias, a.product, a.pin || '']);
    });
  }
  var pt = ensureSheet_(SHEET.PARSE_TEST, PARSE_HEADERS);
  pt.getRange(1, 1, 1, PARSE_HEADERS.length).setValues([PARSE_HEADERS]).setFontWeight('bold');
  pt.getRange(2, 3, pt.getMaxRows() - 1, 1).insertCheckboxes();
  pt.getRange(2, 1, pt.getMaxRows() - 1, 8).setWrap(true).setVerticalAlignment('top');
  var hol = ensureSheet_(SHEET.HOLIDAYS, ['日期', '說明']);
  hol.getRange(1, 1, 1, 2).setValues([['額外休假日（國定假日、週六日不用填）', '說明']]).setFontWeight('bold');
  try { autoHolidays_(true); } catch (e) { console.error('國定假日', e); }
  var lg = ensureSheet_(LINE_SHEET.LOG, LOG_HEADERS);
  lg.getRange(1, 1, 1, LOG_HEADERS.length).setValues([LOG_HEADERS]).setFontWeight('bold');
  lg.setFrozenRows(1);
  var trial = ensureSheet_(LINE_SHEET.TRIAL, ORDER_HEADERS);
  trial.setFrozenRows(1);
  trial.getRange(2, COL['出貨日'] + 1, trial.getMaxRows() - 1, 1).setNumberFormat('yyyy-mm-dd');
  var bind = ensureSheet_(LINE_SHEET.BIND, BIND_HEADERS);
  bind.getRange(1, 1, 1, BIND_HEADERS.length).setValues([BIND_HEADERS]).setFontWeight('bold');
  bind.setFrozenRows(1);
  if (bind.getMaxRows() > 1) bind.getRange(2, 7, bind.getMaxRows() - 1, 1).insertCheckboxes();
  bind.getRange(2, 3, bind.getMaxRows() - 1, 1).setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInRange(ss.getSheetByName(SHEET.VENDORS).getRange('C2:C'), true).setAllowInvalid(false).build());

  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('onEditInstalled').forSpreadsheet(ss).onEdit().create();
  return '完成';
}

/* ───────────── 通知 ───────────── */

/** 通知信箱：可填多個（逗號、頓號、分號、空白分隔都可以） */
function notifyTo_() {
  var list = String(readConfig_()['通知Email'] || '').split(/[\s,，、;；]+/).filter(function (x) { return /@/.test(x); });
  return list.length ? list.join(',') : Session.getEffectiveUser().getEmail();
}

/** 提醒類的信：寄不出去只記錄，不中斷訊息整理或排程 */
function notifyQuiet_(subject, html, attachments) {
  try { notify_(subject, html, attachments); return true; } catch (e) { console.error(e && e.message || e); return false; }
}

function notify_(subject, html, attachments) {
  var to = notifyTo_();
  try {
    MailApp.sendEmail({ to: to, subject: subject, htmlBody: html, attachments: attachments, name: '華暉出貨自動化' });
  } catch (e) {
    var msg = String(e && e.message || e);
    var left = -1;
    try { left = MailApp.getRemainingDailyQuota(); } catch (x) { /* 讀不到額度 */ }
    if (left === 0 || /too many times|額度|quota/i.test(msg)) throw new Error('寄信失敗：今天的寄信額度已用完（Google 每天約可寄 100 封，明天會恢復）');
    if (/invalid email|無效/i.test(msg)) throw new Error('寄信失敗：通知Email「' + to + '」格式不正確，請到「設定」修正');
    if (/permission|授權|authoriz/i.test(msg)) throw new Error('寄信失敗：還沒授權寄信，請從選單執行任一功能並按「允許」');
    throw new Error('寄信失敗（收件人 ' + to + (left >= 0 ? '，今天還可寄 ' + left + ' 封' : '') + '）：' + msg);
  }
}

function summaryHtml_(built, batchId, url) {
  var warn = built.groups.filter(function (g) { return g.duplicateVendor; })
    .map(function (g) { return '<li>' + esc_(g.store) + '：廠商清冊有同名店家，已套用第一筆資料，請核對</li>'; }).join('');
  return '<p>批次 ' + batchId + '，附件為出貨單與貨運單 PDF，列印時請選「實際大小／100%」。</p>' +
    groupsTable_(built.groups) + (warn ? '<p>⚠ 請注意：</p><ul>' + warn + '</ul>' : '') +
    errorsHtml_(built.errors) + '<p><a href="' + url + '">開啟華暉出貨自動化</a></p>';
}

function groupsTable_(groups) {
  return '<table border="1" cellpadding="4" style="border-collapse:collapse"><tr><th>單據編號</th><th>店家</th><th>品項</th></tr>' +
    groups.map(function (g) {
      return '<tr><td>' + (g.orderNo || '（未編號）') + '</td><td>' + esc_(g.store) + '</td><td>' +
        g.lines.map(function (l) { return esc_(l.product + ' × ' + l.qty + (l.note ? '（' + l.note + '）' : '')); }).join('<br>') +
        (g.discount ? '<br>折讓 ' + g.discount : '') + (g.paid ? '<br>已收 ' + g.paid : '') +
        '</td></tr>';
    }).join('') + '</table>';
}

function errorsHtml_(errors) {
  if (!errors.length) return '';
  return '<p>⚠ 以下 ' + errors.length + ' 筆資料有誤，沒有產單（請到「出貨清單」的系統訊息欄修正）：</p><ul>' +
    errors.map(function (e) { return '<li>' + esc_(e.rowId + '：' + e.message) + '</li>'; }).join('') + '</ul>';
}

/* ───────────── 工具 ───────────── */

/** 一次讀完整張表（不含標題列）：只呼叫一次試算表，比 getLastRow + getRange 快一倍；不足的欄補空白 */
function sheetRows_(sh, ncols) {
  if (!sh) return [];
  var v = sh.getDataRange().getValues();
  v.shift();
  if (!ncols) return v;
  return v.map(function (r) {
    while (r.length < ncols) r.push('');
    return r.length > ncols ? r.slice(0, ncols) : r;
  });
}

function mustSheet_(name) {
  var s = SpreadsheetApp.getActive().getSheetByName(name);
  if (!s) throw new Error('找不到工作表「' + name + '」，請先執行「初始化」');
  return s;
}

function ensureSheet_(name, headers) {
  var ss = SpreadsheetApp.getActive();
  var s = ss.getSheetByName(name) || ss.insertSheet(name);
  if (s.getLastRow() === 0) s.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  return s;
}

function dropDefaultSheet_(ss) {
  var first = ss.getSheets()[0];
  if (ss.getSheets().length > 1 && /^(Sheet1|工作表1)$/.test(first.getName())) ss.deleteSheet(first);
}

/** 試算表日期值；不用 instanceof，避免跨環境判斷失敗 */
function isDate_(v) { return Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime()); }

function fmtDate_(d) { return Utilities.formatDate(d, TZ, 'yyyy-MM-dd'); }

function splitList_(s) { return String(s || '').split(/[,，]/).map(function (x) { return x.trim(); }).filter(String); }
function truthy_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }
function esc_(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

function showResult_(res) {
  SpreadsheetApp.getUi().alert(res && res.message ? res.message : '完成');
}
