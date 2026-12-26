// 每日誤判巡查用：列出近 N 天（台北日期）各標題比對收集器的事件與命中標題，逐則人工判斷。
// 用法：node scripts/list_recent_titles.js [天數=3] [收集器名稱…]
const fs = require('fs');
const path = require('path');
const days = Number(process.argv[2]) || 3;
const only = process.argv.slice(3);
const HOUR = 3600e3;
const since = new Date(Date.now() - days * 24 * HOUR + 8 * HOUR).toISOString().slice(0, 10);
const tpe = iso => new Date(Date.parse(iso) + 8 * HOUR).toISOString().slice(0, 10);
// 雲端研究排程的二次確認結果（research/classifier_review.json），標在標題前面
const CR = require('../src/classifier_review');
const reviews = CR.prune(CR.readReviews());
const mark = (title, name) => { const r = CR.lookup(reviews, title, name); return !r || r.verdict === 'OK' ? '' : `【AI 複核：${r.verdict === 'FALSE_POSITIVE' ? '疑似誤判' : '拿不準'}｜${String(r.reason).slice(0, 60)}】`; };
const NAMES = ['regional', 'mobilization', 'diplomacy', 'taiwan_civil', 'nato_flank', 'pla_joint', 'taiwan_infra'];
for (const name of NAMES.filter(n => !only.length || only.includes(n))) {
  const file = path.join(__dirname, '../research/source_cache', `${name}.json`);
  if (!fs.existsSync(file)) continue;
  const cache = JSON.parse(fs.readFileSync(file, 'utf8'));
  let mod = null;
  try { mod = require(`../src/collectors/${name}`); } catch {}
  // 1) 已成形的事件：每則標題都列出
  for (const e of (cache.events || []).filter(e => (e.date || '') >= since)) {
    console.log(`## ${name} ${e.type} ${e.theater || ''} ${e.date} ${e.confirmed ? '確認' : '未確認'}`);
    const seen = new Set();
    for (const i of e.items || []) {
      if (seen.has(i.title)) continue; seen.add(i.title);
      // 快取是舊規則分的；現行規則已排除的標題標出來，免得重複修
      const gone = mod?.classify && (() => { try { const r = mod.classify(i.title, i.publishedAt); return !r || (Array.isArray(r) && !r.length); } catch { return false; } })();
      console.log(`    ${gone ? '（現行規則已排除）' : ''}${mark(i.title, name)}${i.publisher} | ${String(i.title).slice(0, 160)}`);
    }
  }
  // 2) 以數量判定的類型（沒有事件、只看近幾天則數）：用現行 classify 重篩快取裡的標題
  if (!mod?.classify || !Array.isArray(cache.items)) continue;
  const hits = {}, seen = new Set();
  for (const i of cache.items) {
    if (!i.publishedAt || tpe(i.publishedAt) < since || seen.has(i.title)) continue;
    seen.add(i.title);
    const r = mod.classify(i.title, i.publishedAt);
    const types = (Array.isArray(r) ? r : r ? [r] : []).map(x => typeof x === 'string' ? x : `${x.type}${x.theater ? ' ' + x.theater : ''}`);
    for (const t of types) (hits[t] = hits[t] || []).push(`    ${tpe(i.publishedAt)} ${mark(i.title, name)}${i.publisher} | ${String(i.title).slice(0, 160)}`);
  }
  for (const [t, list] of Object.entries(hits)) { console.log(`## ${name} ${t}（近 ${days} 天命中 ${list.length} 則）`); console.log(list.join('\n')); }
}
