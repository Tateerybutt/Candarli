
import { auth, db as firestoreDB } from "./firebase.js";

import {
    showConfirmModal,
    showNotification
} from "./component.js";

import {
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-auth.js";

import {
    collection,
    doc,
    getDocs,
    setDoc,
    deleteDoc
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-firestore.js";


/* ========================================
   CONFIGURATION
======================================== */

const DB_NAME = "çandarli";
const DB_VERSION = 12;

const SCRIPTS_STORE = "scripts";
const QUEUE_STORE = "scriptsSyncQueue";

const MODULE_NAME = "scripts";


/* ========================================
   STATE
======================================== */

let localDB = null;
let openingDatabase = null;

let allScripts = [];
let editingScriptId = null;

let toolbarInitialized = false;
let authReady = false;
let syncInProgress = false;
let scriptsInitialized = false;


/* ========================================
   DOM
======================================== */

const codesList = document.getElementById("codes-list");
const codesEditor = document.getElementById("codes-editor");
const scriptsContainer = document.getElementById("scripts-container");
const codesEmptyState = document.getElementById("codes-empty-state");

const newScriptButton = document.getElementById("new-script-button");
const emptyNewScriptButton = document.getElementById("empty-new-script-button");
const backToCodesButton = document.getElementById("back-to-codes");
const saveScriptButton = document.getElementById("save-script-button");

const scriptContent = document.getElementById("script-content");
const editorMeta = document.getElementById("codes-editor-meta");


/* ========================================
   DATABASE
======================================== */

function openDatabase() {
    if (localDB) return Promise.resolve(localDB);
    if (openingDatabase) return openingDatabase;

    openingDatabase = new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onsuccess = event => {
            localDB = event.target.result;

            localDB.onversionchange = () => {
                localDB.close();
                localDB = null;
                openingDatabase = null;
            };

            if (
                !localDB.objectStoreNames.contains(SCRIPTS_STORE) ||
                !localDB.objectStoreNames.contains(QUEUE_STORE)
            ) {
                localDB.close();
                localDB = null;

                reject(
                    new Error(
                        "Scripts IndexedDB stores are missing. Existing database was not modified."
                    )
                );

                return;
            }

            resolve(localDB);
        };

        request.onerror = () => reject(request.error);

        request.onblocked = () => {
            console.warn("Close other Çandarli tabs to open Codes.");
        };
    });

    openingDatabase = openingDatabase.finally(() => {
        openingDatabase = null;
    });

    return openingDatabase;
}


function transactionDone(transaction) {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
    });
}


async function getAllFromStore(storeName) {
    await openDatabase();

    return new Promise((resolve, reject) => {
        const transaction = localDB.transaction(storeName, "readonly");
        const request = transaction.objectStore(storeName).getAll();

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}


async function putInStore(storeName, record) {
    await openDatabase();

    const transaction = localDB.transaction(storeName, "readwrite");

    transaction.objectStore(storeName).put(record);

    await transactionDone(transaction);
}


async function removeFromStore(storeName, id) {
    await openDatabase();

    const transaction = localDB.transaction(storeName, "readwrite");

    transaction.objectStore(storeName).delete(id);

    await transactionDone(transaction);
}


async function getLocalScript(id) {
    const scripts = await getAllFromStore(SCRIPTS_STORE);

    return scripts.find(script => script.id === id) || null;
}


/* ========================================
   QUEUE
======================================== */

function createQueueId(userId, scriptId) {
    return `${userId}:${scriptId}`;
}


async function queueScriptOperation(user, script, type) {
    const queueId = createQueueId(user.uid, script.id);

    const operation = {
        id: queueId,
        userId: user.uid,
        recordId: script.id,
        type,
        createdAt: Date.now()
    };

    if (type === "save") {
        operation.record = {
            ...script,
            userId: user.uid,
            syncStatus: "pending"
        };
    }

    await putInStore(QUEUE_STORE, operation);
}


async function removeQueueOperation(userId, scriptId) {
    await removeFromStore(
        QUEUE_STORE,
        createQueueId(userId, scriptId)
    );
}


/* ========================================
   FIRESTORE SYNC
======================================== */

async function syncScripts() {
    if (syncInProgress || !navigator.onLine || !authReady) {
        return;
    }

    const user = auth.currentUser;

    if (!user) return;

    syncInProgress = true;

    try {
        const queue = await getAllFromStore(QUEUE_STORE);

        const operations = queue
            .filter(item => item.userId === user.uid)
            .sort(
                (a, b) =>
                    (a.createdAt || 0) - (b.createdAt || 0)
            );

        for (const operation of operations) {
            if (
                !navigator.onLine ||
                auth.currentUser?.uid !== user.uid
            ) {
                break;
            }

            try {
                const reference = doc(
                    firestoreDB,
                    "users",
                    user.uid,
                    MODULE_NAME,
                    operation.recordId
                );

                if (operation.type === "save") {
                    const record = { ...operation.record };

                    delete record.userId;
                    delete record.syncStatus;

                    await setDoc(reference, record);

                    const current = await getLocalScript(
                        operation.recordId
                    );

                    if (
                        current &&
                        current.updatedAt ===
                        operation.record.updatedAt
                    ) {
                        await putInStore(SCRIPTS_STORE, {
                            ...current,
                            syncStatus: "synced"
                        });

                        window.dispatchEvent(
                            new CustomEvent(
                                "script-sync-status-changed",
                                {
                                    detail: {
                                        id: operation.recordId,
                                        syncStatus: "synced"
                                    }
                                }
                            )
                        );
                    }

                } else if (operation.type === "delete") {
                    await deleteDoc(reference);
                }

                await removeFromStore(
                    QUEUE_STORE,
                    operation.id
                );

            } catch (error) {
                console.error("Script sync failed:", error);
                break;
            }
        }

    } finally {
        syncInProgress = false;
    }
}


/* ========================================
   LOAD FROM FIRESTORE
======================================== */

async function loadScriptsFromFirestore() {
    const user = auth.currentUser;

    if (!user || !navigator.onLine) return;

    try {
        const reference = collection(
            firestoreDB,
            "users",
            user.uid,
            MODULE_NAME
        );

        const snapshot = await getDocs(reference);

        const queue = await getAllFromStore(QUEUE_STORE);

        const pendingIds = new Set(
            queue
                .filter(item => item.userId === user.uid)
                .map(item => item.recordId)
        );

        for (const document of snapshot.docs) {
            if (pendingIds.has(document.id)) continue;

            const cloudScript = {
                ...document.data(),
                id: document.id,
                userId: user.uid,
                syncStatus: "synced"
            };

            const localScript = await getLocalScript(document.id);

            // Never overwrite a newer local edit.
            if (
                localScript &&
                localScript.syncStatus === "pending"
            ) {
                continue;
            }

            await putInStore(SCRIPTS_STORE, cloudScript);
        }

    } catch (error) {
        console.error("Could not load Scripts from Firestore:", error);
    }
}


/* ========================================
   SCRIPT STORAGE FUNCTIONS
======================================== */

async function getScripts() {
    const user = auth.currentUser;

    const scripts = await getAllFromStore(SCRIPTS_STORE);

    return scripts
        .filter(script =>
            !script.userId ||
            !user ||
            script.userId === user.uid
        )
        .sort(
            (a, b) =>
                (b.updatedAt || b.createdAt || 0) -
                (a.updatedAt || a.createdAt || 0)
        );
}


async function getScript(id) {
    const script = await getLocalScript(id);

    if (!script) return null;

    const user = auth.currentUser;

    if (
        script.userId &&
        user &&
        script.userId !== user.uid
    ) {
        return null;
    }

    return script;
}


async function addScript(script) {
    const user = auth.currentUser;

    if (!user) {
        throw new Error("Please sign in before saving Scripts.");
    }

    const savedScript = {
        ...script,
        userId: user.uid,
        syncStatus: "pending"
    };

    await putInStore(SCRIPTS_STORE, savedScript);

    await queueScriptOperation(user, savedScript, "save");

    void syncScripts();

    return savedScript;
}


async function updateScript(script) {
    const user = auth.currentUser;

    if (!user) {
        throw new Error("Please sign in before updating Scripts.");
    }

    const savedScript = {
        ...script,
        userId: user.uid,
        syncStatus: "pending",
        updatedAt: Date.now()
    };

    await putInStore(SCRIPTS_STORE, savedScript);

    await queueScriptOperation(user, savedScript, "save");

    void syncScripts();

    return savedScript;
}


async function deleteScript(id) {
    const user = auth.currentUser;

    if (!user) {
        throw new Error("Please sign in before deleting Scripts.");
    }

    await queueScriptOperation(
        user,
        { id },
        "delete"
    );

    await removeFromStore(SCRIPTS_STORE, id);

    void syncScripts();

    return true;
}


/* ========================================
   DATE
======================================== */

function formatScriptDate(timestamp) {
    if (!timestamp) return "";

    return new Date(timestamp).toLocaleString([], {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit"
    });
}


/* ========================================
   HTML HELPERS
======================================== */

function escapeHTML(value = "") {
    return String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}


function getFormattedText(element) {
    let result = "";

    element.childNodes.forEach(node => {
        if (node.nodeType === Node.TEXT_NODE) {
            result += node.textContent;
            return;
        }

        if (node.nodeType !== Node.ELEMENT_NODE) return;

        const tag = node.tagName;

        if (tag === "BR") {
            result += "\n";
            return;
        }

        const isBlock = [
            "P",
            "DIV",
            "H1",
            "H2",
            "H3",
            "LI",
            "BLOCKQUOTE"
        ].includes(tag);

        result += getFormattedText(node);

        if (isBlock) {
            result += "\n";
        }
    });

    return result;
}


function sanitizeRichContent(html = "") {
    const temp = document.createElement("div");

    temp.innerHTML = html;

    const allowedTags = new Set([
        "P",
        "BR",
        "STRONG",
        "B",
        "EM",
        "I",
        "U",
        "H1",
        "H2",
        "H3",
        "UL",
        "OL",
        "LI",
        "BLOCKQUOTE"
    ]);

    const blockedTags = new Set([
        "SCRIPT",
        "STYLE",
        "IFRAME",
        "OBJECT",
        "EMBED",
        "SVG",
        "MATH",
        "TEMPLATE"
    ]);

    Array.from(temp.querySelectorAll("*")).forEach(element => {
        if (!temp.contains(element)) return;

        const tag = element.tagName;

        if (blockedTags.has(tag)) {
            element.remove();
            return;
        }

        if (tag === "DIV") {
            const paragraph = document.createElement("p");

            while (element.firstChild) {
                paragraph.appendChild(element.firstChild);
            }

            element.replaceWith(paragraph);
            return;
        }

        if (!allowedTags.has(tag)) {
            element.replaceWith(...element.childNodes);
            return;
        }

        Array.from(element.attributes).forEach(attribute => {
            element.removeAttribute(attribute.name);
        });
    });

    return temp.innerHTML;
}


function getPlainTextPreview(content, maxLength = 130) {
    const temp = document.createElement("div");

    temp.innerHTML = content || "";

    const text = getFormattedText(temp)
        .replace(/\s+/g, " ")
        .trim();

    if (text.length <= maxLength) return text;

    return text.slice(0, maxLength).trim() + "…";
}


/* ========================================
   EDITOR PARTS
======================================== */

function getEditorParts() {
    const temp = document.createElement("div");

    temp.innerHTML = sanitizeRichContent(
        scriptContent.innerHTML || ""
    );

    const fullText = getFormattedText(temp);

    const separatorIndex = fullText.indexOf(".");

    if (separatorIndex === -1) {
        return {
            title: "",
            contentHTML: "",
            contentText: ""
        };
    }

    const title = fullText
        .slice(0, separatorIndex)
        .trim();

    const walker = document.createTreeWalker(
        temp,
        NodeFilter.SHOW_TEXT
    );

    let currentNode = null;
    let periodOffset = -1;

    while ((currentNode = walker.nextNode())) {
        const index = currentNode.nodeValue.indexOf(".");

        if (index !== -1) {
            periodOffset = index;
            break;
        }
    }

    if (!currentNode || periodOffset === -1) {
        return {
            title,
            contentHTML: "",
            contentText: ""
        };
    }

    const range = document.createRange();

    range.setStart(temp, 0);
    range.setEnd(currentNode, periodOffset + 1);

    range.deleteContents();

    while (
        temp.firstChild &&
        temp.firstChild.nodeType === Node.TEXT_NODE &&
        /^\s*$/.test(temp.firstChild.nodeValue)
    ) {
        temp.removeChild(temp.firstChild);
    }

    const contentHTML = sanitizeRichContent(
        temp.innerHTML.trim()
    );

    const contentText = getFormattedText(temp).trim();

    return {
        title,
        contentHTML,
        contentText
    };
}


/* ========================================
   SYNC STATUS
======================================== */

function getSyncStatus(status) {
    if (status === "synced") {
        return {
            icon: "✓",
            text: "Synced"
        };
    }

    if (status === "pending") {
        return {
            icon: "↻",
            text: "Waiting to sync"
        };
    }

    if (status === "error") {
        return {
            icon: "!",
            text: "Sync failed"
        };
    }

    return {
        icon: "•",
        text: "Sync status unknown"
    };
}


/* ========================================
   VIEWS
======================================== */

function showList() {
    codesList.classList.remove("hidden");
    codesEditor.classList.add("hidden");

    editingScriptId = null;

    loadScripts();
}


function showEditor() {
    codesList.classList.add("hidden");
    codesEditor.classList.remove("hidden");
}


/* ========================================
   EDITOR
======================================== */

function createNewScriptEditor() {
    editingScriptId = null;

    scriptContent.innerHTML = "";

    editorMeta.textContent = "New Script";

    showEditor();

    requestAnimationFrame(() => {
        scriptContent.focus();
    });
}


function loadScriptIntoEditor(script) {
    editingScriptId = script.id;

    const title = script.title || "";

    const content = sanitizeRichContent(
        script.content || ""
    );

    scriptContent.innerHTML = `
        ${escapeHTML(title)}.
        ${content}
    `;

    editorMeta.textContent =
        `Created ${formatScriptDate(script.createdAt)}`;

    showEditor();

    requestAnimationFrame(() => {
        scriptContent.focus();

        const selection = window.getSelection();

        const range = document.createRange();

        range.selectNodeContents(scriptContent);
        range.collapse(false);

        selection.removeAllRanges();
        selection.addRange(range);
    });
}


/* ========================================
   TOOLBAR
======================================== */

function initializeScriptToolbar() {
    if (toolbarInitialized) return;

    const toolbar = document.getElementById(
        "editor-toolbar-component"
    );

    const headingSelect = document.getElementById(
        "editor-heading"
    );

    if (!toolbar || !scriptContent) return;

    toolbarInitialized = true;

    let savedRange = null;

    function saveSelection() {
        const selection = window.getSelection();

        if (!selection.rangeCount) return;

        const range = selection.getRangeAt(0);

        if (
            scriptContent.contains(
                range.commonAncestorContainer
            )
        ) {
            savedRange = range.cloneRange();
        }
    }

    function restoreSelection() {
        if (!savedRange) return;

        const selection = window.getSelection();

        selection.removeAllRanges();
        selection.addRange(savedRange);
    }

    scriptContent.addEventListener("mouseup", saveSelection);
    scriptContent.addEventListener("keyup", saveSelection);

    toolbar.querySelectorAll("[data-command]").forEach(button => {
        button.addEventListener("mousedown", event => {
            event.preventDefault();
        });

        button.addEventListener("click", () => {
            restoreSelection();

            document.execCommand(
                button.dataset.command,
                false,
                null
            );

            saveSelection();

            scriptContent.focus();
        });
    });

    if (headingSelect) {
        headingSelect.addEventListener("change", () => {
            restoreSelection();

            const value = headingSelect.value;

            document.execCommand(
                "formatBlock",
                false,
                value === "p" ? "P" : value
            );

            saveSelection();

            scriptContent.focus();
        });
    }
}


/* ========================================
   SAVE
======================================== */

async function saveCurrentScript() {
    const parts = getEditorParts();

    const {
        title,
        contentHTML,
        contentText
    } = parts;

    if (!title) {
        showNotification(
            "Please add a Script title before the first period."
        );

        return;
    }

    if (!contentText) {
        showNotification(
            "Please add some Script content after the first period."
        );

        return;
    }

    const now = Date.now();

    try {
        if (editingScriptId) {
            const existing = await getScript(editingScriptId);

            if (!existing) {
                throw new Error("Script not found.");
            }

            await updateScript({
                ...existing,
                title,
                content: contentHTML,
                updatedAt: now
            });

            showNotification("Script updated.");

        } else {
            await addScript({
                id: crypto.randomUUID(),
                title,
                content: contentHTML,
                createdAt: now,
                updatedAt: now
            });

            showNotification("Script saved.");
        }

        showList();

    } catch (error) {
        console.error("Failed to save Script:", error);

        showNotification("Could not save Script.");
    }
}


/* ========================================
   LOAD SCRIPTS
======================================== */

async function loadScripts() {
    try {
        allScripts = await getScripts();

        renderScripts();

    } catch (error) {
        console.error("Failed to load Scripts:", error);
    }
}


/* ========================================
   RENDER
======================================== */

function renderScripts() {
    scriptsContainer.innerHTML = "";

    if (!allScripts.length) {
        scriptsContainer.appendChild(codesEmptyState);

        codesEmptyState.classList.remove("hidden");

        return;
    }

    codesEmptyState.classList.add("hidden");

    allScripts.forEach(script => {
        const card = document.createElement("article");

        card.className = "script-card";

        const sync = getSyncStatus(script.syncStatus);

        card.innerHTML = `
            <div class="script-card-top">
                <h2 class="script-card-title">
                    ${escapeHTML(script.title || "Untitled Script")}
                </h2>

                <span class="script-card-date">
                    ${formatScriptDate(script.updatedAt || script.createdAt)}
                </span>
            </div>

            <p class="script-card-preview">
                ${escapeHTML(getPlainTextPreview(script.content))}
            </p>

            <div class="script-card-bottom">
                <span class="script-sync-status">
                    <span>${sync.icon}</span>
                    <span>${sync.text}</span>
                </span>

                <div class="script-card-actions">
                    <button
                        class="script-action"
                        data-action="edit"
                        title="Edit"
                        type="button"
                    >
                        <i class="fa-solid fa-pen"></i>
                    </button>

                    <button
                        class="script-action delete"
                        data-action="delete"
                        title="Delete"
                        type="button"
                    >
                        <i class="fa-solid fa-trash"></i>
                    </button>
                </div>
            </div>
        `;

        card.addEventListener("click", async event => {
            if (event.target.closest(".script-action")) return;

            const current = await getScript(script.id);

            if (current) {
                loadScriptIntoEditor(current);
            }
        });

        card.querySelector('[data-action="edit"]')
            .addEventListener("click", async event => {
                event.stopPropagation();

                const current = await getScript(script.id);

                if (current) {
                    loadScriptIntoEditor(current);
                }
            });

        const deleteButton = card.querySelector(
            '[data-action="delete"]'
        );

        deleteButton.addEventListener("click", async event => {
            event.preventDefault();
            event.stopPropagation();

            const confirmed = await showConfirmModal({
                title: "Delete this Script?",
                message: "This Script will be permanently deleted.",
                actionText: "Delete"
            });

            if (!confirmed) return;

            try {
                await deleteScript(script.id);

                showNotification("Script deleted.");

                await loadScripts();

            } catch (error) {
                console.error("Failed to delete Script:", error);

                showNotification("Could not delete Script.");
            }
        });

        scriptsContainer.appendChild(card);
    });
}


/* ========================================
   EVENTS
======================================== */

newScriptButton?.addEventListener(
    "click",
    createNewScriptEditor
);

emptyNewScriptButton?.addEventListener(
    "click",
    createNewScriptEditor
);

backToCodesButton?.addEventListener(
    "click",
    showList
);

saveScriptButton?.addEventListener(
    "click",
    saveCurrentScript
);


/* ========================================
   SYNC STATUS EVENTS
======================================== */

window.addEventListener(
    "script-sync-status-changed",
    event => {
        const { id, syncStatus } = event.detail;

        const script = allScripts.find(
            item => item.id === id
        );

        if (!script) return;

        script.syncStatus = syncStatus;

        renderScripts();
    }
);


/* ========================================
   COMPONENTS
======================================== */

window.addEventListener(
    "components-loaded",
    initializeScriptToolbar
);


/* ========================================
   DATABASE EVENTS
======================================== */

window.addEventListener("online", async () => {
    if (!authReady) return;

    await loadScriptsFromFirestore();
    await syncScripts();
    await loadScripts();
});


window.addEventListener("database-ready", async () => {
    if (!authReady) return;

    await loadScriptsFromFirestore();
    await syncScripts();
    await loadScripts();
});


/* ========================================
   AUTHENTICATION
======================================== */

onAuthStateChanged(auth, async user => {
    authReady = true;

    try {
        await openDatabase();

        if (user) {
            await loadScriptsFromFirestore();

            await syncScripts();
        }

        await loadScripts();

        scriptsInitialized = true;

    } catch (error) {
        console.error(
            "Codes authentication initialization failed:",
            error
        );
    }
});


/* ========================================
   INITIALIZATION
======================================== */

document.addEventListener("DOMContentLoaded", async () => {
    try {
        await openDatabase();

        initializeScriptToolbar();

        if (!scriptsInitialized) {
            await loadScripts();
        }

    } catch (error) {
        console.error(
            "Codes initialization failed:",
            error
        );
    }
});
