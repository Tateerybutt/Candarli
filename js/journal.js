
import {
    loadModuleRecords,
    saveModuleRecord,
    deleteModuleRecord
} from "./db.js";

import {
    showConfirmModal,
    showNotification
} from "./component.js";

const MODULE_NAME = "journals";

const elements = {
    journalView: document.getElementById("journalView"),
    editorView: document.getElementById("editorView"),
    readerView: document.getElementById("readerView"),

    // Matches journal.html: id="entries-container"
    entriesContainer: document.getElementById("entries-container"),

    searchInput: document.getElementById("searchInput"),
    sortSelect: document.getElementById("sortSelect"),

    titleInput: document.getElementById("entryTitle"),
    contentInput: document.getElementById("entryContent"),

    editorTitle: document.getElementById("editorTitle"),
    readerTitle: document.getElementById("readerTitle"),
    readerContent: document.getElementById("readerContent"),
    readerDate: document.getElementById("readerDate"),

    saveButton: document.getElementById("saveEntry"),
    newEntryButton: document.getElementById("newEntry"),
    backButton: document.getElementById("backToJournal"),
    cancelButton: document.getElementById("cancelEntry"),
    deleteButton: document.getElementById("deleteEntry"),

    editorMeta: document.getElementById("editorMeta"),
    monthMenu: document.getElementById("monthMenu")
};

let entries = [];
let currentEntry = null;
let activeFilter = "all";
let editorInitialized = false;
let isInitialized = false;
let isLoading = false;

function escapeHTML(value = "") {
    return String(value).replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[character]);
}

function formatDate(timestamp) {
    const date = new Date(timestamp);

    if (Number.isNaN(date.getTime())) return "Unknown date";

    return date.toLocaleDateString("en-US", {
        day: "numeric",
        month: "long",
        year: "numeric"
    });
}

function formatTime(timestamp) {
    const date = new Date(timestamp);

    if (Number.isNaN(date.getTime())) return "";

    return date.toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit"
    });
}

function getEntryDate(entry) {
    return Number(entry.updatedAt || entry.createdAt) || Date.now();
}

function sanitizeRichContent(html = "") {
    const template = document.createElement("template");
    template.innerHTML = String(html);

    const allowedTags = new Set([
        "P", "BR", "B", "STRONG", "I", "EM",
        "U", "S", "UL", "OL", "LI",
        "BLOCKQUOTE", "H2", "H3", "A", "DIV", "SPAN"
    ]);

    const cleanNode = node => {
        [...node.childNodes].forEach(child => {
            if (child.nodeType === Node.COMMENT_NODE) {
                child.remove();
                return;
            }

            if (child.nodeType !== Node.ELEMENT_NODE) return;

            if (!allowedTags.has(child.tagName)) {
                child.replaceWith(...child.childNodes);
                return;
            }

            [...child.attributes].forEach(attribute => {
                if (
                    child.tagName === "A" &&
                    attribute.name === "href"
                ) {
                    const url = attribute.value.trim();

                    if (
                        !url.startsWith("https://") &&
                        !url.startsWith("http://") &&
                        !url.startsWith("mailto:")
                    ) {
                        child.removeAttribute("href");
                    }
                } else {
                    child.removeAttribute(attribute.name);
                }
            });

            if (child.tagName === "A" && child.hasAttribute("href")) {
                child.setAttribute("target", "_blank");
                child.setAttribute("rel", "noopener noreferrer");
            }

            cleanNode(child);
        });
    };

    cleanNode(template.content);
    return template.innerHTML;
}

function getEntryPreview(content = "") {
    const temporary = document.createElement("div");
    temporary.innerHTML = sanitizeRichContent(content);

    return temporary.textContent.trim().slice(0, 150) || "No content";
}

function setView(view) {
    elements.journalView?.classList.toggle("active", view === "journal");
    elements.editorView?.classList.toggle("active", view === "editor");
    elements.readerView?.classList.toggle("active", view === "reader");
}

function getSyncLabel(entry) {
    if (entry.syncStatus === "pending") return "Waiting to sync";
    if (entry.syncStatus === "error") return "Sync failed";
    return "Saved";
}

function showJournal() {
    currentEntry = null;
    setView("journal");
    renderEntries();
}

function showEditor(entry = null) {
    currentEntry = entry;

    if (elements.titleInput) {
        elements.titleInput.value = entry?.title || "";
    }

    if (elements.contentInput) {
        elements.contentInput.innerHTML = sanitizeRichContent(
            entry?.content || ""
        );
    }

    if (elements.editorTitle) {
        elements.editorTitle.textContent = entry
            ? "Edit Entry"
            : "New Entry";
    }

    if (elements.editorMeta) {
        elements.editorMeta.textContent = entry
            ? `Last updated ${formatDate(getEntryDate(entry))}`
            : "A new page in your journal";
    }

    setView("editor");
    elements.titleInput?.focus();
}

function showReader(entry) {
    currentEntry = entry;

    if (elements.readerTitle) {
        elements.readerTitle.textContent = entry.title || "Untitled";
    }

    if (elements.readerDate) {
        const date = getEntryDate(entry);
        elements.readerDate.textContent =
            `${formatDate(date)} · ${formatTime(date)}`;
    }

    if (elements.readerContent) {
        elements.readerContent.innerHTML = sanitizeRichContent(
            entry.content || ""
        );
    }

    setView("reader");
}

async function loadEntries() {
    if (isLoading) return;

    isLoading = true;

    try {
        console.log("Loading journal entries from Firestore...");

        const records = await loadModuleRecords(MODULE_NAME);

        entries = Array.isArray(records) ? records : [];

        console.log(`Journal loaded: ${entries.length} entries`);
        console.log("Journal container:", elements.entriesContainer);

        renderEntries();
    } catch (error) {
        console.error("Journal loading failed:", error);
        showNotification("Unable to load journal entries.");
    } finally {
        isLoading = false;
    }
}

async function saveCurrentEntry() {
    const title = elements.titleInput?.value.trim() || "";

    const content = sanitizeRichContent(
        elements.contentInput?.innerHTML || ""
    );

    if (!title) {
        showNotification("Please enter a title.");
        elements.titleInput?.focus();
        return;
    }

    if (!content.trim()) {
        showNotification("Please write something first.");
        elements.contentInput?.focus();
        return;
    }

    const now = Date.now();

    const entry = {
        ...(currentEntry || {}),
        id: currentEntry?.id || crypto.randomUUID(),
        title,
        content,
        createdAt: currentEntry?.createdAt || now,
        updatedAt: now,
        syncStatus: "pending"
    };

    try {
        await saveModuleRecord(MODULE_NAME, entry);

        showNotification("Journal entry saved.");

        await loadEntries();
        showJournal();
    } catch (error) {
        console.error("Journal save failed:", error);
        showNotification("Unable to save entry.");
    }
}

async function removeEntry(id) {
    const confirmed = await showConfirmModal({
        title: "Delete this journal entry?",
        message: "This action cannot be undone.",
        actionText: "Delete"
    });

    if (!confirmed) return;

    try {
        await deleteModuleRecord(MODULE_NAME, id);

        showNotification("Entry deleted.");

        await loadEntries();
        showJournal();
    } catch (error) {
        console.error("Journal deletion failed:", error);
        showNotification("Unable to delete entry.");
    }
}

function getFilteredEntries() {
    const search = elements.searchInput?.value.toLowerCase().trim() || "";

    let filtered = [...entries];

    if (search) {
        filtered = filtered.filter(entry =>
            `${entry.title || ""} ${getEntryPreview(entry.content)}`
                .toLowerCase()
                .includes(search)
        );
    }

    if (activeFilter !== "all") {
        filtered = filtered.filter(entry => {
            const date = new Date(getEntryDate(entry));

            if (activeFilter === "this-month") {
                const now = new Date();

                return (
                    date.getMonth() === now.getMonth() &&
                    date.getFullYear() === now.getFullYear()
                );
            }

            if (activeFilter === "this-year") {
                return date.getFullYear() === new Date().getFullYear();
            }

            return true;
        });
    }

    const sort = elements.sortSelect?.value || "newest";

    filtered.sort((a, b) => {
        const first = getEntryDate(a);
        const second = getEntryDate(b);

        return sort === "oldest"
            ? first - second
            : second - first;
    });

    return filtered;
}


function renderEntries() {
    if (!elements.entriesContainer) {
        console.error("Journal container not found.");
        return;
    }

    const filtered = getFilteredEntries();

    if (!filtered.length) {
        elements.entriesContainer.innerHTML = `
            <div class="empty-state">
                <div class="empty-icon">
                    <i class="fa-regular fa-book-open"></i>
                </div>
                <h2>No journal entries found</h2>
                <p>Start writing your first entry.</p>
            </div>
        `;
        return;
    }

    elements.entriesContainer.innerHTML = filtered.map(entry => {
        const status = entry.syncStatus || "synced";

        const statusClass =
            status === "pending" ? "pending" :
                status === "error" ? "error" : "synced";

        const statusIcon =
            status === "pending" ? "fa-clock" :
                status === "error" ? "fa-circle-exclamation" :
                    "fa-check";

        return `
            <article class="entry-card" data-id="${escapeHTML(entry.id)}">

                <div class="entry-card-header">

                    <div>
                        <h3 class="entry-card-title">
                            ${escapeHTML(entry.title || "Untitled")}
                        </h3>

                        <p class="entry-card-date">
                            ${formatDate(getEntryDate(entry))}
                        </p>
                    </div>

                    <div class="entry-card-actions">

                        <button class="entry-action"
                            type="button"
                            data-action="open"
                            data-id="${escapeHTML(entry.id)}">
                            Read
                        </button>

                        <button class="entry-action"
                            type="button"
                            data-action="edit"
                            data-id="${escapeHTML(entry.id)}">
                            Edit
                        </button>

                        <button class="entry-action"
                            type="button"
                            data-action="delete"
                            data-id="${escapeHTML(entry.id)}">
                            Delete
                        </button>

                    </div>

                </div>

                <div class="entry-card-content">
                    ${sanitizeRichContent(entry.content || "")}
                </div>

                <span class="entry-sync-status ${statusClass}"
                    title="${escapeHTML(getSyncLabel(entry))}">
                    <i class="fa-solid ${statusIcon}"></i>
                </span>

            </article>
        `;
    }).join("");
}


function initializeEditorToolbar() {
    if (editorInitialized || !elements.contentInput) return;

    editorInitialized = true;

    document.querySelectorAll("[data-editor-command]").forEach(button => {
        button.addEventListener("click", () => {
            const command = button.dataset.editorCommand;

            elements.contentInput.focus();

            if (command === "createLink") {
                const url = prompt("Enter link URL:");

                if (url) {
                    document.execCommand(command, false, url);
                }
            } else {
                document.execCommand(command, false, null);
            }
        });
    });
}

function initializeEvents() {
    elements.newEntryButton?.addEventListener("click", () => showEditor());

    elements.saveButton?.addEventListener("click", saveCurrentEntry);

    elements.cancelButton?.addEventListener("click", showJournal);
    elements.backButton?.addEventListener("click", showJournal);

    elements.deleteButton?.addEventListener("click", () => {
        if (currentEntry) removeEntry(currentEntry.id);
    });

    elements.searchInput?.addEventListener("input", renderEntries);
    elements.sortSelect?.addEventListener("change", renderEntries);

    elements.entriesContainer?.addEventListener("click", event => {
        const button = event.target.closest("[data-action]");
        if (!button) return;

        const { action, id } = button.dataset;
        const entry = entries.find(item => String(item.id) === id);

        if (!entry) return;

        if (action === "open") showReader(entry);
        if (action === "edit") showEditor(entry);
        if (action === "delete") removeEntry(id);
    });

    elements.monthMenu?.addEventListener("click", event => {
        const button = event.target.closest("[data-filter]");
        if (!button) return;

        activeFilter = button.dataset.filter;
        renderEntries();
    });

    window.addEventListener("entry-sync-status-changed", event => {
        const { id, syncStatus } = event.detail || {};

        if (!id) return;

        const entry = entries.find(item => String(item.id) === String(id));

        if (entry) {
            entry.syncStatus = syncStatus;
            renderEntries();
        }
    });
}

async function initializeJournal() {
    if (isInitialized) return;

    isInitialized = true;

    initializeEvents();
    initializeEditorToolbar();

    await loadEntries();
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initializeJournal, {
        once: true
    });
} else {
    initializeJournal();
}

window.addEventListener("database-ready", loadEntries);
window.addEventListener("components-loaded", initializeEditorToolbar);
