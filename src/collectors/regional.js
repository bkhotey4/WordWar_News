// 新增戰區的軍事指標：朝鮮半島、南海、以巴／黎巴嫩／紅海。以 Google News 標題比對，
// 同一天同一類事件有 2 家以上不同媒體報導才算確認（72 小時內有效）；以色列空襲、對以色列火箭攻擊這類戰事中天天有的，
// 另外和過去 30 天的「3 日報導量」比較，超過第 90 百分位才算升級（累積 10 天後才判定）。
const fs = require('fs');
const { independentPublishers, mergeItems, eventSeenAt, restoreFirstSeen } = require('./publishers');
const { markOk, guardClear } = require('./query_health');
const path = require('path');
const { parseRss } = require('./pla_joint');
const { baselineCheck, mergeDaily } = require('./diplomacy');

const CACHE = path.join(__dirname, '../../research/source_cache/regional.json');
const HOUR = 3600_000, DAY = 24 * HOUR, KEEP_DAYS = 35;

const NK = /North Korea|N\.? Korea|DPRK|Pyongyang|Kim Jong|北韓|朝鮮|平壤|金正恩/i;
const PH_CN = /Philippin|Manila|菲律賓|菲國|菲方|馬尼拉/i;
const SCS_PLACE = /Second Thomas|Ayungin|Scarborough|Sabina|Spratly|Thitu|Pag-?asa|Sandy Cay|South China Sea|West Philippine Sea|仁愛礁|黃岩島|仙賓礁|南沙|中業島|南海|鐵線礁/i;
const CN = /China|Chinese|CCG|PLA\b|Beijing|中國|中方|中共|陸方|海警|解放軍|北京/i;
const ISRAEL = /Israel|IDF|以色列|以軍/i;
// 防空、魚雷、反艦、巡弋都不是彈道飛彈：除非同一標題也提到彈道或洲際（2026-11 防空飛彈與魚雷試射曾讓朝鮮亮第 2 級）
// 俄軍對烏克蘭發射北韓 KN-23 之類的新聞，不是北韓發射
const THIRD_PARTY = /Russia|Russian|Ukrain|Kyiv|Kharkiv|KN-23 (used|fired) by|俄羅斯|俄軍|烏克蘭|基輔/i;
// 協助伊朗發展發射系統是軍事合作、飛彈引擎測試不是發射（2026-11-25 曾讓朝鮮亮主要指標）
// 「北韓對射彈保持沉默」「美軍證實知悉 12/10 的發射」是隔日後續報導，不是新的發射（2026-12-11）
const NK_NOT_LAUNCH = /\bremains? silent\b|\bon (the )?day of (the )?(missile )?launch\w*|\b(ready|poised|set|prepar\w*) to launch\b|\bsilent on\b|\bkeeps? quiet\b|\bconfirms? awareness\b|help\w* (Iran|Syria|Hamas|Hezbollah)|(協助|幫助)(伊朗|敘利亞)|(ICBM|missile|rocket) engine|\btests? (\w+ ){0,3}engines?\b|(飛彈|導彈|火箭|洲際).{0,4}(引擎|發動機)|Hellfire|lookalike|\b(reveals?|unveils?)\b.{0,30}\b(aircraft|jets?|drones?)\b|^(?!.*(North Korea|N\. Korea|DPRK|Pyongyang|Kim)\S*\s+(fires?|hits?) back)(?=.*\b(fires?|hits?) back at\b)/i;
// 「IAEA 首長：北韓核武庫逼近 100 枚、隨時可能第七次核試」是官員評估，沒有新的核試或設施異常（2026-12-11 讓朝鮮半島升到第 3 級）；
// 標題若寫到衛星影像、坑道、施工等具體活動仍照算。北韓到 2017 年共核試 6 次，「第五次核試」這類標題是舊稿（2026-11-20 曾被算成新事件）
const NUKE_TALK = /nuclear tests? (is |remains? |seems? |looks? )?(possible|likely)\b|nuclear tests? (at )?any ?time|(arsenal|stockpile|warheads?)\b.{0,30}\b(nears?|nearing|approach\w*)\b|隨時(可能|可以|能).{0,10}核試|核(武庫|彈頭|武器).{0,12}(逼近|接近|將近)/i;
const NUKE_ACTIVITY = /satellite|imagery|\btunnels?\b|\bconstruct\w*|\bexcavat\w*|\bexpan(d|ds|ded|ding|sion)\b|\bdetect\w*|\bconducts?\b|\bconducted\b|衛星|坑道|施工|挖掘|擴建|偵測到/i;
const NUKE_OLD = /\b(first|second|third|fourth|fifth|sixth|[1-6](st|nd|rd|th))\b( and \w+)?( underground)? nuclear test|第\s*[一二三四五六1-6]\s*次(地下)?核(試|子試)/i;
const NON_BALLISTIC = /cruise|巡弋|巡航|air[- ]defen[cs]e|anti-?air|surface-to-air|anti-?ship|torpedo|防空|地對空|反艦|魚雷/i;
// 「承諾不攻擊」這類否定句是降溫新聞，不是攻擊事件（2026-11 曾撐住以巴紅海第 3 級）
const NEGATED = /不攻擊|不會攻擊|不再攻擊|不襲擊|承諾不|停止攻擊|暫停攻擊|won'?t (attack|target|strike)|will not (attack|target|strike)|not to (attack|target|strike)|\b(halt|stop|pause|suspend|end)\w* (\w+ )?(attacks?|strikes?)\b/i;
// 各類型：所屬戰區、比對規則、是否需要比較 30 日常態
const TYPES = [
  { type: 'DPRK_NUKE', theater: 'korea_peninsula', label: '北韓核試或核設施異常', baseline: false,
    test: t => NK.test(t) && !(NUKE_TALK.test(t) && !NUKE_ACTIVITY.test(t)) && !NUKE_OLD.test(t) && /nuclear test|Punggye|核試|核子試驗|豐溪里|enrichment facility|uranium enrichment|鈾濃縮/i.test(t) },
  { type: 'DPRK_MISSILE', theater: 'korea_peninsula', label: '北韓飛彈發射', baseline: false,
    test: t => NK.test(t) && !THIRD_PARTY.test(t) && !NK_NOT_LAUNCH.test(t) && !(NON_BALLISTIC.test(t) && !/ballistic|ICBM|彈道|洲際/i.test(t)) && /(fires?|fired|launch\w*|test\w*).{0,30}(ballistic|missile|ICBM|rocket)|(ballistic|missile|ICBM).{0,20}(launch|fired)|(發射|試射).{0,12}(彈道|飛彈|導彈|洲際|火箭)|(彈道|飛彈|導彈).{0,6}(發射|試射)/i.test(t) },
  { type: 'DMZ', theater: 'korea_peninsula', label: '非軍事區交火、越界或 GPS 干擾', baseline: false,
    test: t => (NK.test(t) || /DMZ|非軍事區|板門店|延坪島|NLL|北方界線/i.test(t)) && /(DMZ|非軍事區|border|邊界|界線|NLL|延坪).{0,30}(shots?|fire[sd]?|gunfire|cross\w*|incursion|交火|開火|鳴槍|越界|越過)|GPS (jamming|interference)|GPS.{0,4}干擾|warning shots|警告射擊/i.test(t) },
  { type: 'ALLIED_DRILL', theater: 'korea_peninsula', label: '美韓（日）大規模聯合演習', baseline: false,
    test: t => /Freedom Shield|Ulchi|Freedom Edge|Freedom Flag|自由之盾|乙支|自由之刃|(US|U\.S\.|美|美日韓|美韓).{0,12}(South Korea|Korea|韓).{0,20}(joint|combined|聯合).{0,10}(drills?|exercises?|演習|軍演)/i.test(t) },
  { type: 'SCS_BLOCK', theater: 'south_china_sea', label: '中方阻擋補給、封鎖或登臨', baseline: false,
    test: t => SCS_PLACE.test(t) && /(block\w*|blockade|board\w*|seiz\w*|阻擋|阻攔|封鎖|登臨|登船|扣押|攔截).{0,30}(resupply|supply|mission|vessel|boat|補給|運補|船)|(resupply|運補|補給).{0,20}(blocked|thwarted|disrupted|受阻|被阻)/i.test(t) },
  // 「美菲譴責中國水砲」「更多國家表達關切」是對前幾天舊事件的表態，不是新的一次衝突（2026-12-10：12/06 的水砲事件靠表態新聞在 12/09 又被算成新事件）
  { type: 'SCS_CLASH', theater: 'south_china_sea', label: '中菲海上衝突（水砲、衝撞、雷射）', baseline: false,
    test: t => CN.test(t) && (PH_CN.test(t) || SCS_PLACE.test(t)) && /water cannon|\brams?\b|\bramm(ed|ing)\b|collid\w*|collision|laser|sideswip\w*|dangerous maneuver|水砲|水炮|衝撞|撞擊|擦撞|雷射|激光|危險動作|危險機動/i.test(t) && !/condemn\w*|denounc\w*|(raise\w*|express\w*) (\w+ )?concern|譴責/i.test(t) },
  { type: 'SCS_DRILL', theater: 'south_china_sea', label: '南部戰區演習或美菲聯合巡航', baseline: false,
    test: t => SCS_PLACE.test(t) && /(Southern Theater|南部戰區|PLA Navy|解放軍).{0,20}(patrol|drill|exercise|戰備警巡|演習|巡航)|(US|U\.S\.|美|Japan|日本|Australia|澳).{0,20}(Philippin|菲).{0,30}(joint|maritime cooperative|聯合).{0,10}(patrol|sail|exercise|巡航|巡邏|演習)|Balikatan|肩並肩/i.test(t) },
  { type: 'TW_COASTGUARD', theater: 'taiwan_strait', label: '中國海警進入金門、馬祖限制水域或登檢台灣船隻', baseline: false,
    test: t => /海警|China Coast Guard|CCG/i.test(t) && /金門|馬祖|東沙|Kinmen|Matsu|Pratas|台灣漁船|臺灣漁船|Taiwanese (boat|vessel|fishing)/i.test(t) && /限制水域|禁止水域|執法巡查|巡查|登檢|登臨|扣押|驅離|闖入|侵入|進入|restricted waters|prohibited waters|board\w*|inspect\w*|seiz\w*|intru\w*|patrol/i.test(t) },
  { type: 'HOUTHI', theater: 'middle_east', label: '胡塞攻擊紅海／亞丁灣船隻', baseline: false,
    // 「胡塞指控沙烏地攻擊葉門船隻」是胡塞挨打；「胡塞取得可攻擊航運的陣地，聯軍警告」只是能力警告，都不是胡塞攻擊船隻（2026-11-20 曾讓中東亮主要指標）
    // 「胡塞攻擊利雅德＋荷莫茲海峽油輪事件推升油價」油輪事件不是胡塞所為；「胡塞揚言攻擊沙烏地港口，船舶面臨威脅」只是揚言（2026-11-20 晚間曾讓中東升到原始第 3 級）
    test: t => /Houthi|胡塞|葉門叛軍/i.test(t) && !/welcom\w*|condemn\w*|denounc\w*|歡迎|譴責/i.test(t) && !HOUTHI_NOT_ATTACK.test(t) && !HOUTHI_RETRO.test(t) && !HOUTHI_HORMUZ.test(t) && !HOUTHI_MARKET.test(t) && /(attack\w*|strik\w*|hit|target\w*|missile|drone|seiz\w*|攻擊|襲擊|擊中|飛彈|無人機|扣押|劫持).{0,40}(ship|vessel|tanker|carrier|merchant|商船|貨輪|油輪|船隻|船舶)|(ship|vessel|tanker|商船|貨輪|油輪).{0,30}(attacked|hit|struck|遇襲|被擊中)/i.test(t) },
  // UKMTO 官方資料自 2026-12-08 起抓不到（403），改以 2 家以上媒體確認的波灣船舶遇襲作為備援（只顯示、不計入等級，見 warning_board TRIAL_DISPLAY_ONLY）
  { type: 'GULF_SHIP', theater: 'iran_gulf', label: '波灣／荷莫茲／阿曼灣船舶遇襲', baseline: false,
    test: t => GULF_PLACE.test(t) && GULF_HIT.test(t) && !GULF_NOT_EVENT.test(t) },
  { type: 'IL_STRIKE', theater: 'middle_east', label: '以色列對黎巴嫩、敘利亞、伊拉克或葉門空襲', baseline: true,
    // 「聯合國報告指以色列在黎巴嫩犯戰爭罪」是回顧調查；「桑德斯呼籲停止對以軍援」是發言；「以色列警告若真主黨參戰將空襲」是附條件警告（2026-12-01～03 被算進以軍空襲）
    // 「以色列國會7日內表決組閣 葉門空襲釀5死 伊朗准女性考電單車駕照」是多則新聞拼成的標題，以色列只出現在國會組閣，空襲不是以軍所為（2026-12-07 被算進以軍空襲）
    test: t => ISRAEL.test(t) && !IL_NOT_STRIKE.test(t) && !IL_AFTERMATH.test(t) && !(/以色列(國會|議會)|Knesset|組閣/i.test(t) && !/以軍|以色列(軍方?|戰機|空軍)?(空襲|轟炸|打擊)|Israeli? (military |forces |army |jets? |warplanes? )?(air ?)?strikes?|\bIDF\b/i.test(t)) && !/rais\w* the risk|^(oil|crude|brent)( oil)?( prices?)? (rise|rises|rose|jump\w*|climb\w*|fall\w*|fell|slip\w*|drop\w*|surg\w*|gain\w*)\b|war crimes?|crimes against humanity|\bU\.?N\.? (report|investigation|inquiry)|calls? (for|to) end|warns?\b.{0,60}\bif\b|\breadies\b|moves? closer to (an? )?strike|condemn\w* (the )?(death|killing|assassination) of|戰爭罪|調查報告|呼籲停止|警告.{0,20}若/i.test(t) && !(/(down\w*|shot down)\W+(an |a )?Israeli drone|Israeli drone (down\w*|shot down)/i.test(t) && !/\bIsrael(i)?( military| forces| army| jets?| warplanes?)? (air ?)?(strikes?|bomb\w*)/i.test(t)) && /(air ?strikes?|strikes?|bomb\w*|空襲|轟炸|打擊|攻擊)/i.test(t) && /Lebanon|Beirut|Hezbollah|Syria|Damascus|Iraq|Yemen|Hodeidah|Sanaa|黎巴嫩|貝魯特|真主黨|敘利亞|大馬士革|伊拉克|葉門|荷台達|沙那/i.test(t) },
  // 「以色列無人機空襲加薩營區造成死亡，以方稱擊斃哈瑪斯指揮官」是以色列攻擊，不是對以色列的攻擊（2026-12-11）
  { type: 'LB_ROCKETS', theater: 'middle_east', label: '對以色列的火箭、飛彈或無人機攻擊', baseline: true,
    test: t => /Hezbollah|Hamas|Houthi|Iraqi militia|真主黨|哈瑪斯|胡塞|民兵/i.test(t) && /(rockets?|missiles?|drones?|火箭|飛彈|導彈|無人機).{0,30}(at|toward|into|on|launched|fired|攻擊|射向|襲擊)?.{0,20}(Israel|以色列)/i.test(t) && !/Israeli ((drone|missile|rocket) )?(strike|air ?strike)s? (on|kill)/i.test(t) && !/\b(complex|facilit(y|ies)|sites?|depots?|warehouses?|factor(y|ies))\b[^.]{0,10}\bIsrael(i)? (struck|hit|bombed|destroyed)\b/i.test(t) }
];
// ↓「荷莫茲零星攻擊與胡塞封鎖沙烏地船隻將持續到明年：Windward」是業者預測，不是新的攻擊（2026-12-10）
// 12/15 晚：「Fighter Jets vs Houthi Drones: Why…」是解說稿；「RAF Typhoon 攔截威脅英國航艦的胡塞無人機」是紀錄片才曝光的 2025 年舊事，且是防空攔截不是攻擊商船
const GULF_PLACE = /Hormuz|Gulf of Oman|Persian Gulf|Arabian Gulf|Basra|Fujairah|Khor Fakkan|Ras Tanura|荷莫茲|霍爾木茲|荷姆茲|阿曼灣|波斯灣|巴斯拉|富查伊拉/i;
const GULF_HIT = /\b(tanker|ship|vessel|merchant|cargo ship|freighter|bulk carrier)s?\b.{0,40}\b(attacked|hit|struck|exploded|explosion|ablaze|on fire|seized|boarded|hijacked)\b|\b(attack\w*|strikes?|struck|hits?|seiz\w*|hijack\w*|explosions?)\b.{0,30}\b(tanker|ship|vessel|merchant|freighter)s?\b|(油輪|商船|貨輪|船隻|貨船).{0,12}(遇襲|被擊中|中彈|爆炸|起火|被扣押|遭扣押|遭劫持)|(攻擊|襲擊|擊中|扣押|劫持).{0,10}(油輪|商船|貨輪|船隻|貨船)/i;
// 威脅、揚言、保費與油價、航運量下滑、回顧都不是新的遇襲事件
const GULF_NOT_EVENT = /\bBrent\b|\bWTI\b|\bETFs?\b|原油|盤後|\bthreat\w*|\bwarns?\b|\bvows?\b|\bcould\b|\bmay\b|\binsurance\b|\bpremiums?\b|\boil prices?\b|\bprices?\b|\brates\b|\btraffic\b|\btransits?\b|\bdrills?\b|\bexercises?\b|\bsince\b|\bthis year\b|\bnext year\b|\bpersist\b|\boutlook\b|\bforecast\w*|\bexpected to\b|揚言|威脅|恫嚇|保費|油價|運價|航運量|演習|今年以來/i;
// 12/16：「沙烏地攔截胡塞飛彈，油輪回報在荷莫茲海峽遇襲」胡塞飛彈是射向沙烏地，油輪事件在荷莫茲不是紅海／亞丁灣
const HOUTHI_HORMUZ = /^(?!.*Houthis?[^,.:;]{0,15}(attack|strike|hit|target)\w*[^,.:;]{0,20}(tanker|ship|vessel)).*\b(tanker|ship|vessel)s? reports?\b[^.]{0,30}\bHormuz\b/i;
// 12/23：「Oil ETF Rallies as Houthi Strikes…」「Brent Crude Tops $93 on Houthi Strike Claims…」「胡塞…美國石油基金ETF大漲」是油價行情稿，引用既有消息解釋漲勢，不是新的攻擊報導（BigGo 兩版加 Investorideas 讓中東在 12/22 18:15 升到原始第 2 級）
const HOUTHI_MARKET = /\bETFs?\b|\b(Brent|WTI)\b[^,.;:]{0,15}\b(tops?|hits?|rall\w*|jumps?|climbs?|surg\w*|nears?)\b|ETF|盤後|股市/i; // 「Oil Prices Rebound After Houthis Say They Attacked…」直接報導胡塞宣稱，仍算
const HOUTHI_RETRO = /:\s*Why\b|^Why\b|documentar\w*|紀錄片|^(?!.*(tanker|merchant|cargo|commercial|商船|油輪|貨輪)).*\b(RAF|Royal Air Force|Typhoons?)\b[^.]{0,40}\b(intercept\w*|shoots? down|shot down|downs?)\b[^.]{0,30}\bdrones?\b/i;
const HOUTHI_NOT_ATTACK = /\bto persist\b|^(?!.*Houthis?[^,.:;]{0,15}(attack|strike|hit|target|seiz|hijack|captur)\w*[^,.:;]{0,20}(tanker|merchant|cargo|commercial|ship|vessel)).*((coast ?guard|government forces|Yemeni (army|forces|navy))[\w' -]{0,15}(seiz\w*|intercept\w*|captur\w*)|(Iranian|weapons?|arms)[\w ]{0,15}(ship|vessel)s? (seiz\w*|intercept\w*|captur\w*)|(seiz\w*|seizure|captur\w*|intercept\w*) of [\w ]{0,20}(ship|vessel)|(ship|vessel) seizure|(attack|strike|hit)\w* (on )?(the )?(coast ?guard|headquarters|Aden(?![\w-])))|Houthis?( media| officials?| rebels)? (accus\w*|blam\w*)|(Saudi|coalition|Israeli|US|U\.S\.|American)[\w' -]{0,20}(air ?)?strikes? (target\w*|hit|kill\w*|on)\b|(positions?|ability|capabilit\w*|capacity|poised|ready|prepar\w*|threat\w*) to (target|attack|strike|hit)|胡塞[^，,]{0,6}(指控|控訴|指責)|Hormuz[\w' -]{0,12}(tanker|ship|vessel|shipping)s? (incidents?|tensions?)|揚言[^，, ]{0,4}(攻擊|襲擊|打擊)(?!.*(擊中|遇襲|中彈))|^(?!.*(Red Sea|Aden|Bab|紅海|亞丁|曼德)).*((tanker|ship|vessel)s?[^,.:;]{0,25}(hit|struck|attacked)[^,.:;]{0,20}Hormuz|(荷莫茲|霍爾木茲|荷姆茲)[^，,。]{0,10}(油輪|船隻|商船)[^，,。]{0,6}(遇襲|被擊中|中彈))|^(?!.*(\bclaim|\bsay|\bsaid))(?!.*Houthis? (attack|hit|str[iu]c?k))[^,.:;]*(tanker|ship|vessel)s? (hit|struck|attacked) off Oman\b[^.]*\bHouthis? threaten/i;
// ↑「阿曼外海又有兩艘油輪遇襲，胡塞揚言攻擊沙烏地紅海港口」：油輪在阿曼外海、胡塞只是揚言（2026-11-24 曾讓中東亮胡塞主要指標、原始等級升到第 2 級）
// ↑「荷莫茲附近油輪遇襲＋沙烏地攔截胡塞飛彈（攻擊利雅德）」：油輪不是在紅海／亞丁灣被胡塞攻擊（2026-11-21 曾讓中東亮胡塞主要指標、原始等級升到第 3 級）
// 「晚間回顧：以色列新政府談南黎巴嫩政策；以軍空襲加薩」是多則新聞拼成的回顧標題；「伊朗與真主黨挫敗以色列陰謀，葉門暗殺敘利亞軍官並打擊摩天樓」打擊是葉門所為（2026-12-12 兩則湊成以軍空襲「確認」，不影響等級）
// 12/19：尼泊爾外長將訪以敘、民眾到以色列使館抗議、各國譴責並要求調查、流離移工專題，都是 12/16 聯合國哨所遭擊的後續，不是新的空襲
// 12/22 晚：「真主黨旅指控美國、以色列發動齊加爾省無人機攻擊」是民兵指控，美軍才是被報導的執行者，不是以軍空襲
// 12/31 晚：真主黨否認巴士載武器、沙烏地譴責以軍空襲敘利亞、「空襲讓伊朗陷入兩難」評論、以軍公布多線作戰累計數字，也都不是新的空襲
// 12/31：真主黨指揮官遇襲前參加訂婚宴的回顧、真主黨駁斥以方說法或評論巴士遇襲、黎巴嫩譴責空襲，都是既有空襲的後續，不是新的一次
const IL_AFTERMATH = /\bengagement party\b|^Hezbollah (rejects|denies)\b|^Hezbollah on\b.{0,30}\bstrike\s*:|^Lebanon condemns Israeli strikes\b|^Hezbollah says it had no weapons\b|\bstrikes put Iran in a bind\b|\bslams Israel['’]s\b|\badmits scale of multi-front war\b/i;
const IL_NOT_STRIKE = /\bblames? (the )?(US|U\.S\.|United States|America),? (and |& )?Israel\b|\bprotest(s|ers|ed|ing)?\b.{0,60}\bembassy\b|\bembassy\b.{0,60}\bstrikes?\b|\b(foreign minister|FM)\b.{0,25}\b(to visit|visits?|leaves for|heads? to)\b|^displaced by\b|\bthanks countries\b|\bcites [\d,]+ Israeli violations\b|\bhalts (oil )?tanker traffic\b|\bthreat(en)?s?\b.{0,60}\bif\b|\b(US|U\.S\.),? (and |& )?Israel (are |were )?behind\b|\blivelihoods?\b|維和[^，,。]{0,12}引發[^，,。]{0,8}(調查|譴責)|^(?!.*(以軍|以色列(軍方?|戰機|空軍)?(空襲|轟炸|打擊)))美(軍|國)?(空襲|轟炸|打擊)|^(?=.*\b(peacekeep\w*|UNDOF|UN (post|base|facility|position|personnel)|UN-?maintained|Nepal\w*)\b).*\b(condemn\w*|denounc\w*|calls? (for|on)|accountability|seeks answers|saddened|discuss\w*|demands? (probe|justice|accountability|Israel))\b|^(evening|morning|daily|weekly|weekend) (recap|roundup|round-up|briefing)\b|^(?!.*\bIsrael(i)?( military| forces| army| jets?| warplanes?| drones?)? (air ?)?(strikes?|bomb\w*|attacks?)\b)(?!.*\bIDF\b).*\b(Yemen|Houthis?)\b[^,.;:]{0,40}\bstrikes\b/i;
const LABELS = Object.fromEntries(TYPES.map(x => [x.type, x.label]));
const NOT_EVENT = /討論牆|\?\s*$|^(will|could|should|can|is|are|does|why|how|what)\b|\bopinion\b|analysis|explain|explainer|podcast|anniversar|years? (after|ago)|會不會|是否|嗎[？?]?$|懶人包|一次看|專家|評論|分析|社論|週年|回顧/i;

const QUERIES = [
  '("North Korea" OR DPRK OR Pyongyang) (missile OR ballistic OR ICBM OR "nuclear test") when:3d',
  '(北韓 OR 朝鮮) (飛彈 OR 彈道 OR 試射 OR 核試) when:3d',
  '(DMZ OR "South Korea" OR "Freedom Shield" OR Ulchi) ("North Korea" OR drills OR "warning shots" OR GPS) when:3d',
  '(Philippines OR "Second Thomas" OR Scarborough OR Sabina OR "South China Sea") ("water cannon" OR rammed OR collision OR laser OR resupply OR blockade OR patrol) China when:3d',
  '(菲律賓 OR 仁愛礁 OR 黃岩島 OR 南海) (水砲 OR 水炮 OR 衝撞 OR 雷射 OR 補給 OR 海警) when:3d',
  '(Houthi OR Houthis) (ship OR vessel OR tanker OR "Red Sea" OR "Gulf of Aden") when:3d',
  '(Hormuz OR "Gulf of Oman" OR "Persian Gulf" OR Fujairah OR Basra) (tanker OR vessel OR ship) (attacked OR hit OR struck OR seized OR explosion) when:3d',
  '(Israel OR IDF) (strike OR strikes OR airstrike) (Lebanon OR Hezbollah OR Syria OR Iraq OR Yemen) when:2d',
  '(Hezbollah OR Hamas OR Houthi) (rockets OR missiles OR drones) Israel when:2d',
  '(以色列 OR 胡塞 OR 真主黨) (空襲 OR 攻擊 OR 商船 OR 火箭) when:2d',
  '(海警) (金門 OR 馬祖 OR 東沙 OR 台灣漁船) when:3d'
];
const feedUrl = q => /[一-鿿]/.test(q)
  ? `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`
  : `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;

// 一個標題只歸入第一個符合的類型（順序依嚴重程度）
// 標題提到「美國大選前」卻不在大選前的期間：多半是舊稿被重新標上新時間
// （2026-11-28 WSYX 重發 2024-10 的「North Korea fires long-range missile ahead of US election」，曾讓朝鮮半島亮北韓飛彈主要指標）
const US_ELECTION_REF = /\b(ahead of|before|days before|on the eve of|eve of)\b[\w' -]{0,15}\b(US|U\.S\.|American|presidential|midterm)\b[\w' -]{0,12}\belections?\b|美國(總統|期中)?(大選|選舉)前/i;
function staleElectionRef(t, at) {
  if (!US_ELECTION_REF.test(t)) return false;
  const ms = Number.isFinite(Date.parse(at)) ? Date.parse(at) : Date.now();
  const y = new Date(ms).getUTCFullYear();
  if (y % 2) return true;
  const firstMon = 1 + ((8 - new Date(Date.UTC(y, 10, 1)).getUTCDay()) % 7);
  const day = Date.UTC(y, 10, firstMon + 1);
  return ms > day + 2 * DAY || ms < day - 75 * DAY;
}
// 12/26：ABC（美聯社 12/16 稿）、Daily Star（法新社 12/16 稿）、New Age BD 在 12/24～25 重新標日期，12/16 之後查無新發射，卻湊成「12/25 北韓飛彈發射」；
// 只在標題完全相同、且發布時間落在重刊期間時排除，之後若真有同名新稿仍會計入
const STALE_REPRINTS = [
  // 12/29 晚：New Age BD 重新標日期的 2024-05 稿；12/29 查無新發射
  { re: /^North Korea fires flurry of short-range ballistic missiles\s*$/i, from: '2026-12-28T00:00:00Z', to: '2027-01-05T00:00:00Z' },
  // 12/31 晚：12/26 擊斃阿布伊薩的新聞，12/28（台北時間）才刊出的轉載
  { re: /^Israeli strike kills senior Hezbollah commander\s*$|^以軍空襲黎巴嫩 擊斃真主黨參謀長|^Israel kills Hezbollah chief of staff in targeted strike\b|^Israel says it targets Hezbollah official in the first strike near the Lebanese capital in months\b/i, from: '2026-12-27T16:00:00Z', to: '2027-01-04T00:00:00Z' },
  // 12/30：12/26 擊斃阿布伊薩、12/27 貝卡谷地空襲、12/28 兩艘油輪遇襲，隔幾天才刊出的轉載與節目回顧
  { re: /\bIsraeli? (strikes?|bombs?)\b.{0,40}\b(a day after killing|after assassinating) Hezbollah commander\b|^Israeli strike kills Hezbollah military chief near Beirut\b/i, from: '2026-12-28T16:00:00Z', to: '2027-01-04T00:00:00Z' },
  { re: /^Two tankers struck off Oman in Strait of Hormuz near Khasab and Kumzar\s*$/i, from: '2026-12-29T16:00:00Z', to: '2027-01-06T00:00:00Z' },
  // 12/30 晚：New Age BD 重新標日期的 2024-11 利雅德阿拉伯與伊斯蘭峰會稿
  { re: /^Arab, Muslim leaders gather in KSA as Israel strikes Gaza, Lebanon killing dozens\s*$/i, from: '2026-12-28T00:00:00Z', to: '2027-01-06T00:00:00Z' },
  // 12/28：DD News 重新標日期的 2026-10-12 發射稿、New Age BD 重新標日期的 2024-07 稿；12/26～27 查無新發射
  { re: /^(North Korea fires missiles days after South Korea['’]s hypersonic test|North Korea says tested missile capable of carrying super-large warhead)\s*$/i, from: '2026-12-24T00:00:00Z', to: '2027-01-04T00:00:00Z' },
  { re: /^(North Korea again launches ballistic missile toward the sea|North Korea fires at least one ballistic missile: Seoul military|North Korea fires multiple short-range ballistic missiles|N Korea fires 2 short-range ballistic missiles, one fails)\s*$/i, from: '2026-12-18T00:00:00Z', to: '2026-12-27T00:00:00Z' }
];
function staleReprint(t, at) {
  const ms = Date.parse(at);
  return Number.isFinite(ms) && STALE_REPRINTS.some(x => x.re.test(t.trim()) && ms >= Date.parse(x.from) && ms < Date.parse(x.to));
}
function classify(title, publishedAt) {
  const t = String(title || '');
  if (NOT_EVENT.test(t) || NEGATED.test(t) || staleElectionRef(t, publishedAt)) return null;
  // 12/24：「交易員押注 1.3 萬美元賭胡塞打不中船」是預測市場下注，不是攻擊事件
  if (/\btraders?\b.{0,40}\bbets?\b|\b(Polymarket|Kalshi)\b|預測市場/i.test(t)) return null;
  // 12/31 晚：「12 月至少 22 艘船在荷莫茲遇襲」是月度統計，不是新一起遇襲；貝魯特爆炸案懷疑以色列滲透真主黨無人機工廠，不是對以色列的攻擊
  if (/^At least \d+ (vessels|ships|tankers)\b.{0,60}\bin (January|February|March|April|May|June|July|August|September|October|November|December)\b/i.test(t)) return null;
  if (/爆炸案/.test(t) && /矛頭[^，,。]{0,4}以色列/.test(t)) return null;
  // 12/24 晚：以色列考慮減少黎巴嫩駐軍、把 12/16 敘利亞事件歸咎年輕士兵是後續；「黎南村莊空襲 9 死 13 傷」是 2026-09-07 舊稿重新標日期
  if (ISRAEL.test(t) && /\bconsidering\b.{0,10}\breducing military presence\b|\bblames\b.{0,30}\bsoldiers\b.{0,30}\bstrike\b|\bvillage in southern Lebanon kills? nine people, wound 13\b/i.test(t)) return null;
  // 12/24：尼泊爾表彰殉職維和人員、檢視維和代價，是 12/16 哨所遭擊的後續，不是新的空襲
  if (ISRAEL.test(t) && /\bhonou?rs\b.{0,40}\b(peacekeepers?|killed|fallen)\b|維和代價/i.test(t)) return null;
  // 12/19 晚：以軍對聯合國哨所遭擊的調查結果、檢討砲擊程序、政策辯論與道歉，是 12/16 事件的後續，不是新的空襲
  if (/\battributes\b.{0,60}\berror\b|\b(probe|inquiry|investigation)\b.{0,60}\b(finds?|attributes|shows)\b|\bsays error in\b|\breview artillery protocols\b|\b(restricts?|halts?) artillery fire\b|\bdebates?\b.{0,60}\bafter strike\b|\bstrike inflames debate\b|\bvoices? \W?deep regret\b|\brenews push for\b.{0,30}\btalks\b|\binquiry attributes\b/i.test(t) && ISRAEL.test(t)) return null;
  // 12/19 晚：「World: Hezbollah fire rockets into Israel as UN warns of 'catastrophe'」是 2024-09 舊稿重新標日期
  if (/Hezbollah fire rockets into Israel as UN warns of/i.test(t)) return null;
  // 12/20：敘利亞與尼泊爾要求調查、黎巴嫩議長譴責、媒體報導比較，是 12/16 哨所遭擊等舊事件的後續，不是新的空襲
  if (ISRAEL.test(t) && /\b(urges?|demands?|seeks?|calls? for)\b.{0,30}\b(probe|investigation|inquiry)\b|^Berri condemns\b|\bhow \d+ outlets split\b|\bcoverage analysed\b/i.test(t)) return null;
  // 12/20：「北京放行飛彈零件換胡塞放過油輪」是交易傳聞，「油輪觸荷莫茲水雷；胡塞威脅沙烏地港口」只是威脅，都不是胡塞攻擊船隻
  if (/Houthi|胡塞/i.test(t) && (/胡塞.{0,4}放過/.test(t) || /\bhit Hormuz mines?\b[^.]*\bHouthis? threatens?\b/i.test(t))) return null;
  // 12/20 晚：「胡塞威脅攻擊沙烏地港口」只是威脅；「胡塞無人機擊中吉達瓦斯公司，油輪爆炸撼動荷莫茲」打的是陸上設施、油輪在荷莫茲，都不是胡塞攻擊紅海船隻
  if (/胡塞[^，,。！!]{0,6}(威脅|恫嚇)[^，,。！!]{0,4}(攻擊|襲擊|打擊)/.test(t) && !/擊中|遇襲|中彈/.test(t)) return null;
  if (/Houthi/i.test(t) && /\b(while|as)\b[^.]*\b(tanker|ship|vessel)s?\b[^.]*\bHormuz\b/i.test(t) && !/\b(tanker|ship|vessel|merchant|cargo|freighter)s?\b/i.test(t.split(/\b(?:while|as)\b/i)[0])) return null;
  // 12/20 晚：「以色列空襲破壞防止升級的努力：黎巴嫩」是黎巴嫩的表態，不是新的空襲
  if (ISRAEL.test(t) && /\bstrikes? undermin\w*/i.test(t)) return null;
  // 12/23 晚：維和人員遺體返國、以方向尼泊爾保證調整交戰規則，是 12/16 事件的後續；「…and other Mideast news」是多則拼接，空襲在加薩
  if (ISRAEL.test(t) && /^Bodies of\b.{0,80}\breturn\b|\bassured of\b.{0,40}\brules of engagement\b|\band other Mideast news\b/i.test(t)) return null;
  // 12/23 晚：哈瑪斯公布舊攻擊影片、胡塞否認攻擊、胡塞飛彈交易、一週遇襲件數統計，都不是新的攻擊
  if (/\breleases? footage\b|Houthis? den(y|ies|ied)\b|\bHouthi missile flow\b|\bRecord \d+ ships attacked in a single week\b/i.test(t)) return null;
  // 12/23 晚：沙烏地聯軍攻擊三艘船、胡塞只是揚言報復，攻擊者不是胡塞
  if (/\b(Saudi|coalition)\b[^.;]{0,30}\battacks?\b[^.;]{0,20}\bships?\b[^.]*;\s*Houthis? threatens?\b/i.test(t)) return null;
  // 12/23 晚：聯合國秘書長譴責試射、影像顯示可能準備發射、金正恩未到試射現場的健康揣測，都不是新的發射
  if (NK.test(t) && /\bcondemns?\b.{0,40}\bmissile (test|launch)|\bmay be preparing\b|未至試射現場/i.test(t)) return null;
  // 12/25：「伊拉克通報美以空襲死亡後又收回說法」已撤回；「以軍打擊 UNDOF：失誤還是訊息？」是舊事件分析，都不是新的空襲
  if (ISRAEL.test(t) && /\b(then|later|before) (backtrack|retract|walk)\w*\b|:\s*(Error|Mistake|Accident)\b[^:]{0,60}\?/i.test(t)) return null;
  // 12/25：「油輪在阿曼外海遇襲，沙烏地攔截胡塞飛彈」是兩件事，胡塞飛彈沒有打船
  if (/\b(tanker|ship|vessel)s? (hit|struck|attacked) off Oman\b.*\bintercepts?(ed)? (a )?Houthi\b/i.test(t)) return null;
  // 12/25 晚：UKMTO 更正「油輪沒有被擊中」不是新的遇襲；尼泊爾哀悼、迎回維和人員遺體是 12/16 哨所遭擊的後續；「and other Middle East news」是多則拼接，空襲在加薩
  if (GULF_PLACE.test(t) && /\b(was|were) not (struck|hit|attacked)\b|未(被|遭)(擊中|攻擊)/i.test(t)) return null;
  if (ISRAEL.test(t) && /\bmourns?\b.{0,60}\bkilled\b|\breceives? bodies\b|\band other Middle East news\b/i.test(t)) return null;
  if (staleReprint(t, publishedAt)) return null;
  // 12/27：「燃料船遭空襲後，胡塞威脅沙烏地港口」只是威脅；「沙國與葉門叛軍交火…伊朗稱又 4 艘油輪起火」是多則拼接，油輪事件是伊朗說法，都不是胡塞攻擊船隻
  if (/\bHouthis? threatens?\b[^.;]{0,30}\bports?\b[^.;]{0,12}\bafter\b[^.;]{0,20}\bair ?strike\b/i.test(t)
    || (/胡塞|葉門叛軍/.test(t) && /伊朗(聲)?稱[^，,。、]{0,8}油輪/.test(t) && !/(胡塞|葉門叛軍)[^，,。、 ]{0,8}(攻擊|襲擊|擊中)[^，,。、 ]{0,10}(油輪|商船|貨輪|船)/.test(t))) return null;
  // 12/27：「22 天內至少 32 起攻擊船隻」是累計統計，不是新的遇襲
  if (/\bat least \d+ attacks on ships\b.*\bin \d+ (days|weeks)\b/i.test(t)) return null;
  // 12/26 晚：「研究：胡塞攻擊航運推升進口成本」是研究報告；「船隻在葉門燃料港遭擊、胡塞威脅沙國港口」是胡塞控制的拉斯伊薩港挨打，攻擊者不是胡塞（曾讓中東再升到原始第 2 級）
  if (/Houthi/i.test(t) && (/^\s*(Study|Report|Analysis)\s*:.{0,80}\b(costs?|econom\w*|conditions|impact)\b/i.test(t)
    || (/\b(ships?|vessels?|tankers?)\b.{0,15}\b(hit|struck|attacked|bombed)\b.{0,4}\b(at|in)\b.{0,4}\bYemen(['’]s)?\b.{0,20}\bport\b/i.test(t) && !/Houthis?[^,.:;]{0,15}\b(attack|strike|struck|hit|target|seize|hijack)\w*\b[^,.:;]{0,25}\b(tanker|ship|vessel)/i.test(t)))) return null;
  // 12/26 晚：NewsCord「…: 6 outlets compared」是報導比較頁，同一事件會重複計數
  if (/:\s*\d+ outlets compared\b/i.test(t)) return null;
  // 12/26：「空襲擊中葉門拉斯伊薩港的燃料船，胡塞稱 2 死」「胡塞稱沙烏地攻擊葉門港口」是胡塞控制區挨打，攻擊者不是胡塞（曾讓中東升到原始第 2 級）
  if (/Houthi/i.test(t) && /\b(air ?strikes?|air attack|(Saudi|coalition)[\w' -]{0,12}attack)\b[^.;]{0,50}\bYemen(['’]s)?\b[^.;]{0,20}\bport\b/i.test(t) && !/Houthis?[^,.:;]{0,15}\b(attack|strike|struck|hit|target|seize|hijack)\w*\b[^,.:;]{0,25}\b(tanker|ship|vessel)/i.test(t)) return null;
  // 12/26：「中國稱在菲律賓船隻碰撞後保護權利」是對舊事件的表態
  if (/\bsays\b.{0,12}\bprotecting\b.{0,30}\bafter\b.{0,30}\bcollision\b/i.test(t)) return null;
  // 12/26：「水雷還是虛張聲勢？」是評論、「印度譴責攻擊」是表態、「17 家媒體怎麼寫」是報導比較，都不是新的船舶遇襲
  if (GULF_PLACE.test(t) && /\bor a bluff\b|\bIndia condemns\b|\bhow \d+ outlets framed\b/i.test(t)) return null;
  // 12/16：「以色列在新總理任內殺死 29 名巴勒斯坦人；民主黨擱置戰爭撥款；沙烏地空襲葉門醫院」是多則拼接，葉門空襲不是以軍所為；分號分段時要有一段自己成立
  // 12/27 晚：「葉門政府軍打擊胡塞的運油車」是胡塞挨打，不是胡塞攻擊船隻
  if (/\b(Yemeni|government|coalition|Saudi)\b[^,.;:]{0,20}\b(target|attack|strike|hit|destroy)\w*\b[^,.;:]{0,8}\bHouthi (fuel |oil )?(tankers?|trucks?|vessels?|ships?|boats?)\b/i.test(t)) return null;
  // 12/27 晚：指揮官葬禮、黎巴嫩總統譴責、局勢評析、揚言或預告將空襲，是同一次空襲的後續或尚未發生，不是新的空襲
  if (ISRAEL.test(t) && (/^Funeral\b/i.test(t) || /^(Lebanon['’]s (President )?)?Aoun\s+(condemns?|decries|slams?)\b/i.test(t) || /\bstrikes?\b.{0,20}\btests limits of\b/i.test(t) || /^Israel threatens strikes\b/i.test(t) || /\bevacuation warning ahead of planned strike/i.test(t) || /即將空襲\s*$/.test(t))) return null;
  // 12/27 晚：「荷莫茲船隻遇襲件數創新高」是統計，不是新的一次遇襲
  if (GULF_PLACE.test(t) && /\battacks? hits? (a )?record\b/i.test(t)) return null;
  // 12/28：沙烏地聯軍打擊「涉嫌供應胡塞的船」是胡塞的補給船挨打，不是胡塞攻擊船隻
  if (/\b(coalition|Saudi(-led)?|Yemeni|US|U\.S\.)\b.{0,30}\b(target|attack|strike|hit|destroy|seize|bomb)\w*\b.{0,30}\b(ships?|vessels?|tankers?|boats?)\b.{0,20}\b(accused|suspected) of\b.{0,30}\bHouthis?\b/i.test(t)) return null;
  // 12/28：以軍否認夜間空襲貝魯特是反向新聞；葬禮、事前告知美方、官員解釋動機、升級評析、指揮官藏身處特寫，是 12/26 空襲的後續，不是新的空襲
  if (ISRAEL.test(t) && (/\b(IDF|Israel(i)?( army| military)?)\b.{0,12}\bden(y|ies|ied)\b.{0,12}\b(attack|strik|bomb)\w*|\bdid not (conduct|carry out|launch)\b.{0,15}\bstrikes?\b|\bIDF (source )?denies\b/i.test(t) || /(以軍|以色列軍方|以方)[^，,。]{0,6}否認/.test(t)
    || /^Hezbollah holds funeral\b/i.test(t) || /\b(said|reported) to have notified\b/i.test(t) || /\bofficial:.{0,60}\bunrelated to\b/i.test(t) || /:\s*What['’]s at stake\b/i.test(t) || /^Fears of renewed fighting\b/i.test(t) || /\bholed up in\b|\bat his mistress['’]s home\b/i.test(t))) return null;
  // 12/28：油污災情的彙整報告、中國證實本週稍早的攻擊，都不是新的一次遇襲
  if (GULF_PLACE.test(t) && (/^Attacks on tankers\b.{0,60}\boil spills?\b/i.test(t) || /\bconfirms attack\b.{0,60}\bearlier this week\b/i.test(t))) return null;
  // 12/28：「美韓聯合演習規模仍低於 2023 年」是統計，不是新的演習
  if (/\bdrills?\b.{0,12}\bremain (below|above)\b.{0,12}\blevels?\b/i.test(t)) return null;
  // 12/28：「海巡金門驅離 4 艘海警船，澎湖漁翁島另發現不明載具」金門部分是 12/24 的事件，12/27 新發生的只有澎湖載具
  if (/海警/.test(t) && /澎湖[^，,。]{0,8}另發現[^，,。]{0,8}載具/.test(t)) return null;
  // 12/28 晚：貝魯特夜間爆炸是鞋廠化學反應，以軍與真主黨都說不是空襲；真主黨證實死訊是 12/26 空襲的後續；「以軍稱將打擊」「無人機盤旋」還沒有空襲
  if (ISRAEL.test(t) || /以軍|以色列/.test(t)) {
    if (/\bnot caused by\b.{0,12}\bIsraeli\b.{0,6}\bstrikes?\b/i.test(t) || /以(色列|軍)[^，,。]{0,4}否認[^，,。]{0,4}空襲|鞋廠/.test(t)) return null;
    if (/^Hezbollah confirms\b.{0,60}\b(death|killed)\b/i.test(t) || /\bsays it will strike\b/i.test(t) || /\bdrones? are (reportedly )?circling\b/i.test(t)) return null;
  }
  // 12/28 晚：「金正恩未到場的飛彈發射增加」「李在明任內美韓聯演次數較少」是統計分析，不是新的發射或演習
  if (/\bmissile launches without Kim\b/i.test(t) || /\bheld fewer\b.{0,12}\bdrills?\b/i.test(t)) return null;
  // 12/29：重新標日期的舊稿，只排除完全相同的標題——2022-11 北韓射 10 多枚、2024-07 北韓射兩枚、2024-12 黃岩島水砲、2026-07-14 阿聯油輪遇襲、12/13「五艘油輪觸雷」
  if (/^\s*(N\. Korea fires more than 10 missiles, one close to S\. Korea waters|North Korea fires two ballistic missiles, second possibly failing over its own territory|China Coast Guard fires water cannon, ['‘]sideswipes['’] Philippine vessel|UAE Says Iranian Missiles Struck Oil Tankers in Strait of Hormuz, One Sailor Killed|Iran says Hormuz mines hit five tankers; UK monitor has not confirmed)\s*$/i.test(t)) return null;
  // 12/29：「沙烏地攔截胡塞無人機，聯軍對 4 艘船採取行動」是聯軍對船動手，不是胡塞攻擊船隻
  if (/\bHouthis?\b/i.test(t) && /\bcoalition acts against\b.{0,12}\bships?\b/i.test(t)) return null;
  // 12/29：「荷莫茲船隻遇襲沒完沒了」是評論
  if (GULF_PLACE.test(t) && /\bships can['’]t stop getting hit\b/i.test(t)) return null;
  // 12/29：黎巴嫩譴責、總統批評、川普表態支持、真主黨揚言報復、伊朗稱恐怖行徑、問答整理、以方揚言續打，是同一次空襲的後續，不是新的空襲
  if ((ISRAEL.test(t) || /以軍|以色列/.test(t)) && (/^Lebanon condemns\b.{0,30}\bafter\b/i.test(t) || /^(Iran called|Trump backs)\b/i.test(t) || /^Hezbollah vows\b/i.test(t) || /^黎巴嫩總統(批|譴責)/.test(t) || /空襲[^，,。]{0,6}Q&A/i.test(t)
    || /^Israel (warns it will strike|vows to continue strikes)\b/i.test(t))) return null;
  // 12/29 晚：「真主黨稱爆炸是化學反應，不是以軍空襲」是否認；「川普認可以軍打擊」是事後表態
  if (/\bnot (an )?Israeli (air ?)?strikes?\b/i.test(t) || /^Trump approves IDF strike\b/i.test(t)) return null;
  // 12/30：川普說「我喜歡」「沒意見」是對 12/26 空襲的事後表態；「發布撤離警告，即將空襲」還沒有空襲
  if ((ISRAEL.test(t) || /以軍|以色列/.test(t)) && (/:\s*Trump backs Israel\b/i.test(t) || /^Trump says he was ["“'‘]?fine with\b/i.test(t) || /即將空襲/.test(t))) return null;
  // 12/30：「胡塞稱攻擊沙國能源設施，並警告航運公司」打的是陸上設施，對船隻只是警告
  if (/\bHouthis?\b/i.test(t) && /\bSaudi (energy|oil) (sites?|facilit\w+)\b[^.]*\bwarns?\b[^.]*\bshipping\b/i.test(t) && !/\b(ships?|vessels?|tankers?)\b/i.test(t)) return null;
  // 12/30 晚：「空襲前去過訂婚派對」是事後細節、「川普說他喜歡那次空襲」是表態、「以色列否認新空襲」是否認、「空襲前發出警告」還沒有空襲
  if (/\bwent to\b.{0,40}\bbefore Israeli (air ?)?strike\b|^Trump says he ["“'‘]?liked\b|\bIsrael denies (fresh|new|any)\b.{0,12}\b(air ?)?strikes?\b|\bwarning ahead of\b.{0,20}\bstrike\b/i.test(t)) return null;
  // 12/30 晚：「北韓 1 月將有兩個洲際飛彈部隊服役」是部署計畫，不是發射
  if (/\bNorth Korea\b/i.test(t) && /\bICBM units?\b.{0,20}\boperational\b/i.test(t)) return null;
  const hit = TYPES.find(x => x.test(t) && (x.type !== 'IL_STRIKE' || !/;\s/.test(t) || t.split(/;\s/).some(s => x.test(s))));
  return hit ? { type: hit.type, theater: hit.theater } : null;
}

const taipeiDate = iso => new Date(Date.parse(iso) + 8 * HOUR).toISOString().slice(0, 10);
// 12/19：《星條旗報》12/16 的標題開頭有隱形字元，12/18 重刊時沒有，被當成新的一次發射；比對前先去掉隱形字元
const titleKey = t => String(t || '').replace(/[\u200b-\u200f\u2060\ufeff]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
function buildEvents(items, now = Date.now()) {
  const groups = new Map();
  // 同一標題在不同天重複出現（舊稿被重新標上新時間）只算最早那天
  const firstDay = new Map();
  for (const it of items) { const k = titleKey(it.title), d = taipeiDate(it.publishedAt); if (!firstDay.has(k) || d < firstDay.get(k)) firstDay.set(k, d); }
  for (const it of items) {
    if (Date.parse(it.publishedAt) > now + 10 * 60_000) continue;
    if (taipeiDate(it.publishedAt) > firstDay.get(titleKey(it.title))) continue;
    const c = classify(it.title, it.publishedAt); if (!c) continue;
    const id = `${c.type}|${taipeiDate(it.publishedAt)}`;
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
function refreshRegional(opts = {}) { if (!inFlight) inFlight = collect(opts).finally(() => { inFlight = null; }); return inFlight; }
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
  const stillValid = e => classify(e.title)?.type === e.type;
  const history = [...new Map([...(prev.history || []).filter(stillValid), ...events.filter(e => e.confirmed).map(compact)]
    .filter(e => now - Date.parse(e.firstSeen) <= KEEP_DAYS * DAY).map(e => [e.id, e])).values()].sort((a, b) => b.firstSeen.localeCompare(a.firstSeen)).slice(0, 300);
  const out = { lastAttempt: new Date(now).toISOString(), queryOk: markOk(prev.queryOk, okQueries, now), lastSuccess: errors.length * 2 <= QUERIES.length ? new Date(now).toISOString() : prev.lastSuccess || null,
    status: errors.length ? (errors.length < QUERIES.length ? 'DEGRADED' : 'OFFLINE') : 'ONLINE', errors, items, events, daily, history };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(out)); fs.renameSync(tmp, file);
  return out;
}

function assessRegionalRaw(cache, type, now = Date.now()) {
  if (!cache?.lastSuccess || now - Date.parse(cache.lastSuccess) > 12 * HOUR || (cache.lastAttempt && Date.parse(cache.lastAttempt) - Date.parse(cache.lastSuccess) > 2 * HOUR)) return null;
  const def = TYPES.find(x => x.type === type); if (!def) return null;
  const recent = (cache.events || []).filter(e => e.type === type && now - Date.parse(e.firstSeen) <= 72 * HOUR && Date.parse(e.firstSeen) <= now);
  // 規則收緊後，舊快取的事件要用新規則重驗：仍符合的標題要有 2 家以上媒體
  const stillMatches = e => !e.items || independentPublishers(e.items.filter(it => def.test(it.title || ''))).length >= 2;
  const confirmed = recent.filter(e => e.confirmed && stillMatches(e));
  let extra = '';
  if (def.baseline) {
    const b = baselineCheck(cache.daily, `${type}|${def.theater}`, now);
    if (!b.ready) return { status: 'UNKNOWN', observedAt: cache.lastSuccess, sources: [], summary: `${def.label}：基準累積中（${b.days}/10 天），近 3 天 ${b.recent} 則報導。` };
    if (!(confirmed.length && b.above)) return { status: 'CLEAR', observedAt: cache.lastSuccess, sources: [], summary: `${def.label}：近 3 天 ${b.recent} 則，在常態範圍內（P90 ${b.p90}）。` };
    extra = `（近 3 天 ${b.recent} 則，高於 30 日常態 P90 ${b.p90}）`;
  } else if (!confirmed.length) {
    return { status: 'CLEAR', observedAt: cache.lastSuccess, sources: [], summary: `近 72 小時沒有 2 家以上媒體確認的${def.label}${recent.length ? `（另有 ${recent.length} 則單一媒體報導待確認）` : ''}。` };
  }
  const e = confirmed[0], uniq = e.items.filter((it, i, arr) => arr.findIndex(x => x.publisher === it.publisher) === i).slice(0, 3);
  return { status: 'TRIGGERED', observedAt: e.firstSeen, summary: `${e.date.slice(5).replace('-', '/')} ${e.publishers.length} 家媒體報導${def.label}：${uniq[0].title.slice(0, 90)}${extra}`.slice(0, 300),
    sources: uniq.map(it => ({ url: it.url, publisher: it.publisher, sourceClass: 'INDEPENDENT_MEDIA', publishedAt: it.publishedAt })) };
}

// 部分查詢久未成功時，「沒有命中」改為無法判定
function assessRegional(cache, type, now = Date.now()) { return guardClear(assessRegionalRaw(cache, type, now), cache, QUERIES, now); }

module.exports = { refreshRegional, classify, buildEvents, independentPublishers, assessRegional, readCache, CACHE, LABELS, TYPES };
