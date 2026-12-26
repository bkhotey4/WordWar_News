這是燈號升級觸發的臨時深度分析，不是例行排程。觸發訊息（routine 收到的 text）寫明了戰區、從第幾級升到第幾級、觸發了哪些指標。全程用台灣繁體中文。

規則與流程照 scripts/cloud_tasks/military-deep-dive.md（研究方法、來源、寫稿格式、驗證、不能做的事全部相同），只有下面幾點不同：
1. 只研究觸發訊息裡的那個戰區，第 2 步的「台海、烏俄優先」不適用。
2. 先查證觸發的指標是不是真的：每個觸發指標找原始報導或官方原文，確認是新發生的事件。若你判斷是規則誤判（回顧、評論、揚言、反向新聞、舊稿重標日期等），不要寫成報導稿；把那些標題照 military-deep-dive.md 第 8a 步寫進 research/classifier_review.json（verdict FALSE_POSITIVE），並執行 node scripts/check_classifier_review.js。
3. 確認是真實事件時，寫 1 篇報導稿（最多 2 篇）：開頭講清楚發生了什麼、由誰證實；接著寫和前幾天相比的變化、可能的後續與要觀察的訊號。不可寫戰爭機率、倒數或自行調整燈號。
4. 第 6 步的人工預警指標提案只針對這個戰區；第 7 步兵力估計這次不用做。
5. 最後記錄執行結果時，--runner 用 cloud-escalation-deep-dive。
