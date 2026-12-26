// 台灣民生與供應鏈指標：非天候因素的大規模停電、外島航班船班停駛、半導體供應鏈管制、戰爭相關假訊息查核量。
// 停電、外島交通：同一天 2 家以上不同媒體報導才算確認（72 小時內有效）。
// 半導體管制、假訊息查核：平常就常出現，和過去 30 天的「3 日數量」比較，超過第 90 百分位才算異常（累積 10 天後才判定）。
const fs = require('fs');
const { independentPublishers, mergeItems, firstDayOnly, eventSeenAt, restoreFirstSeen } = require('./publishers');
const { markOk, guardClear } = require('./query_health');
const path = require('path');
const { parseRss } = require('./pla_joint');
const { baselineCheck, mergeDaily } = require('./diplomacy');

const CACHE = path.join(__dirname, '../../research/source_cache/taiwan_civil.json');
const HOUR = 3600_000, DAY = 24 * HOUR, KEEP_DAYS = 35;
const LABELS = { POWER: '非天候因素的大規模停電或電力設施受損', ISLANDS: '外島航班或船班停駛（排除天候）', CHIPS: '半導體與關鍵材料管制', DISINFO: '戰爭相關假訊息查核', MOBIL: '中國民船徵用、集結或國防動員', PANIC: '民眾因戰爭疑慮搶購物資' };
const BASELINE_TYPES = new Set(['CHIPS', 'DISINFO']);

const NEWS_QUERIES = [
  '(停電 OR 限電 OR 跳機 OR 變電所) (台灣 OR 台電) when:3d',
  '(Taiwan) (blackout OR "power outage" OR "power plant") when:3d',
  '(金門 OR 馬祖 OR 澎湖 OR 小三通) (航班 OR 船班 OR 停駛 OR 停航 OR 取消) when:3d',
  '(晶片 OR 半導體 OR 稀土 OR 鎵 OR 鍺) (出口管制 OR 實體清單 OR 禁運 OR 限制出口) when:2d',
  '(chip OR semiconductor OR "rare earth" OR gallium OR germanium) ("export controls" OR "entity list" OR ban OR restrictions) (China OR Taiwan OR TSMC) when:2d',
  '(滾裝船 OR 民船 OR 海上民兵 OR 國防動員 OR 動員令 OR 徵用) (解放軍 OR 共軍 OR 中共 OR 中國) when:3d',
  '(China OR PLA) ("ro-ro" OR "roll-on" OR ferries OR "civilian vessels" OR "maritime militia" OR mobilization) when:3d',
  '(搶購 OR 囤貨 OR 缺貨 OR 搶米 OR 排隊加油) (戰爭 OR 開戰 OR 軍演 OR 共軍 OR 台海 OR 封鎖) when:3d'
];
// 事實查核機構的公開 RSS；只計入和戰爭、國防、民生物資相關的查核
const FACTCHECK_FEEDS = [
  { name: '台灣事實查核中心', url: 'https://tfc-taiwan.org.tw/feed/' },
  { name: 'MyGoPen', url: 'https://www.mygopen.com/feeds/posts/default?alt=rss' }
];
const WAR_TOPIC = /共軍|解放軍|中共軍|開戰|戰爭|攻台|武統|飛彈|導彈|國軍|徵兵|動員|撤僑|戒嚴|斷網|停電|物資|囤積|美軍|國防|演習|台海|兩岸|投降|空襲|防空|避難|封鎖|海纜/;

const feedUrl = q => /[一-鿿]/.test(q)
  ? `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`
  : `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;

const TAIWAN = /台灣|臺灣|台電|全台|興達|大潭|林口|麥寮|通霄|協和|大林|和平電廠|台中電廠|核[一二三]|[台臺](灣)?(北|中|南|東)部|Taiwan|Taipower|[台臺]北|新北|桃園|新竹|台中|臺中|台南|臺南|高雄|基隆|宜蘭|花蓮|台東|臺東|屏東|嘉義|彰化|雲林|苗栗|南投/i;
const WEATHER = /颱風|颱|風災|水災|淹水|土石流|落雷|樹倒|強降雨|鋒面|熱帶性低氣壓|cyclone|flood|地震|豪雨|大雨|雷擊|雷雨|濃霧|大霧|起霧|東北季風|風浪|浪高|天候|海象|低能見度|能見度|強風|寒流|寒潮|typhoon|earthquake|storm|fog|weather/i;
const DRILL = /演習|演練|模擬|兵推|drill|exercise/i;
const NOT_EVENT = /討論牆|\d{3,4}大停電|週年|回顧|賠償|\?\s*$|會不會|是否|嗎[？?]?$|懶人包|一次看|專家|評論|分析|社論|analysis|opinion|explain|\bhow\b|\bwhy\b/i;

// 外島交通停駛的標題（不論原因）；分類時排除天候，建事件時再檢查同一天其他報導有沒有寫到天候（見 buildEvents）
const islandHalt = t => /金門|馬祖|澎湖|蘭嶼|綠島|小三通|Kinmen|Matsu|Penghu/i.test(t) && /(航班|班機|船班|渡輪|交通船|小三通|flights?|ferr(y|ies)).{0,10}(取消|停駛|停航|暫停|中斷|停飛|cancel|suspend|halt)|停駛|停航|停飛/i.test(t);
// 天候造成的外島停駛標題也保留（不算事件），用來排除同一天沒寫原因的停駛報導
const weatherHalt = t => islandHalt(String(t || '')) && WEATHER.test(String(t || ''));
// 「士林近 3 萬戶停電」這類區域停電不到 5 萬戶，除非標題另有全台、輪停、電廠等規模字眼
const smallOutage = t => { const m = t.match(/(\d+(?:\.\d+)?)\s*萬戶/); return !!m && parseFloat(m[1]) < 5 && !/全台|大規模|分區|輪流|輪停|限電|百萬戶|電廠|變電所|nationwide|massive|power plant/i.test(t); };
function classify(title) {
  const t = String(title || '');
  if (NOT_EVENT.test(t)) return null;
  // 12/25：「美國國會正準備明年更嚴的晶片限制」還沒有提出或通過；「What We're Watching」是多則新聞彙整
  if (/\bprepar(e|es|ing)\b.{0,12}\b(tougher|tighter|stricter|new)\b.{0,40}\b(restrictions?|controls?|curbs?)\b|^What We['’]re Watching\b/i.test(t)) return null;
  // 「藍白逼 2028 年全民限電」這類政治攻防或修法爭議不是停電事件
  const POLITICS = /藍白|綠營|國民黨|民進黨|民眾黨|立委|立法院|修法|法案|空污法|政策|20[2-9]\d年/;
  // 停電要有規模：全台、輪停、限電、上萬戶、電廠跳機或電力設施遭破壞；單一大樓或幾千戶的區域停電不算
  if (/(全台停電|全台大停電|大規模停電|分區.{0,4}停電|輪流停電|輪停|限電|\d+(\.\d+)?萬戶|百萬戶|電廠.{0,6}(跳機|停機|遭攻擊|爆炸|起火)|變電所.{0,6}(爆炸|遭破壞|遭攻擊)|nationwide blackout|massive blackout|power plant (attack|explosion|fire))/i.test(t)
    && TAIWAN.test(t) && !WEATHER.test(t) && !DRILL.test(t) && !POLITICS.test(t) && !smallOutage(t) && !(/停水/.test(t) && !/停電/.test(t))) return 'POWER';
  // 「航班取消 國軍啟用 C130 軍機協助疏運」是天候停航後的例行疏運（2026-12-10 晚）
  // 「南北海運接手馬祖小三通！替代船班不中斷」是不停駛的反向新聞（12/16）
  // 12/20：「新臺馬輪連續停航 馬祖郵包延誤」是東北季風停航造成的郵務延誤（馬祖日報），不是外島交通遭切斷
  if (islandHalt(t) && /(郵包|郵件|包裹).{0,4}(延誤|延遲)/.test(t)) return null;
  if (islandHalt(t) && !/軍機.{0,6}疏運/.test(t) && !/(不|未|沒有)(中斷|停駛|停航|停飛)|照常/.test(t) && !WEATHER.test(t) && !DRILL.test(t)) return 'ISLANDS';
  // 中國民船與動員：要有中國／共軍脈絡，排除我國全民防衛動員署、萬安演習等自己的演練
  const CHINA = /中國|中共|共軍|解放軍|大陸|陸方|China|Chinese|PLA\b|Beijing/i;
  if (CHINA.test(t) && !/全民防衛動員|全社會防衛|萬安|民安|漢光|國軍|我國/.test(t) && !/(未見|未發現|沒有|無)[^，,。　 ]{0,8}徵候|^國防部[：:]/.test(t)
    && /(滾裝船?|民船|渡輪|漁船|海上民兵|ro-?ro|roll-on|ferr(y|ies)|civilian (ships|vessels)|maritime militia).{0,24}(徵用|集結|集中|動員|演練|參演|運兵|運載|登陸|mobiliz\w*|mass\w*|gather\w*|requisition\w*|exercise|drill|landing|transport\w*)|國防動員令|動員令|全國動員|戰時狀態|徵召退役|mobilization order|declare\w* wartime/i.test(t)) return 'MOBIL';
  // 搶購：要有戰爭脈絡與台灣地點，颱風等天候造成的不算
  if (/搶購|搶買|搶米|搶水|搶泡麵|囤貨|囤積|缺貨|貨架.{0,4}(空|搬空)|排隊加油|大排長龍|panic buying|hoarding|empty shelves/i.test(t)
    && /戰爭|開戰|戰事|軍演|攻台|共軍|解放軍|台海|封鎖|局勢|飛彈|空襲|\bwar\b|invasion|blockade|missile/i.test(t)
    && (TAIWAN.test(t) || /全聯|家樂福|好市多|超市|量販|加油站/.test(t)) && !WEATHER.test(t)) return 'PANIC';
  // 「中國首次批准對美出口鎵」是放行，「籲／喊話強化管制」「管制須落實」是發言，都不是新的管制（2026-12-10）
  if (/(批准|核准|放行|恢復).{0,10}(出口|出貨)|首次(向|對)美國?出口|(approv\w*|clear\w*|resum\w*) .{0,20}(shipments?|exports?)\b|for first time since|[籲]|喊話|須落實|落實出口管制|must be enforced/i.test(t)) return null;
  // 12/10 晚：荷蘭部長赴美「阻止」新管制、反對制裁是反向新聞；「繞道美國租算力」是規避既有管制，都不是新的管制
  if (/\b(bid|effort) to (halt|avert|stop|block)\b|\bto avert\b|\b(opposes?|pushes back)\b|繞開|繞道|閃避/i.test(t)) return null;
  // 12/11：管制法案卡關、遭否決、外國拒絕配合、評論稱管制無效，都不是新的管制
  if (/\bin peril\b|\bfails? to advance\b|\brejects?\b|\bdon['’]t work\b|(法案|管制).{0,10}(否決|卡關)/i.test(t)) return null;
  // 12/11 晚：盤中股價、黑市價、走私轉向他國、公司重訊澄清、法案卡在年底議程，都是既有管制的後續，不是新的管制
  if (/盤中|重挫|\bstocks? (to watch|falls?|drops?|slides?)\b|黑市|black market|走私.{0,6}轉向|smugglers? turn|重訊|\blogjam\b/i.test(t)) return null;
  // 12/19：盧特尼克赴參院聽證、議員質詢、美光財報示警、川普口誤「台灣晶片中國製造」，都是既有管制的討論，不是新的管制
  if (/\bhearing\b|\bgrill(s|ed|ing)?\b|\bscrutiny\b|\bsenators?\b|聽證|參議員|國會.{0,8}調查|(Lutnick|盧特尼克).{0,40}(defend|deflect|den(y|ies)|mislead|tells|says|under fire|揭|爆|認為)|(美光|Micron).{0,12}(示警|稱|flags?|warns?)|川普(談|稱).{0,20}晶片/i.test(t) && !/列入實體清單|\badds \d+ entities\b/i.test(t)) return null;
  // 12/19 晚：紐時回顧黃仁勳在拜登時期遊說、評論稱管制擋不住、中企照買、川普口誤，都不是新的管制
  if (/黃仁勳.{0,20}施壓|\blobbied\b|\bbehind-the-scenes\b|\bclashes with\b|\bdespite (U\.?S\.? )?export (restrictions|controls)\b|\bdespite U\.?S\.? export\b|\baren['’]t keeping\b|先說台灣製造|談出口管制.{0,4}川普/i.test(t)) return null;
  // 12/20：中企另尋替代技術或海外算力、議員施壓、企業評估影響，都是既有管制的後續，不是新的管制
  if (/\bexplor(e|es|ing)\b.{0,50}\b(alternative|data cent(er|re)s)|\bseek ways around\b|\bfinds alternative routes\b|\beyeing\b.{0,20}\bdata cent(er|re)s\b|\bpresses\b.{0,30}\bSecretary\b|\bdouble standards\b|\bseen as resilient\b|影響極小|\bpotential easing\b/i.test(t)) return null;
  // 12/20 晚：比爾蓋茲稱管制可笑又無效、川普回應管制問題、代工廠晶片失竊的影響評估，都是對既有管制的談論，不是新的管制
  if (/\blaughable\b|\bineffective\b|回應.{0,16}出口管制問題|出口管制有何影響/i.test(t)) return null;
  // 12/23 晚：鎵三年來首度輸美是放寬；川普對是否簽署法案猶豫是反向新聞；投資人不理會、評論稿都不是新的管制
  if (/首度輸美|\bends \d{4} export ban\b|\bshrug off\b|^Op-ed\b|川普[^。]{0,24}(質疑|疑慮|踩煞車|再看看|未承諾)|(再看看|拒簽)[^。]{0,10}川普|拒簽晶片|\bTrump\b.{0,40}\b(undecided|unsure|hesitat\w*|leaves open|whether he['’]ll sign)\b/i.test(t)) return null;
  // 12/19 稽核：「美中晶片與稀土戰暫時停火、管制凍結至 2027」「管制延後」是暫停或放寬，不是新的管制
  if (/停火|凍結|暫停|延後|暫緩|休戰|\btruce\b|\bpaus\w*|\bfreez\w*|\bfroze\w*|\bdelay\w*|\bpostpon\w*|\bmislead\w*/i.test(t)) return null;
  // 12/24 晚：伊朗無人機裡找到輝達晶片（管制「受考驗」）、管制沒有落實、川普傾向否決或不挺、陸委會「持續關注」影響，都不是新的管制
  if (/(出口)?管制受考驗|\bnot being enforced\b|\bwillingness to veto\b|\bbalks at signing\b|川普[^，,。！]{0,6}不挺|陸委會[：:][^，,。]{0,4}持續關注/i.test(t)) return null;
  // 12/24：「中國正權衡稀土禁運」「揚言／傳擬擴大稀土管制」與稀土股因此上漲，是考慮或威脅，還沒有宣布新的管制
  if (/rare[- ]earth|稀土/i.test(t) && !/宣布|正式|公告|生效|即起|\bannounc\w*|\bimpos(es|ed)\b|\btakes? effect\b/i.test(t)
    && /\b(weigh(s|ed|ing)?|mull(s|ed|ing)?|eyes|eyeing|threaten\w*)\b|\bfears?\b|\bban\b.{0,12}\bif\b|揚言|不排除|[擬研喊][^，,。]{0,10}(稀土|出口管制|禁運)/i.test(t)) return null;
  if (/晶片|半導體|稀土|鎵|鍺|光刻|台積電|chip|semiconductor|rare earth|gallium|germanium|lithograph|ASML|TSMC/i.test(t)
    && /出口管制|實體清單|禁運|限制出口|禁止出口|管制措施|export control|entity list|\bban(s|ned)?\b|restrict\w*|sanction\w*/i.test(t)
    && !/\burg\w*|could|may|might|consider\w*|呼籲|考慮|研議|可能/i.test(t)) return 'CHIPS';
  return null;
}

const taipeiDate = iso => new Date(Date.parse(iso) + 8 * HOUR).toISOString().slice(0, 10);
function buildEvents(items, now = Date.now()) {
  const groups = new Map();
  items = firstDayOnly(items, taipeiDate);
  // 「金門小三通停航 船班暫停」這類沒寫原因的標題，同一天別家若寫明是強風、濃霧，就是天候停航，不算（2026-12 寫死數據稽核）
  const weatherHaltDays = new Set(items.filter(it => weatherHalt(it.title)).map(it => taipeiDate(it.publishedAt)));
  for (const it of items) {
    if (Date.parse(it.publishedAt) > now + 10 * 60_000) continue;
    const type = it.type || classify(it.title); if (!type) continue;
    if (type === 'ISLANDS' && weatherHaltDays.has(taipeiDate(it.publishedAt))) continue;
    const id = `${type}|${taipeiDate(it.publishedAt)}`;
    const g = groups.get(id) || { id, type, date: taipeiDate(it.publishedAt), items: [] };
    if (!g.items.some(x => x.url === it.url)) g.items.push(it);
    groups.set(id, g);
  }
  return [...groups.values()].map(g => {
    g.items.sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
    const publishers = independentPublishers(g.items);
    // 假訊息查核由查核機構自己發布，不需要 2 家媒體確認
    return { ...g, count: g.items.length, publishers, confirmed: g.type === 'DISINFO' || publishers.length >= 2, firstSeen: g.items[0].publishedAt, items: g.items.slice(0, 6) };
  }).sort((a, b) => b.firstSeen.localeCompare(a.firstSeen));
}

// 事實查核 RSS（WordPress／Blogger 格式）
function parseFactcheck(xml, name) {
  const dec = s => String(s || '').replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).trim();
  return [...String(xml).matchAll(/<item\b[\s\S]*?<\/item>/g)].map(m => {
    const b = m[0], get = tag => dec((b.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`)) || [])[1]);
    const cats = [...b.matchAll(/<category\b[^>]*>([\s\S]*?)<\/category>/g)].map(x => dec(x[1])).join(' ');
    const d = new Date(get('pubDate'));
    return { title: get('title'), url: get('link'), publishedAt: Number.isFinite(d.getTime()) ? d.toISOString() : null, publisher: name, cats };
  }).filter(i => i.title && /^https:\/\//.test(i.url) && i.publishedAt && WAR_TOPIC.test(`${i.title} ${i.cats}`))
    .map(({ cats, ...i }) => ({ ...i, type: 'DISINFO' }));
}

function readCache(file = CACHE) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
let inFlight = null;
function refreshTaiwanCivil(opts = {}) { if (!inFlight) inFlight = collect(opts).finally(() => { inFlight = null; }); return inFlight; }
async function collect({ force = false, file = CACHE, fetchImpl = fetch, now = Date.now() } = {}) {
  const prev = readCache(file) || { items: [], daily: {} };
  if (!force && prev.lastAttempt && now - Date.parse(prev.lastAttempt) < 30 * 60_000) return prev;
  const errors = [], fresh = [], okQueries = [];
  const get = async url => { const res = await fetchImpl(url, { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'Mozilla/5.0 WorldWarNews/2.0' } }); if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.text(); };
  for (const q of NEWS_QUERIES) {
    try { fresh.push(...parseRss(await get(feedUrl(q))).filter(i => classify(i.title) || weatherHalt(i.title))); okQueries.push(q); } catch (e) { errors.push(`${q.slice(0, 20)}…: ${e.message}`); }
  }
  for (const f of FACTCHECK_FEEDS) {
    try { fresh.push(...parseFactcheck(await get(f.url), f.name)); okQueries.push(f.name); } catch (e) { errors.push(`${f.name}: ${e.message}`); }
  }
  const total = NEWS_QUERIES.length + FACTCHECK_FEEDS.length;
  // 標題只留 7 天；之後只留每日篇數與確認過的事件
  for (const i of fresh) i.seenAt ||= new Date(now).toISOString(); // 本站第一次抓到這則的時間（mergeItems 保留舊的）
  const items = mergeItems(restoreFirstSeen([...(prev.items || []), ...fresh], prev.history), i => now - Date.parse(i.publishedAt) <= 7 * DAY && (i.type === 'DISINFO' || classify(i.title) || weatherHalt(i.title)));
  const events = buildEvents(items, now);
  const counts = {};
  for (const e of events) (counts[`${e.type}|taiwan_strait`] ||= {})[e.date] = e.count;
  const daily = mergeDaily(prev.daily, counts, now);
  // 本站第一次收錄的時間（之後沿用）；舊紀錄沒有這欄就維持空白，不補猜
  const seenBefore = new Map((prev.history || []).map(h => [h.id, h.seenAt]));
  const compact = e => ({ id: e.id, type: e.type, theater: 'taiwan_strait', date: e.date, firstSeen: e.firstSeen, publishers: e.publishers.length, title: e.items[0].title, url: e.items[0].url, publisher: e.items[0].publisher, seenAt: eventSeenAt(e, seenBefore, now) });
  const stillValid = e => e.type === 'DISINFO' || classify(e.title) === e.type;
  const history = [...new Map([...(prev.history || []).filter(stillValid), ...events.filter(e => e.confirmed && e.type !== 'DISINFO').map(compact)]
    .filter(e => now - Date.parse(e.firstSeen) <= KEEP_DAYS * DAY).map(e => [e.id, e])).values()].sort((a, b) => b.firstSeen.localeCompare(a.firstSeen)).slice(0, 200);
  const out = { lastAttempt: new Date(now).toISOString(), queryOk: markOk(prev.queryOk, okQueries, now), lastSuccess: errors.length * 2 <= total ? new Date(now).toISOString() : prev.lastSuccess || null,
    status: errors.length ? (errors.length < total ? 'DEGRADED' : 'OFFLINE') : 'ONLINE', errors, items, events, daily, history };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(out)); fs.renameSync(tmp, file);
  return out;
}

const WEATHER_TYPES = new Set(['POWER', 'ISLANDS', 'PANIC']);
function assessCivilRaw(cache, type, now = Date.now()) {
  if (!cache?.lastSuccess || now - Date.parse(cache.lastSuccess) > 12 * HOUR || (cache.lastAttempt && Date.parse(cache.lastAttempt) - Date.parse(cache.lastSuccess) > 2 * HOUR)) return null;
  // 天候排除清單擴充後，舊快取裡已歸類的天候事件也要剔除
  const weatherBound = e => WEATHER_TYPES.has(e.type) && (e.items || []).some(it => WEATHER.test(it.title || ''));
  const recent = (cache.events || []).filter(e => e.type === type && now - Date.parse(e.firstSeen) <= 72 * HOUR && Date.parse(e.firstSeen) <= now && !weatherBound(e));
  // 規則修正後，快取裡已確認的事件要用新規則與獨立媒體數重新檢查
  const stillMatches = e => type === 'DISINFO' || !e.items || independentPublishers(e.items.filter(it => classify(it.title) === type)).length >= 2;
  const confirmed = recent.filter(e => e.confirmed && stillMatches(e));
  let extra = '';
  if (BASELINE_TYPES.has(type)) {
    const b = baselineCheck(cache.daily, `${type}|taiwan_strait`, now);
    if (!b.ready) return { status: 'UNKNOWN', observedAt: cache.lastSuccess, sources: [], summary: `${LABELS[type]}基準累積中（${b.days}/10 天），近 3 天 ${b.recent} 則。` };
    if (!(confirmed.length && b.above && b.recent >= 3)) return { status: 'CLEAR', observedAt: cache.lastSuccess, sources: [], summary: `${LABELS[type]}近 3 天 ${b.recent} 則，在常態範圍內（P90 ${b.p90}）。` };
    extra = `（近 3 天 ${b.recent} 則，高於過去 30 天常態 P90 ${b.p90}）`;
  } else if (!confirmed.length) {
    return { status: 'CLEAR', observedAt: cache.lastSuccess, sources: [], summary: `近 72 小時沒有 2 家以上媒體確認的${LABELS[type]}${recent.length ? `（另有 ${recent.length} 則單一媒體報導待確認）` : ''}。` };
  }
  const e = confirmed[0], uniq = e.items.filter((it, i, arr) => arr.findIndex(x => x.publisher === it.publisher) === i).slice(0, 3);
  return { status: 'TRIGGERED', observedAt: e.firstSeen,
    summary: `${e.date.slice(5).replace('-', '/')} ${LABELS[type]}：${uniq[0].title.slice(0, 90)}${extra}`.slice(0, 300),
    sources: uniq.map(it => ({ url: it.url, publisher: it.publisher, sourceClass: type === 'DISINFO' ? 'EXTERNAL_ASSESSMENT' : 'INDEPENDENT_MEDIA', publishedAt: it.publishedAt })) };
}

// 部分查詢久未成功時，「沒有命中」改為無法判定（假訊息只看查核來源，其餘只看新聞查詢）
function assessCivil(cache, type, now = Date.now()) {
  const keys = type === 'DISINFO' ? FACTCHECK_FEEDS.map(f => f.name) : NEWS_QUERIES;
  return guardClear(assessCivilRaw(cache, type, now), cache, keys, now);
}

module.exports = { refreshTaiwanCivil, classify, parseFactcheck, buildEvents, assessCivil, readCache, CACHE, LABELS };
