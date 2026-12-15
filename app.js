const DB_NAME = "accounting-pwa-test";
const DB_VERSION = 1;
const STORE_NAME = "entries";

const form = document.querySelector("#entryForm");
const titleInput = document.querySelector("#titleInput");
const amountInput = document.querySelector("#amountInput");
const entryList = document.querySelector("#entryList");
const emptyText = document.querySelector("#emptyText");
const totalText = document.querySelector("#totalText");
const message = document.querySelector("#message");
const networkStatus = document.querySelector("#networkStatus");
const storageStatus = document.querySelector("#storageStatus");
const exportButton = document.querySelector("#exportButton");
const importButton = document.querySelector("#importButton");
const importInput = document.querySelector("#importInput");
const clearButton = document.querySelector("#clearButton");
const driveClientIdInput = document.querySelector("#driveClientIdInput");
const driveConnectButton = document.querySelector("#driveConnectButton");
const driveRestoreButton = document.querySelector("#driveRestoreButton");
const driveDisconnectButton = document.querySelector("#driveDisconnectButton");
const driveStatus = document.querySelector("#driveStatus");

const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const DRIVE_FOLDER_NAME = "收支管理 PWA 測試備份";
const DRIVE_FILE_NAME = "accounting-pwa-test.json";
const DRIVE_SETTINGS_KEY = "accounting-pwa-test-drive-settings";

let dbPromise;
let driveTokenClient;
let driveAccessToken = "";
let driveTokenExpiresAt = 0;
let driveTokenRequest;
let driveUploadTimer;
let driveUploadInProgress = false;
let driveUploadQueued = false;

function openDatabase() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return dbPromise;
}

async function runTransaction(mode, operation) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, mode);
    const store = transaction.objectStore(STORE_NAME);
    const request = operation(store);

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    transaction.onerror = () => reject(transaction.error);
  });
}

const getAllEntries = () => runTransaction("readonly", (store) => store.getAll());
const addEntry = (entry) => runTransaction("readwrite", (store) => store.add(entry));
const deleteEntry = (id) => runTransaction("readwrite", (store) => store.delete(id));
const clearEntries = () => runTransaction("readwrite", (store) => store.clear());

async function importEntries(entries) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);

    for (const entry of entries) {
      store.put(entry);
    }

    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

function validateImportedEntry(entry) {
  return entry
    && typeof entry.id === "string"
    && entry.id.length > 0
    && typeof entry.title === "string"
    && entry.title.trim().length > 0
    && Number.isInteger(entry.amount)
    && entry.amount > 0
    && typeof entry.createdAt === "string"
    && !Number.isNaN(Date.parse(entry.createdAt));
}

async function replaceEntries(entries) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    store.clear();
    for (const entry of entries) {
      store.put(entry);
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

function normalizeImportedEntries(payload) {
  if (!payload || !Array.isArray(payload.entries)) {
    throw new Error("檔案裡沒有 entries 紀錄清單");
  }

  const entries = payload.entries
    .filter(validateImportedEntry)
    .map((entry) => ({
      id: entry.id,
      title: entry.title.trim(),
      amount: entry.amount,
      createdAt: new Date(entry.createdAt).toISOString(),
    }));

  return {
    entries,
    skipped: payload.entries.length - entries.length,
  };
}

async function buildBackupPayload() {
  const entries = (await getAllEntries()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    entries,
  };
}

function formatMoney(amount) {
  return `NT$${amount.toLocaleString("zh-TW")}`;
}

function formatTime(isoString) {
  return new Intl.DateTimeFormat("zh-TW", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(isoString));
}

async function render() {
  const entries = (await getAllEntries()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const total = entries.reduce((sum, entry) => sum + entry.amount, 0);

  entryList.replaceChildren();
  emptyText.hidden = entries.length > 0;
  totalText.textContent = `共 ${entries.length} 筆 · ${formatMoney(total)}`;

  for (const entry of entries) {
    const item = document.createElement("li");
    item.className = "entry";

    const details = document.createElement("div");
    const title = document.createElement("div");
    title.className = "entry-title";
    title.textContent = entry.title;
    const time = document.createElement("div");
    time.className = "entry-time";
    time.textContent = formatTime(entry.createdAt);
    details.append(title, time);

    const amount = document.createElement("div");
    amount.className = "entry-amount";
    amount.textContent = formatMoney(entry.amount);

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.textContent = "刪除";
    removeButton.addEventListener("click", async () => {
      await deleteEntry(entry.id);
      message.textContent = `已刪除「${entry.title}」。`;
      await render();
      scheduleDriveUpload();
    });

    item.append(details, amount, removeButton);
    entryList.append(item);
  }
}

function updateNetworkStatus() {
  const online = navigator.onLine;
  networkStatus.textContent = online ? "目前有網路" : "目前離線";
  networkStatus.classList.toggle("badge-offline", !online);
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  const title = titleInput.value.trim();
  const amount = Number(amountInput.value);
  if (!title || !Number.isInteger(amount) || amount <= 0) {
    message.textContent = "請輸入項目和正整數金額。";
    return;
  }

  const entry = {
    id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
    title,
    amount,
    createdAt: new Date().toISOString(),
  };

  await addEntry(entry);
  form.reset();
  titleInput.focus();
  message.textContent = `已儲存「${title}」${formatMoney(amount)}。`;
  await render();
  scheduleDriveUpload();
});

exportButton.addEventListener("click", async () => {
  const payload = await buildBackupPayload();
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const fileName = `accounting-pwa-test-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([blob], fileName, { type: "application/json" });

  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    await navigator.share({ files: [file], title: "PWA 測試資料備份" });
    message.textContent = "已開啟 JSON 分享選單。";
    return;
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
  message.textContent = "已匯出 JSON。";
});

importButton.addEventListener("click", () => {
  importInput.click();
});

importInput.addEventListener("change", async () => {
  const [file] = importInput.files;
  importInput.value = "";
  if (!file) return;

  try {
    const payload = JSON.parse(await file.text());
    const { entries, skipped } = normalizeImportedEntries(payload);

    if (entries.length === 0) {
      throw new Error("沒有可匯入的有效紀錄");
    }

    await importEntries(entries);
    await render();
    message.textContent = skipped > 0
      ? `已匯入 ${entries.length} 筆，略過 ${skipped} 筆無效紀錄。`
      : `已匯入 ${entries.length} 筆紀錄。`;
    scheduleDriveUpload();
  } catch (error) {
    message.textContent = `JSON 匯入失敗：${error.message}`;
  }
});

clearButton.addEventListener("click", async () => {
  if (!confirm("確定要清除全部測試資料嗎？Drive 備份會保留，不會被空資料覆蓋。")) return;
  await clearEntries();
  clearDrivePending();
  message.textContent = "本機測試資料已清除，Drive 備份保留。";
  await render();
});

function loadDriveSettings() {
  try {
    return JSON.parse(localStorage.getItem(DRIVE_SETTINGS_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveDriveSettings(settings) {
  localStorage.setItem(DRIVE_SETTINGS_KEY, JSON.stringify(settings));
}

function setDriveStatus(text) {
  driveStatus.textContent = text;
}

function refreshDriveConnectButton() {
  const settings = loadDriveSettings();
  driveConnectButton.textContent = settings.pendingBackup
    ? "連接並補傳待備份"
    : "連接 Google Drive";
}

function markDrivePending() {
  const settings = loadDriveSettings();
  if (!settings.connected) return;
  saveDriveSettings({
    ...settings,
    pendingBackup: true,
    pendingSince: settings.pendingSince || new Date().toISOString(),
    pendingChangeCount: Number(settings.pendingChangeCount || 0) + 1,
  });
  refreshDriveConnectButton();
}

function clearDrivePending(extra = {}) {
  saveDriveSettings({
    ...loadDriveSettings(),
    ...extra,
    pendingBackup: false,
    pendingSince: "",
    pendingChangeCount: 0,
    lastAutoReconnectError: "",
  });
  refreshDriveConnectButton();
}

function setDrivePendingStatus(detail = "") {
  const settings = loadDriveSettings();
  const count = Number(settings.pendingChangeCount || 0);
  const countText = count > 0 ? `，有 ${count} 次本機變更待備份` : "";
  setDriveStatus(`已存到手機，Drive 待備份${countText}。按「連接並補傳待備份」後會自動上傳，不用再按立即上傳。${detail ? ` ${detail}` : ""}`);
  refreshDriveConnectButton();
}

function getDriveClientId() {
  return driveClientIdInput.value.trim();
}

function validateDriveClientId(clientId) {
  if (!clientId.endsWith(".apps.googleusercontent.com")) {
    throw new Error("請填完整的 OAuth Client ID，結尾應為 .apps.googleusercontent.com");
  }
}

async function waitForGoogleIdentity() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (window.google?.accounts?.oauth2) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Google 登入程式尚未載入，請確認網路後再試");
}

async function requestDriveToken(prompt = "") {
  const clientId = getDriveClientId();
  validateDriveClientId(clientId);
  await waitForGoogleIdentity();

  if (driveTokenRequest) return driveTokenRequest;

  driveTokenRequest = new Promise((resolve, reject) => {
    driveTokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      callback: (response) => {
        driveTokenRequest = null;
        if (response.error) {
          reject(new Error(response.error_description || response.error));
          return;
        }
        driveAccessToken = response.access_token;
        driveTokenExpiresAt = Date.now() + Math.max(0, Number(response.expires_in || 3600) - 60) * 1000;
        resolve(driveAccessToken);
      },
      error_callback: (error) => {
        driveTokenRequest = null;
        reject(new Error(error.message || error.type || "Google 授權失敗"));
      },
    });
    driveTokenClient.requestAccessToken({ prompt });
  });

  return driveTokenRequest;
}

async function ensureDriveToken(interactive = false, allowAutoReconnect = false) {
  if (driveAccessToken && Date.now() < driveTokenExpiresAt) {
    return driveAccessToken;
  }
  if (!interactive && !allowAutoReconnect) return "";

  const settings = loadDriveSettings();
  if (!interactive && allowAutoReconnect) {
    const lastFailureAt = Date.parse(settings.lastAutoReconnectFailedAt || "");
    if (!Number.isNaN(lastFailureAt) && Date.now() - lastFailureAt < 10 * 60 * 1000) {
      return "";
    }
    setDriveStatus("已存到手機，正在自動重新連接 Google Drive…");
  }

  try {
    return await requestDriveToken(settings.connected ? "" : "consent");
  } catch (error) {
    if (!interactive && allowAutoReconnect) {
      saveDriveSettings({
        ...loadDriveSettings(),
        lastAutoReconnectFailedAt: new Date().toISOString(),
        lastAutoReconnectError: error.message,
      });
      return "";
    }
    throw error;
  }
}

async function driveFetch(path, options = {}) {
  const response = await fetch(`https://www.googleapis.com${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${driveAccessToken}`,
      ...(options.headers || {}),
    },
  });

  if (!response.ok) {
    let detail = `${response.status}`;
    try {
      const body = await response.json();
      detail = body.error?.message || detail;
    } catch {
      // Keep the HTTP status as the error detail.
    }
    if (response.status === 401) {
      driveAccessToken = "";
      driveTokenExpiresAt = 0;
    }
    throw new Error(`Google Drive API 失敗：${detail}`);
  }

  return response;
}

async function driveJson(path, options = {}) {
  const response = await driveFetch(path, options);
  return response.json();
}

function escapeDriveQueryValue(value) {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

async function findDriveItem(query) {
  const params = new URLSearchParams({
    q: query,
    spaces: "drive",
    fields: "files(id,name,mimeType,parents,modifiedTime,trashed)",
    pageSize: "10",
  });
  const result = await driveJson(`/drive/v3/files?${params}`);
  return result.files?.[0] || null;
}

async function getDriveItem(fileId) {
  if (!fileId) return null;
  try {
    const item = await driveJson(`/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,parents,modifiedTime,trashed`);
    return item.trashed ? null : item;
  } catch {
    return null;
  }
}

async function ensureDriveFolder() {
  const settings = loadDriveSettings();
  const existingById = await getDriveItem(settings.folderId);
  if (existingById?.mimeType === "application/vnd.google-apps.folder") {
    return existingById;
  }

  const query = `name='${escapeDriveQueryValue(DRIVE_FOLDER_NAME)}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  const existingByName = await findDriveItem(query);
  if (existingByName) {
    saveDriveSettings({ ...settings, folderId: existingByName.id });
    return existingByName;
  }

  const folder = await driveJson("/drive/v3/files?fields=id,name,mimeType,parents,modifiedTime", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: DRIVE_FOLDER_NAME,
      mimeType: "application/vnd.google-apps.folder",
    }),
  });
  saveDriveSettings({ ...loadDriveSettings(), folderId: folder.id });
  return folder;
}

async function findDriveBackupFile(folderId) {
  const settings = loadDriveSettings();
  const existingById = await getDriveItem(settings.fileId);
  if (existingById?.parents?.includes(folderId)) {
    return existingById;
  }

  const query = `name='${escapeDriveQueryValue(DRIVE_FILE_NAME)}' and '${folderId}' in parents and trashed=false`;
  const existingByName = await findDriveItem(query);
  if (existingByName) {
    saveDriveSettings({ ...loadDriveSettings(), fileId: existingByName.id });
  }
  return existingByName;
}

async function uploadDriveBackup(interactive = false, allowAutoReconnect = false) {
  const settings = loadDriveSettings();
  if (!settings.connected && !interactive) return false;

  const token = await ensureDriveToken(interactive, allowAutoReconnect);
  if (!token) {
    setDrivePendingStatus();
    return false;
  }

  if (driveUploadInProgress) {
    driveUploadQueued = true;
    return false;
  }

  driveUploadInProgress = true;
  try {
    setDriveStatus("正在上傳備份到 Google Drive…");
    const folder = await ensureDriveFolder();
    const existingFile = await findDriveBackupFile(folder.id);
    const payload = await buildBackupPayload();
    const content = JSON.stringify(payload, null, 2);
    let file;

    if (existingFile) {
      file = await driveJson(`/upload/drive/v3/files/${encodeURIComponent(existingFile.id)}?uploadType=media&fields=id,name,modifiedTime`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: content,
      });
    } else {
      const formData = new FormData();
      formData.append("metadata", new Blob([JSON.stringify({
        name: DRIVE_FILE_NAME,
        mimeType: "application/json",
        parents: [folder.id],
      })], { type: "application/json" }));
      formData.append("file", new Blob([content], { type: "application/json" }));
      file = await driveJson("/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime", {
        method: "POST",
        body: formData,
      });
    }

    const uploadedAt = new Date().toISOString();
    clearDrivePending({
      connected: true,
      clientId: getDriveClientId(),
      folderId: folder.id,
      fileId: file.id,
      lastUploadedAt: uploadedAt,
      lastAutoReconnectFailedAt: "",
    });
    setDriveStatus(`已自動備份到 Drive「${DRIVE_FOLDER_NAME}/${DRIVE_FILE_NAME}」，共 ${payload.entries.length} 筆，${formatTime(uploadedAt)}。`);
    return true;
  } finally {
    driveUploadInProgress = false;
    if (driveUploadQueued) {
      driveUploadQueued = false;
      scheduleDriveUpload();
    }
  }
}

function scheduleDriveUpload() {
  const settings = loadDriveSettings();
  if (!settings.connected) return;
  markDrivePending();
  clearTimeout(driveUploadTimer);
  driveUploadTimer = setTimeout(() => {
    uploadDriveBackup(false, true).catch((error) => {
      setDrivePendingStatus(`自動備份失敗：${error.message}`);
    });
  }, 800);
}

async function connectDrive() {
  const clientId = getDriveClientId();
  validateDriveClientId(clientId);
  saveDriveSettings({ ...loadDriveSettings(), clientId });
  if (!driveAccessToken || Date.now() >= driveTokenExpiresAt) {
    setDriveStatus("正在開啟 Google 授權…");
    await requestDriveToken(loadDriveSettings().connected ? "" : "consent");
  }
  saveDriveSettings({
    ...loadDriveSettings(),
    connected: true,
    clientId,
    lastAutoReconnectFailedAt: "",
    lastAutoReconnectError: "",
  });
  await uploadDriveBackup(false);
}

async function restoreFromDrive() {
  await ensureDriveToken(true);
  const folder = await ensureDriveFolder();
  const file = await findDriveBackupFile(folder.id);
  if (!file) {
    throw new Error(`Drive 資料夾「${DRIVE_FOLDER_NAME}」裡還沒有 ${DRIVE_FILE_NAME}`);
  }

  const response = await driveFetch(`/drive/v3/files/${encodeURIComponent(file.id)}?alt=media`);
  const payload = await response.json();
  const { entries, skipped } = normalizeImportedEntries(payload);
  if (!confirm(`確定用 Drive 備份取代本機資料嗎？將還原 ${entries.length} 筆。`)) return;

  await replaceEntries(entries);
  clearDrivePending({ connected: true, clientId: getDriveClientId() });
  await render();
  message.textContent = skipped > 0
    ? `已從 Drive 還原 ${entries.length} 筆，略過 ${skipped} 筆無效紀錄。`
    : `已從 Drive 還原 ${entries.length} 筆紀錄。`;
  setDriveStatus(`已從 Drive「${DRIVE_FOLDER_NAME}/${DRIVE_FILE_NAME}」還原。`);
}

driveClientIdInput.addEventListener("change", () => {
  saveDriveSettings({ ...loadDriveSettings(), clientId: getDriveClientId() });
});

driveConnectButton.addEventListener("click", async () => {
  try {
    await connectDrive();
  } catch (error) {
    setDriveStatus(`Google Drive 連接失敗：${error.message}`);
  }
});

driveRestoreButton.addEventListener("click", async () => {
  try {
    if (!getDriveClientId()) throw new Error("請先填 OAuth Client ID");
    saveDriveSettings({ ...loadDriveSettings(), clientId: getDriveClientId(), connected: true });
    await restoreFromDrive();
  } catch (error) {
    setDriveStatus(`Drive 還原失敗：${error.message}`);
  }
});

driveDisconnectButton.addEventListener("click", async () => {
  const token = driveAccessToken;
  driveAccessToken = "";
  driveTokenExpiresAt = 0;
  saveDriveSettings({ ...loadDriveSettings(), connected: false });
  refreshDriveConnectButton();
  setDriveStatus("已中斷 Google Drive 連接；Drive 裡的備份檔保留。");
  if (token && window.google?.accounts?.oauth2?.revoke) {
    window.google.accounts.oauth2.revoke(token, () => {});
  }
});

window.addEventListener("online", () => {
  updateNetworkStatus();
  scheduleDriveUpload();
});
window.addEventListener("offline", updateNetworkStatus);

async function init() {
  updateNetworkStatus();
  const driveSettings = loadDriveSettings();
  driveClientIdInput.value = driveSettings.clientId || "";
  refreshDriveConnectButton();
  if (driveSettings.connected && driveSettings.pendingBackup) {
    setDrivePendingStatus();
  } else if (driveSettings.connected) {
    setDriveStatus(driveSettings.lastUploadedAt
      ? `Drive 已設定，上次備份 ${formatTime(driveSettings.lastUploadedAt)}；新增紀錄後會先存手機，再自動嘗試重新連接並上傳。`
      : "Drive 已設定；新增紀錄後會先存手機，再自動嘗試重新連接並上傳。");
  }

  try {
    await openDatabase();
    storageStatus.textContent = "IndexedDB 可用";
    await render();
  } catch (error) {
    storageStatus.textContent = "IndexedDB 無法使用";
    message.textContent = `本機資料庫開啟失敗：${error.message}`;
  }

  if ("serviceWorker" in navigator) {
    try {
      await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    } catch (error) {
      message.textContent = `離線功能註冊失敗：${error.message}`;
    }
  }
}

init();
