const test = require('node:test');
const assert = require('node:assert');
const Core = require('../apps-script/Core.js');

test('單據編號：與現行編號一致', () => {
  assert.strictEqual(Core.formatOrderNo('2026-11-17', 47), '20BF11000000047');
  assert.strictEqual(Core.formatOrderNo('2026-10-22', 85), '20BF10000000085');
  assert.strictEqual(Core.formatOrderNo('2027-01-04', 1), '20BG01000000001');
});

test('單據編號：同月遞增、跨月與跨年歸零', () => {
  let r = Core.nextOrderNo({ month: '2026-11', last: 47 }, '2026-11-17');
  assert.strictEqual(r.orderNo, '20BF11000000048');
  r = Core.nextOrderNo(r.state, '2026-12-01');
  assert.strictEqual(r.orderNo, '20BF12000000001');
  r = Core.nextOrderNo({ month: '2026-12', last: 99 }, '2027-01-04');
  assert.strictEqual(r.orderNo, '20BG01000000001');
  assert.deepStrictEqual(r.state, { month: '2027-01', last: 1 });
});

test('10+1：每 10 送 1，不跨品項', () => {
  const el = ['GPB-2000', 'DCB-6000'];
  assert.strictEqual(Core.buildNote({ product: 'GPB-2000', qty: 10 }, el), '10+1');
  assert.strictEqual(Core.buildNote({ product: 'GPB-2000', qty: 25 }, el), '25+2');
  assert.strictEqual(Core.buildNote({ product: 'GPB-2000', qty: 9 }, el), '');
  assert.strictEqual(Core.buildNote({ product: 'DCB-6000', qty: 10, pin8: 2 }, el), '10+1/8P*2');
  assert.strictEqual(Core.buildNote({ product: 'DCB-6000', qty: 3, pin8: 1, note: '午後收貨' }, el), '8P*1/午後收貨');
  assert.strictEqual(Core.buildNote({ product: 'T27五角批頭', qty: 10 }, el), '');
});

const opts = {
  today: '2026-11-17',
  vendors: ['格錸車業', '麥斯二輪', '微霖科技有限公司', '微霖科技有限公司'],
  products: ['GPB-2000', 'DCB-6000'],
  eligible: ['GPB-2000', 'DCB-6000']
};

test('分組：每店一張、只取待出貨且出貨日 <= 今天', () => {
  const rows = [
    { id: 'a', shipDate: '2026-11-17', store: '格錸車業', product: 'DCB-6000', qty: 20, status: '待出貨' },
    { id: 'b', shipDate: '2026-11-16', store: '麥斯二輪', product: 'DCB-6000', qty: 3, pin8: 1, status: '待出貨' },
    { id: 'c', shipDate: '2026-11-17', store: '格錸車業', product: 'GPB-2000', qty: 4, status: '待出貨' },
    { id: 'd', shipDate: '2026-11-18', store: '麥斯二輪', product: 'GPB-2000', qty: 4, status: '待出貨' },
    { id: 'e', shipDate: '2026-11-17', store: '麥斯二輪', product: 'GPB-2000', qty: 4, status: '已手打' },
    { id: 'f', shipDate: '2026-11-17', store: '微霖科技有限公司', product: 'GPB-2000', qty: 10, status: '待出貨' }
  ];
  const { groups, errors } = Core.buildGroups(rows, opts);
  assert.deepStrictEqual(errors, []);
  assert.deepStrictEqual(groups.map(g => g.store), ['格錸車業', '麥斯二輪', '微霖科技有限公司']);
  assert.deepStrictEqual(groups[0].lines, [
    { product: 'DCB-6000', qty: 20, note: '20+2' },
    { product: 'GPB-2000', qty: 4, note: '' }
  ]);
  assert.deepStrictEqual(groups[1].lines[0].note, '8P*1');
  assert.strictEqual(groups[2].duplicateVendor, true);
});

test('分組：資料有誤不得默默填入', () => {
  const rows = [
    { id: 'a', shipDate: '2026-11-17', store: '不存在', product: 'GPB-2000', qty: 1, status: '待出貨' },
    { id: 'b', shipDate: '2026-11-17', store: '格錸車業', product: '小電池', qty: 1, status: '待出貨' },
    { id: 'c', shipDate: '2026-11-17', store: '格錸車業', product: 'GPB-2000', qty: 1.5, status: '待出貨' },
    { id: 'd', shipDate: '2026-11-17', store: '格錸車業', product: 'DCB-6000', qty: 2, pin8: 3, status: '待出貨' }
  ];
  const { groups, errors } = Core.buildGroups(rows, opts);
  assert.strictEqual(groups.length, 0);
  assert.deepStrictEqual(errors.map(e => e.rowId), ['a', 'b', 'c', 'd']);
});

test('同一天出貨：同店同型號合併後計算 10+1', () => {
  const rows = [
    { id: 'a', shipDate: '2026-11-16', store: '格錸車業', product: 'GPB-2000', qty: 6, status: '待出貨' },
    { id: 'b', shipDate: '2026-11-17', store: '格錸車業', product: 'DCB-6000', qty: 7, pin8: 1, status: '待出貨' },
    { id: 'c', shipDate: '2026-11-17', store: '格錸車業', product: 'GPB-2000', qty: 4, note: '不需工具', status: '待出貨' },
    { id: 'd', shipDate: '2026-11-17', store: '格錸車業', product: 'DCB-6000', qty: 3, pin8: 1, status: '待出貨' },
    { id: 'e', shipDate: '2026-11-17', store: '麥斯二輪', product: 'GPB-2000', qty: 4, status: '待出貨' }
  ];
  const { groups, errors } = Core.buildGroups(rows, opts);
  assert.deepStrictEqual(errors, []);
  assert.deepStrictEqual(groups[0].rowIds, ['a', 'b', 'c', 'd']);
  assert.deepStrictEqual(groups[0].lines, [
    { product: 'GPB-2000', qty: 10, note: '10+1/不需工具' },
    { product: 'DCB-6000', qty: 10, note: '10+1/8P*2' }
  ]);
  assert.deepStrictEqual(groups[1].lines, [{ product: 'GPB-2000', qty: 4, note: '' }]);
});

test('分組：合併後仍超過 7 行才退回', () => {
  const same = Array.from({ length: 8 }, (_, i) => ({
    id: 's' + i, shipDate: '2026-11-17', store: '麥斯二輪', product: 'GPB-2000', qty: 1, status: '待出貨'
  }));
  const r = Core.buildGroups(same, opts);
  assert.strictEqual(r.errors.length, 0);
  assert.deepStrictEqual(r.groups[0].lines, [{ product: 'GPB-2000', qty: 8, note: '' }]);
});

test('分組：超過 7 行整張退回', () => {
  const products = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8'];
  const rows = products.map((p, i) => ({
    id: 'r' + i, shipDate: '2026-11-17', store: '格錸車業', product: p, qty: 1, status: '待出貨'
  }));
  const { groups, errors } = Core.buildGroups(rows, { ...opts, products });
  assert.strictEqual(groups.length, 0);
  assert.strictEqual(errors.length, 8);
});

test('貨運單：8 家 → 6 + 2，頁數 3+3+2', () => {
  const stores = ['1', '2', '3', '4', '5', '6', '7', '8'];
  const chunks = Core.chunkLabels(stores);
  assert.deepStrictEqual(chunks.map(c => c.length), [6, 2]);
  assert.deepStrictEqual(chunks.map(c => Core.labelPagesFor(c.length)), [2, 1]);
});

test('出貨日：週末、假日不出貨', () => {
  assert.strictEqual(Core.isShippingDay('2026-11-17', []), true); // 週二
  assert.strictEqual(Core.isShippingDay('2026-11-15', []), false); // 週日
  assert.strictEqual(Core.isShippingDay('2026-11-14', []), false); // 週六
  assert.strictEqual(Core.isShippingDay('2026-11-14', [], true), true);
  assert.strictEqual(Core.isShippingDay('2026-11-17', ['2026-11-17']), false);
});

test('批次編號與補單簽章', () => {
  assert.strictEqual(Core.nextBatchId('2026-11-17', []), '20261117-01');
  assert.strictEqual(Core.nextBatchId('2026-11-17', ['20261116-03', '20261117-01']), '20261117-02');
  assert.strictEqual(Core.pendingSignature(['b', 'a']), Core.pendingSignature(['a', 'b']));
  assert.deepStrictEqual(Core.parseRowRange('36-70'), { start: 36, end: 70 });
  assert.throws(() => Core.parseRowRange('70-36'));
});

test('文字日期正規化', () => {
  assert.strictEqual(Core.normalizeDate('2026/11/17'), '2026-11-17');
  assert.strictEqual(Core.normalizeDate('2026-1-5'), '2026-01-05');
  assert.strictEqual(Core.normalizeDate(' 115/11/17 '), '2026-11-17');
  assert.strictEqual(Core.normalizeDate('11/17'), '');
  assert.strictEqual(Core.normalizeDate(''), '');
});

test('診斷：說明為何沒有產單', () => {
  const rows = [
    { store: 'A', product: 'GPB-2000', qty: 1, status: '待出貨', shipDate: '2026-11-18' },
    { store: 'A', product: 'GPB-2000', qty: 1, status: '待出貨', shipDate: '' },
    { store: 'A', product: 'GPB-2000', qty: 1, status: '已產單', shipDate: '2026-11-17' },
    { store: '', product: '', qty: '', status: '', shipDate: '' }
  ];
  const d = Core.diagnose(rows, '2026-11-17');
  assert.strictEqual(d.total, 3);
  assert.strictEqual(d.noDate, 1);
  assert.deepStrictEqual(d.future, ['2026-11-18']);
  const text = Core.describeDiagnosis(d, '2026-11-17');
  assert.match(text, /讀到 3 筆/);
  assert.match(text, /已產單 1 筆/);
  assert.match(Core.describeDiagnosis(Core.diagnose([], 'x'), 'x'), /沒有讀到任何訂單列/);
});

test('折讓／已收金額：同店加總、格式錯誤退回', () => {
  const rows = [
    { id: 'a', shipDate: '2026-11-17', store: '格錸車業', product: 'GPB-2000', qty: 10, discount: '1,000', status: '待出貨' },
    { id: 'b', shipDate: '2026-11-17', store: '格錸車業', product: 'DCB-6000', qty: 2, discount: 200, paid: 7200, status: '待出貨' },
    { id: 'c', shipDate: '2026-11-17', store: '麥斯二輪', product: 'GPB-2000', qty: 1, status: '待出貨' },
    { id: 'd', shipDate: '2026-11-17', store: '微霖科技有限公司', product: 'GPB-2000', qty: 1, paid: '五百', status: '待出貨' },
    { id: 'e', shipDate: '2026-11-17', store: '微霖科技有限公司', product: 'GPB-2000', qty: 1, discount: -5, status: '待出貨' }
  ];
  const { groups, errors } = Core.buildGroups(rows, opts);
  assert.deepStrictEqual(groups.map(g => [g.store, g.discount, g.paid]), [['格錸車業', 1200, 7200], ['麥斯二輪', 0, 0]]);
  assert.deepStrictEqual(errors.map(e => e.rowId), ['d', 'e']);
});

test('推定出貨日：16:00 前當天、之後下一個出貨日、週末與假日順延', () => {
  const o = { cutoff: '16:00', nearMinutes: 30, holidays: ['2026-11-23'] };
  assert.deepStrictEqual(Core.inferShipDate('2026-11-17', '13:10', o), { date: '2026-11-17', nearCutoff: false });
  assert.deepStrictEqual(Core.inferShipDate('2026-11-17', '15:40', o), { date: '2026-11-17', nearCutoff: true });
  assert.deepStrictEqual(Core.inferShipDate('2026-11-17', '16:00', o), { date: '2026-11-18', nearCutoff: false });
  assert.deepStrictEqual(Core.inferShipDate('2026-11-20', '17:43', o), { date: '2026-11-24', nearCutoff: false }); // 週五晚上 → 週一是假日 → 週二
  assert.deepStrictEqual(Core.inferShipDate('2026-11-15', '16:14', o), { date: '2026-11-16', nearCutoff: false }); // 週日
  assert.deepStrictEqual(Core.inferShipDate('2026-11-14', '10:00', { ...o, shipSaturday: true }), { date: '2026-11-14', nearCutoff: false });
  assert.strictEqual(Core.addDays('2026-12-31', 1), '2027-01-01');
});

test('合併對話：安靜 10 分鐘才送出，強制時全部送出', () => {
  const m = [
    { userId: 'A', ts: 0, text: '我要叫貨' },
    { userId: 'B', ts: 5 * 60e3, text: 'GPB-2000*3' },
    { userId: 'A', ts: 2 * 60e3, text: 'GPB-2000*3' }
  ];
  const now = 13 * 60e3;
  const ready = Core.readySegments(m, now, 10 * 60e3, false);
  assert.deepStrictEqual(ready.map(r => [r.userId, r.msgs.map(x => x.text)]), [['A', ['我要叫貨', 'GPB-2000*3']]]);
  assert.strictEqual(Core.readySegments(m, now, 10 * 60e3, true).length, 2);
});

test('價格組合：同店任一列指定即套用；不在價格表退回', () => {
  const rows = [
    { id: 'a', shipDate: '2026-11-17', store: '格錸車業', product: 'GPB-2000', qty: 10, status: '待出貨' },
    { id: 'b', shipDate: '2026-11-17', store: '格錸車業', product: 'DCB-6000', qty: 2, priceCombo: 'D(稅外加)', status: '待出貨' },
    { id: 'c', shipDate: '2026-11-17', store: '麥斯二輪', product: 'GPB-2000', qty: 1, priceCombo: 'Z', status: '待出貨' }
  ];
  const { groups, errors } = Core.buildGroups(rows, { ...opts, combos: ['A', 'B', 'D(稅外加)'] });
  assert.strictEqual(groups[0].priceCombo, 'D(稅外加)');
  assert.deepStrictEqual(errors.map(e => e.rowId), ['c']);
});

test('店名改加括號註記仍對得上', () => {
  const v = ['信耀車業(午後收貨)', '格錸車業', '微霖科技有限公司', '微霖科技有限公司(中和)'];
  assert.strictEqual(Core.resolveVendor('信耀車業', v), '信耀車業(午後收貨)');
  assert.strictEqual(Core.resolveVendor('格錸車業', v), '格錸車業');
  assert.strictEqual(Core.resolveVendor('格錸車業(午後收貨)', v), '格錸車業');
  assert.strictEqual(Core.resolveVendor('沒有這家', v), '');
  const { groups, errors } = Core.buildGroups([
    { id: 'a', shipDate: '2026-11-17', store: '信耀車業', product: 'GPB-2000', qty: 1, status: '待出貨' }
  ], { today: '2026-11-17', vendors: v, products: ['GPB-2000'] });
  assert.deepStrictEqual(errors, []);
  assert.strictEqual(groups[0].store, '信耀車業(午後收貨)');
});

test('庫存管理出庫紀錄：每行一列，10+1 另列特贈', () => {
  const rows = Core.ledgerRows({ store: '格錸車業', orderNo: '20BF11000000072',
    lines: [{ product: 'GPB-2000', qty: 20, subtotal: 14400 }, { product: '小電池工具組', qty: 3, subtotal: 90 }] },
    'D', { eligible: ['GPB-2000'], pay: '到付', batchId: '20261127-01' });
  assert.deepStrictEqual(rows, [
    ['D', '', '出庫', 'GPB-2000', 20, '系統', 'B2B廠商', '格錸車業', '到付', '單據 20BF11000000072／批次 20261127-01', 14400],
    ['D', '', '出庫', 'GPB-2000', 2, '系統', '特贈', '格錸車業', '', '10+1 贈品／單據 20BF11000000072', ''],
    ['D', '', '出庫', '小電池工具組', 3, '系統', 'B2B廠商', '格錸車業', '到付', '單據 20BF11000000072／批次 20261127-01', 90]
  ]);
});

test('回收統計表：月份區塊、欄位、折貨款', () => {
  const A = ['11月電力盒回收統計', '回收日期', '11/9', '11/9', '', '小計', '', '12月電力盒回收統計', '回收日期', '', '小計'];
  assert.deepStrictEqual(Core.findRecycleBlocks(A), [
    { month: 11, titleRow: 1, headerRow: 2, firstRow: 3, subtotalRow: 6 },
    { month: 12, titleRow: 8, headerRow: 9, firstRow: 10, subtotalRow: 11 }
  ]);
  const cols = Core.recycleColumns(['回收日期', '客戶名稱', '完整版_數量', '完整版_小計', '損壞缺件_數量', '損壞缺件_小計', '總金額', '匯款日期', '備註', '已匯款/折抵']);
  assert.deepStrictEqual(cols, { date: 0, store: 1, qty: 2, total: 6, note: 8, done: 9 });
  const rows = [
    { row: 11, store: '麒鎮車業行', total: 1100, note: '折貨款', done: false },
    { row: 12, store: '麒鎮車業行', total: 500, note: '折貨款', done: true },
    { row: 13, store: '麒鎮車業行', total: 300, note: '折貨款（已於 11/27 單據 X 折抵）', done: false },
    { row: 14, store: '麒鎮車業行', total: 900, note: 'ALEX代墊', done: false },
    { row: 15, store: '格錸車業', total: 1500, note: '折貨款', done: false }
  ];
  assert.deepStrictEqual(Core.recycleCredits(rows, '麒鎮車業行').map(r => r.row), [11]);
});

test('小計公式範圍延伸', () => {
  assert.strictEqual(Core.extendRangeEnd('=SUM(C3:C13)', 13), '=SUM(C3:C14)');
  assert.strictEqual(Core.extendRangeEnd('=SUM($G$3:$G$13)+SUM(D3:D12)', 13), '=SUM($G$3:$G$14)+SUM(D3:D12)');
  assert.strictEqual(Core.extendRangeEnd('', 13), '');
});

test('國定假日：只取平日放假的國定假日與補假，一般週末與補行上班不列入', () => {
  const list = [
    { date: '20260101', week: '四', isHoliday: true, description: '開國紀念日' },
    { date: '20260103', week: '六', isHoliday: true, description: '' },
    { date: '20260216', week: '一', isHoliday: true, description: '春節' },
    { date: '20260302', week: '一', isHoliday: true, description: '和平紀念日補假' },
    { date: '20260307', week: '六', isHoliday: false, description: '補行上班' },
    { date: '2026/04/03', isHoliday: '2', description: '兒童節' }
  ];
  assert.deepStrictEqual(Core.parseTwCalendar(list).map(h => h.date), ['2026-01-01', '2026-02-16', '2026-03-02', '2026-04-03']);
  assert.strictEqual(Core.isShippingDay('2026-01-01', Core.parseTwCalendar(list).map(h => h.date), false), false);
});

test('10+1例外：指定店家的電力盒不送，其他型號照送', () => {
  const ex = Core.parseGiftExcept('森山:DCB-6000；格錸:DCB-6000；豪大：DCB-6000');
  assert.strictEqual(ex.length, 3);
  const opts = { today: '2026-12-07', vendors: ['格錸車業', '麥斯二輪'], products: ['GPB-2000', 'DCB-6000'], eligible: ['GPB-2000', 'DCB-6000'], giftExcept: ex };
  const rows = [
    { id: '1', shipDate: '2026-12-07', store: '格錸車業', product: 'DCB-6000', qty: 20, status: '待出貨' },
    { id: '2', shipDate: '2026-12-07', store: '格錸車業', product: 'GPB-2000', qty: 10, status: '待出貨' },
    { id: '3', shipDate: '2026-12-07', store: '麥斯二輪', product: 'DCB-6000', qty: 10, status: '待出貨' }
  ];
  const g = Core.buildGroups(rows, opts).groups;
  const lines = {}; g.forEach(x => x.lines.forEach(l => { lines[x.store + l.product] = l.note; }));
  assert.strictEqual(lines['格錸車業DCB-6000'], '');
  assert.strictEqual(lines['格錸車業GPB-2000'], '10+1');
  assert.strictEqual(lines['麥斯二輪DCB-6000'], '10+1');
  const led = Core.ledgerRows({ store: '格錸車業', orderNo: 'X', lines: [{ product: 'DCB-6000', qty: 20 }] }, 'D', { eligible: opts.eligible, giftExcept: ex });
  assert.strictEqual(led.length, 1); // 沒有特贈列
  assert.deepStrictEqual(Core.parseGiftExcept('森山')[0], { store: '森山', products: [] });
});

test('追蹤事項：回收、保固、退換貨另外記錄，一般訂單不記', () => {
  const c = t => Core.classifyFollowUp(t);
  assert.deepStrictEqual(c('森山回收電力盒*5'), { type: '回收', status: '等待寄回' });
  assert.deepStrictEqual(c('寄 16 個電力盒要做更換'), { type: '保固／故障', status: '等待寄回' });
  assert.deepStrictEqual(c('直流不會亮了'), { type: '保固／故障', status: '待處理' });
  assert.deepStrictEqual(c('上次少寄一顆'), { type: '退換貨', status: '待處理' });
  assert.strictEqual(c('gpb2000 10顆 直流電力盒4pin 1個'), null);
  assert.strictEqual(c('謝謝，已收到'), null);
});

test('追蹤事項：到期判斷與同店比對', () => {
  const items = [
    { id: 'a', store: '信耀車業', status: '待處理', method: '下次叫貨補給', remind: '2026-12-20' },
    { id: 'b', store: '信耀車業(午後收貨)', status: '等待寄回', method: '待決定', remind: '2026-12-30' },
    { id: 'c', store: '信耀車業', status: '已完成', method: '下次叫貨折抵', remind: '2026-12-01' },
    { id: 'd', store: '麥斯二輪', status: '待處理', method: '轉帳退款', remind: '' }
  ];
  assert.deepStrictEqual(Core.openTracksFor(items, '信耀車業').map(x => x.id), ['a', 'b']);
  assert.strictEqual(Core.isTrackDue(items[0], '2026-12-23'), true);
  assert.strictEqual(Core.isTrackDue(items[1], '2026-12-23'), false);
  assert.strictEqual(Core.isTrackDue(items[2], '2026-12-23'), false); // 已完成不提醒
  assert.strictEqual(Core.isTrackDue(items[3], '2026-12-23'), false); // 沒有提醒日
  assert.strictEqual(Core.isNextOrderMethod('下次叫貨折抵'), true);
  assert.strictEqual(Core.isNextOrderMethod('轉帳退款'), false);
});
