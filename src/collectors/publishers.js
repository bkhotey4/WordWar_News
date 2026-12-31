// 媒體名稱與轉載判斷（各標題比對收集器共用）
// 同一家媒體的名稱變體（EnergyNow／EnergyNow.com、UDN／udn、AOL.com／AOL.ca、RTHK／香港電台新聞網）只算一家；
// 入口網站（LINE TODAY、Yahoo、MSN、AOL）轉載別家的同一篇稿不算另一家（2026-11 多次讓單一報導被算成 2 家）。
// 「尋夢園聊天室」整篇轉貼別家稿件（標題加「- 尋夢新聞」），不算獨立來源（2026-12-09 三立一篇稿被算成 2 家，讓台海升到第 2 級）
// Newswav（馬來西亞新聞彙整 App）也是轉貼別家原稿（2026-12-08 胡塞稿與 The Independent 同時間同標題，2026-12-10 稽核）
// NewsBreak（美國新聞彙整 App）轉載 Daily Express US 同一篇「波蘭戰機升空」稿被算成 2 家，讓歐洲升到原始第 2 級（2026-12-31）
const AGGREGATORS = /^(尋夢園.*|LINE TODAY|Yahoo\b.*|MSN\b.*|msn\.com|AOL\b.*|Newswav(\.com)?|NewsBreak\b.*)$/i;
// 會把舊稿標上新刊出時間重刊的媒體不算獨立來源（2026-12-06 Bol News、Bota Sot 重刊舊的北韓射彈稿讓韓半島升到第 2 級；
// 同兩家也重刊 2024 年納斯拉勒之死、2025 年對台軍售與安理會開會等舊聞）
// DD News 把 2026-03 的「Israel strikes Lebanon following Hezbollah attacks」與 2026-08 的「Israel strikes southern Syria」標成 12/09～12/10 新稿（2026-12-11 查證）
// New Age BD 把 2026-04 的美伊 45 天停火草案、2024 年的北韓濃縮鈾設施照片與中國制裁三家美企，Yeni Safak English 把 2022-04 的制裁普丁女兒，
// beninwebtv 把 2025-09 的安理會對伊朗制裁表決，都標成 2026-12-17～20 新稿（2026-12-20 晚查證）
const STALE_REPUBLISHERS = /^(Bol News|Bota Sot|DD News|New Age( BD)?|Yeni [SŞ]afak( English)?|beninwebtv(\.com)?)$/i;
// 社群平台貼文不是媒體（2026-12-11 一則 Facebook 貼文被算成一家媒體，撐住烏俄降溫訊號）
const SOCIAL = /^(www\.)?(Facebook|Instagram|Threads|TikTok|Reddit)(\.com|\.net)?$/i;
const ALIASES = [[/^(RTHK( News)?|香港電台(新聞網)?)$/i, 'rthk'], [/^(UDN|udn\.com|聯合新聞網)$/i, 'udn'], [/^BigGo( ?Finance| ?財經)?$/i, 'biggo'], [/^(台灣|臺灣)?大紀元(時報|新聞網)?$/, 'epochtimes']]; // 12/23：BigGo Finance 與 BigGo 財經是同一家的中英文版（同一則胡塞油價稿被算成 2 家）

function pubKey(name) {
  const s = String(name || '').trim();
  for (const [re, k] of ALIASES) if (re.test(s)) return k;
  return s.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '')
    .replace(/(\.(com|co|net|org|news|tw|uk|ca|au|hk|in|jp))+$/, '').replace(/[\s.\-_·]+/g, '');
}

const titleKey = t => String(t || '').replace(/[\u200b-\u200f\u2060\ufeff]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const coreTitle = t => titleKey(t).split(/\s*[|｜]\s*/)[0].replace(/\s*-\s*尋夢新聞$/, '').replace(/[\s!！?？,，、「」"'‘’“”]/g, '');

// 回傳獨立媒體名單（每家一個顯示名稱）
function independentPublishers(items) {
  const own = new Set(items.filter(i => !AGGREGATORS.test(i.publisher || '')).map(i => coreTitle(i.title)));
  const viaPortal = new Set(); // 兩個入口網站轉載同一篇稿也只算一家
  const seen = new Map();
  for (const i of items) {
    if (AGGREGATORS.test(i.publisher || '') && own.has(coreTitle(i.title))) continue;
    if (STALE_REPUBLISHERS.test(String(i.publisher || '').trim()) || SOCIAL.test(String(i.publisher || '').trim())) continue;
    const k = pubKey(i.publisher);
    if (AGGREGATORS.test(i.publisher || '')) { const c = coreTitle(i.title); if (viaPortal.has(c)) continue; viaPortal.add(c); }
    if (k && !seen.has(k)) seen.set(k, i.publisher);
  }
  return [...seen.values()];
}

// 合併新舊標題：同一網址保留最早的刊出時間，舊稿重新被抓到時不會變成新一天的事件；keep 在合併後才套用
function mergeItems(list, keep = () => true) {
  const byUrl = new Map();
  for (const i of list) {
    const old = byUrl.get(i.url);
    // 保留最早的發布時間與本站第一次抓到的時間（seenAt）
    const merged = old && Date.parse(old.publishedAt) < Date.parse(i.publishedAt) ? { ...i, publishedAt: old.publishedAt } : i;
    byUrl.set(i.url, old?.seenAt && merged.seenAt !== old.seenAt ? { ...merged, seenAt: old.seenAt } : merged);
  }
  return [...byUrl.values()].filter(keep);
}

// 標題快取只留 7 天，同一網址超過 7 天後被重新標日期就認不出來（2026-12-25：EnergyNow 12/11 的胡塞稿 12/22 換日期再出現，
// 和 TradeWinds 湊成 2 家，讓中東升到第 2 級）。已確認事件紀錄保留 35 天，用同一網址當時的刊出時間還原。
function restoreFirstSeen(items, history = []) {
  const first = new Map();
  for (const h of history || []) if (h.url && Number.isFinite(Date.parse(h.firstSeen)) && !(Date.parse(first.get(h.url)) <= Date.parse(h.firstSeen))) first.set(h.url, h.firstSeen);
  return items.map(i => Date.parse(first.get(i.url)) < Date.parse(i.publishedAt) ? { ...i, publishedAt: first.get(i.url) } : i);
}
// 同一標題在不同天重複出現（舊稿被重新標上新時間）只留最早那天
function firstDayOnly(items, dayOf) {
  const first = new Map();
  for (const it of items) { const k = titleKey(it.title), d = dayOf(it.publishedAt); if (!first.has(k) || d < first.get(k)) first.set(k, d); }
  return items.filter(it => dayOf(it.publishedAt) === first.get(titleKey(it.title)));
}

// 事件的「本站收錄」時間：目前這組報導裡最早被本站抓到的那則。舊快取的報導沒有 seenAt 時沿用上次紀錄，
// 但收錄時間不可能早於目前最早那則報導的發布時間；早於的是後來被規則排除的誤判報導留下的時間，改為未記錄
// （2026-12 寫死數據稽核：時間軸約四成事件「首則報導」晚於「本站收錄」）
function eventSeenAt(e, seenBefore, now) {
  const own = Math.min(...(e.items || []).map(i => Date.parse(i.seenAt)).filter(Number.isFinite));
  if (Number.isFinite(own)) return new Date(own).toISOString();
  const prev = seenBefore.has(e.id) ? seenBefore.get(e.id) : new Date(now).toISOString();
  return prev && Date.parse(prev) < Date.parse(e.firstSeen) - 60_000 ? null : prev;
}

module.exports = { eventSeenAt, AGGREGATORS, STALE_REPUBLISHERS, pubKey, titleKey, coreTitle, independentPublishers, mergeItems, firstDayOnly, restoreFirstSeen };
