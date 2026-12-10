# 測速照相資料

請到政府資料開放平臺下載「**測速執法設置點**」（內政部警政署）的 CSV，放在這個資料夾。
伺服器啟動時會自動讀取這裡所有的 `.csv`、`.json` 檔，欄位（經度、緯度、速限、方向、地址）會自動辨識。

沒有放檔案時，前端會改用 OpenStreetMap 的 `highway=speed_camera` 資料。

`sample-cameras.csv.example` 是格式範例（副檔名不是 .csv，所以不會被載入）。
