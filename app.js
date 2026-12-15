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

let dbPromise;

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
});

exportButton.addEventListener("click", async () => {
  const entries = (await getAllEntries()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const payload = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    entries,
  };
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
    const skipped = payload.entries.length - entries.length;

    if (entries.length === 0) {
      throw new Error("沒有可匯入的有效紀錄");
    }

    await importEntries(entries);
    await render();
    message.textContent = skipped > 0
      ? `已匯入 ${entries.length} 筆，略過 ${skipped} 筆無效紀錄。`
      : `已匯入 ${entries.length} 筆紀錄。`;
  } catch (error) {
    message.textContent = `JSON 匯入失敗：${error.message}`;
  }
});

clearButton.addEventListener("click", async () => {
  if (!confirm("確定要清除全部測試資料嗎？")) return;
  await clearEntries();
  message.textContent = "測試資料已清除。";
  await render();
});

window.addEventListener("online", updateNetworkStatus);
window.addEventListener("offline", updateNetworkStatus);

async function init() {
  updateNetworkStatus();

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
