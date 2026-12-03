# taipei-2026

2026 年（民國 115 年）臺北市第 9 屆市長選舉的投開票所分析與各鄰 3D 地圖。投票日為 2026 年 11 月 28 日。 [線上地圖](https://lcamel.github.io/taipei-2026/)

## 原始資料

原始資料清單記錄各檔案的用途、發布機關、版本、查核與下載日期。`page` 是官方來源頁，`url` 是原始檔下載網址。 [來源清單](data/raw/sources.json)

| 原始檔 | 用途 |
| --- | --- |
| [boundaries.zip](data/raw/boundaries.zip) | 臺北市民政局的鄰界 Shapefile，提供圖形及行政區、里、鄰號，供地圖繪製與投開票所配對。 |
| [stations.pdf](data/raw/stations.pdf) | 臺北市選委會 8 月 31 日公布的原始設置表。各所的編號、名稱、地址及服務里鄰以此為起點。 |
| [correction-oct.pdf](data/raw/correction-oct.pdf) | 10 月 7 日更正附件，列出北投、信義和中正區共 16 所。其中 5 所的一般選舉人服務範圍欄位有差異。 |
| [correction-nov.pdf](data/raw/correction-nov.pdf) | 11 月 2 日更正附件，列出北投、士林和文山區共 46 所。其中北投區 0172、0173 所的範圍由「全里」改為明列第 1–10 鄰。 |
| [correction-indigenous.pdf](data/raw/correction-indigenous.pdf) | 11 月 11 日更正附件，列出 456 所，用於更新原住民選舉人的分配，以及公告所列的所名和地址。 |
| [cec-all.zip](data/raw/cec-all.zip) | 中選會全國開票 ZIP。程式透過 `archive_member` 讀取更正前的臺北市長縣表 3-1，取得 1,790 所的票數及各區小計。 |
| [correction-0929.json](data/raw/correction-0929.json) | 臺北市選委會 12 月 1 日更正新聞稿的原始 API 回應。`sources.json` 記錄適用的 ZIP SHA-256、所別及更正前後票數。 |
| [zhongshan-results.html](data/raw/zhongshan-results.html) | 中選會 12 月 3 日中山區開票小計，用於核對更正後的中山區票數。 |
| [city-results.html](data/raw/city-results.html) | 中選會 12 月 3 日臺北市長全市開票總表，用於核對更正後的全市票數。 |

臺北市鄰界圖適用政府資料開放授權條款第 1 版。 [臺北市鄰界圖](https://data.gov.tw/dataset/121424) · [政府資料開放授權條款](https://data.gov.tw/license)

### 投開票所更正公告

程式先載入 8 月 31 日設置表，再依投開票所編號，按 10 月 7 日、11 月 2 日、11 月 11 日的順序套用更正。前兩份更新公告所列的設置資料與服務範圍。11 月 11 日公告用於更新原住民選舉人的所別與公告所列的所名、地址。地圖以更正後的一般選舉人分配對應各鄰，另在明細與驗證報告記錄原住民選舉人的分配。 [設置公告](https://web.cec.gov.tw/mect/article/64337) · [更正公告清單](https://web.cec.gov.tw/mect/article/list/11504)

- **中正區南福里第 1–3 鄰**。原設置表配到 **1230 所**，10 月 7 日公告更正為 **1231 所**。地圖因此使用 `cec-all.zip` 中 1231 所的得票率差。 [10 月 7 日更正附件](data/raw/correction-oct.pdf)
- **北投區湖田里**。第 1–10 鄰的一般選舉人配到 **0173 所**。11 月 11 日公告將全里平地、山地原住民選舉人改分到湖山里的 **0170 所**。 [11 月 11 日更正附件](data/raw/correction-indigenous.pdf)

## 資料現況

依中選會 12 月 3 日更正後的全市總表，六位候選人共 1,454,408 張有效票。沈伯洋 664,586 票，蔣萬安 781,665 票。 [中選會臺北市長總表](https://vote.cec.gov.tw/2026-local/zh-TW/TC/63000000000000000.html)

### 中山區第 0929 所票數更正

中山區康樂里第 1–6 鄰的一般選舉人分到第 0929 所（公理堂）。中央社 11 月 30 日報導現場計票紙與網站票數有出入。臺北市選委會於 12 月 1 日確認抄錄錯誤，更正為蕭文乾 0 票、蔣萬安 353 票。該所沈伯洋為 325 票，有效票共 679 張，地圖因此顯示蔣萬安領先 4.12 個百分點。 [投開票所設置表第 30 頁](data/raw/stations.pdf#page=30) · [中央社 11 月 30 日報導](https://www.cna.com.tw/news/aloc/202611300090.aspx) · [臺北市選委會更正說明](https://web.cec.gov.tw/mect/article/66470) · [中央社 12 月 1 日報導](https://www.cna.com.tw/news/aipl/202612010299.aspx)

12 月 3 日重新下載的 `all.zip` 與封存檔 SHA-256 相同，第 941 列仍是更正前票數。程式保留原始 ZIP，確認封存版本與該列原值後，對逐所資料套用更正。驗證報告的 `results.vote_corrections` 記錄更正前後的票數、XLS 列號與官方來源。地圖提示會標示已更正，點選明細可開啟公告。 [中選會 all.zip](https://vote.cec.gov.tw/home/assets/all.zip) · [驗證報告](data/processed/validation.json)

## 資料驗證

重建時，程式從封存檔重新讀取資料，並將鄰界、配對例外、更正紀錄和票數比對結果寫入驗證報告。 [驗證報告](data/processed/validation.json)

- **封存檔完整性**。專案下載原始檔後自行計算 SHA-256，並存入來源清單。重建時重新計算並比對，確認檔案內容與當初封存的副本一致。
- **鄰界圖**。檢查是否有空幾何、無效幾何或非多邊形，並記錄鄰界名稱與識別碼的校正。
- **投開票所配對**。依行政區、里與鄰號比對設置表，列出原因不明的未配對鄰、選舉期間無住戶的鄰、重複配對、跨所共用圖形，以及設置表有列但圖資缺少的鄰。
- **更正公告**。核對各附件的所數、所編號與行政區，記錄一般選舉人服務範圍的差異，以及原住民選舉人的另行分配。

### 票數核對

1. **逐所**。檢查 1,790 所編號完整且唯一，並與套用更正後的設置表比對編號和行政區。每所六位候選人得票數加總須等於該列的有效票數。 [投開票所設置表](https://web.cec.gov.tw/mect/article/64337) · [中選會原始 ZIP](https://vote.cec.gov.tw/home/assets/all.zip)
2. **行政區**。中山區以中選會更正後的區級小計核對，其他 11 區以縣表 3-1 的區級小計核對。 [中選會中山區小計](https://vote.cec.gov.tw/2026-local/zh-TW/TC/63000000400000000.html) · [中選會原始 ZIP](https://vote.cec.gov.tw/home/assets/all.zip)
3. **全市**。逐一比對六位候選人的逐所加總與 12 月 3 日全市總表。更正後頁面的「已送投票所數」顯示 0，程式使用頁面的總所數，並逐一核對設置表與開票明細的所別，以確認資料完整。 [中選會臺北市長總表](https://vote.cec.gov.tw/2026-local/zh-TW/TC/63000000000000000.html)

### 配對及限制

- 以行政區、里與鄰號對應公告中的一般選舉人投開票所。原住民選舉人的另行分配收錄於驗證 JSON，地圖可查詢另有分配的所別。不得由市長投開票所總票數推回任一身分或某鄰的得票。
- GeoPandas 與 Shapely 依里代碼及鄰號合併同鄰的多個幾何片段。文山區明義里 26 鄰依原檔行政區碼補上區名，士林區陽明里 17 鄰依原檔複合名稱統一欄位，中山區大直里 27 鄰依里碼與鄰號合併不一致的識別碼。原始檔與例外明細可供核對。
- 18 個官方圖形包含多鄰，所別一致時共用該所結果。驗證報告亦列出設置表存在、鄰界圖缺少的 3 個鄰。原始幾何無無效圖形。
- 得票率差以未四捨五入的票數計算。`margin_pp = 100 × (沈伯洋票數 − 蔣萬安票數) ÷ 全部候選人有效票總和`。零差為平面，有效票為零時得票率為缺值。
- 票數、有效票和得票率的來源層級標為 `polling_station`。鄰圖層及所範圍圖層中的票數用於查詢。統計只從 `stations.csv` 的唯一投開票所列加總，以免重複計票。

### 地圖上的 4 個灰色鄰

官方鄰界圖共涵蓋 9,647 鄰，其中 9,643 鄰能配對到單一一般選舉人投開票所。以下 4 鄰維持灰色，得票欄位保留空值。 [驗證報告](data/processed/validation.json)

- **南港區新光里第 19、20、21 鄰**。官方鄰界圖把三鄰畫成同一個多邊形。第 19、20 鄰分到 **0590 所**，第 21 鄰分到 **0591 所**。兩所都有完整票數，這塊共用圖形無法按所別拆出邊界，因此整塊呈灰色。 [投開票所資料](data/processed/stations.csv#L591-L592)
- **士林區承德里第 15 鄰**。據本專案取得的補充資訊，2026 年選舉期間該區正在拆遷，無住戶。一般選舉人設置表未列此鄰，程式展開原住民選舉人「全里」的分配範圍時也排除此鄰。地圖保留官方鄰界圖中的範圍，並顯示「2026 年選舉期間拆遷中，無住戶。」驗證報告在 `neighborhoods_without_residents` 記錄這個情形。 [投開票所設置表第 7 頁](data/raw/stations.pdf#page=7)

## 資料輸出

| 路徑 | 內容 |
| --- | --- |
| [data/processed/validation.json](data/processed/validation.json) | 幾何、配對、更正、原住民投票分配及候選人票數逐項驗證 |
| [data/processed/neighborhoods.csv](data/processed/neighborhoods.csv) | 鄰圖形、投開票所編號、名稱與地址、結果欄位、EPSG:3826 WKT |
| [data/processed/neighborhoods.geojson](data/processed/neighborhoods.geojson) | 相同圖形與統計欄位，座標為 WGS84 經緯度 |
| [data/processed/stations.csv](data/processed/stations.csv) | 一所一列，包含全部候選人票數、原始 ZIP 網址和 XLS 列號。官方更正的來源另見驗證報告。 |
| [data/processed/service-areas.geojson](data/processed/service-areas.geojson) | 按投開票所合併一般選舉人服務範圍，另保留未配到單一投開票所的圖形 |

## 重建資料及網站

需要 Python 3.12 和 Node.js 24。

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python scripts/process.py --require-results
npm ci
npm run dev
```

`npm run build` 執行 TypeScript 檢查和 Vite 建置，`npm run preview` 預覽 `dist/`。Three.js 以 TWD97 / TM2 121（EPSG:3826）公尺坐標繪製。3D 高度向上延伸，計算方式為得票率差的絕對值 × 60 公尺 × 高度倍率。綠色表示沈伯洋領先，藍色表示蔣萬安領先，兩側色階使用相同的差距刻度。圖例與地區明細以百分點顯示差距的絕對值，並標明領先者。零差和缺值皆以平面顯示，分別使用淺色與灰色。3D 模式可旋轉、縮放和平移，2D 俯視將 Z 固定為零。地圖以各鄰為單位，可依行政區篩選。

### 匯入官方逐所開票明細

預設從已封存的官方 ZIP 讀取臺北市長 XLS，套用來源清單記錄的官方票數更正，可離線重建。

取得可確認來源的臺北市長逐所開票表後，將原檔及由官方原檔轉出的 UTF-8 CSV 放入 `data/raw/`。CSV 每個投開票所一列，欄位為 `station_id,votes_1,votes_2,votes_3,votes_4,votes_5,votes_6,valid_votes`。候選人欄依正式號次排列，保留原表的有效票欄。

在 `sources.json` 記錄兩個檔案、來源網址、版本、下載日期及 SHA-256。原檔註記 `role: official_station_results`，CSV 註記 `role: station_results_input` 並以 `derived_from` 指向原檔檔名。執行 `.venv/bin/python scripts/process.py --require-results`。處理器逐所比對有效票、檢查所別唯一及完整，並以官方全市總表逐一核對六位候選人的得票總數。資料不完整或比對不符時，處理器會以非零狀態退出。

## GitHub Pages

將此目錄當作獨立 Git repository。已配置 `.github/workflows/pages.yml`，在 GitHub repository 的 **Settings → Pages → Build and deployment** 選擇 **GitHub Actions**。將初始版本提交並推到 `main` 後，workflow 會重建資料、產出靜態網站並部署。也可從 Actions 手動觸發。 [GitHub Pages 發布來源設定](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
