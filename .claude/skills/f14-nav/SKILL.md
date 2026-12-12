---
name: f14-nav
description: 修改、測試、上線、備份 F14 台灣汽車導航 PWA（https://f14-1vl.pages.dev）時使用。涵蓋使用者的固定規則（一律繁體中文、只用免費資料、自己驗證、回覆格式）、產品規則（巷弄、最快抵達、高乘載、天氣、語音、游標、底圖）、程式架構、各種手機尺寸的等比例縮放版面、地址搜尋與路線備援、雲端容器裡的測試腳本（scripts/）、Cloudflare 上線確認與備份流程。只要任務跟這個專案的導航、路況、測速、語音、地址搜尋、地圖畫面有關就先讀這份。
---

# F14 導航：工作守則

## 一、跟使用者溝通（最重要）

- **一律用繁體中文**，包括工作中的簡短進度說明（例如「接著上傳到網站」）。使用者看不懂英文。
- 使用者用 iPhone 11 Pro Max（414×896），從主畫面開 PWA。**但版面要顧到所有 iPhone、Android、平板**（見第五節）。
- **自己驗證，絕不把驗證丟給使用者**。不要叫使用者「告訴我起點終點我再調整」「請實際試試看」（使用者原話：「難道你要叫我做嗎？那我找你來幹嘛？」）。缺資料就自己找免費替代來源做到能驗證。
- **驗證要看結果對不對，不能只看「有結果」**：例如地址要逐筆看鄉鎮、門牌號碼是否正確（曾因只看有結果而漏掉「員林→花壇」這種錯，使用者很生氣）。修 bug 先在舊版重現、再證明新版修好。
- **使用者給的地址要原字原句照打測試**（包括「二八號」這種中文數字、語音輸入的寫法），而且要從搜尋一路測到規劃路線完成，不能只測搜尋或只測改寫過的標準寫法。再用反查地址確認座標的鄉鎮、門牌正確。同一類問題使用者已回報多次，漏測會讓他非常生氣。
- **重現不出來時要老實說**：說明已排除哪些原因、修了哪些找到的問題，以及錯誤訊息現在會顯示什麼中文原因。
- 大的改動先說明做法再動手；需求有空檔就照最合理的方式補，回覆時講清楚怎麼補的。
- 使用者說「停止修改」就停；說「維持之前的設定」就還原，並把決定寫進本檔，之後不要再動。
- **每次回覆結尾**：上線版本（f14-vNN）、「手機上的 App 打開或從別的 App 切回來就會自動更新」、怎麼驗證的、有什麼限制。
- 不要叫使用者在聊天裡貼密碼或金鑰；憑證只走安全表單或環境設定。

## 二、產品固定規則

- **只用免費資料、執行時不花 AI token**：
  - 路線：OSRM 公開伺服器，備援 FOSSGIS（routing.openstreetmap.de）。
  - 門牌：Nominatim。
  - 地標店名：Photon。
  - 門牌推算、隧道、OSM 測速：Overpass。
  - 天氣：Open-Meteo。
  - 路況：高公局 tisvcloud、公路局 thbapp（VD/ETC/CMS/VCMS）。
  - 測速照相：警政署 CSV。
  - 底圖：國土測繪中心 WMTS。
- **不偽造 Referer 等標頭**去用只開放給官方網站的服務（例如國土測繪中心 TextQueryMap、Google 頁面內容）。
- **隱私**：每個人的導航紀錄只存在自己的手機（localStorage／Cache Storage）。網站與伺服器不收、不存任何查詢或軌跡；不加 KV、資料庫、上傳 API。後端轉送一律 `no-store`、不記錄。
- **不能影響使用者另一個 Cloudflare 專案 kl-fishing。**
- **只考慮汽車**，不考慮機車。
- **路線選擇**：
  - 以最快抵達為準，距離不列入；時間差不多時選比較不會塞的（`routeScore`）。
  - 最多 3 條（`MAX_ROUTES`），10 秒內完成。
- **巷弄（2026-12-11 改規則）**：
  - 「🏘️ 可以走巷弄」預設開（`ctx.allowAlleys`，存 `f14-alley-ok`）：經過巷弄的路線一起比快慢，清單標「經過巷弄 X：路名」。
  - 關掉就回到舊規則：只有起點、中途、終點本身在巷弄才走，不能為了繞塞車鑽巷子（`limitAlleyAccess`）。
- **避開高乘載管制**（國5 週日、台14甲合歡山）；車上 3 人以上可走（`core/hov.js`）。
- **國道／快速道路優先**（`#hwPref`，預設關）：規則在 `core/highway.js` 的 `pickHighwayPreferred`，候選點用 `data/hw-points.json`，呼叫 OSRM 時帶 `bearings`。
- **天氣**：
  - 起訖點卡片前三項固定為溫度、降雨、風速；第四項只有特殊天氣才出現（`specialWeather`）。
  - 開始導航時語音只念溫度、風速、會不會下雨，不加叮嚀。
  - 導航中上方 `#navWx`：目的地**抵達時**的溫度、降雨、風力。有下雨顯示雨量 mm，沒下雨顯示降雨機率。
- **語音**：
  - 市區只講轉彎（150 m 前一次）和測速照相（250 m 前一次；超速 5 km/h 以上嗶聲加語音）。
  - 高速公路、快速道路、交流道維持多次提醒（`core/voice.js`）。
- **導航中新增目的地**：按 🎤，總共最多 3 個目的地（`S.stops`），用 `planWithStops` 重新規劃。
- **背景音樂**：「🎵 播報時暫停音樂」→ 使用 `audioSession.type='transient-solo'`；提示音的 AudioContext 不用時要 `suspend()`。
- **導航游標**（⚙️ 設定，存 `f14-cursor`）：
  - `saab`（預設）：v58 三角翼 `img/f14-jet.svg`，自己畫的，照片有版權不能用。
  - `f14`：F-14 可變後掠翼 `core/jet.js`。車速 ≤50 機翼全開 20°、100 收一半 44°、>100 收到 68°，比例照真機規格。
  - 不要卡通風格。被退回過：熊貓、v59 更大前翼。
- **底圖**（🗺️，`core/basemap.js`）：
  - 「自動」＝白天國土測繪中心 EMAP，日落後同一張圖用 CSS 反轉成深色。另有衛星照片、OpenStreetMap 可選。
  - CARTO 要金鑰；Google、Apple 條款不准用。
  - 圖磚載入失敗會自動重抓一次（`tileerror` 時加 `?r=1`）。
- **路況顏色**（`core/traffic.js` 的 `speedClass`）：

  | 車速 | 顏色 |
  |---|---|
  | 0 且持續 2 分鐘以上 | 深咖啡 `#3b1a08` |
  | 未滿 20 | 咖啡 `#8b4513` |
  | 20～39 | 紅 |
  | 40～59 | 橘 |
  | 60 以上 | 綠 |
  | 沒資料 | 藍 |
  | 事故、施工 | 紫色虛線 |

- **加油站、停車場**：`data/fuel.json`、`data/parking.json`，用 `tools/build_poi.py` 重建。

## 三、畫面（使用者決定過的，不要自己改回去）

- **規劃畫面**：
  - 下方面板只留「規劃路線」「模擬行駛＋倍速」，其他都拿掉，讓地圖最大。
  - 規劃完**點路線卡片就直接開始導航**（`startNav(false)`）。
  - 還沒定位時設 `S.pendingNav`，第一次定位後自動開始。
  - `#navBtn` 隱藏但保留，程式用它判斷能不能導航。
  - 路線清單下方有「👆 點一下路線就直接開始導航」。
- **設定**：在地圖左側 ⚙️（`#setPanel`）裡，包括巷弄、國道優先、3 人以上、導航游標、音樂，以及版本號。
- **左側按鈕列**：指北針、⛽、🅿️、🗺️、⚙️。
- **導航畫面上方 `#navMini`**：
  - 一列：預計抵達、剩餘距離（38px；距離單位用 `bigDist()` 縮成 20px）、🔊、🎤、結束。
  - **語音和麥克風不要移到地圖左側**（v68 移過，使用者要求還原）。
- 導航畫面下面是 `#navWx`（目的地天氣）。
- **地圖小視窗**（點地圖的「經過這裡／設為目的地」、目的地圖釘）：
  - 一律用 `popupPad()`，自動移開上方欄位、下方面板、橫放側欄。
  - 打開時 `body.popup-open` 暫時隱藏左側按鈕。

## 四、定位、轉向、搜尋、路線的穩定性

- **GPS 看門狗**（`geoWatchdog`，真實導航中每 2 秒）：
  - 背景：iPhone 鎖屏、切 App 回來後，`watchPosition` 常常不再回報。
  - 3 秒沒新位置 → 呼叫 `getCurrentPosition`；8 秒 → 重新註冊追蹤。
  - 回到前景時也重新註冊。
  - 定位誤差超過 1 公里時提示打開「精確位置」。
- **手機轉向**：
  - 背景：iPhone 直→橫→直之後，Leaflet 會記住錯的尺寸，飛機就被放到畫面外。
  - `followMe` 每次先比對容器實際寬高，不同就 `invalidateSize`。
  - `afterRotate()` 在 0.1、0.4、1、2 秒各重新量一次並置中，同時恢復跟隨。
  - viewport 設 `maximum-scale=1`；CSS 設 `text-size-adjust:100%`。
- **地址搜尋**（`services/api.js`）：
  - **連線**：`geoJSON` 先直連，2.5 秒沒回應就同時走 `/api/geo` 備援（只轉送 Nominatim、reverse、Photon 這三個固定網址）。兩條路互相補位，最後再重試一次。
  - **報錯**：全部連線失敗才顯示「連不上」；有服務回應但查不到就顯示「找不到」。
  - **前處理**：
    - 去掉開頭的郵遞區號（後面接縣市名才算）。
    - 拆出村、里、鄰。
    - 縣市簡寫補全（`expandShortCounty`：彰化→彰化縣…；新竹、嘉義分縣和市，不猜）。
    - 中文門牌數字（v80，`cnNum`）：巷、弄、號、樓、鄰、之 前後的「二八」「二十八」「一百一十」轉成阿拉伯數字；「三段」不動。語音輸入常出現。
  - **沒寫縣市**：不能送出 `city=undefined`（之前就是這樣「旭光路190號」永遠找不到）；結果依離使用者遠近排序。
  - **嚴格比對**：Nominatim 結果要路名相同、鄉鎮區相同（`inDistrict`）、門牌主號相同（`houseNo`）才算找到。之前會把員林的地址給到花壇、羅東的給到冬山。
  - **地圖沒有那個門牌**：用 Overpass 抓同鄉鎮同一條路已登錄的門牌，`locateHouse` 依同側單雙號內插，標「依附近 X、Y 號推算」。
    - 手機直連 overpass-api.de，2 秒後同時走 `/api/addr`，最多等 6 秒。
    - Cloudflare 連 overpass-api.de 會被拒（521），`_worker.js` 的 `overpassFetch` 會改試其他站，但常逾時。
    - 推算也失敗時，帶到該鄉鎮的那條路。
  - **Google 地圖連結**：短網址由 `/api/gmaps` 只讀 302 跳轉位置。只有地名沒座標時，列出搜尋結果讓使用者選。
- **路線備援（v79）**：`fetchRoutes` 三條路互相補位，誰先成功用誰。
  - 0 秒：直連 OSRM。
  - 3 秒（或失敗）：直連 FOSSGIS（`routing.openstreetmap.de/routed-car`，CORS 開放）。
  - 6 秒（或前兩條都失敗）：經網站轉送 `/api/route?p=`（worker／server.js，`ROUTE_PATH` 只接受路線查詢格式，不儲存）。
  - 導航引擎回 NoRoute（點被對到不相連的小路）→ `mainRoutes` 把終點、起點往四周挪約 150 m 再試，成功會提示（v80）。
  - 三條都失敗才報錯，訊息一律中文（`routeError`、app.js 的 `zhError`）。不可再出現 iPhone 的英文「Fetch is aborted」。

## 五、各種螢幕尺寸：整體等比例縮放（v78 起）

- **縮放比例** `--ui = 螢幕短邊 ÷ 414`，限制在 0.72～1.3（`setLand()` 設定）。
  - iPhone 11 Pro Max = 1，iPhone SE 約 0.77，Android 360 寬約 0.87，平板最多 1.3。
- **縮放方式**：所有浮在地圖上的面板（`#top`、`#sheet`、左側按鈕、提示、各個 `.sp-box`）都用 `transform: scale(var(--ui))`，寬度用 `calc(100% / var(--ui))`。
  - **設計一律以 414 寬為準**，不要再加 `@media (max-width…)` 個別調字體（使用者要「各尺寸等比例縮小」）。
- **JS 量尺寸**：一律用 `getBoundingClientRect()`，因為 `offsetHeight` 不含縮放。`--top-h` 是上方列在螢幕上的實際底緣。
- **橫放**（`body.land`，寬 > 高）：
  - 搜尋、天氣、路線、導航資訊放左側欄（設計寬 400px × --ui），地圖在右。
  - 飛機置中在右邊的地圖區。
  - 側欄裡的 `#navMini` 改兩排、大字 44px。
- **矮螢幕直立**：`fitSideButtons()`
  - 左側按鈕會壓到下方面板時，改成橫排（`side-row`）。
  - 還是放不下就在規劃畫面收起（`side-none`），導航時一定顯示。
  - 用 rAF 排程；錯誤條忽略「ResizeObserver loop」訊息。
- **改任何版面後一定跑 `scripts/matrix.cjs`，並逐張看截圖。**

## 六、架構速覽

- `server.js`：Node 零相依伺服器（本機測試）。
  - 有 `/api/geo`、`/api/gmaps`、`/api/addr`，與 worker 版相同。
- `public/_worker.js`：Cloudflare Pages 進階模式。
  - 白名單原始檔 `/raw/{fw|thb|thbcctv|moi}/...`。
  - `/api/osm`、`/api/gmaps`、`/api/geo`、`/api/addr`。
  - `addrQuery`、`overpassQuery` 與前端相同，測試會比對。
- `public/js/app.js`：畫面與導航流程。
  - 除錯入口：`window.__f14 = { S, map, drawRoutes, setJetSweep, drawNavWx, fitSideButtons }`。
- `public/js/services/planner.js`：候選路線與排序。
- `public/js/services/api.js`：外部服務、備援、快取。
- `public/js/core/*.js`：純函式，都有單元測試（`test/core.test.js`）。
- `public/sw.js`：
  - **每次改前端都要把 `VERSION`（f14-vNN）加 1，`js/config.js` 的 `APP_VERSION` 一起改**（測試會檢查）。新檔案要加進 `SHELL`。
  - SHELL 整包換新、絕不混用新舊檔；`/data/` 走網路優先。
  - App 打開或切回來時查版本，不同就自動重新載入（導航中等結束再更新）。
  - `index.html` 有錯誤條 `#errBar`；15 秒內 `__f14` 沒出現就自我修復。

## 七、雲端容器裡的測試

1. `npm test` 必須全過。新的純邏輯放 `public/js/core/` 並加測試。
2. 啟動本機伺服器：

   ```
   NODE_USE_ENV_PROXY=1 PORT=8787 nohup node server.js > <scratchpad>/srv.log 2>&1 &
   ```

   測完用 `pkill -f "node server.js"`。
3. Playwright 已預裝，不要再安裝。連外網要設定 `proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' }`。
4. **測試腳本在 `scripts/`**：
   - 先複製到 scratchpad 再執行（截圖會寫在目前資料夾，**不要在專案資料夾執行**，以免蓋掉專案裡的 png）。
   - 第一個參數多半是網址：`http://localhost:8787/` 或 `https://f14-1vl.pages.dev/`。

   | 腳本 | 用途 |
   |---|---|
   | `matrix.cjs [網址] [機型關鍵字]` | 13 種 iPhone、Android、平板尺寸 × 直立／橫放／轉回直立。檢查超出螢幕、文字被切、按鈕重疊、指北針重疊、輸入框太窄、飛機是否在可視中央、錯誤條。截圖在 `mx/`。 |
   | `func.cjs [網址]` | 下方面板只剩規劃與模擬、⚙️ 設定、彰化地址四種寫法、規劃、點路線導航、模擬、OSRM 壞掉／卡住時的備援。 |
   | `many.cjs addrs.txt [網址]` | 全台 22 筆真實地址加 Google 連結。**逐筆看鄉鎮和門牌號碼是否正確**。 |
   | `hang.cjs open\|block\|hang 網址` | 直連查詢服務正常、失敗、卡住時的搜尋速度。 |
   | `infer.cjs data\|hang` | 用假 Overpass 資料驗證門牌推算（容器連不到 Overpass）；hang 測最長等待時間。 |
   | `stall.cjs [網址]` | 模擬 iPhone 的 GPS 追蹤停止回報，看能不能自己接回。 |
   | `rotate.cjs [網址]` | 轉橫再轉直，並模擬 Leaflet 記錯尺寸，看飛機能否回到中央。 |
   | `move.cjs saab\|f14 [網址]` | 真實導航時位置移動，飛機和地圖是否跟著走。 |
   | `routehang.cjs 網址 normal directhang allhang` | 花蓮規劃；直連路線伺服器全卡住時要走 /api/route 成功；全部卡住要出現中文錯誤。容器連路線伺服器常被重置，本機轉送會 502，以線上測為準。 |
| `LAT=緯度 LON=經度 addrplan.cjs 網址 地址1 地址2…` | 指定起點，對每個地址原字原句搜尋 → 選第一筆 → 規劃，印出結果、目的地座標、用到哪台路線伺服器。 |
| `noroute.cjs 網址` | 讓路線伺服器對原終點回「找不到路」，確認會自動挪到旁邊的位置並出現提示。 |
| `pop.cjs 網址` | 地圖小視窗的按鈕點不點得到。 |

5. 常要擋掉或假造的服務：
   - `open-meteo`（容器常被 429）。
   - `overpass`、`api/osm`、`photon`：容器常連不上。
   - `nominatim`：Node 直接呼叫要帶 User-Agent；查太多會 629。
6. **容器在國外，高公局 tisvcloud 會擋**，所以容器裡看不到國道即時資料，不要因此判定功能壞掉。
7. **公開服務本身會不穩**（OSRM 偶爾逾時、Photon 偶爾連不上），測試失敗先重跑一次，再判斷是不是程式的問題。
8. 截圖放 scratchpad，不要寫進專案資料夾。提交前用 `git status` 確認沒有誤改到 png。

## 八、上線與確認

1. 用 `git add` 加入要提交的檔案（不要 `git add -A` 把測試截圖也加進去），commit 訊息用中文，結尾加系統要求的 Co-Authored-By、Claude-Session 行。推到 `claude/clever-noether-v7jo00`，Cloudflare 會自動部署這個分支。
2. 每 10 秒查一次，直到出現新版本號才算上線：

   ```
   curl -s https://f14-1vl.pages.dev/sw.js | grep -o "f14-v[0-9]*"
   ```

3. 上線後用 `scripts/` 的腳本對線上網址再驗證一次，回覆時說明是在線上驗證的。
4. 只改 `_worker.js` 時不用換前端版本，但要直接打 API 確認（例如 `curl https://f14-1vl.pages.dev/api/addr?...`）。

## 九、備份流程（使用者說「備份」時）

1. 確認工作區乾淨、已上線。
2. 建立並推送備份分支（GitHub 不允許推標籤，只用分支）：

   ```
   git branch backup/f14-vNN && git push origin backup/f14-vNN
   ```

3. 打包 zip，把 zip 名稱加進 `.git/info/exclude`（不要提交），再用 SendUserFile 傳給使用者：

   ```
   git archive --format=zip --prefix=F14-vNN/ -o F14-vNN-backup.zip backup/f14-vNN
   ```

4. 回覆列出所有備份分支與各自內容。

## 十、網路白名單

- 容器只能連環境允許的主機。需要新的免費來源時，先 `get_environment`，再用 `update_environment` 加精確主機名。
- 已加入的主機包括 nominatim、photon、overpass-api.de、router.project-osrm.org、routing.openstreetmap.de、wmts.nlsc.gov.tw、maps.app.goo.gl 等。
