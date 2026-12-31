// GDELT 2.0 DOC API（免費、免登入；限制每 5 秒 1 次請求）：全球新聞對各戰區關鍵詞的「報導量強度」每日序列。
// 用途：資訊環境次要指標——當日報導量超過前 30 天的第 90 百分位且達中位數 2 倍以上，表示全球媒體對該戰區的關注異常升高。
// 報導量是反應性訊號（事情發生後才升高），只作佐證，不單獨推高等級；報導多不等於事件已證實。
const fs = require('fs');
const path = require('path');
const https = require('https');

const API = 'https://api.gdeltproject.org/api/v2/doc/doc';
const CACHE = path.join(__dirname, '../../research/source_cache/gdelt.json');
const HOUR = 3600_000, DAY = 24 * HOUR;
const UA = { 'User-Agent': 'Mozilla/5.0 WordWarNews/2.0 (personal research bot)' };
const SPACING_MS = 10000; // 官方限制 5 秒一次；實測更嚴，留餘裕
const RETRY_WAIT_MS = 15000; // 連線失敗或 429 時等待後重試一次
// 查詢用 GDELT 語法：片語加引號、OR 需括號；盡量用專有名詞避免歧義
const QUERIES = {
  taiwan_strait: { q: '"Taiwan Strait"', label: '台海' },
  iran_gulf: { q: '"Strait of Hormuz"', label: '荷莫茲海峽' },
  europe_security: { q: '(Poland OR Lithuania OR Latvia OR Estonia OR Romania) (airspace OR NATO)', label: '北約東翼' },
  ukraine_front: { q: 'Ukraine (missile OR drone) attack', label: '烏克蘭空襲' },
  korea_peninsula: { q: '"North Korea" missile', label: '北韓飛彈' },
  south_china_sea: { q: '"South China Sea"', label: '南海' },
};

function readCache(file = CACHE) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { series: {} }; } }
function writeCache(data, file = CACHE) { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(data, null, 1)); fs.renameSync(tmp, file); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// {"timeline":[{"series":"Volume Intensity","data":[{"date":"20261010T000000Z","value":0.76},…]}]} → { 'YYYY-MM-DD': value }
function parseTimeline(json) {
  const data = json?.timeline?.[0]?.data;
  if (!Array.isArray(data)) throw new Error('GDELT timeline format changed');
  const out = {};
  for (const d of data) { const m = /^(\d{4})(\d{2})(\d{2})T/.exec(d?.date || ''); if (m && Number.isFinite(Number(d.value))) out[`${m[1]}-${m[2]}-${m[3]}`] = Number(d.value); }
  return out;
}

// Node 內建 fetch（undici）連線逾時固定 10 秒，GDELT 伺服器回應連線常超過 10 秒，
// 雲端主機上幾乎每輪都以 UND_ERR_CONNECT_TIMEOUT 失敗（2026-12：荷莫茲海峽 4 天沒更新）。
// 改用 https 模組，整個請求（含連線）共用 60 秒期限，介面與 fetch 相同（ok、status、text()）。
function httpsFetch(url, { signal, headers } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers, signal }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { const body = Buffer.concat(chunks).toString('utf8'); resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, text: async () => body }); });
      res.on('error', reject);
    });
    req.on('error', e => reject(Object.assign(new Error('fetch failed'), { cause: { code: e.code || e.name } })));
  });
}
// 連不上（而不是被限速或回錯誤）的戰區，這一輪最後再試一次：同一輪裡先失敗、後面就連得上的情形很常見
const isConnectError = e => /fetch failed/.test(e?.message || '') && !/rate limited|HTTP \d/.test(e?.message || '');

let inFlight = null;
function refreshGdelt(options = {}) { if (!inFlight) inFlight = collect(options).finally(() => { inFlight = null; }); return inFlight; }
async function fetchTimeline(url, fetchImpl, retryWaitMs) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(60000), headers: UA });
      const text = await res.text();
      if (!res.ok || /limit requests/i.test(text)) throw new Error(res.ok || res.status === 429 ? 'rate limited' : `HTTP ${res.status}`);
      return JSON.parse(text);
    } catch (e) { lastErr = e; if (isConnectError(e)) break; if (attempt === 0) await sleep(retryWaitMs); } // 連不上的留到這輪最後再試，不在這裡多等
  }
  throw lastErr;
}
// GDELT 會限速 GitHub 雲端主機的共用 IP（2026-12-09 修好連線逾時後仍一直被限速），所以改由本機（家用網路）抓：
// 本機雲端主控模式每 10 分鐘同步時順便呼叫 refreshGdelt，寫入的快取由同步上傳。
// 雲端看到本機 LOCAL_FRESH 內抓過就不再抓也不改檔案，避免同步時兩邊都改而互相蓋掉；本機關機超過 LOCAL_FRESH 才由雲端接手
const LOCAL_FRESH = 6 * HOUR;
const GAP_REFETCH = 8 * HOUR, LEGACY_BEFORE = '2026-11-15';
const runRole = () => process.env.GITHUB_ACTIONS === 'true' ? 'cloud' : 'local';
async function collect({ force = false, file = CACHE, fetchImpl = httpsFetch, now = Date.now(), spacingMs = SPACING_MS, retryWaitMs = RETRY_WAIT_MS, theaters = Object.keys(QUERIES), role = runRole() } = {}) {
  const cache = readCache(file);
  cache.series = cache.series || {}; cache.theaters = cache.theaters || {};
  if (!force && cache.lastAttempt && now - Date.parse(cache.lastAttempt) < 2 * HOUR) return cache;
  if (!force && role === 'cloud' && cache.attemptBy === 'local' && now - Date.parse(cache.lastAttempt) < LOCAL_FRESH) return cache;
  cache.lastAttempt = new Date(now).toISOString(); cache.attemptBy = role;
  for (const id of Object.keys(cache.theaters)) if (!QUERIES[id]) delete cache.theaters[id]; // 已移除的查詢不再列入健康檢查
  const today = new Date(now).toISOString().slice(0, 10); // 還沒結束的 UTC 日分母很小，數值不可比，不存也不用
  for (const s of Object.values(cache.series)) for (const k of Object.keys(s)) if (k >= today) delete s[k];
  // 序列只到前一個完整 UTC 日，當天結束後 3 小時已成功更新過就不用再查，把額度留給還沒更新的戰區
  const yesterday = new Date(now - DAY).toISOString().slice(0, 10), settledAt = Date.parse(`${today}T03:00:00Z`);
  // GDELT 同一查詢每次回傳的日子不一樣（2026-12-22 本機實測：台海快取缺的 17 天裡有 10 天在另一次回應裡有正常值），
  // 所以上次回應漏掉、快取也沒有的日子（missing）還有缺時，隔 GAP_REFETCH 再查一次，靠多次回應合併補齊；GDELT 本身沒有的日子會一直缺，間隔限住額度
  const upToDate = id => { const t = cache.theaters[id]; return cache.series[id]?.[yesterday] !== undefined && Date.parse(t?.lastSuccess) >= settledAt && t?.status === 'ONLINE' && (!(t.missing || []).some(k => cache.series[id]?.[k] === undefined) || now - Date.parse(t.lastSuccess) < GAP_REFETCH); };
  let ok = theaters.filter(upToDate).length, fetched = 0, limited = 0; const errors = [];
  // 最久沒成功的先查：被限速時排在後面的戰區每次都失敗（中東曾從未成功過）
  const order = [...theaters].sort((a, b) => (Date.parse(cache.theaters[a]?.lastSuccess) || 0) - (Date.parse(cache.theaters[b]?.lastSuccess) || 0));
  const retryLater = [], passes = [order];
  passLoop: for (let pass = 0; pass < passes.length; pass++) {
  for (const id of passes[pass]) {
    const secondPass = pass > 0;
    const q = QUERIES[id]; if (!q) continue;
    if (upToDate(id)) continue;
    try {
      const url = `${API}?query=${encodeURIComponent(q.q)}&mode=timelinevol&timespan=45d&format=json`;
      const days = parseTimeline(await fetchTimeline(url, fetchImpl, retryWaitMs));
      if (!Object.keys(days).length) throw new Error('empty timeline');
      // 合併：已結束的日子以最新回應覆寫；舊日期保留 150 天
      // 0 不存：大型議題的全球報導量不會真的是 0，是 GDELT 那天沒算完或回應異常（2026-12 稽核：抓取異常的日子一直以 0 存入）
      const complete = Object.fromEntries(Object.entries(days).filter(([k, v]) => k < today && v > 0));
      cache.series[id] = { ...(cache.series[id] || {}), ...complete };
      for (const k of Object.keys(cache.series[id])) if (now - Date.parse(`${k}T00:00:00Z`) > 150 * DAY) delete cache.series[id][k];
      const missing = []; for (let t = now - 30 * DAY; t < now; t += DAY) { const k = new Date(t).toISOString().slice(0, 10); if (k < today && days[k] === undefined && cache.series[id][k] === undefined) missing.push(k); }
      cache.theaters[id] = { status: 'ONLINE', lastSuccess: new Date(now).toISOString(), query: q.q, error: null, days: Object.keys(days).length, missing };
      ok++; fetched++; limited = 0;
      if (secondPass) for (let j = errors.length - 1; j >= 0; j--) if (errors[j].startsWith(`${id}: `)) errors.splice(j, 1);
    } catch (e) {
      const why = `${e.message}${e.cause?.code ? `（${e.cause.code}）` : ''}`; // fetch failed 的真正原因在 cause
      if (secondPass) for (let j = errors.length - 1; j >= 0; j--) if (errors[j].startsWith(`${id}: `)) errors.splice(j, 1);
      errors.push(`${id}: ${why}`); cache.theaters[id] = { ...(cache.theaters[id] || {}), status: 'DEGRADED', error: why };
      if (!secondPass && isConnectError(e)) retryLater.push(id);
      // 雲端是共用 IP，第一個請求就可能被限速，別的戰區換個時間仍可能成功；連續 3 個都被限速才停
      limited = e.message === 'rate limited' ? limited + 1 : 0;
      if (limited >= 3) { errors.push('連續被限速，其餘戰區下一輪再查'); break passLoop; }
    }
    await sleep(spacingMs);
  }
  if (pass === 0 && retryLater.length) passes.push(retryLater.slice(0, 3)); // 最多補試 3 個（最久沒成功的優先），免得拖長整輪巡檢
  }
  // 同一天兩個以上戰區的數值完全相同（舊版存過未結束當天的小分母值），視為可疑、刪掉等下次抓取補回。
  // 只清 LEGACY_BEFORE 以前的日子：之後當天的值不再存，新的相同值是巧合（四位小數、小議題的數值常落在同一區間），刪掉只會讓兩個戰區每次互相刪
  const seen = new Map();
  for (const [id, s] of Object.entries(cache.series)) for (const [k, v] of Object.entries(s)) if (v > 0 && k < LEGACY_BEFORE) { const key = `${k}|${v}`; seen.set(key, [...(seen.get(key) || []), id]); }
  for (const [key, ids] of seen) if (ids.length > 1) { const k = key.split('|')[0]; for (const id of ids) delete cache.series[id][k]; }
  Object.assign(cache, ok ? { status: ok === theaters.length ? 'ONLINE' : 'PARTIAL', lastSuccess: fetched ? new Date(now).toISOString() : cache.lastSuccess, error: errors.join('；') || null } : { status: 'DEGRADED', error: errors.join('；') || '無資料' });
  writeCache(cache, file);
  return cache;
}

const quantile = (values, q) => { const s = [...values].sort((a, b) => a - b); return s[Math.max(0, Math.ceil(q * s.length) - 1)]; };
// 最近一個完整 UTC 日的報導量對比前 30 天：> P90 且 ≥ 2 倍中位數 → 觸發；資料不足 15 天不判定
function assessGdelt(cache, theaterId, now = Date.now()) {
  if (!cache?.lastSuccess || now - Date.parse(cache.lastSuccess) > 24 * HOUR) return null;
  const series = cache.series?.[theaterId]; const label = QUERIES[theaterId]?.label || theaterId;
  if (!series) return null;
  const today = new Date(now).toISOString().slice(0, 10);
  const keys = Object.keys(series).filter(k => k < today && series[k] > 0).sort(); // 舊快取裡的 0 是抓取異常，不當成最新一天
  const latestKey = keys.at(-1);
  if (!latestKey || now - Date.parse(`${latestKey}T00:00:00Z`) > 3 * DAY) return { status: 'UNKNOWN', observedAt: cache.lastSuccess, summary: `GDELT 對「${label}」最近沒有可用的報導量資料（最新 ${latestKey || '無'}）。`, sources: [src(cache)] };
  // 抓取失敗時曾存成 0（大型議題的全球報導量不會真的是 0），不計入基準，免得 P90 被拉低、恢復後誤報升高
  const hist = keys.filter(k => k < latestKey && now - Date.parse(`${k}T00:00:00Z`) <= 31 * DAY).map(k => series[k]).filter(v => v > 0);
  if (hist.length < 15) return { status: 'UNKNOWN', observedAt: cache.lastSuccess, summary: `GDELT 報導量基線累積中（${hist.length} 天，需 15 天以上）。`, sources: [src(cache)] };
  const current = series[latestKey], p90 = quantile(hist, 0.9), median = quantile(hist, 0.5);
  const trig = current > p90 && current >= 2 * median && current > 0;
  return { status: trig ? 'TRIGGERED' : 'CLEAR', observedAt: `${latestKey}T23:59:59Z`, value: Math.round(current * 1000) / 1000, unit: '% 全球報導',
    baseline: { p90: Math.round(p90 * 1000) / 1000, median: Math.round(median * 1000) / 1000, windowDays: 30, samples: hist.length },
    summary: `${latestKey} 全球新聞對「${label}」的報導量強度 ${current.toFixed(3)}%（前 30 天 P90 ${p90.toFixed(3)}%、中位數 ${median.toFixed(3)}%）${trig ? '，關注度異常升高' : '，在常態範圍內'}。報導量是反應性訊號，不等於事件已證實。`,
    sources: [src(cache, latestKey)] };
}
const src = (cache, date) => ({ url: 'https://www.gdeltproject.org/', publisher: 'GDELT Project（全球新聞資料庫）', sourceClass: 'INDEPENDENT_MEDIA', publishedAt: date ? `${date}T23:59:59Z` : cache.lastSuccess });

module.exports = { refreshGdelt, httpsFetch, LOCAL_FRESH, parseTimeline, assessGdelt, readCache, CACHE, QUERIES, API };
