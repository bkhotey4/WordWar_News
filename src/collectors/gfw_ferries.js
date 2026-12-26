// Global Fishing Watch（GFW）4Wings AIS 船舶出現資料：福建沿海與台灣海峽西側的「中國籍客輪」（含客滾船、渡輪）每日艘數。
// 用途：兩棲登陸的民間運力主要是客滾船；平時分散在渤海灣、舟山、瓊州海峽等航線，若大量集中到福建沿海，是少數能提早看到的硬訊號。
// 限制：GFW 船型分類只有「客輪」，無法單獨分出客滾船；AIS 可能被關閉；資料延遲約 3–5 天。
// 需要 .env 的 GFW_TOKEN（與雷達衛星船舶偵測共用）；公開呈現須註明 Global Fishing Watch。
// 2026-12-04 試行：只顯示、不計入燈號（站主同意「做 1/3/4」）。
const fs = require('fs');
const path = require('path');

const API = 'https://gateway.api.globalfishingwatch.org/v3/4wings/report';
const PAGE = 'https://globalfishingwatch.org/map';
const DATASET = 'public-global-presence:latest';
const CACHE = path.join(__dirname, '../../research/source_cache/gfw_ferries.json');
const HOUR = 3600_000, DAY = 24 * HOUR;
// 福建沿海（廈門、泉州、莆田、平潭、福州、寧德）到海峽中線西側
const BBOX = [117.5, 23.5, 121.0, 27.0];
const MIN_DAYS = 30;     // 基準至少 30 天
const RATIO = 1.3;       // 要高於 P95，且達中位數 1.3 倍才觸發

function readCache(file = CACHE) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { daily: {} }; } }
function writeCache(data, file = CACHE) { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(data, null, 1)); fs.renameSync(tmp, file); }
const polygon = ([w, s, e, n]) => ({ type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] });
const ymd = ms => new Date(ms).toISOString().slice(0, 10);
const quantile = (arr, q) => { const a = [...arr].sort((x, y) => x - y); if (!a.length) return null; const i = (a.length - 1) * q, lo = Math.floor(i); return a[lo] + (a[Math.min(lo + 1, a.length - 1)] - a[lo]) * (i - lo); };

// 回傳 { 'YYYY-MM-DD': 艘數 }（GFW 以 group-by FLAG 回傳每日 vesselIDs）
function parseReport(json) {
  if (!Array.isArray(json?.entries)) throw new Error('GFW 回應格式改變');
  const rows = json.entries.length ? Object.values(json.entries[0] || {})[0] || [] : [];
  const out = {};
  for (const r of rows) if (/^\d{4}-\d{2}-\d{2}$/.test(r.date || '') && r.flag === 'CHN') out[r.date] = (out[r.date] || 0) + (Number(r.vesselIDs) || 0);
  return out;
}

let inFlight = null;
function refreshGfwFerries(options = {}) { if (!inFlight) inFlight = collect(options).finally(() => { inFlight = null; }); return inFlight; }
async function collect({ force = false, file = CACHE, fetchImpl = fetch, now = Date.now(), token = process.env.GFW_TOKEN } = {}) {
  const cache = readCache(file);
  if (!token) { Object.assign(cache, { status: 'NOT_CONFIGURED', error: '未設定 GFW_TOKEN' }); return cache; }
  if (!force && cache.lastAttempt && now - Date.parse(cache.lastAttempt) < 12 * HOUR) return cache;
  cache.lastAttempt = new Date(now).toISOString();
  try {
    // 第一次抓 90 天建立基準，之後補最近 21 天（GFW 會補登延遲資料）
    const start = ymd(now - (cache.lastSuccess ? 21 : 90) * DAY), end = ymd(now);
    const qs = new URLSearchParams({ 'spatial-resolution': 'LOW', 'temporal-resolution': 'DAILY', 'datasets[0]': DATASET, 'date-range': `${start},${end}`, format: 'JSON', 'spatial-aggregation': 'true', 'group-by': 'FLAG', 'filters[0]': "flag in ('CHN') AND vessel_type in ('passenger')" });
    const res = await fetchImpl(`${API}?${qs}`, { method: 'POST', signal: AbortSignal.timeout(90000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'WordWarNews/2.0 (personal research bot)' }, body: JSON.stringify({ geojson: polygon(BBOX) }) });
    if (res.status === 401 || res.status === 403) throw new Error(`GFW 金鑰無效或權限不足（HTTP ${res.status}）`);
    if (!res.ok) throw new Error(`GFW HTTP ${res.status}`);
    const daily = { ...(cache.daily || {}), ...parseReport(await res.json()) };
    for (const d of Object.keys(daily)) if (now - Date.parse(`${d}T00:00:00Z`) > 150 * DAY) delete daily[d];
    Object.assign(cache, { daily, status: 'ONLINE', lastSuccess: new Date(now).toISOString(), error: null });
  } catch (e) { Object.assign(cache, { status: 'DEGRADED', error: String(e.message || e).slice(0, 200) }); }
  writeCache(cache, file);
  return cache;
}

// 最新一天（GFW 延遲，通常是 3–5 天前）的中國籍客輪艘數，與前 60 天 P95、中位數比較
function assessGfwFerries(cache, now = Date.now()) {
  if (!cache || cache.status === 'NOT_CONFIGURED') return { status: 'UNKNOWN', summary: '未設定 Global Fishing Watch 金鑰（GFW_TOKEN），無法判定。', sources: [] };
  if (!cache.lastSuccess || now - Date.parse(cache.lastSuccess) > 72 * HOUR) return { status: 'UNKNOWN', summary: `GFW 客輪資料超過 3 天沒有成功擷取${cache.error ? `（${cache.error.slice(0, 60)}）` : ''}，無法判定。`, sources: [] };
  // GFW 最近 2 天常只補到部分資料，最新一天若明顯偏低就往前找完整的一天
  const days = Object.keys(cache.daily || {}).sort();
  if (days.length < MIN_DAYS) return { status: 'UNKNOWN', summary: `福建沿海中國籍客輪基準累積中（${days.length}/${MIN_DAYS} 天）。`, sources: [] };
  let i = days.length - 1;
  const med = quantile(days.slice(0, -2).map(d => cache.daily[d]), 0.5);
  while (i > days.length - 4 && cache.daily[days[i]] < med * 0.6) i--;
  const latest = days[i], value = cache.daily[latest];
  if (now - Date.parse(`${latest}T00:00:00Z`) > 10 * DAY) return { status: 'UNKNOWN', summary: `GFW 客輪資料最新只到 ${latest}，超過 10 天，無法判定。`, sources: [] };
  const hist = days.slice(Math.max(0, i - 60), i).map(d => cache.daily[d]);
  const p95 = quantile(hist, 0.95), median = quantile(hist, 0.5);
  const hit = value > p95 && value >= median * RATIO;
  return { status: hit ? 'TRIGGERED' : 'CLEAR', observedAt: `${latest}T00:00:00Z`, value, unit: '艘', baseline: { p95, median, windowDays: hist.length },
    summary: `${latest} 福建沿海與海峽西側有 ${value} 艘中國籍客輪（含客滾船、渡輪）發出 AIS 訊號；前 ${hist.length} 天中位數 ${Math.round(median)} 艘、P95 ${Math.round(p95)} 艘${hit ? '｜明顯高於常態' : ''}。GFW 資料延遲約 3–5 天，AIS 可能被關閉。`,
    sources: [{ url: PAGE, publisher: 'Global Fishing Watch（AIS 船舶出現資料）', sourceClass: 'INDEPENDENT_MEDIA', publishedAt: cache.lastSuccess }] };
}

module.exports = { refreshGfwFerries, assessGfwFerries, parseReport, readCache, CACHE, BBOX };
