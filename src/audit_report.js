// 雲端「寫死數據與時效稽核」排程的報告格式（research/audits/<台北日期>.json）：檢查、讀取最新一份
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'research/audits');
const SEVERITIES = ['HIGH', 'MEDIUM', 'LOW'];
const CATEGORIES = ['HARDCODED', 'STALE', 'MISMATCH', 'LOGIC'];
const RESULTS = ['OK', 'MISMATCH', 'STALE', 'UNVERIFIED'];
const str = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const https = v => typeof v === 'string' && /^https:\/\/\S+$/.test(v);

function checkAudit(a, file = '') {
  const errors = [];
  if (!a || typeof a !== 'object') return ['不是 JSON 物件'];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.date || '')) errors.push('date 要是 YYYY-MM-DD（台北日期）');
  else if (file && path.basename(file) !== `${a.date}.json`) errors.push(`檔名要是 ${a.date}.json`);
  if (!Date.parse(a.generatedAt)) errors.push('generatedAt 要是 ISO 時間');
  if (!str(a.summary, 1500) || a.summary.length < 60) errors.push('summary 要 60～1500 字');
  const checked = Array.isArray(a.checked) ? a.checked : [];
  if (checked.length < 8 || checked.length > 60) errors.push('checked 要 8～60 筆（實際比對過的資料點）');
  checked.forEach((c, i) => {
    const at = `checked[${i}]`;
    if (!str(c.item, 200)) errors.push(`${at}.item 必填（200 字內）`);
    if (!RESULTS.includes(c.result)) errors.push(`${at}.result 要是 ${RESULTS.join('/')}`);
    if (!str(c.siteValue, 500)) errors.push(`${at}.siteValue 必填：網站上顯示的內容`);
    if (c.result !== 'UNVERIFIED' && !https(c.sourceUrl)) errors.push(`${at}.sourceUrl 要是實際讀過的 https 原始來源`);
    if (c.result !== 'UNVERIFIED' && !str(c.sourceValue, 500)) errors.push(`${at}.sourceValue 必填：原始來源的內容`);
  });
  const findings = Array.isArray(a.findings) ? a.findings : null;
  if (!findings) errors.push('findings 要是陣列（沒有問題就給空陣列）');
  const ids = new Set();
  (findings || []).forEach((f, i) => {
    const at = `findings[${i}]`;
    if (!/^[a-z0-9-]{3,60}$/.test(f.id || '')) errors.push(`${at}.id 要是小寫英數與連字號（同一個問題每次用同一個 id）`);
    else if (ids.has(f.id)) errors.push(`${at}.id 重複`); else ids.add(f.id);
    if (!SEVERITIES.includes(f.severity)) errors.push(`${at}.severity 要是 ${SEVERITIES.join('/')}`);
    if (!CATEGORIES.includes(f.category)) errors.push(`${at}.category 要是 ${CATEGORIES.join('/')}`);
    for (const k of ['title', 'evidence', 'impact', 'suggestion']) if (!str(f[k], k === 'title' ? 120 : 800)) errors.push(`${at}.${k} 必填`);
    if (f.file != null && (!str(f.file, 200) || !fs.existsSync(path.join(ROOT, f.file)))) errors.push(`${at}.file 找不到：${f.file}`);
    if (f.firstSeen != null && !/^\d{4}-\d{2}-\d{2}$/.test(f.firstSeen)) errors.push(`${at}.firstSeen 要是 YYYY-MM-DD`);
  });
  if (a.unreachable != null && !Array.isArray(a.unreachable)) errors.push('unreachable 要是陣列');
  return errors;
}

// 稽核找到、事後已修正的高嚴重度問題：只對 resolvedOn 當天以前的報告有效（之後的報告又列出同一個 id 就是重現）
const RESOLVED_FINDINGS = [
  { id: 'kr-missile-republished-old-news', resolvedOn: '2026-12-07', commit: 'd2e6f98', note: 'Bol News、Bota Sot 改為不算獨立媒體，12/06 北韓飛彈紀錄作廢，朝鮮半島降回第 1 級' },
  { id: 'tw-mobil-aggregator-double-count', resolvedOn: '2026-12-12', commit: 'ae028da', note: '尋夢園改為轉貼站（ae028da）、12/09～12/10 台海民船紀錄作廢（fc87355）；12/12 再補 Newswav 與「同標題同時間只算一家」' },
  { id: 'mnd-zero-aircraft-dropped', resolvedOn: '2026-12-21', commit: 'claude/mnd-zero-timeline-void', note: '「未偵獲共機／共艦」解析為 0，舊通報開機時靜默補正，前 7 天平均改用真實的 0 架次' },
  { id: 'timeline-voided-level-shown', resolvedOn: '2026-12-21', commit: 'claude/mnd-zero-timeline-void', note: '時間軸燈號升降套用 warning_board 的 VOIDED_SNAPSHOTS 作廢清單' },
  { id: 'tw-militia-rehash-trigger', resolvedOn: '2026-12-21', commit: 'claude/ukmto-media-fallback', note: '民船規則排除「未見…徵候」否定句與國防部發言' },
  { id: 'tw-chips-delay-counted-as-control', resolvedOn: '2026-12-21', commit: 'claude/ukmto-media-fallback', note: '晶片管制排除停火、凍結、暫停、延後' },
  { id: 'timeline-apec-under-ukraine', resolvedOn: '2026-12-21', commit: 'claude/ukmto-media-fallback', note: '降溫訊號排除 ECO／上合峰會與「突破封鎖」對抗語境' },
  { id: 'mnd-news-aggregation-offtopic', resolvedOn: '2026-12-21', commit: 'claude/ukmto-media-fallback', note: '國防新聞彙整以標題關鍵字過濾' },
  { id: 'china-watchpoints-past-dates', resolvedOn: '2026-12-21', commit: 'claude/ukmto-media-fallback', note: '中國頁觀察點日期已過者加註「已過」' },
  { id: 'mnd-zero-aircraft-dropped', resolvedOn: '2026-12-22', commit: 'claude/fix-failing-tests', note: '12/22 稽核新寫法：只列共艦、全文沒提共機也算 0 架次（88518）' },
  { id: 'market-futures-session-lag', resolvedOn: '2026-12-22', commit: 'claude/fix-failing-tests', note: '已收盤最後一根日線為空值時用小時線補' },
];
const isResolved = (id, auditDate) => RESOLVED_FINDINGS.some(r => r.id === id && auditDate <= r.resolvedOn);

// 最新一份通過格式檢查的報告（沒有就回傳 null）
function latestAudit(dir = DIR) {
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().reverse(); } catch { return null; }
  for (const f of files) {
    try {
      const a = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (!checkAudit(a, f).length) return a;
    } catch { /* 壞檔略過 */ }
  }
  return null;
}

module.exports = { RESOLVED_FINDINGS, isResolved, checkAudit, latestAudit, DIR, SEVERITIES, CATEGORIES, RESULTS };
