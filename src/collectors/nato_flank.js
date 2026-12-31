// 歐洲與北約東翼自動指標：以 Google News 標題比對「領空遭侵犯」與「戰機緊急升空／機場關閉」，
// 同一天同一類事件有 2 家以上不同媒體報導才算確認（72 小時內有效）。沒有確認事件時回報「未觸發」，
// 讓預警燈號在研究紀錄過期時也能判定，而不是顯示「無法判定」。
const fs = require('fs');
const { independentPublishers, mergeItems, firstDayOnly } = require('./publishers');
const { markOk, guardClear } = require('./query_health');
const path = require('path');
const { parseRss } = require('./pla_joint');

const CACHE = path.join(__dirname, '../../research/source_cache/nato_flank.json');
const HOUR = 3600_000;
const COUNTRY = /\b(Poland|Polish|Romania|Romanian|Lithuania|Latvia|Estonia|Baltic|Moldova|Slovakia|Finland)\b|波蘭|羅馬尼亞|立陶宛|拉脫維亞|愛沙尼亞|波羅的海/i;
const QUERIES = [
  '(Poland OR Romania OR Lithuania OR Latvia OR Estonia) ("airspace violation" OR "violated airspace" OR "entered airspace" OR "drone incursion" OR "drone crashed") when:3d',
  '(Poland OR Romania) ("scrambled" OR "fighter jets" OR "airport closed" OR "airports closed") (Russian OR Russia) when:3d',
  '(波蘭 OR 羅馬尼亞 OR 波羅的海) (領空 OR 無人機 OR 戰機升空 OR 緊急升空) when:3d'
];
const feedUrl = q => /[一-鿿]/.test(q)
  ? `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`
  : `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;

// AIRSPACE：領空遭侵犯／無人機墜落境內；RESPONSE：戰機升空、機場關閉、交戰規則
function classify(title) {
  const t = String(title || '');
  if (!COUNTRY.test(t)) return null;
  // 回顧、調查結案、評論類標題不是新事件；LINE TODAY「討論牆」是舊稿轉貼
  if (/investigat|inquir|prosecut|probe|closed (the )?case|closes (the )?(case|investigation|probe)|anniversar|lessons|analysis|opinion|explain|\bhow\b|\bwhy\b|\bwhat\b|challenge|highlights|years? (after|ago)|months? (after|ago)|\b\d+ times\b|so far this year|今年(以來)?已|累計|討論牆|調查|週年|回顧|分析|評論/i.test(t)) return null;
  // 12/24：「加拿大部分銀行分行現金被領空，波蘭籲民眾備現金」的「領空」是提領一空，不是領空
  if (/(現金|存款|鈔票|提款機|ATM)[^，,。]{0,6}領空/i.test(t)) return null;
  // 12/26：「歐洲領袖聲援芬蘭」「北約將加強防禦」是對 12/24 侵犯領空的後續表態，不是新的一次侵犯
  if (/\bexpress(es|ed)?\b.{0,12}\bsolidarity\b|\bto (strengthen|boost|bolster) (its )?(air )?defen[cs]es\b.{0,10}\bafter\b|聲援/i.test(t)) return null;
  // 12/26 晚：「影片是否顯示波蘭戰機攔截俄國偵察機？」是影片查核，「冰島與芬蘭站在一起」是後續表態，都不是新事件
  if (/^\s*Does (the|this) (video|photo|image|footage)\b|\bfact[- ]?check\b|\bstands? with (Finland|Poland|Estonia|Latvia|Lithuania|Romania)\b/i.test(t)) return null;
  // 12/27 晚：「芬蘭研判俄國誤射巡弋飛彈」是對 12/24 事件的研判，不是新的侵犯
  if (/\bsees signs\b.{0,30}\bmisfired\b/i.test(t)) return null;
  // 12/28 晚：「波蘭揚言／將回應無人機入侵」是對 12/27 事件的表態，「耶誕期間入侵波蘭、芬蘭、摩爾多瓦」是彙整舊事件，都不是新的侵犯
  if (/\bvows? (a )?response\b|\bwill respond to\b|\bChristmas incursions\b/i.test(t)) return null;
  // 12/29：「普京稱波蘭指控無人機侵犯領空不屬實」是俄方否認，不是新的侵犯
  if (/(說法|指控)[^，,。]{0,2}(不屬實|不實)/.test(t)) return null;
  // 12/29 晚：「波蘭指俄國想分化北約」「圖斯克出示證據」是對 12/27 事件的後續表態，「俄國在北約邊境事件增加」是彙整，「緊急升空是去年的 6 倍」是統計，都不是新事件
  if (/\bdivid(e|ing) NATO\b|分化北約|\bpresents evidence\b|\bis increasing incidents\b|是\s*20\d\d\s*年的\s*\d+(\.\d+)?\s*倍/i.test(t)) return null;
  // 12/30：「波蘭確認早前墜落的無人機是俄製」「耶誕無人機是俄國的，將把證據送交克里姆林宮」「俄國想分化盟國」「波蘭對俄指控」都是 12/27 事件的後續，不是新的侵犯
  if (/確認[^，,。]{0,4}(早前|日前|先前)|\btrying to ['‘’]?divide\b|\bChristmas drone incursion was\b|\baccusations against Russia\b/i.test(t)) return null;
  // 12/30 晚：普丁為 12/23 飛彈誤入芬蘭致歉，是對舊事件的表態，不是新的侵犯
  if (/\b(Putin|Kremlin|Moscow|Russia) apologi[sz]es\b|(普丁|普京|克里姆林宮|俄羅斯|俄國)[^，,。]{0,8}(致歉|道歉)/i.test(t)) return null;
  // 12/31：「北約三度升空伴飛俄機」是 12/21～27 的一週彙整（英國防務期刊）；愛沙尼亞援引第四條是 2025-09 舊稿重標日期；「波蘭準備回應」是 12/27 事件的後續，都不是新事件
  if (/\bscrambled\b.{0,20}\b(two|three|four|five|six|seven|eight|nine|ten|\d+) times\b|^Estonia invokes Nato Article 4 after Russian airspace violation\s*$|\bprepares (a )?response after\b/i.test(t)) return null;
  // 「應該擊落侵犯領空的俄國物體」「領空若遭威脅有權擊落」是發言；「未偵測到領空遭侵犯」是反向新聞；召見大使是對舊事件的表態（2026-12-02 讓北約領空亮燈）
  const airTalk = /\b(should|must|would|could|will|may|might|ready to|right to|threaten\w*|vows?|warns?) (\w+ ){0,3}shoot\w* down|\bif\b|\bno (\w+ )?violation|did not (violate|enter)|not violated|den(y|ies|ied)\b|summon\w*|若|有權|沒有|未(遭|發現|偵測|侵犯)|否認|召見/i.test(t)
    // 「俄無人機屢闖領空，羅馬尼亞盼北約增援」是對累積情況的求援，沒有新一次侵犯（2026-12-02 讓北約領空亮燈）
    || /屢(侵|闖|犯|遭)|repeated(ly)? (\w+ ){0,3}(violat\w*|incursions?|intru\w*)/i.test(t)
    // 「波蘭提議在烏領空擊落俄導彈」「俄警告波蘭勿在烏領空擊落」是烏克蘭領空的政策爭論；「參謀總長致信北約警告防空不足」是對 11/22 舊侵犯的後續表態（2026-12-04 讓北約領空亮燈）
    // 「波蘭海灘無人機殘骸 應為軍演自家人墜毀」是自己的無人機，不是侵犯領空（2026-12-10）
    || /(應為|屬於|證實為|係).{0,4}(軍演|演習|自家|我方|己方)|自家(人|軍|無人機)|\b(its|their|our) own (military )?(drone|UAV)/i.test(t)
    || /烏(克蘭)?領空|ukrain\w* airspace|over (western )?ukraine|致信|去信|\bletter\b/i.test(t);
  if (!airTalk && /airspace (violation|was violated)|violat\w* (\w+ ){0,2}airspace|entered (\w+ )?airspace|incursion|drone (crash|fell|debris|wreck)|debris (found|fell)|領空|墜落|殘骸/i.test(t)) return 'AIRSPACE';
  // 「fighter jets」單獨出現不算：交機、採購新聞（例如波蘭新到 2 架 F-35）不是緊急升空
  if (/\b(received|receives|delivered|deliver(y|ies)|touched down|arriv\w*|purchas\w*|order(s|ed)?|buy|acquir\w*)\b|交機|採購|抵達/i.test(t) && !/scrambl|緊急升空|戰機升空/i.test(t)) return null;
  if (/scrambl|fighter jets (were )?(sent|deployed|launched|intercept\w*)|jets (were )?(sent|deployed)|airports? (closed|shut|suspend)|rules of engagement|緊急升空|戰機升空|機場關閉/i.test(t)) return 'RESPONSE';
  return null;
}

const taipeiDate = iso => new Date(Date.parse(iso) + 8 * HOUR).toISOString().slice(0, 10);
function buildEvents(items, now = Date.now()) {
  const groups = new Map();
  items = firstDayOnly(items, taipeiDate);
  for (const it of items) {
    if (Date.parse(it.publishedAt) > now + 10 * 60_000) continue;
    const type = classify(it.title); if (!type) continue;
    const id = `${type}|${taipeiDate(it.publishedAt)}`;
    const g = groups.get(id) || { id, type, date: taipeiDate(it.publishedAt), items: [] };
    if (!g.items.some(x => x.url === it.url)) g.items.push(it);
    groups.set(id, g);
  }
  return [...groups.values()].map(g => {
    g.items.sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
    const publishers = independentPublishers(g.items);
    return { ...g, publishers, confirmed: publishers.length >= 2, firstSeen: g.items[0].publishedAt, items: g.items.slice(0, 6) };
  }).sort((a, b) => b.firstSeen.localeCompare(a.firstSeen));
}

function readCache(file = CACHE) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
let inFlight = null;
function refreshNatoFlank(opts = {}) { if (!inFlight) inFlight = collect(opts).finally(() => { inFlight = null; }); return inFlight; }
async function collect({ force = false, file = CACHE, fetchImpl = fetch, now = Date.now() } = {}) {
  const prev = readCache(file) || { items: [] };
  if (!force && prev.lastAttempt && now - Date.parse(prev.lastAttempt) < 30 * 60_000) return prev;
  const errors = [], fresh = [], okQueries = [];
  for (const q of QUERIES) {
    try {
      const res = await fetchImpl(feedUrl(q), { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'Mozilla/5.0 WordWarNews/2.0' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      fresh.push(...parseRss(await res.text()));
      okQueries.push(q);
    } catch (e) { errors.push(`${q.slice(0, 24)}…: ${e.message}`); }
  }
  const items = mergeItems([...(prev.items || []), ...fresh], i => now - Date.parse(i.publishedAt) <= 14 * 24 * HOUR);
  const out = { lastAttempt: new Date(now).toISOString(), queryOk: markOk(prev.queryOk, okQueries, now), lastSuccess: errors.length * 2 <= QUERIES.length ? new Date(now).toISOString() : prev.lastSuccess || null,
    status: errors.length ? (errors.length < QUERIES.length ? 'DEGRADED' : 'OFFLINE') : 'ONLINE', errors, items, events: buildEvents(items, now) };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(out, null, 1)); fs.renameSync(tmp, file);
  return out;
}

// 給預警看板：72 小時內有確認事件 → 觸發；來源 12 小時內有更新但沒有確認事件 → 未觸發；來源過期 → 無法判定
function assessNatoRaw(cache, type, now = Date.now()) {
  if (!cache?.lastSuccess || now - Date.parse(cache.lastSuccess) > 12 * HOUR || (cache.lastAttempt && Date.parse(cache.lastAttempt) - Date.parse(cache.lastSuccess) > 2 * HOUR)) return null;
  const recent = (cache.events || []).filter(e => e.type === type && now - Date.parse(e.firstSeen) <= 72 * HOUR && Date.parse(e.firstSeen) <= now);
  const label = type === 'AIRSPACE' ? '領空遭侵犯' : '戰機升空或機場關閉';
  // 規則修正後，快取裡已確認的事件要用新規則與獨立媒體數重新檢查
  const hit = recent.find(e => e.confirmed && (!e.items || independentPublishers(e.items.filter(it => classify(it.title) === type)).length >= 2));
  if (!hit) return { status: 'CLEAR', observedAt: cache.lastSuccess, sources: [],
    summary: `近 72 小時沒有 2 家以上媒體確認的${label}${recent.length ? `（另有 ${recent.length} 則單一媒體報導待確認）` : ''}。` };
  const uniq = hit.items.filter((it, i, arr) => arr.findIndex(x => x.publisher === it.publisher) === i).slice(0, 3);
  return { status: 'TRIGGERED', observedAt: hit.firstSeen,
    summary: `${hit.date.slice(5).replace('-', '/')} ${hit.publishers.length} 家媒體報導${label}：${uniq[0].title.slice(0, 90)}`,
    sources: uniq.map(it => ({ url: it.url, publisher: it.publisher, sourceClass: 'INDEPENDENT_MEDIA', publishedAt: it.publishedAt })) };
}

// 部分查詢久未成功時，「沒有命中」改為無法判定
function assessNato(cache, type, now = Date.now()) { return guardClear(assessNatoRaw(cache, type, now), cache, QUERIES, now); }

module.exports = { refreshNatoFlank, classify, buildEvents, assessNato, readCache, CACHE, QUERIES };
