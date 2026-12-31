const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sh = require('../src/source_health');
const H = 3600_000, now = Date.parse('2026-09-30T00:00:00Z');
const row = (name, hoursAgo, limitHours = 12) => ({ name, lastSuccess: hoursAgo === null ? null : new Date(now - hoursAgo * H).toISOString(), status: 'X', detail: null, limitHours });

test('sources alert once when they go stale and once when they recover', () => {
  const a = sh.planSourceAlerts([row('A', 1), row('B', 13), row('C', null)], {}, now);
  assert.deepEqual(a.down.map(d => d.name), ['B', 'C']);
  assert.equal(a.recovered.length, 0);
  const b = sh.planSourceAlerts([row('A', 1), row('B', 14), row('C', null)], a.next, now + H);
  assert.equal(b.down.length, 0, 'no repeated alert while still down');
  assert.equal(b.next.B.since, a.next.B.since);
  const c = sh.planSourceAlerts([row('A', 1), row('B', 0.5), row('C', null)], b.next, now + 2 * H);
  assert.deepEqual(c.recovered.map(r => r.name), ['B']);
  assert.equal(sh.planSourceAlerts([row('S', 20, 36)], {}, now).down.length, 0, 'per-source limits');
});

test('dispatch DMs the admin and keeps state unchanged when Discord fails', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sh-')), 's.json');
  const failing = { users: { fetch: async () => { throw new Error('offline'); } } };
  await assert.rejects(sh.dispatchSourceAlerts(failing, 'admin', { file, now, rows: [row('B', 13)] }));
  assert.equal(fs.existsSync(file), false);
  const sent = [];
  const ok = { users: { fetch: async id => ({ send: async m => sent.push([id, m.content]) }) } };
  const r = await sh.dispatchSourceAlerts(ok, 'admin', { file, now, rows: [row('B', 13)] });
  assert.deepEqual(r.down, ['B']); assert.equal(sent[0][0], 'admin'); assert.match(sent[0][1], /B：已 13 小時/);
  await sh.dispatchSourceAlerts(ok, 'admin', { file, now: now + H, rows: [row('B', 14)] });
  assert.equal(sent.length, 1);
});

test('status text marks healthy and stale sources', () => {
  const t = sh.sourceStatusText([row('A', 2), row('B', 20), row('C', null)], now);
  assert.match(t, /🟢 A：2 小時前更新/); assert.match(t, /🔴 B/); assert.match(t, /🔴 C：尚無成功紀錄/);
});

test('a source that stays down is reminded every 24 hours, not just once', () => {
  const sh = require('../src/source_health');
  const H = 3600_000, now = Date.parse('2026-10-14T00:00:00Z');
  const row = (age) => ({ name: '日本統合幕僚監部', lastSuccess: new Date(now - age * H).toISOString(), status: 'DEGRADED', limitHours: 24, detail: 'HTTP 403' });
  const a = sh.planSourceAlerts([row(30)], {}, now);
  assert.equal(a.down.length, 1); assert.equal(a.still.length, 0);
  const b = sh.planSourceAlerts([row(42)], a.next, now + 12 * H);
  assert.equal(b.down.length + b.still.length, 0, 'no repeat within 24h');
  const c = sh.planSourceAlerts([row(55)], b.next, now + 25 * H);
  assert.equal(c.still.length, 1, 'reminder after 24h');
  const d = sh.planSourceAlerts([row(60)], c.next, now + 30 * H);
  assert.equal(d.still.length, 0, 'next reminder only 24h after the previous one');
  assert.match(sh.alertMessage([], [], c.still), /仍未恢復/);
});

test('2026-11 稽核修正：每年固定的敏感日期、過期行事曆、跨月航行警告、機型數字、每週排程', () => {
  const W = require('../src/warning_board');
  const now = Date.parse('2027-03-01T00:00:00+08:00');
  const cal = { entries: [{ date: '2026-10-10', name: '國慶', kind: 'POLITICAL', windowDays: 14, yearly: true }] };
  assert.ok(W.calendarEntries(cal, now).some(e => e.date === '2027-10-10'));
  assert.equal(W.autoCalendar(cal, Date.parse('2027-10-12T00:00:00+08:00')).status, 'TRIGGERED');
  assert.equal(W.autoCalendar({ entries: [{ date: '2026-10-10', kind: 'POLITICAL' }] }, now).status, 'UNKNOWN', '行事曆過期是無法判定，不是不在觀察期');
  const J = require('../src/collectors/jcg_navwarn');
  assert.deepEqual(J.windowsIn('302300Z OCT TO 011500Z NOV', '2026-10-29T00:00:00Z'), [{ from: '2026-10-30T23:00:00.000Z', to: '2026-11-01T15:00:00.000Z' }]);
  const H = require('../src/research_health');
  const at = Date.parse('2026-11-05T12:00:00+08:00'); // 週四
  const w = H.scheduleWindow([{ h: 21, m: 15 }], at, { weekdays: [1] });
  assert.equal(new Date(w.previous + 8 * 3600_000).toISOString().slice(0, 16), '2026-11-02T21:15');
  assert.equal(new Date(w.next + 8 * 3600_000).toISOString().slice(0, 16), '2026-11-09T21:15');
});

test('燈號紀錄：舊快照沒有記錄指標時寫「未記錄」，不說「沒有指標觸發」', () => {
  const L = require('./site_level_history');
  const snaps = [{ at: '2026-10-20T00:00:00Z', theater: 'x', level: 2 }, { at: '2026-10-21T00:00:00Z', theater: 'x', level: 3 }, { at: '2026-10-22T00:00:00Z', theater: 'x', level: 3, ind: ['a'] }];
  const ev = L.levelTimeline(snaps, 'x', { now: Date.parse('2026-10-23T00:00:00Z') });
  assert.equal(ev.filter(e => e.type === 'ON').length, 0, '第一筆有記錄的快照不算新觸發');
  assert.match(L.historyHtml(ev, { esc: s => s }), /未記錄觸發指標/);
});

test('雲端寫死數據稽核：報告格式檢查、取最新合格報告、每 3 天排程', () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const A = require('../src/audit_report');
  const good = { date: '2026-11-04', generatedAt: '2026-11-04T02:30:00Z', summary: '整體狀況說明'.repeat(12), checked: Array.from({ length: 8 }, (_, i) => ({ item: `點${i}`, siteValue: '網站', sourceValue: '來源', sourceUrl: 'https://www.mnd.gov.tw/', result: 'OK' })), findings: [{ id: 'usni-stale', severity: 'HIGH', category: 'STALE', title: 'USNI 過期', evidence: 'e', impact: 'i', suggestion: 's' }] };
  assert.deepEqual(A.checkAudit(good, '2026-11-04.json'), []);
  assert.ok(A.checkAudit({ ...good, checked: good.checked.slice(0, 3) }).length, '比對點太少不合格');
  assert.ok(A.checkAudit({ ...good, checked: [...good.checked.slice(1), { item: 'x', siteValue: 'y', result: 'MISMATCH' }] }).some(e => /sourceUrl/.test(e)), '非 UNVERIFIED 要有來源網址');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-'));
  fs.writeFileSync(path.join(dir, '2026-11-04.json'), JSON.stringify(good));
  fs.writeFileSync(path.join(dir, '2026-11-07.json'), '{"date":"壞檔"}');
  assert.equal(A.latestAudit(dir).date, '2026-11-04', '不合格的新報告略過');
  const H = require('../src/research_health');
  const days = [1, 4, 7, 10, 13, 16, 19, 22, 25, 28, 31];
  const w = H.scheduleWindow([{ h: 10, m: 0 }], Date.parse('2026-11-05T12:00:00+08:00'), { monthDays: days });
  assert.equal(new Date(w.previous + 8 * 3600_000).toISOString().slice(0, 16), '2026-11-04T10:00');
  assert.equal(new Date(w.next + 8 * 3600_000).toISOString().slice(0, 16), '2026-11-07T10:00');
});

test('解析失效偵測：看資料日期不看抓取成功、原文有數字卻解析成空值要報', () => {
  const A = require('../src/self_audit');
  const now = Date.parse('2026-11-05T12:00:00Z');
  const files = { 'research/source_cache/gdelt.json': { lastSuccess: '2026-11-05T11:00:00Z', theaters: { taiwan_strait: { lastSuccess: '2026-10-27T00:00:00Z' }, ukraine_front: { lastSuccess: '2026-11-05T11:00:00Z' }, middle_east: {} } } };
  const checks = A.freshnessChecks(rel => files[rel] || null);
  const stale = checks.filter(c => now - c.at > c.hours * 3600_000).map(c => c.name);
  assert.ok(stale.some(n => /taiwan_strait/.test(n)), '整體 lastSuccess 新，但單一子來源已壞');
  assert.ok(stale.some(n => /middle_east/.test(n)), '從沒成功過也要報');
  assert.ok(!stale.some(n => /ukraine_front/.test(n)));
  const gaps = A.mndParseGaps([
    { body: '偵獲共機49架次（進入中部空域計31架次）、共艦6艘', observation: { periodEnd: '2026-11-03T00:00:00Z', aircraft: { value: 49 }, ships: { value: 6 }, crossingOrAirspace: { value: null } } },
    { body: '偵獲共機6架次、共艦7艘', observation: { periodEnd: '2026-11-02T00:00:00Z', aircraft: { value: 6 }, ships: { value: 7 }, crossingOrAirspace: { value: null } } }
  ]);
  assert.deepEqual(gaps, ['2026-11-03 越中線／進入空域'], '原文本來就沒寫的不算失效');
});

test('台股收盤用證交所補齊 Yahoo 缺的日子', () => {
  const { mergeCloses } = require('../src/collectors/markets');
  const y = [{ t: '2026-11-02T01:00:00.000Z', c: 44920 }, { t: '2026-11-03T01:00:00.000Z', c: null }, { t: '2026-11-04T01:00:00.000Z', c: 42948 }];
  const m = mergeCloses(y, [{ t: '2026-11-03T01:00:00.000Z', c: 43307.54 }]);
  assert.deepEqual(m.map(p => p.c), [44920, 43307.54, 42948]);
});

test('指標提案：只收人工指標、格式合格自動採納並通知、可撤銷', async () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const P = require('../src/indicator_proposals');
  const now = Date.parse('2026-11-05T12:00:00Z');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'prop-')), ledgerFile = path.join(base, 'ledger.json');
  fs.writeFileSync(ledgerFile, JSON.stringify({ entries: [], watch: {} }));
  const pend = (id, o) => { fs.mkdirSync(path.join(base, 'pending'), { recursive: true }); fs.writeFileSync(path.join(base, 'pending', `${id}.json`), JSON.stringify(o)); };
  const good = { kind: 'INDICATOR', id: 'ir-us-strikes-20261105', theater: 'iran_gulf', indicator: 'ir_us_strikes', triggered: true, observedAt: '2026-11-02T00:00:00Z', summary: '美軍在荷莫茲海峽實施打擊。', sources: [{ url: 'https://example.com/a', publisher: '通訊社', sourceClass: 'INDEPENDENT_MEDIA', publishedAt: '2026-11-03T00:00:00Z' }] };
  assert.deepEqual(P.checkProposal(good, now), []);
  assert.ok(P.checkProposal({ ...good, indicator: 'tw_aircraft', theater: 'taiwan_strait' }, now).some(e => /人工指標/.test(e)), '有自動來源的指標不能提案');
  assert.ok(P.checkProposal({ ...good, sources: [] }, now).length, '沒有來源不合格');
  assert.ok(P.checkProposal({ ...good, observedAt: '2026-12-01T00:00:00Z' }, now).length, '未來時間不合格');
  pend(good.id, good);
  pend('bad-one', { kind: 'INDICATOR', id: 'bad-one', theater: 'iran_gulf', indicator: 'ir_us_strikes' });
  pend('no-one', { ...good, id: 'no-one' });
  pend('watch-iran-20261105', { kind: 'WATCH', id: 'watch-iran-20261105', theater: 'iran_gulf', text: '調停方下一輪會談是否舉行' });
  const sent = [];
  const client = { users: { fetch: async () => ({ send: async m => sent.push(m) }) } };
  const r = await P.dispatchProposals(client, 'admin', { base, ledgerFile, now });
  assert.deepEqual(r, { adopted: 3, invalid: 1, notified: 3 });
  assert.ok(sent.every(m => m.components[0].components.length === 1 && /undo/.test(m.components[0].components[0].custom_id)), '通知只附撤銷按鈕');
  let ledger = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
  assert.equal(ledger.entries.length, 2);
  const e = ledger.entries.find(x => x.id === good.id);
  assert.equal(e.reviewed, false, '自動採納不冒充人工審過');
  assert.equal(e.autoAdopted, true);
  assert.equal(e.sentAt, undefined, '佇列欄位不進紀錄');
  assert.equal(ledger.watch.iran_gulf.text, '調停方下一輪會談是否舉行');
  assert.equal(require('../src/warning_board').buildWarningBoard({ now, ledger, history: { snapshots: [] } }).theaters.find(t => t.id === 'iran_gulf').indicators.find(i => i.id === 'ir_us_strikes').status, 'TRIGGERED', '自動採納的紀錄計入燈號');
  await P.dispatchProposals(client, 'admin', { base, ledgerFile, now });
  assert.equal(sent.length, 3, '不重複採納或通知');
  assert.match(P.resolveProposal(good.id, true, { base, ledgerFile, now }), /處理過/);
  assert.match(P.revokeProposal('no-one', { base, ledgerFile, now }), /已撤銷/);
  assert.match(P.revokeProposal('no-one', { base, ledgerFile, now }), /撤銷過/);
  P.revokeProposal('watch-iran-20261105', { base, ledgerFile, now });
  ledger = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
  assert.deepEqual(ledger.entries.map(x => x.id), [good.id], '撤銷移除紀錄');
  assert.equal(ledger.watch.iran_gulf, undefined);
  assert.match(P.revokeProposal('nope', { base, ledgerFile, now }), /還沒同步/);
  // 通知失敗也照樣採納
  pend('ir-late-20261105', { ...good, id: 'ir-late-20261105' });
  const r2 = await P.dispatchProposals({ users: { fetch: async () => { throw new Error('offline'); } } }, 'admin', { base, ledgerFile, now });
  assert.deepEqual(r2, { adopted: 1, invalid: 0, notified: 0 });
  // 舊的人工採納流程仍可用
  pend('ir-manual-20261105', { ...good, id: 'ir-manual-20261105' });
  assert.match(P.resolveProposal('ir-manual-20261105', true, { base, ledgerFile, now }), /已採納/);
  assert.equal(JSON.parse(fs.readFileSync(ledgerFile, 'utf8')).entries.find(x => x.id === 'ir-manual-20261105').reviewed, true);
});

test('稽核中度修正：北韓巡弋飛彈不算彈道飛彈、GDELT 最久沒成功的先查', async () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const R = require('../src/collectors/regional');
  const missile = R.TYPES.find(t => t.type === 'DPRK_MISSILE').test;
  assert.equal(missile('North Korea fires cruise missiles off west coast'), false);
  assert.equal(missile('北韓試射巡弋飛彈'), false);
  assert.equal(missile('North Korea launches ballistic missile toward sea'), true);
  assert.equal(missile('北韓發射彈道飛彈'), true);
  const G = require('../src/collectors/gdelt');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gd-')), 'g.json');
  fs.writeFileSync(file, JSON.stringify({ series: {}, theaters: { taiwan_strait: { lastSuccess: '2026-11-05T00:00:00Z' } } }));
  const asked = [];
  await G.refreshGdelt({ force: true, file, spacingMs: 0, retryWaitMs: 0, theaters: ['taiwan_strait', 'south_china_sea'], fetchImpl: async u => { asked.push(u); return { ok: false, status: 500, text: async () => '' }; } });
  assert.match(decodeURIComponent(asked[0]), /South China Sea/i, '從沒成功過的戰區先查');
});

test('燈號升級評分：連續上升合併、規則改版不算、滿 14 天才待判定、短暫要標出', () => {
  const S = require('../src/level_scoring');
  const now = Date.parse('2026-11-05T00:00:00Z');
  const snap = (at, level, ruleVersion = 'v5') => ({ theater: 'x', at, level, ruleVersion });
  const history = { snapshots: [
    snap('2026-10-01T00:00:00Z', 1), snap('2026-10-02T00:00:00Z', 2), snap('2026-10-03T00:00:00Z', 3), snap('2026-10-03T12:00:00Z', 1),
    snap('2026-10-10T00:00:00Z', 1), snap('2026-10-11T00:00:00Z', 2, 'v6'),
    snap('2026-10-30T00:00:00Z', 2, 'v6'), snap('2026-11-01T00:00:00Z', 3, 'v6')
  ] };
  const list = S.episodes(history, now);
  assert.equal(list.length, 2, '72 小時內合併、規則改版不算');
  const [recent, old] = list;
  assert.equal(old.from, 1); assert.equal(old.to, 3);
  assert.equal(old.heldHours, 12, '從達到第 3 級算起');
  assert.equal(old.blip, true, '半天就降回');
  assert.equal(old.mature, true);
  assert.equal(recent.mature, false);
  assert.equal(recent.ended, false);
  assert.deepEqual(S.unlabeled(history, new Map(), now).map(e => e.id), [old.id]);
  const label = { episodeId: old.id, outcome: 'FALSE_ALARM', summary: '升級後兩週內沒有實質軍事升高，僅有例行報導。', labeledAt: '2026-11-04T00:00:00Z', sources: [{ url: 'https://example.com/a', publisher: '通訊社', sourceClass: 'INDEPENDENT_MEDIA' }] };
  assert.deepEqual(S.checkOutcome(label, new Set([old.id]), now), []);
  assert.ok(S.checkOutcome({ ...label, episodeId: 'nope' }, new Set([old.id]), now).length);
  assert.ok(S.checkOutcome({ ...label, sources: [] }, null, now).length, '沒有外部來源不合格');
  assert.ok(S.checkOutcome({ ...label, outcome: 'MAYBE' }, null, now).length);
  const card = S.scorecard(history, new Map([[old.id, label]]), now);
  assert.deepEqual(card.byTheater, [{ theater: 'x', total: 2, blips: 1, confirmed: 0, falseAlarm: 1, inconclusive: 0, waiting: 1 }]);
  const html = require('./site_accuracy').scoreSection(card, { esc: s => s, names: {}, tpe: () => 't', link: (u, t) => t });
  assert.match(html, /未經人工核可/);
  assert.doesNotMatch(html, /\d+%/, '樣本少不算比率');
});

test('稽核低嚴重度修正：台灣周邊範圍統一、USNI 7th Fleet、安理會討論烏克蘭不重複算歐洲、海事局清單修剪', () => {
  const { TAIWAN_AREA } = require('../src/collectors/taiwan_area');
  assert.ok(TAIWAN_AREA.north < 28, '不含溫州、台州外海');
  assert.ok(TAIWAN_AREA.south <= 20.4, '含巴丹群島');
  const { REGIONS } = require('../src/collectors/usni_fleet');
  assert.ok(REGIONS.WESTPAC.re.test('transiting the Pacific Ocean in U.S. 7th Fleet'));
  const W = require('../src/warning_board');
  assert.match(W.THEATERS.taiwan_strait.indicators.find(i => i.id === 'tw_carriers').name, new RegExp(`${REGIONS.WESTPAC.threshold} 艘以上`));
  const D = require('../src/collectors/diplomacy');
  const hits = D.classify('Latvia requests UN Security Council emergency meeting after Russian attack in Ukraine').map(c => c.theater);
  assert.ok(hits.includes('ukraine_front'));
  assert.ok(!hits.includes('europe_security'));
});

test('月報大事記涵蓋整個月，不只月底', () => {
  const { spreadEvents } = require('../src/monthly');
  const events = [];
  for (let d = 31; d >= 1; d--) for (let i = 0; i < 6; i++) events.push({ at: `2026-10-${String(d).padStart(2, '0')}T0${i}:00:00+08:00`, title: `${d}-${i}` });
  const picked = spreadEvents(events);
  assert.equal(picked.length, 40);
  assert.equal(new Set(picked.map(e => e.at.slice(0, 10))).size, 31, '每天都有');
  assert.equal(spreadEvents(events.slice(0, 5)).length, 5, '不足 40 筆就全收');
  assert.ok(Date.parse(picked[0].at) > Date.parse(picked.at(-1).at), '新到舊');
});

test('第二次稽核修正：否定句與非彈道武器不算事件、足球名單不算動員、燈號下降時主要指標缺資料不顯示下降', () => {
  const R = require('../src/collectors/regional');
  const type = t => R.classify(t)?.type;
  assert.equal(type('美官員密會葉門胡塞組織 承諾不攻擊美艦與商船'), undefined);
  assert.equal(type('討論牆 | 胡塞攻擊紅海商船'), undefined);
  assert.equal(type('Houthis agree to halt attacks on ships in Red Sea'), undefined);
  assert.equal(type('Houthis say they targeted two Saudi tankers'), 'HOUTHI');
  assert.equal(type('胡塞攻擊紅海商船'), 'HOUTHI');
  assert.equal(type('North Korea Tests Advanced Air-Defense Missile System'), undefined);
  assert.equal(type('朝鮮試射AI制導魚雷武器系統'), undefined);
  assert.equal(type('韓國試射自製高超音速武器 距北韓試射僅5天'), undefined);
  assert.equal(type('North Korea test-fired an intermediate-range missile'), 'DPRK_MISSILE');
  assert.equal(type('北韓試射彈道飛彈'), 'DPRK_MISSILE');
  assert.equal(type('North Korea fires ballistic missile and tests air-defense system'), 'DPRK_MISSILE');
  const M = require('../src/collectors/mobilization');
  assert.ok(!M.classify('Albania announce squad for Finland and Belarus, with first call-up for Ismaili')?.length);
});

test('GDELT：還沒結束的 UTC 日不存也不用，時間不會跑到未來', async () => {
  const gd = require('../src/collectors/gdelt');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gd-')), 'gdelt.json');
  const now = Date.parse('2026-11-07T02:00:00Z');
  const data = [{ date: '20261106T000000Z', value: 0.2 }, { date: '20261107T000000Z', value: 0.9 }];
  fs.writeFileSync(file, JSON.stringify({ series: { taiwan_strait: { '2026-11-07': 0.5 }, south_china_sea: { '2026-11-07': 0.5 } } }));
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ timeline: [{ data }] }) });
  const c = await gd.refreshGdelt({ force: true, file, fetchImpl, now, spacingMs: 0, retryWaitMs: 0, theaters: ['taiwan_strait'] });
  assert.deepEqual(c.series.taiwan_strait, { '2026-11-06': 0.2 });
  assert.deepEqual(c.series.south_china_sea, {}, '失敗或沒查到的戰區也清掉');
  const series = {}; for (let i = 1; i <= 20; i++) series[new Date(now - i * 86400_000).toISOString().slice(0, 10)] = 0.1;
  const r = gd.assessGdelt({ lastSuccess: new Date(now).toISOString(), series: { taiwan_strait: { ...series, '2026-11-07': 5 } } }, 'taiwan_strait', now);
  assert.equal(r.status, 'CLEAR', '當天半途的值不參與判定');
  assert.ok(Date.parse(r.observedAt) < now, '時間不在未來');
});

test('趨勢指標用通報實際時間', () => {
  const { assessTrend, mndSeries } = require('../src/trend');
  const history = Array.from({ length: 25 }, (_, i) => ({ url: 'u', observation: { periodEnd: new Date(Date.parse('2026-11-07T06:00:00+08:00') - i * 86400_000).toISOString(), aircraft: { value: 5 } } }));
  const r = assessTrend(mndSeries(history, 'aircraft'), { label: 'x', unit: '架', now: Date.parse('2026-11-07T02:00:00Z') });
  assert.equal(r.observedAt, new Date(Date.parse('2026-11-07T06:00:00+08:00')).toISOString());
});

test('USNI：分類 feed 停更時改用較新的 feed，全站 feed 夾雜的新聞不算週報', async () => {
  const U = require('../src/collectors/usni_fleet');
  const item = (title, date, slug, body) => `<item><title>${title}</title><link>https://news.usni.org/${slug}</link><pubDate>${date}</pubDate><content:encoded><![CDATA[${body}]]></content:encoded></item>`;
  const body = '<h2>In the Philippine Sea</h2><p>USS George Washington (CVN-73)</p>';
  const old = `<rss>${item('USNI News Fleet and Marine Tracker: Oct. 13, 2026', 'Tue, 13 Oct 2026 19:11:00 +0000', 'old', body)}</rss>`;
  const news = item('Theodore Roosevelt Carrier Strike Group Pulls Into Singapore', 'Fri, 06 Nov 2026 19:10:38 +0000', 'news', body);
  const fresh = `<rss>${news}${item('USNI News Fleet and Marine Tracker: Nov. 2, 2026', 'Mon, 02 Nov 2026 19:00:00 +0000', 'new', body)}</rss>`;
  assert.equal(U.parseFeed(fresh).url, 'https://news.usni.org/new', '不把一般新聞當週報');
  const now = Date.parse('2026-11-07T12:00:00Z');
  const run = async pick => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'usni-')), 'u.json');
    const asked = [];
    const c = await U.refreshUsniFleet({ force: true, file, now, fetchImpl: async u => { asked.push(u); return pick(u, asked.length); } });
    return { c, asked };
  };
  const ok = xml => ({ ok: true, status: 200, text: async () => xml });
  let r = await run(() => ok(fresh));
  assert.equal(r.asked.length, 1, '第一個 feed 夠新就停');
  assert.equal(r.c.latest.url, 'https://news.usni.org/new');
  r = await run((u, n) => (n === 1 ? { ok: false, status: 403, text: async () => '' } : n === 2 ? ok(old) : ok(fresh)));
  assert.equal(r.c.status, 'ONLINE');
  assert.equal(r.c.latest.url, 'https://news.usni.org/new', '取三個 feed 裡最新的');
  r = await run(() => ok(old));
  assert.equal(r.asked.length, 3, '都太舊才全部查完');
  assert.equal(r.c.latest.url, 'https://news.usni.org/old');
  r = await run(() => ({ ok: false, status: 403, text: async () => '' }));
  assert.equal(r.c.status, 'OFFLINE');
});

test('GDELT：當天已更新的戰區不重查，連續 3 個被限速才停止這一輪', async () => {
  const G = require('../src/collectors/gdelt');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gd-')), 'gdelt.json');
  const now = Date.parse('2026-11-07T12:00:00Z');
  fs.writeFileSync(file, JSON.stringify({ lastSuccess: '2026-11-07T04:00:00Z', series: { taiwan_strait: { '2026-11-06': 1 } }, theaters: { taiwan_strait: { status: 'ONLINE', lastSuccess: '2026-11-07T04:00:00Z' } } }));
  const asked = [];
  const fetchImpl = async u => { asked.push(u); return { ok: false, status: 429, text: async () => '' }; };
  const c = await G.refreshGdelt({ force: true, file, now, fetchImpl, spacingMs: 0, retryWaitMs: 0, theaters: ['taiwan_strait', 'korea_peninsula', 'south_china_sea', 'iran_gulf', 'ukraine_front'] });
  assert.equal(asked.length, 6, '台海略過；3 個戰區各試兩次後停止，第 4 個不查');
  assert.equal(c.status, 'PARTIAL');
  assert.equal(c.lastSuccess, '2026-11-07T04:00:00Z', '沒有真的抓到新資料就不更新成功時間');
  assert.match(c.error, /下一輪/);
});

test('GDELT 缺日（2026-12-22）：回應漏掉的日子隔 8 小時再查補齊，近期跨戰區相同值不刪', async () => {
  const G = require('../src/collectors/gdelt');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gd-')), 'gdelt.json');
  const day = (now, i) => new Date(now - i * 86400_000).toISOString().slice(0, 10);
  const resp = (now, skip) => { const data = []; for (let i = 44; i >= 1; i--) { const k = day(now, i); if (!skip.includes(k)) data.push({ date: `${k.replace(/-/g, '')}T000000Z`, value: i === 5 ? 0 : 0.03 + i / 1000 }); } return { ok: true, status: 200, text: async () => JSON.stringify({ timeline: [{ data }] }) }; };
  const t0 = Date.parse('2026-12-20T04:00:00Z');
  const gap = day(t0, 3);
  fs.writeFileSync(file, JSON.stringify({ series: { south_china_sea: { [day(t0, 2)]: 0.032 } }, theaters: {} }));
  let asked = 0;
  let c = await G.refreshGdelt({ force: true, file, now: t0, spacingMs: 0, retryWaitMs: 0, theaters: ['taiwan_strait'], fetchImpl: async () => { asked++; return resp(t0, [gap]); } });
  assert.equal(c.series.taiwan_strait[gap], undefined);
  assert.deepEqual(c.theaters.taiwan_strait.missing, [gap], '回應給 0 的日子不算漏掉');
  assert.equal(c.series.taiwan_strait[day(t0, 2)], 0.032, '近期和南海相同的值不刪');
  c = await G.refreshGdelt({ force: true, file, now: t0 + 2 * 3600_000, spacingMs: 0, retryWaitMs: 0, theaters: ['taiwan_strait'], fetchImpl: async () => { asked++; return resp(t0, []); } });
  assert.equal(asked, 1, '8 小時內不重查');
  c = await G.refreshGdelt({ force: true, file, now: t0 + 9 * 3600_000, spacingMs: 0, retryWaitMs: 0, theaters: ['taiwan_strait'], fetchImpl: async () => { asked++; return resp(t0, []); } });
  assert.equal(asked, 2, '有缺日、超過 8 小時再查一次');
  assert.ok(c.series.taiwan_strait[gap] > 0, '第二次回應補齊');
  assert.deepEqual(c.theaters.taiwan_strait.missing, []);
  await G.refreshGdelt({ force: true, file, now: t0 + 18 * 3600_000, spacingMs: 0, retryWaitMs: 0, theaters: ['taiwan_strait'], fetchImpl: async () => { asked++; return resp(t0, []); } });
  assert.equal(asked, 2, '補齊後同一天不再查');
});

test('第三份稽核：緊急狀態政治發言、加薩民防局、球隊徵召不算動員；第三國使用北韓飛彈與跨日舊稿不算發射', () => {
  const M = require('../src/collectors/mobilization');
  assert.equal(M.classify('Eisenkot says Israel is in a state of emergency as he forms new party'), null);
  assert.equal(M.classify('Israeli fire kills four in Gaza, including child: civil defense'), null);
  assert.equal(M.classify('Klopp Recalls Fullkrug, Teen Sensation Mohya Earns Maiden Germany Call-Up'), null);
  assert.equal(M.classify('Israel declares state of emergency in north after rocket barrage')?.type, 'EMERGENCY');
  assert.equal(M.classify('Russia holds nationwide civil defense drills')?.type, 'CIVDEF');
  const R = require('../src/collectors/regional');
  const missile = R.TYPES.find(t => t.type === 'DPRK_MISSILE').test;
  assert.equal(missile('Russia fires North Korean KN-23 missiles at Ukraine'), false);
  assert.equal(missile('North Korean ballistic missiles fired against Ukraine, power infrastructure targeted'), false);
  assert.equal(missile('North Korea fires ballistic missile into East Sea'), true);
  const item = (title, publishedAt, publisher) => ({ title, publishedAt, publisher, url: `https://x/${publisher}/${publishedAt}` });
  const t = '韓稱朝鮮今早發射導彈射程逾900公里';
  const ev = R.buildEvents([item(t, '2026-11-04T00:00:00Z', 'TDM'), item(t, '2026-11-07T00:00:00Z', 'TDM'), item('North Korea fires ballistic missile into East Sea', '2026-11-07T01:00:00Z', 'Yonhap')], Date.parse('2026-11-08T00:00:00Z'));
  const nov7 = ev.find(e => e.date === '2026-11-07');
  assert.deepEqual(nov7.publishers, ['Yonhap'], '舊稿重新出現不湊數');
});

test('第三份稽核：外資絕對門檻要低於近期第 5 百分位、市場跨日變動不當單日異常、GDELT 跨戰區相同值清除', async () => {
  const T = require('../src/collectors/twse_flows');
  const days = {}; const now = Date.parse('2026-11-10T08:00:00Z');
  for (let i = 0; i < 61; i++) { const d = new Date(Date.parse('2026-08-01T00:00:00Z') + i * 86400_000); days[d.toISOString().slice(0, 10).replace(/-/g, '')] = { foreignNet: i % 7 === 0 ? -110e9 : i % 3 === 0 ? -80e9 : 10e9 }; }
  days['20261109'] = { foreignNet: -90e9 };
  const r = T.assessTwseFlows({ lastSuccess: new Date(now).toISOString(), days }, now);
  assert.equal(r.status, 'CLEAR', '近期常見的 −900 億不算異常');
  const M = require('../src/collectors/markets');
  const pts = []; for (let i = 0; i < 40; i++) pts.push({ t: new Date(Date.parse('2026-09-01T00:00:00Z') + i * 86400_000).toISOString(), c: 100 + (i % 2) * 0.1 });
  pts.push({ t: '2026-11-06T20:00:00Z', c: 100 }, { t: '2026-11-10T03:00:00Z', c: 93.6 });
  const q = M.analyze ? M.analyze({ sym: 'BZ=F', name: '布蘭特', dir: 1, pct: 3 }, pts) : null;
  if (q) { assert.equal(q.gap, 1, '11/6 到 11/10 中間缺 11/9'); assert.equal(q.status, 'NORMAL'); }
  const G = require('../src/collectors/gdelt');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gd-')), 'g.json');
  fs.writeFileSync(file, JSON.stringify({ series: { korea_peninsula: { '2026-11-04': 0.045, '2026-11-05': 0.1 }, ukraine_front: { '2026-11-04': 0.045, '2026-11-05': 0.2 } }, theaters: {} }));
  const c = await G.refreshGdelt({ force: true, file, now, spacingMs: 0, retryWaitMs: 0, theaters: ['taiwan_strait'], fetchImpl: async () => ({ ok: false, status: 500, text: async () => '' }) });
  assert.equal(c.series.korea_peninsula['2026-11-04'], undefined);
  assert.equal(c.series.ukraine_front['2026-11-04'], undefined);
  assert.equal(c.series.ukraine_front['2026-11-05'], 0.2, '不同值保留');
});
test('外交指標：斷交幾年的回顧不算外交變化；會談擱置、難以舉行、會談後譴責、一中原則喊話不算降溫', () => {
  const D = require('../src/collectors/diplomacy');
  for (const t of ['斷交台灣3年！中國曾喊買7200噸白蝦 宏國爆「交易血淚」：價格更低', '安華稱台灣屬中國 台馬會談擱置', '中國強勢對應高市“台灣有事”發言一周年 APEC日中首腦難以舉行會談', "Taiwan condemns China's statements after talks with Gabon", 'Follow one-China principle for APEC summit, China tells Taiwan']) assert.deepEqual(D.classify(t), [], t);
  assert.deepEqual(D.classify('Honduras severs ties with Taiwan, establishes relations with China'), [{ type: 'DIPLO', theater: 'taiwan_strait' }]);
  assert.deepEqual(D.classify('Moscow to host CSTO Collective Security Council session on 11 November'), []);
  assert.deepEqual(D.classify('美中元首通話 談及台灣問題'), [{ type: 'DEESC', theater: 'taiwan_strait' }]);
});
test('稽核誤判：戒嚴比喻、政治限電口水、歡迎譴責胡塞、呼籲聯合國都不算；同媒體 www 不重複計算', () => {
  const M = require('../src/collectors/mobilization'), C = require('../src/collectors/taiwan_civil'), R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), { parseRss } = require('../src/collectors/pla_joint');
  const mob = t => (M.classify(t) || {}).type || M.classify(t);
  assert.ok(!mob('謝和弦寫歌嗆爆羅大佑！狠酸「搬去中國住」：失去童年的教父像活在戒嚴'));
  assert.ok(!mob("Yoon Suk Yeol martial law trial: prosecutors seek death sentence"));
  assert.ok(mob('Russia declares martial law in occupied regions'));
  assert.equal(C.classify('亂修空污法！台電、台泥都中彈 藍白逼2028年「全民限電」'), null);
  assert.equal(C.classify('台電電廠跳機 全台多地分區停電 逾10萬戶受影響'), 'POWER');
  const houthi = R.TYPES ? R.TYPES.find(x => x.type === 'HOUTHI') : null;
  if (houthi) {
    assert.equal(houthi.test("Ministry of Transport Welcomes IMO's Condemnation of Houthi Attacks on Commercial Ships"), false);
    assert.equal(houthi.test('Houthis attack tanker in Red Sea with drones'), true);
  }
  assert.deepEqual(D.classify("Iran calls on UN, IAEA to condemn US' $20M offer for nuclear programme information"), []);
  assert.deepEqual(D.classify('UN Security Council votes on Iran sanctions snapback resolution'), [{ type: 'UN', theater: 'iran_gulf' }]);
  const rss = '<rss><channel><item><title>Houthi news - www.sabanew.net</title><link>https://x/1</link><pubDate>Tue, 10 Nov 2026 10:00:00 GMT</pubDate><source url="https://www.sabanew.net">www.sabanew.net</source></item></channel></rss>';
  const [it] = parseRss(rss);
  assert.equal(it.publisher, 'sabanew.net');
  assert.equal(it.title, 'Houthi news');
});
test('外交指標：國家安全會議不算聯合國安理會；第三地聯合國議題不算烏俄戰區', () => {
  const D = require('../src/collectors/diplomacy');
  for (const t of ['Russia defends vote against UN resolution on Sahara before UNGA', 'UN General Assembly Holds Special Meeting on Russian Veto over Western Sahara, Resumes Debate Wednesday', "Russia's Security Council meeting held in Moscow", 'Aida Balayeva addresses CIS Security Council secretaries meeting in Moscow']) assert.ok(!D.classify(t).some(x => x.theater === 'ukraine_front'), t);
  assert.deepEqual(D.classify("Bring Khamenei's Message, Iran's Supreme National Security Council Secretary Meets President Putin").filter(x => x.type === 'UN'), []);
  assert.ok(D.classify('UN Security Council meets on Russian strikes in Ukraine').some(x => x.type === 'UN' && x.theater === 'ukraine_front'));
  assert.ok(D.classify('IAEA board report on Zaporizhzhia plant after Russian shelling').some(x => x.type === 'UN' && x.theater === 'ukraine_front'));
});
test('稽核誤判：入口網站轉載同一篇稿不算第二家媒體；包圍台灣、第三國會談、會談免談不算台海降溫', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy');
  const at = '2026-11-11T09:07:00Z', now = Date.parse('2026-11-12T00:00:00Z');
  const tvbs = { title: '體驗「被水砲打」滋味！ CNN前進黃岩島 被陸海警船一路趕', url: 'https://x/1', publishedAt: at, publisher: 'TVBS新聞網' };
  const line = { title: '體驗「被水砲打」滋味！ CNN前進黃岩島 被陸海警船一路趕 | TVBS', url: 'https://x/2', publishedAt: at, publisher: 'LINE TODAY' };
  const other = { title: '中國海警在黃岩島對菲律賓公務船發射水砲', url: 'https://x/3', publishedAt: at, publisher: '中央社' };
  const ev = items => R.buildEvents(items, now).find(e => e.type === 'SCS_CLASH');
  assert.equal(ev([tvbs, line]).confirmed, false);
  assert.equal(ev([tvbs, other]).confirmed, true);
  assert.equal(ev([line, other]).confirmed, true);
  const tw = t => D.classify(t).some(x => x.type === 'DEESC' && x.theater === 'taiwan_strait');
  assert.ok(!tw('China surrounds Taiwan with 100 ships before Trump-Xi summit'));
  assert.ok(!tw('China Simulates Attacks on Taiwan Before Xi-Trump Talks, Official Says'));
  assert.ok(!tw('外交冰封5年後首度直接會談！立陶宛重新與中國對話，「台灣代表處」能否保留？'));
  assert.ok(!tw('高市早苗遭中國冷落？呂禮詩：不撤台灣有事說 會談免談'));
  assert.ok(tw('Trump and Xi hold summit in Beijing, discuss Taiwan'));
  assert.ok(tw('兩岸恢復對話 台灣與中國代表在澳門會談'));
});
test('稽核誤判：學者籲批准軍售不算軍售；出席 APEC 峰會不算兩岸會談；美以磋商、撤換談判代表、否認會談不算美伊降溫', () => {
  const D = require('../src/collectors/diplomacy');
  const has = (t, type, theater) => D.classify(t).some(x => x.type === type && x.theater === theater);
  assert.ok(!has('川習會前美學者籲先批准小規模對台軍售| 政治', 'ARMS', 'taiwan_strait'));
  assert.ok(has('美國國務院批准對台軍售 總額3.3億美元', 'ARMS', 'taiwan_strait'));
  assert.ok(has('美宣布批准對台軍售 中方敦促美方立即撤銷', 'ARMS', 'taiwan_strait'));
  for (const t of ["Taiwan is taking part in APEC China summit on an 'equal basis', president says", "Taiwan sends Acer's Stan Shih to represent it at APEC summit in China", 'Malaysia moves to calm Taiwan chip investors after China remarks freeze talks']) assert.ok(!has(t, 'DEESC', 'taiwan_strait'), t);
  assert.ok(has('川普、習近平、普丁首度三方會談！19日深圳APEC登場 台灣該看3件事', 'DEESC', 'taiwan_strait'));
  assert.ok(has('兩岸恢復對話 台灣與中國代表在澳門會談', 'DEESC', 'taiwan_strait'));
  assert.ok(has('Taiwan envoy meets China officials on sidelines of APEC summit', 'DEESC', 'taiwan_strait'));
  for (const t of ['Israel’s Mossad chief Roman Gofman reportedly in Washington for Iran talks', 'Trump pulls Vance from Iran talks, orders him to target crime, corruption in Democratic cities', 'Trump removes Vance from Iran talks as U.S. launches strikes on IRGC bases', 'Trump Orders Vance Away From Iran Talks as Mossad Chief Roman Gofman Meets Officials: 11 outlets compared', 'Iran accuses US of ‘manufacturing fake news about imaginary talks’']) assert.ok(!has(t, 'DEESC', 'iran_gulf'), t);
  assert.ok(has('Oil Prices Ease as Mediators Propose US-Iran Ceasefire', 'DEESC', 'iran_gulf'));
  assert.ok(has('JD Vance takes lead on Iran talks, considers direct meeting with Iranian official', 'DEESC', 'iran_gulf'));
});
test('稽核誤判：車禍後醫療動員不算後備動員；「烏克蘭不在議程」不算烏俄降溫；峰會前訪俄不算美朝降溫', () => {
  const M = require('../src/collectors/mobilization'), D = require('../src/collectors/diplomacy');
  assert.equal(M.classify("Iran's VP orders medical mobilization after bus accident kills 12"), null);
  const r = M.classify('Iran orders mobilization of reservists amid US strikes');
  assert.ok(r && r.type === 'RESERVE' && r.theater === 'iran_gulf');
  const has = (t, theater) => D.classify(t).some(x => x.type === 'DEESC' && x.theater === theater);
  assert.ok(!has('Trump to meet Xi, Putin in China for nuclear arms talks; Ukraine off agenda', 'ukraine_front'));
  assert.ok(has('Trump and Putin hold phone call on Ukraine ceasefire', 'ukraine_front'));
  assert.ok(!has("Kim Jong-un's top aide visits Russia ahead of US-China-Russia summit", 'korea_peninsula'));
  assert.ok(has('Trump to meet Kim Jong Un ahead of APEC summit', 'korea_peninsula'));
});
test('作廢紀錄：確認是誤判的指標，當時的高等級紀錄不延續暫緩；其他紀錄照常暫緩', () => {
  const W = require('../src/warning_board');
  const v = W.VOIDED_SNAPSHOTS.find(x => x.indicator === 'ir_reserve');
  assert.ok(v && v.commit && v.reason, '每筆作廢都要寫提交與原因');
  const now = Date.parse('2026-11-16T13:00:00Z');
  const snap = (at, rawLevel, ind) => ({ at, theater: 'iran_gulf', rawLevel, level: rawLevel, ruleVersion: W.RULE_VERSION, ind });
  const level = history => W.applyHistory('iran_gulf', { level: 2 }, { snapshots: history }, now);
  const bad = level([snap('2026-11-15T20:31:00Z', 3, ['ir_us_strikes', 'ir_reserve'])]);
  const good = level([snap('2026-11-15T20:31:00Z', 3, ['ir_us_strikes', 'ir_gulf_retaliation'])]);
  assert.ok(good.level >= 3, '沒被作廢的第 3 級紀錄仍然暫緩');
  assert.ok(bad.level < 3, '誤判造成的第 3 級紀錄不再暫緩');
});
test('稽核誤判：美中俄三方會談談伊朗不算美伊降溫；「關注朝鮮高層在會談前訪俄」不算南北韓降溫；「加碼制裁」「會談言之過早」「警告是陷阱」不算歐洲降溫；「推動／預期制裁」不算新制裁', () => {
  const D = require('../src/collectors/diplomacy');
  const has = (t, type, theater) => D.classify(t).some(x => x.type === type && x.theater === theater);
  for (const t of ['國際要聞：川普、習近平及普丁11/19歷史性三方會談，伊朗戰事與核裁軍成焦點', '中美俄元首19日深圳會談 聚焦核裁軍與伊朗戰事', 'Trump heads to Asia for high-stakes Xi talks as Iran tensions escalate', 'Trump, Putin, Xi to Discuss Iran War at Unprecedented Trilateral Summit in China', 'Donald Trump to Raise the Iran War at Trilateral Summit With Xi Jinping and Vladimir Putin in Shenzhen']) assert.ok(!has(t, 'DEESC', 'iran_gulf'), t);
  assert.ok(has('Oil Prices Rise 2% as US and Iran Extend Talks into Next Week', 'DEESC', 'iran_gulf'));
  assert.ok(has('Putin offers to mediate US-Iran ceasefire talks', 'DEESC', 'iran_gulf'));
  for (const t of ['韓統一部：關注朝鮮高層在美中俄會談前訪俄動向', 'South Korea monitoring senior North Korean official’s visit to Russia ahead of US-China-Russia summit']) assert.ok(!has(t, 'DEESC', 'korea_peninsula'), t);
  assert.ok(has('Trump suggests he will meet Kim Jong-un at Asia summit', 'DEESC', 'korea_peninsula'));
  assert.ok(has('南北韓在板門店舉行高層會談', 'DEESC', 'korea_peninsula'));
  for (const t of ['THIS WEEK: EU piles on more Russia sanctions, a crunch UK-EU summit, and budget wrangles', "Holding talks with Russia on Europe's security now would be premature, EU ministers say", '立陶宛警告歐洲國家 停火前與俄談安全架構是陷阱']) assert.ok(!has(t, 'DEESC', 'europe_security'), t);
  assert.ok(has('Europe will join peace talks between Ukraine and Russia in the E5 + EU format: details', 'DEESC', 'europe_security'));
  for (const t of ['France pushes for EU sanctions on Iran over supermarket cyberattack', 'France seeks new EU sanctions on Iran over IRGC cyberattacks targeting supermarket refrigerators', 'France Expects EU Sanctions on Iran in December Over Fridge Hack']) assert.ok(!has(t, 'SANCTION', 'iran_gulf') && !has(t, 'SANCTION', 'europe_security'), t);
  assert.ok(has("EU imposes fresh sanctions on Russia's banks, oil sector and business elite", 'SANCTION', 'europe_security'));
  assert.ok(has('US Treasury imposes new sanctions on Iran oil network', 'SANCTION', 'iran_gulf'));
});
test('稽核誤判 11/26：昔日斷交背景、協助伊朗與引擎測試、商品行情收儲、排除會談與撤回邀請；真事件仍算', () => {
  const D = require('../src/collectors/diplomacy'), R = require('../src/collectors/regional'), M = require('../src/collectors/mobilization');
  const dt = t => D.classify(t).map(x => x.type), rt = t => R.classify(t)?.type;
  for (const t of ['昔與台灣斷交 索羅門群島傳通知北京「不續簽安全協議」', '曾與台灣斷交轉投中國！索羅門群島傳終止北京安全協議']) assert.ok(!dt(t).includes('DIPLO'), t);
  assert.ok(dt('宏都拉斯宣布與台灣斷交').includes('DIPLO'));
  for (const t of ['Iran rules out talks with US until conditions are met', "Congressmen are asking Trump to rescind Putin's invitation to the G20 summit in Miami"]) assert.ok(!dt(t).includes('DEESC'), t);
  for (const t of ['Report: North Korea helping Iran develop launch systems inside underground missile cities', 'North Korea appears to have tested ICBM engine as Trump sought Kim meeting']) assert.notEqual(rt(t), 'DPRK_MISSILE', t);
  assert.equal(rt('North Korea says it successfully tested new submarine-launched ballistic missile'), 'DPRK_MISSILE');
  for (const t of ['China Stockpiles Soyoil as Domestic Prices Hit Three-Month Low', 'Chinese Refiners Snapping Up Cut-Price Oil to Refill Stockpiles', 'China Added More Crude to its Massive Stockpile in March, But Outlook Shifts: Russell']) assert.equal(M.classify(t), null, t);
  assert.equal(M.classify('China orders stockpiling of grain and expands strategic reserves of oil')?.type, 'STOCKPILE');
  assert.notEqual(rt('Two More Tankers Hit Off Oman, Houthis Threaten Saudi Red Sea Ports'), 'HOUTHI');
  assert.equal(rt('Oil Prices Rebound After Houthis Say They Attacked Saudi Tanker'), 'HOUTHI');
});
test('稽核誤判 11/26：北約東翼「討論牆」轉貼舊稿不算新的領空事件；真事件仍算', () => {
  const N = require('../src/collectors/nato_flank');
  assert.equal(N.classify('討論牆 | 俄飛彈、無人機疑闖波蘭領空 北約：捍衛每一寸領土'), null);
  assert.equal(N.classify('討論牆 | 波蘭部長：俄羅斯無人機一度闖入波蘭領空'), null);
  assert.equal(N.classify('俄飛彈、無人機疑闖波蘭領空 北約：捍衛每一寸領土'), 'AIRSPACE');
  assert.equal(N.classify('NATO scrambles F-18s after aerial target detected near Ukraine-Romania border'), 'RESPONSE');
});
test('稽核誤判 11/27：非法集資「mobilization」、台灣選舉防滲透民防專欄、以軍後備減負與人物報導；真事件仍算', () => {
  const M = require('../src/collectors/mobilization');
  assert.equal(M.classify('China extradites suspect from Russia in illegal mobilization of more than 2 billion USD'), null);
  for (const t of ['林修民 半導體看天下》九合一選舉，防止中國滲透基層民防', '林修民半導體看天下》九合一選舉，防止中國滲透基層民防- 股市爆料同學會']) assert.equal(M.classify(t), null, t);
  for (const t of ['‘I will continue to serve’: Injured Israeli reservists reflect on recovery, loss and duty', 'IDF Chief Zamir Vows to Ease Reservist Burden in 2027', 'Israeli nonprofit helps IDF reservists rebuild their careers', "Zamir tells Gaza border mayors IDF won't compromise on their security, after plans to cut back on superfluous reservists", 'IDF struggling to retain combat officers, address reservist burnout, officer tells MKs']) assert.equal(M.classify(t), null, t);
  assert.equal(M.classify('China announces mobilization of reservists amid Taiwan tensions')?.type, 'RESERVE');
  assert.equal(M.classify('中國多地舉行防空演習 民防警報試鳴')?.type, 'CIVDEF');
  assert.equal(M.classify('Israel calls up 60,000 reservists ahead of expanded operation')?.type, 'RESERVE');
});
test('稽核誤判 11/28：以色列哈雷迪兵役法協商與抗議、哈米尼「呼籲全民動員」發言不算召集後備；真事件仍算', () => {
  const M = require('../src/collectors/mobilization');
  for (const t of ["Israel's Public Broadcasting Corporation: Progress in Eisenkot–United Torah Judaism Talks on Haredi Conscription", 'Israel: Haredi protesters block road to Ben Gurion Airport to oppose military conscription', 'Israeli security forces clash with ultra-Orthodox Jewish men during protest against military conscription', 'Ayatollah Khamenei: “Every Iranian, a Basiji” as Leader Calls for Greater National Mobilization']) assert.equal(M.classify(t), null, t);
  assert.equal(M.classify('Israel calls up 60,000 reservists ahead of expanded operation')?.type, 'RESERVE');
  assert.equal(M.classify('Iran calls up reservists and extends military service amid US strikes')?.type, 'RESERVE');
});

test('深度檢查 11/28：媒體名稱變體只算一家、入口轉載不算、舊稿保留最早時間、跨日重複標題只算第一天', () => {
  const P = require('../src/collectors/publishers');
  assert.deepEqual(P.independentPublishers([{ publisher: 'EnergyNow', title: 'a' }, { publisher: 'EnergyNow.com', title: 'b' }]), ['EnergyNow']);
  assert.equal(P.independentPublishers([{ publisher: 'UDN', title: 'x' }, { publisher: 'udn', title: 'y' }, { publisher: 'Yahoo新聞', title: 'x' }]).length, 1);
  assert.equal(P.independentPublishers([{ publisher: 'AOL.com', title: 'z' }, { publisher: 'AOL.co.uk', title: 'z' }, { publisher: 'AOL.ca', title: 'z' }]).length, 1);
  assert.equal(P.independentPublishers([{ publisher: 'RTHK News', title: 'q' }, { publisher: '香港電台新聞網', title: 'r' }]).length, 1);
  assert.equal(P.independentPublishers([{ publisher: '中央社 CNA', title: 'q' }, { publisher: '自由時報', title: 'r' }]).length, 2);
  const merged = P.mergeItems([{ url: 'u', title: 't', publishedAt: '2026-11-08T00:00:00Z' }, { url: 'u', title: 't', publishedAt: '2026-11-23T00:00:00Z' }]);
  assert.equal(merged.length, 1); assert.equal(merged[0].publishedAt, '2026-11-08T00:00:00Z');
  const day = iso => iso.slice(0, 10);
  assert.deepEqual(P.firstDayOnly([{ title: 'Same', publishedAt: '2026-11-12T00:00:00Z' }, { title: 'same', publishedAt: '2026-11-08T00:00:00Z' }, { title: 'Other', publishedAt: '2026-11-12T00:00:00Z' }], day).map(i => i.publishedAt), ['2026-11-08T00:00:00Z', '2026-11-12T00:00:00Z']);
});

test('深度檢查 11/28：已確認事件用新規則重新檢查；基準最近 6 天重算；後備呼籲只排除空話；破產停飛、市場與保險新聞、小規模停電不算', () => {
  const M = require('../src/collectors/mobilization'), D = require('../src/collectors/diplomacy'), C = require('../src/collectors/taiwan_civil');
  const now = Date.parse('2026-11-28T12:00:00Z');
  const item = (title, publisher) => ({ title, publisher, url: 'https://x/' + publisher, publishedAt: '2026-11-27T10:00:00Z' });
  const cache = { lastSuccess: '2026-11-28T11:00:00Z', lastAttempt: '2026-11-28T11:00:00Z', daily: {}, queryOk: {},
    events: [{ id: 'RESERVE|iran_gulf|2026-11-27', type: 'RESERVE', theater: 'iran_gulf', date: '2026-11-27', confirmed: true, publishers: ['A', 'B'], firstSeen: '2026-11-27T10:00:00Z',
      items: [item('Ayatollah Khamenei: "Every Iranian, a Basiji" as Leader Calls for national mobilization', 'A'), item("Iran's regime expands Basij mobilization as protests spread", 'B')] }] };
  const r = M.assessMobilization(cache, 'iran_gulf', 'RESERVE', now);
  assert.notEqual(r && r.status, 'TRIGGERED', '舊快取裡的誤判事件不再觸發');
  assert.equal(M.classify('Putin calls for mobilization of 300,000 reservists')?.type, 'RESERVE');
  assert.equal(M.classify('China Will Lead Global Oil Stockpiling in 2027: Energy Aspects'), null);
  const merged = D.mergeDaily({ 'RESERVE|middle_east': { '2026-11-26': 7, '2026-11-10': 4 } }, { 'RESERVE|middle_east': { '2026-11-27': 1 } }, now);
  assert.deepEqual(merged['RESERVE|middle_east'], { '2026-11-10': 4, '2026-11-27': 1 }, '最近 6 天以重算結果為準');
  assert.ok(!D.classify('Norse Atlantic files for bankruptcy, halts flights as Iran war drives up fuel costs').some(x => x.type === 'FLIGHTS'));
  assert.ok(D.classify('Airlines suspend flights to Tehran as Iran war escalates').some(x => x.type === 'FLIGHTS'));
  assert.ok(!D.classify('SSE Composite Soars Amid US-Iran Negotiations and Russia-Ukraine Talks').some(x => x.type === 'DEESC'));
  assert.equal(C.classify('士林近3萬戶停電 台電搶修中'), null);
  assert.equal(C.classify('台電電廠跳機 全台多地分區停電 逾10萬戶受影響'), 'POWER');
});

test('深度檢查 11/28：上週比較不用作廢紀錄', () => {
  const W = require('../src/warning_board');
  const now = Date.parse('2026-11-28T12:00:00Z');
  const snap = (at, rawLevel, ind) => ({ at, theater: 'taiwan_strait', rawLevel, level: rawLevel, ruleVersion: W.RULE_VERSION, ind });
  const h = W.applyHistory('taiwan_strait', { level: 3 }, { snapshots: [snap('2026-11-21T11:30:00Z', 3, ['tw_joint_patrol', 'tw_gov_alert']), snap('2026-11-21T00:00:00Z', 1, [])] }, now);
  assert.equal(h.previousLevel, 1);
});

test('深度檢查 11/28：GDELT 基準不計抓取失敗的 0；美國感恩節不算缺的交易日', () => {
  const G = require('../src/collectors/gdelt');
  if (G.assessGdelt) {
    const now = Date.parse('2026-11-28T06:00:00Z'), series = {};
    for (let i = 2; i <= 30; i++) series[new Date(now - i * 86400000).toISOString().slice(0, 10)] = i % 3 === 0 ? 0 : 0.05;
    series['2026-11-27'] = 0.06;
    const r = G.assessGdelt({ lastSuccess: '2026-11-28T05:00:00Z', series: { taiwan_strait: series }, theaters: { taiwan_strait: { status: 'ONLINE', lastSuccess: '2026-11-28T05:00:00Z' } } }, 'taiwan_strait', now);
    if (r && r.baseline) assert.ok(r.baseline.median >= 0.05, '0 不拉低中位數');
  }
  const { analyze } = require('../src/collectors/markets');
  if (analyze) {
    const pts = [];
    for (let i = 0; i < 70; i++) { const d = new Date(Date.parse('2026-08-03T00:00:00Z') + i * 86400000); if (d.getUTCDay() % 6) pts.push({ t: d.toISOString(), c: 80 + (i % 5) * 0.3 }); }
    const trimmed = pts.filter(p => p.t < '2026-11-01');
    trimmed.push({ t: '2026-11-25T00:00:00Z', c: 81 }, { t: '2026-11-27T00:00:00Z', c: 80.5 });
    const q = analyze({ sym: 'BZ=F', name: 'x', dir: 1, pct: 6 }, trimmed);
    assert.equal(q.gap, 0, '感恩節 11/26 不算缺的交易日');
  }
});

test('誤判 11/29：波蘭新到 F-35 戰機不算北約戰機緊急升空', () => {
  const N = require('../src/collectors/nato_flank');
  assert.equal(N.classify('Poland has received two more F-35 fighter jets'), null);
  assert.equal(N.classify('WATCH: Poland just got two more of the most lethal fighter jets ever built. Two F-35As touched down at the 32nd Tactical Air Base'), null);
  assert.equal(N.classify("Nato fighter jets scrambled as drone violates Latvia's airspace") !== null, true);
  assert.equal(N.classify('Romania scrambled F-18 fighter jets due to the threat of Russian drones'), 'RESPONSE');
});

test('誤判 11/30：舊稿「美國大選前」北韓飛彈、伊朗對 IAEA 喊話、「歐洲必須重新武裝」發言', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), M = require('../src/collectors/mobilization');
  // 2024-10 的舊稿在 2026-11-28 被重新標上新時間
  assert.equal(R.classify('North Korea fires long-range missile ahead of US election, signaling advanced capability', '2026-11-28T10:04:32Z'), null);
  assert.equal(R.classify('North Korea fires long-range missile ahead of US election, signaling advanced capability', '2024-10-31T03:00:00Z')?.type, 'DPRK_MISSILE');
  assert.equal(R.classify('North Korea fires ballistic missiles as Pyongyang dismisses Seoul’s diplomacy hopes', '2026-11-27T19:18:55Z')?.type, 'DPRK_MISSILE');
  const ev = R.buildEvents([
    { title: 'North Korea fires ballistic missiles as Pyongyang dismisses Seoul’s diplomacy hopes', url: 'https://a.example/1', publishedAt: '2026-11-28T01:00:00Z', publisher: 'DD News' },
    { title: 'North Korea fires long-range missile ahead of US election, signaling advanced capability', url: 'https://b.example/2', publishedAt: '2026-11-28T10:04:32Z', publisher: 'WSYX' }
  ], Date.parse('2026-11-28T12:00:00Z'));
  assert.equal(ev.filter(e => e.type === 'DPRK_MISSILE' && e.confirmed).length, 0, '只剩 1 家媒體不算確認');
  assert.deepEqual(D.classify('Iran says IAEA cannot demand inspections without condemning US-Israeli attacks'), []);
  assert.deepEqual(D.classify('Iran’s Nuclear Chief Mohammad Eslami Says IAEA Must Condemn US-Israeli Strikes Before Inspections'), []);
  assert.equal(D.classify('IAEA board passes resolution censuring Iran over inspections').some(h => h.type === 'UN'), true);
  assert.equal(M.classify('Europe Must Rearm Without Disarming Democracy, Says Alain Berset'), null);
  assert.equal(M.classify("Germany's Bundestag Approves 2027 Budget With 556 Billion Euros and Record Defense Spending")?.type, 'EUPREP');
});

test('誤判 12/01：伊朗要求／駁斥 IAEA、國防支出經濟分析與軍工營收', () => {
  const D = require('../src/collectors/diplomacy'), M = require('../src/collectors/mobilization');
  const un = t => D.classify(t).some(h => h.type === 'UN');
  assert.equal(un('Iran demands IAEA condemn US and Israeli strikes before inspections'), false);
  assert.equal(un("Iran's supreme leader orders intelligence overhaul as Tehran demands IAEA condemns strikes"), false);
  assert.equal(un('‘We did nothing new’: Iran dismisses IAEA report on uranium enrichment'), false);
  assert.equal(un('IAEA board passes resolution censuring Iran over inspections'), true);
  assert.equal(un('UN Security Council resolution demands ceasefire in Gaza'), true);
  assert.equal(M.classify('EU Defence Spending Yields Modest Economic Gains'), null);
  assert.equal(M.classify('EU defense spending to bring modest growth as US arms makers benefit'), null);
  assert.equal(M.classify('MTU Aero Engines Targets Faster-Than-Market Revenue Growth by 2030 on Aviation Demand and European Defense Spending'), null);
  assert.equal(M.classify("Germany's Bundestag Approves 2027 Budget With 556 Billion Euros and Record Defense Spending")?.type, 'EUPREP');
});
test('誤判 12/02：北約領空把「應擊落」發言與召見大使算成侵犯、歐洲備戰算進烏克蘭戒嚴與經濟研究、後備軍人人物新聞、Hellfire', () => {
  const N = require('../src/collectors/nato_flank'), M = require('../src/collectors/mobilization'), R = require('../src/collectors/regional');
  assert.equal(N.classify('Poland should shoot down Russian objects violating its airspace, Tusk says'), null);
  assert.equal(N.classify('領空若遭威脅有權擊落 美國務卿憂俄烏戰火外溢波蘭'), null);
  assert.equal(N.classify('Poland detected no violation of its airspace during Russia’s attack on Ukraine'), null);
  assert.equal(N.classify('加拿大全球事務部就早前有飛彈進入波蘭領空 召見了俄羅斯大使'), null);
  assert.equal(N.classify('Russian drone violated Polish airspace, army says'), 'AIRSPACE');
  assert.equal(N.classify('Polish fighter jets intercept Russian spy plane 50 km off coast'), 'RESPONSE');
  assert.equal(M.classify('EU Commission Urges Overhaul of Ukraine’s Telethon Before Martial Law Ends'), null);
  assert.equal(M.classify('Europe’s Defence Spending Boom Could Bring More Debt, Limited Growth And Pressure On EU Budgets'), null);
  assert.equal(M.classify('EU defense spending boost benefits US industry, Vienna study warns'), null);
  assert.equal(M.classify('wiiw: Europe’s rearmament offers limited growth but strains public finances'), null);
  assert.equal(M.classify('Fireside Chat with IDF Reservist'), null);
  assert.equal(M.classify('Protesters in Milan rally against screening of film by Israeli army reservists'), null);
  assert.equal(M.classify('Israel Signs Gaza Stabilization Force Deal Amid Morocco’s Mobilization for Mission'), null);
  assert.equal(M.classify('65,000-67,000 In A Month: Russian Army Losing People Faster Than It Can Mobilize'), null);
  assert.equal(M.classify('Israel calls up 60,000 reservists ahead of Gaza offensive')?.type, 'RESERVE');
  assert.equal(M.classify("Germany's Bundestag Approves 2027 Budget With 556 Billion Euros and Record Defense Spending")?.type, 'EUPREP');
  assert.equal(R.classify('North Korea Reveals Su-25K Attack Aircraft Carrying Suspected U.S. Hellfire Lookalike Missiles', '2026-12-01T05:00:00Z'), null);
  assert.equal(R.classify('North Korea fires ballistic missile into East Sea, Seoul says', '2026-12-01T05:00:00Z')?.type, 'DPRK_MISSILE');
});

test('誤判 12/02：台灣國軍研析中國《國防動員法》不算中國修改動員法令', () => {
  const M = require('../src/collectors/mobilization');
  assert.equal(M.classify('搞清楚敵人在想什麼 參謀總長梅家樹要求研析中國「國防動員法」修法'), null);
  assert.equal(M.classify("Taiwan's military responds to revision of China's mobilization law"), null);
  assert.equal(M.classify('中國全國人大常委會表決通過修訂國防動員法')?.type, 'RESERVE');
  assert.equal(M.classify('Russia extends mandatory service under new mobilization law')?.type, 'RESERVE');
});

test('誤判 12/03：羅馬尼亞「屢闖領空盼北約增援」不算新侵犯；聯合國戰爭罪報告、呼籲停止軍援、附條件警告不算以軍空襲', () => {
  const N = require('../src/collectors/nato_flank'), R = require('../src/collectors/regional');
  assert.equal(N.classify('防俄國無人機屢侵領空 羅馬尼亞向北約求援加強反制'), null);
  assert.equal(N.classify('俄無人機屢闖領空 羅馬尼亞盼北約增援'), null);
  assert.equal(N.classify('Russian drone violates Romanian airspace, debris found near Galati'), 'AIRSPACE');
  assert.equal(N.classify('俄無人機闖入羅馬尼亞領空 F-16緊急升空'), 'AIRSPACE');
  const d = '2026-12-02T05:00:00Z';
  assert.equal(R.classify("UN labels Israeli strikes in Lebanon, Hezbollah attacks 'war crimes'", d), null);
  assert.equal(R.classify('Israel committed war crimes, lethal drone strikes in Lebanon, UN investigation says', d), null);
  assert.equal(R.classify('Bernie Sanders Calls to End U.S. Military Aid to Israel Following U.N. Lebanon Report, Gaza Strikes, and West Bank Church Arsons', d), null);
  assert.equal(R.classify('Israel warns Lebanon of strikes if Hezbollah enters any US-Iran war, Lebanese officials say', d), null);
  assert.equal(R.classify('Israeli strikes hit southern Lebanon in new ceasefire violation', d)?.type, 'IL_STRIKE');
  assert.equal(R.classify('以色列再次空襲黎巴嫩', d)?.type, 'IL_STRIKE');
});

test('台電與 Cloudflare Radar 無法判定時說明原因，不顯示「沒有經覆核的觀測」', () => {
  const G = require('../src/collectors/taipower_grid'), R = require('../src/collectors/cloudflare_radar');
  const now = Date.parse('2026-12-02T14:30:00Z');
  const g = G.assessTaipowerGrid({ lastSuccess: '2026-11-27T07:15:02Z', error: 'fetch failed（UND_ERR_CONNECT_TIMEOUT）', latest: { at: '2026-11-27T07:00:00Z' } }, now);
  assert.equal(g.status, 'UNKNOWN'); assert.match(g.summary, /最後成功擷取於 11-27 15:15.*UND_ERR_CONNECT_TIMEOUT/);
  assert.match(R.assessRadar({ status: 'NOT_CONFIGURED' }, 'taiwan_strait', now).summary, /CLOUDFLARE_RADAR_TOKEN/);
});

test('誤判 12/04：烏克蘭領空擊落俄導彈的政策爭論、參謀總長致信北約不算北約領空遭侵犯', () => {
  const N = require('../src/collectors/nato_flank');
  assert.equal(N.classify('俄飛彈闖領空！波蘭參謀總長致信北約警告防空系統嚴重不足'), null);
  assert.equal(N.classify('波蘭提出反擊烏領空俄導彈多數成員國態度謹慎- 國際'), null);
  assert.equal(N.classify('俄羅斯警告波蘭勿在烏領空擊落俄導彈 否則將採回應措施'), null);
  assert.equal(N.classify('Poland proposes shooting down Russian missiles over Ukraine'), null);
  assert.equal(N.classify('俄羅斯飛彈闖入波蘭領空 波蘭戰機緊急升空'), 'AIRSPACE');
  assert.equal(N.classify('Russian drone violates Polish airspace, debris found near Lublin'), 'AIRSPACE');
});

test('誤判 12/04：要求、討論、打算祭出制裁不算新制裁', () => {
  const D = require('../src/collectors/diplomacy');
  const sanc = t => D.classify(t).some(x => x.type === 'SANCTION');
  for (const t of ['Zelenskyy demands that the US tighten sanctions against Russia', 'Zelensky wants US interceptors in Ukraine, sanctions against Russia',
    'Zelenskyy called on partners to impose sanctions against Russia, following Canada\'s example', 'Allies Eye New Sanctions on Russian Fuel Imports and Tanker Services',
    'Zelenskyy Discussed Support for Ukraine and New Sanctions Against Russia with the Canadian Prime Minister', 'New U.S. Sanctions On Russia Raise Compliance Costs And Risks'])
    assert.equal(sanc(t), false, t);
  assert.equal(sanc('Canada imposes sanctions on Russia\'s missile programme'), true);
  assert.equal(sanc('UK announces 17 Russia sanctions targeting tech and finance networks'), true);
});

test('誤判 12/04：質疑和談、國會內部協商限制戰爭經費不算降溫訊號', () => {
  const D = require('../src/collectors/diplomacy');
  const de = t => D.classify(t).some(x => x.type === 'DEESC');
  assert.equal(de("Rubio questions Russia's readiness for peace talks at closed NATO meeting – WSJ"), false);
  assert.equal(de('US Congress in talks to restrict military funding against Iran'), false);
  assert.equal(de('US-mediated talks on ending Russia-Ukraine war begin in Abu Dhabi'), true);
});

test('試行 12/04：海巡署新聞稿分類與判定', () => {
  const C = require('../src/collectors/cga_news');
  assert.equal(C.classify('中國海警假執法真擴權接連侵擾 海巡前推併航全數驅離守護主權'), true);
  assert.equal(C.classify('中國海警船闖入金門限制水域 海巡署全程監控驅離'), true);
  assert.equal(C.classify('海巡署查獲走私 中國海警通報協助'), false);
  assert.equal(C.classify('海巡署舉辦海上救難演練'), false);
  const xml = '<rss><channel><item><title><![CDATA[中國海警船闖入金門限制水域 海巡驅離]]></title><link>http://www.cga.gov.tw/GipOpen/wSite/ct?xItem=1</link><pubDate>Thu, 03 Dec 2026 10:00:00 GMT</pubDate><description>x</description></item></channel></rss>';
  const items = C.parseFeed(xml);
  assert.equal(items.length, 1);
  assert.match(items[0].url, /^https:\/\//);
  const t = Date.parse('2026-12-04T00:00:00Z');
  const r = C.assessCgaNews({ lastSuccess: new Date(t - H).toISOString(), items }, t);
  assert.equal(r.status, 'TRIGGERED');
  assert.equal(r.sources[0].sourceClass, 'OFFICIAL');
  assert.equal(C.assessCgaNews({ lastSuccess: new Date(t - H).toISOString(), items }, t + 5 * 24 * H - H * 2).status, 'UNKNOWN', '超過 12 小時沒擷取');
  assert.equal(C.assessCgaNews({ lastSuccess: new Date(t + 4 * 24 * H).toISOString(), items }, t + 4 * 24 * H).status, 'CLEAR');
});

test('試行 12/04：JWC 通報以標題判定戰區，首次抓取不觸發', () => {
  const J = require('../src/collectors/jwc_listed');
  const html = ['JWLA-033 Iran', 'JWLA-034 Listed Areas', 'JWLA-035 Black Sea', 'JWLA-030 Red Sea', 'JWLA-031 Israel'].map(t => `<a href="/x/${t.slice(0, 8)}.aspx">${t}</a>`).join('');
  const list = J.parsePage(html);
  assert.equal(list.length, 5);
  assert.equal(list[0].id, 'JWLA-035');
  const t = Date.parse('2026-12-04T00:00:00Z'), iso = new Date(t).toISOString();
  const base = { lastSuccess: iso, circulars: list.map(c => ({ ...c, firstSeen: null })) };
  assert.equal(J.assessJwc(base, 'taiwan_strait', t).status, 'CLEAR');
  const tw = { ...base, circulars: [{ id: 'JWLA-036', num: 36, title: 'JWLA-036 Taiwan Strait', url: J.PAGE, firstSeen: iso }, ...base.circulars] };
  assert.equal(J.assessJwc(tw, 'taiwan_strait', t).status, 'TRIGGERED');
  assert.equal(J.assessJwc(tw, 'ukraine_front', t).status, 'CLEAR');
  const gen = { ...base, circulars: [{ id: 'JWLA-036', num: 36, title: 'JWLA-036 Listed Areas', url: J.PAGE, firstSeen: iso }, ...base.circulars] };
  assert.equal(J.assessJwc(gen, 'taiwan_strait', t).status, 'UNKNOWN', '總表新通報需人工確認');
});

test('試行 12/04：福建沿海中國籍客輪高於 P95 且達中位數 1.3 倍才觸發', () => {
  const F = require('../src/collectors/gfw_ferries');
  assert.deepEqual(F.parseReport({ entries: [{ x: [{ date: '2026-11-01', flag: 'CHN', vesselIDs: 250 }, { date: '2026-11-01', flag: 'TWN', vesselIDs: 9 }] }] }), { '2026-11-01': 250 });
  const t = Date.parse('2026-12-04T00:00:00Z');
  const daily = {};
  for (let i = 70; i >= 4; i--) daily[new Date(t - i * 24 * H).toISOString().slice(0, 10)] = 240 + (i % 7) * 8;
  const c = v => { const d = { ...daily }; d[new Date(t - 3 * 24 * H).toISOString().slice(0, 10)] = v; return { status: 'ONLINE', lastSuccess: new Date(t).toISOString(), daily: d }; };
  assert.equal(F.assessGfwFerries(c(260), t).status, 'CLEAR');
  assert.equal(F.assessGfwFerries(c(400), t).status, 'TRIGGERED');
  assert.equal(F.assessGfwFerries(c(80), t).observedAt.slice(0, 10), new Date(t - 4 * 24 * H).toISOString().slice(0, 10), '部分資料的最新一天跳過');
  assert.equal(F.assessGfwFerries({ status: 'NOT_CONFIGURED' }, t).status, 'UNKNOWN');
});

test('試行 12/04：三項新指標只顯示、不計入燈號', () => {
  const WB = require('../src/warning_board');
  assert.deepEqual(WB.TRIAL_DISPLAY_ONLY, ['tw_cn_ferries', 'tw_cga_incursion', 'tw_jwc', 'ir_shipping_media']);
  const t = Date.parse('2026-12-04T00:00:00Z');
  const cga = { lastSuccess: new Date(t).toISOString(), items: [{ title: '中國海警船闖入金門限制水域', url: 'https://www.cga.gov.tw/x', publishedAt: new Date(t - H).toISOString(), incursion: true }] };
  const b = WB.buildWarningBoard({ now: t, cga });
  const tw = b.theaters.find(x => x.id === 'taiwan_strait');
  const ind = tw.indicators.find(i => i.id === 'tw_cga_incursion');
  assert.equal(ind.status, 'TRIGGERED');
  assert.equal(ind.reactive, true);
  const base = WB.buildWarningBoard({ now: t }).theaters.find(x => x.id === 'taiwan_strait');
  assert.equal(tw.rawLevel, base.rawLevel, '只顯示指標不應改變燈號');
});

test('誤判 12/04 晚：指控、外流的通話、會談結束不算降溫；準備制裁不算；研究報告與民防合作協定不算備戰', () => {
  const D = require('../src/collectors/diplomacy');
  const M = require('../src/collectors/mobilization');
  const has = (t, ty) => D.classify(t).some(x => x.type === ty);
  for (const t of ['Russia accuses NATO allies of plotting nuclear war over phone call they say never happened', '馬克宏通話紀錄疑遭外流 歐盟痛批俄羅斯宣傳手法',
    'Oil Gains Nearly 3% After Abrupt End to Russia-Ukraine Talks', 'Dozens of U.S. lawmakers urge Trump to remove Witkoff from Russia–Ukraine peace talks, arguing that he is loyal to the Kremlin', 'Europe Will Have to Join Russia-Ukraine Talks, Expert Says'])
    assert.equal(has(t, 'DEESC'), false, t);
  assert.equal(has('US-mediated talks on ending Russia-Ukraine war begin in Abu Dhabi', 'DEESC'), true);
  assert.equal(has('The EU is preparing sanctions against gasoline and diesel shipments to Russia — Reuters', 'SANCTION'), false);
  assert.equal(has('New sanctions push takes aim at ships supplying fuel to Russia', 'SANCTION'), false);
  assert.equal(has('UK slams fresh sanctions on Russia’s military space programme collaborators', 'SANCTION'), true);
  assert.ok(!JSON.stringify(M.classify('Pre-recruitment ADHD not linked to recognized service-related PTSD in IDF conscripts') || null).includes('RESERVE'));
  assert.ok(!JSON.stringify(M.classify('More than a third of Russians mobilized in 2022 may have been killed or suffered serious injuries — study') || null).includes('RESERVE'));
  assert.ok(!JSON.stringify(M.classify('Iran, Russia Move Forward with Civil Defense Cooperation Pact') || null).includes('CIVDEF'));
  assert.ok(JSON.stringify(M.classify('Russia calls up 150,000 conscripts in autumn draft') || null).includes('RESERVE'));
});

test('誤判 12/05：通話風波、召見大使、呼籲談判、若當選、G20 代表團、伊朗區域經濟峰會不算降溫；推動制裁聲明不算新制裁；擊落以軍無人機不算以軍空襲', () => {
  const D = require('../src/collectors/diplomacy');
  const R = require('../src/collectors/regional');
  const has = (t, ty) => D.classify(t).some(x => x.type === ty);
  const il = t => JSON.stringify(R.classify(t) || null).includes('IL_STRIKE');
  for (const t of ["Kyiv Strikes, Phone Call Row Signal Russia's Escalating Pressure On Europe", 'Russia summons UK, French envoys over alleged talks to prolong Ukraine war',
    "UK, EU, Nato call on Russia to engage in Ukraine talks 'without delay'", 'Le Pen Plans to Invite Putin to Paris Peace Summit to End Ukraine War if Elected',
    "Kremlin names who will lead Russia's delegation at G20 summit in US", 'Iran Hosts Summit to Expand Overland Trade as U.S. Maritime Blockade Tightens',
    "Kremlin says Europe participation in Ukraine talks now 'problematic'", '俄羅斯召見英法大使 稱通話紀錄顯示兩國欲延長俄烏戰爭至2029年'])
    assert.equal(has(t, 'DEESC'), false, t);
  assert.equal(has("UK, France, Germany officials hold 'productive' talks with US on Russia-Ukraine war", 'DEESC'), true);
  assert.equal(has('Pezeshkian: Iran is open to talks with US', 'DEESC'), true);
  assert.equal(has("Ukrainian allies push new sanctions on Russia's shadow fleet", 'SANCTION'), false);
  assert.equal(has('Paris conference adopts statement on tougher sanctions against Russia, inspections of shadow fleet vessels', 'SANCTION'), false);
  assert.equal(has('EU adopts new sanctions on Russia over Ukraine', 'SANCTION'), true);
  assert.equal(il('Yemeni army strikes Houthi positions in Marib, Taiz, Lahj as group claims to have downed Israeli drone'), false);
  assert.equal(il('Yemen war escalates as airstrikes pound Houthi strongholds, rebels claim Israeli drone downing'), false);
  assert.equal(il('Israeli military strikes gunmen in southern Syria after drone shot down'), true);
  assert.equal(il('Israeli drone strikes truck in southern Lebanon'), true);
});

test('誤判 12/05：航班「仍暫停」是延續狀態，不算新停飛', () => {
  const D = require('../src/collectors/diplomacy');
  const fl = t => D.classify(t).some(x => x.type === 'FLIGHTS');
  assert.equal(fl("Trump Says Renewed Israeli Strikes on Iran 'Would Make Sense'; Iranian Carriers' UAE Flights Remain Suspended"), false);
  assert.equal(fl('Emirates suspends flights to Tehran until further notice'), true);
});

test('程式碼裡不應有退格字元（正規式 \b 被 shell 轉成 U+0008 會讓規則悄悄失效）', () => {
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.js') ? [path.join(d, e.name)] : []);
  const bad = [...walk(path.join(__dirname, '../src')), ...walk(__dirname)].filter(f => fs.readFileSync(f, 'utf8').includes(String.fromCharCode(8)));
  assert.deepEqual(bad, []);
});

test('誤判 12/06：「會談恐徒勞」不算降溫；「承諾祭出新制裁」不算新制裁', () => {
  const D = require('../src/collectors/diplomacy');
  const has = (t, ty) => D.classify(t).some(e => e.type === ty);
  assert.equal(has('Multilateral Ukraine talks with Europeans may prove futile: Kremlin', 'DEESC'), false);
  assert.equal(has('Iran MP calls for ECO currency, says summit exposed futility of US blockade', 'DEESC'), false);
  assert.equal(has("France, UK and Allies Pledge Tougher Tanker Boardings and New EU Sanctions on Russia's Shadow Fleet", 'SANCTION'), false);
  assert.equal(has('EU adopts new sanctions on Russia over Ukraine', 'SANCTION'), true);
});

test('誤判 12/06 早：「會談毫無意義」「川普結束會談」「停火已結束」不算降溫；「以色列準備迎戰」不算以軍空襲；削減國防支出、俄羅斯下令動員不算歐洲備戰', () => {
  const D = require('../src/collectors/diplomacy');
  const R = require('../src/collectors/regional');
  const M = require('../src/collectors/mobilization');
  const has = (t, ty) => D.classify(t).some(e => e.type === ty);
  for (const t of ["Kremlin says Ukraine talks with Europeans are 'pointless'", "Kremlin says Ukraine talks with EU participation could be 'useless'",
    'WTI Oil Surges Over $87.50 as Trump Ends Iran Talks', "Trump declares Iran ceasefire 'over,' threatens more US strikes",
    'Palestinian killed as Israel renews attacks across Gaza in continued ceasefire violations', 'Mexico in talks with Russia over citizens recruited for Ukraine war, president says'])
    assert.equal(has(t, 'DEESC'), false, t);
  assert.equal(has('Pezeshkian: Iran is open to talks with US', 'DEESC'), true);
  assert.equal(has('US, Ukraine, EU and NATO declare readiness for peace talks with Russia', 'DEESC'), true);
  const il = t => JSON.stringify(R.classify(t) || null).includes('IL_STRIKE');
  assert.equal(il('Photos: Israel readies for conflict as U.S. moves closer to strike on Syria'), false);
  assert.equal(il('Israel strikes southern Syria, says at least 4 suspects killed'), true);
  const eu = t => (M.classify(t) || {}).type === 'EUPREP';
  for (const t of ['Kubilius: Cuts to EU defense spending send the wrong signal', "The EU’s not happy Ireland hasn’t upped defence spending as promised (but we’re asking for a loan)",
    'Finance minister argues Romania can turn defence spending into growth driver',
    'Finland and Sweden help NATO spy on Russia\'s northern borders, Russia\'s new Arctic strategy claims. In response, it orders Arctic regions into "mobilization readiness"'])
    assert.equal(eu(t), false, t);
  assert.equal(eu('France receives first €2.3 billion payment under SAFE defence instrument'), true);
});

test('誤判 12/06 晚：敦促俄方和談、克宮要歐洲釐清立場、CIA 稱難停火不算降溫；恢復航班不算停飛；放寬制裁不算新制裁；UFC call-up 不算後備召集', () => {
  const D = require('../src/collectors/diplomacy');
  const M = require('../src/collectors/mobilization');
  const has = (t, ty) => D.classify(t).some(e => e.type === ty);
  for (const t of ['Europe, NATO, Ukraine Urge Russia to Agree Date for Peace Talks', 'France, Baltic states press Russia for immediate ceasefire',
    'France, Baltic nations urge Russia to agree to immediate ceasefire to start peace talks on Ukraine',
    'Kremlin says it wants Europe to clarify its position on Ukraine talks', '俄烏戰爭短期難停火！CIA局長揭普丁盤算：至少到明年春天才會考慮談判'])
    assert.equal(has(t, 'DEESC'), false, t);
  assert.equal(has('US-mediated talks on ending Russia-Ukraine war begin in Abu Dhabi', 'DEESC'), true);
  assert.equal(has('Flydubai resumes flights to Israel halted after September pilot crash attempt', 'FLIGHTS'), false);
  assert.equal(has('曾因副機師企圖撞機停飛 杜拜航空恢復以色列航班', 'FLIGHTS'), false);
  assert.equal(has('Emirates suspends flights to Tehran amid strikes', 'FLIGHTS'), true);
  assert.equal(has('Ukraine peace talks plan includes path to ease sanctions on Russia', 'SANCTION'), false);
  assert.equal(has('EU adopts new sanctions on Russia over Ukraine', 'SANCTION'), true);
  const res = t => (M.classify(t) || {}).type === 'RESERVE';
  assert.equal(res('Kopylov defeats Israel Adesanya by unanimous decision after late UFC call-up'), false);
  assert.equal(res('Russia to send conscripts to fire units amid staff shortages — Meduza'), true);
});
test('12/07 誤判：Bol News、Bota Sot 重刊舊稿不算獨立媒體；「中國譴責納斯拉勒死於以軍空襲」不算以軍空襲；「CIA 稱普丁可能延後／春天才考慮和談」「烏軍總司令稱現況停火會處於弱勢」「法國與波羅的海國家設定和談條件」不算降溫；「歐盟研擬俄違約時恢復制裁機制」不算新制裁', () => {
  const P = require('../src/collectors/publishers');
  const D = require('../src/collectors/diplomacy');
  const R = require('../src/collectors/regional');
  const pubs = items => P.independentPublishers(items).length;
  assert.equal(pubs([{ title: 'Seoul reports North Korea\'s launch of multiple short-range ballistic missiles', publisher: 'Bol News' }, { title: 'Pyongyang launches ballistic missiles again', publisher: 'Bota Sot' }]), 0);
  assert.equal(pubs([{ title: 'North Korea fires ballistic missile', publisher: 'Yonhap' }, { title: 'North Korea fires ballistic missile', publisher: 'Reuters' }, { title: 'x', publisher: 'Bota Sot' }]), 2);
  const rt = t => (R.classify(t) || {}).type;
  assert.notEqual(rt('China condemns death of Hezbollah leader Hassan Nasrallah in Israeli airstrike'), 'IL_STRIKE');
  assert.equal(rt('Israeli drone strikes truck in southern Lebanon'), 'IL_STRIKE');
  const has = (t, ty) => D.classify(t).some(e => e.type === ty);
  for (const t of ['CIA Director Says Putin May Face Pressure to Consider Ukraine Talks in Spring', 'Putin may delay Ukraine peace talks until spring, CIA says',
    'Ukraine\u2019s army chief says ceasefire with Russia on current terms would leave Kyiv in a \u2018weak position\u2019', 'France and Baltic States Set Conditions for Russia Talks'])
    assert.equal(has(t, 'DEESC'), false, t);
  assert.equal(has('IAEA: Russia and Ukraine agree to local ceasefire around Zaporizhzhia nuclear power plant', 'DEESC'), true);
  assert.equal(has('EU developing mechanism to swiftly reimpose sanctions if Russia breaches peace deal \u2013 Politico', 'SANCTION'), false);
  assert.equal(has('EU announces new sanctions against Russia for continued attacks on Ukraine', 'SANCTION'), true);
  assert.ok(require('../src/warning_board').VOIDED_SNAPSHOTS.some(v => v.theater === 'korea_peninsula' && v.indicator === 'kr_missile'));
});
test('12/07 晚誤判：「Politico 詳述國會制裁談判」「普丁稱制裁永遠不會成功」不算新制裁；「特使在俄國被嘲諷」「摩爾多瓦與俄國鄰國談天然氣」「美巴恢復雙邊會談」「社論稱美國應接受巴國斡旋」不算降溫', () => {
  const D = require('../src/collectors/diplomacy');
  const has = (t, ty) => D.classify(t).some(e => e.type === ty);
  assert.equal(has('From sanctions against Russia to direct arms sales to Ukraine \u2013 Politico details negotiations in the US Congress', 'SANCTION'), false);
  assert.equal(has('Putin Says Sanctions Against Russia Will Never Succeed', 'SANCTION'), false);
  assert.equal(has('EU adopts new sanctions on Russia over Ukraine', 'SANCTION'), true);
  assert.equal(has('US Imposes Fresh Sanctions on Iran\u2019s Military Oil Sales, Treasury Says', 'SANCTION'), true);
  for (const t of ['\u201cVitkoff and Zyatkov\u201d: Trump\u2019s envoys mocked in Russia over Ukraine talks',
    'Moldova seeks to buy more Ukrainian gas at favorable prices and holds talks with Russia\u2019s neighbor',
    'US, Pakistan set to resume bilateral talks after decade-long gap; Iran, Reko Diq on agenda',
    'With Iran showing interest, US should take up Pakistan\u2019s offer to renew peace talks: Dawn'])
    assert.equal(has(t, 'DEESC'), false, t);
  assert.equal(has('US-mediated talks on ending Russia-Ukraine war begin in Abu Dhabi', 'DEESC'), true);
  assert.equal(has('Pakistan PM Offers to Host Iran, US Talks in Islamabad', 'DEESC'), true);
});
test('12/08 誤判：「和談卡關」「俄排除年底前再談」「下一輪未排定」「克里米亞峰會加大施壓」「戰況懶人包」「美國政府關門談判」不算降溫；ACLED 風險分析與油價新聞不算以軍空襲', () => {
  const D = require('../src/collectors/diplomacy');
  const R = require('../src/collectors/regional');
  const has = (t, ty) => D.classify(t).some(e => e.type === ty);
  for (const t of ['Ukraine peace talks \u2018stuck\u2019 due to Russia, Rutte says',
    'Russia excludes a new round of peace talks with Ukraine before the end of the year',
    'Russia Says Next Round of Ukraine Negotiations Remains Unscheduled',
    'Crimea Is Ukraine: Summit Participants in London Discuss Stepping Up Pressure on Moscow and Support for Kyiv',
    'Russia weakest it\'s been for years and Ukraine is taking initiative, says Zelensky at Crimea summit',
    'Ukraine-Russia war latest: Zelensky to meet Burnham during UK visit to ensure Kyiv is \u2018heard and supported\u2019',
    '德國外長北京會談 促中國施壓普丁結束俄烏戰爭',
    'Iran war funding clouds US shutdown talks'])
    assert.equal(has(t, 'DEESC'), false, t);
  assert.equal(has('IAEA: Russia and Ukraine agree to local ceasefire around Zaporizhzhia nuclear power plant', 'DEESC'), true);
  assert.equal(has('US, Ukraine, EU and NATO declare readiness for peace talks with Russia', 'DEESC'), true);
  assert.equal(has('Pezeshkian: Iran is open to talks with US', 'DEESC'), true);
  const il = t => JSON.stringify(R.classify(t) || null).includes('IL_STRIKE');
  assert.equal(il('Israel\u2019s expanding operations in southern Syria raise the risk of local clashes and wider strikes'), false);
  assert.equal(il('Oil Prices Rise as US, Iran Trade Strikes, Israel Moves Further Into Lebanon'), false);
  assert.equal(il('Israel strikes southern Syria, says at least 4 suspects killed'), true);
  assert.equal(il('Israeli Air and Artillery Strikes Target Southern Lebanon'), true);
});

test('市場：美股休市日依紐約證交所規則每年計算（含補休），休市日隔天的變動仍照常判定', () => {
  const { usHoliday, analyze } = require('../src/collectors/markets');
  for (const d of ['2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24', '2026-04-03', '2026-07-03'])
    assert.ok(usHoliday(Date.parse(d)), `${d} 是休市日`);
  for (const d of ['2027-01-19', '2026-07-04', '2026-12-24', '2021-12-31']) assert.ok(!usHoliday(Date.parse(d)), `${d} 不是休市補假`);
  const pts = [];
  for (let i = 0; i < 100; i++) { const d = new Date(Date.parse('2026-10-15T00:00:00Z') + i * 86400000); if (d.getUTCDay() % 6 && !usHoliday(+d) && d < Date.parse('2027-01-16')) pts.push({ t: d.toISOString(), c: 80 + (i % 5) * 0.3 }); }
  pts.push({ t: '2027-01-19T00:00:00Z', c: 81 });
  assert.equal(analyze({ sym: 'BZ=F', name: 'x', dir: 1, pct: 6 }, pts).gap, 0, '1/18 馬丁路德金紀念日不算缺一天');
});

test('市場：盤中的日線不當收盤；開盤前的 meta 價（前一天收盤）不當成新的一天', async () => {
  const { fetchSeries } = require('../src/collectors/markets');
  const day = 86400, base = Date.parse('2026-12-01T01:00:00Z') / 1000, ts = [0, 1, 2, 3].map(i => base + i * day);
  const reply = (stamps, closes, meta) => async () => ({ ok: true, json: async () => ({ chart: { result: [{ timestamp: stamps, indicators: { quote: [{ close: closes }] }, meta }] } }) });
  const reg = { start: ts[3], end: ts[3] + 4.5 * 3600 };
  const during = await fetchSeries('^TWII', reply(ts, [100, 101, 102, 95], { currentTradingPeriod: { regular: reg } }), (ts[3] + 3600) * 1000);
  assert.deepEqual(during.map(p => p.c), [100, 101, 102], '盤中那根不算');
  const after = await fetchSeries('^TWII', reply(ts, [100, 101, 102, 95], { currentTradingPeriod: { regular: reg } }), (ts[3] + 6 * 3600) * 1000);
  assert.deepEqual(after.map(p => p.c), [100, 101, 102, 95], '收盤後照常');
  const pre = await fetchSeries('x', reply(ts.slice(0, 3), [100, 101, 102], { currentTradingPeriod: { regular: reg }, regularMarketPrice: 102, regularMarketTime: ts[2] + 4 * 3600 }), (ts[3] - 1800) * 1000);
  assert.deepEqual(pre.map(p => p.c), [100, 101, 102], '開盤前不補前一天的價');
  const filled = await fetchSeries('x', reply(ts.slice(0, 3), [100, 101, 102], { currentTradingPeriod: { regular: reg }, regularMarketPrice: 99, regularMarketTime: ts[3] + 4.4 * 3600 }), (ts[3] + 6 * 3600) * 1000);
  assert.deepEqual(filled.map(p => p.c), [100, 101, 102, 99], '收盤後日線缺最新一天才用 meta 補');
});

test('稽核 12/07：動員前兆的評論、資金選民動員、英國召集、援烏與商業進口不算；真的召集與收儲仍算', () => {
  const { classify } = require('../src/collectors/mobilization');
  for (const t of ['中國磨刀？大修《國防動員法》他曝3訊號：台灣在最前線　示警料敵從寬', 'China capital mobilization surges', 'China voter mobilization campaign',
    '俄羅斯威脅升高！英國致函10萬後備軍人 冷戰後首見', 'Russia: London calls on 100,000 reservists', 'EU disburses another $1.88 billion to Ukraine for defense spending',
    '中國原油進口回升 儲備擴建', 'Trump Tells Poland It "Is and Will Remain Safe", but Warsaw Isn\'t Waiting for Guarantees'])
    assert.strictEqual(classify(t), null, t);
  assert.strictEqual(classify('Russia announces new mobilization wave of reservists')?.type, 'RESERVE');
  assert.strictEqual(classify('China stockpiling grain at record pace')?.type, 'STOCKPILE');
  assert.strictEqual(classify('EU pays France €2.3 billion in first instalment of €15 billion SAFE defence loan allocation')?.type, 'EUPREP');
  assert.strictEqual(classify('Finland prepares for possible Russian attack, holds largest civil defense exercise since World War II')?.theater, 'europe_security', '形容詞 Russian 不改變行動方');
});

test('稽核 12/07：外島停航沒寫原因、同一天別家寫明是強風時不算非天候停駛', () => {
  const { buildEvents } = require('../src/collectors/taiwan_civil');
  const at = '2026-12-07T02:00:00Z', now = Date.parse('2026-12-07T06:00:00Z');
  const item = (title, publisher, url) => ({ title, publisher, url, publishedAt: at });
  const halt = [item('金門小三通停航 船班暫停', '甲報', 'https://a.example/1'), item('小三通停航 金門船班暫停', '乙報', 'https://b.example/2')];
  assert.ok(buildEvents(halt, now).some(e => e.type === 'ISLANDS' && e.confirmed), '沒有天候報導時照常判定');
  assert.ok(!buildEvents([...halt, item('強風特報 金門小三通停航', '丙報', 'https://c.example/3')], now).some(e => e.type === 'ISLANDS'));
});

test('稽核 12/07：本站收錄時間取報導第一次被抓到的時間，不會早於首則報導；舊紀錄顛倒時顯示未記錄', () => {
  const { eventSeenAt, mergeItems } = require('../src/collectors/publishers');
  const now = Date.parse('2026-12-06T08:00:00Z');
  const e = { id: 'DEESC|ukraine_front|2026-12-06', firstSeen: '2026-12-06T07:31:00.000Z', items: [{ url: 'u1', publishedAt: '2026-12-06T07:31:00.000Z' }] };
  assert.strictEqual(eventSeenAt(e, new Map([[e.id, '2026-12-06T04:15:01.782Z']]), now), null, '舊紀錄是被排除的誤判報導留下的時間');
  assert.strictEqual(eventSeenAt({ ...e, items: [{ ...e.items[0], seenAt: '2026-12-06T07:45:00.000Z' }] }, new Map([[e.id, '2026-12-06T04:15:01.782Z']]), now), '2026-12-06T07:45:00.000Z');
  assert.strictEqual(eventSeenAt(e, new Map(), now), new Date(now).toISOString(), '第一次看到用現在');
  const merged = mergeItems([{ url: 'u1', publishedAt: '2026-12-06T07:31:00Z', seenAt: '2026-12-06T07:45:00Z' }, { url: 'u1', publishedAt: '2026-12-06T07:31:00Z', seenAt: '2026-12-06T09:00:00Z' }]);
  assert.strictEqual(merged[0].seenAt, '2026-12-06T07:45:00Z', '重抓同一則保留第一次抓到的時間');
  const TL = require('./site_timeline');
  const tpe = ms => new Date(ms + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 16);
  assert.match(TL.clocks({ kind: 'MIL', at: '2026-12-06T07:31:00Z', seenAt: '2026-12-06T04:15:00Z' }, { tpe }).map(x => x.join(' ')).join(), /本站收錄 未記錄/);
});
test('巡查 12/08：多則拼接標題的以色列國會組閣不算以軍空襲；伊朗指控 IAEA 查核蒐集情報不算國際組織行動；刑案嚴懲肇事者不算對台言論', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy');
  const il = t => [].concat(R.classify(t) || []).some(x => x.type === 'IL_STRIKE');
  assert.ok(!il('以色列國會7日內表決組閣 葉門空襲釀5 死伊朗准女性考電單車駕照'));
  assert.ok(il('以軍空襲黎巴嫩南部 以色列國會同日表決組閣'));
  assert.ok(il('Israeli strikes kill six people in southern Syria'));
  const un = t => D.classify(t).some(x => x.type === 'UN');
  assert.ok(!un('US-Israeli Push for IAEA Inspections Aimed at Gathering Intelligence on Iran: Eslami'));
  assert.ok(!un('Eslami: US, Israel seeking intelligence through IAEA inspections'));
  assert.ok(un('Security Council, 10285th Meeting (PM) Non-proliferation - Iran'));
  assert.ok(un('IAEA inspectors visit Fordow site in Iran'));
  const rh = t => D.classify(t).some(x => x.type === 'RHETORIC' && x.theater === 'taiwan_strait');
  assert.ok(!rh('中國公民紐約遇襲身亡陸外交部要求嚴懲肇事者| 兩岸要聞| 兩岸'));
  assert.ok(!rh('美中國籍廚師遇害案陸外交部：希望肇事者受到嚴懲| 兩岸要聞| 兩岸'));
  assert.ok(rh('陸外交部：將嚴懲台獨頑固分子| 兩岸要聞| 兩岸'));
});

test('稽核通知 12/08：已修正的高嚴重度問題不再每天提醒，之後的報告重現仍通知；自我稽核問題不顯示「從未成功」', () => {
  const A = require('../src/audit_report');
  assert.equal(A.isResolved('kr-missile-republished-old-news', '2026-12-07'), true);
  assert.equal(A.isResolved('kr-missile-republished-old-news', '2026-12-10'), false, '下一份報告又列出就是重現');
  assert.equal(A.isResolved('other-finding', '2026-12-07'), false);
  const msg = sh.alertMessage([{ name: '自我稽核：雲端寫死數據稽核', hours: null, status: 'STALE', issue: true, detail: 'x' }, { name: 'GDELT', hours: null, status: 'OFFLINE' }], []);
  assert.match(msg, /雲端寫死數據稽核：發現待處理問題/);
  assert.match(msg, /GDELT：從未成功/);
  const still = sh.alertMessage([], [], [{ name: '自我稽核：x', hours: null, issue: true }]);
  assert.doesNotMatch(still, /從未成功/);
  const SA = require('../src/self_audit');
  const checks = SA.freshnessChecks(rel => rel.endsWith('gdelt.json') ? { theaters: { iran_gulf: { lastSuccess: '2026-12-05T06:15:01Z', error: 'rate limited' } } } : null);
  assert.equal(checks[0].error, 'rate limited');
});

test('稽核通知 12/08：最新稽核沒有未修正的高嚴重度問題時，不因報告已過 1 小時就通知故障', () => {
  const rows = require('../src/self_audit').auditRows().filter(r => r.name === '自我稽核：雲端寫死數據稽核' && !r.issue);
  for (const r of rows) assert.ok(r.limitHours >= 24 * 7, '沒有問題時時限要涵蓋 3 天一次的稽核週期');
});

test('巡查 12/09：克宮未決定動員、靠外籍兵避免動員不算動員；下令攻擊美艦、阻礙和平、澤倫斯基訪芬蘭不算降溫；中國要求不得批准對台軍售不算軍售', () => {
  const M = require('../src/collectors/mobilization'), D = require('../src/collectors/diplomacy');
  const rs = t => { const r = M.classify(t); return !!r && [].concat(r).some(x => x.type === 'RESERVE'); };
  assert.ok(!rs('NATO assessment: Kremlin undecided on new major mobilization'));
  assert.ok(!rs('Foreign Recruits Bolster Russian Military to Avoid Large-Scale Mobilization at Home'));
  assert.ok(rs('Putin orders call-up of 150,000 reservists'));
  assert.ok(rs('Zelensky: Russia is preparing new mobilization and relocation of 10.000 North Korean troops'));
  const de = t => D.classify(t).some(x => x.type === 'DEESC');
  assert.ok(!de("Iran negotiator says he ordered US warship strike amid Vance talks: 'Target immediately'"));
  assert.ok(!de('Kremlin says NATO chief’s comments on talks will hinder peace settlement'));
  assert.ok(!de('澤倫斯基抵芬蘭會晤總統 聚焦俄烏戰事與平民防空 | 民視新聞網'));
  assert.ok(de('Iran: US seeking direct talks through intermediaries'));
  assert.ok(de('IAEA: Russia and Ukraine agree to local ceasefire around Zaporizhzhia nuclear power plant'));
  const ar = t => D.classify(t).some(x => x.type === 'ARMS');
  assert.ok(!ar('益起看世界-習近平9/24將訪問美國與川普在白宮會面中國已明確表達立場中美會談前不得批准對台軍售台海議題與AI監管成了川習會話題'));
  assert.ok(ar('US approves $11 billion arms sale to Taiwan'));
  assert.ok(ar('美國務院批准對台軍售 總額3.3億美元'));
});

test('巡查 12/09 晚：後備軍人子女獲獎、支持後備軍人家庭、累計動員人數不算召集；機師遭停飛不算停飛；歐盟制裁伊朗不算歐洲安全', () => {
  const M = require('../src/collectors/mobilization'), D = require('../src/collectors/diplomacy');
  const rs = t => { const r = M.classify(t); return !!r && [].concat(r).some(x => x.type === 'RESERVE'); };
  assert.ok(!rs('Three children of IDF reservists win Hanukkah prize for helping others'));
  assert.ok(!rs('Meet the 13-year-olds supporting Israel’s IDF reservist families'));
  assert.ok(!rs('Russia has mobilized about 2.2 million people for the war against Ukraine'));
  assert.ok(rs('Israel calls up 30,000 reservists ahead of Lebanon operation'));
  assert.ok(rs('Putin orders call-up of 150,000 reservists'));
  const fl = t => D.classify(t).some(x => x.type === 'FLIGHTS');
  assert.ok(!fl('韓國真航空機師降落前起衝突 毆打副駕駛2人均遭停飛'));
  assert.ok(fl('北韓試射飛彈 日本航空取消飛往首爾航班'));
  assert.ok(fl('Airlines suspend flights to Seoul after North Korea missile launch'));
  const sa = t => D.classify(t).filter(x => x.type === 'SANCTION').map(x => x.theater);
  assert.ok(!sa('EU votes Wednesday on sanctions against Iran over French fridge hacks').includes('europe_security'));
  assert.ok(sa('EU votes Wednesday on sanctions against Iran over French fridge hacks').includes('iran_gulf'));
  assert.ok(sa('EU Proposes Transaction Ban on KuCoin in New Russia Sanctions Package').includes('europe_security'));
});

test('巡查 12/10：聊天室轉貼不算第二家；推測動員、民防峰會、悲觀會談、遲未通知國會、自家無人機、放行出口鎵都不算事件', () => {
  const P = require('../src/collectors/publishers'), C = require('../src/collectors/taiwan_civil');
  const M = require('../src/collectors/mobilization'), D = require('../src/collectors/diplomacy'), N = require('../src/collectors/nato_flank');
  const bridge = '備戰2027？美衛星直擊共軍8艘民船串800公尺浮橋練兩棲登陸';
  assert.equal(P.independentPublishers([{ title: bridge, publisher: '三立新聞' }, { title: `${bridge}- 尋夢新聞`, publisher: '尋夢園聊天室' }]).length, 1);
  assert.equal(P.independentPublishers([{ title: bridge, publisher: 'Yahoo新聞' }, { title: `${bridge}- 尋夢新聞`, publisher: '尋夢園聊天室' }]).length, 1);
  assert.equal(P.independentPublishers([{ title: bridge, publisher: '三立新聞' }, { title: '共軍徵用民船集結福建', publisher: '自由時報' }]).length, 2);
  assert.equal(C.classify('共軍徵用民船集結福建外海'), 'MOBIL');
  assert.equal(C.classify('China approves first gallium shipment to US since export restrictions'), null);
  assert.equal(C.classify('范斯替黃仁勳辯護 籲加強晶片出口管制'), null);
  assert.equal(C.classify('中國宣布對鎵、鍺實施出口管制'), 'CHIPS');
  assert.equal(C.classify('US tightens AI chip export controls, pressuring Southeast Asia air freight in 2027'), 'CHIPS');
  const m = t => M.classify(t)?.type || null;
  for (const t of ['Zelenskyy: Russia may launch mass mobilization after elections', 'Israel waits to see how Beirut responds to Hezbollah mobilization',
    'A New Israeli Government’s Fate Could Turn on Conscription Decision', 'China Holds Largest Strategic Oil Reserve, Estimates Show',
    'Iran-Backed Houthis Hit Riyadh’s Faisaliah Tower With Drone, Saudi Civil Defense Reports No Injuries', '澤倫斯基週二赴芬蘭主持民防峰會 積極爭取歐洲支持',
    'Video. Should Europe rearm no matter the cost? MEPs debate on The Ring', 'Poles Back Greater EU Independence and Higher Defense Spending',
    'Germany reports surge in conscientious objectors amid new conscription law']) assert.equal(m(t), null, t);
  assert.equal(m('Putin orders call-up of 150,000 reservists'), 'RESERVE');
  assert.equal(m('Israel calls up 30,000 reservists ahead of Lebanon operation'), 'RESERVE');
  assert.equal(m('Iran holds nationwide civil defense drill'), 'CIVDEF');
  assert.equal(m('China boosts strategic reserves of crude oil'), 'STOCKPILE');
  assert.equal(m('Germany approves record defence budget'), 'EUPREP');
  assert.equal(m('芬蘭擴大民防演習 新建避難所'), 'EUPREP');
  const d = (t, type) => D.classify(t).some(x => x.type === type);
  for (const t of ["Rubio calls Zelenskyy 'ungrateful' and offers a grim view of talks on the Russia-Ukraine war", 'Putin drags out Ukraine peace talks as Kremlin has its hidden hopes',
    'Trump snubs Netanyahu’s phone call amid Iran tensions: Hebrew media', '伊朗外長親揭：川普停火協議遭以色列破壞- 國際',
    "Foreign Minister Fidan's Israel remarks regarding the US-Iran talks"]) assert.ok(!d(t, 'DEESC'), t);
  assert.ok(d('Ukraine, Europe, US hold new talks as major Russia-Ukraine prisoner exchange expected', 'DEESC'));
  assert.ok(d("Araghchi Says Iran Is Open to Continuing Talks With JD Vance's Team", 'DEESC'));
  assert.ok(!d('Iran dismisses tightened US sanctions as ‘desperate’ move', 'SANCTION'));
  assert.ok(!d('Slovakia holds up new sanctions against Russia, arguing against a ban on its sports teams', 'SANCTION'));
  assert.ok(d('US imposes new sanctions on Iran', 'SANCTION'));
  assert.ok(!d('參議員促川普 G20前通知國會對台軍售', 'ARMS'));
  assert.ok(!d('美行政部門遲未通知國會「140億美元對台軍售」進度', 'ARMS'));
  assert.ok(d('美國務院通知國會對台軍售 總額3.3億美元', 'ARMS'));
  assert.ok(!d('UK Issues Updated Travel Advisory for Poland Amid Heightened Terror Threats at Christmas Markets', 'EVAC'));
  assert.ok(d('UK issues do not travel advisory for Poland after Russian missile strike', 'EVAC'));
  assert.ok(!d('IATA Says Iran War Airspace Closures Forced Airlines to Fly 73.3 Million Extra Kilometers: 10 outlets compared', 'FLIGHTS'));
  assert.ok(!d('中國籍廚師遇襲身亡中國駐紐約總領事館呼籲嚴懲| 兩岸要聞| 兩岸', 'RHETORIC'));
  assert.ok(!d('Putin Tells United Russia Congress Sanctions Will Never Crush Russia', 'RHETORIC'));
  assert.equal(N.classify('波蘭北部海灘驚見無人機殘骸 國防部副部長證實：應為軍演自家人墜毀'), null);
  assert.equal(N.classify('波蘭境內發現俄國無人機殘骸'), 'AIRSPACE');
});

test('巡查 12/10 晚：解除通報、舊事件表態、年度記者會、制裁遇阻、後備軍人刑案都不算新事件', () => {
  const J = require('../src/collectors/jcg_navwarn'), R = require('../src/collectors/regional'), C = require('../src/collectors/taiwan_civil');
  const M = require('../src/collectors/mobilization'), D = require('../src/collectors/diplomacy');
  const now = Date.parse('2026-12-10T14:00:00Z');
  const launch = { number: '26-0545', issuedAt: '2026-12-10T07:00:00.000Z', kinds: ['MISSILE', 'DPRK'], text: 'OBJECT POTENTIALLY BALLISTIC MISSILE LAUNCHED FROM NORTH KOREA.' };
  const cancel = { number: '26-0547', issuedAt: '2026-12-10T12:00:00.000Z', kinds: ['MISSILE', 'DPRK'], text: 'CANCEL INFORMATION OF OBJECT POTENTIALLY BALLISTIC MISSILE LAUNCHED FROM NORTH KOREA. CANCEL 0541/26 AND THIS MSG.' };
  const lastSuccess = new Date(now).toISOString();
  assert.equal(J.assessJcg({ lastSuccess, items: { a: cancel } }, 'DPRK_MISSILE', now).status, 'CLEAR');
  const hit = J.assessJcg({ lastSuccess, items: { a: cancel, b: launch } }, 'DPRK_MISSILE', now);
  assert.equal(hit.status, 'TRIGGERED');
  assert.equal(hit.observedAt, launch.issuedAt);
  const r = t => R.classify(t)?.type || null;
  assert.equal(r('U.S. and Philippines Condemn China Coast Guard Water Cannon Clash in South China Sea'), null);
  assert.equal(r('美菲譴責中國海警船在南海發射水砲 區域海上緊張升溫'), null);
  assert.equal(r('More countries raise concern after China’s water cannon attacks against Philippine vessel'), null);
  assert.equal(r('China Fires Water Cannon at Philippine Coast Guard Ship Near Luzon'), 'SCS_CLASH');
  assert.equal(r('南海爆衝突！ 中國海警船兩度發射水砲 菲國提外交抗議'), 'SCS_CLASH');
  assert.equal(r('Intermittent Hormuz Attacks and Houthi Blockade of Saudi Ships to Persist Next Year: Windward'), null);
  assert.equal(r('Houthi missile attack hits tanker in Red Sea'), 'HOUTHI');
  const d = (t, type) => D.classify(t).some(x => x.type === type);
  for (const t of ['Putin Uses Fake Burnham-Macron Phone Call To Move Ukraine War Further Into Europe', '普丁年度記者會談烏戰 稱掌握戰略主動並評美俄關係',
    'Putin talks nukes, Ukraine and Melania Trump in epic annual end-of-year conference']) assert.ok(!d(t, 'DEESC'), t);
  assert.ok(d('川普會澤倫斯基後與普丁通話　白宮稱氣氛正面', 'DEESC'));
  assert.ok(d('Kremlin expects next Ukraine peace talks by year-end or early 2027', 'DEESC'));
  for (const t of ['Bulgaria and Slovakia are slowing the adoption of new EU sanctions against Russia over restrictions on athletes',
    "EU's new Russia sanctions hit roadblock as Bulgaria and Denmark clash over restrictions", 'Bulgaria Still Has Reservations over New Russia Sanctions, Mainly Concerning Kozloduy NPP',
    'EU to keep proposing new sanctions on Russia as long as needed, Kallas says']) assert.ok(!d(t, 'SANCTION'), t);
  assert.ok(d('UK announces new Russia sanctions and aid for Ukraine', 'SANCTION'));
  assert.ok(!d('Japan deepens Middle East oil ties despite Iran war risks', 'SHIP'));
  assert.ok(d('War-risk premiums surge for tankers in Strait of Hormuz', 'SHIP'));
  const m = t => M.classify(t)?.type || null;
  assert.equal(m('Bedouin IDF reservist arrested over Captagon smuggling into Gaza'), null);
  assert.equal(m('Hundreds of IDF reservists urge IDF chief to ‘root out Jewish terrorism’ in West Bank'), null);
  assert.equal(m('Israel calls up 30,000 reservists ahead of Lebanon operation'), 'RESERVE');
  assert.equal(C.classify('金門、高雄航班取消國軍啟用C130軍機協助疏運| 生活'), null);
  assert.equal(C.classify('金門航班全面停飛 共軍宣布實彈射擊'), 'ISLANDS');
  assert.equal(C.classify('Dutch minister heads to Washington in last-ditch bid to halt ban on selling chip machines to China'), null);
  assert.equal(C.classify('中企繞道美國租算力 閃避輝達晶片出口管制'), null);
  assert.equal(C.classify('U.S. Congress Tightens Export Controls on AI Chips to China, Spells Them Out in NDAA'), 'CHIPS');
});

test('巡查 12/11：舊稿重刊媒體、後備軍人周邊新聞、迴避和談、制裁受阻、管制法案卡關都不算新事件', () => {
  const P = require('../src/collectors/publishers'), R = require('../src/collectors/regional'), C = require('../src/collectors/taiwan_civil');
  const M = require('../src/collectors/mobilization'), D = require('../src/collectors/diplomacy');
  assert.deepEqual(P.independentPublishers([{ title: 'Israel strikes southern Syria; Damascus condemns attack', publisher: 'DD News' }, { title: 'Israel strikes Lebanon', publisher: 'Reuters' }]), ['Reuters']);
  const m = t => M.classify(t)?.type || null;
  for (const t of ['埃森科特承諾擴大以軍徵兵規模 設立「10·7」事件國家調查委員會', 'From 500 to 50,000 families: HaOgen’s mission to support Israel’s reservists',
    'IDF Bars Reservists From Demolishing Terrorist Memorials', 'After weeks of chaos, Russia says partial military mobilization has ended', 'Ireland eyes long-term EU loan for defense spending']) assert.equal(m(t), null, t);
  assert.equal(m('Israel calls up 30,000 reservists ahead of Lebanon operation'), 'RESERVE');
  assert.equal(m('Russia announces partial mobilization of 300,000 reservists'), 'RESERVE');
  assert.equal(m('以色列宣布徵召 6 萬名後備軍人'), 'RESERVE');
  assert.equal(m('Poland approves record defense spending for 2027'), 'EUPREP');
  const d = (t, type) => D.classify(t).some(x => x.type === type);
  for (const t of ["Russia 'evading' Ukraine peace talks, says Macron", 'France regrets Russia ‘continues to evade’ engaging in Ukraine talks: Macron',
    "Ukraine's Foreign Ministry reacts to Putin's latest proposal to meet Zelenskyy in Moscow", "Ukraine names only obstacle to trilateral peace talks on ending Russia's war",
    'Zelenskyy says Russia strikes energy facilities despite Trump claim of an energy ceasefire', 'Putin Sets Control of Donetsk Region as Condition for Ukraine Talks',
    '波蘭總理時隔近10年訪中 敦促北京促成烏俄停火', 'EU ready for talks with Russia and awaits steps from Russian side – European Commission']) assert.ok(!d(t, 'DEESC'), t);
  assert.ok(d('Ukraine, US and Russia Negotiate New Humanitarian Mission in Kherson and Zaporizhzhia Regions', 'DEESC'));
  assert.ok(d('俄羅斯與烏克蘭在阿布達比會談 同意能源停火', 'DEESC'));
  for (const t of ['Bulgaria and Denmark are stalling the new EU sanctions package against Russia', 'Bulgaria cites nuclear plant concerns over new EU sanctions on Russia',
    'EU foreign policy chief says bloc will continue proposing new sanctions against Russia', 'EU plans sanctions on Russian recruiters of fighters for war in Ukraine, Reuters reports']) assert.ok(!d(t, 'SANCTION'), t);
  assert.ok(d('EU adopts nearly 1,600 new sanctions on Russian war industry', 'SANCTION'));
  assert.ok(!d('Iran war airspace closures added 73.3 million km and 68,605 flight hours for airlines, IATA study finds', 'FLIGHTS'));
  assert.ok(d('Lufthansa suspends flights to Tehran', 'FLIGHTS'));
  const r = t => R.classify(t)?.type || null;
  assert.equal(r('Israeli drone strike kills girl and man in Gaza camp as Israel says it killed two Hamas commanders'), null);
  assert.equal(r('Hezbollah fires rockets at northern Israel'), 'LB_ROCKETS');
  assert.equal(r('N. Korea silent on missile launches for 2nd day'), null);
  assert.equal(r('US military confirms awareness of North Korea missile launches on December 10'), null);
  assert.equal(r('North Korea fires ballistic missiles for second straight day, Seoul says'), 'DPRK_MISSILE');
  for (const t of ['Chip export control bills in peril as House fails to advance defense authorization measure', '【即時新聞】輝達(NVDA)捲入間諜案疑雲！美國晶片出口管制法案遭眾議院否決',
    'Anwar rejects US restrictions on chip exports to China by firms in Malaysia', 'Export controls don’t work, computer chip edition']) assert.equal(C.classify(t), null, t);
  assert.equal(C.classify('AI chip export controls added to defense bill with days before possible shutdown'), 'CHIPS');
});

test('巡查 12/11 晚：核武庫評估與舊核試稿、談話重點、徵兵法協商、股價與黑市、社群貼文都不算新事件', () => {
  const P = require('../src/collectors/publishers'), R = require('../src/collectors/regional'), C = require('../src/collectors/taiwan_civil');
  const M = require('../src/collectors/mobilization'), D = require('../src/collectors/diplomacy');
  const r = t => R.classify(t)?.type || null;
  for (const t of ['IAEA Chief: North Korea’s Nuclear Arsenal Nears 100 ... Seventh Nuclear Test Possible at Any Time',
    'IAEA Director General: "North Korea\'s nuclear stockpile approaching 100 weapons... preparing for 7th nuclear test"',
    'North Korea conducts fifth and largest nuclear test', 'IAEA 總幹事：北韓隨時可能進行第七次核試']) assert.equal(r(t), null, t);
  for (const t of ['North Korea conducts seventh nuclear test, Seoul says', '北韓進行第七次核試 南韓偵測到人工地震', 'Satellite images show new tunnel activity at North Korea’s Punggye-ri nuclear test site',
    'North Korea is expanding its original uranium enrichment facility, UN nuclear watchdog says']) assert.equal(r(t), 'DPRK_NUKE', t);
  const d = (t, type) => D.classify(t).some(x => x.type === type);
  for (const t of ['Key Statements by Putin on Belarus and Ukraine: Minsk Mediation and Conditions for Talks with Kyiv', "Putin appreciates China's hosting of Russia-China-U.S. summit",
    'Ukraine sarcastically thanks Russia for fake war map, but is Putin planning to use it as a basis for future peace talks? (Ukraine Battlefield update, Day 1,750)',
    'Iran says it halted direct contacts with US but remains open to talks with Vance']) assert.ok(!d(t, 'DEESC'), t);
  assert.ok(d('UAE hosts Ukraine-Russia talks convened by the US, in Abu Dhabi', 'DEESC'));
  assert.ok(!d('Araghchi: US pressuring countries to tighten sanctions on Iran', 'SANCTION'));
  assert.ok(d('US imposes fresh sanctions on shipping network linked to Iran', 'SANCTION'));
  const m = t => M.classify(t)?.type || null;
  for (const t of ["Liberman meets with Zamir, IDF's top lawyer on conscription law; ex-Air Force chief appointed to draft bill",
    'Putin is preparing the Arctic for war. Northern regions must be ready for mobilization', 'Denmark shifting defence spending from tanks to drones']) assert.equal(m(t), null, t);
  assert.equal(m('Israel calls up 30,000 reservists ahead of Lebanon operation'), 'RESERVE');
  assert.equal(m('Russia announces partial mobilization of 300,000 reservists'), 'RESERVE');
  assert.equal(m('Poland approves record defense spending for 2027'), 'EUPREP');
  for (const t of ['【01:59 即時新聞】Super Micro Computer(SMCI) 盤中重挫5%：捲入Nvidia晶片走私與出口管制爭議壓抑買氣', '美國加強出口管制後 彭博：輝達晶片大陸黑市價飆漲30%',
    '【漫圖秒懂】美國加強AI晶片出口管制 中國NVIDIA晶片走私轉向歐洲四國', 'Congress tries to push AI chip export controls through year-end logjam']) assert.equal(C.classify(t), null, t);
  assert.equal(C.classify('電腦領域：美國進一步收緊半導體出口管制 ASML 在中國進行售後維修也要美國批准'), 'CHIPS');
  assert.deepEqual(P.independentPublishers([{ title: 'a', publisher: 'Facebook' }, { title: 'b', publisher: 'Reuters' }]), ['Reuters']);
});

test('巡查 12/12：體育新聞不算歐洲備戰；回顧標題與葉門打擊不算以軍空襲', () => {
  const R = require('../src/collectors/regional'), M = require('../src/collectors/mobilization');
  const r = t => R.classify(t)?.type || null;
  for (const t of ["Iran-Hezbollah Combat Israeli Plot As Yemen Assassinates Syrian Officers & Strikes Sky Scraper",
    "Evening recap: Israel's new govt outlines policy on south Lebanon; Israel kills 8 Palestinians in strikes on Gaza; Dahr al-Baidar case judge appointed"]) assert.notEqual(r(t), 'IL_STRIKE', t);
  for (const t of ['Israel strikes Lebanon following Hezbollah attacks, widening Iran conflict', 'Israel strikes southern Syria; Damascus condemns attack',
    "Yemen's Houthis say Israeli strikes killed 8 in Sanaa", 'Israeli jets strike Hodeidah port in Yemen']) assert.equal(r(t), 'IL_STRIKE', t);
  const m = t => M.classify(t)?.type || null;
  assert.equal(m('卡拉雷斯赴波蘭進行冬訓 備戰2027室內賽季_綜合體育新聞'), null);
  assert.equal(m('Poland approves record defense spending for 2027'), 'EUPREP');
});

test('海事局時效看列表上任何類型公告，不只軍事公告（12/12 沒有演習公告卻報過期）', () => {
  const SA = require('../src/self_audit');
  const now = Date.parse('2026-12-12T04:00:00Z');
  const msa = { notices: [{ publishedAt: '2026-12-07T03:20:00Z' }], seen: { '闽航警230/26': '2026-12-11', '粤航警900/26': true } };
  const c = SA.freshnessChecks(rel => rel.endsWith('china_msa.json') ? msa : null).find(x => /海事局/.test(x.name));
  assert.ok(now - c.at <= c.hours * 3600_000, '列表 12/11 還有新公告就不算過期');
  const old = SA.freshnessChecks(rel => rel.endsWith('china_msa.json') ? { ...msa, seen: { 'x/26': '2026-12-06' } } : null).find(x => /海事局/.test(x.name));
  assert.ok(now - old.at > old.hours * 3600_000, '列表本身也停了才報');
});

test('轉貼站：Newswav 轉貼別家稿不算獨立媒體；12/10 稽核問題標為已修正', () => {
  const P = require('../src/collectors/publishers');
  const t = 'Houthis claim missile attack on vessel in Red Sea';
  assert.equal(P.independentPublishers([{ title: t, publisher: 'The Independent', publishedAt: '2026-12-08T10:00:00Z' }, { title: t, publisher: 'Newswav', publishedAt: '2026-12-08T10:00:00Z' }]).length, 1);
  const AR = require('../src/audit_report');
  assert.ok(AR.isResolved('tw-mobil-aggregator-double-count', '2026-12-10'), '12/10 稽核的轉貼站問題已標為修正');
  assert.ok(!AR.isResolved('tw-mobil-aggregator-double-count', '2026-12-13'), '下一份稽核又列出就照常通知');
});

test('歐洲備戰排除社論與軍工產業新聞、以軍後備排除人物故事（12/12 晚巡查）', () => {
  const M = require('../src/collectors/mobilization');
  const m = t => M.classify(t)?.type || null;
  for (const t of ["Europe's record defense spending must buy readiness", "German defence contractors lead Europe's rearmament boom",
    "IDF Reservist Hosted by London's Kinloss Shul Sleeps Through the Night for the First Time Since 2023"]) assert.equal(m(t), null, t);
  assert.equal(m('Poland approves record defense spending for 2027'), 'EUPREP');
  assert.equal(m('Germany announces it must reintroduce national service'), 'EUPREP');
  assert.equal(m('Israel calls up 20,000 reservists'), 'RESERVE');
});

test('胡塞攻擊亞丁海巡總部、葉門海巡扣押伊朗武器船不算胡塞攻擊船隻（12/13 巡查）', () => {
  const R = require('../src/collectors/regional');
  const r = t => R.classify(t)?.type || null;
  for (const t of ['Yemeni Army: Houthis Attack Coast Guard Headquarters Following Seizure of Iranian Weapons Ship',
    'Yemen accuses Houthis of Aden attack after suspected Iranian arms vessel intercepted',
    "Yemen's Houthis Attack Aden in Retaliation for Vessel Seizure",
    "Yemen's coastguard seizes another tanker in Gulf of Aden after four killed in Houthi attack",
    'Attack on coast guard in Yemen, 4 killed and 3 injured/ Houthis strike headquarters in Aden after capturing ship with Iranian weapons']) assert.notEqual(r(t), 'HOUTHI', t);
  for (const t of ['Oil Prices Rebound After Houthis Say They Attacked Saudi Tanker', 'Tanker hit in Gulf of Aden, Houthis say strikes killed 8 in Sanaa',
    "Yemen's Houthis seize cargo ship in Red Sea", 'Houthis attack Aden-bound tanker', 'Houthi missile attack hits tanker in Red Sea']) assert.equal(r(t), 'HOUTHI', t);
});

test('延後制裁、理事會議程、役男服役意願調查不算新事件（12/13 晚巡查）', () => {
  const D = require('../src/collectors/diplomacy');
  const M = require('../src/collectors/mobilization');
  const d = t => D.classify(t).map(c => c.type);
  assert.ok(!d('Bulgaria and Denmark delay new EU sanctions against Russia').includes('SANCTION'));
  assert.ok(!d('Adoption of 22nd sanctions package against Russia and relations with Israel on agenda for 14 December EU Council meeting').includes('DEESC'));
  assert.ok(d('EU ambassadors approved the 22nd package of sanctions against Russia').includes('SANCTION'));
  assert.ok(d('EU imposes new sanctions on Russia').includes('SANCTION'));
  assert.ok(d("Trump says Russia's Putin has agreed to a holiday ceasefire").includes('DEESC'));
  assert.equal(M.classify('In Germany, Nearly 80% of Potential Conscripts Are Not Interested in Serving in Bundeswehr'), null);
  assert.equal(M.classify('Denmark rolls out new 11-month conscription service')?.type, 'EUPREP');
  assert.equal(M.classify('Poland approves record defense spending for 2027')?.type, 'EUPREP');
});
test('伊朗喊話 IAEA 總幹事、量子 computing 裡的 putin、俄國反對對蘇丹制裁不算事件（12/14 巡查）', () => {
  const D = require('../src/collectors/diplomacy');
  const c = t => D.classify(t);
  assert.deepEqual(c('Iranian Mission to IAEA: Grossi Must Condemn Attacks on Iran’s Nuclear Facilities, Not Praise Their Results'), []);
  assert.ok(!c('US to impose export controls on quantum computing technology').some(x => x.theater === 'ukraine_front'));
  assert.deepEqual(c('Russia Opposes Expanding UN Security Council Sanctions on Sudan'), []);
  assert.ok(c('IAEA Board of Governors adopts resolution on Iran').some(x => x.type === 'UN' && x.theater === 'iran_gulf'));
  assert.ok(c('UN Security Council to meet on Monday over Russian strikes on Ukraine').some(x => x.type === 'UN' && x.theater === 'ukraine_front'));
  assert.ok(c('US imposes new sanctions on Russia over Putin war').some(x => x.type === 'SANCTION' && x.theater === 'ukraine_front'));
  assert.ok(c('EU imposes new sanctions on Russia').some(x => x.type === 'SANCTION'));
});
test('商業停航、國防產業聚落報導不算事件（12/14 晚巡查）', () => {
  const D = require('../src/collectors/diplomacy');
  const M = require('../src/collectors/mobilization');
  const d = t => D.classify(t).map(c => c.type);
  assert.ok(!d('台灣1航線要停飛了！「載客率僅2成，機票打折也沒用」2/10最後一班， 退費方式一次看').includes('FLIGHTS'));
  assert.ok(!d('Airline to cancel flights to Taipei over weak demand').includes('FLIGHTS'));
  assert.ok(d('Airlines suspend flights to Tehran as tensions rise').includes('FLIGHTS'));
  assert.ok(d('長榮暫停中東航班 因伊朗局勢').includes('FLIGHTS'));
  assert.equal(M.classify('France, Sweden, United Kingdom Stockholm turning into magnet for European defence industry'), null);
  assert.equal(M.classify('Sweden approves record defence budget for 2027')?.type, 'EUPREP');
  assert.equal(M.classify('Poland approves record defense spending for 2027')?.type, 'EUPREP');
});
test('普丁批評制裁、航權許可停飛、外長會議討論制裁、停水、民防檢討不算事件（12/15 巡查）', () => {
  const D = require('../src/collectors/diplomacy');
  const M = require('../src/collectors/mobilization');
  const T = require('../src/collectors/taiwan_civil');
  const d = t => D.classify(t).map(c => c.type);
  assert.ok(!d('Putin blames sanctions against Russia for Europe’s deindustrialisation and rising debt').includes('SANCTION'));
  assert.ok(!d('Putin Criticizes Sanctions Against Russia, Denies Ukraine Invasion in Virtual G20 Remarks').includes('SANCTION'));
  assert.ok(d('EU states agree on new sanctions against Russia, target Moscow’s answer to Starlink').includes('SANCTION'));
  assert.ok(d('UK imposes sanctions on Russia\'s Federal Security Service').includes('SANCTION'));
  assert.ok(!d('Mahan Air halts Tehran flights to Bangkok and Phuket, citing Thai permits').includes('FLIGHTS'));
  assert.ok(!d('Iran’s Mahan Air halts Bangkok, Phuket flights as Thailand withholds permits').includes('FLIGHTS'));
  assert.ok(d('Airlines suspend flights to Tehran as tensions rise').includes('FLIGHTS'));
  assert.ok(!d('Kombos on Israel, Russia Sanctions and Hybrid Attacks at EU Foreign Ministers\' Meeting').includes('DEESC'));
  assert.ok(!d('Morning Roundup: Bettel joins EU talks on Russia sanctions, new euro banknotes to be unveiled, and flexible working hours draft law approved').includes('DEESC'));
  assert.ok(d('Russia confirms three temporary Christmas and New Year ceasefires in Ukraine').includes('DEESC'));
  assert.equal(M.classify('Zamir rejects attempts to draw IDF into political disputes over conscription'), null);
  assert.equal(M.classify('Lessons from the Iran war: Home Front Command revises civil defense policy'), null);
  assert.equal(T.classify('台中近30萬戶明起停水46小時 9區民眾提前備水'), null);
  assert.equal(T.classify('台中近30萬戶停電 變電所爆炸'), 'POWER');
});
test('監獄緊急狀態、反以色列動員評論、日本回嗆北韓、胡塞舊事解說、國內航線停飛、晶片繞道、放棄談判希望不算事件（12/15 晚巡查）', () => {
  const D = require('../src/collectors/diplomacy');
  const M = require('../src/collectors/mobilization');
  const R = require('../src/collectors/regional');
  const d = t => D.classify(t).map(c => c.type);
  const r = t => R.classify(t)?.type || null;
  assert.equal(M.classify('Israel extends prison state of emergency until February 2027'), null);
  assert.equal(M.classify('Israel extends prison state of emergency, allowing continued detention in overcrowded jails'), null);
  assert.equal(M.classify('Russia to declare state of emergency in Taganrog following Ukrainian attack')?.type, 'EMERGENCY');
  assert.equal(M.classify('War Minus the Shooting: Turkish Football and the Politics of Anti-Israel Mobilization'), null);
  assert.equal(M.classify('Israel calls up 50,000 reservists ahead of Lebanon offensive')?.type, 'RESERVE');
  assert.notEqual(r("Japan Fires Back at North Korea over Missile Stationing in Hokkaido: 'North's Nuclear Threat Is Greater'"), 'DPRK_MISSILE');
  assert.equal(r('North Korea fires multiple short-range ballistic missiles toward East Sea, Seoul says'), 'DPRK_MISSILE');
  assert.notEqual(r("Fighter Jets vs Houthi Drones: Why Britain's £3 Billion Aircraft Carrier Couldn't Use Its Own F-35s"), 'HOUTHI');
  assert.notEqual(r('RAF Typhoon Intercepts Houthi Drone Threatening British Aircraft Carrier'), 'HOUTHI');
  assert.equal(r('Yemen’s Houthis Say They Targeted Two Saudi Tankers; Source Says Encelia Hit by Missile'), 'HOUTHI');
  assert.ok(!d('台灣花蓮高花航線走入歷史 華信明年2月停飛、立榮北花線減班').includes('FLIGHTS'));
  assert.ok(d('長榮暫停中東航班 因伊朗局勢').includes('FLIGHTS'));
  assert.ok(!d('美圍堵中國繞道取算力台灣推修法防洗產地違者最高判十年- 財經新聞').includes('SHIP'));
  assert.ok(d('貨櫃輪繞道好望角 避開紅海').includes('SHIP'));
  assert.ok(!d('Iran says it has given up hope for U.S. talks as it claims responsibility for a drone strike in Kuwait').includes('DEESC'));
  assert.ok(d('Russia confirms three temporary Christmas and New Year ceasefires in Ukraine').includes('DEESC'));
});
test('美中俄峰會評論、和談信心蒸發、拿下頓巴斯後才談、拼接標題的沙烏地空襲與對俄制裁、組織犯罪制裁、質疑動員軍艦不算事件（12/16 巡查）', () => {
  const D = require('../src/collectors/diplomacy');
  const M = require('../src/collectors/mobilization');
  const R = require('../src/collectors/regional');
  const dt = t => D.classify(t).map(c => `${c.type} ${c.theater}`);
  const r = t => R.classify(t)?.type || null;
  assert.ok(!dt('Iranian Media Examines the Shenzhen U.S.-China-Russia Summit').includes('DEESC iran_gulf'));
  assert.ok(dt('First Round of U.S.-Iran Talks Concludes, Mediators Say').includes('DEESC iran_gulf'));
  assert.ok(!dt('With Each Pro-Russia Move by Trump, Ukrainians’ Faith in Talks Evaporates').includes('DEESC ukraine_front'));
  assert.ok(!dt('Bloomberg: Putin confident Russia will capture Ukraine’s Donbas by June 2027, will be ready for peace talks after that').includes('DEESC ukraine_front'));
  assert.ok(!dt('Summit live updates: Canada-Mexico-Brazil trade pact, Russia defends war in Ukraine').includes('DEESC ukraine_front'));
  assert.ok(dt('Russia confirms Christmas and New Year ceasefires in Ukraine').includes('DEESC ukraine_front'));
  const g = dt('Israel digs into Oct 7 security failures, EU slaps more sanctions on Russia, UN struggles to agree on new leader');
  assert.ok(!g.includes('SANCTION middle_east') && g.includes('SANCTION europe_security'));
  assert.ok(dt('EU imposes new sanctions on Iran citing supermarket hacks').includes('SANCTION iran_gulf'));
  assert.deepEqual(dt('EU Approves New Sanctions Regime Targeting Organised Crime'), []);
  assert.notEqual(r('Israel kills 29 Palestinians under new PM; Democrats punt on war funding; Saudi strike on hospital in Yemen kills 7'), 'IL_STRIKE');
  assert.equal(r('Israel renews airstrikes and shelling in Lebanon; Supreme Court allows Ten Commandments in schools; 150 RSF fighters killed in Sudan strike'), 'IL_STRIKE');
  assert.equal(r('Israel strikes Hezbollah sites in Lebanon in first attack under new Eisenkot government'), 'IL_STRIKE');
  assert.equal(M.classify('Iranian Defense Minister questions the mobilization of warships despite claims of destroying defensive capabilities'), null);
  assert.equal(M.classify('Iran calls up reservists as US strikes continue')?.type, 'RESERVE');
});
test('北韓飛彈解說稿、以軍打擊真主黨飛彈設施專題、荷莫茲油輪遇襲配胡塞射沙烏地、馬祖船班不中斷不算事件（12/16 晚巡查）', () => {
  const R = require('../src/collectors/regional');
  const C = require('../src/collectors/taiwan_civil');
  const r = t => R.classify(t)?.type || null;
  assert.notEqual(r('KN08, North Korea’s Intercontinental Ballistic Missile, Ready to Launch'), 'DPRK_MISSILE');
  assert.equal(r('North Korea fires at least one ballistic missile'), 'DPRK_MISSILE');
  assert.notEqual(r("Inside Hezbollah's major underground missile complex Israel struck deep in Lebanon"), 'LB_ROCKETS');
  assert.equal(r('Hezbollah fires rockets at northern Israel'), 'LB_ROCKETS');
  assert.notEqual(r('Saudi Arabia intercepts Houthi missile as tanker reports Strait of Hormuz attack'), 'HOUTHI');
  assert.equal(r('Houthis attack tanker in Red Sea'), 'HOUTHI');
  assert.notEqual(C.classify('南北海運接手馬祖小三通！南竿－琅岐航線12月替代船班不中斷 守住兩岸海上交通'), 'ISLANDS');
  assert.equal(C.classify('馬祖小三通船班無預警停駛'), 'ISLANDS');
});
test('媒體影片庫的舊聯合國譴責影片不算國際組織行動（12/17 巡查）', () => {
  const D = require('../src/collectors/diplomacy');
  const d = t => D.classify(t).map(c => c.type);
  assert.ok(!d('Video: UN: ‘Strongly condemn’ North Korea nuke test').includes('UN'));
  assert.ok(d('UN Security Council condemns North Korea nuclear test').includes('UN'));
  assert.ok(d('France circulates final Lebanon resolution eyeing Thursday UN vote').includes('UN'));
});
test('真主黨引用 1701 號決議、伊朗恢復網路、喬治亞油價、全球儲油專欄、義大利資料中心防駭不算事件（12/17 晚巡查）', () => {
  const D = require('../src/collectors/diplomacy');
  const M = require('../src/collectors/mobilization');
  const d = t => D.classify(t).map(c => c.type);
  const m = t => M.classify(t)?.type || null;
  assert.ok(!d('Hezbollah warns any force deployed to Lebanon outside UN Resolution 1701 will be deemed occupiers').includes('UN'));
  assert.ok(!d('Hezbollah MP: Protests in Lebanon to escalate; any force deployed outside UN Resolution 1701 is occupying force').includes('UN'));
  assert.ok(d('Olabi says UNDOF attack exposes Israeli claims, Security Council to meet Thursday').includes('UN'));
  assert.ok(d('UN Security Council votes on Resolution 2810 on Lebanon peacekeepers').includes('UN'));
  assert.notEqual(m('Iran restores Google access following internet shutdown'), 'EMERGENCY');
  assert.equal(m('Iran imposes nationwide internet shutdown'), 'EMERGENCY');
  assert.notEqual(m('Russian export ban threatens fuel hike in Georgia'), 'STOCKPILE');
  assert.notEqual(m('Iran War Triggers Global Race to Build Oil Reserves: Bousso'), 'STOCKPILE');
  assert.notEqual(m('歐盟敲定數位歐元立法 義大利資料中心全面備戰防駭'), 'EUPREP');
  assert.equal(m('Poland will spend nearly $4.1 billion on the construction of bomb shelters due to the threat from Russia'), 'EUPREP');
});
test('盧卡申科假設性動員 70 萬人的警告不算後備召集（12/18 巡查）', () => {
  const M = require('../src/collectors/mobilization');
  const m = t => M.classify(t)?.type || null;
  assert.notEqual(m('Lukashenko Announces Readiness to Mobilize 700,000 People'), 'RESERVE');
  assert.notEqual(m('Lukashenko Warns of Launching Oreshnik Missiles and Mobilizing 700,000 Troops if NATO Attacks'), 'RESERVE');
  assert.equal(m('Lukashenko orders call-up of reservists for snap military drills'), 'RESERVE');
  assert.equal(m('Belarus announces partial mobilization of 50,000 reservists'), 'RESERVE');
});
test('斷交代價評論、戰時經濟評析、工廠爆炸衝擊重新武裝不算事件（12/18 晚巡查）', () => {
  const D = require('../src/collectors/diplomacy');
  const M = require('../src/collectors/mobilization');
  const d = t => D.classify(t).map(c => c.type);
  const m = t => M.classify(t)?.type || null;
  assert.ok(!d('斷交台灣代價太高！專家曝投靠中國現實好殘酷').includes('DIPLO'));
  assert.ok(d('宏都拉斯宣布與台灣斷交').includes('DIPLO'));
  assert.ok(d('Poland expels Russian diplomats over sabotage').includes('DIPLO'));
  assert.notEqual(m('伊朗舊石油貨款或明年初耗盡，戰時經濟支撐體系面臨考驗'), 'EMERGENCY');
  assert.equal(m('伊朗宣布全國進入戰時經濟體制'), 'EMERGENCY');
  assert.notEqual(m('Serbian Explosions Shake Europe’s Effort to Rearm'), 'EUPREP');
  assert.equal(m('Poland will spend nearly $4.1 billion on the construction of bomb shelters due to the threat from Russia'), 'EUPREP');
});
test('外長訪問與抗議、律所舊文、聽證會、停火前攻擊、美國黑名單不算新事件（12/19 巡查）', () => {
  const D = require('../src/collectors/diplomacy');
  const R = require('../src/collectors/regional');
  const M = require('../src/collectors/mobilization');
  const C = require('../src/collectors/taiwan_civil');
  const d = t => D.classify(t).map(c => c.type);
  const r = t => R.classify(t)?.type || null;
  const m = t => M.classify(t)?.type || null;
  for (const t of ["Nepal's FM leaves for Syria, Israel to assess strike on Nepali peacekeepers", 'Protesters target Israeli embassy in Nepal over Syria strike',
    'Displaced by Israel’s Strikes in Lebanon, Migrant Workers Help Each Other Survive', 'Nepal condemns Israeli strike that killed four of its UN peacekeepers in Syria, demands probe']) assert.equal(r(t), null, t);
  for (const t of ['Israeli strike kills four UN peacekeepers in Syria', 'Israel launches airstrikes on 3 areas in southern Lebanon in fresh ceasefire violations',
    'Lebanon condemns Israeli airstrike that killed five in Tyre']) assert.equal(r(t), 'IL_STRIKE', t);
  assert.equal(r('North Korea Remains Silent in State Media After Three Missile Launches This Month'), null);
  assert.equal(r("North Korea's Kim Visits Munitions Factory on Day of Missile Launches, Highlights Inspection Tour"), null);
  assert.equal(r('North Korea fires ballistic missiles off its west coast'), 'DPRK_MISSILE');
  assert.equal(r('Suspected Houthi strike ignites tanker near Djibouti; 2 Indian crew missing'), 'HOUTHI');
  const nk = 'North Korea launches multiple close-range ballistic missiles toward Yellow Sea';
  const now = Date.parse('2026-12-19T02:00:00Z');
  const ev = R.buildEvents([{ title: '\u200b' + nk, url: 'https://a.example/1', publisher: 'Stars and Stripes', publishedAt: '2026-12-16T03:00:00Z' },
    { title: nk, url: 'https://b.example/2', publisher: 'Stripes Korea', publishedAt: '2026-12-18T03:00:00Z' }], now);
  assert.deepEqual(ev.map(e => e.date), ['2026-12-16']);
  for (const t of ['US-Russia Talks Needed to End War in Ukraine, Rep. Luna says', 'Zelenskyy attends the EU summit after the largest Russia-Ukraine prisoner swap',
    'Russia Says Ukraine Attacks Crimean Bridge Before Ceasefire', '俄羅斯稱烏克蘭在臨時停火前襲擊克里米亞大橋',
    '川習四會談台灣議題 學者：北京藉通稿操作疑美論', '中方稱川習四會談台灣議題 川普：幾乎沒討論台灣']) assert.ok(!d(t).includes('DEESC'), t);
  for (const t of ['Ukraine backs 16-day holiday ceasefire, but Russia has yet to respond - Zelenskyy', 'Russia says holiday ceasefires with Ukraine will extend to Black Sea',
    'Egypt discusses reviving US-Iran talks with Pakistan']) assert.ok(d(t).includes('DEESC'), t);
  assert.ok(!d('美商務部將全球47個實體列入黑名單！台灣10家企業、2名個人上榜| 全球財經| 全球').includes('CNTW'));
  assert.ok(!d('商務部：中美關稅休戰協議將進一步延期 (15:34) - 20261217 - 兩岸').includes('CNTW'));
  assert.ok(d('中國商務部將8家台灣企業列入出口管制清單').includes('CNTW'));
  assert.ok(!d('Japan warned to ‘stop crossing the line’ after it signs Taiwan economic pact').includes('ARMS'));
  assert.ok(d('Trump signs Taiwan Relations Reinforcement Act into law').includes('ARMS'));
  assert.ok(!d('Former German Chancellor Schröder, a Putin ally, quits Russian board after EU imposes new sanctions').includes('SANCTION'));
  assert.ok(d('EU adopts 22nd package of sanctions against Russia').includes('SANCTION'));
  const old = { title: 'U.S. Imposes New Sanctions On Russia Targeting Sovereign Debt', url: 'https://c.example/3', publishedAt: '2026-12-18T03:00:00Z' };
  assert.equal(D.buildEvents([{ ...old, publisher: 'Legal 500' }], now).length, 0);
  assert.ok(D.buildEvents([{ ...old, publisher: 'Reuters' }], now).length > 0);
  assert.equal(m('Lukashenko Announces Potential Mobilization of 700,000 and Readiness to Deploy Missile System Amid NATO Threats'), null);
  assert.equal(m('In Italy, a new generation of peace activists pushes back as European countries rearm'), null);
  assert.equal(m('Bundesrat approves Germany\'s 2027 budget, defense spending to reach record high'), 'EUPREP');
  assert.notEqual(C.classify('寒潮襲閩兩“小三通”停航'), 'ISLANDS');
  assert.equal(C.classify('金門小三通停航 船班暫停'), 'ISLANDS');
  for (const t of ['Lutnick Misleads on Chip Export Controls in Senate Hearing', '美光示警出口管制和中國需求疲弱 記憶體晶片市場承壓', '川普談晶片出口管制 才說「台灣製造」下一句又說是「中國製造」']) assert.equal(C.classify(t), null, t);
  for (const t of ['US Adds 47 Entities to Export Controls to Block Chip Diversions to China', 'US tightens export controls on chip design software tied to TSMC’s A16 node']) assert.equal(C.classify(t), 'CHIPS', t);
});
test('疫病旅遊警示、爆胎取消航班、淡化會談、哨所遭擊調查、舊稿重標日期不算新事件（12/19 晚巡查）', () => {
  const D = require('../src/collectors/diplomacy');
  const R = require('../src/collectors/regional');
  const C = require('../src/collectors/taiwan_civil');
  const d = t => D.classify(t).map(c => c.type);
  const r = t => R.classify(t)?.type || null;
  for (const t of ['中國再現MERS病例 3人確診1死 台灣升級旅遊警示',
    'Philippine Airlines (PAL) canceled flight PR110 from Manila to Guam on Dec. 18, after two aircraft tires lost pressure while taxiing, with foreign object debris',
    'Trump plays down Taiwan talks with Xi', 'Trump plays down Taiwan talks with Xi Jinping, seeks defence bill to ‘finish the job’ in Iran',
    '12/19國際晚報｜川普改口稱台灣晶片「中國製造」、美黑名單列台灣10企業2個人、日經指日方勸阻川賴通話| 國際中心| 新聞',
    "Testing Putin's Patience? Ukraine Hammers Crimean Bridge Right Before Trump's Christmas Ceasefire | Videos",
    'Iran is Seeking New Ways to Evade U.S. Sanctions. It Has Reportedly Been Resorting to Gold.', 'Iran Condemns New U.S. Sanctions, Calls Them ‘Economic Terrorism’',
    'Binance Restricts Transfers With 16 Providers Under New EU Sanctions', 'EU Sanctions Against Russia Force World Aquatics to Advance Every Team to Finals',
    'KuCoin Global to fight EU transaction ban in new Russia sanctions package', '川普談晶片出口管制 才說「台灣製造」下一句又說是「中國製造」',
    "Hezbollah condemns UN resolution on Lebanon as 'extremely dangerous turning point'", 'Lebanon cautiously welcomes UN resolution on phased peacekeeper withdrawal',
    'UN Security Council convenes for emergency meeting after US-Israel strike on Iran', 'China sanctions 20 US firms over Taiwan arms sales', 'US will extend its ceasefire with Iran']) assert.deepEqual(d(t), [], t);
  assert.ok(d('美國國務院對台灣升級旅遊警示 籲公民儘速離境').includes('EVAC'));
  assert.ok(d('Airlines suspend flights to Manila after South China Sea clash with China').includes('FLIGHTS'));
  assert.ok(d('Egypt FM says he discussed resuming US-Iran talks with Pakistani counterpart').includes('DEESC'));
  assert.ok(d('US imposes new Iran sanctions, removes nine tankers from blacklist').includes('SANCTION'));
  assert.ok(d('EU Adopts New Russia Sanctions, Extending Economic Measures Through 2029').includes('SANCTION'));
  assert.ok(d('UN Security Council adopts resolution on gradual withdrawal of peacekeepers from Lebanon').includes('UN'));
  assert.ok(d('China sanctions 8 US defense firms over new Taiwan arms package').includes('CNTW'));
  for (const t of ['Israel attributes UN base strike in Syria to data entry error', 'Firing miscalculations led to deadly strike on UN peacekeepers in Syria, IDF probe finds',
    'Israel says error in ‘preventive firing’ aimed at infiltration routes caused deadly Syria strike', 'IDF to review artillery protocols following fatal strike in Syria',
    "World: Hezbollah fire rockets into Israel as UN warns of 'ca"]) assert.equal(r(t), null, t);
  for (const t of ['Two said killed in Israeli drone strike near buffer zone in southern Lebanon', 'Israeli strike kills two in southern Lebanon: state media',
    '以色列無人機空襲黎巴嫩南部 軍方證實擊斃2名真主黨成員']) assert.equal(r(t), 'IL_STRIKE', t);
  for (const t of ['紐時：黃仁勳曾施壓拜登政府 要求放寬晶片出口管制', 'Despite Export Restrictions, Chinese Companies Continue to Buy NVIDIA AI Chips',
    'Export Controls Aren’t Keeping AI Chips From China', '談出口管制 川普多次將台灣晶片說是「中國製造」白宮說話了']) assert.equal(C.classify(t), null, t);
  assert.equal(C.classify('美國擴大晶片出口管制，台灣10家企業、2人入列 智邦英文名出現在華運別名欄'), 'CHIPS');
});
test('LINE TODAY 討論牆重標日期的舊停電稿不算新停電（12/19 晚巡查）', () => {
  const { newsEvents } = require('../src/collectors/taiwan_infra');
  const now = Date.parse('2026-12-19T02:00:00Z');
  const ev = title => newsEvents('POWER', [{ title, url: 'https://a.example/1', publisher: 'LINE TODAY', publishedAt: '2026-12-18T01:31:49Z' }], now).length;
  assert.equal(ev('討論牆 | 凱米過境台南一度逾5萬戶停電 山區沿海8千餘戶待修'), 0);
  assert.equal(ev('台南變電所故障 逾5萬戶停電'), 1);
});
test('要求調查、企業配合制裁、會後說明、舊聞重標日期、郵包延誤不算新事件（12/20 巡查）', () => {
  const D = require('../src/collectors/diplomacy');
  const R = require('../src/collectors/regional');
  const M = require('../src/collectors/mobilization');
  const C = require('../src/collectors/taiwan_civil');
  const d = t => D.classify(t).map(c => c.type);
  const r = t => R.classify(t)?.type || null;
  const m = t => M.classify(t)?.type || null;
  for (const t of ['China sanctions 9 US defence firms in response to Taiwan sales', 'Trump says Taiwan barely discussed at Xi meet',
    'US Confirms Taiwan, Chip Policies Unchanged After Trump–Xi Meeting', 'Smart Look At The Week Ahead: China LPR, Inflation, Ukraine-Russia Ceasefire',
    'Hyperliquid Blocks KuCoin-Linked Wallets Following New EU Sanctions on Russia', 'Binance Halts KuCoin Transactions Under New EU Sanctions on Russia',
    'SMM Aluminum Flash News | Aughinish Alumina to Submit Quarterly Reports on Exports to Russia Under New EU Sanctions',
    'UN Security Council defers vote to Friday on a French proposal to extend Lebanon mission',
    'Beirut pressed Moscow, Beijing to endorse UN resolution giving political cover to Israeli occupation']) assert.deepEqual(d(t), [], t);
  assert.ok(d('China sanctions 8 US defense firms over new Taiwan arms package').includes('CNTW'));
  assert.ok(d('Egypt discusses reviving US-Iran talks with Pakistan').includes('DEESC'));
  assert.ok(d('Ukraine backs 16-day holiday ceasefire, but Russia has yet to respond - Zelenskyy').includes('DEESC'));
  assert.ok(d('EU Hits Kyrgyzstan With First Countrywide Crypto Ban in New Russia Sanctions').includes('SANCTION'));
  assert.ok(d('EU Adopts New Russia Sanctions, Extending Economic Measures Through 2029').includes('SANCTION'));
  assert.ok(d('UN Security Council votes to phase UNIFIL out of Lebanon through 2027').includes('UN'));
  for (const t of ['Syria urges investigation into deadly Israeli strike on UN personnel', 'Nepal, Syria demand independent UN probe of Israeli strike that killed four peacekeepers',
    'Syria and Nepal Demand UN Probe Into Deadly Israeli Strike', 'Berri condemns Syria strike, accuses Israel of ongoing crimes including in Lebanon',
    'Israel Kills Four Nepalese Peacekeepers in Syria Artillery Strike: how 61 outlets split', '彭博：傳北京放行飛彈零件 換胡塞放過油輪',
    'Iran says two more tankers hit Hormuz mines; Houthis threaten Saudi Red Sea ports']) assert.equal(r(t), null, t);
  for (const t of ['Israeli strike kills two in southern Lebanon', 'WATCH: IDF airstrike eliminates two Hezbollah terrorists on motorcycle']) assert.equal(r(t), 'IL_STRIKE', t);
  for (const t of ['Attack Sinks Tanker in Gulf of Aden; Houthis Suspected of Being Behind It', 'Suspected Houthi strike ignites tanker near Djibouti; 2 Indian crew missing']) assert.equal(r(t), 'HOUTHI', t);
  for (const t of ['Belarus can mobilize 700,000 personnel quickly, says Lukashenka',
    "Russia's 'hidden' draft: Forced mobilization already underway, monthly losses could reach 100,000 in 2027, drone chief says"]) assert.equal(m(t), null, t);
  assert.equal(m('Belarus calls up reservists for snap military training'), 'RESERVE');
  assert.equal(m('Putin signs decree on mobilization of 300,000 reservists'), 'RESERVE');
  for (const t of ['新臺馬輪連續停航 馬祖郵包延誤引發關切', 'Chinese chipmakers explore alternative technologies to counter US export controls', 'Chinese firms seek ways around US AI chip restrictions',
    'Cramer Presses Commerce Secretary Lutnick on China Chip Diversion, Export Control Enforcement and Accountability']) assert.equal(C.classify(t), null, t);
  assert.equal(C.classify('金門小三通停航 船班暫停'), 'ISLANDS');
  assert.equal(C.classify('US Adds 47 Entities to Export Controls to Block Chip Diversions to China'), 'CHIPS');
});
test('胡塞威脅與陸上目標、美以磋商、徵兵辯論、管制談論、舊稿重標日期的媒體不算新事件（12/20 晚巡查）', () => {
  const D = require('../src/collectors/diplomacy');
  const R = require('../src/collectors/regional');
  const M = require('../src/collectors/mobilization');
  const C = require('../src/collectors/taiwan_civil');
  const P = require('../src/collectors/publishers');
  const d = t => D.classify(t).map(c => `${c.type}|${c.theater}`);
  const r = t => R.classify(t)?.type || null;
  const m = t => M.classify(t)?.type || null;
  for (const t of ['紅海航運再拉警報！胡塞威脅攻擊沙烏地港口 要求各國船隻撤出', 'Houthi drone hits Jeddah gas firm while tanker blasts rock Hormuz | Daily Sabah',
    'Israeli strikes undermine efforts to prevent escalation: Lebanon']) assert.equal(r(t), null, t);
  for (const t of ['胡塞飛彈擊中紅海油輪 威脅攻擊更多船隻', 'Houthi missile hits tanker in Red Sea while tanker blasts rock Hormuz', 'Suspected Houthi attack sets tanker ablaze off Djibouti; 2 Indians missing']) assert.equal(r(t), 'HOUTHI', t);
  assert.equal(r('Israeli strike kills two in southern Lebanon'), 'IL_STRIKE');
  for (const t of ['Iran tensions, Gaza disarmament on agenda as Eisenkot prepares for first Trump meeting',
    'Huckabee talks US-Israel ties, Iran, Eisenkot’s visit, Holy Land Christians and more']) assert.ok(!d(t).includes('DEESC|iran_gulf'), t);
  assert.ok(d('Trump and Netanyahu discuss US-Iran talks in phone call').includes('DEESC|iran_gulf'));
  assert.ok(d('Egypt FM says he discussed resuming US-Iran talks with Pakistani counterpart').includes('DEESC|iran_gulf'));
  assert.deepEqual(d('Europe’s spy agencies hold back Ukraine intel from US over Russia talks: Report'), []);
  assert.ok(d('Macron calls for Ukraine-Russia truce to be extended to Black Sea').includes('DEESC|ukraine_front'));
  assert.equal(m('Israel Faces 15,000-Soldier Shortage as Conscription Debate Intensifies'), null);
  assert.equal(m('Israel calls up 60,000 reservists for Lebanon operation'), 'RESERVE');
  for (const t of ['Bill Gates calls US NVIDIA chip restrictions laughable and ineffective', '特朗普回應美國先進半導體出口管制問題',
    '鴻海（2317）旗下鴻佰傳輝達晶片失竊，營運與出口管制有何影響？']) assert.equal(C.classify(t), null, t);
  assert.equal(C.classify('美增列47對象出口管制 防堵先進晶片流「中」'), 'CHIPS');
  const it = (publisher, i) => ({ publisher, title: `North Korea fires missile ${i}`, url: `https://a.example/${i}` });
  assert.deepEqual(P.independentPublishers([it('New Age BD', 1), it('Yeni Safak English', 2), it('Reuters', 3)]), ['Reuters']);
});
test('人物側寫（Who is…？）不算降溫訊號（12/21 巡查）', () => {
  const D = require('../src/collectors/diplomacy');
  const d = t => D.classify(t).map(c => `${c.type}|${c.theater}`);
  assert.ok(!d("Who Is Gaurav Srivastava? Indian-Origin 'Conman' At Centre of Trump's Iran Talks").includes('DEESC|iran_gulf'));
  assert.ok(d('Egypt discusses reviving US-Iran talks with Pakistan').includes('DEESC|iran_gulf'));
});
test('評論、第三國配合制裁、要求更多制裁、停火前戰火、談判發言不算（12/21 晚巡查）', () => {
  const D = require('../src/collectors/diplomacy');
  const d = t => D.classify(t).map(c => `${c.type}|${c.theater}`);
  assert.ok(!d('Stevan Gajić: Serbian tragedy being used to push Belgrade into NATO and impose sanctions on Russia - EXCLUSIVE').some(x => x.startsWith('SANCTION')));
  assert.ok(!d('Kyrgyzstan moves to suspend crypto licenses following new EU sanctions over Russia').some(x => x.startsWith('SANCTION')));
  assert.ok(!d('Zelenskyy: We Will Continue Seeking US Support and Tougher Sanctions on Russia').some(x => x.startsWith('SANCTION')));
  assert.ok(!d('耶誕停火前戰火未歇！烏克蘭再攻克里米亞大橋 俄軍攻擊造成烏克蘭逾4萬戶家庭斷電').includes('DEESC|ukraine_front'));
  assert.ok(!d('Hezbollah chief thanks Iran for support, says Tehran prioritized Lebanon in US talks').includes('DEESC|iran_gulf'));
  assert.ok(d('EU adopts new Russia sanctions package targeting athletes, crypto').includes('SANCTION|europe_security'));
  assert.ok(d('US imposes new sanctions on Russia over Ukraine war').some(x => x.startsWith('SANCTION')));
  assert.ok(d('Pope Leo XIV welcomes Russia-Ukraine ceasefire: May it return to lasting peace').includes('DEESC|ukraine_front'));
  assert.ok(d('Egypt discusses reviving US-Iran talks with Pakistan').includes('DEESC|iran_gulf'));
});
test('卸任官員預測與俄方情報說法不算降溫或歐洲備戰（12/22 巡查）', () => {
  const D = require('../src/collectors/diplomacy');
  const M = require('../src/collectors/mobilization');
  const d = t => D.classify(t).map(c => `${c.type}|${c.theater}`);
  const m = t => M.classify(t)?.type || null;
  assert.ok(!d('Putin could be forced into ceasefire talks next spring: ex-US envoy').includes('DEESC|ukraine_front'));
  assert.ok(d('Pope Leo XIV welcomes Russia-Ukraine ceasefire: May it return to lasting peace').includes('DEESC|ukraine_front'));
  assert.ok(d('Macron calls for Ukraine-Russia truce to be extended to Black Sea').includes('DEESC|ukraine_front'));
  assert.equal(m('European rearmament drive is failing – Russian intel'), null);
  assert.equal(m('俄情報首腦指歐洲擬2030年前全面備戰'), null);
  assert.equal(m('Germany Makes Reservist Training Mandatory in Russia War Preparations'), 'EUPREP');
});
test('評論稿、政黨動員、分析師推測、民兵指控不算備戰／動員／以軍空襲（12/22 晚巡查）', () => {
  const M = require('../src/collectors/mobilization');
  const R = require('../src/collectors/regional');
  const m = t => M.classify(t)?.type || null;
  const r = t => R.classify(t)?.type || null;
  assert.equal(m("Naryshkin Says Europe’s Rearmament Drive Faces Major Setbacks"), null);
  assert.equal(m("Europe’s Rearmament Risks Leaving Local Communities to Bear the Costs: Report"), null);
  assert.equal(m("Adam Tooze: Germany's Rearmament Is About to Open a Spending Gap With France Bigger Than Any Since Hitler"), null);
  assert.equal(m('The second front in Europe’s rearmament'), null);
  assert.equal(m("Israel’s national camp mobilizes against Eisenkot"), null);
  assert.equal(m('Putin fears declaring new mobilization in Russia – defense analyst'), null);
  assert.equal(m('Bundesrat approves Germany\'s 2027 budget, defense spending to reach record high'), 'EUPREP');
  assert.equal(m('Germany Makes Reservist Training Mandatory in Russia War Preparations'), 'EUPREP');
  assert.equal(m('Russia announces new mobilization of 300,000 reservists'), 'RESERVE');
  assert.notEqual(r('Kataib Hezbollah blames US, Israel for Iraq drone strike'), 'IL_STRIKE');
  assert.notEqual(r("Iraq’s Kataib Hezbollah blames US, Israel for deadly drone strike"), 'IL_STRIKE');
  assert.equal(r('Israeli strike kills two in southern Lebanon'), 'IL_STRIKE');
  assert.equal(r('Israel strikes 12 Syrian and Iranian targets in Syria'), 'IL_STRIKE');
});
test('新聞分類二次確認：檢查格式、同標題只留最新、只列現行規則仍命中的疑似誤判', () => {
  const CR = require('../src/classifier_review');
  const now = Date.parse('2026-12-22T12:00:00Z');
  const r = (o) => ({ collector: 'regional', type: 'HOUTHI', title: 'Fighter Jets vs Houthi Drones: Why the Red Sea matters', verdict: 'FALSE_POSITIVE', reason: '解說稿，不是新的胡塞攻擊船隻事件', reviewedAt: '2026-12-22T00:00:00Z', runner: 'cloud-military-deep-dive', ...o });
  assert.deepStrictEqual(CR.validate({ reviews: [r()] }, now), []);
  assert.ok(CR.validate({ reviews: [r({ verdict: 'MAYBE' })] }, now).length);
  assert.ok(CR.validate({ reviews: [r({ reason: '' })] }, now).length);
  assert.deepStrictEqual(CR.validate({ reviews: [r({ verdict: 'OK', reason: undefined })] }, now), []);
  const kept = CR.prune([r({ reviewedAt: '2026-12-20T00:00:00Z', verdict: 'UNSURE' }), r(), r({ title: 'old', reviewedAt: '2026-11-01T00:00:00Z' })], now);
  assert.strictEqual(kept.length, 1); assert.strictEqual(kept[0].verdict, 'FALSE_POSITIVE');
  assert.strictEqual(CR.lookup(kept, 'Fighter Jets vs Houthi Drones: Why the Red Sea matters - Some Outlet')?.verdict, 'FALSE_POSITIVE');
  const fake = { classify: t => (/Houthi/.test(t) ? { type: 'HOUTHI' } : null) };
  assert.strictEqual(CR.unresolved([r()], now, () => fake).length, 1);
  assert.strictEqual(CR.unresolved([r()], now, () => ({ classify: () => null })).length, 0, '規則修好後不再提醒');
});
test('市場 12/22 稽核：已收盤的最後一根日線是空值時，用小時線該時段最後成交補；盤中價不算', async () => {
  const { fetchSeries } = require('../src/collectors/markets');
  const day = 86400, base = Date.parse('2026-12-17T05:00:00Z') / 1000, ts = [0, 1, 2, 3].map(i => base + i * day);
  const reg = { start: ts[3] - 6 * 3600, end: ts[3] + 17 * 3600 };
  const fetchImpl = async url => ({ ok: true, json: async () => (/interval=1h/.test(url)
    ? { chart: { result: [{ timestamp: [ts[2] + 3600, ts[2] + 10 * 3600, ts[3] - 5 * 3600], indicators: { quote: [{ close: [88.9, 88.73, 87.0] }] } }] } }
    : { chart: { result: [{ timestamp: ts, indicators: { quote: [{ close: [89.66, 90.02, null, 87.5] }] }, meta: { currentTradingPeriod: { regular: reg } } }] } }) });
  const s = await fetchSeries('BZ=F', fetchImpl, (ts[3] - 3 * 3600) * 1000);
  assert.deepEqual(s.map(p => p.c), [89.66, 90.02, 88.73], '盤中那根拿掉，空值用開盤前最後一筆小時線補');
});
test('12/23 巡查：油價行情稿、BigGo 兩版、以軍空襲多項表態、制裁體育新聞、停火前升溫、全年升空統計都不是新事件', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), N = require('../src/collectors/nato_flank'), P = require('../src/collectors/publishers');
  const r = t => (R.classify(t) || {}).type, d = t => D.classify(t).map(c => c.type);
  // 胡塞：油價／ETF 行情稿不算新的攻擊；真的攻擊仍算
  assert.notEqual(r('Oil ETF Rallies as Houthi Strikes on Saudi Energy Sites and Tanker Attack Stoke Supply Fears'), 'HOUTHI');
  assert.notEqual(r('胡塞武裝攻擊沙烏地能源設施、油輪遇襲引發供應憂慮，美國石油基金ETF大漲'), 'HOUTHI');
  assert.equal(r('Brent Crude Tops $93 on Houthi Strike Claims and Reported Tanker Fires Near Hormuz'), undefined);
  assert.equal(r('〈能源盤後〉荷姆茲再傳船隻遇襲！原油漲震盪收高 布油守住90美元'), undefined);
  assert.equal(r('Houthis hit tanker off key Saudi Arabian oil terminal in Red Sea'), 'HOUTHI');
  assert.equal(r('Watch: Suspected Houthi attack sets tanker ablaze off Djibouti; 2 Indians missing'), 'HOUTHI');
  assert.equal(r('UKMTO confirms tanker hit by projectile near Iraq’s Basra oil terminal'), 'GULF_SHIP');
  assert.equal(r('Qatar announces LNG tanker struck in Persian Gulf'), 'GULF_SHIP');
  // BigGo Finance 與 BigGo 財經是同一家
  assert.deepEqual(P.independentPublishers([{ publisher: 'BigGo Finance', title: 'a' }, { publisher: 'BigGo 財經', title: 'b' }, { publisher: 'Reuters', title: 'c' }]), ['BigGo Finance', 'Reuters']);
  // 以軍空襲：民兵指控、專題、美軍空襲主詞錯置、外長討論舊事件、調查呼聲、附條件威脅
  for (const t of ["Iraqi Militias: US, Israel Behind Strike, We'll Retaliate", 'Israeli strikes on South Lebanon’s water threaten local farmers’ livelihoods',
    '美空襲伊拉克釀4死德黑蘭轟「恐怖襲擊」 以色列新總理訪美前夕中東局勢驟然升級- 國際', 'Jordan’s foreign minister, Nepali counterpart discuss Israeli strike on UN position in southern Syria',
    '以色列在敘利亞對聯合國維和部隊的致命打擊 引發廣泛調查呼聲', "Israel Threatens to 'Strike Hard' if Hezbollah Seizes Lebanese State Institutions"]) assert.notEqual(r(t), 'IL_STRIKE', t);
  for (const t of ['Israeli drones hit homes in southern Lebanon as warplanes strike Bint Jbeil district', 'IDF jets strike village of Nabatieh al-Fawqa in southern Lebanon',
    'Israel bombs Beirut suburbs, first near capital in weeks, as ceasefire fails', '以軍空襲黎巴嫩南部釀2死']) assert.equal(r(t), 'IL_STRIKE', t);
  // 制裁：擊劍賽事移出歐洲、歐盟反對美國晶片管制
  assert.ok(!d('Fencing events moved from Europe over EU sanctions on Russia').includes('SANCTION'));
  assert.ok(!d('Five EU countries have lost the right to host fencing tournaments because of sanctions against Russia and Belarus').includes('SANCTION'));
  assert.ok(!d('EU Pushes Back Against New US Export Controls on AI Chips').includes('SANCTION'));
  assert.ok(d('New EU sanctions against Russia hit financial firms in Central Asia').includes('SANCTION'));
  // 降溫：停火前加強攻勢是升溫
  for (const t of ['Russia steps up offensive on Ukraine ahead of ceasefire', 'Russia and Ukraine Target Bridges Ahead of Christmas Ceasefire',
    'Russia and Ukraine intensify fighting ahead of planned Christmas ceasefire', '聖誕停火生效前數小時 俄羅斯飛彈夜襲烏克蘭釀7死']) assert.ok(!d(t).includes('DEESC'), t);
  assert.ok(d('Ukraine and Russia discuss three holiday ceasefire periods').includes('DEESC'));
  assert.ok(d('Donald Trump announces a third Russia-Ukraine ceasefire covering December 24 through 26').includes('DEESC'));
  // 北約：全年升空次數統計不是新的緊急升空
  assert.equal(N.classify('Drone incidents: Romania has scrambled military aircraft 117 times in 2026'), null);
  assert.equal(N.classify('NATO fighter jets scrambled as Romania blames Russia for Black Sea drone attacks'), 'RESPONSE');
});
test('12/23 晚巡查：拒絕斷交、停火前轟炸、美以磋商、舊事件後續與評論都不是新事件；大紀元兩版算一家', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), M = require('../src/collectors/mobilization'), C = require('../src/collectors/taiwan_civil'), P = require('../src/collectors/publishers');
  const d = t => D.classify(t).map(c => c.type + '|' + c.theater), r = t => (R.classify(t) || {}).type;
  for (const t of ['帛琉總統反駁中國斷交要求：以與台灣為夥伴為榮', '耶誕停火前夕俄羅斯狂轟烏克蘭 釀至少19死數十傷', '俄軍耶誕停火前猛轟烏克蘭 射近30枚彈道飛彈致逾33萬人斷電',
    'Russian strikes kill at least 10 in Ukraine on eve of Christmas ceasefire', 'Russia pummels Ukraine hours before Christmas ceasefire',
    'Trump and Israel\'s Eisenkot meet to discuss Iran, Gaza and Syria in their first face-to-face talks', 'Trump, Israel’s new leader to test ties in first talks on Iran, Gaza',
    'Live - Trump welcomes Eisenkot to Mar-a-Lago for first talks with Iran in focus', 'Trump meets new Israeli PM in first talks, with Gaza peace plan and Iran in focus', 'Globe at a glance: From Trump-Eisenkot talks to US-Iran tensions and AI chip curbs',
    'Kremlin hopes for trilateral Ukraine talks after New Year holidays', 'Trump talks possibility of military action against Iran', 'Lack of Iran-US talks raises risk of return to war',
    'Zelensky Expands ‘Long-Range Sanctions’ Against Russia’s War Machine, Hails Russian Missile Plant Strikes', 'Iran denounces new US sanctions as ‘sign of hostility’',
    'UN reports ‘clear progress’ in talks with Iran on Strait of Hormuz mechanism', '國防院：荷姆茲保費飆24倍 中國恐仿對台']) assert.deepEqual(d(t), [], t);
  assert.ok(d('諾魯宣布與台灣斷交 轉與中國建交').includes('DIPLO|taiwan_strait'));
  for (const t of ['Kremlin Confirms Ukraine Holiday Ceasefire After Bridge Strikes', '烏美元首電話討論節日停火安排 俄羅斯指克里米亞大橋遇襲不影響停火立場', '俄羅斯確認下週舉行俄美烏三方會談']) assert.ok(d(t).includes('DEESC|ukraine_front'), t);
  assert.ok(d('US and Iran hold talks in Oman on nuclear deal').includes('DEESC|iran_gulf'));
  assert.ok(d('Israel, Hamas agree to Gaza ceasefire talks as Trump hosts Netanyahu').includes('DEESC|middle_east'));
  assert.ok(d('US Imposes New Sanctions on Iran’s Oil Trade').includes('SANCTION|iran_gulf'));
  assert.ok(d('Russia, China veto UN Security Council resolution on Strait of Hormuz').includes('UN|iran_gulf')); // 原標題是 2026-04 舊稿，12/26 晚起排除
  for (const t of ['Bodies of four Nepali UN troops killed in Israeli Syria strike return home to Nepal', 'Israel assured of changing "rules of engagement" after fatal Syria strike on peacekeepers: Nepal FM',
    'Protests in Beirut intensify and Israeli strikes kill 3 in Gaza, and other Mideast news', 'Hamas releases footage of guided-missile striking Israeli military bus', 'Yemen’s Houthis deny targeting US naval vessel',
    'Record 13 Ships Attacked In A Single Week Around Strait Of Hormuz And Gulf', "Saudi Arabia's coalition attacks three ships in the Red Sea; Houthi threatens retaliation.", 'UN chief condemns North Korea’s latest missile test']) assert.equal(r(t), undefined, t);
  assert.equal(r('Israel strikes Hezbollah missile production site in Lebanon\'s Bekaa Valley'), 'IL_STRIKE');
  assert.equal(r('Hezbollah fires 40 missiles into northern Israel, sirens blare in 90 communities'), 'LB_ROCKETS');
  assert.equal(r('North Korea fires 2 ballistic missiles into sea, Seoul claims'), 'DPRK_MISSILE');
  assert.equal(r('Houthis hit tanker off key Saudi Arabian oil terminal in Red Sea'), 'HOUTHI');
  assert.equal(M.classify('Israel Launches Housing Pilot for Reservists to Bolster Security on Egypt Border'), null);
  assert.equal(M.classify('Europe’s rearmament depends on more than defense budgets'), null);
  assert.ok(M.classify('Germany Makes Reservist Training Mandatory in Russia War Preparations'));
  for (const t of ['陸海關數據證實 鎵實施出口管制逾3年來首度輸美', '川普質疑晶片出口管制法案！警告晶片股恐大跌 未承諾簽署', 'Trump leaves open whether he’ll sign AI chip export control bill']) assert.equal(C.classify(t), null, t);
  assert.equal(C.classify('US lawmakers pass chip export restrictions aimed at China'), 'CHIPS');
  assert.deepEqual(P.independentPublishers([{ publisher: '台灣大紀元', title: 'a' }, { publisher: '大紀元', title: 'b' }, { publisher: '中央社 CNA', title: 'c' }]), ['台灣大紀元', '中央社 CNA']);
});
test('12/24 巡查：現金被「領空」、下注、稀土權衡、維和後續與停火前攻擊都不是新事件', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), M = require('../src/collectors/mobilization'), C = require('../src/collectors/taiwan_civil'), N = require('../src/collectors/nato_flank');
  const d = t => D.classify(t).map(c => c.type + '|' + c.theater), r = t => (R.classify(t) || {}).type;
  assert.equal(N.classify('加拿大部分銀行分行現金被領空，波蘭籲民眾備現金防 AI 網攻'), null);
  assert.equal(N.classify('俄無人機侵犯波蘭領空 軍方擊落'), 'AIRSPACE');
  assert.equal(N.classify('Poland scrambles fighter jets over Russian Su-24MR spy plane'), 'RESPONSE');
  for (const t of ['A trader just placed a $13K bet against Houthis successfully targeting shipping by December 31, 2026',
    'Nepal Honors Four UN Peacekeepers Killed in Israeli Strike in Syria', '以色列空襲敘利亞致4人殉職 尼泊爾檢視聯合國維和代價']) assert.equal(r(t), undefined, t);
  assert.equal(r('Houthis hit tanker off key Saudi Arabian oil terminal in Red Sea'), 'HOUTHI');
  assert.equal(r('以色列空襲敘利亞 釀4死'), 'IL_STRIKE');
  assert.equal(M.classify('Rare Earth Stocks Jump on Fears of a Total China Export Ban - Critical Metals (NASDAQ:CRML), USA Rare Ear'), null);
  assert.equal(M.classify('19,000 people left without power and heating in Russian Arctic city amid −25°C temperatures. Authorities declare state of emergency.'), null);
  assert.ok(M.classify('Russia declares state of emergency in Belgorod after drone attacks leave city without power'));
  assert.ok(M.classify('China ramps up oil stockpiling as imports surge to rebuild reserves after Iran war'));
  for (const t of ['報復美方 大陸喊擴大稀土出口管制', 'Rare earth stocks rally as China weighs export ban in retaliation for chip curbs', 'China weighs retaliation for chip ban bill by cutting off supply of rare earths',
    'Rare Earth Stocks Jump as China Threatens New Export Controls in AI Chip Battle', '中國擬擴大稀土出口管制，甚至全面禁運，反制美國晶片法案', '傳中國擬大幅收緊稀土出口管制 或實施全面禁令反制美晶片法案']) assert.equal(C.classify(t), null, t);
  for (const t of ['中國宣布擴大稀土出口管制 即日起生效', 'China imposes rare earth export ban in retaliation for US chip bill', '美眾院通過晶片出口管制法案 將交由川普簽署']) assert.equal(C.classify(t), 'CHIPS', t);
  for (const t of ['Russia Seeks to Deprive Ukrainians of Essential Resources Ahead of Christmas Ceasefire — Koretskyi', '俄烏節日停火生效前 俄軍攻擊基輔等地釀至少19死', 'Kremlin Says Europe Can ‘Hardly’ Mediate Ukraine Talks', 'Russia says unaware of Ukrainian request to extend holiday ceasefires', 'Russia declares it only agrees to meet President Zelensky in Moscow',
    'A soldier’s viewpoint ahead of the planned Ukraine-Russia ceasefire', '以色列新總理首度與埃及總統通話商討瓦解哈瑪斯',
    '日本關西經濟代表團抵北京會晤何立峰！中方強調經貿往來須有政治基礎高市早苗堅持台灣有事、日本有事立場不變', '從美國商務部長的國會證詞，說明台灣應做好出口管制的迫切性']) assert.deepEqual(d(t), [], t);
  for (const t of ['Christmas ceasefire between Russia, Ukraine goes into effect', '俄羅斯大規模空襲後 俄烏48小時耶誕停火生效', '俄羅斯確認下週舉行俄美烏三方會談']) assert.ok(d(t).includes('DEESC|ukraine_front'), t);
  assert.ok(d('川普與習近平通話 談台灣有事與貿易').includes('DEESC|taiwan_strait'));
});
test('12/24 晚巡查：警巡隔日評論、美國州緊急狀態、草案、違反停火指控、停火表態、管制受考驗與舊稿都不是新事件', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), M = require('../src/collectors/mobilization'), C = require('../src/collectors/taiwan_civil'), J = require('../src/collectors/pla_joint');
  const d = t => D.classify(t).map(c => c.type + '|' + c.theater), r = t => (R.classify(t) || {}).type;
  for (const t of ['共軍連2日「聯合戰備警巡」 顧立雄：對台恫嚇未見放鬆', '首度連2天「聯合戰備警巡」 顧立雄：大陸軍事恫嚇未放鬆']) assert.equal(J.classify(t), null, t);
  for (const t of ['共軍罕見連2天聯合戰備警巡 累計29架次共機越海峽中線', '22架次共機來亂 共軍又喊「聯合戰備警巡」', '共軍今再啟動聯合戰備警巡 顧立雄：嚴密監控']) assert.equal(J.classify(t).type, 'JOINT_PATROL', t);
  assert.equal(M.classify('盧比奧出手爭奪聯合國要職！劍指中共前副部長掌權近8年；新澤西全州進入緊急狀態；以總理剛返國'), null);
  assert.equal(M.classify('中國宣布進入緊急狀態 福建沿海管制').type, 'EMERGENCY');
  assert.equal(M.classify("Çitaku: We have included the EU's concerns and suggestions in the draft law"), null);
  assert.equal(M.classify('Lithuanian parliament approves 2027 budget with record defense spending').type, 'EUPREP');
  for (const t of ['Armenia PM Pashinyan Defends Russia Summit Amid EAEU and EU Choice', 'WATCH: Latvia’s Foreign Minister Baiba Braže addresses emergency session of UN Security Council', 'Russia faces new sanctions after Putin recognises breakaway Ukraine regions - Newsday',
    'Pakistan’s Mediation Role In US-Iran Talks Revealed', 
    'Ukraine Repels Major Russian Armored Assault Hours Before Christmas Ceasefire', '俄羅斯控停火半日烏違反協議346次 基輔人繼續躲地鐵站過夜', '俄軍指控烏克蘭違反耶誕停火協議 發動逾300次空襲與砲擊', 'Russia claims Ukraine violating current Christmas ceasefire',
    "Trump's Christmas ceasefire faces 1st-day violations as Ukraine reports Russian attacks"]) assert.deepEqual(d(t), [], t);
  assert.deepEqual(d('EU and E5 countries welcome ceasefire between Ukraine and Russia: "This ceasefire could be further extended"'), ['DEESC|ukraine_front']);
  for (const t of ['Christmas ceasefire between Russia, Ukraine goes into effect', '俄烏首波節日停火協議生效 俄國防部稱部隊正嚴格遵守', '俄羅斯確認下週舉行俄美烏三方會談']) assert.ok(d(t).includes('DEESC|ukraine_front'), t);
  assert.ok(d('New EU sanctions against Russia hit financial firms in Central Asia').includes('SANCTION|europe_security'));
  for (const t of ['Israel reportedly considering ‘reducing military presence’ in Lebanon after strikes on South, Bekaa', 'Israel Blames Young Soldiers For Deadly Syria Strike That Killed Four Nepalese UN Peacekeepers', 'Israeli airstrikes on village in southern Lebanon kill nine people, wound 13']) assert.equal(r(t), undefined, t);
  assert.equal(r('Israel launches an airstrike and shells several areas in southern Lebanon'), 'IL_STRIKE');
  for (const t of ['伊朗無人機藏輝達晶片 美出口管制受考驗', 'Kennedy Tells Face the Nation That the Advanced Chip Ban Is Not Being Enforced', 'Trump signals growing willingness to veto AI chip export controls to China',
    'Trump balks at signing AI chip export restrictions bill, warns of ‘large-scale trade war’', '美國收緊晶片出口管制 陸委會：持續關注對台灣影響', '川普表態不挺晶片出口管制！ASIC概念股回血 創意大漲8%']) assert.equal(C.classify(t), null, t);
  assert.equal(C.classify('美眾院通過晶片出口管制法案 將交由川普簽署'), 'CHIPS');
});
test('12/25 巡查：同網址舊稿換日期、會談引發的海上行動、停火遭違反、撤回的空襲說法與累計架次都不算新事件', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), M = require('../src/collectors/mobilization'), C = require('../src/collectors/taiwan_civil'), J = require('../src/collectors/pla_joint'), P = require('../src/collectors/publishers');
  const d = t => D.classify(t).map(c => c.type + '|' + c.theater), r = t => (R.classify(t) || {}).type;
  // EnergyNow 12/11 的稿子 12/22 換日期再出現，不能和 TradeWinds 湊成 2 家
  const old = { title: 'Oil Prices Rebound After Houthis Say They Attacked Saudi Tanker', url: 'u1', publisher: 'EnergyNow.com', publishedAt: '2026-12-22T10:10:05.000Z' };
  const real = { title: 'Houthis hit tanker off key Saudi Arabian oil terminal in Red Sea', url: 'u2', publisher: 'TradeWinds News', publishedAt: '2026-12-22T09:57:06.000Z' };
  const now = Date.parse('2026-12-23T16:00:00Z'), hist = [{ url: 'u1', firstSeen: '2026-12-11T16:38:10.000Z' }, { url: 'u2', firstSeen: '2026-12-22T09:57:06.000Z' }];
  const on22 = items => R.buildEvents(items, now).find(e => e.date === '2026-12-22');
  assert.equal(on22([old, real]).confirmed, true);
  assert.equal(on22(P.restoreFirstSeen([old, real], hist)).confirmed, false);
  assert.equal(on22(P.restoreFirstSeen([{ ...old, url: 'u3' }, real], hist)).confirmed, true);
  assert.deepEqual(P.restoreFirstSeen([real], undefined), [real]);
  for (const t of ['Beijing launches maritime operation east of Taiwan over Japan-Philippines talks', 'Russia violates Christmas ceasefire in Kharkiv oblast, other regions, Ukraine’s military says', 'Hours Into Christmas Ceasefire, Russia Violates Truce Across Six Ukrainian Regions',
    'On first day of US-backed Christmas ceasefire, Russia breaks it more than 100 times. Kramatorsk, one of last Ukrainian-held cities', '俄羅斯指烏克蘭武裝部隊違反停火規定', 'Kremlin dismisses calls to extend 48-hour Ukraine truce', 'Ukraine, Russia Christmas ceasefire under strain',
    'Zakharova: New Sanctions Against Russia Reveal European Union’s Lack of Readiness for Peaceful Settlement of Ukrainian Crisis']) assert.deepEqual(d(t), [], t);
  for (const t of ['Ukraine Russia Christmas ceasefire appears to hold as Europe calls for extension', 'Zelensky says Russia violated Christmas ceasefire, but most parts are ‘calm’', 'Putin says Russia-Ukraine ceasefire being broadly observed', '普丁稱俄烏節日停火大致維持 雙方互控微幅違規', '俄羅斯確認下週舉行俄美烏三方會談']) assert.ok(d(t).includes('DEESC|ukraine_front'), t);
  assert.ok(d('川普與習近平通話 談台灣有事與貿易').includes('DEESC|taiwan_strait'));
  assert.ok(d('New EU sanctions against Russia hit financial firms in Central Asia').includes('SANCTION|europe_security'));
  for (const t of ['Iraq reports deaths in airstrike blamed on US, Israel then backtracks', 'Israeli Strike on UNDOF in Syria: Error or Message Before Mandate Renewal? - Enab Baladi', 'Tankers Hit Off Oman, Saudis Intercept Houthi Missile']) assert.equal(r(t), undefined, t);
  assert.equal(r('Israel strikes southern Lebanon despite withdrawal agreement'), 'IL_STRIKE');
  assert.equal(r(real.title), 'HOUTHI');
  assert.equal(M.classify('UAE Ambassador Meets with Russian Minister of Civil Defense, Emergency Situations, and Disaster Relief'), null);
  assert.equal(M.classify('Russia holds nationwide civil defense drills').type, 'CIVDEF');
  for (const t of ['U.S. Congress Is Preparing Tougher Restrictions on AI Chip Exports to China — Politico', 'US lawmakers prepare tougher chip export restrictions for next year: report (NVDA)', "What We're Watching: China retaliates against US chip export controls, SpaceX catches rocket, & More"]) assert.equal(C.classify(t), null, t);
  for (const t of ['Trump to sign bill restricting AI chip exports to China', '美眾院通過晶片出口管制法案 將交由川普簽署']) assert.equal(C.classify(t), 'CHIPS', t);
  assert.equal(J.numbers('共軍罕見連2天聯合戰備警巡 累計29架次共機越海峽中線').sorties, null);
  assert.equal(J.numbers('22架次共機來亂 共軍又喊「聯合戰備警巡」').sorties, 22);
});
test('12/25 晚巡查：非戰事停飛、尚未實施的制裁、停火遭違反、更正稿與維和後續都不算新事件', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), M = require('../src/collectors/mobilization');
  const d = t => D.classify(t).map(c => c.type + '|' + c.theater), r = t => (R.classify(t) || {}).type;
  for (const t of ['Iranians stranded after Thailand halts flights by US-sanctioned Mahan Air', 'Passengers stranded at Phuket airport after Iran flight cancelled', 'Mahan Air cancels Phuket–Tehran flight, affecting nearly 300 passengers',
    'Crew refused at the border can cancel your flight — EU compensation stays unresolved', 'Russian airlines cancel some Czech flights in route row',
    'US, Iran keep up hostile rhetoric ahead of new sanctions', 'Iran’s currency hits record low as US moves to unveil new sanctions', 'EU ready to impose new sanctions on Russia: French president', 'Russia says new US sanctions over Skripal poisoning damage ties: RIA',
    'Adnoc wants older LNG carriers for its Hormuz runs as war risk keeps Gulf shipping costs high',
    '「在耶誕節說這種話真糟糕」！川普平安夜陪孩童找聖誕老人，通話空檔卻威脅伊朗若不守規矩就撐不了太久',
    'Kremlin expects trilateral talks with Ukraine and US after holidays', 'Kremlin talks about the timing of new trilateral talks on Ukraine', '克里姆林宮： 俄羅斯望新年假期後恢復烏克蘭問題三方會談',
    'Russia Has Already Violated Ukraine War Christmas Ceasefire, Says Volodymyr Zelenskyy', 'Russia Violated the Christmas Ceasefire More Than 100 Times — Ukrainian General Staff', '俄國防部控烏克蘭單日違規停火逾3千次', '俄烏聖誕停火首日破功！互控逾400起違規 澤倫斯基盼延2週遭普丁拒',
    'The World in Brief: Russia-Ukraine Christmas ceasefire frays; Trump’s chip U-turn', 'Russia launches blitz on Ukraine before ceasefire, insists it is winning', 'Russia launches fresh assault on Ukraine before Christmas ceasefire, insists it is winning',
    'Russian attacks kill two in Ukraine amid claims of Christmas truce violations', 'Russia says Ukrainian drones kill 2 as Christmas ceasefire starts']) assert.deepEqual(d(t), [], t);
  assert.ok(d('Airlines suspend flights to Tehran after missile attack').includes('FLIGHTS|iran_gulf'));
  assert.ok(d('Mahan Air cancels flights as Iran closes airspace').includes('FLIGHTS|iran_gulf'));
  assert.ok(d('US Imposes Fresh Sanctions on Iran’s Military Oil Sales, Treasury Says').includes('SANCTION|iran_gulf'));
  assert.ok(d('War risk premiums surge as tankers avoid Hormuz transits').includes('SHIP|iran_gulf'));
  assert.ok(d('Trump holds phone call with Iran president').includes('DEESC|iran_gulf'));
  for (const t of ['Zelensky says Russia violated Christmas ceasefire, but most parts are ‘calm’', 'Christmas ceasefire between Russia, Ukraine goes into effect', '普丁稱俄烏節日停火大致維持 雙方互控微幅違規', 'Two-day Christmas ceasefire between Ukraine and Russia appears to hold', '俄羅斯確認下週舉行俄美烏三方會談']) assert.ok(d(t).includes('DEESC|ukraine_front'), t);
  for (const t of ['UKMTO says the tanker in the Gulf of Oman was not struck, impact was to a tug boat', 'Nepal mourns four soldiers killed in Israeli strike on UN post in Syria, families seek answers', 'Nepal Receives Bodies of Four UN Peacekeepers Killed in Israeli Strike in Syria',
    'Protests in Beirut intensify and Israeli strikes kill 3 in Gaza, and other Middle East news , Asia News', 'North Korea tests engine for faster missile launches']) assert.equal(r(t), undefined, t);
  assert.equal(r('Two Indian Sailors Missing After Oil Tanker Hit By Projectile In Gulf Of Oman'), 'GULF_SHIP');
  assert.equal(r('Israel continues strikes in south Lebanon on Christmas Day'), 'IL_STRIKE');
  assert.equal(r('North Korea fires at least one ballistic missile: Seoul military'), 'DPRK_MISSILE');
  assert.equal(r('Houthis claim third missile attack on Israel'), 'LB_ROCKETS');
  assert.equal(M.classify('Russian DefMin inspects training of people called under partial mobilization'), null);
  assert.equal(M.classify('Putin announces partial mobilization of reservists').type, 'RESERVE');
});
test('12/26 巡查：葉門港口遭空襲、12/16 射彈舊稿、停火到期與後續表態都不算新事件', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), N = require('../src/collectors/nato_flank');
  const d = t => D.classify(t).map(c => c.type + '|' + c.theater), r = (t, at) => (R.classify(t, at) || {}).type;
  for (const t of ["Houthis say Saudi attack on Yemen's Ras Isa port killed two, vessel struck off Saudi Arabia", "Air strike on fuel vessel at Yemen's Ras Isa port kills two, says Houthi TV; Saudi-led coalition denies targeting civilians",
    'Airstrike Hits Fuel Vessel at Yemen Port, Houthis Report Two Dead', 'Airstrike hits vessel unloading fuel at Yemen port, Houthis report multiple casualties', 'China says protecting ‘rights’ after Philippine ship collision',
    'Mines or a Bluff? Iran Claims 14 Ships Have Exploded in Two Days Near Hormuz. Washington Says It’s Lying', '"These attacks must end": India condemns strike as 2 Indian seafarers go missing after ship attacked in Gulf of Oman',
    'Iran’s IRGC Reports Fires And Explosions Aboard Four Tankers In Strait Of Hormuz: how 17 outlets framed it']) assert.equal(r(t), undefined, t);
  for (const t of ['Houthis hit tanker off key Saudi Arabian oil terminal in Red Sea', 'Houthis attack oil tanker in Red Sea hours after air strike on Yemen port']) assert.equal(r(t), 'HOUTHI', t);
  assert.equal(r('China Coast Guard rams Philippine ship, collision near Scarborough'), 'SCS_CLASH');
  assert.equal(r('2 Indian Sailors Missing After Projectile Strike On Tanker In Gulf of Oman'), 'GULF_SHIP');
  for (const t of ['North Korea again launches ballistic missile toward the sea', 'North Korea fires at least one ballistic missile: Seoul military', 'N Korea fires 2 short-range ballistic missiles, one fails', 'North Korea fires multiple short-range ballistic missiles']) {
    assert.equal(r(t, '2026-12-25T08:18:28Z'), undefined, t);
    assert.equal(r(t, '2026-12-16T09:00:00Z'), 'DPRK_MISSILE', t);
    assert.equal(r(t, '2027-01-05T09:00:00Z'), 'DPRK_MISSILE', t);
  }
  assert.equal(r('North Korea fires ballistic missile on Christmas Day, Seoul says', '2026-12-25T08:18:28Z'), 'DPRK_MISSILE');
  for (const t of ['斷交轉投中國滿滿失望！宏都拉斯完成與台灣復交評估 外交部：尊重也樂見', 'airBaltic to suspend some routes this winter season / Article', 'Aeroflot to cancel Moscow-Shymkent flights and suspend Moscow-Aktau route in 2027',
    'Russia-Ukraine Christmas ceasefire expires', 'Christmas truce between Russia and Ukraine comes to end', 'Russia launches new attack on Ukraine ending holiday ceasefire', 'Two killed in Russian attacks on Ukraine during Christmas ceasefire agreement: officials',
    'Russia, Ukraine trade blame over drone strikes violating Christmas ceasefire', '影／俄烏耶誕停火才結束就開打！俄軍發射彈道飛彈基輔傳爆炸聲', '聖誕停火期間 烏克蘭多地遭襲 兩人死亡 | 無人機 | 俄軍 | 頓內茨克', '俄烏聖誕停火首日互控違約 俄指烏軍違規346次！澤倫斯基曝前線仍有死傷']) assert.deepEqual(d(t), [], t);
  assert.ok(d('宏都拉斯宣布與台灣斷交').includes('DIPLO|taiwan_strait'));
  assert.ok(d('Shipping lines suspend Hormuz transits after tanker attack').includes('SHIP|iran_gulf'));
  for (const t of ['EUCOM says Ukraine-Russia ceasefire holding over last 24 hrs', '普丁稱俄烏節日停火大致維持 雙方互控微幅違規', 'Russia and Ukraine agree ceasefire to end war', 'Ukraine and Russia begin Christmas ceasefire after deadly barrage']) assert.ok(d(t).includes('DEESC|ukraine_front'), t);
  for (const t of ["European leaders, NATO express solidarity with Finland after 'airspace violation'", "Nato to strengthen defences after Finland airspace violation 'likely to have been Russian cruise missile'"]) assert.equal(N.classify(t), null, t);
  assert.equal(N.classify("Finland says it shot down 'likely' Russian cruise missile, reports new airspace violation"), 'AIRSPACE');
});
test('12/26 晚巡查：葉門港口船隻遭擊、停火結束後的攻擊、重新標日期的安理會舊稿與查核都不算新事件', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), N = require('../src/collectors/nato_flank'), M = require('../src/collectors/mobilization');
  const d = t => D.classify(t).map(c => c.type + '|' + c.theater), r = t => (R.classify(t) || {}).type;
  for (const t of ['Study: Houthi Attacks on Shipping Drive Up Import Costs and Worsen Yemenis’ Living Conditions', "Fuel vessel struck at Yemen's Ras Isa port amid ongoing Houthi conflict", 'Ship hit at Yemen fuel port as Houthis threaten Saudi ports',
    'Iran Says 12 Vessels Hit Mines, Catch Fire Near Strait of Hormuz: 6 outlets compared', 'Israel Launches Airstrikes, Shelling in Bekaa and Southern Lebanon: 6 outlets compared']) assert.equal(r(t), undefined, t);
  for (const t of ['Houthis attack oil tanker in Red Sea hours after air strike on Yemen port', 'Houthis hit tanker off key Saudi Arabian oil terminal in Red Sea', 'Cargo ship struck by missile in Red Sea, Houthis claim attack']) assert.equal(r(t), 'HOUTHI', t);
  assert.equal(r('Iran says 2 tankers hit mines, catch fire east of Strait of Hormuz'), 'GULF_SHIP');
  assert.equal(r('Israeli strike kills 1 in South Lebanon'), 'IL_STRIKE');
  for (const t of ['Russia launches new attack on Ukraine ending\nholiday ceasefire', '俄烏結束首輪節日停火　基輔隨即受襲', '澤倫斯基耶誕停火願望落空？俄烏48小時休兵結束 歐洲領袖力促延長至兩週', 'Russia, Ukraine report renewed strikes following end of Christmas ceasefire',
    'Ukraine War, Day 1,766: Russia Fires Missiles On Kyiv Immediately After End of Christmas Ceasefire', 'Russia attacks Ukraine with ballistic missiles and 73 drones overnight after ceasefire', 'Russia Targets Ukrainian Power Plant after Ceasefire Concludes', '俄羅斯打擊烏克蘭 假期停火第一階段屆滿',
    'Russian airstrikes in Ukraine mark deadly end to Christmas ceasefire', 'Immediately after the Christmas ceasefire, Russia struck 10 regions of Ukraine',
    "In response to Japan and the Philippines unilaterally announcing the launch of delimitation negotiations in China's waters east of Taiwan Island and seriously i", 'Iran says Türkiye suspends flights by some Iranian airlines amid US sanctions pressure',
    'Russia says IAEA inspectors’ return to Iran requires US, Israeli guarantees', 'Russia, China veto UN resolution on reopening Strait of Hormuz', 'Bahrain proposes UN resolution to protect commercial shipping in Strait of Hormuz']) assert.deepEqual(d(t), [], t);
  for (const t of ['EUCOM says Ukraine-Russia ceasefire holding over last 24 hrs', 'Ukraine and Russia begin Christmas ceasefire after deadly barrage', 'First of Ukraine Christmas ceasefires goes into effect shortly after Russian barrage', 'Russia and Ukraine agree ceasefire to end war', '普丁稱俄烏節日停火大致維持 雙方互控微幅違規']) assert.ok(d(t).includes('DEESC|ukraine_front'), t);
  assert.ok(d('Airlines suspend flights to Tehran after missile attack').includes('FLIGHTS|iran_gulf'));
  assert.ok(d('UN Security Council votes on Iran resolution over Strait of Hormuz').includes('UN|iran_gulf'));
  assert.equal(M.classify('From battlefield to startup: How Israeli reservists are turning war experience into innovation'), null);
  assert.equal(M.classify('European NATO Members Seek Ceasefire to Rearm Ukraine, Strategic Culture Claims'), null);
  assert.equal(M.classify('Israel calls up 60,000 reservists for Lebanon operation').type, 'RESERVE');
  for (const t of ['Does the Video Show Polish Fighter Jets Intercepting a Russian Spy Plane Over the Baltic Sea?', 'Iceland Stands With Finland After Suspected Russian Missile Incursion']) assert.equal(N.classify(t), null, t);
  assert.equal(N.classify('Poland scrambles fighter jets over Russian Su-24MR spy plane'), 'RESPONSE');
  assert.equal(N.classify('Finland says Russia has violated its airspace a second time this week'), 'AIRSPACE');
});
test('12/27 巡查：停火後互攻、中國揚言反制晶片管制、示威造成停航等都不算新事件', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), C = require('../src/collectors/taiwan_civil');
  const d = t => D.classify(t).map(c => c.type + '|' + c.theater), r = t => (R.classify(t) || {}).type;
  for (const t of ['Russia, Ukraine in mutual attacks post-ceasefire; Zelensky lashes out', 'Russia and Ukraine launch mutual attacks post-ceasefire', 'Power cuts as Russia pounds Ukraine energy sites on ceasefire end', 'Ukrainians Celebrate Christmas In Kyiv During Two-Day Ceasefire With Russia',
    'Israel’s National Security Council to Hold Emergency Meeting Over Rising Violence', 'Russia demanded guarantees against further attacks before IAEA inspectors returned to Iran', '普吉飛德黑蘭的撤僑班機臨時取消 294 張票，民航局沒批',
    'Hezbollah stages longest sit-in yet outside Beirut airport, cancelling flights', 'Lufthansa, Swiss and Qatar Airways cancel Beirut flights amid Hezbollah protests', 'Beirut airport suspends Sunday morning flights as Hezbollah supporters blockade roads',
    'Hezbollah roadblocks force Beirut airport to suspend flights for six hours, Middle East Airlines cancels over 30 flights', 'Russian LNG tankers rush to EU before new sanctions take effect - Bloomberg',
    "EXCLUSIVE: A Trading House Registered in Lomé This Year Is the Only African Party in Britain's New Russia Sanctions, Frozen, Cut Off From UK Banking and Placed "]) assert.deepEqual(d(t), [], t);
  for (const t of ['Ukraine and Russia begin Christmas ceasefire after deadly barrage', 'EUCOM says Ukraine-Russia ceasefire holding over last 24 hrs', 'Russia and Ukraine agree ceasefire to end war']) assert.ok(d(t).includes('DEESC|ukraine_front'), t);
  assert.ok(d('UN Security Council to hold emergency meeting on Israel strikes in Lebanon').some(x => x.startsWith('DIPLO|')));
  assert.ok(d('Airlines cancel Beirut flights after Israeli airstrikes near airport').includes('FLIGHTS|middle_east'));
  assert.ok(d('EU imposes new sanctions on Russia').some(x => x.startsWith('SANCTION|')));
  assert.ok(d('外交部啟動伊朗撤僑專機').includes('EVAC|iran_gulf'));
  for (const t of ['Houthis threaten Saudi ports after air strike hits fuel vessel', '沙國與葉門叛軍交火烽火沖天 什葉派民兵警告將攻擊美使館、伊朗稱又4艘油輪起火 | 太報', 'At Least 32 Attacks on Ships Around Hormuz in 22 Days']) assert.equal(r(t), undefined, t);
  for (const t of ['Houthis attack oil tanker in Red Sea hours after air strike on Yemen port', '胡塞武裝攻擊紅海油輪 船身起火']) assert.equal(r(t), 'HOUTHI', t);
  assert.equal(r('UKMTO says another vessel hit near Iraq’s Basra'), 'GULF_SHIP');
  for (const t of ['A8 新故鄉動員令地方創生嘉義民雄 - 20261227 - 中國時報 - 翻爆 - 翻報', '美通過出口管制 華或3招反擊美 收緊稀土管制 同時限輸出AI零件罰親美企業 - 20261227 - 經濟', 'China warns of countermeasures if US implements advanced chip ban',
    "China warns of 'chaos' if Trump signs AI chip export control Bill", 'China threatens supply chain chaos over US chip export restrictions', 'Beijing cautions Washington against new AI chip restrictions, warns of retaliation', '中國警告將對美國新晶片出口管制法規採取「堅決反制措施」']) assert.equal(C.classify(t), null, t);
  for (const t of ["Trump to sign bill restricting China's access to AI chips; Beijing threatens retaliation", 'China imposes export controls on gallium and germanium', '中國宣布稀土出口管制 即日生效', 'China bans exports of rare earth magnets to US']) assert.equal(C.classify(t), 'CHIPS', t);
  assert.equal(C.classify('中國發布國防動員令 徵用民船集結福建'), 'MOBIL');
});
test('12/27 晚巡查：拒絕斷交、伊方談查核條件、停火後恢復攻擊、第三國通話等都不算新事件', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), M = require('../src/collectors/mobilization'), N = require('../src/collectors/nato_flank'), C = require('../src/collectors/taiwan_civil');
  const d = t => D.classify(t).map(c => c.type + '|' + c.theater), r = t => (R.classify(t) || {}).type, m = t => (M.classify(t) || {}).type;
  for (const t of ['12/27國際晚報｜帛琉總統批中國威脅主權拒斷交台灣、管中閔示警台股5萬點榮景恐消退、以色列示威爆衝突31 警傷', '宏都拉斯白蝦中國跳票、斷交台灣後悔了…謝金河：邦交不是只秀一次「鈔能力」，鞏固邦誼關鍵是它',
    'Iran Sets Conditions for IAEA Inspections', "Eslami: IAEA has no specific rules for inspecting Iran's nuclear facilities", 'IAEA inspections of bombed nuclear sites require agreed protocols: Iran nuclear chief', 'Iran Nuclear Chief Says Program Stronger, Sets IAEA Inspection Terms',
    '聖誕節停火兩天後 俄羅斯恢復對烏克蘭發動襲擊', 'EA on LBC News: Ukraine — Russia Resumes Killing After Christmas Ceasefire', 'Stubb: Ukraine war cannot end without direct talks with Putin',
    'Egyptian, Saudi foreign ministers discuss efforts to resume US-Iran talks, developments in Yemen', 'Egypt FM backs US-Iran talks, renews solidarity with Riyadh in call with Saudi counterpart - Foreign Affairs - Egypt', 'Egyptian, Saudi FMs discuss regional tensions, Iran-US talks',
    'Hopes Rise for U.S.-Iran Talks as Global Oil Prices Swing and Close Lower; Brent Falls Below $115', '真主黨支持者封鎖貝魯特機場道路 機場停飛6小時、中東航空取消36航班']) assert.deepEqual(d(t), [], t);
  assert.ok(d('帛琉宣布與台灣斷交 轉向北京').includes('DIPLO|taiwan_strait'));
  assert.ok(d('IAEA board votes on Iran resolution').includes('UN|iran_gulf'));
  assert.ok(d('IAEA report says Iran enriched uranium stockpile grows').includes('UN|iran_gulf'));
  assert.ok(d('US and Iran hold talks in Cairo').includes('DEESC|iran_gulf'));
  assert.ok(d('Russia and Ukraine agree ceasefire to end war').includes('DEESC|ukraine_front'));
  assert.ok(d('以軍空襲鎖定「真主黨參謀長」生死不明！　貝魯特機場全面停飛').includes('FLIGHTS|middle_east'));
  for (const t of ['Yemeni armed forces target Houthi tankers moving fuel from Taiz', 'Funeral taking place for Hezbollah commander killed in Israeli strike', 'Lebanon’s President Aoun condemns Israeli strikes that targeted Hezbollah', "Aoun condemns Israeli strikes in Lebanon as 'dangerous escalation,' violation of US-backed framework",
    'IDF strike near Beirut tests limits of Hezbollah ceasefire', 'Israel threatens strikes in Bekaa, Hezbollah suspends airport protest', 'Israeli army issues evacuation warning ahead of planned strike in eastern Lebanon', '以軍對黎巴嫩東部發布撤離警告 鎖定真主黨設施即將空襲', 'Hormuz Ship Attacks Hit Record as Iraq Group Claims Kuwait Strike']) assert.equal(r(t), undefined, t);
  assert.equal(r('Houthis attack oil tanker in Red Sea'), 'HOUTHI');
  assert.equal(r('Tanker Hit by Unknown Projectile in Persian Gulf'), 'GULF_SHIP');
  for (const t of ['Israeli airstrikes hit Lebanon’s eastern Bekaa Valley', 'IDF Says Hezbollah Military Chief Likely Killed in Airstrike South of Beirut', '以軍發布撤離警告後空襲 黎巴嫩東部真主黨設施遭轟炸']) assert.equal(r(t), 'IL_STRIKE', t);
  for (const t of ['Israeli army strikes Nabi Chit after evacuation order, 2 Civil Defense rescuers injured', 'Saab: the Swedish defence champion riding Europe’s rearmament wave', 'The European Union in 2026: Rearmament, protectionism, and the rightward shift in politics']) assert.equal(m(t), undefined, t);
  assert.equal(m('Israel holds nationwide civil defense drill'), 'CIVDEF');
  assert.equal(m('Germany approves record defence budget'), 'EUPREP');
  assert.equal(N.classify('Finland Sees Signs Russia Misfired Cruise Missile That Entered Its Airspace'), null);
  assert.equal(N.classify('Poland reports violation of its airspace by Russian drone'), 'AIRSPACE');
  for (const t of ['美國AI晶片出口管制衝擊輝達GPU市場！二手庫存難脫手、數十億美元抵押債務藏風險', 'AI晶片出口管制拍板，供應鏈先看誰能補上中國缺口？-子敏左側交易']) assert.equal(C.classify(t), null, t);
  assert.equal(C.classify('美國擴大出口管制 51家AI與半導體業者列入貿易黑名單'), 'CHIPS');
});
test('12/28 巡查：以軍否認空襲、胡塞補給船遭打擊、金門海警舊事件、未獲回應的會談提議等都不算新事件', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), M = require('../src/collectors/mobilization'), C = require('../src/collectors/taiwan_civil');
  const d = t => D.classify(t).map(c => c.type + '|' + c.theater), r = (t, at) => (R.classify(t, at) || {}).type, m = t => (M.classify(t) || {}).type;
  for (const t of ['Saudi-Led Coalition Targets Four More Ships Accused of Supplying Houthis', 'IDF denies attacking Lebanon after reports of strikes on Hezbollah stronghold in Beirut', 'Israel did not conduct ‘any strikes overnight’ in Beirut — military official', "Israeli army says did not conduct 'any strikes overnight' in Beirut",
    "Lebanese security sources report Israeli strikes in Beirut's southern suburbs; IDF source denies", '貝魯特南郊深夜大火疑遭空襲 以色列軍方否認涉案', '黎巴嫩貝魯特傳巨大爆炸聲 以色列軍方否認連夜空襲', 'Hezbollah holds funeral for commander killed in Israeli strike', 'Israel said to have notified US about Lebanon strike',
    'IDF official: Beirut strike on Abu Issa unrelated to Lebanon riots', 'Israel strikes south of Beirut: What’s at stake in this escalation', 'Fears of renewed fighting as Hezbollah military commander killed in Israeli strike', 'Hezbollah chief was holed up in luxury apartment during fatal IDF strike', 'Israeli Strike Reportedly Kills Hezbollah Chief At His Mistress’s Home',
    "Attacks on tankers in Strait of Hormuz causing 'catastrophic' oil spills: Report | World News", 'China Confirms Attack on Oil Tanker in Strait of Hormuz Earlier This Week', 'U.S.-South Korea joint military drills remain below 2023 levels', '海巡金門驅離4艘「中國海警船」 澎湖漁翁島另發現橘色不明載具']) assert.equal(r(t), undefined, t);
  for (const t of ['North Korea fires missiles days after South Korea’s hypersonic test', 'North Korea says tested missile capable of carrying super-large warhead']) assert.equal(r(t, '2026-12-27T12:00:00Z'), undefined, t);
  assert.equal(r('North Korea fires ballistic missile toward East Sea', '2026-12-28T12:00:00Z'), 'DPRK_MISSILE');
  assert.equal(r('Houthis attack oil tanker in Red Sea'), 'HOUTHI');
  assert.equal(r('Tanker struck by unknown projectile near Oman in Strait of Hormuz: UKMTO'), 'GULF_SHIP');
  assert.equal(r('連假前夕中國海警4船侵擾金門海域　海巡1對1併航立即驅離'), 'TW_COASTGUARD');
  for (const t of ['Israel launches fresh strikes on Lebanon after killing Hezbollah military commander', 'Israel strikes Bekaa Valley day after killing Hezbollah commander', '以軍證實空襲黎巴嫩貝卡地區真主黨武器設施']) assert.equal(r(t), 'IL_STRIKE', t);
  for (const t of ['US sent secret letter to Iran proposing direct talks within days to avert war; Tehran ignored it – reports', 'US Ready for ‘Direct Talks’ as Iran Remains Silent, Four Tankers Hit Mines near Hormuz', 'A US request for direct peace talks has reportedly gone unanswered by Iran', 'Live - Iran received US request for direct talks but left it unanswered, IRGC media says',
    'Oil Falls as US Push for Iran Talks Eases Middle East Tensions', 'Trump on Ukraine and Russia holiday ceasefire', 'Iran unveils nuclear advances in cancer treatment and agriculture, challenges IAEA inspection plans', 'Iran Requires Agreed Protocol Before IAEA Inspects Bombed Nuclear Sites: 9 outlets compared',
    '從荷莫茲海峽看台海危機！美伊衝突掀保費飆漲封鎖效應台灣天然氣斷鏈關鍵竟在「倫敦」？', 'Baghdad: Pro-Iranian group calls on residents to evacuate area around US embassy - Authorities on alert', 'Beirut airport suspends flights as Hezbollah supporters blockade access roads', 'Germany, UK France slap sanctions on Iran over missiles for Russia']) assert.deepEqual(d(t), [], t);
  assert.ok(d('US and Iran hold talks in Cairo').includes('DEESC|iran_gulf'));
  assert.ok(d('Russia and Ukraine agree ceasefire to end war').includes('DEESC|ukraine_front'));
  assert.ok(d('IAEA board votes on Iran resolution').includes('UN|iran_gulf'));
  assert.ok(d('以軍空襲鎖定「真主黨參謀長」生死不明！　貝魯特機場全面停飛').includes('FLIGHTS|middle_east'));
  assert.equal(m('Auto Parts Plants Turn to Military Vehicles and Drones as European Rearmament Reshapes Jobs'), undefined);
  assert.equal(m('Germany approves record defence budget'), 'EUPREP');
  for (const t of ['統一晨盤：晶片出口管制不確定性干擾，台股區間震盪、類股輪動', '12月28日盤前／晶片出口管制不確定性干擾 台股區間震盪、類股輪動', 'Dow Gains 1.95% as Chip Export Restrictions Weigh on Stocks', '胡錫進：美國「出口管制現代化法案」將迫使大陸奪取台積電| 兩岸要聞| 兩岸']) assert.equal(C.classify(t), null, t);
  assert.equal(C.classify('美國擴大出口管制 51家AI與半導體業者列入貿易黑名單'), 'CHIPS');
});
test('12/28 晚巡查：伊方談 IAEA、拒絕永久停火、駁斥會談提議、鞋廠爆炸、事後表態等都不算新事件', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), N = require('../src/collectors/nato_flank');
  const d = t => D.classify(t).map(c => c.type + '|' + c.theater), r = t => (R.classify(t, '2026-12-28T12:00:00Z') || {}).type;
  for (const t of ['Iran N. Chief: IAEA Has No Protocol for Inspecting Damaged Nuclear Facilities', '斷交台灣反損「白蝦」！謝金河揭鞏固邦交關鍵：中國只給一次性利益', '川普拒簽出口管制法：元旦自動生效與台灣供應鏈影響',
    'Iran dismisses US proposal of direct talks as propaganda to ‘prepare ground for another attack’', 'Iran denounces US offer of direct talks as ‘psychological warfare’', 'Iran ignored US proposal for direct talks to avoid escalation: IRGC media', 'Iran says direct US talks are meaningless without sanctions relief', 'Iran: US Uses Talks Letter to Cover Up Regional Crimes',
    'Brent futures edge lower as hopes of US-Iran talks offset tanker attacks', 'Oil Prices Hold Steady as US Pushes for Direct Talks With Iran', '防烏軍重整旗鼓 俄羅斯表明不會同意永久停火', 'Despite 48 hours of ceasefire, Russia launched thousands of drones and 87 missiles at Ukraine in a week',
    'Slovak PM Fico, Putin discuss Ukraine and energy supplies at informal Kremlin talks']) assert.deepEqual(d(t), [], t);
  assert.ok(d('IAEA board votes on Iran resolution').includes('UN|iran_gulf'));
  assert.ok(d('IAEA report says Iran expanded enrichment').includes('UN|iran_gulf'));
  assert.ok(d('US and Iran hold talks in Cairo').includes('DEESC|iran_gulf'));
  assert.ok(d('Kremlin says Russia preparing for New Year ceasefire in Ukraine').includes('DEESC|ukraine_front'));
  assert.ok(d('俄羅斯與烏克蘭同意停火').includes('DEESC|ukraine_front'));
  assert.ok(d('宏都拉斯宣布與台灣斷交').includes('DIPLO|taiwan_strait'));
  for (const t of ['Overnight Beirut explosions not caused by Israeli strike, Hezbollah and IDF say', '黎巴嫩貝魯特南部連環爆！3起爆炸摧毀多棟建築 以色列否認空襲', '貝魯特鞋廠化學反應爆炸 一度疑以軍空襲', '貝魯特傳爆炸一度疑以軍空襲　真主黨稱鞋廠化學反應釀禍',
    'Hezbollah confirms death of military chief in Israeli strike', "Israeli military says it will strike Hezbollah in Bekaa after killing group's commander", "Missile Launches Without Kim Jong-un Increase, 'Operational Deployment' Phase Becomes Entrenched", 'US, South Korea have held fewer joint drills under Lee Jae Myung, data shows']) assert.equal(r(t), undefined, t);
  for (const t of ['Israel launches fresh strikes on Lebanon after killing Hezbollah military commander', '以色列空襲貝魯特　真主黨證實參謀長身亡', 'Israel strikes Hezbollah strongholds in Lebanon’s Bekaa Valley']) assert.equal(r(t), 'IL_STRIKE', t);
  assert.equal(r('North Korea fires ballistic missile toward East Sea'), 'DPRK_MISSILE');
  assert.equal(r('US, South Korea begin joint drills'), 'ALLIED_DRILL');
  for (const t of ['Poland vows response to suspected Russian drone incursion, urges stronger NATO air defenses', 'Poland will respond to latest Russian drone incursion, Sikorski says', 'Russia Hits Poland, Finland, Moldova With Christmas Incursions']) assert.equal(N.classify(t), null, t);
  assert.equal(N.classify('Poland says Russian drone violated its airspace'), 'AIRSPACE');
  assert.equal(N.classify('Polish fighter jets intercept Russian reconnaissance aircraft over Baltic Sea'), 'RESPONSE');
});
test('12/29 巡查：古巴斷交與安理會、伊朗稱會談是心理戰、停火中的反向新聞、重標日期舊稿、行情稿都不算新事件', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), N = require('../src/collectors/nato_flank'), M = require('../src/collectors/mobilization'), C = require('../src/collectors/taiwan_civil');
  const d = t => D.classify(t).map(c => c.type + '|' + c.theater), r = t => (R.classify(t, '2026-12-29T02:00:00Z') || {}).type;
  for (const t of ['古巴遭空襲與美斷交！川普堅稱沒違反國際法 被問到台灣立刻離去', '12/29國際早報｜台灣駁斥川普稱晶片中國製「台灣就是台灣」、古巴與美國斷交且美洲逾1500航班取消、普京認俄飛彈誤入芬蘭| 國際中心| 新聞',
    'Moscow and Beijing requested an emergency meeting of the UN Security Council on Cuba', 'Russia and China demand emergency UN Security Council meeting', 'UN Security Council To Hold Emergency Meeting After Russia-China Request: 65 outlets compared', 'Emergency UN Security Council Meeting on the 29th; Iran Says U.S. Is an International Threat [U.S. Airstrikes on Cuba]',
    'Iran says US offer of direct talks ‘psychological warfare’', "Iran: U.S. letter calling for direct talks is 'propaganda'", 'Iran Says Direct Talks With U.S. Are Meaningless Without Sanctions Relief', 'Inside story: Tehran yet to answer US letter seeking direct talks', 'Hormuz shapes oil prices as the U.S. seeks talks with Iran',
    'Russia will continue war against Ukraine despite truce – Polish Ambassador to Russia Krajewski', 'The Second Phase of the Ceasefire Must Take Place, and Ahead of It, Russia Wants to Carry Out Another Massive Attack – Address by the President', 'Russia uses Christmas ceasefire to forcibly remove over 30 Ukrainians from Kinburn Spit', '俄烏停火丨普京:基輔政府合法性是簽和約重要關切',
    'Slovak prime minister meets Putin at Kremlin, calls for more ceasefires in Ukraine', "Slovakia's Fico holds informal Kremlin talks with Putin on Ukraine", '斯洛伐克總理赴莫斯科會晤普丁 提議俄烏應增加停火次數 | 民視新聞網', 'US unveils sweeping sanctions on Russia']) assert.deepEqual(d(t), [], t);
  assert.ok(d('宏都拉斯宣布與台灣斷交').includes('DIPLO|taiwan_strait'));
  assert.ok(d('12/30國際早報｜古巴局勢升溫、宏都拉斯與台灣斷交').includes('DIPLO|taiwan_strait'));
  assert.ok(d('Russia expels Ukrainian diplomats, cuts diplomatic ties with Ukraine').includes('DIPLO|ukraine_front'));
  assert.ok(d('US and Iran hold talks in Cairo').includes('DEESC|iran_gulf'));
  assert.ok(d('Kremlin says Russia preparing for New Year ceasefire in Ukraine').includes('DEESC|ukraine_front'));
  assert.ok(d('US unveils new sanctions on Russia over Ukraine war').includes('SANCTION|ukraine_front'));
  for (const t of ['N. Korea fires more than 10 missiles, one close to S. Korea waters', 'North Korea fires two ballistic missiles, second possibly failing over its own territory', "China Coast Guard fires water cannon, 'sideswipes' Philippine vessel", 'UAE Says Iranian Missiles Struck Oil Tankers in Strait of Hormuz, One Sailor Killed', 'Iran says Hormuz mines hit five tankers; UK monitor has not confirmed',
    'Saudi Arabia intercepts two Houthi drones, coalition acts against four ships', 'Seems Like Ships Can’t Stop Getting Hit In Strait Of Hormuz', 'Lebanon condemns Israeli strikes after Hezbollah chief killed', 'Hezbollah vows retaliation after IDF kills its military chief in Lebanon strike', '黎巴嫩總統批以色列空襲「不可接受」 警告局勢升高', '以色列空襲黎巴嫩Q&A - 國際 - 今日大公', 'Israel warns it will strike \'without mercy\' after killing Hezbollah commander in Lebanon']) assert.equal(r(t), undefined, t);
  assert.equal(r('North Korea fires ballistic missile toward East Sea'), 'DPRK_MISSILE');
  assert.equal(r('China Coast Guard fires water cannon at Philippine vessel near Scarborough Shoal'), 'SCS_CLASH');
  assert.equal(r('Houthis attack oil tanker in Red Sea'), 'HOUTHI');
  assert.equal(r('1 crew member injured as tanker hit off Oman near Strait of Hormuz'), 'GULF_SHIP');
  for (const t of ['以色列空襲擊斃真主黨指揮官 黎巴嫩總統強烈譴責', 'Israel strikes Hezbollah strongholds in Lebanon’s Bekaa Valley']) assert.equal(r(t), 'IL_STRIKE', t);
  assert.equal(M.classify('Europe’s rearmament in 2026: lots of workout, not much muscle'), null);
  assert.equal((M.classify('Germany approves record defence budget') || {}).type, 'EUPREP');
  assert.equal(N.classify('據俄新社：俄羅斯總統普京表示，波蘭聲稱俄羅斯無人機侵犯波蘭領空的說法不屬實。'), null);
  assert.equal(N.classify('俄羅斯無人機侵犯領空 波蘭軍方展開搜索'), 'AIRSPACE');
  for (const t of ['全台停電／高雄捷運、輕軌全面暫停營運　民眾疏散清空', "US removes ban from China’s premiere memory chip maker to allow more DRAM to flow to federal contractors — CXMT removed from list of barred Chinese military companies", "US removes Chinese chipmaker CXMT from Pentagon blacklist amid wider restrictions on China's tech industry", "Rare earth stocks jump on China's threat of an export ban. History has a 2027 warning.", '稀土股爆發！北京威脅禁運引發美股短線跳動，供應鏈與政策角力再現', '【00:25 即時新聞】Nebius Group N.V. (NBIS) 跌5.01%：美國擴大晶片出口管制衝擊AI題材']) assert.equal(C.classify(t), null, t);
  assert.equal(C.classify('全台停電 多處電廠跳機 高雄百萬戶受影響'), 'POWER');
  assert.equal(C.classify('美國擴大出口管制 51家AI與半導體業者列入貿易黑名單'), 'CHIPS');
});
test('12/29 晚巡查：已讀不回、舊稿重標日期、美古斷交、事後表態、行情稿、天候疏運都不算新事件', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), N = require('../src/collectors/nato_flank'), M = require('../src/collectors/mobilization'), C = require('../src/collectors/taiwan_civil');
  const d = t => D.classify(t).map(c => c.type + '|' + c.theater), r = (t, at = '2026-12-29T06:00:00Z') => (R.classify(t, at) || {}).type;
  for (const t of ['Iran Left Trump’s WhatsApp Message on Read After White House Begged for Peace Talks', 'Crude oil prices fall as prospects of US-Iran talks offset supply risks', 'Lithuanian PM backs Finnish president’s call for talks with Putin to end Ukraine war', 'Zelensky for Russia attending second Ukraine summit',
    'Five US Goals Behind Renewed Iran Talks', 'Iran Conditions Talks with Washington on Lifting Sanctions and Naval Blockade', '川普任內恐不再核准對台軍售！沈榮欽示警：別再鴕鳥心態', '川普嗆行動未完 美古斷交引爆危機- 台灣時報焦點- 新聞', '切勿輕忽美國《出口管制現代化法案》對台灣「受管制」晶片供應鏈的影響',
    '美國晶片出口管制黑名單 台灣10家企業、2名個人入列！違規罰則將加重', 'China Tightens Export Controls on Micro Jet Engines, Ukrainian Firms Say Impact Hits Kyiv Harder Than Moscow', 'Trump says he won’t veto China chip ban — despite warning of ‘dangerous harms,’ including to Taiwan']) assert.deepEqual(d(t), [], t);
  assert.ok(d('US and Iran hold talks in Cairo').includes('DEESC|iran_gulf'));
  assert.ok(d('US seeks direct talks with Iran, Pakistan\'s mediation role faces uncertainty').includes('DEESC|iran_gulf'));
  assert.ok(d('Russia, Ukraine to swap hundreds of prisoners despite unease before next ceasefire').includes('DEESC|ukraine_front'));
  assert.ok(d('宏都拉斯宣布與台灣斷交').includes('DIPLO|taiwan_strait'));
  assert.ok(d('US approves $11 billion arms sale to Taiwan').includes('ARMS|taiwan_strait'));
  assert.ok(d('UK announces new sanctions package against Russia over Ukraine').includes('SANCTION|ukraine_front'));
  for (const t of ['North Korea fires flurry of short-range ballistic missiles', 'Hezbollah Says Chemical Reaction, Not Israeli Strike, Caused Blasts in South Beirut', 'Trump approves IDF strike on Hezbollah chief, notes Iran activity']) assert.equal(r(t), undefined, t);
  assert.equal(r('North Korea fires flurry of short-range ballistic missiles', '2027-02-01T06:00:00Z'), 'DPRK_MISSILE');
  assert.equal(r('IDF strikes reported in southern Lebanon towns of Mays al-Jabal, Mhaibib'), 'IL_STRIKE');
  assert.equal(r('Houthis attack oil tanker in Red Sea'), 'HOUTHI');
  for (const t of ["Europe's defence spending soars, but several countries have fewer troops than in 2014", 'Europe’s defence spending risks missing bigger economic opportunity, says economist', 'Thousands of Israeli reservists report for duty ahead of Gaza City offensive']) assert.equal(M.classify(t), null, t);
  assert.equal((M.classify('Germany approves record defence budget') || {}).type, 'EUPREP');
  assert.equal((M.classify('Israeli Cabinet extends emergency call-up orders for up to 152,000 reservists') || {}).type, 'RESERVE');
  for (const t of ['馬祖船班連2天停航「旅客返台受阻」民航局調軍機載70人、立榮加開航班', '馬祖連2天停航！加開班機疏運 台7甲今晚封路', '馬祖船班連2停航 民航局調軍機加開航班', '大豆和穀物價格暴跌 因擔心美國晶片出口管制法招致中國報復', 'Squawk Pod：古巴精準打擊與AI晶片出口管制 - 12/28/26 | 純音訊',
    'Chinese State Media Vows US Will ‘Feel the Pain’ After AI Chip Export Ban', '3 Chip Stocks Gaining From US Export Controls on China', '瑞銀：美半導體設備股跌過頭 出口管制衝擊恐一年後才浮現']) assert.equal(C.classify(t), null, t);
  assert.equal(C.classify('共軍演習 馬祖船班全面停航'), C.classify('共軍演習 馬祖船班全面停航 加開航班疏運'));
  assert.equal(C.classify('美國擴大出口管制 51家AI與半導體業者列入貿易黑名單'), 'CHIPS');
  for (const t of ['Poland warns of Russian attempts to divide NATO over airspace incursions', 'Poland Accuses Russia Of Trying To Divide NATO Over Drone Incursion', '俄侵犯領空態度雙標 波蘭總理警告莫斯科意圖分化北約盟國', 'Tusk Presents Evidence That Russian Geran-5 Drone Crashed in Poland',
    'Russia is increasing incidents near NATO borders: Missile in Finland, drone in Poland and airspace violation', '數字會說話！2026羅馬尼亞戰機緊急升空是2025年的6倍 北約東南直面無人機威脅']) assert.equal(N.classify(t), null, t);
  assert.equal(N.classify('Poland says Russian drone violated its airspace'), 'AIRSPACE');
  assert.equal(N.classify('Romania scrambled two fighter jets over a target above Moldova'), 'RESPONSE');
});
test('12/30 巡查：美以會面、事後表態、領空事件後續、防空洞介紹、行情稿都不算新事件', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), N = require('../src/collectors/nato_flank'), M = require('../src/collectors/mobilization'), C = require('../src/collectors/taiwan_civil');
  const d = t => D.classify(t).map(c => c.type + '|' + c.theater), r = (t, at = '2026-12-30T02:00:00Z') => (R.classify(t, at) || {}).type;
  for (const t of ['Vance to meet Israeli security chief as Trump weighs renewed war with Iran', "JD Vance to hold Iran talks with Israeli security chief amid Trump's strike plans | Hindustan Times", 'Trump Claims Iran Seeks Talks After Losing Its Power | The COW News',
    'The EU called Russian strikes between ceasefires cynical and warned Moscow of new sanctions', 'Russia’s Kaliningrad airport suspends flights after aircraft incident']) assert.deepEqual(d(t), [], t);
  assert.ok(d('US and Iran hold talks in Cairo').includes('DEESC|iran_gulf'));
  assert.ok(d('Vance and Bessent propose direct talks with Iran').includes('DEESC|iran_gulf'));
  assert.ok(d('Nine Russian Airports Temporarily Suspend Flights During New Year Travel Rush').includes('FLIGHTS|ukraine_front'));
  assert.ok(d('UK announces new sanctions package against Russia over Ukraine').includes('SANCTION|ukraine_front'));
  for (const t of ['Finland Expands Civil Defense Shelters Beneath Helsinki', 'Finland’s Helsinki Shelter Network Supports Civil Defense Readiness', 'Europe’s Defense Industry Is Producing More Weapons Than at Any Time Since the Cold War, the WSJ Reports', 'Putin Plans to Mobilize One Million Troops in 2027 — Madyar']) assert.equal(M.classify(t), null, t);
  assert.equal((M.classify('Germany approves record defence budget') || {}).type, 'EUPREP');
  assert.equal((M.classify('Putin orders mobilization of 300,000 reservists') || {}).type, 'RESERVE');
  for (const t of ['波蘭稱確認早前墜落無人機是俄羅斯製造', 'Poland says Christmas drone incursion was Russian and vows to ‘send proof to Kremlin’', 'Russia trying to ‘divide’ NATO allies over airspace violations, warns Poland', 'Poland’s accusations against Russia over airspace violation']) assert.equal(N.classify(t), null, t);
  assert.equal(N.classify('Poland says Russian drone violated its airspace'), 'AIRSPACE');
  assert.equal(N.classify('波蘭證實俄羅斯無人機侵犯領空'), 'AIRSPACE');
  for (const t of ["'I liked it': Trump backs Israel strike that killed Hezbollah chief of staff", 'Trump says he was "fine with" Israeli airstrike that killed Hezbollah chief of staff Bilal Abu Issa', '以軍對黎巴嫩東部發布撤離警告 鎖定真主黨設施即將空襲 | 民視新聞網', 'Houthis claim strikes on Saudi energy sites, warn shipping companies',
    'Israel bombs eastern Lebanon a day after killing Hezbollah commander', 'Israel Bombs Eastern Lebanon After Assassinating Hezbollah Commander Near Beirut', 'Israeli Strike Kills Hezbollah Military Chief Near Beirut, Putting Aoun in a Tighter Vice', 'Two Tankers Struck Off Oman in Strait of Hormuz Near Khasab and Kumzar']) assert.equal(r(t), undefined, t);
  assert.equal(r('Israel bombs eastern Lebanon a day after killing Hezbollah commander', '2026-12-27T10:00:00Z'), 'IL_STRIKE');
  assert.equal(r('IDF strikes reported in southern Lebanon towns of Mays al-Jabal, Mhaibib'), 'IL_STRIKE');
  assert.equal(r('Houthis attack oil tanker in Red Sea'), 'HOUTHI');
  assert.equal(r('UKMTO says tanker struck by unknown projectile in Strait of Hormuz'), 'GULF_SHIP');
  for (const t of ['【00:10 即時新聞】Astera Labs(ALAB) 股價跌約5% 受晶片出口管制與地緣政治升溫影響', 'Stocks wobble amid reported Cuba strikes and China AI-chip export controls, per X posts', '美股：美晶片出口管制法元旦成法，中國稀土反制疑慮升溫，CRML兩天狂飆近四成', '晶片出口管制法及古巴衝突引發憂慮美股三大指數向下納指跌0.61% (08:04) - 20261230 - 即時財經新聞',
    '美晶片出口管制法案將生效 相關中概股遭拋售', '美軍攻擊古巴地緣政治風險再起，道瓊下跌57點；半導體出口管制疑慮亦成拖累', 'US Stocks Mixed in Thin Trading as Semiconductor Export Controls on China and Rising US Yields Weigh', '晶片出口管制與美債殖利率攀升壓抑風險胃納，華爾街開盤走低']) assert.equal(C.classify(t), null, t);
  assert.equal(C.classify('美國擴大出口管制 51家AI與半導體業者列入貿易黑名單'), 'CHIPS');
});
test('12/30 晚巡查：普丁致歉、美以商討伊朗戰事、反對加入和談、舊峰會稿、評論與指責都不算新事件', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), N = require('../src/collectors/nato_flank'), M = require('../src/collectors/mobilization'), C = require('../src/collectors/taiwan_civil');
  const d = t => D.classify(t).map(c => c.type + '|' + c.theater), r = (t, at = '2026-12-29T18:00:00Z') => (R.classify(t, at) || {}).type;
  for (const t of ['US vice president to meet Israeli security adviser for talks on renewed war against Iran: Report', '川普評估重啟對伊朗軍事行動！范斯會晤以色列國安顧問磋商區域局勢', 'Iran War: Ships Hit Around Strait of Hormuz as U.S. Awaits Answer on Talks',
    'Iran war: US, Israel hold closed-door talks as Trump weighs next move', '川普讚美古會談順利　稱古巴武器技術可能來自伊朗', 'Trump says Cuba could have obtained weapons from Iran during Shield of the Americas meeting', 'JD Vance holds Iran war talks in Cincinnati', 'Reports: JD Vance holds Iran war talks in Cincinnati',
    'Putin opposes Poland, Italy, EU and NATO joining Ukraine peace talks', 'Europe struggles to secure place at talks on Russia-Ukraine war', 'Russian strikes raise fears over New Year ceasefire in Ukraine', 'As New Year’s Ceasefire Approaches, Kyiv Comes Under Renewed Russian Attack',
    '中國再闖台灣東部海域「執法」！國台辦拿日菲劃界談判當理由，反批民進黨政府對外退讓| 國際中心| 新聞', '川普急安撫北京！專家示警「1979斷交危機」再現：台灣命運恐從此改變 | 政治 | CTWANT', '配合歐盟領空安全建議 西班牙Air Europa停飛古巴至1月4日', 'sanctions against Russia']) assert.deepEqual(d(t), [], t);
  assert.ok(d('US and Iran hold talks in Cairo').includes('DEESC|iran_gulf'));
  assert.ok(d('Vance and Bessent propose direct talks with Iran').includes('DEESC|iran_gulf'));
  assert.ok(d('Russia and Ukraine swap 350 POWs each ahead of brief New Year ceasefire').includes('DEESC|ukraine_front'));
  assert.ok(d('US imposes new sanctions on Iran').includes('SANCTION|iran_gulf'));
  for (const t of ['Putin Apologizes to Finland Over Russian Missile Incursion', '普丁就飛彈侵犯芬蘭領空致歉']) assert.equal(N.classify(t), null, t);
  assert.equal(N.classify('Russian drone violates Polish airspace before crashing, officials say'), 'AIRSPACE');
  for (const t of ['Finland withdraws from landmine treaty, increases defense spending amid Russian threat', 'Estonia Conscription Proposal: Registration at 16, Women Included']) assert.equal(M.classify(t), null, t);
  assert.equal((M.classify('Germany approves record defence budget') || {}).type, 'EUPREP');
  for (const t of ['Hezbollah chief went to engagement party before Israeli strike, report says', 'Trump says he ‘liked’ IDF strike which killed Hezbollah military chief', 'Beirut Explosion: Israel Denies Fresh Airstrike in Lebanon', 'IDF issues unusual warning ahead of Hezbollah strike',
    'Arab, Muslim leaders gather in KSA as Israel strikes Gaza, Lebanon killing dozens', 'North Korea to Launch Two New ICBM Units into Operational Status This January']) assert.equal(r(t), undefined, t);
  assert.equal(r('Israel launches fresh strikes on Hezbollah in Lebanon'), 'IL_STRIKE');
  assert.equal(r('North Korea launches ICBM toward East Sea'), 'DPRK_MISSILE');
  for (const t of ["Beijing accuses Taipei of pandering to the US's chip export controls.", '中國指責美國晶片出口管制威脅中國台灣半導體供應鏈 作者 Investing.com', '專訪》哈佛教授史兆威：晶片不像飛彈，美國出口管制恐適得其反！', 'One of China’s budding Nvidia challengers debuts a new AI training chip just days before new U.S. export controls take effect',
    '「中國攻台無可避免」，甚至引發第三次世界大戰？美國晶片出口管制新法為何讓川普如此憂心？', '美國對台政策及晶片出口管制受關注 美國商會發聲了', '晶片出口管制法案將生效 美國商會重申台灣戰略經濟重要性', '美AI晶片出口管制趨嚴、Bloom Energy反將受惠？', 'U.S. Semiconductor Export Controls Set to Tighten, Adding Pressure on PC DRAM Prices']) assert.equal(C.classify(t), null, t);
  assert.equal(C.classify('美國擴大出口管制 51家AI與半導體業者列入貿易黑名單'), 'CHIPS');
  assert.equal(C.classify('Trump Lets US AI Chip Export Restrictions Become Law Without Signing'), 'CHIPS');
});
test('12/31 巡查：一週升空彙整、舊稿、美方內部商討空襲、施壓停飛、行情與評論都不算新事件', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), N = require('../src/collectors/nato_flank'), M = require('../src/collectors/mobilization'), C = require('../src/collectors/taiwan_civil');
  const d = t => D.classify(t).map(c => c.type + '|' + c.theater), r = t => (R.classify(t, '2026-12-30T18:00:00Z') || {}).type;
  for (const t of ['NATO scrambled fighters three times to escort Russian aircraft over the Baltic — UK Defence Journal', 'Estonia invokes Nato Article 4 after Russian airspace violation', 'Poland prepares response after Russian drone crashes on its territory']) assert.equal(N.classify(t), null, t);
  assert.equal(N.classify('Poland scrambles fighter jets and Finland on alert after massive Russia strikes'), 'RESPONSE');
  assert.equal(N.classify('Russian drone violates Polish airspace before crashing, officials say'), 'AIRSPACE');
  for (const t of ['US-Pakistan Ties Uncertain as Washington Seeks Direct Iran Talks', 'Trump convenes Iran talks as Israel goes on high alert over possible US attack', 'Trump holds Cabinet-level meeting to weigh restarting Iran strikes', 'Russia opposes Poland, EU and NATO role in Ukraine talks: FT',
    'Russia Knocks Out Power and Water Supply in Parts of Ukraine Ahead of POW Swap and Brief Truce', 'Putin Talks Cuba With Trump While Bombarding Ukraine', 'US presses Turkey to halt all flights to and from Iran', 'Russian gas tankers have gathered near Norway ahead of new EU sanctions taking effect',
    '台灣部分ECFA早收商品明年續享零關稅！中國公布2027年關稅調整方案']) assert.deepEqual(d(t), [], t);
  assert.ok(d('US and Iran hold talks in Cairo').includes('DEESC|iran_gulf'));
  assert.ok(d('Trump and Putin agree to new round of Ukraine peace talks in January').includes('DEESC|ukraine_front'));
  assert.ok(d('Turkish Airlines suspends flights to Iran').includes('FLIGHTS|iran_gulf'));
  assert.ok(d('US imposes new sanctions on Iran').includes('SANCTION|iran_gulf'));
  assert.ok(d('中國宣布中止台灣ECFA早收商品關稅優惠').includes('CNTW|taiwan_strait'));
  for (const t of ["Israel's reservists enter 2027 exhausted and frustrated: ‘We've been left to fight alone’", 'China stockpiling may cushion 2027 oil glut, complicating OPEC+']) assert.equal(M.classify(t), null, t);
  assert.equal((M.classify('Israeli Cabinet extends emergency call-up orders for up to 152,000 reservists') || {}).type, 'RESERVE');
  for (const t of ['Hezbollah commander in Lebanon attended engagement party before Israeli strike — Jerusalem Post', "Hezbollah rejects Israel's claims strike targeted arms | Daily Sabah", 'Hezbollah on Tripoli bus strike: Israel seeks to send a message...', 'Lebanon Condemns Israeli Strikes as Hezbollah Pauses Beirut Airport Blockade']) assert.equal(r(t), undefined, t);
  assert.equal(r('Israel strikes bus near Tripoli as Lebanon denies Hezbollah weapons claim'), 'IL_STRIKE');
  for (const t of ['U.S. semiconductor export controls loom, sending Nvidia and Micron shares lower', '美國晶片股甩開出口管制疑慮，AMD盤前反彈1%', 'What the New Chip Export Controls Bill Means for Exporters', '國際財經：美晶片出口管制壓力擴及東南亞，印尼否認轉出口輝達晶片', 'Concerns Grow Over Expanded U.S. Semiconductor Equipment Export Controls... Interest Costs Mount While Waiting for Stocks to Recover',
    "U.S. chip ban: China says Taiwan's support threatens chip industry", 'Tencent spent over $300m on Chinese AI chips amid US ban', 'Pentagon Drops Chinese Chipmaker CXMT From Military List, but Federal Chip Ban Still Names It', '美國參議院無異議通過 AI 晶片出口管制套案，輝達 Blackwell 與 ASML 設備都受影響，眾議院週一表決']) assert.equal(C.classify(t), null, t);
  assert.equal(C.classify('美國擴大出口管制 51家AI與半導體業者列入貿易黑名單'), 'CHIPS');
  assert.equal(C.classify('U.S. bill to restrict advanced AI chip licenses for China set to become law Jan. 1'), 'CHIPS');
});
test('12/31 晚巡查：NewsBreak 轉載、川普權衡空襲、舊斷交評論、月度統計、空襲後續與晶片評論都不算新事件', () => {
  const R = require('../src/collectors/regional'), D = require('../src/collectors/diplomacy'), C = require('../src/collectors/taiwan_civil'), P = require('../src/collectors/publishers');
  const d = t => D.classify(t).map(c => c.type + '|' + c.theater), r = (t, at = '2026-12-31T06:00:00Z') => (R.classify(t, at) || {}).type;
  const pol = 'Poland scrambles fighter jets and Finland on alert after massive Russia strikes';
  assert.deepEqual(P.independentPublishers([{ publisher: 'NewsBreak: Local News & Alerts', title: pol }, { publisher: 'Daily Express US', title: pol }, { publisher: 'AOL.co.uk', title: pol }]), ['Daily Express US']);
  assert.equal(P.independentPublishers([{ publisher: 'Reuters', title: 'Poland scrambles jets' }, { publisher: 'Daily Express US', title: pol }]).length, 2);
  for (const t of ['Trump weighs new strikes on Iran in high-level national security talks — report', 'Trump weighing new strikes on Iran to push Tehran back to talks, reports say', 'The Media Line: Trump Convenes High-Level Iran Meeting as Israel Prepares for Possible Renewed Fighting',
    'Xi says ‘historic’ meeting with Trump, Putin positive for global stability', 'Before New Year’s ceasefire, Russia plunges most of Kyiv into darkness', '宏都拉斯前副外長砲轟前政府：與台灣斷交、不代表就必須中止貿易關係',
    '商務部：延長不加徵加拿大部分進口商品反歧視關稅 (13:39) - 20261231 - 兩岸', '美國晶片出口管制將成法 中國手上的稀土牌有多大 台灣目標2030年自給一半', 'EU Adopts 22nd Package Against Russia & Parallel Sanctions On Belarus']) assert.deepEqual(d(t), [], t);
  assert.ok(d('US and Iran hold talks in Cairo').includes('DEESC|iran_gulf'));
  assert.ok(d('Second 48-hour ceasefire between Ukraine and Russia takes effect').includes('DEESC|ukraine_front'));
  assert.ok(d('宏都拉斯宣布與台灣斷交').includes('DIPLO|taiwan_strait'));
  assert.ok(d('中國宣布中止台灣ECFA早收商品關稅優惠').includes('CNTW|taiwan_strait'));
  assert.ok(d('EU Adopts 23rd Package Against Russia & Parallel Sanctions On Belarus').some(x => x.startsWith('SANCTION|')));
  for (const t of ['Hezbollah says it had no weapons on bus bombed by Israel', "Israel's Hezbollah strikes put Iran in a bind", "Saudi Arabia slams Israel's latest strikes on Syria", 'Israeli Military Admits Scale of Multi-Front War: Thousands of Strikes on Iran and Lebanon, 38,000 Structures Claimed Destroyed | Raaz News',
    'At least 22 vessels attacked in Strait of Hormuz in December, maritime security report says', 'At least 22 ships attacked in Strait of Hormuz in December', '貝魯特爆炸案不單純！真主黨無人機工廠疑遭滲透 矛頭直指以色列']) assert.equal(r(t), undefined, t);
  assert.equal(r('Israeli strike kills senior Hezbollah commander', '2026-12-28T01:00:00Z'), undefined);
  assert.equal(r('Israeli strike kills senior Hezbollah commander', '2027-02-01T01:00:00Z'), 'IL_STRIKE');
  assert.equal(r('IDF Fighter Jets Strike Village of Tibnit in Southern Lebanon'), 'IL_STRIKE');
  assert.equal(r('Tanker hit by projectile in Strait of Hormuz, UKMTO says'), 'GULF_SHIP');
  assert.equal(r('Hezbollah launches rockets at northern Israel'), 'LB_ROCKETS');
  for (const t of ['當年台灣輪流停電，鄭崇華看見什麼商機？台達電創辦人親述50年成長之路', '2027金門馬拉松期間公車部分路線調整改道或停駛', 'Chip export controls draw investor focus as Cuba concerns recede', 'China Likely to Implement Phased Retaliation Against U.S. Semiconductor Export Controls', 'China Likely to Start With Small Steps to Retaliate to Chip Restrictions',
    '美國晶片出口管制法案即將生效 中國先小規模反制、恐鎖定台積電材料', '中芯等中國晶片廠難脫ASML依賴 美國出口管制新法元旦生效雪上加霜', '林修民推動晶片出口管制修法，1月5日立法院舉行國安公聽會，四個立委辦公室協辦，力堵高階晶片走私中國的法律漏洞', '美晶片出口管制重創泰國數位轉型 官方急尋雙邊談判解套化解危機',
    "Trump's Young Aide Natalie Harp, 35, Reportedly Behind President's 'World War III' Warning to Republicans Over Restrictions on AI Chip Sales to China", '亨鑫科技(01085.HK)K)附屬因出口管制終止半導體設備採購合約']) assert.equal(C.classify(t), null, t);
  assert.equal(C.classify('台電宣布全台輪流停電'), 'POWER');
  assert.equal(C.classify('U.S. bill to restrict advanced AI chip licenses for China set to become law Jan. 1'), 'CHIPS');
  assert.equal(C.classify('中國宣布對美半導體材料實施出口管制'), 'CHIPS');
});
