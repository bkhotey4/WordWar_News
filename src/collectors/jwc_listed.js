// 倫敦保險市場聯合戰爭委員會（Joint War Committee, JWC）戰爭險「列名區域」通報（JWLA 系列）。
// 來源：國際保險人協會（IUA）公開的 JWC Risk List 頁面，列出歷次 JWLA 通報與標題。
// 用途：保險業把台灣周邊列入戰爭險區域是罕見、強烈的市場風險判斷。以通報標題判斷地區
//（例如「JWLA-033 Iran」「JWLA-035 Black Sea」）；標題只寫「Listed Areas」總表的新通報，無法從標題得知地區，標為待人工確認。
// 2026-12-04 試行：只顯示、不計入燈號（站主同意「做 1/3/4」）。
const fs = require('fs');
const path = require('path');

const PAGE = 'https://iua.co.uk/IUANew/UnderwritingItems/Committees/Joint_War_Committee_Risk_List.aspx';
const CACHE = path.join(__dirname, '../../research/source_cache/jwc_listed.json');
const HOUR = 3600_000, DAY = 24 * HOUR;
const REGION = {
  taiwan_strait: /Taiwan|China|East China Sea|South China Sea|Philippin|Japan|Kinmen|Matsu/i,
  south_china_sea: /South China Sea|Philippin|Spratly|Paracel/i,
  iran_gulf: /Iran|Gulf|Hormuz|Oman|Saudi|Qatar|Kuwait|Bahrain|Emirates|UAE|Iraq/i,
  middle_east: /Red Sea|Yemen|Israel|Leban|Aden|Djibouti|Eritrea|Syria|Gaza/i,
  ukraine_front: /Black Sea|Azov|Ukrain|Russia/i,
  europe_security: /Baltic|Poland|Lithuania|Latvia|Estonia|Finland|Russia/i
};
const GENERIC = /^JWLA-?\d+\s+(JWC\s+)?(Listed Areas|Hull War)/i;

function readCache(file = CACHE) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { circulars: [] }; } }
function writeCache(data, file = CACHE) { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(data, null, 1)); fs.renameSync(tmp, file); }

function parsePage(html) {
  const out = new Map();
  for (const m of String(html).matchAll(/<a[^>]+href="([^"]*JWLA[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const title = m[2].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    const id = (title.match(/JWLA-?\s?(\d{3})/i) || [])[1];
    if (!id || out.has(id)) continue;
    let url; try { url = new URL(m[1].replace(/&amp;/g, '&'), PAGE).href; } catch { url = PAGE; }
    out.set(id, { id: `JWLA-${id}`, num: Number(id), title, url });
  }
  return [...out.values()].sort((a, b) => b.num - a.num);
}

let inFlight = null;
function refreshJwcListed(options = {}) { if (!inFlight) inFlight = collect(options).finally(() => { inFlight = null; }); return inFlight; }
async function collect({ force = false, file = CACHE, fetchImpl = fetch, now = Date.now() } = {}) {
  const cache = readCache(file);
  if (!force && cache.lastAttempt && now - Date.parse(cache.lastAttempt) < 6 * HOUR) return cache;
  cache.lastAttempt = new Date(now).toISOString();
  try {
    const res = await fetchImpl(PAGE, { signal: AbortSignal.timeout(45000), headers: { 'User-Agent': 'WordWarNews/2.0 (personal research bot)' } });
    if (!res.ok) throw new Error(`IUA HTTP ${res.status}`);
    const list = parsePage(await res.text());
    if (list.length < 5) throw new Error('IUA 頁面格式改變（找不到 JWLA 通報清單）');
    const first = !(cache.circulars || []).length;
    const known = new Map((cache.circulars || []).map(c => [c.id, c]));
    // 第一次抓到的通報當作既有清單（firstSeen=null），之後新出現的才記下首見時間
    for (const c of list) if (!known.has(c.id)) known.set(c.id, { ...c, firstSeen: first ? null : new Date(now).toISOString() });
    Object.assign(cache, { circulars: [...known.values()].sort((a, b) => b.num - a.num), status: 'ONLINE', lastSuccess: new Date(now).toISOString(), error: null });
  } catch (e) { Object.assign(cache, { status: 'DEGRADED', error: String(e.message || e).slice(0, 200) }); }
  writeCache(cache, file);
  return cache;
}

// 30 天內新出現、標題涵蓋該戰區的通報即觸發；標題只寫總表的新通報標為無法判定（需人工看內文）
function assessJwc(cache, theaterId = 'taiwan_strait', now = Date.now()) {
  if (!cache?.lastSuccess || now - Date.parse(cache.lastSuccess) > 72 * HOUR) return { status: 'UNKNOWN', summary: `JWC 戰爭險列名區域通報${cache?.lastSuccess ? '超過 3 天沒有成功擷取' : '尚未成功擷取'}${cache?.error ? `（${cache.error.slice(0, 60)}）` : ''}，無法判定。`, sources: [] };
  const re = REGION[theaterId] || REGION.taiwan_strait;
  const latest = (cache.circulars || [])[0];
  const fresh = (cache.circulars || []).filter(c => c.firstSeen && now - Date.parse(c.firstSeen) <= 30 * DAY);
  const src = c => ({ url: c.url, publisher: '倫敦保險市場聯合戰爭委員會（JWC，IUA 公告）', sourceClass: 'OFFICIAL', publishedAt: c.firstSeen || cache.lastSuccess, title: c.title });
  const hit = fresh.filter(c => re.test(c.title));
  if (hit.length) return { status: 'TRIGGERED', observedAt: hit[0].firstSeen, summary: `JWC 發布新的戰爭險列名區域通報，標題涵蓋本戰區：${hit[0].title}`, sources: hit.slice(0, 2).map(src) };
  const generic = fresh.filter(c => GENERIC.test(c.title));
  if (generic.length) return { status: 'UNKNOWN', observedAt: generic[0].firstSeen, summary: `JWC 發布新的列名區域總表（${generic[0].title}），標題沒有寫地區，需人工查看內文是否納入本戰區。`, sources: generic.slice(0, 1).map(src) };
  return { status: 'CLEAR', observedAt: cache.lastSuccess, summary: `近 30 天沒有涵蓋本戰區的 JWC 戰爭險列名區域新通報${latest ? `（最新一則：${latest.title}）` : ''}。`, sources: [{ url: PAGE, publisher: '倫敦保險市場聯合戰爭委員會（JWC，IUA 公告）', sourceClass: 'OFFICIAL', publishedAt: cache.lastSuccess }] };
}

module.exports = { refreshJwcListed, assessJwc, parsePage, readCache, CACHE, PAGE, REGION };
