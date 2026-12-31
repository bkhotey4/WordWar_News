// 新聞分類二次確認：雲端研究排程（早晚兩班，訂閱額度內、不用 API 金鑰）逐則複核關鍵字規則命中的標題，
// 結果寫在 research/classifier_review.json。只供每日誤判巡查與來源警報參考，不會改變燈號（等級只由規則計算）。
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '../research/classifier_review.json');
const DAY = 86400_000;
const KEEP_DAYS = 14;
const VERDICTS = new Set(['FALSE_POSITIVE', 'UNSURE', 'OK']);
const COLLECTORS = new Set(['regional', 'mobilization', 'diplomacy', 'taiwan_civil', 'nato_flank', 'pla_joint', 'taiwan_infra']);

// 標題比對用：去掉空白、全半形標點與「 - 媒體名」尾巴，大小寫不分
const titleKey = t => String(t || '').replace(/\s+[-–—|]\s+[^-–—|]{1,40}$/, '').replace(/[\s\u3000"'“”‘’「」『』.,，。:：;；!！?？()（）【】\[\]|-]/g, '').toLowerCase();

function readReviews(file = FILE) { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(j.reviews) ? j.reviews : []; } catch { return []; } }

function validate(j, now = Date.now()) {
  const errors = [];
  if (!j || !Array.isArray(j.reviews)) return ['缺 reviews 陣列'];
  j.reviews.forEach((r, i) => {
    const at = `第 ${i + 1} 筆`;
    if (!COLLECTORS.has(r?.collector)) errors.push(`${at}：collector 要是 ${[...COLLECTORS].join('／')} 之一`);
    if (typeof r?.type !== 'string' || !r.type) errors.push(`${at}：缺 type（規則命中的類型，如 HOUTHI、DEESC）`);
    if (typeof r?.title !== 'string' || r.title.trim().length < 6) errors.push(`${at}：缺 title（原始標題，照抄）`);
    if (!VERDICTS.has(r?.verdict)) errors.push(`${at}：verdict 要是 FALSE_POSITIVE、UNSURE 或 OK`);
    if (r?.verdict !== 'OK' && (typeof r?.reason !== 'string' || r.reason.trim().length < 8 || r.reason.length > 200)) errors.push(`${at}：FALSE_POSITIVE／UNSURE 要寫 8～200 字的 reason`);
    const t = Date.parse(r?.reviewedAt);
    if (!Number.isFinite(t) || t > now + 3600_000) errors.push(`${at}：reviewedAt 要是 ISO 時間且不在未來`);
    if (typeof r?.runner !== 'string' || !r.runner) errors.push(`${at}：缺 runner`);
  });
  return errors;
}

// 同一則標題只留最新一次複核；超過保留天數的丟掉
function prune(reviews, now = Date.now()) {
  const byKey = new Map();
  for (const r of reviews) {
    if (now - Date.parse(r.reviewedAt) > KEEP_DAYS * DAY) continue;
    const k = `${r.collector}|${r.type}|${titleKey(r.title)}`, prev = byKey.get(k);
    if (!prev || r.reviewedAt > prev.reviewedAt) byKey.set(k, r);
  }
  return [...byKey.values()].sort((a, b) => b.reviewedAt.localeCompare(a.reviewedAt));
}

function lookup(reviews, title, collector = null) {
  const k = titleKey(title);
  return reviews.filter(r => titleKey(r.title) === k && (!collector || r.collector === collector)).sort((a, b) => b.reviewedAt.localeCompare(a.reviewedAt))[0] || null;
}

// 複核標為疑似誤判、而現行規則仍會命中（還沒修）的標題
function unresolved(reviews, now = Date.now(), loadCollector = n => require(`./collectors/${n}`)) {
  return prune(reviews, now).filter(r => r.verdict === 'FALSE_POSITIVE').filter(r => {
    try { const res = loadCollector(r.collector).classify(r.title); const list = Array.isArray(res) ? res : res ? [res] : [];
      return list.some(x => (typeof x === 'string' ? x : x.type) === r.type); } catch { return false; }
  });
}

module.exports = { FILE, KEEP_DAYS, VERDICTS, COLLECTORS, titleKey, readReviews, validate, prune, lookup, unresolved };
