// 雲端研究排程寫完新聞分類複核後執行：node scripts/check_classifier_review.js
// 合格時順便整理檔案（同一標題只留最新、超過 14 天的刪掉）
const fs = require('fs');
const CR = require('../src/classifier_review');
let j;
try { j = JSON.parse(fs.readFileSync(CR.FILE, 'utf8')); } catch (e) { console.error(`不合格：無法讀取 research/classifier_review.json（${e.message}）`); process.exit(1); }
const errors = CR.validate(j);
if (errors.length) { console.error(`不合格 ${errors.length} 項：\n- ${errors.slice(0, 30).join('\n- ')}`); process.exit(1); }
const reviews = CR.prune(j.reviews);
const tmp = `${CR.FILE}.${process.pid}.tmp`;
fs.writeFileSync(tmp, JSON.stringify({ note: j.note || '新聞分類二次確認：雲端研究排程複核關鍵字規則命中的標題。只供誤判巡查參考，不改變燈號。', reviews }, null, 1));
fs.renameSync(tmp, CR.FILE);
const fp = reviews.filter(r => r.verdict === 'FALSE_POSITIVE').length;
console.log(`合格：${reviews.length} 筆複核（疑似誤判 ${fp} 則、拿不準 ${reviews.filter(r => r.verdict === 'UNSURE').length} 則）`);
