// 海洋委員會海巡署「海巡新聞」官方 RSS：中國海警闖入金門、馬祖限制（禁止）水域或侵擾的官方新聞稿。
// 用途：與現有「媒體標題比對」的海警指標（tw_coast_guard）並行，累積幾週後比較兩者，再決定是否以官方來源取代。
// 2026-12-04 試行：只顯示、不計入燈號（站主同意「做 1/3/4」）。
const fs = require('fs');
const path = require('path');

const FEED = 'https://www.cga.gov.tw/GipOpen/wSite/rss?ctNode=650&mp=999';
const PAGE = 'https://www.cga.gov.tw/GipOpen/wSite/lp?ctNode=650&mp=999';
const CACHE = path.join(__dirname, '../../research/source_cache/cga_news.json');
const HOUR = 3600_000, DAY = 24 * HOUR;

const CCG = /中國海警|海警船|海警艦|陸籍?公務船|中國公務船|中共海警|福建海警/;
const WHERE = /金門|馬祖|東引|烏坵|東沙|限制水域|禁止水域|我國?(海域|水域)|東部海域|[臺台]灣島以東|侵擾|闖|驅離|登檢|登臨|查扣|扣押|假執法|執法巡查|常態化?巡查|擾/;
// 走私、救難等一般勤務新聞不算；「海警」若只出現在交流、合作、司法互助語境也不算；中國海警跟監日本巡視船不是對台事件
// 含東部海域「常態化巡查」編隊（2026 年起中國海警在台灣以東巡航）與查扣台灣漁船
const NOT = /走私|救難|救援|偷渡|毒品|交流|合作|互助|研討|演講|頒獎|日本.{0,12}(巡視船|海上保安)/;
const classify = title => CCG.test(title) && WHERE.test(title) && !NOT.test(title);

function readCache(file = CACHE) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { items: [] }; } }
function writeCache(data, file = CACHE) { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(data, null, 1)); fs.renameSync(tmp, file); }
const decode = s => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const tag = (xml, name) => decode((xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`)) || [])[1]);

function parseFeed(xml) {
  return String(xml).split('<item>').slice(1).map(it => {
    const title = tag(it, 'title'), link = tag(it, 'link').replace(/^http:\/\//, 'https://');
    const at = Date.parse(tag(it, 'pubDate'));
    return { title, url: /^https:\/\/www\.cga\.gov\.tw\//.test(link) ? link : PAGE, publishedAt: Number.isFinite(at) ? new Date(at).toISOString() : null, summary: tag(it, 'description').slice(0, 240), incursion: classify(title) };
  }).filter(i => i.title && i.publishedAt);
}

let inFlight = null;
function refreshCgaNews(options = {}) { if (!inFlight) inFlight = collect(options).finally(() => { inFlight = null; }); return inFlight; }
async function collect({ force = false, file = CACHE, fetchImpl = fetch, now = Date.now() } = {}) {
  const cache = readCache(file);
  if (!force && cache.lastAttempt && now - Date.parse(cache.lastAttempt) < 1 * HOUR) return cache;
  cache.lastAttempt = new Date(now).toISOString();
  try {
    const res = await fetchImpl(FEED, { signal: AbortSignal.timeout(45000), headers: { 'User-Agent': 'WordWarNews/2.0 (personal research bot)' } });
    if (!res.ok) throw new Error(`海巡署 HTTP ${res.status}`);
    const xml = await res.text();
    if (!/<rss[\s>]/.test(xml)) throw new Error('海巡署 RSS 格式改變');
    const fresh = parseFeed(xml).filter(i => now - Date.parse(i.publishedAt) <= 120 * DAY);
    const byUrl = new Map((cache.items || []).map(i => [i.url + '|' + i.title, i]));
    for (const i of fresh) byUrl.set(i.url + '|' + i.title, { ...i, incursion: classify(i.title) });
    const items = [...byUrl.values()].map(i => ({ ...i, incursion: classify(i.title) })).filter(i => now - Date.parse(i.publishedAt) <= 120 * DAY)
      .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
    Object.assign(cache, { items, status: 'ONLINE', lastSuccess: new Date(now).toISOString(), error: null });
  } catch (e) { Object.assign(cache, { status: 'DEGRADED', error: String(e.message || e).slice(0, 200) }); }
  writeCache(cache, file);
  return cache;
}

// 近 72 小時有海巡署發布的中國海警闖入／侵擾新聞稿即觸發（官方來源，1 則即可）
function assessCgaNews(cache, now = Date.now()) {
  if (!cache?.lastSuccess || now - Date.parse(cache.lastSuccess) > 12 * HOUR) return { status: 'UNKNOWN', summary: `海巡署新聞稿${cache?.lastSuccess ? '超過 12 小時沒有成功擷取' : '尚未成功擷取'}${cache?.error ? `（${cache.error.slice(0, 60)}）` : ''}，無法判定。`, sources: [] };
  const inc = (cache.items || []).filter(i => i.incursion && Date.parse(i.publishedAt) <= now);
  const recent = inc.filter(i => now - Date.parse(i.publishedAt) <= 72 * HOUR);
  const month = inc.filter(i => now - Date.parse(i.publishedAt) <= 30 * DAY).length;
  const src = i => ({ url: i.url, publisher: '海洋委員會海巡署（官方新聞稿）', sourceClass: 'OFFICIAL', publishedAt: i.publishedAt, title: i.title });
  if (recent.length) return { status: 'TRIGGERED', observedAt: recent[0].publishedAt, value: recent.length,
    summary: `海巡署近 72 小時發布 ${recent.length} 則中國海警闖入或侵擾新聞稿：${recent[0].title}（近 30 天共 ${month} 則）`, sources: recent.slice(0, 3).map(src) };
  return { status: 'CLEAR', observedAt: cache.lastSuccess, summary: `海巡署近 72 小時沒有中國海警闖入或侵擾的新聞稿（近 30 天共 ${month} 則${inc[0] ? `，最近一則 ${inc[0].publishedAt.slice(0, 10)}` : ''}）。`,
    sources: [{ url: PAGE, publisher: '海洋委員會海巡署（官方新聞稿）', sourceClass: 'OFFICIAL', publishedAt: cache.lastSuccess }] };
}

module.exports = { refreshCgaNews, assessCgaNews, parseFeed, classify, readCache, CACHE, FEED, PAGE };
