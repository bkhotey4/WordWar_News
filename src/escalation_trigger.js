// 燈號升級時臨時啟動一次雲端深度分析（Claude Code routine 的 API 觸發）。
// 只在設定了 ROUTINE_ESCALATION_URL 與 ROUTINE_ESCALATION_TOKEN 時才會呼叫；沒設定就什麼都不做。
// 用的是 claude.ai 訂閱額度（不是 Claude API 計費），所以限制次數：同一戰區 12 小時一次、全部戰區 24 小時最多 4 次。
// 只啟動分析，不改燈號；分析結果照一般研究稿流程（research/drafts/pending）由巡檢檢查後發布。
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '../research/escalation_trigger_state.json');
const HOUR = 3600_000;
const THEATER_COOLDOWN_H = 12, DAILY_MAX = 4, MIN_LEVEL = 2;

const readState = (file = FILE) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { fires: [] }; } };
function writeState(state, file = FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1)); fs.renameSync(tmp, file);
}

// 哪些推播要觸發：升級（to > from）且升到第 2 級以上，扣掉冷卻中的戰區與每日上限
function planFires(pushes, state, now = Date.now()) {
  const fires = (state.fires || []).filter(f => now - Date.parse(f.at) <= 7 * 24 * HOUR);
  const out = [];
  for (const p of pushes || []) {
    if (p.kind !== 'CHANGE' || !(p.to > p.from) || p.to < MIN_LEVEL) continue;
    const recent = [...fires, ...out];
    if (recent.filter(f => now - Date.parse(f.at) < 24 * HOUR).length >= DAILY_MAX) break;
    if (recent.some(f => f.theater === p.theater && now - Date.parse(f.at) < THEATER_COOLDOWN_H * HOUR)) continue;
    out.push({ theater: p.theater, from: p.from, to: p.to, eventId: p.eventId, at: new Date(now).toISOString() });
  }
  return { fires: out, kept: fires };
}

function fireText(f, board) {
  const t = (board?.theaters || []).find(x => x.id === f.theater) || {};
  const trig = (t.triggered || []).slice(0, 8).map(i => `- ${i.name}（${i.tier || ''}）：${String(i.summary || '').slice(0, 200)}`).join('\n');
  return [`燈號升級觸發的臨時深度分析（不是例行排程）。`,
    `戰區：${f.theater}（${t.name || ''}），由第 ${f.from} 級升至第 ${f.to} 級，判定時間 ${board?.generatedAt || f.at}（UTC）。`,
    `觸發的指標：`, trig || '- （看板沒有列出觸發指標）',
    `請照 scripts/cloud_tasks/escalation-deep-dive.md 的指示，只分析這個戰區。`].join('\n');
}

async function fireForPushes(pushes, board, { env = process.env, fetchImpl = fetch, file = FILE, now = Date.now(), log = console.log } = {}) {
  const url = env.ROUTINE_ESCALATION_URL, token = env.ROUTINE_ESCALATION_TOKEN;
  if (!url || !token) return [];
  if (!/^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]+\/fire$/.test(url)) { log('[ESCALATION] ROUTINE_ESCALATION_URL 格式不對，略過'); return []; }
  const state = readState(file);
  const { fires, kept } = planFires(pushes, state, now);
  if (!fires.length) return [];
  const results = [];
  for (const f of fires) {
    try {
      const res = await fetchImpl(url, { method: 'POST', signal: AbortSignal.timeout(20000),
        headers: { Authorization: `Bearer ${token}`, 'anthropic-version': '2026-10-21', 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: fireText(f, board).slice(0, 60000) }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`HTTP ${res.status} ${j?.error?.type || ''}`.trim());
      kept.push({ ...f, sessionUrl: j.claude_code_session_url || null });
      results.push({ ...f, status: 'FIRED', sessionUrl: j.claude_code_session_url || null });
    } catch (e) {
      // 失敗也記一筆，免得每 15 分鐘一直重打（例如額度用完回 429）
      kept.push({ ...f, error: e.message });
      results.push({ ...f, status: 'FAILED', error: e.message });
    }
  }
  writeState({ fires: kept }, file);
  log('[ESCALATION]', results.map(r => `${r.theater} ${r.from}→${r.to} ${r.status}${r.error ? ` ${r.error}` : ''}`).join('；'));
  return results;
}

module.exports = { FILE, THEATER_COOLDOWN_H, DAILY_MAX, MIN_LEVEL, planFires, fireText, fireForPushes };
