// 動員前兆：各國開戰前常見的準備動作——後備召集與役期、緊急狀態與資訊管制、民防與醫療、物資儲備與經濟管制，
// 以及歐洲各國與歐盟的備戰（國防預算、恢復徵兵、民防手冊）。以 Google News 標題比對，標題中「第一個出現的國家」視為行動方，
// 對應到該國所屬戰區。同一天同一類有 2 家以上媒體報導才算確認；戰事中天天有的（俄國、以色列召集後備、歐洲備戰、物資收儲）另比 30 日常態。
const fs = require('fs');
const { independentPublishers, mergeItems, firstDayOnly, eventSeenAt, restoreFirstSeen } = require('./publishers');
const { markOk, guardClear } = require('./query_health');
const path = require('path');
const { parseRss } = require('./pla_joint');
const { baselineCheck, mergeDaily } = require('./diplomacy');

const CACHE = path.join(__dirname, '../../research/source_cache/mobilization.json');
const HOUR = 3600_000, DAY = 24 * HOUR, KEEP_DAYS = 35;

// 行動方國家 → 戰區
const ACTORS = [
  ['CN', /China|Chinese|Beijing|\bPLA\b|中國|中共|北京|解放軍|陸方/i, 'taiwan_strait'],
  ['RU', /Russia|Russian|Moscow|Kremlin|Putin|俄羅斯|俄國|俄方|莫斯科|克里姆林|普丁/i, 'ukraine_front'],
  ['BY', /Belarus|Minsk|Lukashenko|白俄/i, 'europe_security'],
  ['KP', /North Korea|N\. Korea|DPRK|Pyongyang|Kim Jong|北韓|朝鮮|平壤|金正恩/i, 'korea_peninsula'],
  ['IR', /Iran|Tehran|伊朗|德黑蘭/i, 'iran_gulf'],
  ['IL', /Israel|IDF|以色列|以軍/i, 'middle_east'],
  // 其他國家（不屬於任何戰區的行動方，例如日本宣布對俄制裁、美國呼籲歐洲動員）：標題以它們開頭就不算
  ['OTHER', /Japan|Japanese|\bUS\b|U\.S\.|United States|America|Britain|British|\bUK\b|Canada|Australia|Ukrain|India|South Korea|Seoul|Asia|West|Trump|Rubio|London|日本|美國|美方|英國|倫敦|加拿大|澳洲|烏克蘭|印度|南韓|韓國|亞洲|西方|川普/, null],
  ['EU', /\bEU\b|European Union|Brussels|Europe|Poland|Polish|Germany|German|Sweden|Swedish|Finland|Finnish|France|French|Baltic|Lithuania|Latvia|Estonia|Norway|Denmark|Netherlands|Dutch|Romania|歐盟|歐洲|波蘭|德國|瑞典|芬蘭|法國|波羅的海|立陶宛|拉脫維亞|愛沙尼亞|挪威|丹麥|荷蘭|羅馬尼亞/i, 'europe_security']
];
const RULES = [
  ['EMERGENCY', /state of emergency|martial law|wartime (regime|footing|status|economy)|state of war|internet (shutdown|blackout)|block\w* (the )?(social media|internet|Telegram|WhatsApp|Instagram)|緊急狀態|戒嚴|戰時(狀態|體制|經濟)|進入戰爭狀態|斷網|網路封鎖|封鎖(社群|網路|通訊軟體)/i],
  ['RESERVE', /reservists?|call(ed|s|ing)? up|call-ups?|mobiliz\w*|conscript\w*|draft (age|law)|stop-loss|extend\w* (military |mandatory )?service|召集|後備軍人|後備役|動員令|徵兵|徵召|延長(服役|役期)|暫停退伍|兵役法|動員法|退伍.{0,4}(暫停|延後)/i],
  ['CIVDEF', /civil defen[cs]e|air[- ]raid (drills?|sirens?|exercises?)|bomb shelters?|iodine|evacuation drills?|emergency (preparedness )?(booklet|brochure|guide|kit)|blood (supply|supplies|reserves|drive)|民防|防空(演習|演練|警報)|防空洞|避難所|碘片|疏散演練|戰時醫療|血庫|徵用醫院/i],
  ['STOCKPILE', /((stockpil\w*|strategic (reserves?|stocks?)|export (ban|curbs|restrictions)|囤積|收儲|戰略(儲備|物資)|限制出口|禁止出口|出口禁令).{0,30}(grain|rice|wheat|soy\w*|pork|food|oil|crude|fuel|diesel|gas|copper|metals?|gold|medic\w*|糧|米|小麥|大豆|豬肉|食品|石油|原油|燃料|柴油|天然氣|銅|金屬|黃金|藥))|((grain|rice|wheat|soy\w*|food|oil|crude|fuel|糧|米|小麥|大豆|石油|原油|燃料).{0,20}(stockpil\w*|reserves?|囤積|收儲|儲備))|capital controls?|repatriat\w* (assets|funds|gold)|資本管制|撤回海外(資產|資金)/i],
  ['EUPREP', /defen[cs]e (spending|budget|plan|fund|industry|bonds?)|rearm\w*|ReArm|SAFE (defen[cs]e )?(loans?|instrument|programme|program|fund\w*|allocation)|Security Action for Europe|readiness 2030|military mobility|national service|國防(預算|支出|計畫|基金)|重新武裝|備戰|恢復徵兵/i]
];
const LABELS = { EMERGENCY: '緊急狀態、戒嚴或資訊管制', RESERVE: '後備召集、延長役期或動員法令', CIVDEF: '民防演習、避難所或醫療備戰', STOCKPILE: '戰略物資收儲或經濟管制', EUPREP: '歐洲各國與歐盟備戰（國防預算、徵兵、民防）' };
// 這些組合平常就常見，要比 30 日常態
const BASELINE = new Set(['RESERVE|ukraine_front', 'RESERVE|middle_east', 'EUPREP|europe_security', 'STOCKPILE|taiwan_strait', 'STOCKPILE|ukraine_front', 'STOCKPILE|iran_gulf', 'CIVDEF|europe_security', 'EMERGENCY|ukraine_front']);
const NOT_EVENT = /\bUFC\b|\bMMA\b|unanimous decision|\bbout\b|格鬥|賽季|冬訓|體育|橄欖球|錦標賽|缺練|\brugby\b|\bsquad\b|national team|call-up.{0,20}(Germany|England|France|Spain|Italy|Poland|national)|maiden .{0,15}call|\bdebut\b|striker|midfielder|goalkeeper|head coach|\bUEFA\b|\bFIFA\b|Bundesliga|Premier League|\bfriendl(y|ies)\b|qualifier|World Cup|Nations League|國家隊|世界盃|足球|討論牆|開講|解讀|觀點|投書|專欄|trims?|reduc\w*|scal\w* back|releas\w* reservists|demobiliz\w*|縮減|解除動員|復員|\?\s*$|^(will|could|should|can|is|are|does|why|how|what)\b|\bopinion\b|analysis|explain|explainer|podcast|anniversar|years? (after|ago)|history of|medical mobiliz\w*|mobiliz\w* (of )?(medical|doctors|aid|rescue|relief|volunteers|resources|funds)|illegal(ly)? mobiliz\w*|mobiliz\w*.{0,30}\b(USD|VND|dollars?|capital|deposits)\b|cut\w* back|ease\w* (the )?(reservist )?burden|burnout|reflect\w* on|nonprofit|rebuild\w* (their )?careers?|accident|crash|醫療動員|車禍|事故|會不會|是否|嗎[？?]?$|懶人包|一次看|專家|評論|分析|社論|週年|回顧|歷史/i;
// 台灣自己的整備（全社會防衛、萬安、國軍）不是威脅訊號，排除
const OWN = /台灣|臺灣|國軍|我國|全民防衛|全社會防衛|萬安|民安|Taiwan(?:ese)? (army|military|government|reservists?|civil)/i;

const QUERIES = [
  '(Russia OR "North Korea" OR Iran OR Israel OR Belarus OR China) (reservists OR mobilization OR conscription OR "call-up") when:3d',
  '(Russia OR Iran OR "North Korea" OR Israel OR China) ("state of emergency" OR "martial law" OR "internet shutdown" OR "civil defense" OR "air raid drill") when:3d',
  '(China OR Russia OR Iran) (stockpiling OR "strategic reserves" OR "export ban" OR "capital controls") when:3d',
  '(EU OR Europe OR Poland OR Germany OR Sweden OR Finland OR Baltic) ("defence spending" OR "defense spending" OR rearm OR conscription OR "civil defence" OR "national service") when:3d',
  '(中國 OR 俄羅斯 OR 北韓 OR 伊朗 OR 以色列) (動員 OR 後備 OR 徵兵 OR 戒嚴 OR 緊急狀態 OR 民防 OR 防空演習) when:3d',
  '(中國 OR 大陸) (囤積 OR 收儲 OR 戰略儲備 OR 國防動員 OR 戰時) when:3d',
  '(歐盟 OR 歐洲 OR 波蘭 OR 德國 OR 瑞典 OR 芬蘭) (國防預算 OR 備戰 OR 徵兵 OR 民防) when:3d'
];
const feedUrl = q => /[一-鿿]/.test(q)
  ? `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`
  : `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;

// 標題中最早出現的國家當作行動方
function actorOf(t) {
  let best = null;
  for (const [code, re, theater] of ACTORS) {
    const m = re.exec(t); if (m && (!best || m.index < best.index)) best = { code, theater, index: m.index };
  }
  return best;
}
// 動作前面最近的國家（見 classify：最近的是不屬於任何戰區的國家時不算）
function actorBefore(t, at) {
  let best = null;
  for (const [code, re, theater] of ACTORS) {
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
    for (const m of t.matchAll(g)) { if (m.index >= at) break; if (!best || m.index > best.index) best = { code, theater, index: m.index }; }
  }
  return best;
}
function classify(title) {
  const t = String(title || '');
  if (NOT_EVENT.test(t)) return null;
  const rule = RULES.find(([, re]) => re.test(t));
  if (!rule) return null;
  const at = rule[1].exec(t).index;
  const actor = actorOf(t); if (!actor || !actor.theater) return null;
  // 行動方要出現在動作之前（「亞洲囤油因應伊朗戰事」的行動方不是伊朗）
  if (at < actor.index) return null;
  // 動作前面最近的是英國、美國、烏克蘭這類非戰區行動方，動作就是它做的：「俄羅斯威脅升高！英國致函 10 萬後備軍人」召集的是英國；
  // 「EU disburses $1.88 billion to Ukraine for defense spending」是援助烏克蘭（2026-12 寫死數據稽核）。最近的是形容詞（Finland … Russian attack）時仍以第一個國家為準
  { const near = actorBefore(t, at); if (near && !near.theater && near.code !== actor.code) return null; }
  if (OWN.test(t) && actor.code !== 'CN') return null;
  if (actor.code === 'CN' && OWN.test(t) && !/^[^台臺]*?(中國|中共|北京|解放軍|China|Beijing|PLA)/i.test(t)) return null;
  let type = rule[0];
  // 商品市場行情（逢低買進、價格、煉油商補庫存、專欄展望）不是戰略收儲（2026-11-24 原油與豆油行情曾讓台海亮燈）
  // 「原油進口回升、儲備擴建」是進口數據與儲槽工程，不是戰略收儲動作（2026-12 寫死數據稽核）
  if (type === 'STOCKPILE' && /進口(回升|增加|增長|成長|反彈|量|數據)|回升|擴建|增建|imports? (rose|rise|rises|climb\w*|jump\w*|rebound\w*|increas\w*)|storage (expansion|capacity)|tank farms?/i.test(t)) return null;
  if (type === 'STOCKPILE' && /\bprices?\b|cut-price|discounted|\brefiners?\b|outlook|futures|forecast\w*|expect\w*|projection|\bin 20\d\d\b|\b(added|bought|imported|built)\b.{0,40}\bin (January|February|March|April|May|June|July|August|September|October|November|December)\b|價格|期貨|煉油商|行情|預估|預計/i.test(t)) return null;
  // 12/24：「稀土股因擔心中國全面禁止出口而大漲」是股市行情，不是收儲動作
  if (type === 'STOCKPILE' && /\bstocks? (jump|rise|rally|soar|surge|climb)\w*|\bfears? of\b|類股|股價/i.test(t)) return null;
  // 12/24 晚：「…劍指中共…新澤西全州進入緊急狀態…」是節目標題彙整，進入緊急狀態的是美國的州，不是中國或台灣
  if (type === 'EMERGENCY' && /(新澤西|紐約|加州|德州|佛州|全州|州長)[^，,；;。]{0,8}(進入|宣布|實施)[^，,；;。]{0,6}緊急狀態/.test(t)) return null;
  // 12/29：「歐洲 2026 年重新武裝：練得多、肌肉少」是年終評論，不是新的備戰措施
  if (/\brearmament in 20\d\d\s*:/i.test(t)) return null;
  // 12/31：後備軍人疲憊不滿的專題、「中國囤油可能緩解 2027 年供過於求」的油市評論，都不是新的動員或收儲
  if (/\breservists\b.{0,30}\b(exhausted|frustrated)\b|\bstockpiling (may|could|might)\b|\boil glut\b/i.test(t)) return null;
  // 12/29 晚：「國防支出大增但兵力比 2014 年少」「經濟學者：國防支出恐錯失商機」是分析，不是新的備戰措施
  if (/\bfewer (troops|soldiers) than in\b|\bsays (an )?economists?\b/i.test(t)) return null;
  // 12/29 晚：Bota Sot 把 2025-09 加薩市攻勢前的後備報到稿重新標日期，只排除完全相同的標題
  if (/^\s*Thousands of Israeli reservists report for duty ahead of Gaza City offensive\s*$/i.test(t)) return null;
  // 12/30：赫爾辛基防空洞網絡是既有設施的介紹文、「歐洲軍工產量創冷戰後新高，華爾街日報報導」是產業趨勢，都不是新的備戰措施
  if (/\bshelters beneath Helsinki\b|\bHelsinki shelter network\b|\bdefen[cs]e industry\b.{0,60}\bsince the Cold War\b/i.test(t)) return null;
  // 12/30：「普丁計劃 2027 年動員百萬人——Madyar」是烏軍指揮官的說法，不是俄方動員令
  if (/\bplans? to mobili[sz]e\b.{0,40}[—–-]\s*(Madyar|Brovdi|Budanov|Syrskyi|Zelensk\w+)\s*$/i.test(t)) return null;
  // 12/30 晚：Bota Sot 重新標日期的芬蘭退出地雷公約（2025 年宣布、2026-01 已生效）；愛沙尼亞徵兵改革還是提案
  if (/^\s*Finland withdraws from landmine treaty, increases defen[cs]e spending\b/i.test(t) || /\bconscription proposal\b/i.test(t)) return null;
  // 12/24 晚：科索沃「已把歐盟意見納入 draft law」的 draft 是草案，不是徵兵
  if (/\bdraft (law|bill)\b/i.test(t) && !/militar|conscript|mobili[sz]|reserv|defen[cs]e|army|armed|soldier|service|enlist|recruit/i.test(t)) return null;
  // 12/24：杜金卡因天候造成供電供暖故障而宣布市級緊急狀態，是民生公用事業事故，不是戰時緊急狀態
  if (type === 'EMERGENCY' && /\b(without|loses?|lost)\b.{0,20}\b(power|heat(ing)?|water)\b|\b(heat(ing)?|water|utility)\b.{0,20}\b(outages?|failures?)\b|(停暖|供暖|供熱).{0,6}(中斷|故障)/i.test(t) && !/martial law|state of war|\b(attacks?|strikes?|drones?|shelling)\b|戒嚴|戰爭狀態|攻擊|空襲|無人機/i.test(t)) return null;
  // 「像活在戒嚴」這類比喻、戒嚴時期回顧、南韓戒嚴案審判都不是現在進入戒嚴
  if (type === 'EMERGENCY' && /martial law|戒嚴/i.test(t) && /像.{0,8}戒嚴|活在戒嚴|戒嚴(時期|時代|年代)|解嚴|白色恐怖|寫歌|歌手|新歌|演唱|嗆|酸|\btrial\b|sentenc\w*|court|indict\w*|prosecut\w*|Yoon|審判|判決|起訴|求刑|尹錫悅/i.test(t)) return null;
  // 「以色列處於緊急狀態」這類政治發言不是宣布緊急狀態：要有宣布、實施、延長等動作，且不是某人說／警告
  if (type === 'EMERGENCY' && /state of (emergency|war)|緊急狀態/i.test(t) && (!/declar|announc|impos|extend|enact|introduc|宣布|實施|延長|頒布|進入/i.test(t) || /\b(says?|said|warns?|warned|claims?)\b|opposition|lift\w*|end\w* (the )?state|在野|反對派|解除/i.test(t))) return null;
  // 12/18 晚：「伊朗舊石油貨款或明年初耗盡，戰時經濟支撐體系面臨考驗」是經濟評析，不是宣布進入戰時經濟
  if (type === 'EMERGENCY' && /戰時經濟|wartime economy/i.test(t) && !/state of emergency|martial law|state of war|internet (shutdown|blackout)|緊急狀態|戒嚴|戰爭狀態|斷網/i.test(t) && !/轉入|轉向|轉為|進入|宣布|實施|啟動|\b(shift\w*|mov\w*|switch\w*|transition\w*) (in)?to\b|\bput\w*\b.{0,15}\bon\b|\bdeclar\w*|\bannounc\w*|\bimpos\w*/i.test(t)) return null;
  // 12/22：「俄情報首腦指歐洲擬 2030 年前全面備戰」「European rearmament drive is failing – Russian intel」是俄方情報機關的說法，不是歐洲新的備戰動作
  // 12/22 晚：「Naryshkin 稱歐洲重新武裝受挫」是俄方情報首長說法；「歐洲重新武裝恐讓地方承擔成本：報告」「Adam Tooze：德國重新武裝即將拉開與法國的支出差距」「歐洲重新武裝的第二戰線」是評論分析，不是新的備戰動作
  if (type === 'EUPREP' && /\brearm\w* (risks?|is about to|could|may)\b|\bthe (second|other|hidden|real) front in\b/i.test(t)) return null;
  if (type === 'EUPREP' && /\bRussian (intel\w*|spy chief|SVR)\b|\bSVR\b|\bNaryshkin\b|納雷什金|俄(羅斯)?(對外)?情報(首腦|局|機構|部門)?/i.test(t)) return null;
  // 12/18 晚：「塞爾維亞爆炸撼動歐洲重新武裝」是工廠爆炸對軍備生產的衝擊，不是新的備戰動作
  if (type === 'EUPREP' && /\b(explosions?|blasts?|explodes?|exploded)\b.{0,40}\b(rearm\w*|defen[cs]e (industry|production))|爆炸.{0,15}(重新武裝|備戰|軍工)/i.test(t)) return null;
  // 12/15 晚：以色列「延長監獄緊急狀態」是監所人滿為患的行政措施，不是戰時緊急狀態
  if (type === 'EMERGENCY' && /\bprisons?\b|\bjails?\b|\bdetention\b|overcrowd\w*|監獄|監所|看守所/i.test(t)) return null;
  // 12/17 晚：「伊朗在斷網後恢復 Google 連線」是解除管制的反向新聞，不是新的資訊管制
  if (type === 'EMERGENCY' && /internet|social media|Telegram|WhatsApp|Instagram|Google|斷網|網路|社群/i.test(t) && /\brestor\w*|\blift\w*|\bresum\w*|\bunblock\w*|恢復|解除|解封/i.test(t)) return null;
  // 12/17 晚：「俄國出口禁令恐讓喬治亞油價上漲」是對第三國的影響、「伊朗戰爭引發全球建立石油儲備競賽」是專欄評論，都不是當事國的收儲動作
  if (type === 'STOCKPILE' && /\bthreatens?\b.{0,20}\b(hike|rise|increase|shortage)s?\b|\bglobal race\b/i.test(t)) return null;
  // 加薩「民防局」是救援機構和傷亡消息來源，不是民防備戰
  // 台灣選舉防中國「滲透基層民防」是台灣自己的事，不是中國民防備戰（2026-11-26 專欄讓台海亮燈）
  if (type === 'CIVDEF' && /滲透|infiltrat\w*|選舉|election/i.test(t)) return null;
  // 12/04：兩國民防「合作協定」是外交合作，不是備戰
  if (type === 'CIVDEF' && /cooperation|\bpact\b|agreement|memorandum|合作|協定|備忘錄/i.test(t)) return null;
  if (type === 'CIVDEF' && /[:：,，]\s*civil defen[cs]e\b|civil defen[cs]e (agency|says|said|officials?|spokes\w*|teams?|crews?)|Gaza|加薩/i.test(t)) return null;
  // 以色列極端正統派（哈雷迪）兵役法的政黨協商與抗議是內政攻防，不是召集後備；領袖「呼籲全民動員」的發言也不是實際召集（2026-11-27 讓中東、美伊亮燈）
  if (type === 'RESERVE' && (/Haredi|Haredim|ultra-Orthodox|yeshiva|Torah Judaism|哈雷迪|極端正統/i.test(t) || (/\bcall(s|ed|ing)? for\b|\burg(es|ed|ing)\b|呼籲/i.test(t) && !/\b(order\w*|decree\w*|announc\w*|sign\w*)\b|\d[\d,.]*\s*(k\b|thousand|reservists|troops|soldiers)|下令|宣布|簽署|動員令|\d+\s*萬/i.test(t)))) return null;
  // 「與以軍後備軍人的爐邊對談」「抗議後備軍人拍的電影」是人物活動；「傷亡快過動員速度」「在沒有動員下」是反向或分析；「某國動員之際」的行動方不是標題主角；都不是召集後備（2026-12-01）
  // 別國對某國動員法的研析、回應（例如台灣國軍研究中國 8 月已通過的《國防動員法》）不是該國新的動員法令
  // 12/04：學術研究報告（過去動員的傷亡、徵召兵健康）不是新的召集
  // 「中國磨刀？大修《國防動員法》他曝 3 訊號」是評論列舉徵兆；「capital／voter mobilization」是資金、選民動員，都不是召集後備（2026-12 寫死數據稽核）
  if (type === 'RESERVE' && (/[？?].{0,40}(曝|訊號|徵兆|跡象)|他曝|曝\d|\d\s*(個|大)?(訊號|徵兆|跡象)/.test(t) || /\b(capital|voters?|political|grassroots|economic|financial|social|youth|digital|investment|community|electoral|party|civic|market|liquidity) mobiliz\w*/i.test(t))) return null;
  if (type === 'RESERVE' && /\bstudy\b|\bstudies\b|researchers?|\bPTSD\b|\bADHD\b|may have been killed/i.test(t)) return null;
  if (type === 'RESERVE' && /研析|研究|因應|回應|解讀|responds? to|reacts? to|response to|analy[sz]\w*/i.test(t) && /動員法|mobiliz\w* law/i.test(t)) return null;
  // 12/15 晚：「土耳其足球與反以色列動員的政治」是社會運動評論，不是召集後備
  if (type === 'RESERVE' && /\b(anti|pro)-[\w-]+ mobiliz\w*|\bpolitics of\b.{0,40}mobiliz\w*/i.test(t)) return null;
  // 12/22 晚：「以色列民族陣營動員反對艾森科特」是政黨攻防；「普丁害怕宣布新一輪動員：國防分析師」是分析師推測，不是動員令
  if (type === 'RESERVE' && (/\b(camp|party|parties|opposition|activists|supporters|voters|settlers|base|coalition|right|left) mobiliz\w* against\b/i.test(t) || /\bfears?\b.{0,30}mobiliz\w*|[–—-]\s*(defen[cs]e |military |political )?(analyst|expert|commentator)s?\s*$/i.test(t))) return null;
  if (type === 'RESERVE' && /fireside|\bchat\b|interview|\bfilm\b|screening|documentary|protest\w*|\brall(y|ies)\b|faster than .{0,15}mobiliz\w*|\bno mobiliz\w*|without mobiliz\w*|\bundecided\b|\bavoid\w*\b.{0,30}mobiliz\w*|(避免|規避|不必|無須).{0,6}動員|尚未決定.{0,10}動員|political economy|\bamid \w+['’]s mobiliz\w*|座談|電影|紀錄片|抗議/i.test(t)) return null;
  // 「以軍後備軍人子女獲光明節獎」「支持後備軍人家庭的 13 歲少年」是人物故事；「俄國至今已動員約 220 萬人」是累計數字，都不是新的召集（2026-12-09 晚）
  if (type === 'RESERVE' && /reservists?['’]? (families|family|children|kids|wives|spouses)|(children|kids|families|wives|spouses) of .{0,20}reservists?|\bprizes?\b|\bawards?\b|Hanukk?ah|光明節|後備軍人(家屬|家庭|子女)|\bhas mobiliz\w* (about|around|some|nearly|over|more than|up to|roughly|approximately )?\s*[\d.,]+\s*(million|thousand)|已動員(約|近|超過)?\s*[\d.,]+\s*萬/i.test(t)) return null;
  // 12/10 晚：「後備軍人因走私被捕」是刑案、「數百名後備軍人促參謀總長…」是聯名訴求，都不是召集後備
  // 12/12 晚：「IDF Reservist Hosted by London's Kinloss Shul Sleeps Through the Night…」是人物故事，不是召集後備
  if (type === 'RESERVE' && /\bhosted by\b|\bsleeps? through\b/i.test(t)) return null;
  if (type === 'RESERVE' && /reservists?\b.{0,15}\b(arrested|charged|indicted|detained|urge|urged|petition\w*)\b|後備軍人.{0,8}(被捕|遭逮|起訴|聯名|連署)/i.test(t)) return null;
  // 12/11：「埃森科特承諾擴大徵兵」是競選承諾、「HaOgen 支援後備軍人家庭」是民間團體、「以軍禁止後備軍人拆紀念碑」是軍紀規定；「部分動員已結束」是反向新聞
  if (type === 'RESERVE' && /承諾.{0,12}(徵兵|動員|徵召)|\b(pledg\w*|promis\w*|vows?|vowed)\b.{0,40}(conscript\w*|\bdraft\b|mobiliz\w*)|\b(mission|charity|nonprofit|fundrais\w*|donat\w*)\b.{0,40}reservists|\b(bars?|barred|bans?|banned|forbids?|prohibits?) reservists from\b|禁止後備軍人|mobiliz\w* (has |have |is |was )?(ended|over|completed?)\b|動員.{0,4}(已|宣告)?(結束|完成)/i.test(t)) return null;
  // 12/10：「俄國可能在選後動員」是推測；「真主黨動員」動作方不是以色列；以色列徵兵法的組閣談判是內政攻防
  if (type === 'RESERVE' && (/\b(may|might|could)\b.{0,25}mobiliz\w*|可能.{0,12}動員/i.test(t) || (actor.code === 'IL' && /Hezbollah['’]?s? mobiliz\w*|真主黨.{0,4}動員|Orthodox parties|\bcoalition\b|government['’]s fate|conscription (decision|bill|crisis|dispute|exemption)|disputes? over (conscription|the draft)|組閣/i.test(t)))) return null;
  // 12/11 晚：「國防部長與參謀總長、軍法首長會商徵兵法」是以色列兵役法的內政協商；「普丁為戰爭準備北極，北方地區須做好動員準備」是對北極戰略的評述，都不是召集後備
  if (type === 'RESERVE' && ((actor.code === 'IL' && /\b(conscription|draft) (law|legislation)\b|draft(ing)? (a )?bill|徵兵法|兵役法/i.test(t) && !/call(s|ed|ing)? up|reservists?|召集|徵召/i.test(t)) || /\bmust be ready for mobiliz\w*|(須|必須|應).{0,6}做好動員準備/i.test(t))) return null;
  // 12/20 晚：「以色列缺 1.5 萬名士兵，徵兵辯論升溫」是兵源與政策辯論，不是召集後備
  if (type === 'RESERVE' && /\b(conscription|draft|mobiliz\w*) debate\b|(徵兵|兵役).{0,4}(辯論|爭論)/i.test(t)) return null;
  // 12/16：「伊朗國防部長質疑（美方）動員軍艦」是質疑別國調動軍艦，不是後備召集
  if (type === 'RESERVE' && /\bquestion(s|ed|ing)?\b.{0,20}mobiliz\w*|\bmobiliz\w* of (war)?ships\b|質疑.{0,8}動員/i.test(t)) return null;
  // 12/18：「Lukashenko Announces Readiness to Mobilize 700,000 People」「…Mobilizing 700,000 Troops if NATO Attacks」是假設性的警告，不是下令召集
  if (type === 'RESERVE' && /\b(readiness|ready|prepared) to mobiliz\w*|\bwarns? of\b.{0,40}mobiliz\w*|mobiliz\w*.{0,60}\bif\b.{0,25}\b(attacks?|attacked|invades?|invaded|aggression)\b|(準備好|隨時可以|做好準備).{0,6}動員|(若|如果|一旦).{0,20}(攻擊|進攻|入侵).{0,20}動員/i.test(t)) return null;
  // 12/19：「盧卡申科宣布可能動員 70 萬人」仍是假設性警告；「義大利和平運動者反對歐洲重新武裝」是反對聲音，不是備戰動作
  if (type === 'RESERVE' && /\bpotential mobiliz\w*/i.test(t)) return null;
  // 12/25 晚：「俄國防部長視察部分動員徵召人員訓練」是 2022-10 舊稿重新標日期（部分動員在 2022 年 9～10 月）
  if (type === 'RESERVE' && /\binspects? training of people called under partial mobili[sz]ation\b/i.test(t)) return null;
  // 12/23 晚：後備軍人住宅試辦、個人緩徵申請遭拒、各黨領袖對延長役期的說法，都不是新的召集；「歐洲重整軍備不只靠預算」是評論
  if (type === 'RESERVE' && /\bhousing pilot\b|\brefused a deferral\b|\bleaders on extending\b/i.test(t)) return null;
  if (type === 'EUPREP' && /\bdepends on more than\b/i.test(t)) return null;
  // 12/26 晚：以色列後備軍人創業是特寫；「歐洲北約成員求停火以重新武裝烏克蘭，Strategic Culture 稱」是評論網站的說法，都不是新的召集或備戰
  if (type === 'RESERVE' && /\bbattlefield to (startup|business|boardroom)\b|\breservists?\b.{0,50}\b(innovation|start-?ups?|entrepreneurs?)\b/i.test(t)) return null;
  if (type === 'EUPREP' && /\bStrategic Culture\b/i.test(t)) return null;
  // 12/27 晚：薩博公司「乘著歐洲重整軍備浪潮」是企業專題，「2026 年的歐盟：重新武裝、保護主義…」是年度回顧，都不是新的備戰動作
  if (type === 'EUPREP' && /\briding\b.{0,30}\brearmament (wave|boom)\b|^The European Union in 20\d\d\s*:/i.test(t)) return null;
  // 12/28：「汽車零件廠轉產軍車，重整軍備改變就業」是產業特寫，不是新的備戰動作
  if (type === 'EUPREP' && /\brearmament reshapes jobs\b/i.test(t)) return null;
  // 12/20：「盧卡申科稱白俄能迅速動員 70 萬人」是能力宣示，「烏克蘭無人機首長稱俄國隱形徵兵、月損失可達 10 萬」是對手的評估，都不是新的召集
  if (type === 'RESERVE' && (/\b(can|able to) mobiliz\w*|(能|可).{0,4}動員/i.test(t) || /\b(could|may|might) reach\b.{0,60}\b(chief|commander|official) says\b/i.test(t))) return null;
  if (actor.code === 'EU' && /\b(peace|anti-?war) (activists?|movement|campaigners?)\b|和平(運動|團體|人士)|反戰/i.test(t)) return null;
  // 12/10：沙烏地民防局通報胡塞攻擊傷亡是消息來源；「中國戰略儲油全球最多」是存量統計，不是新的收儲
  // 12/15：「伊朗戰爭的教訓：後方指揮部修訂民防政策」是戰後檢討，不是新的民防備戰
  // 12/25：「阿聯大使會晤俄羅斯民防、緊急情況部長」是外交會面，不是民防演習
  if (type === 'CIVDEF' && /\bmeets?( with)?\b.{0,40}\bministers?\b|\bministers?\b.{0,40}\bmeets?\b|(會見|會晤|拜會).{0,16}(部長|大臣)/i.test(t)) return null;
  if (type === 'CIVDEF' && /\blessons? (from|of|learned)\b|教訓|檢討/i.test(t)) return null;
  // 12/27 晚：「以軍空襲，2 名民防救援人員受傷」是傷亡消息，不是民防備戰
  if (type === 'CIVDEF' && /civil defen[cs]e (rescuers?|personnel|workers?|members?|volunteers?|paramedics?)\b.{0,15}\b(injured|wounded|killed|hurt|dead)\b/i.test(t)) return null;
  if (type === 'CIVDEF' && /civil defen[cs]e (reports?|reported|confirms?|confirmed)/i.test(t)) return null;
  if (type === 'STOCKPILE' && /\bholds? (the )?(world['’]?s? )?(largest|biggest)\b|estimates? shows?|(全球|世界)(最大|最多)/i.test(t)) return null;
  // 12/10：澤倫斯基赴芬蘭主持民防峰會（烏克蘭的避難設施）、辯論節目、民調、拒服兵役人數、評論列舉理由、呼籲不要刪預算、多年後的支出預測，都不是歐洲新的備戰動作
  if (actor.code === 'EU') {
    const z = /Zelensk\w*|澤倫斯基/i.exec(t);
    if (z && z.index < actor.index) return null;
    if (/\bdebates?\b|\b(Poles|Germans|Europeans|voters|citizens) (back|support|favou?r|oppose)\b|\bpolls?\b|\bsurvey\b|conscientious objectors?|\breasons why\b|^At the heart of|\bcall(s|ed) for\b.{0,40}\bnot\b|\bto reach\b.{0,40}\bby 20\d\d\b|辯論|民調|拒服兵役/i.test(t)) return null;
  }
  // 12/11 晚：「丹麥把國防支出從戰車轉到無人機」是預算內的調整，不是增加備戰
  if (actor.code === 'EU' && /\bshift(s|ed|ing)? (its )?defen[cs]e (spending|budget)\b.{0,10}\bfrom\b/i.test(t)) return null;
  // 12/13 晚：「德國近八成潛在役男對服役沒興趣」是意願調查，不是歐洲新的備戰動作
  if (actor.code === 'EU' && /\bnot interested in\b|\bunwilling to (serve|fight)\b|\b(do not|don['’]t) want to (serve|fight)\b|(不願|不想|沒興趣).{0,4}(服役|從軍|當兵)/i.test(t)) return null;
  // 12/11：「愛爾蘭考慮申請歐盟國防貸款」還在考慮，不是備戰動作
  if (actor.code === 'EU' && /\b(eyes|eyeing|mulls?|mulling|considers?|considering)\b|考慮|研議/i.test(t)) return null;
  // 歐盟執委會談烏克蘭解除戒嚴前的媒體改革：戒嚴是烏克蘭的而且是要解除，不是歐洲備戰（2026-12-02）
  if (actor.code === 'EU' && /martial law|戒嚴/i.test(t) && /Ukrain|烏克蘭|lift\w*|\bends?\b|解除/i.test(t)) return null;
  // 「Europe Must Rearm Without Disarming Democracy, Says Alain Berset」是某人說「應該」備戰的發言，不是實際的備戰動作（2026-11-27 曾算進歐洲備戰）
  if (actor.code === 'EU' && /\b(must|should|needs? to|has to|ought to)\b.{0,80}\b(says?|said|warns?|urges?)\b|(必須|應該|應當).{0,30}(表示|說|指出|警告|呼籲)/i.test(t)) return null;
  // 國防支出的經濟效益分析、軍工企業營收展望是財經新聞，不是新的備戰動作（2026-11-30 「EU Defence Spending Yields Modest Economic Gains」曾算進歐洲備戰）
  if (actor.code === 'EU' && /economic (gains?|growth|boost|benefits?)|modest (gains?|growth)|\bGDP\b|revenue|earnings|\bstocks?\b|\bshares\b|investors?|arms makers benefit|limited growth|more debt|mounting debt|growth driver|\bcuts? to\b.{0,25}defen[cs]e|hasn['’]?t (upped|raised|increased)|public finances|benefits? (US|U\.S\.|American) industry|\bstudy\b|\bwiiw\b|經濟(效益|成長)|營收|股價|債務|財政壓力/i.test(t)) return null;
  // 12/12 晚：「Europe's record defense spending must buy readiness」是社論主張、「German defence contractors lead Europe's rearmament boom」是軍工產業新聞，都不是新的備戰動作
  if (actor.code === 'EU' && ((/\b(must|should|needs? to|ought to)\b/i.test(t) && !/\b(announc|approv|adopt|pass|sign|agree|order|launch|unveil)\w*/i.test(t)) || /\b(rearmament|defen[cs]e|arms) boom\b|\bcontractors? (lead|thrive|cash in|profit)\b/i.test(t))) return null;
  // 12/14 晚：「斯德哥爾摩成為歐洲國防產業磁鐵」是產業聚落報導，不是新的備戰動作
  if (actor.code === 'EU' && /\b(magnet|hotspot|hub)s? for\b.{0,40}\bdefen[cs]e (industry|companies|firms|start-?ups)\b/i.test(t)) return null;
  // 12/06：「芬蘭瑞典助北約監視俄國，俄新北極戰略稱…下令北極地區進入動員準備」動作方是俄羅斯，不是歐洲備戰
  if (actor.code === 'EU' && /\bRussia\b.{0,80}\b(orders?|ordered)\b.{0,60}mobiliz\w*|俄羅斯.{0,40}下令.{0,20}動員/i.test(t)) return null;
  // 12/17 晚：「歐盟敲定數位歐元立法 義大利資料中心全面備戰防駭」是資安防護，不是軍事備戰
  if (actor.code === 'EU' && /備戰/.test(t) && /防駭|駭客|資安|資料中心|數位歐元/.test(t)) return null;
  if (actor.code === 'EU') type = 'EUPREP'; // 歐洲各國的備戰動作統一歸「歐洲備戰」
  else if (type === 'EUPREP') return null;   // 非歐洲國家的國防預算新聞不算
  return { type, theater: actor.theater, actor: actor.code };
}

const taipeiDate = iso => new Date(Date.parse(iso) + 8 * HOUR).toISOString().slice(0, 10);
function buildEvents(items, now = Date.now()) {
  const groups = new Map();
  items = firstDayOnly(items, taipeiDate);
  for (const it of items) {
    if (Date.parse(it.publishedAt) > now + 10 * 60_000) continue;
    const c = classify(it.title); if (!c) continue;
    const id = `${c.type}|${c.theater}|${taipeiDate(it.publishedAt)}`;
    const g = groups.get(id) || { id, type: c.type, theater: c.theater, date: taipeiDate(it.publishedAt), items: [] };
    if (!g.items.some(x => x.url === it.url)) g.items.push(it);
    groups.set(id, g);
  }
  return [...groups.values()].map(g => {
    g.items.sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
    const publishers = independentPublishers(g.items);
    return { ...g, count: g.items.length, publishers, confirmed: publishers.length >= 2, firstSeen: g.items[0].publishedAt, items: g.items.slice(0, 6) };
  }).sort((a, b) => b.firstSeen.localeCompare(a.firstSeen));
}

function readCache(file = CACHE) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
let inFlight = null;
function refreshMobilization(opts = {}) { if (!inFlight) inFlight = collect(opts).finally(() => { inFlight = null; }); return inFlight; }
async function collect({ force = false, file = CACHE, fetchImpl = fetch, now = Date.now() } = {}) {
  const prev = readCache(file) || { items: [], daily: {} };
  if (!force && prev.lastAttempt && now - Date.parse(prev.lastAttempt) < 30 * 60_000) return prev;
  const errors = [], fresh = [], okQueries = [];
  for (const q of QUERIES) {
    try {
      const res = await fetchImpl(feedUrl(q), { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'Mozilla/5.0 WorldWarNews/2.0' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      fresh.push(...parseRss(await res.text()).filter(i => classify(i.title)));
      okQueries.push(q);
    } catch (e) { errors.push(`${q.slice(0, 24)}…: ${e.message}`); }
  }
  for (const i of fresh) i.seenAt ||= new Date(now).toISOString(); // 本站第一次抓到這則的時間（mergeItems 保留舊的）
  const items = mergeItems(restoreFirstSeen([...(prev.items || []), ...fresh], prev.history), i => now - Date.parse(i.publishedAt) <= 7 * DAY && classify(i.title));
  const events = buildEvents(items, now);
  const counts = {};
  for (const e of events) (counts[`${e.type}|${e.theater}`] ||= {})[e.date] = e.count;
  const daily = mergeDaily(prev.daily, counts, now);
  // 本站第一次收錄的時間（之後沿用）；舊紀錄沒有這欄就維持空白，不補猜
  const seenBefore = new Map((prev.history || []).map(h => [h.id, h.seenAt]));
  const compact = e => ({ id: e.id, type: e.type, theater: e.theater, date: e.date, firstSeen: e.firstSeen, publishers: e.publishers.length, title: e.items[0].title, url: e.items[0].url, publisher: e.items[0].publisher, seenAt: eventSeenAt(e, seenBefore, now) });
  const stillValid = e => { const c = classify(e.title); return c && c.type === e.type && c.theater === e.theater; };
  const history = [...new Map([...(prev.history || []).filter(stillValid), ...events.filter(e => e.confirmed).map(compact)]
    .filter(e => now - Date.parse(e.firstSeen) <= KEEP_DAYS * DAY).map(e => [e.id, e])).values()].sort((a, b) => b.firstSeen.localeCompare(a.firstSeen)).slice(0, 300);
  const out = { lastAttempt: new Date(now).toISOString(), queryOk: markOk(prev.queryOk, okQueries, now), lastSuccess: errors.length * 2 <= QUERIES.length ? new Date(now).toISOString() : prev.lastSuccess || null,
    status: errors.length ? (errors.length < QUERIES.length ? 'DEGRADED' : 'OFFLINE') : 'ONLINE', errors, items, events, daily, history };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(out)); fs.renameSync(tmp, file);
  return out;
}

// types 可以是多種（例如 EMERGENCY+CIVDEF+STOCKPILE 合成「後方備戰」一個指標）
function assessMobilizationRaw(cache, theater, types, now = Date.now()) {
  if (!cache?.lastSuccess || now - Date.parse(cache.lastSuccess) > 12 * HOUR || (cache.lastAttempt && Date.parse(cache.lastAttempt) - Date.parse(cache.lastSuccess) > 2 * HOUR)) return null;
  const hits = [], notes = [];
  let checked = 0; // 基準已就緒或不需基準的類別數；全部都在累積基準時是無法判定
  for (const type of [].concat(types)) {
    const recent = (cache.events || []).filter(e => e.type === type && e.theater === theater && now - Date.parse(e.firstSeen) <= 72 * HOUR && Date.parse(e.firstSeen) <= now);
    // 規則修正後，快取裡已確認的事件要用新規則與獨立媒體數重新檢查（不必等下次重抓；2026-11-28 伊朗誤判因此多撐一天）
    const stillMatches = e => !e.items || independentPublishers(e.items.filter(it => { const c = classify(it.title); return c && c.type === type && c.theater === theater; })).length >= 2;
    const confirmed = recent.filter(e => e.confirmed && stillMatches(e));
    if (BASELINE.has(`${type}|${theater}`)) {
      const b = baselineCheck(cache.daily, `${type}|${theater}`, now);
      if (confirmed.length && b.above) hits.push({ type, e: confirmed[0], extra: `近 3 天 ${b.recent} 則，高於 30 日常態 P90 ${b.p90}` });
      else { if (b.ready) checked++; notes.push(b.ready ? `${LABELS[type]}在常態範圍內` : `${LABELS[type]}基準累積中（${b.days}/10 天）`); }
    } else if (confirmed.length) hits.push({ type, e: confirmed[0] });
    else { checked++; notes.push(`近 72 小時沒有 2 家以上媒體確認的${LABELS[type]}${recent.length ? `（另有 ${recent.length} 則待確認）` : ''}`); }
  }
  if (!hits.length) return { status: checked ? 'CLEAR' : 'UNKNOWN', observedAt: cache.lastSuccess, sources: [], summary: `${notes.join('；')}。`.slice(0, 300) };
  const h = hits[0], uniq = h.e.items.filter((it, i, arr) => arr.findIndex(x => x.publisher === it.publisher) === i).slice(0, 3);
  return { status: 'TRIGGERED', observedAt: h.e.firstSeen,
    summary: `${h.e.date.slice(5).replace('-', '/')} ${h.e.publishers.length} 家媒體報導${LABELS[h.type]}：${uniq[0].title.slice(0, 90)}${h.extra ? `（${h.extra}）` : ''}`.slice(0, 300),
    sources: uniq.map(it => ({ url: it.url, publisher: it.publisher, sourceClass: 'INDEPENDENT_MEDIA', publishedAt: it.publishedAt })) };
}

// 部分查詢久未成功時，「沒有命中」改為無法判定
function assessMobilization(cache, theater, types, now = Date.now()) { return guardClear(assessMobilizationRaw(cache, theater, types, now), cache, QUERIES, now); }

module.exports = { refreshMobilization, classify, actorOf, buildEvents, assessMobilization, readCache, CACHE, LABELS };
