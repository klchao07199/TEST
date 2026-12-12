---
name: f14-nav
description: 修改、測試、上線、備份 F14 台灣汽車導航 PWA（https://f14-1vl.pages.dev）時使用。涵蓋使用者的固定規則（一律中文、不走巷弄、只用免費資料、自己驗證資料）、程式架構、在雲端容器裡測試的方法、Cloudflare 上線確認與備份流程。只要任務跟這個專案的導航、路況、測速、語音、地圖畫面有關就先讀這份。
---

# F14 導航：工作守則

## 一、跟使用者溝通（最重要）

- **一律用繁體中文**，包括工作中的簡短進度說明（例如「接著上傳到網站」）。寫成英文使用者看不懂，會抱怨。
- 使用者用 iPhone 11 Pro Max（414×896），從主畫面開 PWA。截圖、版面都以這個尺寸為準。
- **資料自己確認**，不要叫使用者去查證你能查的東西，也不要把「請你實際試試看、再告訴我」當成驗證方式（使用者明確不滿）。容器裡缺資料時，自己找替代的免費來源把功能做到能驗證。
- 大的改動先說明做法再動手；需求有空檔或模稜兩可（例如顏色區間沒講到的範圍），先照最合理的方式做，回覆時講清楚自己怎麼補的，請使用者確認。
- 回覆結尾說明：上線版本（f14-vNN）、「手機上的 App 關掉再開就會更新」、怎麼驗證的、有什麼限制。
- 不要叫使用者在聊天裡貼密碼或金鑰。

## 二、產品固定規則

- **只用免費資料、執行時不花 AI token**：OSRM 公開伺服器（路線）、Nominatim（門牌）、Photon（地標店名）、Overpass（隧道/OSM 測速）、Open-Meteo（天氣）、高公局 tisvcloud 與公路局 thbapp（VD/ETC/CMS/VCMS）、警政署測速 CSV。
- **以汽車為主**，不考慮機車。
- **巷弄（2026-12-11 使用者改規則）**：預設「🏘️ 可以走巷弄」開啟（`ctx.allowAlleys`，存 `f14-alley-ok`）→ 經過巷弄的路線跟其他路線一起比，最快的勝出，清單標「經過巷弄 X 公尺：路名」。關掉就回到舊規則：一律不走巷、弄，只有起點／中途／終點本身在巷弄裡例外，也不能為了繞塞車鑽巷子（`limitAlleyAccess`）。
- **以最快抵達為準，距離不列入**；時間差不多時選比較不會塞的（`routeScore`）。
- **避開高乘載管制**（國5 週日、台14甲合歡山），車上 3 人以上可走（`public/js/core/hov.js`）。
- **國道／快速道路優先**（開關 `#hwPref`，存 `f14-hwpref`，預設關）：＝少走平面道路。平面道路至少少 2 km 且 20%、每少 1 km 最多多 1 分鐘、總時間 ≤ 最快的 130% 且最多 +15 分（`core/highway.js` 的 `pickHighwayPreferred`）。候選路線用內建點位 `public/data/hw-points.json`（全台國道／快速公路主線點、含行車方向；OSRM 長途路線整理＋公路局快速公路 VD，已用 OSRM nearest 剔除會對到高架橋下平面道路的點）＋即時偵測器，取「沿線入口／出口」與「最近入口×最近出口」組合，呼叫 OSRM 時帶 `bearings`。驗證要自己跑多條真實路線比對，不能叫使用者去試。
- **規劃最多 3 條**路線（`MAX_ROUTES`），**10 秒內**完成：路況最多等 6 秒、隧道資料不擋規劃、候選路線有時間預算。
- **天氣**：畫面上起訖點前三項固定為溫度、降雨、風速；第四項只有特殊天氣才顯示（跟語音同一套 `specialWeather`），平常不顯示夜間、悶熱之類叮嚀。開始導航時語音唸一次，**只念溫度、風速、會不會下雨**，不加「注意安全」之類叮嚀；只有特殊天氣（大霧、颱風等級強風、雷雨、豪大雨、結冰）才多一句（`core/weather-codes.js` 的 `weatherSpeech`/`specialWeather`）。
- **導航畫面**：地圖最大化，上方只留「預計抵達、剩餘距離」＋語音、結束兩個小按鈕；車頭朝上（點指北針可切換北方朝上）。
- **語音**：市區只講「轉彎（150 m 前一次）」與「測速照相（250 m 前一次、超速 5 km/h 以上嗶聲＋語音）」；其他（施工、塞車、隧道、重新規劃）市區只顯示文字。高速公路／快速道路／交流道維持多次提醒（`public/js/core/voice.js`）。
- **導航中新增目的地**：資訊條右上 🎤（`#miniMic`）→ 說出地點 →「先去這裡」（插在前面）或「最後再去」（原目的地變中途）；目的地總共最多 3 個（`S.stops` + `S.dest`），用 `planWithStops` 依序重新規劃（一樣不走巷弄）。中途抵達以 OSRM 每段路（leg）終點里程判斷，播「已抵達第 N 個目的地…」，最後一個才結束導航；有中途目的地時不另找繞塞車替代路線。
- **背景音樂**：開關「🎵 播報時暫停音樂，說完自動恢復」（預設開，存 `f14-music-resume`）→ `navigator.audioSession.type = 'transient-solo'`；關掉用 `auto`。提示音的 AudioContext 不用時要 `suspend()`，否則其他 App 的音樂停住不會恢復。iOS 上這個模式有已知問題（WebKit bug 264473），容器裡無法驗證，要請使用者實機回報。
- **導航游標**（設定「✈️ 導航游標」，存 `f14-cursor`，預設 saab）：
  - saab：v58 版三角翼戰鬥機 `public/img/f14-jet.svg`（照 Saab Gripen F 照片外形自己畫；前翼略大、機頭短；照片有版權不能直接用），60 px。
  - f14：F-14 可變後掠翼 `public/js/core/jet.js`（inline SVG，64 px），機翼跟車速：≤50 全開 20°、100 收一半 44°、>100 收到 68°，CSS 1 秒轉動。比例照真機公開規格（機長 19.1 m、翼展 19.5／11.7 m、平尾 10 m）與使用者照片（翼套外角寬 7.5 m 在距機鼻 9.5 m、發動機總寬 4.9 m），有測試檢查翼展。`window.__f14.setJetSweep(kmh)` 可測。
  - 被退回過：卡通熊貓（太可愛）、v59 更大前翼。
- **地圖底圖**（`public/js/core/basemap.js`，🗺️ 按鈕，存 `f14-basemap`）：預設「自動」＝白天國土測繪中心 EMAP、日落後同一張圖 CSS 反轉成深色；另可選衛星照片（PHOTO2）、OpenStreetMap。手機直接向來源讀圖，App 不存、不轉發，標示「© 內政部國土測繪中心」。CARTO 從 2026 起要金鑰（圖上寫 API KEY REQUIRED），Google／Apple 條款不准，Mapbox 等要帳號，都不能用。
- **貼上 Google 地圖**（`core/gmaps.js`）：目的地欄位貼上分享文字／連結 → 自動設目的地並規劃。短網址由後端 `/api/gmaps` 只讀 302 跳轉位置（只接受 maps.app.goo.gl 等，不讀 Google 頁面、不存）；地點用圖釘座標 `!3d!4d`；路線 `/dir/` 用 data 的 `!1d經度!2d緯度`（`!1m0` 是「我的位置」）或 `api=1` 的 destination/waypoints。起點一律用目前位置；中間的地點變成經過點，`S.viaMust` 一定走經過它們的路線。
- **地址搜尋備援**：手機直接查 Nominatim／Photon 失敗（iCloud 私密轉送等共用出口常被限流 → Safari 顯示「Load failed」）時，`api.js` 的 `geoJSON` 改打 `/api/geo?src=nominatim|reverse|photon`，由 Cloudflare 後端用自己的連線轉送（只准這三個固定網址、User-Agent 標明 F14、不快取不記錄）。國土測繪中心的搜尋 API 只開放給它自己網站（TextQueryMap 回 PERMISSION DENIED），不要偽造 Referer 去用。開頭郵遞區號（後面接縣市名）在 `normalizeQuery` 去掉。
- **路況顏色**（`public/js/core/traffic.js` 的 `speedClass`）：
  車速 0 且持續 2 分鐘以上 深咖啡 `#3b1a08`；未滿 20 咖啡 `#8b4513`；20～39 紅；40～59 橘；60 以上綠；沒資料維持藍色。事故施工是紫色虛線。
- **隱私：每個人的導航紀錄只存在自己的手機**（目的地、我的最愛、搜尋、個人行車紀錄都放 localStorage / Cache Storage）。網站與伺服器不收、不存任何人的查詢或軌跡；不要加 KV、資料庫或上傳 API。
- **加油站／停車場資料庫**：`public/data/fuel.json`（中油官方 vipmbr.cpc.com.tw ＋ Overture 其他品牌，約 2360 站）、`parking.json`（臺北市停管處＋OSM（經 Overture base infrastructure）＋Overture places，約 1.4 萬處）。用 `tools/build_poi.py` 重建；Overture 用 pyarrow 匿名讀 S3（DuckDB 擴充下載網站連不到）。地圖左側 ⛽／🅿️，導航中加油找沿途 500 m 內、停車找目的地附近，可「先去這裡／最後再去」。
- **不能影響使用者另一個 Cloudflare 專案 kl-fishing。**

## 三、架構速覽

- `server.js`：Node 零相依伺服器（本機測試用的「伺服器模式」）。
- `public/_worker.js`：Cloudflare Pages 進階模式。只轉送白名單原始檔 `/raw/{fw|thb|thbcctv|moi}/...` 與 `/api/osm`；手機在 Web Worker（`services/edge-worker.js`）自己解析 XML（「Cloudflare 模式」）。
- `public/js/app.js`：畫面與導航流程。`window.__f14 = { S, map, drawRoutes }` 是除錯入口。
- `public/js/services/planner.js`：候選路線（OSRM 替代路線、走廊、巷弄繞行、高乘載替代道路、繞塞車）與排序。
- `public/js/services/api.js`：外部服務與快取（隧道資料存在 Cache Storage `f14-data-osm` 7 天）。
- `public/js/core/*.js`：純函式（地址拆解 `address.js`、測速 `camera.js`/`speedcams.js`、語音規則 `voice.js`、路況 `traffic.js`、預測 `predict.js`…），都有單元測試。
- `public/sw.js`：**每次改前端都要把 `VERSION`（f14-vNN）加 1，`public/js/config.js` 的 `APP_VERSION` 也要一起改成一樣**（測試會檢查）。App 每次打開／切回都會查 sw.js 版本，不同就自動重新載入（導航中等結束），畫面底下顯示版本號。，新檔案加進 `SHELL`；名稱以 `f14-data` 開頭的快取不會被清掉。
  - 程式檔（SHELL）採「整包換新」：安裝時一次抓齊（`cache:'reload'`），之後從同一版快取讀，**絕不混用新舊檔案**（v47 以前混用會讓整個 App 卡死、按規劃沒反應）。`/data/` 資料檔走網路優先。
  - `index.html` 有錯誤條 `#errBar`（程式出錯直接顯示）和自我修復：15 秒內 `window.__f14` 沒出現，就清快取、解除 SW、重新載入（每個分頁一次）。
  - 測自我修復：用 Playwright 把 `js/config.js` 改成缺 export 的舊版，應看到錯誤條，約 15 秒後自動恢復。

## 四、雲端容器裡的測試方法

1. 單元測試：`npm test`（必須全過）。新功能把純邏輯放進 `public/js/core/` 並加測試到 `test/core.test.js`。
2. 本機伺服器：`NODE_USE_ENV_PROXY=1 PORT=8787 nohup node server.js > <scratchpad>/srv.log 2>&1 &`，測完用 `pkill -f "node server.js"` 關掉（只關自己開的）。
3. 瀏覽器實測用 Playwright（已預裝，不要再安裝）：iPhone 11 Pro Max、`viewport 414×896`；要連外網時 `proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' }`。
   - 語音：`speechSynthesis.speak` 改寫成收集到 `window.__said`，用來數語音句數。
   - 模擬行駛：`#simBtn`、`#simSpeed`；等 `window.__f14.S.nav` 變成 null 表示抵達。
   - 常要擋掉／假造：`open-meteo`（容器常被 429）、`overpass`/`api/osm`、`photon`、`nominatim`（Node 直接呼叫要帶 User-Agent，否則 403；查太多會 629）。
   - 語音辨識要同時覆寫 `window.SpeechRecognition` 和 `webkitSpeechRecognition`（Chromium 內建的會優先）。
   - 注入假路況要等「晚到的路況更新」（約 6～12 秒）結束後再做，否則會被 `lateTraffic` 蓋掉。
4. 容器在國外：**高公局 tisvcloud 會擋國外**（連 Cloudflare 國外節點也 502），所以容器裡看不到國道即時資料；不要因此判定功能壞掉。使用者在台灣用得到。
5. 截圖放 scratchpad，不要寫進專案資料夾。

## 五、上線與確認

1. `git add -A && git commit`（訊息用中文，結尾加系統提示要求的 Co-Authored-By / Claude-Session 行），推到 `claude/clever-noether-v7jo00`（Cloudflare 自動部署這個分支）。
2. 每 10 秒查一次 `curl -s https://f14-1vl.pages.dev/sw.js | grep -o "f14-v[0-9]*"`，直到出現新版本號才算上線。
3. 需要時用 `curl` 檢查 `https://f14-1vl.pages.dev/raw/...` 或新檔案是否 200。

## 六、備份流程（使用者說「備份」時）

1. 確認工作區乾淨、已上線。
2. `git branch backup/f14-vNN && git push origin backup/f14-vNN`（GitHub 不允許推標籤，只用分支）。
3. `git archive --format=zip --prefix=F14-vNN/ -o F14-vNN-backup.zip backup/f14-vNN`，把 zip 名稱加進 `.git/info/exclude`（不要提交），再用 SendUserFile 傳給使用者。
4. 回覆列出所有備份分支與各自內容。

## 七、網路白名單

容器只能連環境允許的主機。需要新的免費資料來源時，先 `get_environment`，再用 `update_environment` 加精確主機名（例如 `api.nlsc.gov.tw`、`photon.komoot.io`）。不要偽造 Referer 等標頭去存取只開放給官方網站的服務。

## 八、GPS 追蹤（v65）

- iPhone 鎖屏、切 App 回來後，`watchPosition` 常常不再回報 → 飛機游標停在原地。
- `app.js` 的 `geoWatchdog`（每 2 秒，只在真實導航中）：3 秒沒新位置 → `getCurrentPosition`；8 秒 → `startGeolocation()` 重新註冊；連續 3 次顯示「GPS 訊號中斷」。回到前景（visibilitychange / pageshow）也重新註冊。
- 定位誤差 > 1 公里（「精確位置」關閉）時提示一次。
- 測法：`stall.cjs` 類腳本覆寫 `watchPosition` 讓它回報後失效，再用 `context.setGeolocation` 移動。Chromium 模擬器剛換位置時 `getCurrentPosition` 會回 code 2，是模擬器現象。

## 九、規劃畫面（v66）

- 巷弄、國道優先、3 人以上、導航游標、音樂等選項收在 `<details id="optBox">`「⚙️ 路線與導航設定」，預設收起。
- 點路線卡片 = 選這條並直接 `startNav(false)`（還沒定位時只選路線並提示）。地圖上點路線線段不會開始導航。
- 圖磚 `tileerror` 時 1.5 秒後加 `?r=1` 重抓一次（避免灰色方塊）。

## 十、導航畫面上方（v69，使用者決定）

- `#navMini`：預計抵達、剩餘距離（38px，距離單位用 `bigDist()` 縮成 20px）、🔊 語音、🎤 麥克風、結束，全部在上方一列。
- v68 曾把語音、麥克風移到地圖左側，使用者要求還原，不要再移。
- v70：`#navMini` 下方加 `#navWx`（`drawNavWx()`），顯示目的地抵達時的溫度、降雨（下雨顯示雨量 mm，沒下雨顯示降雨機率）、風力；只在導航中顯示，跟著 `refreshWeather()` 更新。
- v71：`api.js` 的 `geoJSON` 先直連查詢服務，2.5 秒沒回應就同時走 `/api/geo` 備援，先成功的用；直連失敗過 10 分鐘內直接走備援（手機網路慢時不會再等 15 秒逾時）。測法 `hang.cjs`：用 `page.route` 讓直連卡住不回應。

## 十一、地址搜尋準確度（v72–v73）

- 免費資料（OpenStreetMap）在台灣很多門牌沒登錄；舊版會把別鄉鎮的同名路、別的號碼當答案（員林→花壇、羅東→冬山）。
- `geocodeAddress`：Nominatim 結果必須「路名相同、鄉鎮區相同（`inDistrict`）、門牌主號相同（`houseNo`）」才算找到。
- 找不到門牌：同時抓的 Overpass 門牌資料（`addrQuery`，手機直連 overpass-api.de，2 秒後同時走 `/api/addr`，最多 6 秒）用 `locateHouse` 依同側單雙號內插推算，標「依附近 X、Y 號推算」。再不行才帶到該鄉鎮的那條路。
- Cloudflare 連 overpass-api.de 會被拒（521），`_worker.js` 的 `overpassFetch` 依序試其他公開 Overpass 站，但常逾時；不要只靠後端。容器也連不到 Overpass，推算流程用 Playwright 假資料測（`infer.cjs`）。
- 驗證用 20 個全台真實地址（`addrs.txt` + `many.cjs`）在線上網站跑，必須逐筆看鄉鎮和號碼是否正確，不能只看「有結果」。

## 十二、手機轉向（v75）

- iPhone 直→橫→直之後，Leaflet 可能記住轉向途中的尺寸（`map._size`），`followMe` 之後永遠把飛機放到錯的位置（甚至畫面外）。
- `followMe` 每次先比對 `map.getContainer()` 實際寬高與 `map.getSize()`，不同就 `invalidateSize`。
- `orientationchange`／`screen.orientation change`／寬度改變的 `resize` → `afterRotate()` 在 0.1／0.4／1／2 秒各做一次：捲回頂端、重量地圖、導航中恢復跟隨並置中。
- viewport 加 `maximum-scale=1`，CSS `text-size-adjust: 100%`（避免橫放自動放大）。
- 測法 `rot2.cjs`：轉回直立後手動把 `map._size` 設成橫向尺寸模擬 iPhone，再看 GPS 更新後是否回到中央。

## 十三、各種螢幕尺寸（v76）

- 使用者要求 iPhone、Android、平板都要考慮。改版面後一定跑 `matrix.cjs`（13 種尺寸 × 直立／橫放／轉回直立：超出螢幕、文字被切、按鈕重疊、飛機置中、錯誤條），並逐張看截圖。
- `--pw`：上方資訊寬度。直立 = 100vw；橫放（`body.land`，寬 > 高）= `clamp(330px, 46vw, 420px)` 左側欄，地圖在右，`followMe` 用側欄右緣到螢幕右緣的中央。
- 導航大字 `clamp(22px, calc((var(--pw) - 178px) / 6.2), 44px)`：414 寬時 = 38px（使用者確認過的大小，不要改）。橫放側欄裡改兩排。
- 直立矮螢幕：`fitSideButtons()` 讓左側按鈕改橫排（`side-row`），仍放不下就在規劃畫面收起（`side-none`），導航中一定顯示。用 rAF 排程，避免 ResizeObserver loop 警告；錯誤條忽略這則訊息。
- v77：地圖小視窗（點地圖的「經過這裡／設為目的地」、目的地圖釘）一律用 `popupPad()`：自動移開上方欄位、下方面板、橫放側欄；打開時 `body.popup-open` 暫時隱藏左側按鈕。測法 `pop.cjs`（elementFromPoint 檢查按鈕點不點得到）。

## 十四、v78：精簡畫面、等比例縮放、路線備援

- 下方面板只留「規劃路線」「模擬行駛＋倍速」（使用者要求）。點路線即開始導航；還沒定位時 `S.pendingNav`，第一次定位後自動開始。`#navBtn` 隱藏但保留（程式用它判斷能不能導航）。設定移到左側 ⚙️（`#setPanel`），版本號也在裡面。
- 等比例縮放：`--ui = 螢幕短邊 ÷ 414`（0.72～1.3），所有浮動面板 `transform: scale(var(--ui))`，寬度用 `calc(100% / var(--ui))`。設計一律以 414 寬（使用者的 iPhone 11 Pro Max，--ui=1）為準，不要再加 `@media (max-width…)` 個別調字。JS 量面板一律用 `getBoundingClientRect()`（offsetHeight 不含縮放）。`--top-h` = 上方列在螢幕上的實際底緣。
- 橫放：左側欄設計寬 400px（× --ui）。
- 路線備援：`fetchRoutes` 先問 router.project-osrm.org，5 秒沒回應或失敗就同時問 routing.openstreetmap.de/routed-car（FOSSGIS，免費、CORS 開放），先成功的用。
- 地址：縣市簡寫（`expandShortCounty`：彰化→彰化縣…；新竹、嘉義不猜）；沒寫縣市不能送 `city=undefined`；有服務回應但查不到時顯示「找不到」，全部連線失敗才顯示「連不上」。
- 測法：`matrix.cjs`（13 尺寸）、`func.cjs`（面板、設定、彰化地址各寫法、點路線導航、模擬、OSRM 壞掉／卡住）。
