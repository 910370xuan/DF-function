/* 華暉出貨自動化：請整份貼進 Apps Script 的 Code.gs（取代原本內容）。由 scripts/bundle.js 產生，請勿手改。 */

var APP_VERSION = '2026-12-23 09:34';

/**
 * 純邏輯（不呼叫任何 Google 服務），Apps Script 與 Node 測試共用。
 * 日期一律使用 'YYYY-MM-DD' 字串（台灣時間）。
 */
var Core = (function () {
  var INVOICE_MAX_LINES = 7; // 出貨單 C9:C15
  var LABELS_PER_SHEET = 6; // 貨運單 L3:L8
  var LABELS_PER_PAGE = 3;

  /** 年份字母：2021=A … 2026=F、2027=G */
  function yearLetter(year) {
    var idx = year - 2021;
    if (idx < 0 || idx > 25) throw new Error('單據編號年份超出範圍：' + year);
    return String.fromCharCode(65 + idx);
  }

  /** 20B + 年份字母 + 月 2 碼 + 流水號 9 碼，例：20BF11000000047 */
  function formatOrderNo(dateStr, serial) {
    var p = parseDate(dateStr);
    return '20B' + yearLetter(p.y) + pad(p.m, 2) + pad(serial, 9);
  }

  /**
   * 依目前狀態取下一個編號；跨月（含跨年）流水號重新從 1 開始。
   * state: { month: 'YYYY-MM', last: Number }
   */
  function nextOrderNo(state, dateStr) {
    var month = dateStr.slice(0, 7);
    var last = state && state.month === month ? Number(state.last) || 0 : 0;
    var serial = last + 1;
    return { orderNo: formatOrderNo(dateStr, serial), state: { month: month, last: serial } };
  }

  function storeKey(name) {
    return String(name || '').replace(/[\(（][^\)）]*[\)）]/g, '').replace(/\s+/g, '').trim();
  }

  /**
   * 把店名對應到廠商清冊上現在的名稱：完全相同優先；否則去掉括號註記後只有一家相符時採用。
   * 例：綁定時是「信耀車業」，清冊改名「信耀車業(午後收貨)」→ 仍對得上。
   */
  function resolveVendor(name, vendors) {
    var n = String(name || '').trim();
    if (!n) return '';
    if ((vendors || []).indexOf(n) >= 0) return n;
    var key = storeKey(n), hits = [];
    (vendors || []).forEach(function (v) { if (storeKey(v) === key && hits.indexOf(v) < 0) hits.push(v); });
    return hits.length === 1 ? hits[0] : '';
  }

  /** 買十送一：同品項每 10 個送 1 個，不跨品項；同一天出貨的同型號先合併再計算 */
  function giftQty(qty, product, eligible, store, except) {
    if (eligible && eligible.length && eligible.indexOf(product) < 0) return 0;
    if (giftExcluded(store, product, except)) return 0;
    return Math.floor(Number(qty) / 10);
  }

  /**
   * 「10+1例外」設定：店名關鍵字:型號，多組用逗號或分號分隔；型號可用 / 分隔多個，省略＝這家店所有型號都不送
   * 例：森山:DCB-6000；格錸:DCB-6000；豪大:DCB-6000
   */
  function parseGiftExcept(s) {
    return String(s || '').split(/[,，;；\n]/).map(function (x) { return x.trim(); }).filter(String).map(function (x) {
      var m = x.split(/[:：]/);
      return { store: m[0].trim(), products: (m[1] || '').split(/[\/、]/).map(function (p) { return p.trim(); }).filter(String) };
    }).filter(function (e) { return e.store; });
  }

  function giftExcluded(store, product, except) {
    return (except || []).some(function (e) {
      return String(store || '').indexOf(e.store) >= 0 && (!e.products.length || e.products.indexOf(product) >= 0);
    });
  }

  /** 附註欄，沿用現有寫法，例：10+1/8P*2 */
  function buildNote(line, eligible, store, except) {
    var parts = [];
    var gift = giftQty(line.qty, line.product, eligible, store, except);
    if (gift > 0) parts.push(line.qty + '+' + gift);
    var pin8 = Number(line.pin8) || 0;
    if (pin8 > 0) parts.push('8P*' + pin8);
    if (line.note) parts.push(String(line.note).trim());
    return parts.join('/');
  }

  /**
   * 把出貨清單的列整理成「每家店一張出貨單」。
   * rows: [{id, shipDate, store, product, qty, pin8, note, status}]
   * opts: { today, vendors: [店名], products: [型號], eligible: [10+1 適用型號], giftExcept: parseGiftExcept(設定) }
   * 回傳 { groups: [{store, rowIds, lines:[{product, qty, note}]}], errors: [{rowId, message}] }
   */
  function buildGroups(rows, opts) {
    var vendorSet = toSet(opts.vendors), productSet = toSet(opts.products);
    var dupVendors = toSet(findDuplicates(opts.vendors || []));
    var byStore = {}, order = [], errors = [];

    rows.forEach(function (r) {
      if (r.status !== '待出貨') return;
      if (!r.shipDate || r.shipDate > opts.today) return;
      var canonical = resolveVendor(r.store, opts.vendors);
      if (canonical && canonical !== r.store) r = Object.assign({}, r, { store: canonical });
      opts_combos = opts.combos ? toSet(opts.combos) : null;
      var msg = validateRow(r, vendorSet, productSet);
      if (msg) { errors.push({ rowId: r.id, message: msg }); return; }
      if (!byStore[r.store]) { byStore[r.store] = []; order.push(r.store); }
      byStore[r.store].push(r);
    });

    var groups = [];
    order.forEach(function (store) {
      var list = byStore[store];
      var merged = mergeSameProduct(list);
      if (merged.length > INVOICE_MAX_LINES) {
        list.forEach(function (r) {
          errors.push({ rowId: r.id, message: '同一家店超過 ' + INVOICE_MAX_LINES + ' 行品項，出貨單放不下，請拆單或人工處理' });
        });
        return;
      }
      groups.push({
        store: store,
        duplicateVendor: !!dupVendors[store],
        rowIds: list.map(function (r) { return r.id; }),
        priceCombo: (list.filter(function (r) { return r.priceCombo; })[0] || {}).priceCombo || '',
        discount: sumAmount(list, 'discount'),
        paid: sumAmount(list, 'paid'),
        lines: merged.map(function (m) {
          return { product: m.product, qty: m.qty, note: buildNote(m, opts.eligible, store, opts.giftExcept) };
        })
      });
    });
    return { groups: groups, errors: errors };
  }

  /** 金額欄可空白；有填就必須是 0 以上的數字（可含千分位逗號） */
  function toAmount(v) {
    if (v === '' || v == null) return 0;
    var n = Number(String(v).replace(/[,，\s]/g, ''));
    return n;
  }

  function isAmount(v) {
    var n = toAmount(v);
    return !isNaN(n) && n >= 0;
  }

  /** 同一家店同一批的折讓／已收金額加總（填在任一列皆可） */
  function sumAmount(list, key) {
    return list.reduce(function (acc, r) { return acc + toAmount(r[key]); }, 0);
  }

  /** 同一天出貨、同一家店的同型號合併成一行，10+1 以合併後數量計算 */
  function mergeSameProduct(list) {
    var byProduct = {}, out = [];
    list.forEach(function (r) {
      var m = byProduct[r.product];
      if (!m) {
        m = byProduct[r.product] = { product: r.product, qty: 0, pin8: 0, notes: [] };
        out.push(m);
      }
      m.qty += Number(r.qty);
      m.pin8 += Number(r.pin8) || 0;
      var n = String(r.note || '').trim();
      if (n && m.notes.indexOf(n) < 0) m.notes.push(n);
    });
    return out.map(function (m) { return { product: m.product, qty: m.qty, pin8: m.pin8, note: m.notes.join('/') }; });
  }

  var opts_combos = null;
  function validateRow(r, vendorSet, productSet) {
    if (!r.store) return '缺少店家';
    if (!vendorSet[r.store]) return '店家不在廠商清冊：' + r.store;
    if (!r.product) return '缺少型號';
    if (!productSet[r.product]) return '型號不在出貨單價格表：' + r.product;
    var q = Number(r.qty);
    if (!(q > 0) || Math.floor(q) !== q) return '數量必須是正整數';
    var p8 = Number(r.pin8) || 0;
    if (p8 < 0 || p8 > q || Math.floor(p8) !== p8) return '8pin 數量不正確';
    if (r.priceCombo && opts_combos && !opts_combos[r.priceCombo]) return '價格組合不在出貨單價格表：' + r.priceCombo;
    if (!isAmount(r.discount)) return '折讓金額必須是 0 以上的數字';
    if (!isAmount(r.paid)) return '已收金額必須是 0 以上的數字';
    return '';
  }

  /**
   * 文字日期轉成 'YYYY-MM-DD'；接受 2026/11/17、2026-11-17、2026.11.17、民國 115/11/17。
   * 無法辨識回傳 ''。
   */
  function normalizeDate(s) {
    var m = String(s == null ? '' : s).trim().match(/^(\d{2,4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})$/);
    if (!m) return '';
    var y = Number(m[1]);
    if (m[1].length <= 3) y += 1911;
    var mo = Number(m[2]), d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
    return y + '-' + pad(mo, 2) + '-' + pad(d, 2);
  }

  /** 沒有產出任何出貨單時，說明每一列被略過的原因 */
  function diagnose(rows, today) {
    var out = { total: 0, byStatus: {}, noDate: 0, future: [], ready: 0 };
    rows.forEach(function (r) {
      if (!r.store && !r.product && !r.qty) return;
      out.total++;
      var st = r.status || '（空白）';
      out.byStatus[st] = (out.byStatus[st] || 0) + 1;
      if (r.status !== '待出貨') return;
      if (!r.shipDate) out.noDate++;
      else if (r.shipDate > today) out.future.push(r.shipDate);
      else out.ready++;
    });
    return out;
  }

  function describeDiagnosis(d, today) {
    if (!d.total) return '「出貨清單」工作表沒有讀到任何訂單列（請確認是填在「出貨清單」第 2 列以下，且有填店家）。';
    var parts = ['讀到 ' + d.total + ' 筆訂單列'];
    var st = Object.keys(d.byStatus).map(function (k) { return k + ' ' + d.byStatus[k] + ' 筆'; }).join('、');
    parts.push('狀態：' + st);
    if (d.noDate) parts.push(d.noDate + ' 筆「待出貨」沒有出貨日或日期格式無法辨識');
    if (d.future.length) parts.push(d.future.length + ' 筆出貨日在今天（' + today + '）之後：' + d.future.slice(0, 5).join('、'));
    return parts.join('；') + '。';
  }

  /**
   * 庫存管理出庫紀錄（照主檔「庫存管理」A～K 欄格式）：
   * 日期、入庫、出庫、商品名稱、數量、建檔人員、出貨渠道、客戶名稱、收款狀況、備註、實收金額
   * 每行品項一列；10+1 的贈品另起一列「特贈」。
   * g: { store, orderNo, lines:[{product, qty, subtotal}] }
   */
  function ledgerRows(g, date, opts) {
    opts = opts || {};
    var rows = [];
    g.lines.forEach(function (l) {
      rows.push([date, '', '出庫', l.product, l.qty, opts.staff || '系統', opts.channel || 'B2B廠商', g.store, opts.pay || '',
        '單據 ' + g.orderNo + (opts.batchId ? '／批次 ' + opts.batchId : ''), l.subtotal === '' || l.subtotal == null ? '' : Number(l.subtotal) || 0]);
      var gift = giftQty(l.qty, l.product, opts.eligible, g.store, opts.giftExcept);
      if (gift > 0) rows.push([date, '', '出庫', l.product, gift, opts.staff || '系統', '特贈', g.store, '', '10+1 贈品／單據 ' + g.orderNo, '']);
    });
    return rows;
  }

  /**
   * 主檔「N月電力盒回收統計」：在 A 欄找各月份區塊。
   * colA：A 欄值（由第 1 列起）→ [{ month, titleRow, headerRow, firstRow, subtotalRow }]（列號從 1 起）
   */
  function findRecycleBlocks(colA) {
    var blocks = [];
    for (var i = 0; i < colA.length; i++) {
      var m = String(colA[i] == null ? '' : colA[i]).match(/(\d{1,2})\s*月.*回收/);
      if (!m) continue;
      var b = { month: Number(m[1]), titleRow: i + 1, headerRow: i + 2, firstRow: i + 3, subtotalRow: 0 };
      for (var j = i + 2; j < colA.length; j++) {
        if (String(colA[j]).replace(/\s/g, '') === '小計') { b.subtotalRow = j + 1; break; }
        if (/(\d{1,2})\s*月.*回收/.test(String(colA[j]))) break;
      }
      blocks.push(b);
    }
    return blocks;
  }

  /**
   * 在「小計」上方插入一列後，小計公式的範圍不會自動包含新列（例如 SUM(C3:C13) 插在第 14 列）。
   * 把結尾是 lastRow 的範圍延伸到 lastRow + 1。
   */
  function extendRangeEnd(formula, lastRow) {
    return String(formula).replace(/(\$?[A-Z]{1,3}\$?)(\d+)(\s*:\s*)(\$?[A-Z]{1,3}\$?)(\d+)/g, function (all, c1, r1, sep, c2, r2) {
      return Number(r2) === lastRow ? c1 + r1 + sep + c2 + (lastRow + 1) : all;
    });
  }

  /** 依標題列找欄位位置（從 0 起），找不到為 -1 */
  function recycleColumns(header) {
    var find = function (re) { for (var i = 0; i < header.length; i++) if (re.test(String(header[i]))) return i; return -1; };
    return { date: find(/回收日期/), store: find(/客戶名稱/), qty: find(/完整版.*數量/), total: find(/總金額/), note: find(/備註/), done: find(/已匯款|已折抵|匯款\s*\/\s*折抵/) };
  }

  /**
   * 要在這次出貨單折抵的回收：備註含「折貨款」、打勾欄未勾、還沒被系統折抵過（備註沒有「已於」）
   * rows：[{ row, store, total, note, done }]
   */
  function recycleCredits(rows, store) {
    var key = storeKey(store);
    return rows.filter(function (r) {
      return r.store && storeKey(r.store) === key && /折貨款/.test(String(r.note)) && r.done !== true &&
        !/已於/.test(String(r.note)) && Number(r.total) > 0;
    });
  }

  /** 貨運單：每張工作表 6 格（2 頁 × 3 格），8 家 → [[6 家], [2 家]] → 3+3+2 頁 */
  function chunkLabels(stores) {
    var out = [];
    for (var i = 0; i < stores.length; i += LABELS_PER_SHEET) out.push(stores.slice(i, i + LABELS_PER_SHEET));
    return out;
  }

  function labelPagesFor(count) {
    return Math.ceil(count / LABELS_PER_PAGE);
  }

  function isShippingDay(dateStr, holidays, shipSaturday) {
    if (toSet(holidays)[dateStr]) return false;
    var p = parseDate(dateStr);
    var dow = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
    if (dow === 0) return false;
    if (dow === 6 && !shipSaturday) return false;
    return true;
  }

  /**
   * 行政院人事行政總處辦公日曆（TaiwanCalendar JSON）→ 平日放假的國定假日／補假
   * 一般週六、週日（沒有說明）不列入，由 isShippingDay 自己判斷；補行上班日也不列入
   * 例：[{ date: '20260101', week: '四', isHoliday: true, description: '開國紀念日' }, ...]
   */
  function parseTwCalendar(list) {
    var out = [];
    (list || []).forEach(function (x) {
      if (!x) return;
      var hol = x.isHoliday === true || x.isHoliday === 2 || /^(true|2|是)$/i.test(String(x.isHoliday));
      var name = String(x.description || x.name || '').trim();
      if (!hol || !name) return;
      var m = String(x.date || '').replace(/[\/\-]/g, '').match(/^(\d{4})(\d{2})(\d{2})$/);
      if (m) out.push({ date: m[1] + '-' + m[2] + '-' + m[3], name: name });
    });
    return out;
  }

  function addDays(dateStr, n) {
    var p = parseDate(dateStr);
    var d = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1, 2) + '-' + pad(d.getUTCDate(), 2);
  }

  function nextShippingDay(dateStr, holidays, shipSaturday) {
    var d = addDays(dateStr, 1);
    for (var i = 0; i < 30 && !isShippingDay(d, holidays, shipSaturday); i++) d = addDays(d, 1);
    return d;
  }

  /**
   * 推定出貨日：出貨日的截止時間前收到 → 當天；否則下一個出貨日。
   * 截止前 nearMinutes 分鐘內收到的標記為「接近截止」，請客服判斷。
   * opts: { holidays, shipSaturday, cutoff: '16:00', nearMinutes: 30 }
   */
  function inferShipDate(dateStr, hm, opts) {
    opts = opts || {};
    var cutoff = opts.cutoff || '16:00';
    var holidays = opts.holidays || [];
    var near = false, date;
    if (isShippingDay(dateStr, holidays, opts.shipSaturday) && hm < cutoff) {
      date = dateStr;
      var c = cutoff.split(':').map(Number), h = hm.split(':').map(Number);
      near = (c[0] * 60 + c[1]) - (h[0] * 60 + h[1]) <= (opts.nearMinutes == null ? 30 : opts.nearMinutes);
    } else {
      date = nextShippingDay(dateStr, holidays, opts.shipSaturday);
    }
    return { date: date, nearCutoff: near };
  }

  /**
   * 合併對話：同一位客戶最後一則訊息已安靜 quietMs 以上（或 force），整段送出解析。
   * msgs: [{userId, ts, ...}]（皆為未處理） → [{userId, msgs:[...] }]（依時間排序）
   */
  function readySegments(msgs, nowMs, quietMs, force) {
    var byUser = {}, order = [];
    msgs.forEach(function (m) {
      if (!byUser[m.userId]) { byUser[m.userId] = []; order.push(m.userId); }
      byUser[m.userId].push(m);
    });
    var out = [];
    order.forEach(function (u) {
      var list = byUser[u].slice().sort(function (a, b) { return a.ts - b.ts; });
      var last = list[list.length - 1].ts;
      if (force || nowMs - last >= quietMs) out.push({ userId: u, msgs: list });
    });
    return out;
  }

  /** 批次編號：YYYYMMDD-01、-02 … */
  function nextBatchId(dateStr, existingIds) {
    var prefix = dateStr.replace(/-/g, '') + '-';
    var max = 0;
    (existingIds || []).forEach(function (id) {
      if (String(id).indexOf(prefix) === 0) max = Math.max(max, Number(String(id).slice(prefix.length)) || 0);
    });
    return prefix + pad(max + 1, 2);
  }

  /** 補單詢問：同一組未產單訂單只問一次 */
  function pendingSignature(rowIds) {
    return rowIds.slice().sort().join(',');
  }

  function findDuplicates(names) {
    var seen = {}, dup = {};
    names.forEach(function (n) { if (!n) return; if (seen[n]) dup[n] = true; seen[n] = true; });
    return Object.keys(dup);
  }

  /** '1-35' → {start:1, end:35} */
  function parseRowRange(s) {
    var m = String(s).match(/^\s*(\d+)\s*-\s*(\d+)\s*$/);
    if (!m || Number(m[1]) > Number(m[2])) throw new Error('列範圍格式錯誤：' + s);
    return { start: Number(m[1]), end: Number(m[2]) };
  }

  function parseDate(s) {
    var m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) throw new Error('日期格式錯誤：' + s);
    return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  }

  function pad(n, w) {
    var s = String(n);
    if (s.length > w) throw new Error('數字超過 ' + w + ' 位：' + n);
    while (s.length < w) s = '0' + s;
    return s;
  }

  function toSet(arr) {
    var o = {};
    (arr || []).forEach(function (x) { if (x !== '' && x != null) o[x] = true; });
    return o;
  }

  /* ───── 追蹤事項（回收、保固、退換貨：不是訂單，但之後要轉帳、折抵或補給） ───── */
  var TRACK_OPEN = ['等待寄回', '待處理'];
  var RETURN_RE = /寄.{0,12}回|寄回|退回|寄過去|寄給你們|寄去公司|寄.{0,12}(更換|維修|檢測|換新)/;
  /** 訊息是否需要另外追蹤；回傳 { type, status } 或 null */
  function classifyFollowUp(text) {
    var t = String(text || '');
    if (/回收/.test(t)) return { type: '回收', status: '等待寄回' };
    if (/保固|故障|壞掉|壞了|損壞|不能充|充不進|充不了|不會亮|不亮|沒反應|異常|瑕疵|維修|送修|更換/.test(t)) return { type: '保固／故障', status: RETURN_RE.test(t) ? '等待寄回' : '待處理' };
    if (/退貨|換貨|退換|寄錯|少寄|多寄/.test(t) || RETURN_RE.test(t)) return { type: '退換貨', status: RETURN_RE.test(t) ? '等待寄回' : '待處理' };
    return null;
  }
  function isTrackOpen(status) { return TRACK_OPEN.indexOf(String(status || '').trim()) >= 0; }
  /** 還沒處理、而且到了提醒日 */
  function isTrackDue(item, today) {
    return isTrackOpen(item.status) && !!item.remind && String(item.remind) <= String(today);
  }
  /** 這家店還沒處理完的追蹤事項（店名去掉括號註記後比對，容忍「(午後收貨)」之類的後綴） */
  function openTracksFor(items, store) {
    var k = storeKey(store);
    if (!k) return [];
    return (items || []).filter(function (it) { return isTrackOpen(it.status) && storeKey(it.store) === k; });
  }
  /** 下次叫貨時要一起處理的（折抵、補給） */
  function isNextOrderMethod(method) { return /^下次叫貨/.test(String(method || '')); }

  return {
    classifyFollowUp: classifyFollowUp,
    isTrackOpen: isTrackOpen,
    isTrackDue: isTrackDue,
    openTracksFor: openTracksFor,
    isNextOrderMethod: isNextOrderMethod,
    INVOICE_MAX_LINES: INVOICE_MAX_LINES,
    LABELS_PER_SHEET: LABELS_PER_SHEET,
    yearLetter: yearLetter,
    formatOrderNo: formatOrderNo,
    nextOrderNo: nextOrderNo,
    giftQty: giftQty,
    parseGiftExcept: parseGiftExcept,
    buildNote: buildNote,
    buildGroups: buildGroups,
    ledgerRows: ledgerRows,
    findRecycleBlocks: findRecycleBlocks,
    recycleColumns: recycleColumns,
    extendRangeEnd: extendRangeEnd,
    recycleCredits: recycleCredits,
    mergeSameProduct: mergeSameProduct,
    chunkLabels: chunkLabels,
    labelPagesFor: labelPagesFor,
    isShippingDay: isShippingDay,
    parseTwCalendar: parseTwCalendar,
    nextBatchId: nextBatchId,
    storeKey: storeKey,
    resolveVendor: resolveVendor,
    addDays: addDays,
    nextShippingDay: nextShippingDay,
    inferShipDate: inferShipDate,
    readySegments: readySegments,
    pendingSignature: pendingSignature,
    findDuplicates: findDuplicates,
    normalizeDate: normalizeDate,
    diagnose: diagnose,
    describeDiagnosis: describeDiagnosis,
    parseRowRange: parseRowRange
  };
})();

if (typeof module !== 'undefined') module.exports = Core;


/**
 * 規則解析：把 LINE 訊息（已合併的一段對話）轉成品項與數量。
 * 只處理有把握的寫法；不確定的一律標記原因，交給 AI 或客服確認，不猜。
 */
var Parser = (function () {
  /** 預設型號對照（試算表「型號對照」可增修）。pin：4 / 8 表示同時指定 DCB-6000 的 pin 數 */
  var DEFAULT_ALIASES = [
    ['GPB-2000A', 'GPB-2000A'], ['A款', 'GPB-2000A'], ['2000A', 'GPB-2000A'],
    ['GPB-2000S', 'GPB-2000S'], ['S款', 'GPB-2000S'], ['2000S', 'GPB-2000S'],
    ['GPB2000A', 'GPB-2000A'], ['GPB2000S', 'GPB-2000S'], ['GBP2000A', 'GPB-2000A'], ['GBP2000S', 'GPB-2000S'],
    ['GPB-2000', 'GPB-2000'], ['GPB2000', 'GPB-2000'], ['一般的', 'GPB-2000'], ['2000', 'GPB-2000'],
    ['GBP-2000A', 'GPB-2000A'], ['GBP-2000S', 'GPB-2000S'], ['GBP-2000', 'GPB-2000'], ['GBP2000', 'GPB-2000'],
    ['DCB-6000', 'DCB-6000'], ['DCB6000', 'DCB-6000'], ['GPB-6000', 'DCB-6000'], ['6000', 'DCB-6000'],
    ['直流電力盒', 'DCB-6000'], ['電力盒', 'DCB-6000'],
    ['直流', 'DCB-6000'], ['DC BOX', 'DCB-6000'], ['DCBOX', 'DCB-6000'],
    ['4PIN', 'DCB-6000', 4], ['8PIN', 'DCB-6000', 8], ['4P', 'DCB-6000', 4], ['8P', 'DCB-6000', 8],
    ['GPB-3600', 'GPB-3600'], ['方形小電池', 'GPB-3600'], ['方形', 'GPB-3600'], ['方型', 'GPB-3600'], ['鉛酸', 'GPB-3600'],
    ['飛絡力', 'Lite數位'], ['FL-1800', 'Lite數位'], ['LITE數位', 'Lite數位'],
    ['AL-1800', 'Lite類比'], ['LITE類比', 'Lite類比'], ['類比', 'Lite類比'],
    ['小電池工具組', '小電池工具組'], ['工具組', '小電池工具組'], ['工具', '小電池工具組']
  ].map(function (a) { return { alias: a[0], product: a[1], pin: a[2] || 0 }; });

  /** 只說「小電池」「小電」或只說 10+1：要查上一筆訂單 */
  var VAGUE_WORDS = ['小電池', '小電', '電池', '老樣子', '同上次', '一樣'];
  var UNIT = '(?:顆|科|個|組|台|付|副|入|pcs|PCS|片)?'; // 科：顆的錯字（10科直流）
  // 只有真的需要人判斷的才列為待確認原因
  var SPECIAL_PATTERNS = [
    [/先不要|延後|暫停|晚點再寄|等我通知/, '要求延後出貨'],
    [/還沒收到|沒收到|少寄|寄錯|退貨|換貨|瑕疵|壞/, '客訴或售後']
  ];
  var INVOICE_RE = /統編|發票|收據/;
  var ACCOUNT_RE = /(記[^，,。\s]{0,6}帳|下個月帳|月結|月底結|賒帳)/;
  var MOD_REPLACE = /改成|改為|更正|修改|換成|改一下|修正/;
  var MOD_ADD = /追加|多加|再加|加訂|另外再/;
  var MOD_CANCEL = /取消|不要了|先取消/;
  var WEEKDAY = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };
  var VAGUE_DATE = /月底|月初|過幾天|改天|之後再|下週(?![一二三四五六日天])|下周(?![一二三四五六日天])|下禮拜(?![一二三四五六日天])|下星期(?![一二三四五六日天])/;  var NO_TOOL = /(不需|不須|不用|不要|免|無須|無需|無)(要)?(帶)?(小電池|小)?工具(組)?/g;

  var CN_DIGIT = { '零': 0, '〇': 0, '一': 1, '二': 2, '兩': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
  /** 中文數字（一～九十九、兩）轉阿拉伯數字；無法轉換回傳 NaN */
  function cnNumber(s) {
    if (/^[零〇一二兩两三四五六七八九]$/.test(s)) return CN_DIGIT[s];
    var m = s.match(/^([一二兩两三四五六七八九])?十([一二三四五六七八九])?$/);
    if (m) return (m[1] ? CN_DIGIT[m[1]] : 1) * 10 + (m[2] ? CN_DIGIT[m[2]] : 0);
    return NaN;
  }

  function normalize(text) {
    return String(text || '')
      .replace(/[！-～]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); }) // 全形轉半形
      .replace(/　/g, ' ')
      .replace(/[×Ｘ]/g, 'x')
      .toUpperCase()
      .replace(/\b(GPB|GBP|DCB)\s*[*X]\s*(2000|3600|6000)/g, '$1-$2'); // GPB*2000：型號中間多了 *
  }

  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  /** 在一行裡找出所有型號（長的別名優先，不重疊；純數字別名前後不能接數字） */
  function findProducts(line, aliases) {
    var sorted = aliases.slice().sort(function (a, b) { return b.alias.length - a.alias.length; });
    var taken = [], hits = [];
    sorted.forEach(function (a) {
      var key = normalize(a.alias);
      var re = new RegExp(/^\d+$/.test(key) ? '(?<![\\d\\-$])' + escapeRe(key) + '(?![\\dA-Z元塊])'
        : /^[48]P$/.test(key) ? '(?<![\\dA-Z])' + key + '(?![A-Z])' // 8P*4；不要吃到 8PCS、18P
        : escapeRe(key), 'g');
      var m;
      while ((m = re.exec(line))) {
        var s = m.index, e = s + m[0].length;
        if (taken.some(function (t) { return s < t[1] && e > t[0]; })) continue;
        taken.push([s, e]);
        hits.push({ start: s, end: e, product: a.product, pin: a.pin, pinOnly: /^[48]P(IN)?$/.test(key) });
      }
    });
    return hits.sort(function (a, b) { return a.start - b.start; });
  }

  /** 型號後面的數量：*3、x10、 10顆、10+1 */
  function qtyAfter(rest) {
    var m = rest.match(new RegExp('^\\s*\\)?\\s*(?:\\(\\s*[48]PIN\\s*\\))?\\s*(?:[*X]\\s*(\\d+)|(\\d+)\\s*(?:\\+\\s*1|' + UNIT.slice(3, -2) + '))'));
    if (m) return Number(m[1] || m[2]);
    m = rest.match(new RegExp('^\\s*\\(\\s*(\\d+)\\s*' + UNIT + '\\s*\\)')); // 8Pin 電力盒 (4)
    if (m) return Number(m[1]);
    m = rest.match(/^\s*[*X]?\s*(\d+)\s*$/);
    if (m) return Number(m[1]);
    // 型號和數量中間夾了符號或「電池」等字：2000A—-2顆、4pin的1組、4pin：16、2000A備用電池*11
    var stripped = rest.replace(/^[\s—–\-~:：的]*(?:小電池|備用電池|小電|備電|電池)?[\s—–\-~:：]*/, '');
    if (stripped !== rest && stripped) return qtyAfter(stripped);
    return 0;
  }

  /** 型號前面的數量：4個2000、20組4pin */
  function qtyBefore(head) {
    var m = head.match(new RegExp('(\\d+)\\s*' + UNIT + '\\s*$'));
    return m ? Number(m[1]) : 0;
  }

  function isQuestion(line) {
    return /[?？]|嗎|是不是|請問|有沒有|多少錢|價格|怎麼賣|怎賣|怎麼算|多少/.test(line);
  }

  /**
   * 解析一段（已合併的）訊息。
   * opts: { aliases, hasImage, dcbDefaultPin: 4 }
   * 回傳 { kind: 'order'|'unclear'|'not_order', items:[{product, qty, pin8}], notes:[], reasons:[], vague:{qty} }
   */
  function parse(text, opts) {
    opts = opts || {};
    var aliases = opts.aliases || DEFAULT_ALIASES;
    var raw = normalize(text)
      .replace(/(\d+)\s*[搭送塔加]\s*1(?!\d)/g, '$1+1') // 10搭1、10送1、10塔1（錯字）＝10+1
      // 「十顆」「兩顆」等中文數量 → 數字（只轉後面接單位的，避免「一店」被改掉）
      .replace(/([零〇一二兩两三四五六七八九十]{1,3})\s*(顆|科|個|組|台|付|副|片|入|盒|PCS)/g, function (all, n, u) {
        var v = cnNumber(n);
        return isNaN(v) ? all : v + u;
      });
    if (opts.today) {
      // 客戶在訊息開頭寫的當天日期只是抬頭，不算指定出貨日
      var t = opts.today.split('-').map(Number);
      raw = raw.replace(/(\d{4})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{1,2})/g, function (all, y, m, d) {
        return Number(y) === t[0] && Number(m) === t[1] && Number(d) === t[2] ? ' ' : all;
      });
    }
    var noTool = NO_TOOL.test(raw);
    NO_TOOL.lastIndex = 0;
    raw = raw.replace(NO_TOOL, ' '); // 「不需工具」是備註，不是品項
    // 「直流電力盒4PIN*1+小電*3」：+ 後面接品項（不是 10+1 的數字）也當成分隔
    var lines = raw.split(/[\n\r,，、；;。]+|\s*[+＋]\s*(?=[^\d\s+＋])/).map(function (l) { return l.trim(); }).filter(String);
    var items = [], reasons = [], notes = [];
    var vagueQty = 0, vagueSmall = false, pendingDcb = false, mentioned = false, noQty = [], vagueList = [], asked = [];

    lines.forEach(function (line) {
      if (isQuestion(line)) { if (/\d/.test(line) || findProducts(line, aliases).length) asked.push(line); return; } // 詢問句不算下單
      var hits = findProducts(line, aliases);
      if (hits.length) mentioned = true;
      if (!hits.length) {
        var vm = line.match(/(\d+)\s*\+\s*1/) || (VAGUE_WORDS.some(function (w) { return line.indexOf(w) >= 0; }) && line.match(new RegExp('(\\d+)\\s*' + UNIT))) ||
          line.match(/^\D{0,6}?(\d+)\s*(?:顆|科|個|組|台|付|副|片|入|盒|PCS)/);
        if (vm) { vagueQty += Number(vm[1]); vagueList.push(Number(vm[1])); if (/小電|電池|備電/.test(line)) vagueSmall = true; } // 「小電池／備用電池／電池」＝GPB 系列，不會是直流電力盒
        return;
      }
      // 同一行連續的 DCB 別名（例：4pin直流電力盒、4PIN 直流）視為同一個品項
      var groups = [];
      hits.forEach(function (h) {
        var last = groups[groups.length - 1];
        if (last && last.product === 'DCB-6000' && h.product === 'DCB-6000' &&
            /^[\s()的]*$/.test(line.slice(last.end, h.start))) {
          last.end = h.end; if (h.pin) last.pin = h.pin; if (!h.pinOnly) last.pinOnly = false;
        } else {
          groups.push({ start: h.start, end: h.end, product: h.product, pin: h.pin, pinOnly: h.pinOnly });
        }
      });
      groups.forEach(function (g, i) {
        var nextStart = i + 1 < groups.length ? groups[i + 1].start : line.length;
        var prevEnd = i > 0 ? groups[i - 1].end : 0;
        var after = line.slice(g.end, nextStart);
        var pinInLine = after.match(/\(\s*([48])PIN\s*\)/);
        if (pinInLine && g.product === 'DCB-6000') g.pin = Number(pinInLine[1]);
        var qty = qtyAfter(after) || qtyBefore(line.slice(prevEnd, g.start));
        var prevItem = items[items.length - 1];
        if (!qty && g.pinOnly && i > 0 && prevItem && prevItem.product === 'DCB-6000') {
          // 例：DCB-6000 *2 (8pin) → pin 註記屬於前一個品項
          prevItem.pin8 = g.pin === 8 ? prevItem.qty : 0;
          return;
        }
        if (!qty) {
          if (g.product === 'DCB-6000' && !g.pin) { pendingDcb = true; return; } // 例：先寫 DCB-6000，下一行才寫 (4pin)*2
          noQty.push(g.product);
          return;
        }
        items.push({ product: g.product, qty: qty, pin8: g.product === 'DCB-6000' && g.pin === 8 ? qty : 0, pin: g.pin, pinOnly: !!g.pinOnly });
      });
    });

    if (pendingDcb && !items.some(function (it) { return it.product === 'DCB-6000'; })) noQty.push('DCB-6000');
    // 例：「出三顆備用電池、2000型」「GPB-2000A，10搭1」：型號和數量被標點分開
    // 只有一個型號沒數量、而別處剛好有一個沒型號的數量 → 配在一起
    noQty = unique(noQty);
    // 分開寫的多個「沒型號的數量」（例：10顆備用電池…3顆）不一定是同一品項，不加總
    if (vagueList.length > 1) {
      reasons.push('有 ' + vagueList.length + ' 個沒寫型號的數量（' + vagueList.join('、') + '），無法判斷是不是同一品項，請確認');
      vagueQty = vagueList[0];
    }
    if (asked.length && (items.length || vagueQty || noQty.length)) reasons.push('訊息裡有詢問「' + asked[0].slice(0, 20) + '」，請確認是否影響這筆訂單');
    if (noQty.length === 1 && vagueQty && vagueList.length === 1) {
      items.push({ product: noQty[0], qty: vagueQty, pin8: 0 });
      vagueQty = 0;
      noQty = [];
    }
    noQty.forEach(function (prod) { reasons.push('「' + prod + '」沒有數量'); });
    var missing = noQty.slice();

    // 「20組直流電力盒／4pin：16／8pin：4」：只寫 pin 的那幾行是前面總數的分配，不是另外加訂
    var dcbTotal = 0, pinOnlySum = 0, pin8Split = 0;
    items.forEach(function (it) {
      if (it.product !== 'DCB-6000') return;
      if (it.pinOnly) { pinOnlySum += it.qty; if (it.pin === 8) pin8Split += it.qty; }
      else if (!it.pin) dcbTotal += it.qty;
    });
    if (dcbTotal && pinOnlySum && pinOnlySum <= dcbTotal) {
      items = items.filter(function (it) { return !(it.product === 'DCB-6000' && it.pinOnly); });
      var base = items.filter(function (it) { return it.product === 'DCB-6000' && !it.pin; })[0];
      if (base) base.pin8 = pin8Split;
    }
    // 合併同型號（DCB 的 4pin / 8pin 加總）
    var merged = [];
    items.forEach(function (it) {
      var m = merged.filter(function (x) { return x.product === it.product; })[0];
      if (m) { m.qty += it.qty; m.pin8 += it.pin8; } else merged.push({ product: it.product, qty: it.qty, pin8: it.pin8 });
    });

    SPECIAL_PATTERNS.forEach(function (p) { if (p[0].test(raw)) reasons.push(p[1]); });
    // 一則訊息幫好幾家店（分店）訂貨：要分開出貨，請人確認
    if ((raw.match(/(?:^|\D)\d{8}(?!\d)/g) || []).length >= 2 || (raw.match(/店\s*[-－:：]/g) || []).length >= 2) reasons.push('訊息裡有多個店家或收件地址，請確認是否分開出貨');

    // 指定日期：能判斷就直接當出貨日，不能判斷才請客服確認
    var shipDate = '';
    if (opts.today) {
      var d = extractDate(raw, opts.today);
      if (d.date) shipDate = d.date;
      else if (d.ambiguous) reasons.push('有指定日期但無法判斷（' + d.text + '），請確認出貨日');
    }
    // 統編發票：價格組合改用開發票的組合
    var priceCombo = INVOICE_RE.test(raw) ? (opts.invoiceCombo || 'D(稅外加)') : '';
    if (priceCombo) notes.push('開發票');
    // 帳務：原文寫進附註
    var acc = String(text || '').match(ACCOUNT_RE);
    if (acc) notes.push(acc[1]);
    // 改單類型：交給呼叫端比對同一客戶未出貨的訂單
    var modification = MOD_CANCEL.test(raw) && !merged.length ? 'cancel' : MOD_REPLACE.test(raw) ? 'replace' : MOD_ADD.test(raw) ? 'add' : '';
    if (noTool) notes.push('不需工具');
    if (opts.hasImage) reasons.push('含圖片或檔案，請核對');
    if (/方案/.test(raw)) reasons.push('指定促銷方案，請確認品項與價格');
    // 回收：不是訂單，另外記錄（之後回收折抵用）；同時有訂貨字眼才當訂單並提醒
    var recycle = /回收/.test(raw);
    if (recycle && /訂|叫貨|出貨|要\s*\d/.test(raw)) { reasons.push('訊息同時提到回收，請確認'); recycle = false; }
    // 寄回／退貨／換貨：多半不是新訂單，一律請客服確認（也不會自動當成改單取消舊單）
    if (/寄.{0,12}回(去|來|給你|公司)?|寄回|退回|退貨|換貨|退換/.test(raw)) reasons.push('訊息提到寄回／退換貨，可能不是新訂單，請確認');
    if (vagueQty) reasons.push('沒寫型號（' + vagueQty + ' 個），將依這家店的歷史訂單推測');

    var kind;
    if (!merged.length && !vagueQty && !opts.hasImage && !mentioned) kind = 'not_order';
    else if (!merged.length || reasons.length) kind = 'unclear';
    else kind = 'order';
    // 沒有任何品項、只是客訴或閒聊的訊息不列為訂單
    if (kind === 'unclear' && !merged.length && !vagueQty && !opts.hasImage && !mentioned) kind = 'not_order';

    if (modification === 'cancel' && kind === 'not_order') kind = 'unclear';
    if (recycle && merged.length) kind = 'recycle';
    return { kind: kind, items: merged, notes: unique(notes), reasons: unique(reasons), vague: vagueQty ? { qty: vagueQty, small: vagueSmall } : null,
      shipDate: shipDate, priceCombo: priceCombo, modification: modification, missing: missing };
  }

  /** 從歷史訂單找這家店最近一次的電池類品項，給「小電池」「幫我出10+1」當建議 */
  /** 店名比對用：去掉括號註記與空白，例如「信耀車業(午後收貨)」與「信耀車業」視為同一家 */
  function storeKey(name) {
    return String(name || '').replace(/[\(（][^\)）]*[\)）]/g, '').replace(/\s+/g, '').trim();
  }

  /**
   * 從歷史訂單找這家店最近一次的品項（給「小電池」「幫我出10+1」當建議）。
   * prefer：優先考慮的型號（例如 10+1 適用的電池），有的話只在這些型號裡找。
   */
  /** 店名核心：去括號、空白與「車業／有限公司」等字尾，例：「鑫沅車業」「鑫沅」都是「鑫沅」 */
  function coreName(name) {
    var k = normalize(storeKey(name));
    for (var i = 0; i < 4; i++) k = k.replace(SUFFIX, '');
    return k;
  }

  /** 歷史紀錄的店名可能和廠商清冊寫法不同：完整相同或核心相同（至少 2 字）都算同一家 */
  function sameStore(a, b) {
    if (storeKey(a) === storeKey(b)) return true;
    var ca = coreName(a), cb = coreName(b);
    return ca.length >= 2 && ca === cb;
  }

  function suggestFromHistory(store, history, exclude, prefer) {
    exclude = exclude || /工具|起子|批頭|線組/;
    var rows = (history || []).filter(function (h) { return sameStore(h.store, store) && h.product && !exclude.test(h.product); });
    if (prefer && prefer.length) {
      var preferred = rows.filter(function (h) { return prefer.indexOf(h.product) >= 0; });
      if (preferred.length) rows = preferred;
    }
    rows.sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
    return rows.length ? { product: rows[0].product, qty: Number(rows[0].qty), date: rows[0].date } : null;
  }

  /**
   * 這家店最近 n 筆（電池類）訂單是否都是同一個型號：是的話回傳該型號，否則空白
   * 用於「小電池×N」：一直買同一款的店家可直接判定，不用每次都請客服確認
   */
  function consistentProduct(store, history, prefer, n, exclude) {
    n = n || 3;
    exclude = exclude || /工具|起子|批頭|線組/;
    var rows = (history || []).filter(function (h) { return sameStore(h.store, store) && h.product && !exclude.test(h.product); });
    if (prefer && prefer.length) rows = rows.filter(function (h) { return prefer.indexOf(h.product) >= 0; });
    rows.sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
    if (rows.length < n) return '';
    var p = rows[0].product;
    return rows.slice(0, n).every(function (h) { return h.product === p; }) ? p : '';
  }

  function ymd(y, m, d) {
    var t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCFullYear() + '-' + ('0' + (t.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + t.getUTCDate()).slice(-2);
  }

  /**
   * 從訊息找出指定的出貨日（today：'YYYY-MM-DD'）。
   * 回傳 { date } 或 { ambiguous, text } 或 {}（沒有提到日期）。
   */
  function extractDate(raw, today) {
    var t = today.split('-').map(Number);
    var base = new Date(Date.UTC(t[0], t[1] - 1, t[2]));
    var dow = base.getUTCDay() || 7; // 週一＝1 … 週日＝7
    var found = [];
    var add = function (n) { found.push(ymd(t[0], t[1], t[2] + n)); };
    var m, re;
    if (/今天/.test(raw)) add(0);
    if (/明天/.test(raw)) add(1);
    if (/後天/.test(raw) && !/明後天/.test(raw)) add(2);
    re = /(下下|下|這|本)?(?:週|周|禮拜|星期)([一二三四五六日天])/g;
    while ((m = re.exec(raw))) {
      var w = WEEKDAY[m[2]];
      var offset = m[1] === '下下' ? 14 : m[1] === '下' ? 7 : 0;
      var n = w - dow + offset;
      if (!m[1] && n < 0) n += 7; // 只說「禮拜五」且已過：下週五
      add(n);
    }
    re = /(?:^|[^\d.\-])(\d{1,2})\s*(?:\/|月)\s*(\d{1,2})\s*(?:日|號)?(?![\dP])/g;
    while ((m = re.exec(raw))) {
      var mo = Number(m[1]), da = Number(m[2]);
      if (mo < 1 || mo > 12 || da < 1 || da > 31) continue;
      var y = t[0];
      if (ymd(y, mo, da) < ymd(t[0], t[1], t[2] - 60)) y++; // 例：12 月說 1/5 → 明年
      found.push(ymd(y, mo, da));
    }
    found = unique(found);
    if (found.length === 1) return { date: found[0] };
    if (found.length > 1) return { ambiguous: true, text: '提到多個日期' };
    var v = raw.match(VAGUE_DATE);
    if (v) return { ambiguous: true, text: v[0] };
    return {};
  }

  /**
   * 分析表單（每家店各型號累計數量）→ 這家店買最多的型號。
   * table: { headers: [型號...], rows: [[店名, 數量...]] }；只在 prefer 型號中挑（有給的話）。
   */
  function topProduct(store, table, prefer) {
    if (!table || !table.rows) return '';
    var row = table.rows.filter(function (r) { return sameStore(r[0], store); })[0];
    if (!row) return '';
    var best = '', max = 0;
    table.headers.forEach(function (h, i) {
      var q = Number(row[i + 1]) || 0;
      if (prefer && prefer.length && prefer.indexOf(h) < 0) return;
      if (q > max) { max = q; best = h; }
    });
    return best;
  }

  /** 這家店最近 n 筆訂單（給 AI 當參考，不送整份歷史） */
  function recentFor(store, history, n) {
    var rows = (history || []).filter(function (h) { return sameStore(h.store, store) && h.product; });
    rows.sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
    return rows.slice(0, n || 3).map(function (h) { return { product: h.product, qty: Number(h.qty), date: h.date }; });
  }

  /**
   * 新 LINE 帳號：用 LINE 名稱與訊息內容比對廠商清冊，找出最可能的店家。
   * 完整店名出現最優先，其次是去掉「車業／有限公司」等字尾後的店名核心（至少 2 字）。
   * 有兩家以上同分時不建議（回傳 ''），交給客服選。
   */
  var SUFFIX = /(股份有限公司|有限公司|企業社|工作室|車業行|機車行|車業|車行|電動車|電能車業|電能|動能|社區店|商行|科技|國際|實業|企業|貿易|智能|電動機車|電動|行)$/;
  function suggestVendor(texts, vendors) {
    var hay = normalize((texts || []).join(' ')).replace(/\s+/g, '');
    if (!hay) return '';
    var best = '', bestScore = 0, tie = false;
    unique((vendors || []).filter(String)).forEach(function (v) {
      var full = normalize(v).replace(/\s+/g, '');
      var core = full;
      for (var i = 0; i < 3; i++) core = core.replace(/\(.*?\)$/, '').replace(SUFFIX, '');
      var score = 0;
      if (full.length >= 2 && hay.indexOf(full) >= 0) score = 100 + full.length;
      else if (core.length >= 2 && hay.indexOf(core) >= 0) score = core.length;
      if (!score) return;
      if (score > bestScore) { best = v; bestScore = score; tie = false; }
      else if (score === bestScore) tie = true;
    });
    return tie ? '' : best;
  }

  /** 地址比對用：台/臺統一、去空白、去郵遞區號、只取到「號」 */
  function addrKey(a) {
    var s = normalize(a).replace(/臺/g, '台').replace(/\s+/g, '').replace(/^\d{3,6}/, '');
    var i = s.indexOf('號');
    return i >= 0 ? s.slice(0, i + 1) : s;
  }

  /** 地址的「路段＋門牌」部分，例：新北市中和區景平路319號 → 景平路319號 */
  function streetKey(a) {
    var k = addrKey(a);
    var m = k.match(/^.*?[縣市].*?[區鄉鎮市](.+號)$/);
    return m ? m[1] : (/號$/.test(k) ? k : '');
  }

  /**
   * 從訊息判斷是哪一家店（多店帳號、群組下單用）：
   * 1. 訊息中的地址（路段＋門牌）與廠商清冊送貨地址相同
   * 2. 訊息中出現店名（完整或去掉「車業」等字尾）
   * vendors：[{ name, address }]；candidates：只在這些店裡找（可省略）
   * 只有唯一結果才回傳，否則回傳 ''。
   */
  function matchStore(text, vendors, candidates) {
    var hay = normalize(text).replace(/臺/g, '台').replace(/\s+/g, '');
    var pool = (vendors || []).filter(function (v) { return v && v.name && (!candidates || candidates.indexOf(v.name) >= 0); });
    var byAddr = pool.filter(function (v) { var k = streetKey(v.address || ''); return k.length >= 5 && hay.indexOf(k) >= 0; });
    if (byAddr.length === 1) return byAddr[0].name;
    var names = pool.map(function (v) { return v.name; });
    var byName = suggestVendor([text], byAddr.length > 1 ? byAddr.map(function (v) { return v.name; }) : names);
    return byName || '';
  }

  /**
   * 用 LINE 名稱比對廠商清冊的負責人（聯絡人）欄，回傳相符的店家（可能多家）
   * 例：LINE「王大明 Ming」↔ 負責人「王大明」；負責人「阿明/0912…」也可
   */
  var TITLE_ONLY = /^(老闆|老闆娘|先生|小姐|太太|店長|經理|負責人|師傅|阿姨|大哥|大姐)$/;
  function contactTokens(s) {
    return normalize(s).replace(/臺/g, '台').split(/[\/／、,，;；\s()（）\-－_|]+/)
      .map(function (t) { return t.replace(/[\d+#*.:：]+/g, '').replace(/(先生|小姐|老闆娘|老闆|店長|經理)$/, function (m, x, i, all) { return all.length - m.length >= 2 ? '' : m; }); })
      .filter(function (t) { return t.length >= 2 && !TITLE_ONLY.test(t); });
  }
  function matchContact(lineName, vendors) {
    var name = normalize(lineName).replace(/臺/g, '台').replace(/\s+/g, '').toLowerCase();
    if (name.length < 2) return [];
    var out = [];
    (vendors || []).forEach(function (v) {
      if (!v || !v.name || !v.contact) return;
      var hit = contactTokens(v.contact).some(function (t) {
        t = t.toLowerCase();
        return name.indexOf(t) >= 0 || (name.length >= 2 && t.indexOf(name) >= 0 && name.length >= t.length - 1);
      });
      if (hit && out.indexOf(v.name) < 0) out.push(v.name);
    });
    return out;
  }

  /**
   * 新客戶：從訊息抓店名、地址、電話、統編（抓不到留空，由客服補）
   */
  function extractContact(text) {
    var raw = normalize(text).replace(/臺/g, '台');
    var out = { storeName: '', address: '', phone: '', taxId: '', district: '' };
    var ph = raw.match(/(?:^|[^\d])(09\d{2}[-\s]?\d{3}[-\s]?\d{3}|0\d{1,2}[-\s]?\d{3,4}[-\s]?\d{4})(?!\d)/);
    if (ph) out.phone = ph[1].replace(/\s/g, '');
    var tx = raw.match(/(?:統編|統一編號)[^\d]{0,4}(\d{8})(?!\d)/);
    if (tx) out.taxId = tx[1];
    var ad = raw.match(/(\d{3,6})?\s*([^\s,，。:：]{2,4}?[縣市][^\s,，。:：]{1,4}?[區鄉鎮市][^\s,，。:：]+?號(?:之\d+)?(?:\d+樓)?(?:之\d+)?)/);
    if (ad) {
      out.address = (ad[1] || '') + ad[2];
      var dm = ad[2].match(/^(.{2,4}?[縣市].{1,4}?[區鄉鎮市])/);
      if (dm) out.district = dm[1];
    }
    var lines = String(text || '').split(/[\n\r,，。]+/).map(function (l) { return l.trim(); }).filter(String);
    for (var i = 0; i < lines.length; i++) {
      // 同一行若含地址，先把地址拿掉再找店名
      var l = normalize(lines[i]).replace(/臺/g, '台');
      if (out.address) l = l.replace(out.address.replace(/^\d+/, ''), ' ');
      if (/\d{2,}/.test(l) && !/店|車業|車行/.test(l)) continue;
      var m = l.match(/([^\s，,。:：我們是的]{2,16}(?:車業行|車業|機車行|車行|電動車|電動機車|動能|電能|科技|企業社|商行|工作室|社區店|一店|二店|三店|分店|店))/);
      if (m && !/需要|要訂|叫貨|訂貨/.test(m[1])) { out.storeName = m[1]; break; }
    }
    return out;
  }

  /** 新客戶預設價格組合：要工具 → B；不用工具但要發票 → D(稅外加)；其他 → A */
  function newCustomerCombo(text, items, combos) {
    combos = combos || {};
    var raw = normalize(text);
    var noTool = /(不需|不須|不用|不要|免|無須|無需)(要)?(帶)?(小電池)?工具/.test(raw);
    var wantsTool = !noTool && ((items || []).some(function (it) { return it.product === '小電池工具組'; }) || /工具/.test(raw));
    if (wantsTool) return combos.tool || 'B';
    if (/統編|發票|收據/.test(raw)) return combos.invoice || 'D(稅外加)';
    return combos.base || 'A';
  }

  function unique(arr) { return arr.filter(function (x, i) { return arr.indexOf(x) === i; }); }

  /** 新版才加入的對照，舊的「型號對照」工作表會自動補上 */
  var ADDED_ALIASES = ['小電池工具組', '工具組', '工具', '2000A', '2000S', 'GPB-6000', '6000', 'GBP-2000A', 'GBP-2000S', 'GBP-2000', 'GBP2000'];

  return { DEFAULT_ALIASES: DEFAULT_ALIASES, ADDED_ALIASES: ADDED_ALIASES, recentFor: recentFor, storeKey: storeKey, sameStore: sameStore, topProduct: topProduct, suggestVendor: suggestVendor, extractDate: extractDate, matchStore: matchStore, matchContact: matchContact, addrKey: addrKey, extractContact: extractContact, newCustomerCombo: newCustomerCombo, normalize: normalize, parse: parse, suggestFromHistory: suggestFromHistory, consistentProduct: consistentProduct };
})();

if (typeof module !== 'undefined') module.exports = Parser;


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


/**
 * 新客戶自動建檔（需人工確認）
 * 1. 未綁定、廠商清冊找不到相符店名或地址的 LINE 對話 → 自動建立草稿（店名、地址、電話、統編、預設價格組合）
 * 2. 客服補齊、選好收款條件與價格組合後勾「確認建檔」
 * 3. 系統把這家店「接在主檔廠商清冊最後一列之後」新增（不修改任何既有資料），同步並綁定 LINE
 * 綁定前收到的訂單一律是「待確認」，要客服確認後才會產單。
 */

var NEW_SHEET = '新客戶待建檔';
var NEW_HEADERS = ['LINE對話ID', 'LINE名稱', '店名', '聯絡人', '送貨地址', '電話', '統編', '店家區域', '價格組合', '收款條件',
  '發票樣式', '第一則訊息', '建立時間', '確認建檔', '狀態'];
var NC = {}; NEW_HEADERS.forEach(function (h, i) { NC[h] = i; });

/** 建立或補齊草稿（同一個 LINE 對話只有一份） */
function draftNewCustomer_(chatId, text, res, items, quiet) {
  var sh = ensureSheet_(NEW_SHEET, NEW_HEADERS);
  var info = Parser.extractContact(text);
  var cfg = readConfig_();
  var combo = Parser.newCustomerCombo(text, items, {
    base: cfg['新客戶價格組合'], tool: cfg['新客戶要工具價格組合'], invoice: cfg['新客戶要發票價格組合']
  });
  var n = sh.getLastRow() - 1;
  var rows = n > 0 ? sh.getRange(2, 1, n, NEW_HEADERS.length).getValues() : [];
  for (var i = 0; i < rows.length; i++) {
    if (rows[i][NC['LINE對話ID']] !== chatId || String(rows[i][NC['狀態']]).indexOf('已建檔') === 0) continue;
    // 已有草稿：只補空白欄位，不覆蓋客服填的內容
    var r = rows[i];
    var fill = { '店名': info.storeName, '送貨地址': info.address, '電話': info.phone, '統編': info.taxId, '店家區域': info.district };
    Object.keys(fill).forEach(function (k) {
      if (!String(r[NC[k]]).trim() && fill[k]) sh.getRange(i + 2, NC[k] + 1).setValue(fill[k]);
    });
    return;
  }
  var lineName = bindingName_(chatId);
  var row = NEW_HEADERS.map(function () { return ''; });
  row[NC['LINE對話ID']] = chatId;
  row[NC['LINE名稱']] = lineName;
  row[NC['店名']] = info.storeName;
  row[NC['聯絡人']] = String(lineName).split(/[\/／]/).pop().trim();
  row[NC['送貨地址']] = info.address;
  row[NC['電話']] = info.phone;
  row[NC['統編']] = info.taxId;
  row[NC['店家區域']] = info.district;
  row[NC['價格組合']] = combo;
  row[NC['第一則訊息']] = String(text).slice(0, 300);
  row[NC['建立時間']] = new Date();
  row[NC['確認建檔']] = false;
  row[NC['狀態']] = '待補資料';
  sh.appendRow(row);
  formatNewCustomerSheet_(sh);
  // 不即時寄信：併入每小時的確認信
}

function bindingName_(chatId) {
  var sh = SpreadsheetApp.getActive().getSheetByName(LINE_SHEET.BIND);
  if (!sh || sh.getLastRow() < 2) return '';
  var rows = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues();
  for (var i = 0; i < rows.length; i++) if (rows[i][0] === chatId) return String(rows[i][1]);
  return '';
}

/** 勾選「確認建檔」 */
function handleNewCustomerEdit_(range) {
  var sh = range.getSheet();
  for (var r = range.getRow(); r < range.getRow() + range.getNumRows(); r++) {
    if (r < 2) continue;
    var box = sh.getRange(r, NC['確認建檔'] + 1);
    if (box.getValue() !== true) continue;
    var msg;
    try { msg = confirmNewCustomer_(sh, r); }
    catch (e) { msg = '❌ ' + (e && e.message || e); }
    box.setValue(false);
    sh.getRange(r, NC['狀態'] + 1).setValue(msg);
  }
}

function confirmNewCustomer_(sh, r) {
  var row = sh.getRange(r, 1, 1, NEW_HEADERS.length).getValues()[0];
  if (String(row[NC['狀態']]).indexOf('已建檔') === 0) return row[NC['狀態']];
  var need = ['店名', '送貨地址', '電話', '價格組合', '收款條件'].filter(function (k) { return !String(row[NC[k]]).trim(); });
  if (need.length) throw new Error('還缺：' + need.join('、'));
  var name = String(row[NC['店名']]).trim();
  var exists = readVendorNames_().filter(function (v) { return Core.storeKey(v) === Core.storeKey(name); });
  if (exists.length) throw new Error('廠商清冊已有「' + exists[0] + '」，請改用「LINE帳號對照」直接選店家');
  var mainId = mainIds_()[0];
  if (!mainId) throw new Error('請先在「設定」填入主檔試算表ID');

  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var vsh = SpreadsheetApp.openById(mainId).getSheetByName(SHEET.VENDORS);
    if (!vsh) throw new Error('主檔找不到「廠商清冊」');
    // 找最後一個有店名的列，新店家接在它下一列（只寫入空白列，不覆蓋任何資料）
    var last = vsh.getLastRow();
    var cols = vsh.getRange(1, 1, last, 3).getValues();
    var lastIdx = 0, maxNo = 0;
    cols.forEach(function (c, i) {
      if (String(c[2]).trim()) lastIdx = i + 1;
      if (i > 0 && !isNaN(Number(c[0])) && String(c[0]).trim() !== '') maxNo = Math.max(maxNo, Number(c[0]));
    });
    var target = lastIdx + 1;
    if (target <= last && vsh.getRange(target, 1, 1, 18).getValues()[0].some(function (v) { return String(v).trim() !== ''; })) {
      throw new Error('主檔廠商清冊第 ' + target + ' 列不是空白，為避免覆蓋資料已停止，請檢查主檔');
    }
    var today = new Date();
    vsh.getRange(target, 1, 1, 6).setValues([[maxNo + 1, today, name, row[NC['聯絡人']], row[NC['送貨地址']], row[NC['電話']]]]);
    vsh.getRange(target, 7, 1, 3).setValues([[0, 0, 0]]);
    // 累計叫貨量等公式：沿用上一列的寫法
    if (lastIdx >= 2) {
      var f = vsh.getRange(lastIdx, 10, 1, 2).getFormulasR1C1()[0];
      if (f[0] || f[1]) vsh.getRange(target, 10, 1, 2).setFormulasR1C1([f]);
    }
    vsh.getRange(target, 14, 1, 5).setValues([[row[NC['統編']], row[NC['店家區域']], row[NC['收款條件']], row[NC['價格組合']], row[NC['發票樣式']]]]);
  } finally {
    lock.releaseLock();
  }

  syncVendors();
  bindChat_(row[NC['LINE對話ID']], row[NC['LINE名稱']], name);
  return '已建檔 ' + Utilities.formatDate(new Date(), TZ, 'MM/dd HH:mm') + '（主檔第 ' + target + ' 列），已綁定 LINE；這個客戶的訂單請到出貨清單核對後勾「確認」';
}

/** 綁定：已有空白列就填入，否則新增一列；並補上之前訂單的店家 */
function bindChat_(chatId, lineName, store) {
  var sh = ensureSheet_(LINE_SHEET.BIND, BIND_HEADERS);
  var n = sh.getLastRow() - 1;
  var rows = n > 0 ? sh.getRange(2, 1, n, 3).getValues() : [];
  var done = false;
  for (var i = 0; i < rows.length; i++) {
    if (rows[i][0] === chatId && !String(rows[i][2]).trim()) { sh.getRange(i + 2, 3).setValue(store); sh.getRange(i + 2, BIND_OK).setValue(true); done = true; break; }
    if (rows[i][0] === chatId && String(rows[i][2]).trim() === store) { sh.getRange(i + 2, BIND_OK).setValue(true); done = true; break; }
  }
  if (!done) sh.appendRow([chatId, lineName, store, new Date(), '新客戶建檔', '', false, '', true]);
  applyBinding_(chatId, store);
  releaseParked_(chatId);
}

function formatNewCustomerSheet_(sh) {
  sh = sh || ensureSheet_(NEW_SHEET, NEW_HEADERS);
  headerStyle_(sh, NEW_HEADERS.length);
  var rows = sh.getMaxRows() - 1;
  var widths = [60, 160, 170, 90, 260, 120, 90, 120, 110, 100, 100, 320, 120, 80, 260];
  widths.forEach(function (w, i) { sh.setColumnWidth(i + 1, w); });
  sh.hideColumns(1);
  sh.getRange(2, NC['確認建檔'] + 1, rows, 1).insertCheckboxes();
  sh.getRange(2, NC['第一則訊息'] + 1, rows, 1).setWrap(true);
  sh.getRange(2, NC['建立時間'] + 1, rows, 1).setNumberFormat('mm/dd hh:mm');
  var ss = SpreadsheetApp.getActive();
  sh.getRange(2, NC['價格組合'] + 1, rows, 1).setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInRange(ss.getSheetByName(SHEET.INVOICE).getRange('O3:O103'), true).setAllowInvalid(false).build());
  var pays = unique_(ss.getSheetByName(SHEET.VENDORS).getRange('P2:P').getValues().map(function (x) { return String(x[0]).trim(); })).filter(String);
  if (pays.length) sh.getRange(2, NC['收款條件'] + 1, rows, 1).setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInList(pays, true).setAllowInvalid(true).build());
  ['店名', '送貨地址', '電話', '價格組合', '收款條件'].forEach(function (k) { sh.getRange(1, NC[k] + 1).setBackground('#a3620a'); });
  sh.getRange(1, NC['確認建檔'] + 1).setNote('深色標題是必填。勾選後新增到主檔廠商清冊並綁定 LINE（只新增一列，不改其他資料）');
}


/**
 * 電力盒回收：寫入主檔「N月電力盒回收統計」，並在下次出貨單折抵「折貨款」。
 * 只寫入日期、客戶名稱、完整版數量；打勾欄留給人工確認。
 * 備註含「折貨款」且未打勾 → 下次產單時把總金額填入折讓，並在備註加註「已於…折抵」避免重複。
 * 打勾欄已勾 → 已處理完成，系統不動。
 */

/** 主檔裡所有回收統計區塊 */
function recycleBlocks_() {
  var main = mainSS_();
  var out = [];
  // 主檔工作表很多：記住回收統計在哪幾張，7 天內只看那幾張（新月份區塊會建在同一張的下方）
  var props = PropertiesService.getScriptProperties(), cache = {};
  try { cache = JSON.parse(props.getProperty('recycleSheets') || '{}'); } catch (e) { cache = {}; }
  var fresh = cache.at && Date.now() - cache.at < 7 * 86400000 && cache.names && cache.names.length;
  var sheets = fresh ? cache.names.map(function (n) { return main.getSheetByName(n); }).filter(Boolean) : main.getSheets();
  if (fresh && sheets.length < cache.names.length) sheets = main.getSheets(); // 工作表改名或刪除：重新找
  var found = {};
  sheets.forEach(function (sh) {
    var n = Math.min(sh.getLastRow(), 600);
    if (n < 2) return;
    var colA = sh.getRange(1, 1, n, 1).getDisplayValues().map(function (r) { return r[0]; });
    Core.findRecycleBlocks(colA).forEach(function (b) {
      if (!b.subtotalRow) return;
      var width = Math.max(sh.getLastColumn(), 10);
      b.sheet = sh;
      b.cols = Core.recycleColumns(sh.getRange(b.headerRow, 1, 1, width).getDisplayValues()[0]);
      if (b.cols.store >= 0 && b.cols.qty >= 0) { out.push(b); found[sh.getName()] = 1; }
    });
  });
  if (fresh && !out.length) { props.deleteProperty('recycleSheets'); return recycleBlocks_(); } // 記住的那幾張找不到了：整本重新找
  var names = Object.keys(found);
  if (names.length && (!fresh || names.join() !== cache.names.join())) props.setProperty('recycleSheets', JSON.stringify({ at: fresh ? cache.at : Date.now(), names: names }));
  return out;
}

/** 回收寫入當月區塊的下一個空白列；沒有空白列時在「小計」上方插入一列（沿用上一列的公式與格式） */
function recordRecycle_(date, store, qty) {
  var month = date.getMonth() + 1;
  var all = recycleBlocks_();
  var blocks = all.filter(function (b) { return b.month === month; });
  var b = blocks.length ? blocks[blocks.length - 1] : createMonthBlock_(all, month);
  var sh = b.sheet, c = b.cols;
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var target = 0;
    if (b.subtotalRow > b.firstRow) {
      // 整列（公式與打勾框以外）都是空的才寫入，避免和別人先填的備註、匯款日期混在一起
      var width = Math.max(sh.getLastColumn(), 10);
      var rng = sh.getRange(b.firstRow, 1, b.subtotalRow - b.firstRow, width);
      var vals = rng.getValues(), fx = rng.getFormulas();
      for (var i = 0; i < vals.length; i++) {
        var empty = vals[i].every(function (v, k) { return fx[i][k] || k === c.done || v === '' || v === false || v === null || v === 0; });
        if (empty) { target = b.firstRow + i; break; }
      }
    }
    if (!target) {
      var oldSub = b.subtotalRow;
      sh.insertRowBefore(oldSub);
      target = oldSub;
      // 小計列下移一列；把它的 SUM 範圍延伸到新列
      var subRange = sh.getRange(oldSub + 1, 1, 1, sh.getLastColumn());
      var subF = subRange.getFormulas()[0];
      subF.forEach(function (fx, k) {
        if (fx) { var nf = Core.extendRangeEnd(fx, oldSub - 1); if (nf !== fx) sh.getRange(oldSub + 1, k + 1).setFormula(nf); }
      });
      var prev = target - 1;
      if (prev >= b.firstRow) {
        sh.getRange(prev, 1, 1, sh.getLastColumn()).copyTo(sh.getRange(target, 1, 1, sh.getLastColumn()));
        // 只保留公式、格式與打勾框，清掉上一列的資料
        var row = sh.getRange(target, 1, 1, sh.getLastColumn());
        var f = row.getFormulas()[0];
        f.forEach(function (x, k) { if (!x && k !== c.done) sh.getRange(target, k + 1).clearContent(); });
        if (c.done >= 0) sh.getRange(target, c.done + 1).setValue(false);
      }
    }
    if (c.date >= 0) sh.getRange(target, c.date + 1).setValue(date);
    sh.getRange(target, c.store + 1).setValue(store);
    sh.getRange(target, c.qty + 1).setValue(qty);
    return sh.getName() + ' 第 ' + target + ' 列';
  } finally {
    lock.releaseLock();
  }
}

/**
 * 當月區塊不存在：把最後一個月份區塊（標題到小計）整段複製到它下方，清空資料、改標題月份。
 * 公式、下拉選單、打勾框、格式都沿用；只新增列，不改動既有資料。
 */
function createMonthBlock_(all, month) {
  if (!all.length) throw new Error('主檔找不到任何「N月電力盒回收統計」可以參考，請先手動建立 ' + month + ' 月的表');
  var prev = all[all.length - 1];
  var sh = prev.sheet;
  var height = prev.subtotalRow - prev.titleRow + 1;
  var width = Math.max(sh.getLastColumn(), 10);
  var start = prev.subtotalRow + 2; // 空一列
  var lastUsed = sh.getLastRow();
  if (start <= lastUsed) {
    var region = sh.getRange(start, 1, Math.min(height, lastUsed - start + 1), width).getValues();
    if (region.some(function (r) { return r.some(function (v) { return String(v).trim() !== ''; }); })) start = lastUsed + 2;
  }
  if (sh.getMaxRows() < start + height) sh.insertRowsAfter(sh.getMaxRows(), start + height - sh.getMaxRows());
  sh.getRange(prev.titleRow, 1, height, width).copyTo(sh.getRange(start, 1, height, width));
  var title = String(sh.getRange(prev.titleRow, 1).getDisplayValue()).replace(/\d{1,2}(\s*月)/, month + '$1');
  sh.getRange(start, 1).setValue(title);
  // 清空資料列中「不是公式」的格子；打勾框改回未勾
  var c = prev.cols;
  var firstData = start + (prev.firstRow - prev.titleRow), dataRows = prev.subtotalRow - prev.firstRow;
  if (dataRows > 0) {
    var rng = sh.getRange(firstData, 1, dataRows, width);
    var f = rng.getFormulas();
    for (var i = 0; i < dataRows; i++) {
      for (var k = 0; k < width; k++) {
        if (f[i][k]) continue;
        if (k === c.done) sh.getRange(firstData + i, k + 1).setValue(false);
        else sh.getRange(firstData + i, k + 1).clearContent();
      }
    }
  }
  var created = { month: month, titleRow: start, headerRow: start + 1, firstRow: firstData, subtotalRow: start + height - 1, sheet: sh, cols: c };
  dayNote_('收到 ' + month + ' 月的第一筆回收，已照上個月的格式在主檔「' + esc_(sh.getName()) + '」第 ' + start + ' 列建立「' + esc_(title) + '」，請確認');
  return created;
}

/** 所有區塊中的回收資料列 */
function readRecycleRows_() {
  var rows = [];
  recycleBlocks_().forEach(function (b) {
    if (b.subtotalRow <= b.firstRow) return;
    var c = b.cols;
    var width = Math.max(c.store, c.total, c.note, c.done) + 1;
    b.sheet.getRange(b.firstRow, 1, b.subtotalRow - b.firstRow, width).getValues().forEach(function (r, i) {
      rows.push({
        sheet: b.sheet, row: b.firstRow + i, noteCol: c.note,
        store: String(r[c.store] || '').trim(), total: c.total >= 0 ? r[c.total] : 0,
        note: c.note >= 0 ? String(r[c.note] || '') : '', done: c.done >= 0 ? r[c.done] === true : false
      });
    });
  });
  return rows;
}

/** 產單前：把「折貨款」加到各店的折讓金額 */
function applyRecycleCredits_(groups) {
  var rows;
  try { rows = readRecycleRows_(); } catch (e) { console.error('讀取回收統計失敗', e); return ''; }
  var lines = [];
  groups.forEach(function (g) {
    var credits = Core.recycleCredits(rows, g.store).filter(function (r) { return r.noteCol >= 0; });
    if (!credits.length) return;
    var sum = credits.reduce(function (a, r) { return a + Number(r.total); }, 0);
    g.discount = (Number(g.discount) || 0) + sum;
    g.recycleUsed = credits;
    lines.push(g.store + ' 折抵回收貨款 ' + sum + ' 元');
  });
  return lines.length ? '<p>♻ 回收折貨款已填入折讓金額：' + lines.map(esc_).join('、') + '（已在回收統計備註註明；確認後請手動打勾）</p>' : '';
}

/** 產單成功後：在回收統計備註註明已折抵，避免下次重複折抵（打勾仍由人工） */
function markRecycleUsed_(groups, today) {
  groups.forEach(function (g) {
    (g.recycleUsed || []).forEach(function (r) {
      r.sheet.getRange(r.row, r.noteCol + 1).setValue(r.note + '（已於 ' + today.slice(5).replace('-', '/') + ' 單據 ' + g.orderNo + ' 折抵）');
    });
  });
}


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


/**
 * 表格外觀與操作：狀態顏色、隱藏技術欄位、「確認」勾選、總覽頁。
 * 只改外觀與輔助功能，不影響資料欄位的位置。
 */

var STATUS_COLORS = {
  '待確認': { row: '#fff6e0', cell: '#f6c453' },
  '建議': { row: '#eef4ff', cell: '#a9c4f5' },
  '待出貨': { row: '#eaf6ee', cell: '#8fd0a6' },
  '已產單': { row: '#f3f4f6', cell: '#c9ced6' },
  '已手打': { row: '#f3f4f6', cell: '#c9ced6' },
  '已出貨': { row: '#f3f4f6', cell: '#c9ced6' },
  '暫緩': { row: '#fdeeee', cell: '#eaa3a3' },
  '取消': { row: '#fdeeee', cell: '#eaa3a3' }
};
var HEADER_BG = '#1f4e9c';

var FONT_SIZE = 12;        // 內容
var HEADER_FONT_SIZE = 13; // 標題列

function menuFormatSheets() { showResult_({ message: formatSheets_().join('\n') }); }

/** 每一步各自執行並回報結果 */
function formatSheets_() {
  var ss = SpreadsheetApp.getActive();
  var results = [];
  var step = function (name, fn) {
    try { fn(); results.push('✅ ' + name); }
    catch (e) { results.push('❌ ' + name + '：' + (e && e.message || e)); console.error(name, e && e.stack || e); }
  };
  step('出貨清單', function () { var sh = ss.getSheetByName(SHEET.ORDERS); if (sh) formatOrderSheet_(sh, true); });
  step('LINE試跑', function () { var sh = ss.getSheetByName(LINE_SHEET.TRIAL); if (sh) formatOrderSheet_(sh, false); });
  step('LINE帳號對照（店家下拉選單）', function () {
    var sh = ss.getSheetByName(LINE_SHEET.BIND);
    if (!sh) return;
    if (sh.getLastColumn() < 7 || !String(sh.getRange(1, 7).getValue()).trim()) sh.getRange(1, 1, 1, BIND_HEADERS.length).setValues([BIND_HEADERS]).setFontWeight('bold');
    migrateBindConfirm_(sh);
    formatSimple_(sh, { 1: 60, 2: 220, 3: 240, 4: 110, 5: 150, 6: 260, 7: 110, 8: 320, 9: 150 }, [1, 4]);
    sh.getRange(2, BIND_OK, sh.getMaxRows() - 1, 1).insertCheckboxes();
    sh.getRange(1, 3).setNote('系統用 LINE 名稱比對廠商清冊聯絡人先填好；不對就從下拉選單改');
    sh.getRange(1, BIND_OK).setNote('核對店家後勾選：這個 LINE 的訂單才會進出貨清單');
    sh.setConditionalFormatRules([SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=AND($A2<>"",$I2<>TRUE,$G2<>TRUE)')
      .setBackground('#fff6e0').setRanges([sh.getRange(2, 1, sh.getMaxRows() - 1, BIND_OK)]).build()]);
    sh.getRange(2, 8, sh.getMaxRows() - 1, 1).setWrap(true).setFontColor('#5b6676');
    sh.getRange(2, 7, sh.getMaxRows() - 1, 1).insertCheckboxes();
    sh.getRange(2, 3, sh.getMaxRows() - 1, 1).setDataValidation(SpreadsheetApp.newDataValidation()
      .requireValueInRange(ss.getSheetByName(SHEET.VENDORS).getRange('C2:C'), true).setAllowInvalid(false)
      .setHelpText('從廠商清冊選擇店家；找不到請先在主檔廠商清冊建檔').build()).setBackground('#fffbe6');
  });
  step('型號對照（型號下拉選單）', function () {
    var sh = ss.getSheetByName(SHEET.ALIASES);
    if (!sh) return;
    formatSimple_(sh, { 1: 200, 2: 180, 3: 150 }, []);
    sh.getRange(2, 2, sh.getMaxRows() - 1, 1).setDataValidation(SpreadsheetApp.newDataValidation()
      .requireValueInRange(ss.getSheetByName(SHEET.INVOICE).getRange('P3:P103'), true).setAllowInvalid(false).build());
    sh.getRange(2, 3, sh.getMaxRows() - 1, 1).setDataValidation(SpreadsheetApp.newDataValidation()
      .requireValueInList(['4', '8'], true).setAllowInvalid(true).build());
  });
  step('新客戶待建檔', function () { formatNewCustomerSheet_(ensureSheet_(NEW_SHEET, NEW_HEADERS)); });
  step('訊息紀錄', function () { formatSimple_(ss.getSheetByName(LINE_SHEET.LOG), { 1: 150, 2: 60, 3: 60, 4: 70, 5: 440, 6: 60, 7: 90, 8: 60, 9: 110 }, [2, 3, 6, 8]); });
  step('批次紀錄', function () { formatSimple_(ss.getSheetByName(SHEET.BATCHES), { 1: 120, 2: 150, 3: 80, 4: 80, 5: 280, 6: 130, 7: 130, 8: 130, 9: 170, 10: 130 }, []); });
  step('設定', function () { formatConfig_(ss.getSheetByName(SHEET.CONFIG)); });
  step('總覽', buildOverview_);
  step('分頁排序與模板保護', arrangeTabs_);
  return results;
}

function headerStyle_(sh, n) {
  sh.getRange(1, 1, sh.getMaxRows(), n).setFontSize(FONT_SIZE);
  sh.getRange(1, 1, 1, n).setFontWeight('bold').setFontColor('#ffffff').setBackground(HEADER_BG).setVerticalAlignment('middle').setFontSize(HEADER_FONT_SIZE);
  sh.setRowHeight(1, 34);
  sh.setFrozenRows(1);
}

function formatOrderSheet_(sh, isOrders) {
  var n = ORDER_HEADERS.length;
  headerStyle_(sh, n);
  var widths = { '訂單ID': 70, '收單時間': 120, '出貨日': 95, '店家': 170, '型號': 130, '數量': 55, '8pin數': 60, '附註': 140,
    '狀態': 80, '批次': 95, '單據編號': 140, '來源': 60, '系統訊息': 360, '折讓金額': 80, '已收金額': 80, '確認': 55, '價格組合': 110 };
  ORDER_HEADERS.forEach(function (h, i) { if (widths[h]) sh.setColumnWidth(i + 1, widths[h]); });
  var rows = sh.getMaxRows() - 1;
  sh.getRange(2, COL['收單時間'] + 1, rows, 1).setNumberFormat('mm/dd hh:mm');
  sh.getRange(2, COL['系統訊息'] + 1, rows, 1).setWrap(true).setFontColor('#5b6676');
  sh.getRange(2, 1, rows, n).setVerticalAlignment('top');
  sh.getRange(2, COL['數量'] + 1, rows, 2).setHorizontalAlignment('center');
  // 內部用欄位收起來（資料還在，右鍵「取消隱藏」可看）
  ['訂單ID', '來源'].forEach(function (h) { sh.hideColumns(COL[h] + 1); });
  // 下拉選單：店家（廠商清冊）、型號（出貨單型號表）、狀態
  var ss = SpreadsheetApp.getActive();
  var dv = function (col, rule) { sh.getRange(2, COL[col] + 1, rows, 1).setDataValidation(rule); };
  var vendors = ss.getSheetByName(SHEET.VENDORS), inv = ss.getSheetByName(SHEET.INVOICE);
  if (vendors) dv('店家', SpreadsheetApp.newDataValidation().requireValueInRange(vendors.getRange('C2:C'), true)
    .setAllowInvalid(false).setHelpText('從廠商清冊選擇店家').build());
  if (inv) dv('型號', SpreadsheetApp.newDataValidation().requireValueInRange(inv.getRange('P3:P103'), true)
    .setAllowInvalid(false).setHelpText('從出貨單型號表選擇').build());
  dv('狀態', SpreadsheetApp.newDataValidation().requireValueInList(STATUSES, true).setAllowInvalid(false).build());
  if (isOrders) {
    sh.getRange(2, COL['確認'] + 1, rows, 1).insertCheckboxes();
    sh.getRange(1, COL['確認'] + 1).setNote('勾選＝確認無誤，「待確認」或「建議」會變成「待出貨」');
  }
  sh.getRange(1, COL['狀態'] + 1).setNote('待確認：系統不確定，請核對\n待出貨：10:00 會產單\n已產單：已印過\n已手打／暫緩／取消：不產單');
  // 狀態顏色：整列淡色、狀態格深色
  var all = sh.getRange(2, 1, rows, n), statusCol = sh.getRange(2, COL['狀態'] + 1, rows, 1);
  var letter = columnLetter_(COL['狀態'] + 1);
  var rules = [];
  Object.keys(STATUS_COLORS).forEach(function (st) {
    rules.push(SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(st).setBackground(STATUS_COLORS[st].cell).setBold(true).setRanges([statusCol]).build());
  });
  Object.keys(STATUS_COLORS).forEach(function (st) {
    rules.push(SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=$' + letter + '2="' + st + '"').setBackground(STATUS_COLORS[st].row).setRanges([all]).build());
  });
  // 資料有誤（系統訊息以 ⚠ 開頭且仍待出貨）：紅字提醒
  rules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=AND($' + letter + '2="待出貨",LEFT($' + columnLetter_(COL['系統訊息'] + 1) + '2,1)="⚠")')
    .setFontColor('#c0392b').setRanges([sh.getRange(2, COL['系統訊息'] + 1, rows, 1)]).build());
  sh.setConditionalFormatRules(rules);
  if (!sh.getFilter()) sh.getRange(1, 1, sh.getMaxRows(), n).createFilter();
}

function formatSimple_(sh, widths, hideCols) {
  if (!sh) return;
  var n = Math.max(sh.getLastColumn(), 1);
  headerStyle_(sh, n);
  Object.keys(widths).forEach(function (c) { if (Number(c) <= sh.getMaxColumns()) sh.setColumnWidth(Number(c), widths[c]); });
  (hideCols || []).forEach(function (c) { if (c <= sh.getMaxColumns()) sh.hideColumns(c); });
}

/** 設定：常用的放前面標成淺藍，進階的灰字 */
var CONFIG_COMMON = ['通知Email', '單據編號月份', '單據編號最後流水號', SUPPLEMENT_KEY, '試跑模式', 'AI判讀', '主批次時間', '當日截止時間', '輸出PDF', '開發票價格組合'];
function formatConfig_(sh) {
  if (!sh) return;
  headerStyle_(sh, 3);
  sh.setColumnWidth(1, 190); sh.setColumnWidth(2, 260); sh.setColumnWidth(3, 520);
  var n = sh.getLastRow() - 1;
  if (n < 1) return;
  var keys = sh.getRange(2, 1, n, 1).getValues();
  sh.getRange(2, 3, n, 1).setFontColor('#6b7280').setWrap(true);
  keys.forEach(function (k, i) {
    var common = CONFIG_COMMON.indexOf(k[0]) >= 0;
    sh.getRange(i + 2, 1, 1, 2).setBackground(common ? '#e6eefb' : null).setFontWeight(common ? 'bold' : 'normal');
  });
  sh.getRange(1, 1).setNote('淺藍色是常用設定；其他是列印、合併時間等進階設定，平常不用改');
}

/** 總覽：打開試算表第一眼看到今天要處理的事 */
function buildOverview_() {
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName('總覽') || ss.insertSheet('總覽', 0);
  sh.clear();
  sh.setHiddenGridlines(true);
  var O = "'" + SHEET.ORDERS + "'!", T = "'" + LINE_SHEET.TRIAL + "'!", B = "'" + LINE_SHEET.BIND + "'!", R = "'" + SHEET.BATCHES + "'!";
  var st = columnLetter_(COL['狀態'] + 1), dt = columnLetter_(COL['出貨日'] + 1);
  var cells = [
    ['華暉出貨總覽', ''],
    ['今天', '=TEXT(TODAY(),"yyyy/mm/dd（ddd）")'],
    ['', ''],
    ['⚠ 待確認（請核對後勾「確認」）', '=COUNTIF(' + O + st + ':' + st + ',"待確認")'],
    ['📦 待出貨（下次 10:00 產單）', '=COUNTIFS(' + O + st + ':' + st + ',"待出貨",' + O + dt + ':' + dt + ',"<="&TODAY())'],
    ['🗓 之後出貨的待出貨', '=COUNTIFS(' + O + st + ':' + st + ',"待出貨",' + O + dt + ':' + dt + ',">"&TODAY())'],
    ['🧪 LINE 試跑：建議／待確認', '=COUNTIF(' + T + st + ':' + st + ',"建議")&" ／ "&COUNTIF(' + T + st + ':' + st + ',"待確認")'],
    ['👤 等待確認店家的 LINE 帳號', '=COUNTIFS(' + B + 'A2:A,"<>",' + B + 'I2:I,"<>TRUE",' + B + 'G2:G,"<>TRUE")'],
    ['', '']
  ];
  sh.getRange(1, 1, cells.length, 2).setValues(cells);
  sh.getRange('A1:G60').setFontSize(FONT_SIZE);
  sh.getRange('A1').setFontSize(20).setFontWeight('bold').setFontColor(HEADER_BG);
  sh.getRange('A2:B2').setFontSize(14);
  sh.getRange('A4:B8').setFontSize(14);
  sh.getRange('B4:B8').setFontWeight('bold').setHorizontalAlignment('center');
  sh.getRange('A4:B4').setBackground('#fff6e0');
  sh.getRange('A5:B5').setBackground('#eaf6ee');
  sh.setColumnWidth(1, 300); sh.setColumnWidth(2, 140);
  [3, 4, 5, 6].forEach(function (c) { sh.setColumnWidth(c, 140); });
  sh.setColumnWidth(7, 380);

  var q = function (row, title, formula) {
    sh.getRange(row, 1).setValue(title).setFontWeight('bold').setFontSize(14).setFontColor(HEADER_BG);
    sh.getRange(row + 1, 1).setFormula(formula);
  };
  var c = function (h) { return 'Col' + (COL[h] + 1); };
  q(10, '待確認清單', '=IFERROR(QUERY({' + O + 'A2:Z},"select ' + [c('店家'), c('型號'), c('數量'), c('出貨日'), c('附註'), c('系統訊息')].join(',') +
    ' where ' + c('狀態') + '=\'待確認\' limit 17 label ' + c('店家') + ' \'店家\',' + c('型號') + ' \'型號\',' + c('數量') + ' \'數量\',' + c('出貨日') + ' \'出貨日\',' + c('附註') + ' \'附註\',' + c('系統訊息') + ' \'原因／原文\'",0),"（沒有待確認）")');
  q(30, '等待確認店家的 LINE 帳號（到「LINE帳號對照」核對店家後勾「確認店家」）', '=IFERROR(QUERY({' + B + 'A2:I},"select Col2, Col3, Col8 where Col1 is not null and (Col9 is null or Col9 = false) and (Col7 is null or Col7 = false) limit 9 label Col2 \'LINE名稱\', Col3 \'店家（系統建議）\', Col8 \'最近訊息\'",0),"（全部已確認）")');
  q(42, '最近 5 次產單', '=IFERROR(QUERY(SORT({' + R + 'A2:J},2,FALSE),"select Col1, Col3, Col4, Col6, Col7 where Col1 is not null limit 5 label Col1 \'批次\', Col3 \'類型\', Col4 \'店家數\', Col6 \'出貨單PDF\', Col7 \'貨運單PDF\'",0),"（尚未產單）")');
  sh.getRange('A11:G28').setWrap(true).setVerticalAlignment('top');
  // 清單最多顯示幾列，超過會撞到下一區塊變成 #REF!；出貨日顯示成日期（不然會是 46367 這種數字）
  sh.getRange('D12:D29').setNumberFormat('yyyy/mm/dd');
  sh.getRange(29, 1).setValue('').setNote('待確認超過 17 筆時只顯示前 17 筆，完整清單請看工作台「確認訂單」');
  sh.getRange(41, 1).setNote('等待確認店家超過 9 個時只顯示前 9 個，完整清單請看工作台「確認店家」');
  sh.setTabColor('#1f4e9c');
}

/** 分頁順序：常用在前，模板與紀錄在後並標灰 */
function arrangeTabs_() {
  var ss = SpreadsheetApp.getActive();
  var order = ['總覽', SHEET.ORDERS, LINE_SHEET.TRIAL, LINE_SHEET.BIND, NEW_SHEET, SHEET.CONFIG, SHEET.ALIASES, SHEET.HOLIDAYS, SHEET.PARSE_TEST,
    LINE_SHEET.LOG, 'AI使用紀錄', SHEET.BATCHES, SHEET.INVOICE, SHEET.LABEL, SHEET.VENDORS];
  var colors = {};
  colors[SHEET.ORDERS] = '#2f7d4f'; colors[LINE_SHEET.TRIAL] = '#7fa8ee'; colors[LINE_SHEET.BIND] = '#f6c453'; colors[NEW_SHEET] = '#a3620a';
  [LINE_SHEET.LOG, 'AI使用紀錄', SHEET.BATCHES, SHEET.INVOICE, SHEET.LABEL, SHEET.VENDORS].forEach(function (n) { colors[n] = '#9aa3af'; });
  var pos = 1;
  order.forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) return;
    ss.setActiveSheet(sh);
    ss.moveActiveSheet(pos++);
    if (colors[name]) sh.setTabColor(colors[name]);
  });
  // 模板：誤改時跳出警告（仍可修改）
  [SHEET.INVOICE, SHEET.LABEL, SHEET.VENDORS].forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (sh && !sh.getProtections(SpreadsheetApp.ProtectionType.SHEET).length) {
      sh.protect().setDescription(name + '：系統模板／同步資料，修改前請確認').setWarningOnly(true);
    }
  });
  ss.setActiveSheet(ss.getSheetByName('總覽'));
}

/** 出貨清單「確認」勾選：待確認／建議 → 待出貨 */
function handleConfirmEdit_(range) {
  var sh = range.getSheet();
  for (var r = range.getRow(); r < range.getRow() + range.getNumRows(); r++) {
    if (r < 2) continue;
    var box = sh.getRange(r, COL['確認'] + 1);
    if (box.getValue() !== true) continue;
    var stCell = sh.getRange(r, COL['狀態'] + 1);
    var st = stCell.getValue();
    if (st === '待確認' || st === '建議') {
      var missing = [];
      if (!sh.getRange(r, COL['店家'] + 1).getValue()) missing.push('店家');
      if (!sh.getRange(r, COL['型號'] + 1).getValue()) missing.push('型號');
      if (!sh.getRange(r, COL['數量'] + 1).getValue()) missing.push('數量');
      if (!sh.getRange(r, COL['出貨日'] + 1).getValue()) missing.push('出貨日');
      if (missing.length) {
        box.setValue(false);
        box.setNote('還缺：' + missing.join('、') + '，補上後再勾選');
        continue;
      }
      stCell.setValue('待出貨');
      box.setNote('已確認 ' + Utilities.formatDate(new Date(), TZ, 'MM/dd HH:mm'));
    }
    box.setValue(false);
  }
}

function columnLetter_(n) {
  var s = '';
  while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}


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
  var track = [];
  try { track = wbTracks_(today); } catch (e) { console.error('讀取追蹤事項失敗', e); }
  lap('追蹤事項');
  var now = Utilities.formatDate(new Date(), TZ, 'HH:mm');
  var d = {
    today: today,
    now: now,
    trial: truthy_(cfg['試跑模式']),
    mainDone: PropertiesService.getScriptProperties().getProperty('mainDone') === today,
    afterMain: now >= String(cfg['主批次時間'] || '10:00'),
    stores: stores, products: products, combos: combos, pays: pays,
    orders: orders, bindings: binds, customers: custs, supplement: sup, overview: overview, track: track,
    trackTypes: TRACK_TYPES, trackMethods: TRACK_METHODS, unprinted: wbUnprinted_(today),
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
    return sheetRows_(SpreadsheetApp.getActive().getSheetByName(name), ORDER_HEADERS.length);
  });
}

function wbDateStr_(d) {
  if (isDate_(d)) return fmtDate_(d);
  return Core.normalizeDate(d) || '';
}

function wbBindNames_() {
  var map = {};
  wbBindRows_().forEach(function (r) { if (r[0]) map[r[0]] = String(r[1]); });
  return map;
}

function wbBindRows_() {
  return memo_('wbbind', function () { return sheetRows_(SpreadsheetApp.getActive().getSheetByName(LINE_SHEET.BIND), BIND_OK); });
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
  var rows = wbBindRows_();
  if (!rows.length) return [];
  var parked = {};
  var log = ss.getSheetByName(LINE_SHEET.LOG);
  // 訊息紀錄很大：只有在有待確認的帳號時才讀
  var open = rows.some(function (r) { return r[0] && r[BIND_OK - 1] !== true && r[6] !== true; });
  var lastLog = open && log ? log.getLastRow() : 0;
  if (lastLog > 1) {
    // 只看最近 1500 則（等待中的訊息都是最近的），不讀整張
    var from = Math.max(2, lastLog - 1499);
    log.getRange(from, 1, lastLog - from + 1, LOG_COL['狀態'] + 1).getValues().forEach(function (r) {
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
  var out = [];
  sheetRows_(SpreadsheetApp.getActive().getSheetByName(NEW_SHEET), NEW_HEADERS.length).forEach(function (r, i) {
    var st = String(r[NC['狀態']] || '');
    if (!r[NC['LINE對話ID']] || /^(已建檔|非經銷|已綁定)/.test(st)) return;
    var f = {};
    WB_CUST_FIELDS.forEach(function (k) { f[k] = String(r[NC[k]] || ''); });
    out.push({ row: i + 2, chatId: String(r[NC['LINE對話ID']]), name: String(r[NC['LINE名稱']] || ''), first: String(r[NC['第一則訊息']] || ''), status: st, fields: f });
  });
  return out;
}

function wbPays_() {
  return unique_(vendorRows_().map(function (x) { return String(x[15]).trim(); })).filter(String);
}

/** 今天要出、還沒產單的訂單（主批次後就是「補單」） */
function wbSupplementList_(today) {
  var cfg = readConfig_();
  var built = Core.buildGroups(readOrders_(wbSheetValues_(SHEET.ORDERS).map(function (r) { return r.slice(); })).rows, {
    today: today, vendors: readVendorNames_(), products: readProducts_(), combos: readCombos_(), // 跟產單用一樣的檢查，清單上的店家才一定產得出來
    eligible: splitList_(cfg['10+1適用型號']), giftExcept: Core.parseGiftExcept(cfg['10+1例外'])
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
  sheetRows_(ss.getSheetByName(SHEET.BATCHES), 7).forEach(function (r) {
    if (!isDate_(r[1]) || fmtDate_(r[1]) !== today) return;
    batches.push({ id: String(r[0]), time: Utilities.formatDate(r[1], TZ, 'HH:mm'), type: String(r[2]), stores: r[3], nos: String(r[4]), inv: String(r[5]), lbl: String(r[6]) });
  });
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
    var trackMsg = applyTracksToOrder_(p.track, sh, found[p.items[0].id].row, p.store, ship);
  } finally {
    lock.releaseLock();
  }
  return '已確認：' + p.store + '，' + p.items.length + ' 個品項改為待出貨（' + ship + '）' + trackMsg;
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


/** 工作台畫面（由 apps-script/Workbench.html 嵌入） */
var WB_HTML = "<!DOCTYPE html>\n<html><head><meta charset=\"utf-8\"><base target=\"_top\">\n<style>\n:root{--bg:#f4f6f9;--card:#fff;--ink:#1d2430;--mute:#6b7380;--line:#dde2ea;--blue:#1f4e9c;--blue2:#e3ebf8;--green:#2f7d4f;--green2:#e4f3ea;--red:#b3362b;--red2:#fbe9e7;--amber:#a3620a;--amber2:#fdf1dc}\n*{box-sizing:border-box}\nbody{margin:0;font-family:Arial,\"Noto Sans TC\",\"Microsoft JhengHei\",sans-serif;font-size:14px;color:var(--ink);background:var(--bg)}\n.app{display:flex;height:100vh}\nnav{width:190px;flex:none;background:#fff;border-right:1px solid var(--line);display:flex;flex-direction:column;padding:12px 8px}\nnav button.tab{display:flex;justify-content:space-between;align-items:center;width:100%;border:0;background:none;padding:11px 12px;margin:2px 0;border-radius:8px;font-size:15px;color:var(--ink);cursor:pointer;text-align:left}\nnav button.tab:hover{background:var(--bg)}\nnav button.tab.on{background:var(--blue2);color:var(--blue);font-weight:bold}\n.badge{min-width:24px;padding:1px 8px;border-radius:12px;background:#e8ebf0;color:var(--mute);font-size:13px;text-align:center}\n.badge.hot{background:var(--red);color:#fff}\nnav .foot{margin-top:auto;font-size:12px;color:var(--mute);padding:8px}\nmain{flex:1;overflow:auto;padding:16px 20px 60px}\n.top{display:flex;align-items:center;gap:10px;margin-bottom:12px}\n.top h2{margin:0;font-size:19px}\n.top .sp{flex:1}\n.pill{padding:2px 10px;border-radius:12px;font-size:12px;background:var(--amber2);color:var(--amber);font-weight:bold}\n.hint{color:var(--mute);margin:0 0 12px}\n.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin-bottom:12px;transition:opacity .2s}\n.card.busy{opacity:.45;pointer-events:none}\n.card .err{background:var(--red2);color:var(--red);padding:8px 10px;border-radius:6px;margin-bottom:10px}\n.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}\n.who{font-size:16px;font-weight:bold}\n.meta{color:var(--mute);font-size:13px}\n.why{background:var(--amber2);color:#6d4206;border-radius:6px;padding:7px 10px;margin:10px 0 6px;white-space:pre-wrap}\n.orig{background:#f6f7f9;border-left:3px solid #c5ccd6;padding:7px 10px;margin:6px 0 10px;white-space:pre-wrap;color:#3b4350}\nlabel.f{display:flex;flex-direction:column;font-size:12px;color:var(--mute);gap:3px}\ninput,select{font:inherit;padding:6px 8px;border:1px solid #c5ccd6;border-radius:6px;background:#fff;color:var(--ink)}\ninput:focus,select:focus{outline:2px solid var(--blue2);border-color:var(--blue)}\ninput.bad,select.bad{border-color:var(--red);background:var(--red2)}\ntable.items{border-collapse:collapse;margin:4px 0 10px}\ntable.items th{font-weight:normal;font-size:12px;color:var(--mute);text-align:left;padding:2px 6px}\ntable.items td{padding:3px 6px}\n.acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}\n.btn{text-decoration:none;font:inherit;border:1px solid var(--line);background:#fff;color:var(--ink);padding:8px 14px;border-radius:7px;cursor:pointer}\n.btn:hover{background:var(--bg)}\n.btn.ok{background:var(--green);border-color:var(--green);color:#fff;font-weight:bold}\n.btn.ok:hover{filter:brightness(1.08)}\n.btn.pri{background:var(--blue);border-color:var(--blue);color:#fff;font-weight:bold}\n.btn.warn{color:var(--red);border-color:#e7b9b3}\n.btn.sm{padding:3px 8px;font-size:13px}\n.btn.link{border:0;background:none;color:var(--blue);padding:8px 6px}\n.empty{text-align:center;color:var(--mute);padding:60px 0;font-size:15px}\n.empty b{display:block;font-size:34px;margin-bottom:8px}\n.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}\n.grid label.f input,.grid label.f select{width:100%}\n.req{color:var(--red)}\n.stat{display:flex;gap:12px;margin-bottom:14px}\n.stat div{flex:1;background:#fff;border:1px solid var(--line);border-radius:10px;padding:12px 14px}\n.stat b{display:block;font-size:26px}\n.list{margin:4px 0 0;padding-left:20px}\n#toast{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);background:#1d2430;color:#fff;padding:10px 16px;border-radius:8px;display:none;align-items:center;gap:14px;max-width:80%;z-index:9}\n#toast.err{background:var(--red)}\n#toast button{background:none;border:1px solid #fff8;color:#fff;border-radius:5px;padding:3px 10px;cursor:pointer;font:inherit}\n.load{color:var(--mute);padding:40px;text-align:center}\n.trk{background:var(--blue2);border-radius:6px;padding:8px 10px;margin:8px 0}\n.trk label{display:flex;gap:8px;align-items:flex-start;margin:4px 0;cursor:pointer}\n.tpill{padding:2px 8px;border-radius:10px;font-size:12px;background:var(--blue2);color:var(--blue);font-weight:bold}\n.tpill.due{background:var(--red2);color:var(--red)}\n.tlog{font-size:12px;color:var(--mute);white-space:pre-wrap;margin-top:6px}\ndetails.add{background:#fff;border:1px dashed #b8c2d3;border-radius:10px;padding:10px 14px;margin-bottom:12px}\ndetails.add summary{cursor:pointer;font-weight:bold;color:var(--blue)}\n#ask{position:fixed;inset:0;background:rgba(29,36,48,.35);display:none;align-items:center;justify-content:center;z-index:30}\n#ask .box{background:#fff;border-radius:12px;padding:20px 22px;max-width:440px;width:90%;box-shadow:0 10px 30px rgba(0,0,0,.25)}\n#ask p{margin:0 0 16px;font-size:15px;line-height:1.6;white-space:pre-wrap}\n#ask .acts{justify-content:flex-end;margin:0}\n#printarea{display:none}\n#printmask{position:fixed;inset:0;background:rgba(29,36,48,.55);color:#fff;display:none;align-items:center;justify-content:center;font-size:18px;z-index:20}\n@media print{.app,#toast,#printmask,#ask{display:none!important}body{background:#fff}#printarea{display:block}#printarea img{display:block;margin:0 auto;break-after:page;break-inside:avoid}#printarea img:last-child{break-after:auto}}\n</style><style id=\"pgsize\">@page{size:A4;margin:0}</style></head>\n<body>\n<div class=\"app\">\n  <nav>\n    <button class=\"tab\" data-t=\"today\"><span>📊 今日概況</span><span></span></button>\n    <button class=\"tab\" data-t=\"binds\"><span>🏪 確認店家</span><span class=\"badge\" id=\"n-binds\">·</span></button>\n    <button class=\"tab\" data-t=\"custs\"><span>🆕 新客戶</span><span class=\"badge\" id=\"n-custs\">·</span></button>\n    <button class=\"tab\" data-t=\"orders\"><span>📝 確認訂單</span><span class=\"badge\" id=\"n-orders\">·</span></button>\n    <button class=\"tab\" data-t=\"sup\"><span>🖨 補單</span><span class=\"badge\" id=\"n-sup\">·</span></button>\n    <button class=\"tab\" data-t=\"track\"><span>📌 追蹤</span><span class=\"badge\" id=\"n-track\">·</span></button>\n    <div class=\"foot\">\n      <button class=\"btn\" style=\"width:100%;margin-bottom:6px\" onclick=\"refresh(true)\">🔄 重新整理</button>\n      <button class=\"btn\" style=\"width:100%\" onclick=\"processLine(this)\">📥 立刻整理 LINE 訊息</button>\n      <p id=\"stamp\"></p>\n    </div>\n  </nav>\n  <main id=\"main\"><div class=\"load\">讀取中…</div></main>\n</div>\n<div id=\"ask\"><div class=\"box\"><p id=\"ask-msg\"></p><div class=\"acts\"><button class=\"btn\" id=\"ask-no\">取消</button><button class=\"btn ok\" id=\"ask-yes\">確定</button></div></div></div><div id=\"printarea\"></div><div id=\"printmask\">準備列印中…</div>\n<div id=\"toast\"><span id=\"toast-msg\"></span><button id=\"toast-btn\" style=\"display:none\"></button></div>\n<datalist id=\"dl-stores\"></datalist>\n<script>\nvar D = null, TAB = 'today', BUSY = 0, TIMER = null, DIRTY = false;\n// WGEN：每送出一個寫入就 +1。讀取送出後若又有寫入，那份資料是寫入前的舊資料，不能拿來蓋畫面（否則確認過的卡片會跑回來）\n// PEND：剛確認、還在寫入的補單店家（不放在 D 裡，重新讀取時才不會被弄丟或卡住）\nvar WGEN = 0, PEND = [];\ndocument.addEventListener('input', function () { DIRTY = true; });\n\nfunction esc(s) { return String(s == null ? '' : s).replace(/[&<>\"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', \"'\": '&#39;' }[c]; }); }\nfunction $(id) { return document.getElementById(id); }\n\nfunction call(fn, arg) {\n  return new Promise(function (ok, fail) {\n    google.script.run.withSuccessHandler(ok).withFailureHandler(function (e) { fail(e && e.message ? e.message : String(e)); })[fn](arg);\n  });\n}\n\n/** 工作台裡的確認視窗（取代瀏覽器跳在畫面最上方的確認框）；回傳 Promise<boolean> */\nfunction ask(msg, yes) {\n  return new Promise(function (ok) {\n    $('ask-msg').textContent = msg; $('ask-yes').textContent = yes || '確定';\n    $('ask').style.display = 'flex';\n    var done = function (v) { $('ask').style.display = 'none'; $('ask-yes').onclick = $('ask-no').onclick = null; ok(v); };\n    $('ask-yes').onclick = function () { done(true); }; $('ask-no').onclick = function () { done(false); };\n    $('ask-yes').focus();\n  });\n}\n\nfunction toast(msg, isErr, undo) {\n  var t = $('toast');\n  $('toast-msg').textContent = msg;\n  t.className = isErr ? 'err' : '';\n  var b = $('toast-btn');\n  if (undo) { b.style.display = ''; b.textContent = '復原'; b.onclick = function () { t.style.display = 'none'; undo(); }; }\n  else b.style.display = 'none';\n  t.style.display = 'flex';\n  clearTimeout(t._h);\n  t._h = setTimeout(function () { t.style.display = 'none'; }, undo ? 8000 : (isErr ? 7000 : 3500));\n}\n\nvar LOADING = 0;\nfunction refresh(manual) {\n  if ((BUSY || DIRTY) && !manual) return; // 有人正在填寫就不自動更新，避免蓋掉\n  if (BUSY) return; // 還有寫入沒完成：讀到的會是舊資料，等寫完會自動再讀\n  if (!D) $('main').innerHTML = '<div class=\"load\">讀取中…</div>';\n  LOADING++; stamp();\n  var gen = WGEN;\n  call('wbData').then(function (d) {\n    LOADING--;\n    // 讀取期間又送出寫入：這份是舊資料，丟掉（寫完會再讀一次）\n    if (gen !== WGEN || BUSY) { stamp(); return; }\n    // 讀取期間有人開始填寫，就先不蓋掉畫面，等下一次\n    if (DIRTY && !manual && D) { stamp(); return; }\n    show(d);\n  }).catch(function (e) {\n    LOADING--; stamp();\n    if (!D) $('main').innerHTML = '<div class=\"empty\"><b>⚠</b>讀取失敗：' + esc(e) + '</div>'; else toast('更新失敗：' + e, true);\n  });\n}\nfunction show(d) {\n  D = d;\n  $('dl-stores').innerHTML = d.stores.map(function (s) { return '<option value=\"' + esc(s) + '\">'; }).join('');\n  render();\n}\nfunction stamp() {\n  if (!D) return;\n  $('stamp').textContent = '更新於 ' + D.now + (LOADING ? '　⟳' : '') + (D.trial ? '｜試跑模式' : '');\n}\n\nfunction counts() {\n  var c = { orders: live(D.orders).length, binds: live(D.bindings).length, custs: live(D.customers).length, sup: (D.mainDone ? pendingSup() : 0) + unprinted('inv').length };\n  Object.keys(c).forEach(function (k) { var el = $('n-' + k); el.textContent = c[k]; el.className = 'badge' + (c[k] ? ' hot' : ''); });\n  // 追蹤：顯示還沒處理完的筆數；有到了提醒日的才標紅\n  var tk = live(D.track || []), te = $('n-track');\n  te.textContent = tk.length; te.className = 'badge' + (tk.some(function (t) { return t.due; }) ? ' hot' : '');\n  stamp();\n}\n\nfunction render() {\n  if (!D) return;\n  counts();\n  document.querySelectorAll('nav .tab').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-t') === TAB); });\n  var f = { orders: renderOrders, binds: renderBinds, custs: renderCusts, sup: renderSup, today: renderToday, track: renderTrack }[TAB];\n  $('main').innerHTML = f();\n  DIRTY = false;\n}\n\nfunction saveTab() { try { localStorage.setItem('wbTab', TAB); } catch (e) {} }\nfunction setTab(t) {\n  var go = function () { TAB = t; try { localStorage.setItem('wbTab', t); } catch (e) {} render(); };\n  if (!DIRTY) return go();\n  ask('這一頁有還沒確認的修改，切換分頁會清掉，確定嗎？', '切換').then(function (y) { if (y) go(); });\n}\ndocument.querySelectorAll('nav .tab').forEach(function (b) { b.onclick = function () { setTab(b.getAttribute('data-t')); }; });\n\nfunction head(title, hint, acts) {\n  return '<div class=\"top\"><h2>' + title + '</h2>' + (D.trial ? '<span class=\"pill\">試跑模式</span>' : '') + '<span class=\"sp\"></span>' +\n    (acts ? '<button class=\"btn ok\" onclick=\"printJob(\\'inv\\',\\'print\\')\">🖨 列印出貨單</button><button class=\"btn ok\" onclick=\"printJob(\\'lbl\\',\\'print\\')\">📦 列印貨運單</button><button class=\"btn pri\" onclick=\"printJob(\\'both\\',\\'mail\\')\">✉ 寄給別人列印</button>' : '') + '</div>' +\n    (hint ? '<p class=\"hint\">' + hint + '</p>' : '');\n}\nfunction empty(msg) { return '<div class=\"empty\"><b>✅</b>' + msg + '</div>'; }\nfunction opts(list, cur, blank) {\n  var h = blank ? '<option value=\"\">' + blank + '</option>' : '';\n  if (cur && list.indexOf(cur) < 0) h += '<option value=\"' + esc(cur) + '\" selected>' + esc(cur) + '（不在清單）</option>';\n  return h + list.map(function (x) { return '<option' + (x === cur ? ' selected' : '') + ' value=\"' + esc(x) + '\">' + esc(x) + '</option>'; }).join('');\n}\n\n/* ───── 待確認訂單 ───── */\nfunction splitSys(sys) {\n  var why = [], orig = [];\n  String(sys || '').split('\\n').forEach(function (l) {\n    if (/^原文：/.test(l)) orig.push(l.replace(/^原文：/, ''));\n    else if (orig.length) orig.push(l);\n    else if (l.trim()) why.push(l.replace(/^⚠\\s*/, ''));\n  });\n  return { why: why.join('\\n'), orig: orig.join('\\n') };\n}\n\nfunction renderOrders() {\n  var h = head('待確認訂單', '核對店家、型號、數量、出貨日，沒問題按「確認出貨」，訂單就會在下一次產單時印出。');\n  if (!live(D.orders).length) return h + empty('沒有需要確認的訂單');\n  return h + D.orders.map(function (o, i) {\n    if (o._done) return '';\n    var s = splitSys(o.sys);\n    return '<div class=\"card\" id=\"o' + i + '\">' +\n      '<div class=\"row\"><span class=\"who\">' + esc(o.store || '（店家未定）') + '</span>' +\n      (o.lineName ? '<span class=\"meta\">LINE：' + esc(o.lineName) + '</span>' : '') +\n      '<span class=\"meta\">收到 ' + esc(o.recv) + '</span>' + (o.trialSheet ? '<span class=\"pill\">LINE試跑</span>' : '') + '</div>' +\n      (s.why ? '<div class=\"why\">⚠ ' + esc(s.why) + '</div>' : '') +\n      (s.orig ? '<div class=\"orig\">' + esc(s.orig) + '</div>' : '') +\n      '<div class=\"row\" style=\"margin-bottom:6px\">' +\n      '<label class=\"f\">店家<input list=\"dl-stores\" class=\"o-store\" style=\"width:230px\" value=\"' + esc(o.store) + '\" placeholder=\"輸入關鍵字搜尋\"></label>' +\n      '<label class=\"f\">出貨日<input type=\"date\" class=\"o-ship\" value=\"' + esc(o.ship) + '\"></label>' +\n      (o.note ? '<span class=\"meta\">附註：' + esc(o.note) + '</span>' : '') + '</div>' +\n      trackBox(o.store) +\n      '<table class=\"items\"><tr><th>型號</th><th>數量</th><th>8pin</th><th></th></tr>' +\n      o.items.map(function (it) {\n        return '<tr data-id=\"' + esc(it.id) + '\"><td><select class=\"o-prod\">' + opts(D.products, it.product, '— 選擇型號 —') + '</select></td>' +\n          '<td><input type=\"number\" min=\"1\" class=\"o-qty\" style=\"width:80px\" value=\"' + esc(it.qty) + '\"></td>' +\n          '<td><input type=\"number\" min=\"0\" class=\"o-pin\" style=\"width:64px\" value=\"' + esc(it.pin8) + '\"></td>' +\n          '<td>' + (o.items.length > 1 ? '<button class=\"btn sm warn\" onclick=\"dropItem(this)\">移除</button>' : '') + '</td></tr>';\n      }).join('') + '</table>' +\n      '<div class=\"acts\"><button class=\"btn ok\" onclick=\"confirmOrder(' + i + ')\">✅ 確認出貨</button>' +\n      '<button class=\"btn\" onclick=\"orderStatus(' + i + ',\\'not_order\\')\">🚫 不是訂單</button>' +\n      '<button class=\"btn\" onclick=\"orderStatus(' + i + ',\\'hold\\')\">⏸ 暫緩</button>' +\n      '<button class=\"btn warn\" onclick=\"orderStatus(' + i + ',\\'cancel\\')\">✖ 取消訂單</button>' +\n      '<button class=\"btn link\" onclick=\"gotoOrder(' + i + ')\">↗ 在表格中查看</button></div></div>';\n  }).join('');\n}\n\nfunction dropItem(btn) {\n  var tr = btn.closest('tr');\n  tr.style.display = 'none';\n  tr.setAttribute('data-removed', '1');\n}\n\nfunction cardErr(el, msg) {\n  el.classList.remove('busy');\n  var e = el.querySelector('.err');\n  if (!e) { e = document.createElement('div'); e.className = 'err'; el.insertBefore(e, el.firstChild); }\n  e.textContent = '⚠ ' + msg;\n  el.style.display = '';\n}\n\n/** 樂觀更新：先把卡片收起來，伺服器失敗再放回來 */\n/** 所有寫入都結束後，讀一次最新資料（畫面以伺服器為準） */\nfunction settle() { if (!BUSY) { PEND = []; refresh(true); } }\n\nfunction work(el, fn, arg, onDone, undo, item) {\n  // 先把卡片收起來、數字先減，伺服器在背後寫入；失敗才把卡片放回來並說明原因\n  BUSY++; WGEN++;\n  DIRTY = false; // 這張卡的修改已送出\n  el.style.display = 'none';\n  if (item) item._done = true;\n  onDone();\n  counts();\n  return call(fn, arg).then(function (msg) {\n    BUSY--;\n    toast(msg, false, undo);\n    settle();\n  }).catch(function (e) {\n    BUSY--;\n    // 已經被處理過（例如別人或剛才已確認）：不用放回卡片，重新讀取就好\n    if (/已被改成|已被處理/.test(String(e))) { toast('這筆已經處理過了，畫面已更新'); settle(); return; }\n    if (item) item._done = false;\n    counts();\n    if (document.body.contains(el)) cardErr(el, e);\n    else if (TAB !== 'sup') { render(); var c = document.getElementById(el.id); if (c) cardErr(c, e); }\n    toast(e, true);\n    settle();\n  });\n}\n\n/** 處理完的卡片只做標記，不從陣列移除（按鈕用的是索引） */\nfunction removeFrom(list, item) { if (item) item._done = true; }\nfunction live(list) { return list.filter(function (x) { return !x._done; }); }\n\nfunction confirmOrder(i) {\n  var o = D.orders[i], el = $('o' + i);\n  var store = el.querySelector('.o-store'), ship = el.querySelector('.o-ship');\n  var bad = [];\n  [store, ship].forEach(function (x) { x.classList.remove('bad'); });\n  if (D.stores.indexOf(store.value.trim()) < 0) { store.classList.add('bad'); bad.push('店家'); }\n  if (!ship.value) { ship.classList.add('bad'); bad.push('出貨日'); }\n  var items = [], removed = [];\n  el.querySelectorAll('tr[data-id]').forEach(function (tr) {\n    var id = tr.getAttribute('data-id');\n    if (tr.getAttribute('data-removed')) { removed.push(id); return; }\n    var p = tr.querySelector('.o-prod'), q = tr.querySelector('.o-qty'), n = tr.querySelector('.o-pin');\n    p.classList.toggle('bad', !p.value); q.classList.toggle('bad', !(Number(q.value) > 0));\n    if (!p.value) bad.push('型號');\n    if (!(Number(q.value) > 0)) bad.push('數量');\n    items.push({ id: id, product: p.value, qty: q.value, pin8: n.value });\n  });\n  if (!items.length) bad.push('品項');\n  if (bad.length) { cardErr(el, '還缺：' + bad.filter(function (x, k) { return bad.indexOf(x) === k; }).join('、')); return; }\n  var ids = items.map(function (x) { return x.id; }).concat(removed);\n  var track = [];\n  el.querySelectorAll('.t-pick:checked').forEach(function (c) { track.push(c.value); });\n  track.forEach(function (id) { (D.track || []).forEach(function (t) { if (t.id === id) t._done = true; }); });\n  var shipVal = ship.value;\n  // 主批次時間（10:00）之後確認、今天要出的單：立刻跳到補單寄送\n  var jump = o.sheet === '出貨清單' && D.afterMain && shipVal <= D.today;\n  var storeName = store.value.trim(), local = null;\n  // 有一起處理追蹤事項時不提供「復原」（追蹤事項已關閉、附註已寫入，要改請到追蹤或出貨清單）\n  var p = work(el, 'wbConfirmOrder', { sheet: o.sheet, store: storeName, ship: ship.value, items: items, removed: removed, track: track },\n    function () {}, track.length ? null : function () { undoOrder(o, ids); }, o);\n  if (jump) {\n    // 不等伺服器：先把這家店放進補單、馬上切過去；寫入完成後會重新讀取\n    local = { store: storeName, pending: true, lines: items.map(function (x) { return x.product + ' × ' + x.qty + (Number(x.pin8) ? '（8pin ' + x.pin8 + '）' : ''); }) };\n    PEND.push(local);\n    TAB = 'sup'; saveTab(); render();\n  }\n  p.then(function () {\n    if (!local) return;\n    var k = PEND.indexOf(local);\n    if (k >= 0) PEND.splice(k, 1);\n    if (!o._done && TAB === 'sup') { TAB = 'orders'; saveTab(); } // 寫入失敗：回到確認訂單看原因\n    render();\n  });\n}\n\nfunction orderStatus(i, action) {\n  var o = D.orders[i], el = $('o' + i);\n  var label = { not_order: '不是訂單', hold: '暫緩', cancel: '取消這筆訂單' }[action];\n  var ids = o.items.map(function (x) { return x.id; });\n  var go = function () {\n    work(el, 'wbSetOrderStatus', { sheet: o.sheet, ids: ids, action: action },\n      function () { removeFrom(D.orders, o); },\n      function () { undoOrder(o, ids); }, o);\n  };\n  if (action !== 'cancel') return go();\n  ask('確定要' + label + '嗎？', '取消訂單').then(function (y) { if (y) go(); });\n}\n\nfunction undoOrder(o, ids) {\n  BUSY++; WGEN++;\n  call('wbUndoOrder', { sheet: o.sheet, ids: ids }).then(function (m) { BUSY--; toast(m); settle(); }).catch(function (e) { BUSY--; toast(e, true); settle(); });\n}\n\nfunction gotoOrder(i) {\n  var o = D.orders[i];\n  call('wbGoto', { kind: 'order', sheet: o.sheet, id: o.items[0].id }).then(function () { toast('已在試算表選取這筆訂單（可把工作台視窗拖到旁邊）'); }).catch(function (e) { toast(e, true); });\n}\n\n/* ───── 待確認店家 ───── */\nfunction renderBinds() {\n  var h = head('待確認店家', '新的 LINE 帳號傳來訂單時，系統用 LINE 名稱比對廠商清冊的聯絡人並先填好店家。核對後按「確認店家」，等待中的訊息會立刻整理成訂單。');\n  if (!live(D.bindings).length) return h + empty('沒有等待確認的 LINE 帳號');\n  return h + D.bindings.map(function (b, i) {\n    if (b._done) return '';\n    return '<div class=\"card\" id=\"b' + i + '\">' +\n      '<div class=\"row\"><span class=\"who\">' + esc(b.name || '（讀不到 LINE 名稱）') + '</span>' +\n      (b.parkedCount ? '<span class=\"pill\">' + b.parkedCount + ' 則訊息等待中</span>' : '') + '</div>' +\n      (b.suggest ? '<div class=\"meta\" style=\"margin-top:6px\">系統建議：' + esc(b.suggest) + '</div>' : '<div class=\"meta\" style=\"margin-top:6px\">廠商清冊找不到相符的聯絡人；是舊客戶請自己搜尋店家，新店家請按「新客戶建檔」</div>') +\n      (b.parked.length ? '<div class=\"orig\">' + b.parked.map(esc).join('\\n') + '</div>' : (b.last ? '<div class=\"orig\">' + esc(b.last) + '</div>' : '')) +\n      (b.note && !/^已確認/.test(b.note) ? '<div class=\"meta\">備註：' + esc(b.note) + '</div>' : '') +\n      '<div class=\"row\" style=\"margin-top:8px\"><label class=\"f\">店家<input list=\"dl-stores\" class=\"b-store\" style=\"width:280px\" value=\"' + esc(b.store) + '\" placeholder=\"輸入店名或聯絡人關鍵字\"></label></div>' +\n      '<div class=\"acts\"><button class=\"btn ok\" onclick=\"confirmBind(' + i + ')\">✅ 確認店家</button>' +\n      '<button class=\"btn pri\" onclick=\"startCust(' + i + ')\">➕ 新客戶建檔</button>' +\n      '<button class=\"btn\" onclick=\"nonDealer(' + i + ')\">🚫 不是經銷（之後不處理）</button>' +\n      '<button class=\"btn link\" onclick=\"gotoRow(\\'binding\\',' + b.row + ')\">↗ 在表格中查看</button></div></div>';\n  }).join('');\n}\n\nfunction confirmBind(i) {\n  var b = D.bindings[i], el = $('b' + i), inp = el.querySelector('.b-store');\n  var store = inp.value.trim();\n  inp.classList.remove('bad');\n  if (D.stores.indexOf(store) < 0) { inp.classList.add('bad'); cardErr(el, '請從清單選擇店家（輸入關鍵字會出現選項）'); return; }\n  // 先確認店家（很快），等待中的訊息在背後整理，整理完再更新訂單數\n  work(el, 'wbConfirmBinding', { row: b.row, chatId: b.chatId, store: store }, function () {}, null, b).then(function () {\n    if (b._done) call('wbProcessLine').then(function () { refresh(); }).catch(function () {});\n  });\n}\n\nfunction nonDealer(i) {\n  var b = D.bindings[i];\n  ask('確定「' + (b.name || '這個帳號') + '」不是經銷店家？之後這個 LINE 的訊息都不會整理成訂單。').then(function (y) {\n    if (y) work($('b' + i), 'wbNonDealer', { row: b.row, chatId: b.chatId }, function () {}, null, b);\n  });\n}\n\nfunction startCust(i) {\n  var b = D.bindings[i], el = $('b' + i);\n  el.classList.add('busy');\n  call('wbStartCustomer', { row: b.row, chatId: b.chatId }).then(function (m) {\n    toast(m);\n    TAB = 'custs';\n    refresh(true);\n  }).catch(function (e) { cardErr(el, e); });\n}\n\nfunction gotoRow(kind, row) {\n  call('wbGoto', { kind: kind, row: row }).then(function () { toast('已在試算表選取這一列'); }).catch(function (e) { toast(e, true); });\n}\n\n/* ───── 新客戶 ───── */\nvar REQ = ['店名', '送貨地址', '電話', '價格組合', '收款條件'];\nfunction renderCusts() {\n  var h = head('新客戶建檔', '補齊紅色 * 欄位後按「建檔」：會在主檔廠商清冊最後面新增一列（不會改到其他資料），並綁定這個 LINE。');\n  if (!live(D.customers).length) return h + empty('沒有待建檔的新客戶');\n  return h + D.customers.map(function (c, i) {\n    if (c._done) return '';\n    var f = c.fields;\n    function inp(k, w) {\n      var lab = '<span>' + k + (REQ.indexOf(k) >= 0 ? ' <span class=\"req\">*</span>' : '') + '</span>';\n      if (k === '價格組合') return '<label class=\"f\">' + lab + '<select data-k=\"' + k + '\">' + opts(D.combos, f[k], '— 選擇 —') + '</select></label>';\n      if (k === '收款條件' && D.pays.length) return '<label class=\"f\">' + lab + '<select data-k=\"' + k + '\">' + opts(D.pays, f[k], '— 選擇 —') + '</select></label>';\n      return '<label class=\"f\"' + (w ? ' style=\"grid-column:span ' + w + '\"' : '') + '>' + lab + '<input data-k=\"' + k + '\" value=\"' + esc(f[k]) + '\"></label>';\n    }\n    return '<div class=\"card\" id=\"c' + i + '\">' +\n      '<div class=\"row\"><span class=\"who\">' + esc(f['店名'] || c.name || '新客戶') + '</span><span class=\"meta\">LINE：' + esc(c.name) + '</span>' +\n      (c.status ? '<span class=\"meta\">' + esc(c.status) + '</span>' : '') + '</div>' +\n      (c.first ? '<div class=\"orig\">' + esc(c.first) + '</div>' : '') +\n      '<div class=\"grid\">' + inp('店名') + inp('聯絡人') + inp('電話') + inp('送貨地址', 2) + inp('統編') +\n      inp('店家區域') + inp('價格組合') + inp('收款條件') + inp('發票樣式') + '</div>' +\n      '<div class=\"acts\" style=\"margin-top:12px\"><button class=\"btn ok\" onclick=\"createCust(' + i + ')\">✅ 建檔（寫入主檔）</button>' +\n      '<button class=\"btn\" onclick=\"saveCust(' + i + ')\">💾 先儲存</button>' +\n      '<button class=\"btn\" onclick=\"custNonDealer(' + i + ')\">🚫 不是經銷</button>' +\n      '<button class=\"btn link\" onclick=\"gotoRow(\\'customer\\',' + c.row + ')\">↗ 在表格中查看</button></div></div>';\n  }).join('');\n}\n\nfunction custFields(el) {\n  var f = {};\n  el.querySelectorAll('[data-k]').forEach(function (x) { f[x.getAttribute('data-k')] = x.value.trim(); });\n  return f;\n}\n\nfunction saveCust(i) {\n  var c = D.customers[i], el = $('c' + i), f = custFields(el);\n  el.classList.add('busy');\n  call('wbSaveCustomer', { row: c.row, chatId: c.chatId, fields: f }).then(function (m) {\n    el.classList.remove('busy'); c.fields = f; toast(m);\n  }).catch(function (e) { cardErr(el, e); });\n}\n\nfunction createCust(i) {\n  var c = D.customers[i], el = $('c' + i), f = custFields(el);\n  var miss = REQ.filter(function (k) { return !f[k]; });\n  el.querySelectorAll('[data-k]').forEach(function (x) { x.classList.toggle('bad', miss.indexOf(x.getAttribute('data-k')) >= 0); });\n  if (miss.length) { cardErr(el, '還缺：' + miss.join('、')); return; }\n  ask('確定把「' + f['店名'] + '」新增到主檔廠商清冊？', '建檔').then(function (y) {\n    if (y) work(el, 'wbCreateCustomer', { row: c.row, chatId: c.chatId, fields: f }, function () {}, null, c).then(function () { if (c._done) refresh(); });\n  });\n}\n\nfunction custNonDealer(i) {\n  var c = D.customers[i];\n  ask('確定不是經銷店家？這份草稿會關閉，之後這個 LINE 的訊息不會整理成訂單。').then(function (y) {\n    if (y) work($('c' + i), 'wbCustomerNonDealer', { row: c.row, chatId: c.chatId }, function () {}, null, c);\n  });\n}\n\n/* ───── 補單 ───── */\n/** 已產生的批次：PDF 連結＋重印 */\nvar PB = [];\nfunction pdfLinks(b) {\n  var k = PB.push(b) - 1;\n  return (b.inv ? '<a target=\"_blank\" href=\"' + esc(b.inv) + '\">出貨單 PDF</a> <button class=\"btn sm\" onclick=\"reprint(' + k + ',\\'inv\\')\">🖨 重印</button>' : '') +\n    (b.lbl ? '　<a target=\"_blank\" href=\"' + esc(b.lbl) + '\">貨運單 PDF</a> <button class=\"btn sm\" onclick=\"reprint(' + k + ',\\'lbl\\')\">🖨 重印</button>' : '');\n}\nfunction reprint(k, kind) {\n  var b = PB[k];\n  mask('讀取 PDF 中…');\n  call('wbBatchPdf', { url: b[kind] }).then(function (r) { printFiles(r.files); }).catch(function (e) { mask(); toast(e, true); });\n}\n\n/* ───── 列印：在工作台視窗裡把 PDF 畫成圖片，再叫出列印畫面 ───── */\nvar PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';\nfunction mask(text) { var m = $('printmask'); m.textContent = text || ''; m.style.display = text ? 'flex' : 'none'; }\nfunction loadPdfJs() {\n  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);\n  return new Promise(function (ok, fail) {\n    var sc = document.createElement('script');\n    var t = setTimeout(function () { fail('列印元件載入逾時，請檢查網路後再按一次'); }, 15000);\n    sc.onload = function () { clearTimeout(t); if (!window.pdfjsLib) return fail('列印元件載入失敗'); pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js'; ok(window.pdfjsLib); };\n    sc.onerror = function () { clearTimeout(t); fail('列印元件載入失敗，請檢查網路後再按一次'); };\n    sc.src = PDFJS + 'pdf.min.js';\n    document.head.appendChild(sc);\n  });\n}\nfunction b64bytes(b64) { var s = atob(b64), a = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; }\n/** files：[{ b64 }]，依序畫出所有頁面後叫出列印畫面（一次列印工作） */\nfunction printFiles(files) {\n  var area = $('printarea');\n  area.innerHTML = '';\n  var sized = false, total = 0;\n  mask('準備列印中…');\n  return loadPdfJs().then(function (lib) {\n    return files.reduce(function (p, f) {\n      return p.then(function () {\n        return lib.getDocument({ data: b64bytes(f.b64) }).promise.then(function (pdf) {\n          var chain = Promise.resolve();\n          for (var n = 1; n <= pdf.numPages; n++) (function (n) {\n            chain = chain.then(function () { return pdf.getPage(n); }).then(function (page) {\n              var wMm = (page.view[2] - page.view[0]) * 25.4 / 72, hMm = (page.view[3] - page.view[1]) * 25.4 / 72;\n              if (!sized) { $('pgsize').textContent = '@page{size:' + wMm.toFixed(1) + 'mm ' + hMm.toFixed(1) + 'mm;margin:0}'; sized = true; }\n              var vp = page.getViewport({ scale: 2.5 }), c = document.createElement('canvas');\n              c.width = Math.round(vp.width); c.height = Math.round(vp.height);\n              total++; mask('準備第 ' + total + ' 頁…');\n              return page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise.then(function () {\n                return new Promise(function (ok) {\n                  var im = new Image();\n                  im.onload = ok; im.onerror = ok;\n                  // 比紙張略小 1mm：剛好等高時，印表機的進位誤差會多出一張空白頁\n                  var k = (hMm - 1) / hMm;\n                  im.style.width = (wMm * k).toFixed(2) + 'mm'; im.style.height = (hMm - 1).toFixed(2) + 'mm';\n                  im.src = c.toDataURL('image/png');\n                  area.appendChild(im);\n                });\n              });\n            });\n          })(n);\n          return chain;\n        });\n      });\n    }, Promise.resolve());\n  }).then(function () {\n    mask();\n    setTimeout(function () { window.focus(); window.print(); }, 100);\n  }).catch(function (e) { mask(); toast(e && e.message ? e.message : String(e), true); throw e; });\n}\n\n/** 一鍵列印／寄送：還沒產單的先產單，再處理今天還沒列印的店家（印過或寄過的不會重複） */\nvar PRINTED = null;\nfunction supGroups() { return D.supplement.groups.concat(PEND.filter(function (g) { return !D.supplement.groups.some(function (x) { return x.store === g.store; }); })); }\nfunction pendingSup() { return supGroups().length; }\nfunction unprinted(kind) { return (D.unprinted && D.unprinted[kind]) || []; }\nfunction printJob(kind, mode) {\n  var label = kind === 'both' ? '出貨單、貨運單' : kind === 'lbl' ? '貨運單' : '出貨單';\n  if (BUSY) return toast('上一個動作還在處理，請稍候', true);\n  if (PEND.length) return toast('剛確認的訂單還在寫入，請過幾秒再按', true);\n  var n = pendingSup(), u = kind === 'both' ? unprinted('inv').concat(unprinted('lbl')) : unprinted(kind);\n  var reprintLast = !n && !u.length; // 今天的都印過了：改成重印最近一批\n  var b = D.overview.batches[D.overview.batches.length - 1];\n  if (reprintLast && (!b || mode === 'mail')) return toast('今天沒有還沒列印的' + label, true);\n  var msg = reprintLast ? '今天的' + label + '都印過了。要重印最近一批（' + b.time + ' ' + b.type + '）嗎？'\n    : (n ? '先幫 ' + n + ' 家還沒產單的店家產單（約 20～40 秒），再' : '') + (mode === 'mail' ? '把今天還沒列印的' + label + '寄到信箱給其他人列印？' : '列印今天還沒列印的' + label + '？');\n  ask(msg, mode === 'mail' ? '寄出' : reprintLast ? '重印' : '列印').then(function (y) {\n    if (!y) return;\n    if (reprintLast) { var k = kind === 'lbl' ? 'lbl' : 'inv'; mask('讀取 PDF 中…'); return call('wbBatchPdf', { url: b[k] }).then(function (r) { return printFiles(r.files); }).catch(function (e) { mask(); toast(e, true); }); }\n    BUSY++; WGEN++;\n    mask(n ? '產單中，約需 20～40 秒…' : '讀取' + label + '中…');\n    call('wbPrintJob', { kind: kind, mode: mode, produce: n > 0, job: Date.now() + '-' + Math.random().toString(36).slice(2, 8) }).then(function (r) {\n      BUSY--;\n      PRINTED = { kind: kind, mode: mode, r: r };\n      if (mode === 'mail') { mask(); toast(r.message); settle(); return; }\n      return printFiles(r.files).then(function () { settle(); }, function () { settle(); });\n    }).catch(function (e) { BUSY--; mask(); toast(e && e.message ? e.message : String(e), true); settle(); });\n  });\n}\nfunction printedCards() {\n  if (!PRINTED) return '';\n  var r = PRINTED.r, isMail = PRINTED.mode === 'mail';\n  return '<div class=\"card\" style=\"border-color:var(--green);background:var(--green2)\"><div class=\"who\">' + (isMail ? '✉ ' : '🖨 已送出列印：') + esc(r.message) + '</div>' +\n    '<p class=\"meta\" style=\"margin-top:6px\">' + esc(r.stores.join('、')) + '</p>' +\n    (isMail ? '' : '<p class=\"meta\">沒印出來？<button class=\"btn sm\" onclick=\"printFiles(PRINTED.r.files)\">🖨 再印一次</button>　或開啟 ' +\n      r.urls.map(function (u, i) { return '<a target=\"_blank\" href=\"' + esc(u) + '\">PDF ' + (i + 1) + '</a>'; }).join('、') + '</p>') + '</div>';\n}\nfunction unprintedCard() {\n  var i = unprinted('inv'), l = unprinted('lbl');\n  if (!i.length && !l.length) return '';\n  return '<div class=\"card\"><b>今天還沒列印</b>' +\n    (i.length ? '<p class=\"meta\" style=\"margin-top:6px\">🖨 出貨單 ' + i.length + ' 家：' + esc(i.join('、')) + '</p>' : '') +\n    (l.length ? '<p class=\"meta\" style=\"margin-top:4px\">📦 貨運單 ' + l.length + ' 家：' + esc(l.join('、')) + '</p>' : '') + '</div>';\n}\n\nfunction renderSup() {\n  var s = D.supplement;\n  var h = head('補單', '右上角「列印出貨單」「列印貨運單」：還沒產單的店家會先產單，接著直接跳出列印畫面，選印表機按「列印」。「寄給別人列印」把同樣的單寄到信箱。印過或寄過的（例如 10:00 主批次）不會重複。', true);\n  if (D.trial) h += '<p class=\"hint\">試跑模式：「LINE試跑」的訂單不會出現在這裡，只有「出貨清單」的訂單會產單。</p>';\n  var errs = s.errors.length ? '<div class=\"card\"><div class=\"why\">以下資料有誤，不會產單：\\n' + esc(s.errors.join('\\n')) + '</div></div>' : '';\n  var groups = supGroups();\n  var list = groups.length ? '<div class=\"card\" id=\"supcard\"><b>還沒產單</b>' + groups.map(function (g) {\n    return '<div style=\"margin:8px 0;padding-bottom:6px;border-bottom:1px solid #eee\"><b>' + esc(g.store) + '</b>' + (g.pending ? ' <span class=\"meta\">（寫入中…）</span>' : '') +\n      '<ul class=\"list\">' + g.lines.map(function (l) { return '<li>' + esc(l) + '</li>'; }).join('') + '</ul></div>';\n  }).join('') + '<p class=\"meta\">共 ' + groups.length + ' 家店，按一鍵列印時會先產單。只有一單要直接手打：到出貨清單把狀態改成「已手打」。</p></div>' : '';\n  var body = printedCards() + errs + unprintedCard() + list;\n  return h + (body || empty('目前沒有要補印的訂單'));\n}\n\n/* ───── 今日概況 ───── */\nfunction renderToday() {\n  var ov = D.overview;\n  var h = head('今日概況（' + D.today.slice(5).replace('-', '/') + '）', '', true);\n  h += '<div class=\"stat\"><div><span class=\"meta\">待確認訂單</span><b>' + live(D.orders).length + '</b></div>' +\n    '<div><span class=\"meta\">今天待出貨（還沒產單）</span><b>' + ov.counts.ready + '</b></div>' +\n    '<div><span class=\"meta\">今天已產單</span><b>' + ov.counts.done + '</b></div>' +\n    '<div><span class=\"meta\">待確認店家／新客戶</span><b>' + live(D.bindings).length + '／' + live(D.customers).length + '</b></div>' +\n    '<div><span class=\"meta\">追蹤事項（到期）</span><b>' + live(D.track || []).length + '（' + live(D.track || []).filter(function (t) { return t.due; }).length + '）</b></div></div>';\n  h += printedCards() + unprintedCard();\n  h += '<div class=\"card\"><b>今天的出貨單</b>';\n  if (!ov.batches.length) h += '<p class=\"meta\">今天還沒有產單</p>';\n  else h += ov.batches.map(function (b) {\n    return '<div class=\"row\" style=\"padding:8px 0;border-bottom:1px solid var(--line)\"><span>' + esc(b.time) + '</span><b>' + esc(b.type) + '</b>' +\n      '<span class=\"meta\">' + esc(b.stores) + ' 家店｜' + esc(b.nos) + '</span><span class=\"sp\" style=\"flex:1\"></span>' +\n      '<span class=\"meta\">' + pdfLinks(b) + '</span></div>';\n  }).join('');\n  return h + '</div>';\n}\n\n/* ───── 追蹤事項（回收、保固、退換貨） ───── */\nfunction skey(s) { return String(s || '').replace(/[\\(（][^\\)）]*[\\)）]/g, '').replace(/\\s+/g, '').trim(); }\nfunction tracksOf(store) {\n  var k = skey(store);\n  return k ? live(D.track || []).filter(function (t) { return skey(t.store) === k; }) : [];\n}\nfunction tdesc(t) { return t.type + '｜' + t.content + (t.method !== '待決定' ? '（' + t.method + (t.amount ? ' ' + t.amount + ' 元' : '') + '）' : ''); }\n/** 確認訂單卡片：這家店還沒處理完的追蹤事項，可勾選這次一起處理 */\nfunction trackBox(store) {\n  var list = tracksOf(store);\n  if (!list.length) return '';\n  return '<div class=\"trk\"><b>📌 這家店有 ' + list.length + ' 筆還沒處理完的追蹤事項</b>' + list.map(function (t) {\n    var next = /^下次叫貨/.test(t.method);\n    return '<label><input type=\"checkbox\" class=\"t-pick\" value=\"' + esc(t.id) + '\"' + (next ? ' checked' : '') + '><span>這次一起處理：' + esc(tdesc(t)) +\n      (t.status === '等待寄回' ? ' <span class=\"meta\">（還沒收到寄回）</span>' : '') + '</span></label>';\n  }).join('') + '<p class=\"meta\" style=\"margin:4px 0 0\">勾選的會寫進這張單的附註（補給品項）或折讓金額（折抵），追蹤事項改為完成。</p></div>';\n}\n\nfunction renderTrack() {\n  var h = head('追蹤事項', '回收、保固／故障、退換貨不是新訂單，處理時間又不固定，系統另外記在這裡，處理完按「完成」才會消失。到了提醒日還沒處理，整點信和 16:00 的信會提醒。');\n  var types = D.trackTypes || [], methods = D.trackMethods || [];\n  h += '<details class=\"add\" id=\"t-new\"><summary>➕ 手動新增（電話、現場收到的）</summary><div class=\"grid\" style=\"margin-top:10px\">' +\n    '<label class=\"f\">店家 <span class=\"req\">*</span><input list=\"dl-stores\" class=\"n-store\" placeholder=\"輸入關鍵字搜尋\"></label>' +\n    '<label class=\"f\">類型<select class=\"n-type\">' + opts(types, '保固／故障') + '</select></label>' +\n    '<label class=\"f\">狀態<select class=\"n-status\">' + opts(['等待寄回', '待處理'], '待處理') + '</select></label>' +\n    '<label class=\"f\" style=\"grid-column:span 2\">內容 <span class=\"req\">*</span><input class=\"n-content\" placeholder=\"例：GPB-2000 × 2 不能充電，寄回檢測\"></label>' +\n    '<label class=\"f\">金額（折抵或退款）<input type=\"number\" min=\"0\" class=\"n-amount\"></label>' +\n    '<label class=\"f\">處理方式<select class=\"n-method\">' + opts(methods, '待決定') + '</select></label>' +\n    '<label class=\"f\">提醒日（空白＝自動）<input type=\"date\" class=\"n-remind\"></label></div>' +\n    '<div class=\"acts\"><button class=\"btn ok\" onclick=\"addTrack()\">新增</button></div></details>';\n  var list = live(D.track || []);\n  if (!list.length) return h + empty('沒有還沒處理完的追蹤事項');\n  return h + D.track.map(function (t, i) {\n    if (t._done) return '';\n    return '<div class=\"card\" id=\"t' + i + '\"><div class=\"row\"><span class=\"who\">' + esc(t.store || '（店家未定）') + '</span>' +\n      '<span class=\"tpill\">' + esc(t.type) + '</span><span class=\"tpill' + (t.due ? ' due' : '') + '\">' + esc(t.status) + (t.due ? '・已到提醒日' : '') + '</span>' +\n      '<span class=\"meta\">建立 ' + esc(String(t.created).slice(5).replace('-', '/')) + '（' + t.age + ' 天前）｜提醒日 ' + esc(String(t.remind).slice(5).replace('-', '/')) + '</span></div>' +\n      (t.orig ? '<div class=\"orig\">' + esc(t.orig) + '</div>' : '') +\n      '<div class=\"grid\" style=\"margin-top:6px\">' +\n      '<label class=\"f\" style=\"grid-column:span 2\">內容<input class=\"t-content\" value=\"' + esc(t.content) + '\"></label>' +\n      '<label class=\"f\">類型<select class=\"t-type\">' + opts(types, t.type) + '</select></label>' +\n      '<label class=\"f\">處理方式<select class=\"t-method\">' + opts(methods, t.method) + '</select></label>' +\n      '<label class=\"f\">金額（折抵或退款）<input type=\"number\" min=\"0\" class=\"t-amount\" value=\"' + esc(t.amount) + '\"></label>' +\n      '<label class=\"f\">提醒日<input type=\"date\" class=\"t-remind\" value=\"' + esc(t.remind) + '\"></label></div>' +\n      '<div class=\"acts\"><button class=\"btn\" onclick=\"saveTrack(' + i + ')\">💾 儲存</button>' +\n      (t.status === '等待寄回' ? '<button class=\"btn pri\" onclick=\"trackAct(' + i + ',\\'received\\')\">📦 已收到寄回</button>' : '') +\n      '<button class=\"btn ok\" onclick=\"trackAct(' + i + ',\\'done\\')\">✅ 完成（已轉帳／已補給／已折抵）</button>' +\n      '<button class=\"btn warn\" onclick=\"trackAct(' + i + ',\\'cancel\\')\">✖ 取消</button></div>' +\n      (t.log ? '<div class=\"tlog\">' + esc(t.log) + '</div>' : '') + '</div>';\n  }).join('');\n}\n\nfunction trackFields(el) {\n  return { content: el.querySelector('.t-content').value.trim(), type: el.querySelector('.t-type').value, method: el.querySelector('.t-method').value,\n    amount: el.querySelector('.t-amount').value, remind: el.querySelector('.t-remind').value };\n}\nfunction saveTrack(i) {\n  var t = D.track[i], el = $('t' + i), f = trackFields(el);\n  if (!f.content) { cardErr(el, '內容不能空白'); return; }\n  f.id = t.id;\n  BUSY++; WGEN++; DIRTY = false; el.classList.add('busy');\n  call('wbSaveTrack', f).then(function (m) { BUSY--; el.classList.remove('busy'); toast(m); settle(); })\n    .catch(function (e) { BUSY--; cardErr(el, e); toast(e, true); settle(); });\n}\nfunction trackAct(i, action) {\n  var t = D.track[i], el = $('t' + i);\n  var label = { received: '已收到寄回', done: '完成', cancel: '取消' }[action];\n  var go = function (note) {\n    var undo = action === 'received' ? null : function () {\n      BUSY++; WGEN++;\n      call('wbTrackUndo', { id: t.id, status: t.status }).then(function (m) { BUSY--; toast(m); settle(); }).catch(function (e) { BUSY--; toast(e, true); settle(); });\n    };\n    // 先存目前畫面上的修改（例如剛改了處理方式），再改狀態\n    var f = trackFields(el); f.id = t.id;\n    if (action === 'received') { el.classList.add('busy'); BUSY++; WGEN++;\n      return call('wbSaveTrack', f).then(function () { return call('wbTrackStatus', { id: t.id, action: action, note: note }); })\n        .then(function (m) { BUSY--; toast(m); settle(); }).catch(function (e) { BUSY--; cardErr(el, e); toast(e, true); settle(); });\n    }\n    work(el, 'wbTrackStatus', { id: t.id, action: action, note: note }, function () {}, undo, t);\n  };\n  if (action === 'received') return go('');\n  var msg = action === 'done' ? '確定已處理完「' + t.store + '｜' + t.content + '」嗎？\\n（例如回收款已轉帳、已補給或已折抵）' : '確定要取消這筆追蹤事項嗎？';\n  ask(msg, label).then(function (y) { if (y) go(''); });\n}\nfunction addTrack() {\n  var el = $('t-new');\n  var p = { store: el.querySelector('.n-store').value.trim(), type: el.querySelector('.n-type').value, status: el.querySelector('.n-status').value,\n    content: el.querySelector('.n-content').value.trim(), amount: el.querySelector('.n-amount').value, method: el.querySelector('.n-method').value,\n    remind: el.querySelector('.n-remind').value };\n  var bad = [];\n  if (D.stores.indexOf(p.store) < 0) bad.push('店家（請從清單選）');\n  if (!p.content) bad.push('內容');\n  if (bad.length) { cardErr(el, '還缺：' + bad.join('、')); el.open = true; return; }\n  BUSY++; WGEN++; DIRTY = false; el.classList.add('busy');\n  call('wbAddTrack', p).then(function (m) { BUSY--; toast(m); settle(); })\n    .catch(function (e) { BUSY--; el.classList.remove('busy'); cardErr(el, e); toast(e, true); settle(); });\n}\n\nfunction processLine(btn) {\n  btn.disabled = true; btn.textContent = '整理中…';\n  call('wbProcessLine').then(function (m) { toast(m); refresh(); }).catch(function (e) { toast(e, true); })\n    .then(function () { btn.disabled = false; btn.textContent = '📥 立刻整理 LINE 訊息'; });\n}\n\n// 先顯示快取（排程每 5 分鐘先讀好的），再在背後讀最新的\ncall('wbCached').then(function (d) { if (d && !D) show(d); }).catch(function () {});\nrefresh();\n// 每 3 分鐘自動更新（正在輸入或處理中就跳過，避免蓋掉還沒按確認的修改）\nTIMER = setInterval(function () {\n  var a = document.activeElement;\n  if (BUSY || DIRTY || (a && /INPUT|SELECT/.test(a.tagName))) return;\n  refresh();\n}, 180000);\n</script>\n</body></html>\n";