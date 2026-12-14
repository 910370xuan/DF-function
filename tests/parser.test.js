const test = require('node:test');
const assert = require('node:assert');
const Parser = require('../apps-script/Parser.js');

const p = (t, o) => Parser.parse(t, o);

test('格錸：20組4pin直流電力盒', () => {
  const r = p('2026/11/12\nHi\n高雄gogoro社區店-格錸車業\n要訂貨：\n20組4pin直流電力盒\n\n謝謝。', { today: '2026-11-12' });
  assert.deepStrictEqual(r.items, [{ product: 'DCB-6000', qty: 20, pin8: 0 }]);
  assert.strictEqual(r.kind, 'order', r.reasons.join());
});

test('基隆：GPB-2000*3 不需要工具 + DCB-6000*2', () => {
  const r = p('我需要\nGPB-2000 *3\n不需要工具\nDCB-6000 *2');
  assert.deepStrictEqual(r.items, [{ product: 'GPB-2000', qty: 3, pin8: 0 }, { product: 'DCB-6000', qty: 2, pin8: 0 }]);
  assert.deepStrictEqual(r.notes, ['不需工具']);
  assert.strictEqual(r.kind, 'order', r.reasons.join());
});

test('基隆：叫貨 + 感謝（合併的兩則）', () => {
  const r = p('我要叫貨\nGPB-2000 *3\n不需要工具\n感謝🥹');
  assert.deepStrictEqual(r.items, [{ product: 'GPB-2000', qty: 3, pin8: 0 }]);
  assert.strictEqual(r.kind, 'order');
});

test('信耀：GPB2000 10顆', () => {
  const r = p('您好我要叫貨 GPB2000 10顆');
  assert.deepStrictEqual(r.items, [{ product: 'GPB-2000', qty: 10, pin8: 0 }]);
  assert.strictEqual(r.kind, 'order');
});

test('倫勝：我要4個2000，不用工具', () => {
  const r = p('我要4個2000，不用工具');
  assert.deepStrictEqual(r.items, [{ product: 'GPB-2000', qty: 4, pin8: 0 }]);
  assert.strictEqual(r.kind, 'order', r.reasons.join());
});

test('麥斯：GPB-2000 *10 (不需工具) / DCB-6000 *2 (4pin)', () => {
  const r = p('GPB-2000 *10 (不需工具)\n\nDCB-6000 *2 (4pin)\n謝謝');
  assert.deepStrictEqual(r.items, [{ product: 'GPB-2000', qty: 10, pin8: 0 }, { product: 'DCB-6000', qty: 2, pin8: 0 }]);
  assert.strictEqual(r.kind, 'order', r.reasons.join());
});

test('麥斯：DCB-6000 換行 (4pin)*2 (8pin)*1', () => {
  const r = p('DCB-6000\n(4pin) *2\n （8pin) *1\n謝謝');
  assert.deepStrictEqual(r.items, [{ product: 'DCB-6000', qty: 3, pin8: 1 }]);
  assert.strictEqual(r.kind, 'order', r.reasons.join());
});

test('微霖：統編發票 → 價格組合 D(稅外加)；中午後送不標記', () => {
  const r = p('好的~謝謝~那訂\n2000 x10\n4PIN 直流 x2\n需要開統編及發票，中午12點營業後送，謝謝', { today: '2026-11-05' });
  assert.deepStrictEqual(r.items, [{ product: 'GPB-2000', qty: 10, pin8: 0 }, { product: 'DCB-6000', qty: 2, pin8: 0 }]);
  assert.strictEqual(r.kind, 'order', r.reasons.join());
  assert.strictEqual(r.priceCombo, 'D(稅外加)');
  assert.ok(r.notes.includes('開發票'));
});

test('微霖：詢問句不算訂單', () => {
  const r = p('您好~請問小電池GPB-2000是不是有買10送1?');
  assert.strictEqual(r.kind, 'not_order');
});

test('傑瑞：幫我出10+1 / 要3付工具 → 查上一筆', () => {
  const r = p('幫我出10+1\n然後要3付工具');
  assert.strictEqual(r.kind, 'unclear');
  assert.deepStrictEqual(r.vague, { qty: 10, small: false });
  assert.deepStrictEqual(r.items, [{ product: '小電池工具組', qty: 3, pin8: 0 }]);
});

test('麒鎮：小電10+1 → 查上一筆', () => {
  const r = p('小電10+1');
  assert.strictEqual(r.kind, 'unclear');
  assert.deepStrictEqual(r.vague, { qty: 10, small: true });
});

test('麒鎮：直流10+1 記下個月帳 → 附註，不用確認', () => {
  const r = p('直流10+1 記下個月帳');
  assert.deepStrictEqual(r.items, [{ product: 'DCB-6000', qty: 10, pin8: 0 }]);
  assert.strictEqual(r.kind, 'order', r.reasons.join());
  assert.deepStrictEqual(r.notes, ['記下個月帳']);
});

test('倫勝：圖片 + 我要一組這個', () => {
  const r = p('我要一組這個', { hasImage: true });
  assert.strictEqual(r.kind, 'unclear');
  assert.ok(r.reasons.includes('含圖片或檔案，請核對'));
});

test('非訂單：謝謝、催貨、匯款', () => {
  assert.strictEqual(p('謝謝🙏').kind, 'not_order');
  assert.strictEqual(p('還沒收到貨耶').kind, 'not_order');
  assert.strictEqual(p('我用Richart轉新台幣$5652元給你囉(812, 帳號末五碼05595)').kind, 'not_order');
});

test('其他別名', () => {
  assert.deepStrictEqual(p('A款 x5').items, [{ product: 'GPB-2000A', qty: 5, pin8: 0 }]);
  assert.deepStrictEqual(p('S款*2').items, [{ product: 'GPB-2000S', qty: 2, pin8: 0 }]);
  assert.deepStrictEqual(p('方形小電池 3顆').items, [{ product: 'GPB-3600', qty: 3, pin8: 0 }]);
  assert.deepStrictEqual(p('飛絡力 1台').items, [{ product: 'Lite數位', qty: 1, pin8: 0 }]);
  assert.deepStrictEqual(p('AL-1800*1').items, [{ product: 'Lite類比', qty: 1, pin8: 0 }]);
  assert.deepStrictEqual(p('8pin直流 x4').items, [{ product: 'DCB-6000', qty: 4, pin8: 4 }]);
  assert.deepStrictEqual(p('ＧＰＢ－２０００Ａ　＊３').items, [{ product: 'GPB-2000A', qty: 3, pin8: 0 }]);
});

test('指定日期直接當出貨日', () => {
  const T = '2026-11-25'; // 週三
  const d = s => Parser.extractDate(Parser.normalize(s), T);
  assert.deepStrictEqual(d('下週一再送'), { date: '2026-11-30' });
  assert.deepStrictEqual(d('禮拜五出'), { date: '2026-11-27' });
  assert.deepStrictEqual(d('禮拜一出'), { date: '2026-11-30' }); // 已過 → 下週一
  assert.deepStrictEqual(d('明天幫我寄'), { date: '2026-11-26' });
  assert.deepStrictEqual(d('12/3 再出'), { date: '2026-12-03' });
  assert.deepStrictEqual(d('12月3號'), { date: '2026-12-03' });
  assert.deepStrictEqual(d('GPB-2000*3'), {});
  assert.deepStrictEqual(d('4/8pin 各一'), {});
  assert.strictEqual(d('月底再寄').ambiguous, true);
  assert.strictEqual(d('下週再寄').ambiguous, true);
  assert.deepStrictEqual(Parser.extractDate('1/5', '2026-12-20'), { date: '2027-01-05' });
  const r = p('GPB-2000*5 下週一再送', { today: T });
  assert.strictEqual(r.shipDate, '2026-11-30');
  assert.strictEqual(r.kind, 'order', r.reasons.join());
  const r2 = p('2026/11/20 GPB-2000*3', { today: '2026-11-12' });
  assert.strictEqual(r2.shipDate, '2026-11-20');
});

test('改單類型', () => {
  assert.strictEqual(p('剛剛那筆改成 GPB-2000*5').modification, 'replace');
  assert.strictEqual(p('再加 DCB-6000*2').modification, 'add');
  const c = p('剛剛那筆先取消');
  assert.strictEqual(c.modification, 'cancel');
  assert.strictEqual(c.kind, 'unclear');
  assert.strictEqual(p('GPB-2000*3').modification, '');
});

test('DCB pin 註記在數量後面', () => {
  assert.deepStrictEqual(p('DCB-6000 *2 (8pin)').items, [{ product: 'DCB-6000', qty: 2, pin8: 2 }]);
});

test('有型號沒數量 → 待確認', () => {
  const r = p('我要GPB-2000');
  assert.strictEqual(r.kind, 'unclear');
  assert.ok(r.reasons.some(x => x.includes('沒有數量')));
});

test('上一筆訂單建議', () => {
  const hist = [
    { store: '傑瑞電動車', product: 'T27五角批頭', qty: 3, date: '2026-11-10' },
    { store: '傑瑞電動車', product: 'GPB-2000', qty: 10, date: '2026-11-08' },
    { store: '傑瑞電動車', product: 'DCB-6000', qty: 5, date: '2026-10-01' },
    { store: '別家', product: 'GPB-3600', qty: 1, date: '2026-11-15' }
  ];
  assert.deepStrictEqual(Parser.suggestFromHistory('傑瑞電動車', hist), { product: 'GPB-2000', qty: 10, date: '2026-11-08' });
  assert.strictEqual(Parser.suggestFromHistory('沒來過', hist), null);
});

test('工具 = 小電池工具組；不需工具只是備註', () => {
  assert.deepStrictEqual(p('GPB-2000*10 工具x2').items, [{ product: 'GPB-2000', qty: 10, pin8: 0 }, { product: '小電池工具組', qty: 2, pin8: 0 }]);
  const r = p('GPB-2000 *3 不需要小電池工具組');
  assert.deepStrictEqual(r.items, [{ product: 'GPB-2000', qty: 3, pin8: 0 }]);
  assert.deepStrictEqual(r.notes, ['不需工具']);
  assert.strictEqual(r.kind, 'order');
});

test('DCB 沒寫 pin → 預設 4pin', () => {
  const r = p('DCB-6000 *2');
  assert.deepStrictEqual(r.items, [{ product: 'DCB-6000', qty: 2, pin8: 0 }]);
  assert.strictEqual(r.kind, 'order');
});

test('新帳號建議店家', () => {
  const v = ['格錸車業', '麒鎮車業行', '信耀車業(午後收貨)', '微霖科技有限公司', '倫勝電能車業', '基隆基金Gogoro社區店', '傑瑞電動車', '麥斯二輪'];
  assert.strictEqual(Parser.suggestVendor(['Jason 徐', '2026/11/12 Hi 高雄gogoro社區店-格錸車業 要訂貨'], v), '格錸車業');
  assert.strictEqual(Parser.suggestVendor(['麒鎮車業/吾小吳'], v), '麒鎮車業行');
  assert.strictEqual(Parser.suggestVendor(['信耀車業（午後）'], v), '信耀車業(午後收貨)');
  assert.strictEqual(Parser.suggestVendor(['Jerry Wang', '幫我出10+1'], v), '');
  assert.strictEqual(Parser.suggestVendor(['我是微霖'], v), '微霖科技有限公司');
});

test('最近 3 筆訂單', () => {
  const h = [1, 2, 3, 4].map(i => ({ store: 'A', product: 'GPB-2000', qty: i, date: '2026-11-0' + i }));
  assert.deepStrictEqual(Parser.recentFor('A', h, 3).map(x => x.qty), [4, 3, 2]);
});

test('歷史：店名括號不影響、優先電池型號；最常買型號', () => {
  const h = [
    { store: '信耀車業', product: '小電池工具組', qty: 3, date: '2026-11-10' },
    { store: '信耀車業', product: 'GBC-4000', qty: 1, date: '2026-11-09' },
    { store: '信耀車業', product: 'GPB-2000A', qty: 10, date: '2026-11-01' }
  ];
  const prefer = ['GPB-2000', 'GPB-2000A', 'GPB-2000S', 'DCB-6000'];
  assert.deepStrictEqual(Parser.suggestFromHistory('信耀車業(午後收貨)', h, null, prefer), { product: 'GPB-2000A', qty: 10, date: '2026-11-01' });
  assert.strictEqual(Parser.suggestFromHistory('信耀車業', h).product, 'GBC-4000');
  const table = { headers: ['DCB-6000', 'GBC-4000', 'GPB-2000', 'GPB-2000A'], rows: [['麒鎮車業行', 5, 40, 30, 2]] };
  assert.strictEqual(Parser.topProduct('麒鎮車業行', table, prefer), 'GPB-2000');
  assert.strictEqual(Parser.topProduct('麒鎮車業行', table), 'GBC-4000');
  assert.strictEqual(Parser.topProduct('別家', table, prefer), '');
});

test('新樣本：威利（打錯型號、中文數量、8pin 另訂、地址）', () => {
  const r = p('您好我要訂\nGPB-6000直流電力盒十顆、另外要多訂兩顆8pin的直流電力盒，送新北市中和區景平路319號1樓，謝謝', { today: '2026-11-25' });
  assert.deepStrictEqual(r.items, [{ product: 'DCB-6000', qty: 12, pin8: 2 }]);
  assert.strictEqual(r.kind, 'order', r.reasons.join());
  assert.strictEqual(r.shipDate, '');
});

test('新樣本：威利車業 DCB-6000x10、可樂 2000A*10+1 不須工具', () => {
  const a = p('您好，我要訂DCB-6000x10顆，寄至新北市新店區寶橋路199號1樓，謝謝', { today: '2026-10-01' });
  assert.deepStrictEqual(a.items, [{ product: 'DCB-6000', qty: 10, pin8: 0 }]);
  assert.strictEqual(a.kind, 'order', a.reasons.join());
  const b = p('你好,我們一店需要\n2000A*10+1\n不須工具\n\n可樂中興一店\n臺中市大里區中興路一段338號', { today: '2026-09-21' });
  assert.deepStrictEqual(b.items, [{ product: 'GPB-2000A', qty: 10, pin8: 0 }]);
  assert.deepStrictEqual(b.notes, ['不需工具']);
  assert.strictEqual(b.kind, 'order', b.reasons.join());
});

test('中文數字', () => {
  assert.deepStrictEqual(p('GPB-2000 二十顆').items, [{ product: 'GPB-2000', qty: 20, pin8: 0 }]);
  assert.deepStrictEqual(p('A款 十二個').items, [{ product: 'GPB-2000A', qty: 12, pin8: 0 }]);
  assert.deepStrictEqual(p('我要一組這個', { hasImage: true }).items, []);
});

test('金額不當成型號', () => {
  assert.strictEqual(p('已經匯了6000元給你').kind, 'not_order');
  assert.strictEqual(p('轉帳 $2000 謝謝').kind, 'not_order');
});

test('從地址或分店名判斷是哪家店', () => {
  const v = [
    { name: '威利電動機車-中和', address: '235新北市中和區景平路319號1樓' },
    { name: '威利電動機車-新店', address: '231 新北市新店區寶橋路199號1樓' },
    { name: '可樂中興一店', address: '412臺中市大里區中興路一段338號' },
    { name: '可樂中興二店', address: '412台中市大里區中興路二段599號' },
    { name: '格錸車業', address: '高雄市三民區民族一路100號' }
  ];
  assert.strictEqual(Parser.matchStore('GPB-6000直流電力盒十顆，送新北市中和區景平路319號1樓，謝謝', v), '威利電動機車-中和');
  assert.strictEqual(Parser.matchStore('DCB-6000x10顆，寄至新北市新店區寶橋路199號1樓', v), '威利電動機車-新店');
  assert.strictEqual(Parser.matchStore('我們二店需要 2000A*10+1 可樂中興二店 臺中市大里區中興路二段599號', v), '可樂中興二店');
  assert.strictEqual(Parser.matchStore('我們一店需要 可樂中興一店', v, ['可樂中興一店', '可樂中興二店']), '可樂中興一店');
  assert.strictEqual(Parser.matchStore('GPB-2000*3', v, ['可樂中興一店', '可樂中興二店']), '');
  assert.strictEqual(Parser.matchStore('高雄gogoro社區店-格錸車業', v), '格錸車業');
});

test('新客戶資料擷取與預設價格組合', () => {
  const a = Parser.extractContact('你好,我們一店需要\n2000A*10+1\n不須工具\n\n可樂中興一店\n臺中市大里區中興路一段338號');
  assert.strictEqual(a.storeName, '可樂中興一店');
  assert.strictEqual(a.address, '台中市大里區中興路一段338號');
  assert.strictEqual(a.district, '台中市大里區');
  const b = Parser.extractContact('新店家 速克達車業 統編 12345678 電話 0912-345-678 地址 235新北市中和區景平路319號1樓');
  assert.strictEqual(b.storeName, '速克達車業');
  assert.strictEqual(b.taxId, '12345678');
  assert.strictEqual(b.phone, '0912-345-678');
  assert.strictEqual(b.address, '235新北市中和區景平路319號1樓');
  assert.strictEqual(Parser.newCustomerCombo('2000A*10 不須工具', []), 'A');
  assert.strictEqual(Parser.newCustomerCombo('GPB-2000*10 工具*1', [{ product: '小電池工具組', qty: 1 }]), 'B');
  assert.strictEqual(Parser.newCustomerCombo('GPB-2000*10 不用工具 要開發票', []), 'D(稅外加)');
});

test('業務代訂與回收（李宗光的訊息）', () => {
  const v = [
    { name: '105Studio', address: '300新竹市北區民富街137號' },
    { name: '美雲智能車業', address: '702台南市南區中華南路二段302巷5弄2號' },
    { name: '麒鎮車業行', address: '' }, { name: '卡斯克車業', address: '' }, { name: '豐賓車業', address: '' }
  ];
  const a = p('105 studio訂貨 GPB-3600*4');
  assert.deepStrictEqual(a.items, [{ product: 'GPB-3600', qty: 4, pin8: 0 }]);
  assert.strictEqual(a.kind, 'order');
  assert.strictEqual(Parser.matchStore('105 studio訂貨 GPB-3600*4', v), '105Studio');
  const b = p('美雲訂貨GPB-2000*5, DCB-6000*5');
  assert.deepStrictEqual(b.items, [{ product: 'GPB-2000', qty: 5, pin8: 0 }, { product: 'DCB-6000', qty: 5, pin8: 0 }]);
  assert.strictEqual(Parser.matchStore('美雲訂貨GPB-2000*5, DCB-6000*5', v), '美雲智能車業');
  const c = p('麒鎮回收電力盒*11');
  assert.strictEqual(c.kind, 'recycle');
  assert.deepStrictEqual(c.items, [{ product: 'DCB-6000', qty: 11, pin8: 0 }]);
  assert.strictEqual(Parser.matchStore('豐賓回收電力盒*56', v), '豐賓車業');
  const d = p('105 studio訂貨GPB-3600方案二一組！');
  assert.strictEqual(d.kind, 'unclear');
  assert.ok(d.reasons.includes('指定促銷方案，請確認品項與價格'));
  assert.strictEqual(p('Johnson請款').kind, 'not_order');
});

test('型號與數量被標點分開、10搭1 寫法', () => {
  const a = p('出三顆備用電池、2000型、謝謝');
  assert.deepStrictEqual(a.items, [{ product: 'GPB-2000', qty: 3, pin8: 0 }]);
  assert.strictEqual(a.vague, null);
  assert.strictEqual(a.kind, 'order', a.reasons.join());
  const b = p('您好，訂GPB-2000A，10塔1，感謝您');
  assert.deepStrictEqual(b.items, [{ product: 'GPB-2000A', qty: 10, pin8: 0 }]);
  assert.strictEqual(b.kind, 'order', b.reasons.join());
  assert.deepStrictEqual(p('GPB-2000 10送1').items, [{ product: 'GPB-2000', qty: 10, pin8: 0 }]);
  // 兩個型號都沒數量 → 不亂配
  const c = p('GPB-2000、DCB-6000，各要\n5個');
  assert.ok(c.reasons.some(x => x.includes('沒有數量')));
});

test('GBP 錯字、數量在上一行；歷史店名寫法不同也對得上', () => {
  assert.deepStrictEqual(p('10顆\nGBP-2000').items, [{ product: 'GPB-2000', qty: 10, pin8: 0 }]);
  const h = [{ store: '鑫沅', product: 'GPB-2000', qty: 20, date: '2026-11-01' }];
  assert.strictEqual(Parser.suggestFromHistory('鑫沅車業', h).product, 'GPB-2000');
  assert.strictEqual(Parser.recentFor('鑫沅電動車行', h, 3).length, 1);
  assert.strictEqual(Parser.sameStore('格錸車業', '格錸'), true);
  assert.strictEqual(Parser.sameStore('格錸車業', '格'), false);
});

test('LINE 名稱比對負責人：單一、多家、只有稱謂不比對', () => {
  const v = [
    { name: '鑫沅電動車行', contact: '王大明' },
    { name: '豪大機車行', contact: '陳先生 0912-345-678' },
    { name: '可樂中興二店', contact: '林小美/阿美' },
    { name: '可樂一店', contact: '林小美' },
    { name: '某店', contact: '老闆' }
  ];
  assert.deepStrictEqual(Parser.matchContact('Ming 王大明🚲', v), ['鑫沅電動車行']);
  assert.deepStrictEqual(Parser.matchContact('阿美', v), ['可樂中興二店']);
  assert.deepStrictEqual(Parser.matchContact('林小美', v), ['可樂中興二店', '可樂一店']);
  assert.deepStrictEqual(Parser.matchContact('老闆', v), []);
  assert.deepStrictEqual(Parser.matchContact('李宗光', v), []);
  assert.deepStrictEqual(Parser.matchContact('明', v), []);
});

test('寄回／退貨訊息一律待確認', () => {
  const r = Parser.parse('寄18顆直流回去', { today: '2026-12-02' });
  assert.strictEqual(r.kind, 'unclear');
  assert.ok(r.reasons.some(x => /寄回／退換貨/.test(x)));
  assert.strictEqual(Parser.parse('DCB-6000*3 不需要工具', { today: '2026-12-02' }).kind, 'order');
});

test('最近 3 筆都是同一型號才算一致', () => {
  const h = [
    { store: '福城車業行', product: 'GPB-2000', qty: 10, date: '2026-10-27' },
    { store: '福城車業行', product: 'GPB-2000', qty: 5, date: '2026-10-10' },
    { store: '福城車業行', product: '小電池工具組', qty: 1, date: '2026-10-05' },
    { store: '福城車業行', product: 'GPB-2000', qty: 3, date: '2026-09-01' },
    { store: '均城車業行', product: 'GPB-2000A', qty: 10, date: '2026-10-01' },
    { store: '均城車業行', product: 'GPB-2000', qty: 10, date: '2026-09-01' },
    { store: '均城車業行', product: 'GPB-2000A', qty: 10, date: '2026-08-01' }
  ];
  assert.strictEqual(Parser.consistentProduct('福城車業行', h, null, 3), 'GPB-2000');
  assert.strictEqual(Parser.consistentProduct('均城車業行', h, null, 3), '');
  assert.strictEqual(Parser.consistentProduct('不存在', h, null, 3), '');
});

test('「小電池」標記為 GPB 系列，直流電力盒另列', () => {
  const r = Parser.parse('您好\n我要\n4p直流電力盒3個\n小電池3顆', { today: '2026-12-02' });
  assert.deepStrictEqual(r.items.map(i => i.product), ['DCB-6000']);
  assert.deepStrictEqual(r.vague, { qty: 3, small: true });
  assert.strictEqual(Parser.parse('備用電池x3', { today: '2026-12-02' }).vague.small, true);
  assert.strictEqual(Parser.parse('幫我出10+1', { today: '2026-12-02' }).vague.small, false);
});

test('「+」後面接品項也要分開：直流電力盒4PIN*1+小電*3 不能漏掉小電', () => {
  const r = Parser.parse('直流電力盒4PIN*1+小電*3 (最便宜的版本)\n備註下午收', { today: '2026-12-04' });
  assert.deepStrictEqual(r.items.map(i => i.product + '*' + i.qty), ['DCB-6000*1']);
  assert.deepStrictEqual(r.vague, { qty: 3, small: true });
  assert.strictEqual(r.kind, 'unclear');
  // 10+1 與「型號+型號」不受影響
  assert.deepStrictEqual(Parser.parse('GPB-2000 10+1').items.map(i => i.qty), [10]);
  assert.deepStrictEqual(Parser.parse('您好 我要gpb2000 4顆+DCB6000 1顆').items.map(i => i.product + '*' + i.qty), ['GPB-2000*4', 'DCB-6000*1']);
});

test('分開寫的多個沒型號數量不加總，夾帶詢問要人工確認', () => {
  const r = Parser.parse('10顆備用電池\n4號怎麼賣\n3顆', { today: '2026-12-02' });
  assert.strictEqual(r.vague.qty, 10);
  assert.ok(r.reasons.some(x => /2 個沒寫型號的數量（10、3）/.test(x)));
  assert.ok(r.reasons.some(x => /詢問「4號怎麼賣」/.test(x)));
});

test('括號數量、8P 寫法、GPB*2000：電力盒 8pin 4 個＋4pin 1 個合成一列', () => {
  const a = Parser.parse('8Pin 直流電力盒 (4)\n4PIN (1)\n以上\n謝謝', { today: '2026-12-10' });
  assert.strictEqual(a.kind, 'order');
  assert.deepStrictEqual(a.items, [{ product: 'DCB-6000', qty: 5, pin8: 4 }]);
  assert.deepStrictEqual(Parser.parse('直流電力盒 8P*4 4P*1').items, [{ product: 'DCB-6000', qty: 5, pin8: 4 }]);
  const b = Parser.parse('2026/12/10\nHi\n高雄gogoro社區店-格錸車業\n要訂貨：\n10組GPB*2000小電（不需要小工具）', { today: '2026-12-10' });
  assert.strictEqual(b.kind, 'order');
  assert.deepStrictEqual(b.items.map(i => i.product + '*' + i.qty), ['GPB-2000*10']);
  assert.ok(b.notes.indexOf('不需工具') >= 0);
  // 8PCS 不是 8pin
  assert.deepStrictEqual(Parser.parse('GPB-2000 8PCS').items.map(i => i.product + '*' + i.qty + '/' + i.pin8), ['GPB-2000*8/0']);
});

test('一則訊息多個品項都要抓到（試跑實例）', () => {
  const s = (t) => Parser.parse(t, { today: '2026-12-07' }).items.map(i => i.product + '*' + i.qty + (i.pin8 ? '/8p' + i.pin8 : ''));
  assert.deepStrictEqual(s('2000s    —1顆\n2000A—-2顆\n方型電池一顆'), ['GPB-2000S*1', 'GPB-2000A*2', 'GPB-3600*1']);
  assert.deepStrictEqual(s('您好，我要直流電力盒  4pin的1組\nGPB2000A小電池 2顆'), ['DCB-6000*1', 'GPB-2000A*2']);
  // pin 分配行不另外加訂
  assert.deepStrictEqual(s('要訂貨：\n10組GPB*2000小電（不需要小工具）\n\n20組直流電力盒\n4pin：16\n8pin：4'), ['GPB-2000*10', 'DCB-6000*20/8p4']);
  assert.deepStrictEqual(s('電力盒5個 其中8pin 4個'), ['DCB-6000*5/8p4']);
  assert.deepStrictEqual(s('我要訂購~10科直流'), ['DCB-6000*10']);
  // 幫兩家分店訂：品項都抓到，但要人確認分開出貨
  const j = Parser.parse('南崁店-\n87424841/傑克電動車業\n2000A備用電池*11無工具\n\n內壢店-\n95015398/傑克車業\n2000備用電池*11無工具', { today: '2026-12-14' });
  assert.deepStrictEqual(j.items.map(i => i.product + '*' + i.qty), ['GPB-2000A*11', 'GPB-2000*11']);
  assert.ok(j.reasons.some(x => /多個店家/.test(x)));
  assert.strictEqual(j.kind, 'unclear');
});
