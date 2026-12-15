# accounting-pwa-test

最小 PWA 測試專案，用來驗證：

- iPhone Safari 加入主畫面
- IndexedDB 本機資料保存
- Service Worker 離線開啟
- JSON 匯出、清空與匯入還原
- Google Drive API 指定資料夾自動備份與還原

本專案只包含測試程式，不包含真實記帳資料、密碼或 API 金鑰。測試紀錄先存在裝置的 IndexedDB；使用者授權 Google Drive 後，備份 JSON 會上傳到使用者自己的 Drive，不會上傳到這個 repo。

## Google Drive 測試設定

1. 在 Google Cloud 建立或選擇專案，啟用 Google Drive API。
2. 設定 OAuth 同意畫面；測試階段把自己的 Google 帳號加入測試使用者。
3. 建立 OAuth Client ID，應用程式類型選「網頁應用程式」。
4. Authorized JavaScript origins 加入 `https://kerwin80377.github.io`。
5. 把 Client ID 填入 PWA 的「Google Drive 自動備份」欄位，再按「連接 Google Drive」。

PWA 只申請 `drive.file` 範圍，備份檔會放在 Drive 的「收支管理 PWA 測試備份/accounting-pwa-test.json」。OAuth Client ID 是公開識別碼，不是密碼；不要把 Client Secret 填進 PWA。

授權通行證過期後，新增紀錄會先存入 IndexedDB，再自動嘗試重新連接 Drive；若自動重連失敗，畫面會顯示待備份，按「連接並補傳待備份」後會自動上傳，不需要再按立即上傳。
