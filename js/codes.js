import { auth } from "./firebase.js";

import {
    getModuleRecords,
    getModuleRecord,
    saveModuleRecord,
    deleteModuleRecord
} from "./db.js";

import {
    showConfirmModal,
    showNotification
} from "./component.js";

import {
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-auth.js";


/* ========================================
   CONFIGURATION
======================================== */

const MODULE_NAME = "scripts";


/* ========================================
   STATE
======================================== */

let allScripts = [];
let editingScriptId = null;

let toolbarInitialized = false;
let authReady = false;
let scriptsInitialized = false;
let lastAuthUid = null;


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
   SCRIPT STORAGE FUNCTIONS (FIRESTORE)
======================================== */

async function getScripts() {
    if (!auth.currentUser) return [];

    const scripts = await getModuleRecords(MODULE_NAME);

    return scripts.sort(
        (a, b) =>
            (b.updatedAt || b.createdAt || 0) -
            (a.updatedAt || a.createdAt || 0)
    );
}

async function getScript(id) {
    if (!auth.currentUser) return null;
    return getModuleRecord(MODULE_NAME, id);
}

async function addScript(script) {
    if (!auth.currentUser) {
        throw new Error("Please sign in before saving Scripts.");
    }
    return saveModuleRecord(MODULE_NAME, script);
}

async function updateScript(script) {
    if (!auth.currentUser) {
        throw new Error("Please sign in before updating Scripts.");
    }
    return saveModuleRecord(MODULE_NAME, {
        ...script,
        updatedAt: Date.now()
    });
}

async function deleteScript(id) {
    if (!auth.currentUser) {
        throw new Error("Please sign in before deleting Scripts.");
    }
    return deleteModuleRecord(MODULE_NAME, id);
}


/* ========================================
   DATE & HTML HELPERS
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
            "P", "DIV", "H1", "H2", "H3", "LI", "BLOCKQUOTE"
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
        "P", "BR", "STRONG", "B", "EM", "I", "U",
        "H1", "H2", "H3", "UL", "OL", "LI", "BLOCKQUOTE"
    ]);

    const blockedTags = new Set([
        "SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "SVG", "MATH", "TEMPLATE"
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

    const text = getFormattedText(temp).replace(/\s+/g, " ").trim();
    if (text.length <= maxLength) return text;
    return text.slice(0, maxLength).trim() + "…";
}


/* ========================================
   EDITOR PARTS & VIEWS
======================================== */

function getEditorParts() {
    const temp = document.createElement("div");
    temp.innerHTML = sanitizeRichContent(scriptContent.innerHTML || "");

    const fullText = getFormattedText(temp);
    const separatorIndex = fullText.indexOf(".");

    if (separatorIndex === -1) {
        return { title: "", contentHTML: "", contentText: "" };
    }

    const title = fullText.slice(0, separatorIndex).trim();

    const walker = document.createTreeWalker(temp, NodeFilter.SHOW_TEXT);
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
        return { title, contentHTML: "", contentText: "" };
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

    const contentHTML = sanitizeRichContent(temp.innerHTML.trim());
    const contentText = getFormattedText(temp).trim();

    return { title, contentHTML, contentText };
}

function getSyncStatus(status) {
    if (status === "synced") return { icon: "✓", text: "Synced" };
    if (status === "error") return { icon: "!", text: "Sync failed" };
    return { icon: "•", text: "Firestore" };
}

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

function createNewScriptEditor() {
    editingScriptId = null;
    scriptContent.innerHTML = "";
    editorMeta.textContent = "New Script";
    showEditor();
    requestAnimationFrame(() => scriptContent.focus());
}

function loadScriptIntoEditor(script) {
    editingScriptId = script.id;

    const title = script.title || "";
    const content = sanitizeRichContent(script.content || "");

    scriptContent.innerHTML = `${escapeHTML(title)}. ${content}`;
    editorMeta.textContent = `Created ${formatScriptDate(script.createdAt)}`;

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
   TOOLBAR, SAVE, LOAD, RENDER
======================================== */

function initializeScriptToolbar() {
    if (toolbarInitialized) return;

    const toolbar = document.getElementById("editor-toolbar-component");
    const headingSelect = document.getElementById("editor-heading");

    if (!toolbar || !scriptContent) return;

    toolbarInitialized = true;
    let savedRange = null;

    function saveSelection() {
        const selection = window.getSelection();
        if (!selection.rangeCount) return;
        const range = selection.getRangeAt(0);
        if (scriptContent.contains(range.commonAncestorContainer)) {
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
        button.addEventListener("mousedown", event => event.preventDefault());
        button.addEventListener("click", () => {
            restoreSelection();
            document.execCommand(button.dataset.command, false, null);
            saveSelection();
            scriptContent.focus();
        });
    });

    if (headingSelect) {
        headingSelect.addEventListener("change", () => {
            restoreSelection();
            const value = headingSelect.value;
            document.execCommand("formatBlock", false, value === "p" ? "P" : value);
            saveSelection();
            scriptContent.focus();
        });
    }
}

async function saveCurrentScript() {
    const { title, contentHTML, contentText } = getEditorParts();

    if (!title) {
        showNotification("Please add a Script title before the first period.");
        return;
    }

    if (!contentText) {
        showNotification("Please add some Script content after the first period.");
        return;
    }

    const now = Date.now();

    try {
        if (editingScriptId) {
            const existing = await getScript(editingScriptId);
            if (!existing) throw new Error("Script not found.");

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

        window.dispatchEvent(new CustomEvent("script-updated"));
        showList();
    } catch (error) {
        console.error("Failed to save Script:", error);
        showNotification("Could not save Script.");
    }
}

async function loadScripts() {
    try {
        allScripts = await getScripts();
        renderScripts();
    } catch (error) {
        console.error("Failed to load Scripts:", error);
    }
}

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
                <h2 class="script-card-title">${escapeHTML(script.title || "Untitled Script")}</h2>
                <span class="script-card-date">${formatScriptDate(script.updatedAt || script.createdAt)}</span>
            </div>
            <p class="script-card-preview">${escapeHTML(getPlainTextPreview(script.content))}</p>
            <div class="script-card-bottom">
                <span class="script-sync-status">
                    <span>${sync.icon}</span>
                    <span>${sync.text}</span>
                </span>
                <div class="script-card-actions">
                    <button class="script-action" data-action="edit" title="Edit" type="button">
                        <i class="fa-solid fa-pen"></i>
                    </button>
                    <button class="script-action delete" data-action="delete" title="Delete" type="button">
                        <i class="fa-solid fa-trash"></i>
                    </button>
                </div>
            </div>
        `;

        card.addEventListener("click", async event => {
            if (event.target.closest(".script-action")) return;
            const current = await getScript(script.id);
            if (current) loadScriptIntoEditor(current);
        });

        card.querySelector('[data-action="edit"]').addEventListener("click", async event => {
            event.stopPropagation();
            const current = await getScript(script.id);
            if (current) loadScriptIntoEditor(current);
        });

        card.querySelector('[data-action="delete"]').addEventListener("click", async event => {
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
                window.dispatchEvent(new CustomEvent("script-updated"));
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
   EVENTS & INITIALIZATION
======================================== */

newScriptButton?.addEventListener("click", createNewScriptEditor);
emptyNewScriptButton?.addEventListener("click", createNewScriptEditor);
backToCodesButton?.addEventListener("click", showList);
saveScriptButton?.addEventListener("click", saveCurrentScript);

window.addEventListener("components-loaded", initializeScriptToolbar);

window.addEventListener("online", async () => {
    if (!authReady || !auth.currentUser) return;
    await loadScripts();
});

onAuthStateChanged(auth, async user => {
    authReady = true;
    const uid = user?.uid || null;
    if (uid === lastAuthUid && scriptsInitialized) return;
    lastAuthUid = uid;

    try {
        await loadScripts();
        scriptsInitialized = true;
    } catch (error) {
        console.error("Codes authentication initialization failed:", error);
    }
});

document.addEventListener("DOMContentLoaded", async () => {
    initializeScriptToolbar();

    if (!scriptsInitialized && auth.currentUser) {
        await loadScripts();
        scriptsInitialized = true;
    }
});