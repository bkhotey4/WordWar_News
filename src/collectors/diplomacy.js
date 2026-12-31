// 外交與政治指標：以 Google News 標題比對撤僑／旅遊警示、外交關係變化、官方言論強度、制裁、航班停飛與降溫訊號。
// 同一天、同一戰區、同一類事件有 2 家以上不同媒體報導才算確認（72 小時內有效）。
// 言論、制裁、停飛這三類平常就常出現，另外和過去 30 天的「3 日報導量」比較，超過第 90 百分位才算升級。
const fs = require('fs');
const { independentPublishers, mergeItems, firstDayOnly, eventSeenAt, restoreFirstSeen } = require('./publishers');
const { markOk, guardClear } = require('./query_health');
const path = require('path');
const { parseRss } = require('./pla_joint');

const CACHE = path.join(__dirname, '../../research/source_cache/diplomacy.json');
const HOUR = 3600_000, DAY = 24 * HOUR;
const KEEP_DAYS = 35;

const THEATERS = {
  taiwan_strait: /Taiwan|Taipei|台灣|臺灣|台海|兩岸|國台辦|賴清德|台獨|對台|涉台/i,
  iran_gulf: /Iran|Tehran|Hormuz|Persian Gulf|伊朗|德黑蘭|荷莫茲|波斯灣/i,
  europe_security: /Poland|Polish|Baltic|Lithuania|Latvia|Estonia|Romania|Moldova|Belarus|\bNATO\b|\bEU\b|European Union|歐盟|波蘭|波羅的海|立陶宛|拉脫維亞|愛沙尼亞|羅馬尼亞|白俄|北約/i,
  ukraine_front: /Ukrain|Kyiv|Kiev|Russia|Moscow|Kremlin|\bPutin|Zelensky|烏克蘭|基輔|俄羅斯|俄國|莫斯科|克里姆林|普丁|澤倫斯基/i,
  korea_peninsula: /North Korea|N\. Korea|DPRK|Pyongyang|Kim Jong|South Korea|Seoul|北韓|朝鮮|平壤|金正恩|南韓|韓國|首爾/i,
  south_china_sea: /South China Sea|West Philippine Sea|Philippin|Manila|Second Thomas|Scarborough|Spratly|南海|菲律賓|馬尼拉|仁愛礁|黃岩島|南沙/i,
  middle_east: /Israel|Gaza|Lebanon|Hezbollah|Hamas|Houthi|Yemen|Red Sea|Syria|以色列|加薩|黎巴嫩|真主黨|哈瑪斯|胡塞|葉門|紅海|敘利亞/i
};
const LABELS = { ARMS: '美國對台軍售或涉台法案', CNTW: '中國對台制裁、關稅、禁令或懲戒措施', UN: '聯合國、IAEA 或北約等國際組織行動', SHIP: '航運戰爭險上調或航運公司繞道停航', EVAC: '撤僑或旅遊警示升級', DIPLO: '外交關係變化', RHETORIC: '官方言論升級', SANCTION: '新制裁或出口管制', FLIGHTS: '航空公司停飛或領空關閉', DEESC: '降溫訊號（通話、會談、停火）' };
// 平常就常見的類型：要和過去 30 天比較
const BASELINE_TYPES = new Set(['RHETORIC', 'SANCTION', 'FLIGHTS', 'SHIP']);
// 台海的航運異常很少見，2 家媒體確認就算；美伊戰區平常就多，仍要比 30 日常態
const NO_BASELINE = new Set(['SHIP|taiwan_strait']);

const QUERIES = [
  '("travel advisory" OR "ordered departure" OR evacuate OR "leave immediately") (Taiwan OR Iran OR Poland OR Lithuania OR Ukraine OR Russia) when:3d',
  '("recalls ambassador" OR "expels diplomats" OR "embassy closed" OR "closes embassy" OR "Security Council" OR "severs ties") (Taiwan OR China OR Iran OR Russia OR Poland OR Belarus) when:3d',
  '(sanctions OR "entity list" OR "export controls") (China OR Iran OR Russia) (new OR imposes OR announces) when:2d',
  '(airline OR airlines) (suspend OR suspends OR cancel OR halt) flights (Tehran OR Taipei OR Moscow OR Warsaw OR Vilnius OR Gulf OR Iran OR Russia) when:3d',
  '("Taiwan Affairs Office" OR "Chinese foreign ministry" OR "Chinese defense ministry") Taiwan when:3d',
  '(Taiwan OR Iran OR Russia OR Ukraine) ("phone call" OR talks OR ceasefire OR summit) when:2d',
  '(國台辦 OR 外交部 OR 國防部) 台灣 (嚴正警告 OR 懲戒 OR 玩火 OR 迎頭痛擊 OR 堅決反擊 OR 嚴懲) when:3d',
  '(撤僑 OR 旅遊警示 OR 召回大使 OR 驅逐外交官 OR 斷交 OR 停飛) when:3d',
  '(通話 OR 會談 OR 停火) (台灣 OR 美中 OR 伊朗 OR 烏克蘭 OR 俄羅斯) when:2d',
  '("war risk" OR "Joint War Committee" OR reroute OR "suspend transits" OR "avoid") (Hormuz OR "Taiwan Strait" OR Kaohsiung OR Keelung) (shipping OR vessels OR insurers) when:3d',
  '(兵險 OR 戰爭險 OR 繞道 OR 暫停通行 OR 停航) (台灣海峽 OR 台海 OR 荷莫茲 OR 高雄港 OR 基隆港) when:3d',
  '(Taiwan) ("arms sale" OR DSCA OR "Taiwan Relations Act" OR "Taiwan Policy Act" OR NDAA) when:7d',
  '(對台軍售 OR 涉台法案 OR 國防授權法) (台灣 OR 美國) when:7d',
  '(國台辦 OR 商務部 OR 海關總署) (台灣 OR 台獨) (制裁 OR 懲戒 OR 關稅 OR 禁止 OR 暫停 OR 清單 OR 懸賞) when:3d',
  '("Security Council" OR IAEA OR "NATO summit") (Iran OR Ukraine OR Russia OR "North Korea" OR Israel OR Gaza OR Lebanon) (vote OR resolution OR report OR meeting) when:3d'
];
const feedUrl = q => /[一-鿿]/.test(q)
  ? `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`
  : `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;

const NOT_EVENT = /\?\s*$|^(will|could|should|can|is|are|does)\b|\bopinion\b|plague|outbreak|virus|measles|pandemic|hurricane|typhoon|earthquake|wildfire|疫情|鼠疫|颱風|地震|會不會|是否|嗎[？?]?$|analysis|explain|\bhow\b|\bwhy\b|\bwhat\b|lessons|anniversar|years? (after|ago)|podcast|評論|分析|社論|週年|回顧|專欄|討論牆|(斷交|建交|撤館).{0,6}(\d+|[一二三四五六七八九十]+)\s*(年|個月)|\d+\s*年前|years? since/i;
const RULES = [
  ['SHIP', /war[- ]risk|Joint War Committee|\bJWC\b|listed area|兵險|戰爭險|戰爭風險.{0,4}保費|保費.{0,6}(飆|漲|上調|翻倍)|(reroute\w*|divert\w*|avoid\w*|suspend\w*|halt\w*|paus\w*).{0,30}(transits?|passage|sailings?|routes?|voyages?|port calls?)|繞道|暫停.{0,6}(航行|通行|航線|靠港)|停止靠港/i],
  ['EVAC', /(raises?|raised|issues?|issued|upgrad\w*|elevat\w*).{0,40}(travel advisory|level 4|do not travel)|urg\w* (its )?(citizens|nationals|americans|britons|residents).{0,30}(leave|depart)|order\w* (?:the )?departure|evacuat\w*.{0,25}(citizens|nationals|diplomat|embassy|staff|families)|撤僑|撤離.{0,4}(僑民|公民|人員|使館|眷屬)|(提高|升級|發布|升至).{0,8}旅遊警示|儘速離境|盡速離境/i],
  ['DIPLO', /recall\w* (its |the )?ambassador|expel\w*.{0,25}diplomat|embassy (is )?(closed|closes|shut)|clos\w* (its |the )?(embassy|consulate)|sever\w* (diplomatic )?(ties|relations)|cut\w* diplomatic ties|downgrad\w* (diplomatic )?(ties|relations)|security council.{0,30}(emergency|urgent)|emergency.{0,20}security council|persona non grata|召回大使|驅逐.{0,6}外交官|關閉.{0,4}(大使館|領事館|代表處)|斷交|降低外交關係|安理會.{0,6}緊急/i],
  // 對台軍售與美國涉台法案（只歸台海）
  ['ARMS', /(approv\w*|clear\w*|notif\w*|announc\w*|批准|核准|宣布|通知國會|知會國會|同意).{0,40}(arms sales?|weapons? sales?|military sales?|軍售|武器)|\bDSCA\b|(pass\w*|sign\w*|enact\w*|通過|簽署|三讀).{0,25}(Taiwan[\w ]{0,30}\bAct\b|NDAA|台灣.{0,10}(法案|條款)|涉台.{0,6}(法案|條款)|國防授權法)/i],
  // 中國對台措施：中方機關＋制裁、關稅、禁令、懲戒名單、懸賞通緝等
  ['CNTW', /(國台辦|商務部|海關總署|海關|財政部|公安|中國|中共|北京|陸方|大陸|China|Chinese|Beijing|Taiwan Affairs Office).{0,30}(制裁|懲戒|懲治|列入|清單|暫停|中止|禁止進口|暫停進口|進口禁令|關稅|反傾銷|貿易壁壘|ECFA|台獨頑固分子|懸賞|通緝|立案|sanction\w*|\bbans?\b|banned|tariffs?|suspend\w*|blacklist\w*|bounty|wanted list|punish\w*)/i],
  // 國際組織：安理會表決／決議、IAEA 報告與理事會、北約峰會
  ['UN', /((?<!Jong[ -])\bUN\b|U\.N\.|United Nations|Security Council|General Assembly|IAEA|NATO summit|安理會|聯合國|聯大|國際原子能|原子能總署|北約峰會).{0,40}(resolution|vote\w*|veto\w*|session|meets?|meeting|report\w*|board|condemn\w*|snapback|inspect\w*|決議|表決|否決|會議|開會|報告|理事會|譴責|峰會|查核|視察)/i],
  ['FLIGHTS', /(suspend\w*|cancel\w*|halt\w*|reroute\w*|divert\w*).{0,30}flights?|flights?.{0,20}(suspended|cancelled|canceled|halted)|airspace (is )?(closed|closure|shut)|clos\w* (its )?airspace|停飛|暫停.{0,6}航班|取消.{0,6}航班|領空關閉|關閉領空/i],
  ['SANCTION', /(new|imposes?|imposed|announc\w*|slaps?|expands?|tightens?).{0,25}(sanction|export control|entity list)|sanctions? (on|against)|blacklist\w*|新一輪制裁|宣布.{0,8}制裁|祭出.{0,6}制裁|列入實體清單|出口管制/i],
  ['RHETORIC', /stern warning|severe(ly)? punish|playing with fire|head-on|will not sit idly|crush\w*|resolute(ly)? (counter|strike)|嚴正警告|懲戒|懲治|嚴懲|玩火自焚|迎頭痛擊|堅決反擊|絕不坐視|粉碎/i],
  ['DEESC', /phone call|\bcall(ed)? with|\btalks?\b|\bmeet(s|ing)?\b|summit|ceasefire|truce|de-?escalat\w*|hotline|negotiat\w*|通話|會談|會晤|峰會|停火|降溫|談判|熱線|對話/i]
];

// 降溫訊號要同時提到衝突雙方（例如美＋中、美＋伊朗、俄＋烏），避免「北約代表團去基輔會談」這類被誤算
const US = { test: t => /\bUS\b|U\.S\./.test(t) || /United States|Washington|Trump|Rubio|Vance|美國|美方|美中|中美|川普|白宮/i.test(t) };
const DEESC_PAIRS = {
  taiwan_strait: [[US, /China|Chinese|Beijing|\bXi\b|中國|北京|習近平|中方|美中|中美/i], [/Taiwan|台灣|臺灣|賴清德/i, /China|Beijing|中國|北京|大陸|國台辦/i]],
  iran_gulf: [[US, /Iran|Tehran|伊朗|德黑蘭/i]],
  europe_security: [[/Russia|Moscow|Putin|Kremlin|俄/i, /\bNATO\b|Poland|Polish|Baltic|Europe|\bEU\b|北約|波蘭|歐盟|歐洲/i]],
  korea_peninsula: [[US, /North Korea|DPRK|Pyongyang|Kim Jong|北韓|朝鮮|金正恩/i], [/South Korea|Seoul|南韓|韓國|南北韓|兩韓/i, /North Korea|DPRK|Pyongyang|北韓|朝鮮/i]],
  south_china_sea: [[/China|Chinese|Beijing|中國|北京/i, /Philippin|Manila|菲律賓|馬尼拉/i]],
  middle_east: [[/Israel|以色列/i, /Hamas|Hezbollah|Lebanon|Gaza|哈瑪斯|真主黨|黎巴嫩|加薩/i]],
  ukraine_front: [[/Russia|Moscow|Putin|Kremlin|俄/i, /Ukrain|Kyiv|Zelensky|烏/i], [/Putin|Kremlin|普丁|克里姆林/i, US]]
};
// 「沒有會談」「談判破局」不是降溫
// 「會談擱置」「難以舉行會談」「會談後譴責」「要求台灣遵守一中原則才能參加」也不是降溫（2026-11 台海曾被這類標題誤判）
const DEESC_NEG = /\bfutil\w*|徒勞|\bpointless\b|\buseless\b|毫無意義|\bends\b.{0,15}\btalks\b|ceasefire\s*['‘’"]?over\b|ceasefire violations?|\brecruit\w*|\baccus\w*|\bleak\w*|外流|never happened|abrupt\w* end|\bend to .{0,25}talks|remov\w* .{0,25}from .{0,25}talks|\bexperts? says?\b|\bquestion(s|ed|ing)?\b|\bdoubt\w*|skeptic\w*|congress\w* in talks|in talks to restrict|質疑|懷疑|rul(e|es|ed|ing) out|rescind\w*|撤回|premature|警告|陷阱|\bwarn(s|ed|ing)?\b|(more|new|fresh|pil\w+ on)\b.{0,20}sanctions?|免談|擱置|難以|延後|延期|取消|譴責|喊話|要求|一中原則|one-China|postpon\w*|cancel\w*|shelv\w*|unlikely|condemn\w*|\btells\b|demand\w*|\bno\b|\bnot\b|n't|den(y|ies|ied)|reject\w*|refus\w*|collaps\w*|stall\w*|break(s)? down|broke down|fail\w*|沒有|否認|拒絕|破局|停滯|中斷|喊停|\bfr(ee|o)ze\w*|off (the )?agenda|不在議程|未列入議程|imaginary|fake news|debunk\w*|\blies\b|(pull\w*|remov\w*|yank\w*|withdr[ae]w\w*)\s.{0,25}\b(off|from|out of)\s.{0,10}(talks|negotiations)|away from.{0,10}(talks|negotiations)|call row|通話(紀錄|文本|風波)|transcript|拖延|summon\w*|召見|傳召|\balleged\b|problematic|if elected|若當選|(?<!phone )\bcalls? on\b|called on|呼籲|\bG-?20\b|\bskip\w*|shadow fleet|影子艦隊|ceasefire ends|停火結束|overland trade|regional (economic )?summit|economic summit|\burg(e|es|ed|ing)\b|\bpress(es|ed)? \w+ for\b|\bclarify\w*|難停火|難以停火|\bmay (face|delay|consider|seek)\b|\bdelay\w*|weak position|\bsets? conditions|設定條件|附加條件|\bmock\w*|嘲諷|嘲笑|\bwith Russia['’]?s neighbou?r|(US|U\.S\.|America)\W{1,3}(and\s+)?Pakistan\b.{0,40}\bbilateral talks|\bshould\b|應該|\bstuck\b|陷入僵局|\bdeadlock\w*|\bimpasse\b|\bexclud\w*|\bunscheduled\b|step\w* up (the )?pressure|施壓|Crimea (summit|platform)|克里米亞平台|\bwar latest\b|\bshutdown\b|\border(s|ed)?\b.{0,30}\b(strike|attack)\w*|下令.{0,10}(攻擊|打擊)|\bhinder\w*|\bundermin\w*|阻礙|(澤倫斯基|Zelensk\w*).{0,8}(抵|訪|赴|arriv\w* in|visit\w*)\s*(芬蘭|波蘭|德國|法國|英國|丹麥|瑞典|挪威|荷蘭|比利時|Finland|Poland|Germany|France|Britain|the UK|Denmark|Sweden|Norway|the Netherlands|Belgium)/i;
// 12/10：「盧比歐批澤倫斯基不知感恩、對會談悲觀」「普丁拖延和談」「川普冷落納坦雅胡來電」「停火協議遭以色列破壞」「第三國外長談美伊會談的發言」「台灣縣市長通話秘辛」「受邀參加峰會引發緊張」不是降溫
const DEESC_NEG2 = /\bungrateful\b|\bgrim (view|outlook)\b|\bdrag(s|ged|ging)? out\b|\bas ['‘’"“]?hostage|\bbargaining chips?\b|\bwrong signal\b|\bcoerc\w*|\bsnub\w*|\bsummit invitation\b|\bremarks (regarding|about|on)\b|\bsupports? Russia in\b|不知感恩|停火.{0,8}(遭|被).{0,8}破壞|通話(秘辛|內幕)|謝票|\bfake\b.{0,40}\bcall\b|(annual|year-end|end-of-year|end-of-the-year)\b.{0,20}\bconference\b|年度記者會/i;
// 12/11：「馬克宏稱俄國迴避和談」「烏外交部回應普丁邀約」「三方和談的唯一障礙」「儘管川普稱能源停火，俄國仍打擊能源設施」「普丁以控制頓內次克為談判條件」「波蘭總理敦促北京促成停火」「歐盟等俄方先動作」不是降溫
// 12/11 晚：「普丁談話重點：和談條件」「普丁感謝中國主辦俄中美峰會」「烏克蘭諷刺感謝俄國」是發言；「伊朗稱已中止與美直接接觸」是反向新聞
const DEESC_NEG3 = /\bkey statements?\b|\bappreciat\w*|\bsarcastic\w*|\bhalt(s|ed|ing)?\b.{0,20}\bcontacts?\b|(中止|中斷|停止).{0,8}接觸|\bevad(e|es|ed|ing)\b|\bevaporat\w*|\bready for (peace )?talks after\b|\bdefends? (its |the )?war\b|\breacts? to\b|\bonly obstacle\b|\b(strik\w*|attack\w*|hits?)\b.{0,50}\bdespite\b.{0,50}\b(ceasefire|truce|talks)\b|\bas (a )?(pre)?condition for\b|\bawaits? steps\b|敦促|迴避.{0,6}(談判|和談|會談)/i;
// ↑ 12/10 晚：「普丁用假造的英法通話推動戰事」「普丁年度記者會談烏戰」「Putin talks nukes … end-of-year conference」不是會談
// ↑ 12/06 晚：「敦促俄方同意和談日期／停火」「克宮要歐洲釐清立場」「CIA 局長稱俄烏短期難停火」不是降溫
// ↑ 12/05：「通話風波／通話紀錄」「召見大使」「歐洲參與和談有問題」「呼籲俄方談判」「若當選將邀普丁」「G20 代表團」「影子艦隊會議」「伊朗主辦區域經濟峰會」不是降溫
// 12/19：「眾議員稱需要美俄會談」「記者查出富豪專機」「赴莫斯科會談等於投降」「歐盟峰會挺烏」「停火前後的攻擊」「學者談通稿操作」「川普：幾乎沒討論台灣」是發言、評論或反向新聞，不是降溫
const DEESC_NEG4 = /^\s*who (is|are|was|were)\b|\bcon-?m[ae]n\b|\btalks needed\b|\bsecret\b.{0,30}\bjet\b|\bwould mean surrender\b|\bkeep\w* .{0,3}pressure\b|\battends? (the )?EU summit\b|\bEU summit decision\b|\bmeets? EU (chiefs|leaders)\b|\bbolsters? Ukraine\b|\b(strikes?|struck|attacks?|attacked|hits?)\b.{0,50}\b(before|after|ahead of|as)\b.{0,40}\b(ceasefire|truce)\b|\bahead of\b.{0,25}\b(ceasefire|truce)\b.{0,40}\battack\w*|停火前.{0,4}(襲擊|攻擊|戰火)|\binsider weighs\b|\bexpects Iran talks at meeting\b|\bbreak (the )?US blockade\b|\bdownplay\w*|\bprioriti[sz]\w*\b.{0,30}\bin\b.{0,12}\btalks\b|\bspeaks for\b|學者|疑美|意圖混淆|誤導|引述不準確|(幾乎沒|未就).{0,10}討論/i;
// Legal 500 是律師事務所文章庫，會把 2018～2022 年的對俄制裁解說標成新稿（「拜登政府實施嚴厲制裁」「英國神經毒劑案制裁」），不是新聞（12/19）
const ARCHIVE_PUBLISHERS = /^(The )?Legal ?500$/i;
const NOT_DEESC = /composite|\bindex\b|\bstocks?\b|\bshares\b|soar\w*|insur\w*|broker\w*|指數|股指|traders|odds|\bbets?\b|betting|poll|prediction|market|股市|賠率|民調/i;
// 「川習會前共軍百艘軍艦包圍台灣／模擬攻擊」是軍事施壓，不是台海降溫；「立陶宛與中國會談，台灣代表處能否保留」是第三國的事，代表處不算台灣當事方（2026-11 曾被算成台海降溫訊號）
const TW_COERCION = /surround\w*|encircl\w*|blockad\w*|simulat\w* (attacks?|strikes?)|包圍|圍台|封鎖|模擬攻擊|模擬打擊/i;
const REP_OFFICE = /(台灣|臺灣|台北|臺北|Taiwan(ese)?|Taipei)\s*(代表處|Representative Office)/gi;
// 「台灣以平等地位參加在中國舉行的 APEC 峰會」只是出席多邊峰會，不是兩岸會談；「摩薩德局長赴華府談伊朗」是美以之間的磋商，不是美伊調停（2026-11-15 曾各被算成降溫訊號）
const MULTI_SUMMIT = /(APEC|G20|G7|ASEAN|BRICS)[\w' ]{0,16}summit|(APEC|G20|G7|東協|金磚).{0,6}峰會/gi;
// 12/19 稽核：「伊朗主辦 ECO 峰會、尋求突破美軍海上封鎖」是對抗語境；ECO、上合等區域峰會本身不是降溫訊號
const CONFRONT_SUMMIT = /\bbreak\w*\b[^.;:]{0,25}\bblockade\b|突破[^，,。]{0,6}封鎖|\b(ECO|SCO|Shanghai Cooperation)\b[\w' ]{0,16}summit|(上合|經合組織).{0,6}峰會/i;
const IL_US_CONSULT = /Mossad|摩薩德|莫薩德/i;
// 「金正恩親信在美中俄峰會前訪俄」：峰會只是時間背景，不能拿來湊美國＋北韓（2026-11 朝鮮半島曾被誤判降溫）
const AHEAD_CTX = /\b(ahead of|before)\b[^,;:]{0,40}\b(summit|talks|meeting)\b|在[^，,：:；]{0,10}(會談|峰會|會晤)(之)?前/gi;
// 「川普、習近平、普丁三方會談聚焦伊朗戰事」「Trump heads to Asia for Xi talks as Iran tensions escalate」是美中俄之間的會談，伊朗只是議題，不是美伊會談或調停（2026-11-16 曾被算成美伊降溫訊號）
const TRI_SUMMIT = /\b(Xi|Putin)\b.{0,40}\b(Xi|Putin)\b|(習近平|普丁|普京).{0,12}(習近平|普丁|普京)|美中俄|中美俄|trilateral summit|\bXi (talks|summit|meeting)|\b(U\.?S\.?|China|Russia)-(U\.?S\.?|China|Russia)-(U\.?S\.?|China|Russia)\b/i; // 12/16：「伊朗媒體檢視深圳美中俄峰會」英文寫法 U.S.-China-Russia 也算三方峰會
// 「學者籲先批准對台軍售」只是呼籲，不是美方已批准（2026-11-14 曾讓台海多一項次要指標）
const ARMS_CALL = /(籲|呼籲|建議|敦促|促請|\burg\w*|call(s|ed|ing)? (on|for)|should|must).{0,15}(approv\w*|clear\w*|announc\w*|pass\w*|批准|核准|宣布|同意|通過)/i;

function classify(title) {
  const t = String(title || '').replace(/\s+/g, ' '); // 有些標題中間有換行，「.」比對不到
  if (NOT_EVENT.test(t)) return [];
  const type = (RULES.find(([, re]) => re.test(t)) || [])[0];
  if (!type) return [];
  // 「Video: UN: 'Strongly condemn' North Korea nuke test」是媒體影片庫的舊片（2026 年北韓沒有核試），影片頁不算國際組織的新行動（12/17 巡查）
  if (type === 'UN' && /^\s*Video\s*:/i.test(t)) return [];
  // 12/17 晚：「真主黨警告在聯合國第 1701 號決議之外部署的部隊將被視為占領軍」只是引用既有的編號決議，不是國際組織的新行動
  if (type === 'UN' && /Resolution\s*\d{3,4}|第\s*\d{3,4}\s*號決議/i.test(t) && !/\b(adopt\w*|pass(es|ed)?|vote\w*|approv\w*|veto\w*)\b|通過|表決|否決/i.test(t)) {
    const rest = t.replace(/((UN|U\.N\.|United Nations|Security Council)\s+)?Resolution\s*\d{3,4}|(聯合國|安理會)?第\s*\d{3,4}\s*號決議/gi, ' ');
    if (!RULES.find(([k]) => k === 'UN')[1].test(rest)) return [];
  }
  // 「伊朗呼籲聯合國、IAEA 譴責」只是喊話，不是國際組織的行動
  if (type === 'UN' && /calls? (on|for)|urg\w*|appeal\w*|呼籲|要求|敦促/i.test(t)) return [];
  // 「伊朗稱 IAEA 必須先譴責美以攻擊才能要求查核」是伊朗對國際組織喊話，不是國際組織的行動（2026-11-30 曾讓美伊、以巴各多一項次要指標）
  if (type === 'UN' && /\b(IAEA|UN|U\.N\.|United Nations|Security Council|Grossi|Guterres)( \w+)? (must|should|cannot|can'?t|has to|needs? to)\b|(國際原子能|原子能總署|聯合國|安理會).{0,4}(必須|應該|不能|不得)/i.test(t)) return [];
  // 「Tehran demands IAEA condemns strikes」「Iran dismisses IAEA report」是伊朗對國際組織的要求或駁斥，不是國際組織的行動（2026-11-30 曾讓美伊 ir_iaea 亮燈）
  if (type === 'UN' && /\b(demand\w*|dismiss\w*|reject\w*|slam\w*|blast\w*|criticiz\w*|den(y|ies|ied))\s+(that\s+)?(the\s+)?(IAEA|UN|U\.N\.|United Nations|Security Council)\b|(駁斥|拒絕|批評|抨擊|否認).{0,4}(國際原子能|原子能總署|聯合國|安理會)/i.test(t)) return [];
  // 集體安全條約組織（CSTO）的「集體安全理事會」、俄國／伊朗／獨立國協的國家安全會議都不是聯合國安理會
  if (type === 'UN' && /CSTO|Collective Security|集體安全條約|National Security Council|(Russia'?s?|Russian|CIS|Kremlin) Security Council|Security Council (of Russia|secretar\w*)|國家安全委員會|國安會|安全會議/i.test(t) && !/United Nations|\bUN\b|U\.N\.|聯合國|IAEA|NATO|北約/.test(t)) return [];
  if (type === 'SANCTION' && /push\w* for|\bseek(s|ing)?\b|\bexpects?\b|\burg\w*|call(s|ed)? for|could|may|might|consider\w*|weigh\w*|threat\w*|warn\w* of|呼籲|考慮|威脅|研議|可能|\bdemand\w*|call(s|ed|ing)? on\b|\bwants?\b|\beye\w*\b|discuss\w*|accus\w*|to take place|compliance costs?|要求|討論|prepar\w*|\bpledg\w*|承諾|sanctions? push|push\w* (new|fresh|more|tougher)|statement on|準備|\breimpos\w*|snap-?back|\bmechanism\b|\bif\b.{0,30}\b(breach\w*|violat\w*)|恢復制裁|negotiat\w*|\bwill never\b|never (succeed|work|crush)|永遠不會/i.test(t)) return [];
  // 12/10：伊朗駁斥制裁、保加利亞擔心、斯洛伐克擋下制裁案，都是對制裁的反應或反向新聞，不是新制裁
  // 12/15：「普丁批評／怪罪制裁」是對既有制裁的表態，不是新制裁
  if (type === 'SANCTION' && /\b(blam\w*|criticiz\w*|criticis\w*|decr(y|ies|ied))\s+(the\s+)?(western\s+|new\s+|EU\s+|US\s+)?sanctions?\b|(批評|抨擊|怪罪).{0,4}制裁/i.test(t)) return [];
  if (type === 'SANCTION' && /\bdismiss\w*|\boppos(e|es|ed|ing)\b|\bhits? back (after|at|over)\b|\bfears?\b|\b(holds?|holding|held) up\b|\bveto\w*|駁斥|擋下/i.test(t)) return [];
  // 12/10 晚：「保加利亞、斯洛伐克拖慢新制裁」「新制裁遇阻」「仍有保留」是反向新聞；「Kallas：將持續提出新制裁」是發言
  if (type === 'SANCTION' && /\bslow(s|ed|ing)?\b.{0,25}\b(adoption|approval)|\broadblocks?\b|\breservations\b|\bkeep proposing\b/i.test(t)) return [];
  // 12/11：「保加利亞、丹麥拖住制裁案」「保加利亞對新制裁有疑慮」是反向新聞；「將持續提出新制裁」「計畫制裁」還沒有實施
  if (type === 'SANCTION' && /\bstall(s|ed|ing)?\b|\bconcerns? (over|about)\b|\bcontinue (to propose|proposing)\b|\bplans? (new |fresh |more |to impose )?sanctions?\b/i.test(t)) return [];
  // 12/11 晚：「Araghchi：美國施壓各國加強制裁伊朗」是伊朗的指控，不是新制裁
  if (type === 'SANCTION' && /\bpressur(es|ed|ing) (other )?(countries|nations|allies|states)\b|施壓(各國|他國|盟友)/i.test(t)) return [];
  // 12/13 晚：「保加利亞、丹麥延後歐盟新制裁」是反向新聞；「第 22 輪制裁與對以關係列入 12/14 理事會議程」是議程預告，不是降溫訊號
  if (type === 'SANCTION' && /\b(delay(s|ed|ing)?|postpon\w*)\b.{0,30}sanctions?|(延後|推遲|延宕).{0,8}制裁/i.test(t)) return [];
  if (type === 'DEESC' && /\bon (the )?agenda\b|列入.{0,6}議程/i.test(t) && /sanctions?|制裁/i.test(t)) return [];
  // 12/11：IATA 統計空域關閉造成的多飛里程與時數，不是新停飛
  // 12/15：馬漢航空因泰國不發許可停飛曼谷，是航權許可問題，不是安全停飛
  if (type === 'FLIGHTS' && /\bpermits?\b|\bpermission\b|航權|飛航許可|未獲.{0,4}許可/i.test(t)) return [];
  // 12/15：「歐盟外長會議討論對俄制裁」是制裁議程，不是降溫訊號（同句另有停火、和談或解除制裁字眼除外）
  if (type === 'DEESC' && /\bsanctions?\b|制裁/i.test(t) && !/cease-?fire|truce|peace|\beas\w*|\blift\w*|relief|停火|休兵|和平|和談|解除|放寬|鬆綁/i.test(t)) return [];
  if (type === 'FLIGHTS' && /\bstudy (finds|shows|says)\b|\badded\b.{0,40}\bflight hours\b/i.test(t)) return [];
  // 12/10 晚：「日本深化中東石油合作，儘管有伊朗戰爭風險」只是背景，不是航運戰爭險上調
  if (type === 'SHIP' && /\bdespite\b.{0,30}\bwar[- ]risks?\b/i.test(t)) return [];
  // 12/10：「對台軍售遲未通知國會」「參議員促通知國會」是還沒通知，不是新軍售
  if (type === 'ARMS' && /(遲未|尚未|遲遲未|遲遲不|仍未).{0,6}(通知|知會|批准|核准|宣布)|[促籲].{0,20}(通知|知會)國會/.test(t)) return [];
  // 12/10：耶誕市集恐攻提醒不是因戰事撤僑；空域關閉造成的多飛里程統計不是新停飛；「制裁永遠壓不垮俄國」與僑民命案要求嚴懲不是言論升級
  if (type === 'EVAC' && /Christmas markets?|[耶聖]誕市集/i.test(t)) return [];
  if (type === 'FLIGHTS' && /extra (kilomet\w*|miles|flying)|多飛.{0,10}(公里|里程)/i.test(t)) return [];
  if (type === 'RHETORIC' && /\b(never|not|cannot|can['’]t|won['’]t)\b.{0,10}crush\w*|(遇襲|遇害|命案|身亡).{0,30}嚴懲/i.test(t)) return [];
  // 12/06 晚：「和平計畫含放寬對俄制裁路徑」是放寬制裁，不是新制裁
  // 12/23：「擊劍賽事因歐盟對俄制裁移出歐洲」是體育新聞；「歐盟反對美國新的 AI 晶片出口管制」是對他國管制的反應，都不是新制裁
  if (type === 'SANCTION' && /\bfencing\b|\btournaments?\b|擊劍|錦標賽|奧運|\bpush(es|ed|ing)? back\b|\bpushback\b/i.test(t)) return [];
  // 12/23：「俄軍停火前加強攻勢」「停火前雙方猛攻橋樑」「停火生效前數小時俄飛彈夜襲」是停火前升溫，方向相反，不是降溫
  if (type === 'DEESC' && /\b(steps? up|stepped up|intensif\w*|escalat\w*|pounds?|pounded|target\w*)\b[^.;:]{0,40}\b(ahead of|before)\b[^.;:]{0,30}\b(cease-?fire|truce)\b|(停火|休兵)(生效)?前[^，,。]{0,12}(猛攻|加強|升級|夜襲|空襲)/i.test(t)) return [];
  if (type === 'SANCTION' && /\b(eas(e|es|ed|ing)|lift\w*|relax\w*|loosen\w*)\b.{0,12}sanctions?|sanctions? relief|解除.{0,4}制裁|放寬.{0,4}制裁|鬆綁.{0,4}制裁/i.test(t)) return [];
  // 「伊朗原能組織主席：美以推動 IAEA 查核是為了蒐集情報」是對查核的指控，不是國際組織的新行動（2026-12-07～08 讓美伊、以巴多算 IAEA 指標）
  if (type === 'UN' && /(intelligence|spy\w*|espionage|間諜|情報).{0,40}(IAEA|inspect\w*|國際原子能|原子能總署|查核|視察)|(IAEA|inspect\w*|國際原子能|原子能總署|查核|視察).{0,40}(intelligence|spy\w*|espionage|間諜|情報)/i.test(t)) return [];
  // 「中國公民紐約遇襲身亡 陸外交部要求嚴懲肇事者」是刑案表態，不是對台言論升級（2026-12-07 因聯合報「兩岸要聞」欄名被算進台海）
  if (type === 'RHETORIC' && /嚴懲(肇事者|兇手|凶手|犯罪|罪犯|嫌犯)|(肇事者|兇手|凶手|罪犯|嫌犯).{0,6}嚴懲|punish\w* (the )?(perpetrators?|killers?|attackers?|culprits?)/i.test(t)) return [];
  if (type === 'ARMS' && (ARMS_CALL.test(t) || /(不得|不准|不要|反對|勿|停止|暫停|凍結)\S{0,4}(批准|核准|同意)|\b(oppos\w*|halt\w*|freez\w*|suspend\w*|block\w*)\b.{0,15}(approv\w*|arms sales?)/i.test(t))) return [];
  // 12/14 晚：「台灣1航線要停飛了！載客率僅2成」是商業考量停航，不是因戰事停飛
  if (type === 'FLIGHTS' && /載客率|搭乘率|客座率|需求(不足|疲弱|低迷)|不敷成本|\bload factors?\b|\b(low|weak|poor|sluggish) (passenger )?demand\b|\bunprofitable\b/i.test(t)) return [];
  // 航空公司破產停飛不是因戰事停飛特定航線（2026-11-28 Norse Atlantic 破產曾讓美伊多一項次要指標）
  if (type === 'FLIGHTS' && /bankrupt\w*|insolven\w*|破產|倒閉/i.test(t)) return [];
  // 12/06 晚：「恢復航班」是反向新聞，不是停飛（Flydubai 恢復以色列航線曾被算成停飛）
  if (type === 'FLIGHTS' && /\bresum\w*|\brestor\w*|\breopen\w*|恢復|復飛|復航|重開/i.test(t)) return [];
  // 12/15 晚：「華信花蓮航線走入歷史、明年停飛、立榮減班」是國內航線商業調整，不是因戰事停飛
  if (type === 'FLIGHTS' && /走入歷史|減班|航線(調整|整併|裁撤)|\broutes? (axed|scrapped|discontinued)\b/i.test(t)) return [];
  // 12/15 晚：「中國繞道取算力」「防洗產地」是晶片管制，不是船舶繞道
  if (type === 'SHIP' && /繞道/.test(t) && /算力|晶片|產地|出口管制|\bchips?\b/i.test(t)) return [];
  // 12/15 晚：「伊朗稱已放棄與美談判的希望」是反向新聞，不是降溫
  if (type === 'DEESC' && /\bgiv(e|es|en|ing) up (hope|on)\b|\bgave up (hope|on)\b|\bno (longer )?hope (for|of)\b|放棄.{0,6}(希望|談判|和談)/i.test(t)) return [];
  // 12/05：「航班仍暫停」是延續既有狀態，不是新的停飛
  if (type === 'FLIGHTS' && /\b(remain|remains|still|continue[sd]?)\b.{0,15}(suspended|halted|cancel\w*|closed)|仍(暫停|停飛|關閉)|持續(暫停|停飛)/i.test(t)) return [];
  // 「機師降落前起衝突 毆打副駕駛 2 人均遭停飛」是機組員懲處，不是航線停飛（2026-12-09 晚）
  if (type === 'FLIGHTS' && /機師|飛行員|副駕駛|機組員|空服員|\bpilots?\b|co-?pilots?|crew members?|flight attendants?/i.test(t) && !/領空|airspace|航線|航班|flights|routes?\b/i.test(t)) return [];
  // 「昔與台灣斷交 索羅門群島傳不續簽北京安全協議」：斷交只是該國背景，不是新的外交變化（2026-11-24 曾讓台海多一項次要指標）
  if (type === 'DIPLO' && /[昔曾][^，,！! ]{0,6}斷交/.test(t)) return [];
  // 12/18 晚：「斷交台灣代價太高！專家曝投靠中國現實好殘酷」是評論斷交的代價，不是有國家新斷交
  if (type === 'DIPLO' && /斷交.{0,8}(代價|下場|後果|現實|風險)|(代價|下場|後果).{0,8}斷交|(若|如果|假如|萬一|一旦)[^，,！!]{0,10}斷交|\b(cost|price|consequences?) of (cutting|severing|switching)\b/i.test(t)) return [];
  // 12/19：「美商務部將 47 個實體列入黑名單，台灣 10 家上榜」是美國的措施，「中美關稅休戰將延期」是緩和，都不是中國對台措施
  if (type === 'CNTW' && (/關稅休戰|休戰協議|\btariff truce\b/i.test(t) || (/美(國)?商務部/.test(t) && !/國台辦|中國|中共|北京|大陸|陸方/.test(t)))) return [];
  // 12/19：「安理會伊朗會議（紐約聯合國總部）」是圖片說明，不是國際組織的新行動
  if (type === 'UN' && /\bat the United Nations headquarters\b/i.test(t)) return [];
  // 12/19：「施若德因歐盟新制裁退出俄企董事會」「俄國被逐出世界盃」「吉爾吉斯經濟在制裁中起飛」是既有制裁的後果，不是新制裁
  if (type === 'SANCTION' && /\b(quits?|leaves?|steps? down|stepped down|resigns?|resigned|thrown out)\b.{0,90}\bsanctions?\b|\bsanctions? hit\b.{0,60}\bleaves\b|\bbooms? amid sanctions\b/i.test(t)) return [];
  // 12/19 晚：舊稿被重新標上新日期：安理會為美以攻擊伊朗開緊急會議（2026-02）、美伊停火延長（2026-04）、中國制裁 20 家美國軍工（2025-12-26）
  if (/Security Council convenes for emergency meeting after US-Israel strike on Iran|^China sanctions 20 US firms over Taiwan arms sales|^US will extend its ceasefire with Iran/i.test(t)) return [];
  // 12/19 晚：「中國再現 MERS 病例，台灣升級旅遊警示」是傳染病警示；「菲航班機爆胎取消航班」是機械事故，都與戰事無關
  if (type === 'EVAC' && /\bMERS\b|\bSARS\b|\bCOVID\b|\bEbola\b|\bcholera\b|\bdengue\b|伊波拉|霍亂|登革熱|流感|傳染病|病例|確診/i.test(t)) return [];
  if (type === 'FLIGHTS' && /\bflat tires?\b|\btires? lost pressure\b|\bforeign object debris\b|\bbird strike\b|爆胎|胎壓|鳥擊|跑道異物/i.test(t)) return [];
  // 12/19 晚：「川普淡化與習近平的台灣會談」「日方勸阻川賴通話」「停火前猛攻克里米亞大橋」不是降溫
  if (type === 'DEESC' && /\bplay(s|ed|ing)? down\b|勸阻.{0,8}(通話|會談|會晤)|\bhammer(s|ed)?\b.{0,50}\b(before|after|ahead of)\b.{0,40}\b(ceasefire|truce)\b/i.test(t)) return [];
  // 12/19 晚：伊朗找新方法規避制裁、譴責制裁、交易所配合或對抗制裁、泳總因制裁改賽制、法院維持制裁、俄方揚言回應、川普口誤談晶片，都是既有制裁的後續，不是新制裁
  if (type === 'SANCTION' && /\bways to evade\b|\bcondemns?\b.{0,15}\bsanctions?\b|\brestricts transfers\b.{0,40}\bsanctions?\b|\bsanctions? against \w+ forces?\b|\bto fight\b.{0,50}\bsanctions?\b|\bproportionate response\b|\bcourt (backs|upholds)\b.{0,20}\bsanctions?\b|川普(談|稱|大談).{0,20}晶片/i.test(t)) return [];
  // 12/19 晚：「黎巴嫩歡迎聯合國決議」「真主黨譴責聯合國決議」是對決議的表態，不是國際組織的新行動
  if (type === 'UN' && /\b(welcomes?|condemns?)\s+(the\s+)?UN\s+(resolution|vote|peacekeep\w*)/i.test(t)) return [];
  // 12/20：「中國制裁 9 家美國軍工企業」是 2024-09-18 的舊聞重新標上新日期（2026-12 查無此事）
  if (type === 'CNTW' && /^China sanctions (9|nine) US defen[cs]e firms in response to Taiwan sales/i.test(t)) return [];
  // 12/20：「川普稱川習會幾乎沒談台灣」「美國確認對台與晶片政策不變」是會後說明，「本週市場展望」是財經預告，都不是降溫
  if (type === 'DEESC' && /\b(barely|hardly|not) (discussed|mentioned)\b|\bpolic(y|ies) unchanged\b|\bweek ahead\b/i.test(t)) return [];
  // 12/20：交易所因歐盟新制裁封鎖錢包或暫停交易、煉鋁廠依制裁提交報告，是企業配合既有制裁，不是新制裁
  if (type === 'SANCTION' && /\b(blocks?|halts?|suspends?|freezes?)\b.{0,50}\b(wallets?|transactions?|transfers?|accounts?|licen[cs]es?)\b.{0,30}\b(under|following|after|due to)\b.{0,15}\bsanctions?\b|\bbeing used to\b.{0,60}\bsanctions?\b|\bto submit\b.{0,30}\breports?\b.{0,50}\bsanctions?\b/i.test(t)) return [];
  // 12/20：「安理會延後表決」還沒有行動，「貝魯特施壓中俄支持聯合國決議」是黎巴嫩的遊說，都不是國際組織的新行動
  if (type === 'UN' && /\b(defers?|postpones?|delays?)\b.{0,12}\bvote\b|\bpressed\b.{0,40}\bto (endorse|back|support)\b|(延後|推遲).{0,4}表決/i.test(t)) return [];
  // 12/20 晚：「歐洲情報機關因美俄會談對美保留烏克蘭情報」是盟國互信問題，不是降溫
  // 12/22：「普丁明春可能被迫停火談判：前美國特使」是卸任官員的預測，不是新的通話、會談或停火
  if (type === 'DEESC' && /\bcould be (forced|pushed|pressured|compelled) (into|to)\b|\bex-(US |U\.S\. )?(\w+ )?envoy\b|前.{0,4}特使.{0,10}(預測|認為|稱|估)/i.test(t)) return [];
  if (type === 'DEESC' && /\b(hold(s|ing)? back|withh(e|o)ld(s|ing)?)\b.{0,25}\bintel(ligence)?\b|保留.{0,8}情報/i.test(t)) return [];
  // 12/23 晚：「帛琉總統反駁中國斷交要求」是拒絕斷交，沒有外交變動（大紀元兩版曾讓台海多一項次要指標）
  if (type === 'DIPLO' && /(反駁|拒絕|回絕|駁斥|不會|無意|否認)[^，,。！!]{0,12}斷交|\b(rejects?|rebuffs?|refus\w*|den(y|ies|ied))\b.{0,40}\b(sever|cut)\w* (diplomatic )?(ties|relations)/i.test(t)) return [];
  // 12/23 晚：「耶誕停火前夕俄軍狂轟烏克蘭」「strikes kill 10 on eve of ceasefire」是停火前升溫，不是降溫
  if (type === 'DEESC' && (/(\b(eve of|ahead of|before)\b|\bpre-)[^.;:]{0,40}\b(cease-?fire|truce)\b/i.test(t) && /\b(air ?strikes?|strikes?|missiles?|barrages?|bombards?|pummels?|attacks?|kill(s|ed)?|batters?)\b/i.test(t)
    || /(停火|休兵)[^，,。]{0,8}前|停火還沒開始|停火在即/.test(t) && /轟|襲|炸|攻勢|反攻|擊落|戰事|戰火|飛彈/.test(t) || /\b(cease-?fire|truce)\b.{0,40}\b(bloodbath|cannot conceal|at risk)\b/i.test(t))) return [];
  // 12/23 晚：克宮「希望」新年後再談、川普自述政績、談對伊朗動武、「缺乏美伊會談」、中國護企業反制裁、國台辦嗆民進黨，都是發言或反向新聞
  if (type === 'DEESC' && /\bhopes? (for|to)\b.{0,30}\btalks\b|(冀|希望)[^，,。]{0,24}(會談|談判)|\btalks with EU will be\b|\bamong (his|her|their) achievements\b|\bpossibility of (military action|strikes?|war)\b|\black of\b.{0,20}\btalks\b|\bshield firms\b|國台辦嗆/i.test(t)) return [];
  // 12/23 晚：「Eisenkot 會川普 first talks with Iran in focus」伊朗只是議題，不是與伊朗會談；「Globe at a glance」「八分鐘國際新聞重點」是多則拼接
  if (type === 'DEESC' && (/\b(Eisenkot|Netanyahu|Israeli PM|Israeli prime minister)\b/i.test(t) && /\bIran (in focus|(high )?on (the )?agenda)\b/i.test(t) || /^Globe at a glance\b|分鐘國際新聞重點/i.test(t))) return [];
  // 12/23 晚：專訪、澤倫斯基把遠程無人機攻擊稱為「long-range sanctions」、伊朗譴責制裁、懶人包、被列名企業的聲明，都不是新制裁
  if (type === 'SANCTION' && /\bInstitute['’]s\b.{0,40}\bon\b|\blong-range sanctions\b|\bdenounces?\b.{0,15}\bsanctions?\b|懶人包|列入實體清單[^。]{0,20}聲明/i.test(t)) return [];
  // 12/23 晚：「聯合國稱與伊朗談荷莫茲機制有明顯進展」方向是緩和，不是查核警訊或表決
  if (type === 'UN' && /\breports?\b.{0,20}\b(progress|productive talks)\b/i.test(t)) return [];
  // 12/23 晚：「國防院：荷姆茲保費飆 24 倍，中國恐仿對台」是智庫推測，不是台海航運異常
  if (type === 'SHIP' && /恐(仿|效法|複製)/.test(t)) return [];
  // 12/24：烏方指控俄軍停火前奪走民生資源、停火生效前俄軍攻擊釀死傷是升溫；克宮稱歐洲難以調停、
  // 稱不知道延長停火請求、只願在莫斯科見面，以及前線士兵專題，都是發言或專題；以埃商討瓦解哈瑪斯不是與哈瑪斯談判
  if (type === 'DEESC' && (/\bdepriv\w*\b.{0,60}\bahead of\b.{0,30}\b(cease-?fire|truce)\b|\bhardly\b.{0,4}\bmediate\b|\bunaware of\b.{0,30}\brequest\b|\bonly agrees? to meet\b|\bviewpoint\b|(瓦解|消滅|摧毀)哈瑪斯/i.test(t)
    || /(停火|休兵)[^，,。]{0,8}前[^，,。]{0,8}攻擊/.test(t))) return [];
  // 12/24：「從美商務部長證詞說明台灣應做好出口管制的迫切性」是評論，不是新的管制
  if (type === 'SANCTION' && /應做好|迫切性/.test(t)) return [];
  // 12/24 晚：指控對方違反停火、停火前擊退攻勢是衝突；帕希尼揚為峰會辯護、巴基斯坦調停內幕曝光是發言與回顧
  if (type === 'DEESC' && (/\b(claims?|accus\w*)\b.{0,30}\bviolat\w*.{0,30}\b(cease-?fire|truce)\b|\b(cease-?fire|truce)\b.{0,10}\bfaces\b.{0,20}\bviolations\b|\brepels?\b.{0,60}\bbefore\b.{0,30}\b(cease-?fire|truce)\b|\bdefends?\b.{0,30}\bsummit\b|\bmediation role\b.{0,40}\brevealed\b/i.test(t)
    || /控[^，,。]{0,10}違反[^，,。]{0,8}(停火|協議)/.test(t))) return [];
  // 12/24 晚：外長在安理會緊急會議發言的影片不是外交撤離或召回
  if (type === 'DIPLO' && /\baddress(es|ed)?\b.{0,30}\b(emergency )?(session|meeting)\b/i.test(t)) return [];
  // 12/24 晚：「普丁承認烏克蘭分離地區後俄羅斯面臨新制裁」是 2022-02 舊稿重新標日期
  if (type === 'SANCTION' && /\brecogni[sz]es?\b.{0,20}\bbreakaway\b/i.test(t)) return [];
  // 12/25：「北京因日菲會談在台灣以東展開海上行動」是升溫，會談只是起因；停火遭違反、克宮拒絕延長都不是新的降溫
  if (type === 'DEESC' && (/\b(launch|start|begin|stage|conduct|hold)\w*\b.{0,20}\b(maritime|naval|military|air)\b.{0,15}\b(operations?|drills?|exercises?|patrols?)\b.{0,40}\b(over|after|in response to|amid|following)\b.{0,40}\b(talks|summit|meeting|call)\b/i.test(t)
    || (/\b(Russia|Ukraine)\b.{0,4}\b(violates|breaks|breaches)\b.{0,50}\b(cease-?fire|truce)\b|\b(cease-?fire|truce)\b.{0,6}\b(Russia|Ukraine) (violates|breaks|breaches)\b/i.test(t) && !/\b(calm|hold(s|ing)?|observed)\b/i.test(t))
    || /指[^，,。]{0,14}違反[^，,。]{0,8}(停火|協議)/.test(t)
    || /\bdismiss\w*\b.{0,20}\bcalls? to extend\b|\b(cease-?fire|truce)\b.{0,6}\bunder strain\b/i.test(t))) return [];
  // 12/25：「札哈洛娃：新制裁顯示歐盟沒有準備好和平解決」是對既有制裁的表態
  if (type === 'SANCTION' && /^(Zakharova|Peskov|Lavrov|札哈洛娃|扎哈羅娃|佩斯科夫|拉夫羅夫)\s*[:：]/i.test(t)) return [];
  // 12/25 晚：馬漢航空普吉島／曼谷班機取消是泰國民航局以手冊不合規為由不發許可；歐盟旅客補償說明、俄捷航權糾紛，都不是因戰事停飛（標題寫到領空、飛彈、攻擊仍算）
  if (type === 'FLIGHTS' && /\bMahan Air\b|馬漢航空|\bPhuket\b|普吉|\bcompensation\b|\broute (row|dispute)\b/i.test(t) && !/airspace|missile|attack|strikes?\b|\bwar\b|security|領空|飛彈|攻擊|空襲|戰/i.test(t)) return [];
  // 12/25 晚：「新制裁前夕美伊仍互嗆」「美國準備公布新制裁」「歐盟準備好實施新制裁」都還沒有實施；「斯克里帕爾案新制裁傷害關係」是 2018 年舊稿
  if (type === 'SANCTION' && /\bahead of (new |fresh )?sanctions\b|\bmoves to unveil\b|\bready to impose\b|\bSkripal\b/i.test(t)) return [];
  // 12/25 晚：「Adnoc 想用較舊的 LNG 船跑荷莫茲，戰爭風險讓運費居高」是租船需求，不是保險上調或停航
  if (type === 'SHIP' && /\bwants\b.{0,30}\b(carriers|tankers|vessels|ships)\b/i.test(t)) return [];
  // 12/25 晚：川普平安夜陪孩童「通話」空檔威脅伊朗，通話對象不是伊朗；克宮預期或談論未來會談是發言；
  // 停火遭違反、停火破功、停火前猛攻、停火期間攻擊致死是衝突，不是降溫（標題同時寫到大致平靜、維持的仍算）
  if (type === 'DEESC' && (/通話空檔|[聖耶]誕老人/.test(t)
    || /\b(Kremlin|Peskov)\b.{0,6}\b(expects?\b.{0,50}\btalks\b.{0,40}\bafter (the )?(holidays|new year)|talks about\b.{0,50}\btalks)\b|(俄羅斯|俄方|克宮|克里姆林宮)\s*望[^，,。]{0,24}(會談|談判)/i.test(t)
    || (/\bviolated\b.{0,50}\b(cease-?fire|truce)\b|\b(cease-?fire|truce)\b.{0,4}\bfrays?\b|控[^，,。]{0,10}違規停火|停火[^，,。]{0,6}破功/i.test(t) && !/\b(calm|hold(s|ing)?|observed)\b|大致/i.test(t))
    || /\b(blitz|assault)\b.{0,40}\bbefore\b.{0,20}\b(cease-?fire|truce)\b|\b(attacks?|strikes?|drones?)\b.{0,12}\bkills?\b.{0,60}\b(amid|as)\b.{0,50}\b(cease-?fire|truce)\b/i.test(t))) return [];
  // 12/26：「斷交轉投中國失望，宏都拉斯完成與台灣復交評估」是評估恢復邦交，方向相反，不是新的斷交
  if (type === 'DIPLO' && /斷交/.test(t) && /復交|恢復邦交/.test(t)) return [];
  // 12/26：「airBaltic 冬季停飛部分航線」「俄航 2027 年取消航線」是航空公司班表調整，不是船舶繞道停航
  if (type === 'SHIP' && /\b(airBaltic|Aeroflot|airlines?|airways|flights?)\b/i.test(t) && /\b(season|winter|summer)\b|\bin 20\d\d\b/i.test(t) && !/\b(ships?|vessels?|tankers?|shipping)\b|airspace|missile|attack|\bwar\b/i.test(t)) return [];
  // 12/26：耶誕停火到期、停火一結束就開打、停火期間攻擊致死、互控違約，都不是降溫（標題同時寫到大致維持的仍算）
  if (type === 'DEESC' && !/\b(calm|hold(s|ing)?|observed)\b|大致/i.test(t) && (/\b(cease-?fire|truce)\b.{0,40}\b(expires?|expired|ends|ended|comes to (an )?end|nears end)\b|\bending\b.{0,20}\b(cease-?fire|truce)\b|\bkilled\b.{0,40}\battacks?\b.{0,40}\bduring\b.{0,20}\b(cease-?fire|truce)\b|\btrade blame\b.{0,50}\bviolat\w*/i.test(t)
    || /停火[^，,。]{0,8}(結束|落幕|到期|截止)|停火期間[^。]{0,20}(遭襲|遇襲|死亡)|停火生效仍遭|停火[^，,。]{0,8}互控違[規約]/.test(t))) return [];
  // 12/27：「停火後雙方互相攻擊」「停火結束，俄軍猛轟能源設施」是升溫；「停火期間民眾過耶誕」是花絮，都不是降溫
  if (type === 'DEESC' && /\b(attacks?|strikes?|pounds?|pounded|hits?|struck|bomb\w*)\b.{0,50}\b(post-(cease-?fire|truce)|(on|at|upon) (the )?(cease-?fire|truce)(['’]s)? (end|expiry|expiration))\b|\bcelebrat\w* Christmas\b.{0,40}\bduring\b/i.test(t)) return [];
  // 12/27：「以色列國家安全會議將開緊急會議」是該國的國安會，不是聯合國安理會
  if (type === 'DIPLO' && /National Security Council/i.test(t) && !/United Nations|\bUN\b|U\.N\.|ambassador|embassy|diplomat|\bties\b|relations/i.test(t)) return [];
  // 12/27：「俄方要求先保證不再攻擊，IAEA 人員才重返伊朗」是俄方說法，IAEA 沒有新行動
  if (type === 'UN' && /\bdemand\w* guarantees?\b.{0,60}\bIAEA\b/i.test(t)) return [];
  // 12/27：「撤僑班機臨時取消」是反向新聞，不是新的撤僑
  if (type === 'EVAC' && /撤僑(班機|專機|航班)[^，,。]{0,6}取消/.test(t)) return [];
  // 12/27：真主黨支持者靜坐、封路使貝魯特機場停航，是示威造成，不是空襲或領空關閉
  if (type === 'FLIGHTS' && /\bprotest(s|ers?)?\b|\bsit-in\b|\broadblocks?\b|\bblockad\w* roads?\b|示威|靜坐|封路/i.test(t) && !/\b(air ?strikes?|strikes? (on|near)|missiles?|drones?|airspace)\b|空襲|飛彈|無人機|領空/i.test(t)) return [];
  // 12/27：「新制裁生效前俄國 LNG 船趕往歐盟」「英國新制裁名單中唯一的非洲公司」是既有制裁的後續，不是新制裁
  if (type === 'SANCTION' && /\bbefore new sanctions take effect\b|\bthe only\b.{0,30}\bin\b.{0,20}\bnew\b.{0,12}\bsanctions\b/i.test(t)) return [];
  // 12/26 晚：停火一結束就恢復攻擊、首輪停火結束或屆滿，不是降溫（標題寫到攻擊停止的仍算）
  if (type === 'DEESC' && !/\b(halt\w*|stop\w*|paus\w*|eas(e|es|ed|ing)|calm|hold(s|ing)?|observed)\b|大致/i.test(t) && (/\b(strikes?|struck|attacks?|attacked|fires?|fired|targets?|targeted|launch(es|ed)?)\b.{0,80}\b(after|following)\b.{0,30}\b(cease-?fire|truce)\b(?!.{0,12}\b(begins?|began|starts?|started|takes? effect|deal|agreement|talks)\b)/i.test(t)
    || /\bafter\b.{0,20}\b(cease-?fire|truce)\b,.{0,20}\b(struck|strikes?|attack(s|ed)?|hits?)\b|\bdeadly end to\b.{0,20}\b(cease-?fire|truce)\b/i.test(t)
    || /結束(?!戰|衝突)[^，,。戰]{0,8}停火(?!談判|會談|協商)|(停火|休兵)[^，,。]{0,8}屆滿|休兵結束|停火願望落空/.test(t))) return [];
  // 12/26 晚：「針對日菲單方面宣布啟動劃界談判…」是中方的抗議，談判雙方是日菲，不是台海或南海降溫
  if (type === 'DEESC' && /^\s*In response to\b.{0,80}\bunilaterally\b/i.test(t)) return [];
  // 12/26 晚：「土耳其因美國制裁暫停部分伊朗航空公司航班」是制裁造成，不是戰事停飛或領空關閉
  if (type === 'FLIGHTS' && /\bflights\b.{0,40}\bairlines?\b.{0,20}\b(amid|due to|over|under|because of)\b.{0,12}\bsanctions\b/i.test(t) && !/airspace|missile|attack|\bwar\b/i.test(t)) return [];
  // 12/26 晚：「俄方稱 IAEA 人員重返伊朗須有美以保證」是俄方說法，IAEA 沒有新行動
  if (type === 'UN' && /\bsays\b.{0,40}\breturn\b.{0,30}\brequires?\b/i.test(t)) return [];
  // 12/26 晚：New Age BD 的俄中否決荷莫茲決議（2026-04-07）與 News On AIR 的巴林提案（2026-03-24）是舊稿重新標日期，只排除完全相同的標題
  if (type === 'UN' && /^\s*(Russia, China veto UN resolution on reopening Strait of Hormuz|Bahrain proposes UN resolution to protect commercial shipping in Strait of Hormuz)\s*$/i.test(t)) return [];
  // 12/27 晚：「帛琉總統拒斷交台灣」是反向新聞，「斷交台灣後悔了」是對 2023 年宏都拉斯斷交的評論，都不是新的外交變化
  if (type === 'DIPLO' && (/(拒|拒絕|不會|不願|無意)(與|和|跟)?(台灣|臺灣)?斷交/.test(t) || /斷交[^，,。]{0,6}後悔/.test(t)) && !/宣布[^，,。]{0,8}斷交|召回大使|驅逐/.test(t)) return [];
  // 12/27 晚：伊朗原子能首長談查核條件是伊方說法，IAEA 沒有新的報告、表決或查核行動
  if (type === 'UN' && (/^Iran\b.{0,40}\bsets? (conditions|terms)\b.{0,12}\bIAEA\b/i.test(t) || /^Eslami\s*:/i.test(t) || /:\s*Iran(['’]s)? nuclear chief\s*$/i.test(t) || /^Iran(['’]s)? nuclear chief says\b/i.test(t))) return [];
  // 12/27 晚：停火過後恢復攻擊是反向新聞；「史塔布：不與普丁直接談，戰爭無法結束」是發言；埃及與沙烏地外長互通電話，當事的美伊沒有參與；油價行情稿的「期待升高」不是會談
  if (type === 'DEESC' && (/停火[^，,。]{0,8}後[^。]{0,8}恢復[^，,。]{0,10}(襲擊|攻擊|空襲|轟炸)/.test(t) || /\bresum(es|ed|ing)\b.{0,20}\b(killing|attacks?|strikes?|bombing|bombardment)\b.{0,25}\bafter\b.{0,20}\b(cease-?fire|truce)\b/i.test(t)
    || /\bcannot end without\b.{0,25}\btalks\b/i.test(t) || /^Egypt(ian)?\b.{0,20}\b(FMs?|foreign ministers?)\b.{0,12}\b(discuss|backs?)\b/i.test(t) || /^Hopes rise for\b.{0,60}\boil prices\b/i.test(t))) return [];
  // 12/27 晚：真主黨支持者封鎖機場道路造成停飛是示威，不是戰事停飛
  if (type === 'FLIGHTS' && /(支持者|示威者|抗議者|民眾)[^，,。]{0,6}(封鎖|堵塞|包圍)[^，,。]{0,8}機場/.test(t) && !/空襲|飛彈|無人機/.test(t)) return [];
  // 12/28：伊朗沒有回應、不予理會美方的會談提議是反向新聞；油價行情稿不是會談；「川普談節日停火」只是對既有停火的發言
  if (type === 'DEESC' && (/\b(left (it )?unanswered|(gone|went|goes) unanswered|ignor(es|ed|ing) (it|the (letter|offer|request))|Iran remains silent)\b/i.test(t) || /^Oil (falls|drops|slips|slides|rises|climbs)\b/i.test(t) || /^Trump on\b.{0,40}\b(cease-?fire|truce)\s*$/i.test(t))) return [];
  // 12/28：伊朗質疑或要求先談妥 IAEA 查核方式，是伊方說法，IAEA 沒有新的動作
  if (type === 'UN' && (/^Iran\b.{0,90}\bchallenges IAEA\b/i.test(t) || /^Iran requires\b.{0,30}\bprotocols?\b.{0,20}\bIAEA\b/i.test(t))) return [];
  // 12/28：「從荷莫茲海峽看台海危機」是專欄評論，不是新的保費上調或停航
  if (type === 'SHIP' && /從[^，,。！]{2,10}看(台|臺)海/.test(t)) return [];
  // 12/28：親伊朗團體要居民遠離美國使館是武裝團體的威脅，不是政府撤僑或旅遊警示
  if (type === 'EVAC' && /\bpro-Iran(ian)? (group|militia|faction)\b.{0,20}\bcalls on residents\b/i.test(t)) return [];
  // 12/28：真主黨支持者封鎖道路造成貝魯特機場停飛（英文標題），是示威，不是戰事停飛
  if (type === 'FLIGHTS' && /\b(supporters|protesters|demonstrators)\b.{0,12}\b(block(ade|ed|s)?|blockaded|blockades)\b.{0,20}\b(roads?|airport)\b/i.test(t) && !/\b(air ?strikes?|missiles?|drones?)\b/i.test(t)) return [];
  // 12/28：New Age BD 的「英法德因飛彈援俄制裁伊朗」是 2024-09 舊稿重新標日期，只排除完全相同的標題
  if (type === 'SANCTION' && /^\s*Germany, UK,? France slap sanctions on Iran over missiles for Russia\s*$/i.test(t)) return [];
  // 12/28 晚：「伊朗核能首長：IAEA 沒有查核受損設施的規範」是伊方說法，IAEA 沒有新的動作
  if (type === 'UN' && /^Iran(ian|['’]s)?\b.{0,25}\b(chief|official|minister|spokes\w+)\s*:/i.test(t)) return [];
  // 12/28 晚：「斷交台灣反損白蝦，謝金河揭鞏固邦交關鍵」是評論，沒有國家新斷交
  if (type === 'DIPLO' && /斷交(台灣|臺灣)?反(損|而)|鞏固邦交關鍵/.test(t)) return [];
  // 12/28 晚：「川普拒簽出口管制法，對台灣供應鏈的影響」管制對象是中國，不是針對台海的新制裁
  if (type === 'SANCTION' && /拒簽出口管制法/.test(t)) return [];
  // 12/28 晚：伊朗駁斥、譴責、不理會美方會談提議是反向新聞；油價行情稿不是會談
  if (type === 'DEESC' && (/\bIran(ian)?\b.{0,12}\b(dismiss(es|ed)?|denounc(es|ed)|ignored)\b/i.test(t) || /^Iran\b.{0,40}\btalks\b.{0,12}\bmeaningless\b/i.test(t) || /^Iran\s*:.{0,40}\bcover up\b/i.test(t)
    || /^(Oil prices?|Oil buyers|Brent)\b.{0,90}\b(hopes?|push(es)?|prospects?|loom|weigh)\b/i.test(t))) return [];
  // 12/28 晚：俄方表明不同意永久停火、停火 48 小時仍發射大量飛彈是反向新聞；斯洛伐克總理會普丁談能源，烏克蘭沒有參與
  if (type === 'DEESC' && (/不(會)?同意[^，,。]{0,6}停火/.test(t) || /^Despite\b.{0,30}\b(cease-?fire|truce)\b.{0,20}\blaunched\b/i.test(t) || /\bFico\b.{0,8}\bPutin\b|\bPutin\b.{0,8}\bFico\b/i.test(t))) return [];
  // 12/29：美軍空襲古巴後「古巴與美國斷交」「俄中要求安理會緊急開會」是古巴事件，不是台海、烏俄或美伊的外交變化（標題另寫到與台灣斷交或烏克蘭才算）
  if (type === 'DIPLO' && !/(與|和|同|跟)(台灣|臺灣|我國?)斷交|(cut|sever|break|end)\w* (diplomatic )?(ties|relations) with Taiwan|Ukrain|Kyiv|烏克蘭|基輔/i.test(t)
    && (/\bCuba\b|\bHavana\b|古巴/i.test(t) || (/Security Council|安理會/i.test(t) && /Russia\b.{0,8}\bChina|China\b.{0,8}\bRussia|[俄中]{2}/i.test(t)))) return [];
  // 12/29：伊朗稱會談提議是心理戰、宣傳、沒有意義，或「尚未回覆」是反向新聞；油價解讀不是會談
  if (type === 'DEESC' && (/^Iran\b.{0,80}\b(psychological warfare|propaganda)\b/i.test(t) || /^Iran\b.{0,40}\btalks\b.{0,25}\bmeaningless\b/i.test(t) || /\bTehran yet to answer\b/i.test(t) || /\bshapes oil prices\b/i.test(t))) return [];
  // 12/29：「停火期間俄國仍會續戰」「俄方想再大規模攻擊」「利用停火強制帶走居民」是反向新聞；「基輔合法性是簽和約的關切」是發言；斯洛伐克總理會普丁，烏克蘭沒有參與
  if (type === 'DEESC' && (/\bwill continue (the )?war\b/i.test(t) || /\bwants to carry out another\b.{0,12}\battack/i.test(t) || /\buses\b.{0,14}\b(cease-?fire|truce) to\b/i.test(t) || /合法性.{0,8}和約/.test(t)
    || /\b(Fico|Slovak (prime minister|PM))\b.{0,40}\bPutin\b|斯洛伐克總理[^，,。]{0,10}(普丁|普京)/i.test(t))) return [];
  // 12/29：New Age BD「US unveils sweeping sanctions on Russia」12/26、12/28 以不同網址重複出現，是舊稿重新標日期，只排除完全相同的標題
  if (type === 'SANCTION' && /^\s*US unveils sweeping sanctions on Russia\s*$/i.test(t)) return [];
  // 12/29 晚：川普訊息被伊朗「已讀不回」、伊朗開出會談條件是反向新聞；油價行情、目標解析與第三國領袖附和「應與普丁會談」都不是新的會談；New Age BD「澤倫斯基贊成俄國出席第二次峰會」是 2024 年舊稿重新標日期，只排除完全相同的標題
  if (type === 'DEESC' && (/\bmessage on read\b/i.test(t) || /^Iran conditions talks\b/i.test(t) || /^Crude (oil )?(prices?|futures)\b/i.test(t) || /^\w+ US goals behind\b/i.test(t) || /\bbacks\b.{0,40}\bcall for talks\b/i.test(t)
    || /^\s*Zelensky for Russia attending second Ukraine summit\s*$/i.test(t))) return [];
  // 12/29 晚：「川普任內恐不再核准對台軍售」是學者推測，沒有軍售或法案的新動作
  if (type === 'ARMS' && /恐不(會)?再[^，,。]{0,4}(核准|批准|同意)/.test(t)) return [];
  // 12/29 晚：「美古斷交」是美國與古巴斷交，台灣只出現在報名「台灣時報」
  if (type === 'DIPLO' && /美古斷交/.test(t) && !/(與|和|同|跟)(台灣|臺灣|我國?)斷交/.test(t)) return [];
  // 12/29 晚：「切勿輕忽…法案對台灣供應鏈的影響」是評論；台灣 10 家企業入列是 12/18 公布的舊名單；中國管制微型渦輪引擎出口不是對俄烏的制裁
  if (type === 'SANCTION' && (/切勿輕忽/.test(t) || /^美國晶片出口管制黑名單\s*台灣10家企業/.test(t) || (/^China\b.{0,12}\bexport controls?\b/i.test(t) && !/Taiwan/i.test(t)))) return [];
  // 12/29 晚：「川普不會否決對中晶片禁令」是美國管制中國，不是中國對台制裁
  if (type === 'CNTW' && /\bwon['’]t veto\b.{0,20}\bchip (ban|bill)\b/i.test(t)) return [];
  // 12/30：范斯會晤以色列安全首長談伊朗，背景是川普考慮重啟戰爭；「川普宣稱伊朗想談」是單方說法，都不是美伊之間的降溫
  if (type === 'DEESC' && ((/Iran/i.test(t) && /\b(Vance|Rubio|Witkoff|Hegseth|Bessent|Trump)\b.{0,30}\b(meets?|talks with)\s+(top |senior )?Israeli\b/i.test(t) && !/ceasefire|truce/i.test(t)) || /^Trump claims Iran (seeks|wants) talks\b/i.test(t))) return [];
  // 12/30：歐盟「警告將有新制裁」還沒有制裁；加里寧格勒機場停飛是波音 737 降落時起落架受損，不是軍事因素
  if (type === 'SANCTION' && /\bwarn(s|ed)\b.{0,20}\bof (new|more|further|additional) sanctions\b/i.test(t)) return [];
  if (type === 'FLIGHTS' && /\bafter (an )?aircraft incident\b|\blanding gear\b|起落架/i.test(t)) return [];
  // 12/30 晚：范斯在辛辛那提會晤以色列國安顧問商討伊朗戰事、「美方等伊朗答覆」、美古會談提到伊朗武器，都不是美伊降溫
  if (type === 'DEESC' && (/\bVice President\b.{0,20}\bmeets? (with )?Israeli\b|\bUS,? (and )?Israel hold\b.{0,20}\btalks\b|\bIran war talks in Cincinnati\b|\bas U\.?S\.? awaits answer on talks\b|\bShield of the Americas\b/i.test(t)
    || /范斯[^，,。]{0,4}會晤以色列/.test(t) || (/美古會談/.test(t) && /伊朗/.test(t)))) return [];
  // 12/30 晚：普丁反對歐洲加入和談、歐洲爭不到席位、俄軍空襲讓停火蒙上陰影，是反向新聞；國台辦拿日菲劃界「談判」當執法理由，不是兩岸降溫
  if (type === 'DEESC' && (/\bopposes\b.{0,60}\bjoining\b.{0,20}\bpeace talks\b|\bstruggles to secure (a )?place at talks\b|\bstrikes raise fears over\b.{0,20}\bceasefire\b|\bceasefire approaches\b.{0,40}\battack\b/i.test(t) || /談判當理由/.test(t))) return [];
  // 12/30 晚：「1979 斷交危機再現」是專家示警；歐洲航空停飛古巴與歐洲領空無關；只有分類名稱的「sanctions against Russia」不是新聞標題
  if (type === 'DIPLO' && /斷交危機[」』"]?再現/.test(t)) return [];
  if (type === 'FLIGHTS' && /停飛[^，,。]{0,4}古巴/.test(t)) return [];
  if (type === 'SANCTION' && /^\s*sanctions against Russia\s*$/i.test(t)) return [];
  // 12/31：川普召開內閣會議商討是否重啟對伊朗空襲、評論美巴關係時提到美方想直接談判，都不是美伊降溫；俄方反對波蘭與歐盟參與和談、停火前俄軍打斷供電、普丁一邊通話一邊轟炸，是反向新聞
  if (type === 'DEESC' && /\bconvenes Iran talks\b|\bmeeting to (weigh|discuss|consider)\b.{0,30}\bstrikes?\b|\bUS-Pakistan ties\b|\bopposes\b.{0,60}\brole in\b.{0,20}\btalks\b|\bknocks out power\b|\bwhile bombarding\b/i.test(t)) return [];
  // 12/31：美國「施壓」土耳其停飛伊朗航班還沒有停飛；油輪在歐盟制裁生效前聚集不是新制裁；中國讓台灣 ECFA 早收商品續享零關稅是維持優惠，不是懲戒
  if (type === 'FLIGHTS' && /\bpress(es|ed|ing)\b.{0,30}\bto (halt|suspend|stop|cancel)\b/i.test(t)) return [];
  if (type === 'SANCTION' && /\bahead of (new |fresh )?(EU |US |UK )?sanctions\b/i.test(t)) return [];
  if (type === 'CNTW' && /續享零關稅/.test(t)) return [];
  // 12/31 晚：川普「權衡再次空襲伊朗」的國安會議不是降溫；習近平談與川普、普丁會面沒有提到停火或和談進展；停火前俄軍讓基輔陷入黑暗是反向新聞
  if (type === 'DEESC' && (/\bTrump\b.{0,15}\bweigh(s|ing|ed)?\b.{0,20}\bstrikes?\b|\bconvenes\b.{0,20}\bIran meeting\b|\bplunges\b.{0,40}\bdarkness\b/i.test(t) || (/^Xi says\b/i.test(t) && !/ceasefire|truce|peace talks/i.test(t)))) return [];
  // 12/31 晚：宏都拉斯前副外長評論 2023 年的舊斷交；中國對加拿大商品的關稅與台灣無關（「兩岸」只是報紙版名）；稀土評論；12/17 通過的歐盟第 22 輪制裁由律師事務所事後整理
  if (type === 'DIPLO' && /前(副)?外長[^，,。]{0,4}(砲轟|批評|痛批)[^，,。]{0,4}前政府/.test(t)) return [];
  if (type === 'CNTW' && /加拿大[^，,。]{0,16}關稅/.test(t) && !/台灣|臺灣|對台/.test(t)) return [];
  if (type === 'SANCTION' && /稀土牌有多大|^EU Adopts 22nd Package Against Russia & Parallel Sanctions\b/i.test(t)) return [];
  let hits = Object.entries(THEATERS).filter(([, re]) => re.test(t)).map(([theater]) => theater);
  // 「波蘭驅逐俄國外交官」屬北約東翼；沒提到烏克蘭就不算烏俄戰區。另外烏俄戰區一定要提到俄方（排除烏克蘭與其他國家之間的外交事件）
  // 「quantum computing」裡的 putin 不是普丁（2026-12-12 美國量子出口管制曾被算進烏俄制裁）
  if (!/Russia|Moscow|Kremlin|\bPutin|俄|普丁|克里姆林/i.test(t)) hits = hits.filter(h => h !== 'ukraine_front');
  if (type === 'ARMS' || type === 'CNTW') hits = hits.filter(h => h === 'taiwan_strait');
  // 聯合國類要提到烏克蘭相關議題才算烏俄戰區（「俄國否決西撒哈拉決議」是第三地議題，2026-11 曾讓烏俄多一項次要指標）
  if (type === 'UN' && !/Ukrain|Kyiv|Kiev|Zelensk|Zaporizh|ZNPP|Chornobyl|Chernobyl|烏克蘭|基輔|澤倫斯基|札波羅|扎波羅|車諾比/i.test(t)) hits = hits.filter(h => h !== 'ukraine_front');
  // 安理會討論烏克蘭的事件屬烏俄戰區，提案國是歐洲國家也不重複算進歐洲
  if (/Security Council|安理會/i.test(t) && hits.includes('ukraine_front')) hits = hits.filter(h => h !== 'europe_security');
  // 撤僑／旅遊警示：只算「目的地」所在的戰區（「伊朗對法、比、義發布旅遊警示」的發布方是伊朗，目的地是歐洲，不屬美伊戰區）
  if (type === 'EVAC') {
    // 「否認撤離」「沒有撤僑計畫」不是撤離
    if (/\bden(y|ies|ied)\b|no plans? to|not (planning|evacuat)|rule[sd]? out|否認|沒有.{0,4}計畫|不會撤|無意撤/i.test(t)) return [];
    const dest = t.match(/(?:travel advisory|do not travel|level 4)\s*(?:\w+\s){0,2}?(?:for|to|on|against|over)\s+([^,.;:|–—-]{2,80})|(?:leave|depart(?:ure)? from|evacuat\w* (?:\w+ ){0,4}from|out of)\s+([^,.;:|–—-]{2,60})/i);
    const where = dest ? (dest[1] || dest[2]).split(/\s(?:amid|after|as|due to|following|over|to level|because|despite|while)\b/i)[0] : null;
    if (where) hits = hits.filter(h => THEATERS[h].test(where));
  }
  if (type === 'DEESC') { if (NOT_DEESC.test(t) || CONFRONT_SUMMIT.test(t) || DEESC_NEG.test(t) || DEESC_NEG2.test(t) || DEESC_NEG3.test(t) || DEESC_NEG4.test(t)) return []; const tp = t.replace(REP_OFFICE, '').replace(/[台臺]灣有事/g, '').replace(AHEAD_CTX, ''); if (!RULES[RULES.length - 1][1].test(tp)) return []; hits = hits.filter(h => !(h === 'iran_gulf' && TRI_SUMMIT.test(t)) && (DEESC_PAIRS[h] || []).some(([x, y]) => x.test(tp) && y.test(tp)) && !(h === 'taiwan_strait' && TW_COERCION.test(t)) && !(h === 'iran_gulf' && IL_US_CONSULT.test(t)) && !(h === 'taiwan_strait' && !DEESC_PAIRS.taiwan_strait[0].every(x => x.test(tp)) && !RULES[RULES.length - 1][1].test(tp.replace(MULTI_SUMMIT, '')))); }
  // 12/24 晚：「歐盟與 E5 歡迎俄烏停火」是對俄烏停火的表態，不是俄方與北約／歐洲之間的降溫
  if (type === 'DEESC' && /\bwelcom\w*|歡迎/i.test(t) && /cease-?fire|truce|停火/i.test(t) && /Ukrain|烏/i.test(t)) hits = hits.filter(h => h !== 'europe_security');
  // 12/20 晚：「伊朗緊張、加薩解除武裝列入議程，埃森科特準備首次會晤川普」「哈克比談美以關係、伊朗」是美以磋商，伊朗只是議題；標題寫到美伊會談或停火才算
  if (type === 'DEESC' && /Eisenkot|Netanyahu|Huckabee|US-Israel ties|埃森科特|艾森科特|納坦雅胡|內塔尼亞胡|哈克比/i.test(t) && !/\b(US|U\.S\.|American?)\s?[-–—]\s?Iran|Iran(ian)?\s?[-–—]\s?(US|U\.S\.|America)|(talks|negotiat\w*|deal) with (Iran|Tehran)|ceasefire|truce|美伊|停火/i.test(t)) hits = hits.filter(h => h !== 'iran_gulf');
  // 12/23 晚：「川普與以色列新總理首次會談，聚焦伊朗、加薩」是美以盟友磋商，不是美伊或以巴之間的降溫；標題寫到停火、和平方案或人質才算
  if (type === 'DEESC' && US.test(t) && /Eisenkot|Netanyahu|Israel(i|['’]s) (new )?(PM|prime minister|leader)|Israeli PM|埃森科特|艾森科特|納坦雅胡|內塔尼亞胡|以色列新?總理/i.test(t) && !/\b(US|U\.S\.|American?)\s?[-–—]\s?Iran|(talks|negotiat\w*|deal) with (Iran|Tehran|Hamas|Hezbollah|Lebanon)|cease-?fire|truce|peace|hostage|美伊|停火|和平|人質/i.test(t)) hits = hits.filter(h => h !== 'iran_gulf' && h !== 'middle_east');
  // 「歐盟表決制裁伊朗」：制裁對象在其他戰區時，歐盟只是發動方，不算歐洲安全戰區（2026-12-09 晚）
  if (type === 'SANCTION' && hits.includes('europe_security') && hits.length > 1 && !/Russia|Moscow|Kremlin|Putin|Belarus|Lukashenk\w*|俄|白俄|普丁|盧卡申科/i.test(t)) hits = hits.filter(h => h !== 'europe_security');
  // 12/16：「以色列檢討 10/7 失誤、歐盟再制裁俄國、聯合國難選新秘書長」是多則拼接，制裁對象是俄國，不算中東／伊朗；「歐盟針對組織犯罪的新制裁機制」與戰事無關
  if (type === 'SANCTION' && /sanctions? (on|against) (Russia|Moscow|the Kremlin)\b/i.test(t) && !/sanctions? (on|against) (Iran|Israel|Syria|Hezbollah|Houthis?|Hamas|Tehran)\b/i.test(t)) hits = hits.filter(h => h !== 'middle_east' && h !== 'iran_gulf');
  if (type === 'SANCTION' && /organi[sz]ed crime|組織犯罪/i.test(t) && !/Russia|Moscow|Kremlin|俄/i.test(t)) return [];
  if (hits.includes('europe_security') && !/Ukrain|Kyiv|Kiev|烏克蘭|基輔/i.test(t)) hits = hits.filter(h => h !== 'ukraine_front');
  return hits.map(theater => ({ type, theater }));
}

const taipeiDate = iso => new Date(Date.parse(iso) + 8 * HOUR).toISOString().slice(0, 10);

// 同一天、同一戰區、同一類型併成一筆事件
function buildEvents(items, now = Date.now()) {
  const groups = new Map();
  items = firstDayOnly(items, taipeiDate);
  for (const it of items) {
    if (Date.parse(it.publishedAt) > now + 10 * 60_000) continue;
    if (ARCHIVE_PUBLISHERS.test(String(it.publisher || '').trim())) continue;
    for (const c of classify(it.title)) {
      const id = `${c.type}|${c.theater}|${taipeiDate(it.publishedAt)}`;
      const g = groups.get(id) || { id, type: c.type, theater: c.theater, date: taipeiDate(it.publishedAt), items: [] };
      if (!g.items.some(x => x.url === it.url)) g.items.push(it);
      groups.set(id, g);
    }
  }
  return [...groups.values()].map(g => {
    g.items.sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
    const publishers = independentPublishers(g.items);
    return { ...g, count: g.items.length, publishers, confirmed: publishers.length >= 2, firstSeen: g.items[0].publishedAt, items: g.items.slice(0, 6) };
  }).sort((a, b) => b.firstSeen.localeCompare(a.firstSeen));
}

// 每日報導量（type|theater → {日期: 篇數}），作為言論、制裁、停飛的基準
function dailyCounts(events) {
  const out = {};
  for (const e of events) (out[`${e.type}|${e.theater}`] ||= {})[e.date] = e.count;
  return out;
}
// 標題保留 7 天：最近 6 天的篇數用目前規則重算後直接覆蓋，規則修正後誤判會從基準中消失（原本取最大值，誤判會留 30 天）；更早的日子沿用舊值
function mergeDaily(prev = {}, fresh = {}, now = Date.now(), recountDays = 6) {
  const cutoff = taipeiDate(new Date(now - KEEP_DAYS * DAY).toISOString());
  const recount = taipeiDate(new Date(now - recountDays * DAY).toISOString());
  const out = {};
  for (const key of new Set([...Object.keys(prev), ...Object.keys(fresh)])) {
    const m = { ...(prev[key] || {}) };
    for (const d of Object.keys(m)) if (d > recount) delete m[d];
    for (const [d, n] of Object.entries(fresh[key] || {})) m[d] = d > recount ? n : Math.max(m[d] || 0, n);
    for (const d of Object.keys(m)) if (d < cutoff) delete m[d];
    out[key] = m;
  }
  return out;
}
function percentile(arr, p) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
}
// 最近 3 天的報導量 vs 過去 30 天各個 3 日區間的第 90 百分位；累積不到 10 天就不判定升級
function baselineCheck(daily, key, now = Date.now()) {
  const m = daily?.[key] || {}, firstDay = Object.keys(m).sort()[0];
  const days = firstDay ? Math.round((Date.parse(taipeiDate(new Date(now).toISOString())) - Date.parse(firstDay)) / DAY) + 1 : 0;
  const sum3 = endOffset => [0, 1, 2].reduce((a, k) => a + (m[taipeiDate(new Date(now - (endOffset + k) * DAY).toISOString())] || 0), 0);
  const recent = sum3(0);
  // 只用完全落在資料期間內的 3 日區間；開始收集前的日子不能當成 0 篇
  const windows = []; for (let off = 3; off <= 30 && off + 2 < days; off++) windows.push(sum3(off));
  const p90 = percentile(windows, 0.9);
  return { days, recent, p90, ready: days >= 10, above: days >= 10 && recent > Math.max(2, p90) };
}

function readCache(file = CACHE) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
let inFlight = null;
function refreshDiplomacy(opts = {}) { if (!inFlight) inFlight = collect(opts).finally(() => { inFlight = null; }); return inFlight; }
async function collect({ force = false, file = CACHE, fetchImpl = fetch, now = Date.now() } = {}) {
  const prev = readCache(file) || { items: [], daily: {} };
  if (!force && prev.lastAttempt && now - Date.parse(prev.lastAttempt) < 30 * 60_000) return prev;
  const errors = [], fresh = [], okQueries = [];
  for (const q of QUERIES) {
    try {
      const res = await fetchImpl(feedUrl(q), { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'Mozilla/5.0 WorldWarNews/2.0' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      fresh.push(...parseRss(await res.text()).filter(i => classify(i.title).length)); // 只保留有分類到的標題，檔案才不會變大
      okQueries.push(q);
    } catch (e) { errors.push(`${q.slice(0, 24)}…: ${e.message}`); }
  }
  // 原始標題只留 7 天（事件判定用），長期只留每日篇數
  for (const i of fresh) i.seenAt ||= new Date(now).toISOString(); // 本站第一次抓到這則的時間（mergeItems 保留舊的）
  const items = mergeItems(restoreFirstSeen([...(prev.items || []), ...fresh], prev.history), i => now - Date.parse(i.publishedAt) <= 7 * DAY);
  const events = buildEvents(items, now);
  const daily = mergeDaily(prev.daily, dailyCounts(events), now);
  // 確認過的事件另存 35 天，給網站時間軸用
  // 本站第一次收錄的時間（之後沿用）；舊紀錄沒有這欄就維持空白，不補猜
  const seenBefore = new Map((prev.history || []).map(h => [h.id, h.seenAt]));
  const compact = e => ({ id: e.id, type: e.type, theater: e.theater, date: e.date, firstSeen: e.firstSeen, publishers: e.publishers.length, title: e.items[0].title, url: e.items[0].url, publisher: e.items[0].publisher, seenAt: eventSeenAt(e, seenBefore, now) });
  const stillValid = e => classify(e.title).some(c => c.type === e.type && c.theater === e.theater);
  const keepEvents = [...new Map([...(prev.history || []).filter(stillValid), ...events.filter(e => e.confirmed).map(compact)]
    .filter(e => now - Date.parse(e.firstSeen) <= KEEP_DAYS * DAY).map(e => [e.id, e])).values()]
    .sort((a, b) => b.firstSeen.localeCompare(a.firstSeen)).slice(0, 400);
  const out = { lastAttempt: new Date(now).toISOString(), queryOk: markOk(prev.queryOk, okQueries, now), lastSuccess: errors.length * 2 <= QUERIES.length ? new Date(now).toISOString() : prev.lastSuccess || null,
    status: errors.length ? (errors.length < QUERIES.length ? 'DEGRADED' : 'OFFLINE') : 'ONLINE', errors, items, events, daily, history: keepEvents };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(out)); fs.renameSync(tmp, file);
  return out;
}

// 給預警看板：types 可為多種（例如 DIPLO＋RHETORIC 合成一個指標）
function assessDiplomacyRaw(cache, theater, types, now = Date.now()) {
  if (!cache?.lastSuccess || now - Date.parse(cache.lastSuccess) > 12 * HOUR || (cache.lastAttempt && Date.parse(cache.lastAttempt) - Date.parse(cache.lastSuccess) > 2 * HOUR)) return null;
  types = [].concat(types);
  const hits = [], notes = [];
  let checked = 0; // 基準已就緒或不需基準的類別數；全部都在累積基準時是無法判定
  for (const type of types) {
    const recent = (cache.events || []).filter(e => e.type === type && e.theater === theater && now - Date.parse(e.firstSeen) <= 72 * HOUR && Date.parse(e.firstSeen) <= now);
    // 規則收緊後，舊快取的事件用新規則重驗：仍符合的標題要有 2 家以上媒體
    const stillMatches = e => !e.items || independentPublishers(e.items.filter(it => classify(it.title).some(c => c.type === type && c.theater === theater))).length >= 2;
    const confirmed = recent.filter(e => e.confirmed && stillMatches(e));
    if (BASELINE_TYPES.has(type) && !NO_BASELINE.has(`${type}|${theater}`)) {
      const b = baselineCheck(cache.daily, `${type}|${theater}`, now);
      if (confirmed.length && b.above) hits.push({ type, e: confirmed[0], extra: `近 3 天 ${b.recent} 篇，高於過去 30 天常態（P90 ${b.p90}）` });
      else { if (b.ready) checked++; notes.push(b.ready ? `${LABELS[type]}近 3 天 ${b.recent} 篇，在常態範圍內（P90 ${b.p90}）` : `${LABELS[type]}基準累積中（${b.days}/10 天）`); }
    } else if (confirmed.length) hits.push({ type, e: confirmed[0] });
    else { checked++; notes.push(`近 72 小時沒有 2 家以上媒體確認的${LABELS[type]}${recent.length ? `（另有 ${recent.length} 則單一媒體報導待確認）` : ''}`); }
  }
  if (!hits.length) return { status: checked ? 'CLEAR' : 'UNKNOWN', observedAt: cache.lastSuccess, sources: [], summary: `${notes.join('；')}。` };
  const h = hits[0], uniq = h.e.items.filter((it, i, arr) => arr.findIndex(x => x.publisher === it.publisher) === i).slice(0, 3);
  return { status: 'TRIGGERED', observedAt: h.e.firstSeen,
    summary: `${h.e.date.slice(5).replace('-', '/')} ${h.e.publishers.length} 家媒體報導${LABELS[h.type]}：${uniq[0].title.slice(0, 90)}${h.extra ? `（${h.extra}）` : ''}`.slice(0, 300),
    sources: uniq.map(it => ({ url: it.url, publisher: it.publisher, sourceClass: 'INDEPENDENT_MEDIA', publishedAt: it.publishedAt })) };
}

// 部分查詢久未成功時，「沒有命中」改為無法判定
function assessDiplomacy(cache, theater, types, now = Date.now()) { return guardClear(assessDiplomacyRaw(cache, theater, types, now), cache, QUERIES, now); }

module.exports = { refreshDiplomacy, classify, buildEvents, dailyCounts, mergeDaily, baselineCheck, assessDiplomacy, readCache, CACHE, QUERIES, LABELS, THEATERS };
