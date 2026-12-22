
import {
    loadModuleRecords,
    saveModuleRecord,
    deleteModuleRecord
} from "./db.js";

import { auth } from "./firebase.js";

import {
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-auth.js";

import {
    showConfirmModal,
    showNotification
} from "./component.js";

/* ========================================
   CONFIGURATION
======================================== */

const MODULE_NAME = "journals";

/* ========================================
   DOM ELEMENTS
======================================== */

const elements = {
    journalView: document.getElementById("journal-list"),
    editorView: document.getElementById("journal-editor"),
    readerView: document.getElementById("journal-reader"),

    entriesContainer: document.getElementById("entries-container"),

    titleInput: document.getElementById("entry-title"),
    contentInput: document.getElementById("entry-content"),
    editorTitle: document.getElementById("editor-title"),

    readerTitle: document.getElementById("reader-title"),
    readerContent: document.getElementById("reader-body"),
    readerDate: document.getElementById("reader-meta"),

    saveButton: document.getElementById("save-entry-button"),
    newEntryButton: document.getElementById("new-entry-button"),

    backButton: document.getElementById("back-to-journal"),
    readerBackButton: document.getElementById("back-from-reader"),
    readerEditButton: document.getElementById("edit-from-reader"),

    emptyNewEntryButton: document.getElementById("empty-new-entry-button"),

    editorMeta: document.getElementById("editor-meta"),

    monthMenu: document.getElementById("journal-month-menu"),
    monthButton: document.getElementById("journal-month-button"),
    monthSelect: document.getElementById("journal-month-select"),
    yearSelect: document.getElementById("journal-year-select"),
    allMonthsButton: document.getElementById("journal-all-months"),
    sortSelect: document.getElementById("journal-sort-filter")
};

/* ========================================
   STATE
======================================== */

let entries = [];
let currentEntry = null;

let selectedMonth = "all";
let selectedYear = "all";

let editorInitialized = false;
let isInitialized = false;
let isLoading = false;

let lastAuthUid = null;

/* ========================================
   HELPERS
======================================== */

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

    if (Number.isNaN(date.getTime())) {
        return "Unknown date";
    }

    return date.toLocaleDateString("en-US", {
        day: "numeric",
        month: "long",
        year: "numeric"
    });
}

function formatTime(timestamp) {
    const date = new Date(timestamp);

    if (Number.isNaN(date.getTime())) {
        return "";
    }

    return date.toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit"
    });
}

function getEntryDate(entry) {
    return Number(entry.updatedAt || entry.createdAt) || Date.now();
}

const MONTH_NAMES = [
    "January", "February", "March", "April",
    "May", "June", "July", "August",
    "September", "October", "November", "December"
];

/* ========================================
   DATE FILTERS
======================================== */

function populateDateFilters() {
    if (!elements.monthSelect || !elements.yearSelect) {
        return;
    }

    const years = [
        ...new Set(
            entries.map(entry =>
                new Date(getEntryDate(entry)).getFullYear()
            ).filter(year => Number.isFinite(year))
        )
    ].sort((a, b) => b - a);

    const previousMonth = selectedMonth;
    const previousYear = selectedYear;

    elements.monthSelect.innerHTML = `
        <option value="all">All Months</option>

        ${MONTH_NAMES.map((month, index) => `
            <option value="${index}">${month}</option>
        `).join("")}
    `;

    elements.yearSelect.innerHTML = `
        <option value="all">All Years</option>

        ${years.map(year => `
            <option value="${year}">${year}</option>
        `).join("")}
    `;

    selectedMonth = previousMonth;

    selectedYear = years.includes(Number(previousYear))
        ? previousYear
        : "all";

    elements.monthSelect.value = selectedMonth;
    elements.yearSelect.value = selectedYear;

    updateMonthButtonLabel();
}

function updateMonthButtonLabel() {
    if (!elements.monthButton) return;

    let label = "All Months";

    if (selectedMonth !== "all") {
        label = MONTH_NAMES[Number(selectedMonth)];
    }

    if (selectedYear !== "all") {
        label += ` ${selectedYear}`;
    }

    if (selectedMonth === "all" && selectedYear !== "all") {
        label = `All Months · ${selectedYear}`;
    }

    elements.monthButton.innerHTML = `
        ${escapeHTML(label)}
        <i class="fa-solid fa-chevron-down"></i>
    `;
}

function resetDateFilters() {
    selectedMonth = "all";
    selectedYear = "all";

    if (elements.monthSelect) {
        elements.monthSelect.value = "all";
    }

    if (elements.yearSelect) {
        elements.yearSelect.value = "all";
    }

    updateMonthButtonLabel();

    elements.monthMenu?.classList.add("hidden");

    renderEntries();
}

function getFilteredEntries() {
    let filtered = [...entries];

    if (selectedMonth !== "all") {
        filtered = filtered.filter(entry =>
            new Date(getEntryDate(entry)).getMonth() ===
            Number(selectedMonth)
        );
    }

    if (selectedYear !== "all") {
        filtered = filtered.filter(entry =>
            new Date(getEntryDate(entry)).getFullYear() ===
            Number(selectedYear)
        );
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

/* ========================================
   RICH CONTENT SANITIZATION
======================================== */

function sanitizeRichContent(html = "") {
    const template = document.createElement("template");

    template.innerHTML = String(html);

    const allowedTags = new Set([
        "P", "BR", "B", "STRONG", "I", "EM",
        "U", "S", "UL", "OL", "LI",
        "BLOCKQUOTE", "H2", "H3", "A",
        "DIV", "SPAN"
    ]);

    const cleanNode = node => {
        [...node.childNodes].forEach(child => {

            if (child.nodeType === Node.COMMENT_NODE) {
                child.remove();
                return;
            }

            if (child.nodeType !== Node.ELEMENT_NODE) {
                return;
            }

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

            if (
                child.tagName === "A" &&
                child.hasAttribute("href")
            ) {
                child.setAttribute("target", "_blank");
                child.setAttribute("rel", "noopener noreferrer");
            }

            cleanNode(child);
        });
    };

    cleanNode(template.content);

    return template.innerHTML;
}

/* ========================================
   VIEW MANAGEMENT
======================================== */

function setView(view) {
    elements.journalView?.classList.toggle(
        "hidden",
        view !== "journal"
    );

    elements.editorView?.classList.toggle(
        "hidden",
        view !== "editor"
    );

    elements.readerView?.classList.toggle(
        "hidden",
        view !== "reader"
    );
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
        elements.contentInput.innerHTML =
            sanitizeRichContent(entry?.content || "");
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
        elements.readerTitle.textContent =
            entry.title || "Untitled";
    }

    if (elements.readerDate) {
        const date = getEntryDate(entry);

        elements.readerDate.textContent =
            `${formatDate(date)} · ${formatTime(date)}`;
    }

    if (elements.readerContent) {
        elements.readerContent.innerHTML =
            sanitizeRichContent(entry.content || "");
    }

    setView("reader");
}

/* ========================================
   JOURNAL ENTRY RENDERING
======================================== */

function getSyncLabel(entry) {
    if (entry.syncStatus === "error") {
        return "Sync failed";
    }

    return "Saved";
}

function renderEntries() {
    if (!elements.entriesContainer) return;

    const filtered = getFilteredEntries();

    if (!filtered.length) {
        elements.entriesContainer.innerHTML = `
            <div class="empty-state">
                <div class="empty-icon">
                    <i class="fa-regular fa-book-open"></i>
                </div>

                <h2>No journal entries found</h2>

                <p>
                    Start writing your first entry.
                </p>

                <button
                    class="primary-button"
                    id="empty-new-entry-button"
                    type="button"
                >
                    <i class="fa-solid fa-plus"></i>
                    New Entry
                </button>
            </div>
        `;

        return;
    }

    elements.entriesContainer.innerHTML = filtered.map(entry => {

        const status = entry.syncStatus || "synced";

        const statusClass =
            status === "error" ? "error" : "synced";

        const statusIcon =
            status === "error"
                ? "fa-circle-exclamation"
                : "fa-check";

        return `
            <article
                class="entry-card"
                data-id="${escapeHTML(entry.id)}"
            >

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

                        <button
                            class="entry-action"
                            type="button"
                            data-action="open"
                            data-id="${escapeHTML(entry.id)}"
                        >
                            Read
                        </button>

                        <button
                            class="entry-action"
                            type="button"
                            data-action="edit"
                            data-id="${escapeHTML(entry.id)}"
                        >
                            Edit
                        </button>

                        <button
                            class="entry-action"
                            type="button"
                            data-action="delete"
                            data-id="${escapeHTML(entry.id)}"
                        >
                            Delete
                        </button>

                    </div>

                </div>

                <div class="entry-card-content">
                    ${sanitizeRichContent(entry.content || "")}
                </div>

                <span
                    class="entry-sync-status ${statusClass}"
                    title="${escapeHTML(getSyncLabel(entry))}"
                >
                    <i class="fa-solid ${statusIcon}"></i>
                </span>

            </article>
        `;

    }).join("");
}

/* ========================================
   LOAD JOURNAL ENTRIES
======================================== */

async function loadEntries() {
    if (isLoading) return;

    isLoading = true;

    try {
        const records = await loadModuleRecords(MODULE_NAME);

        entries = Array.isArray(records)
            ? records
            : [];

        populateDateFilters();

        renderEntries();

    } catch (error) {
        console.error("Journal loading failed:", error);

        showNotification("Unable to load journal entries.");

    } finally {
        isLoading = false;
    }
}

/* ========================================
   SAVE JOURNAL ENTRY
======================================== */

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
        updatedAt: now
    };

    try {
        await saveModuleRecord(MODULE_NAME, entry);

        showNotification("Journal entry saved.");

        window.dispatchEvent(
            new CustomEvent("journal-updated")
        );

        await loadEntries();

        showJournal();

    } catch (error) {
        console.error("Journal save failed:", error);

        showNotification("Unable to save entry.");
    }
}

/* ========================================
   DELETE JOURNAL ENTRY
======================================== */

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

        window.dispatchEvent(
            new CustomEvent("journal-updated")
        );

        await loadEntries();

        showJournal();

    } catch (error) {
        console.error("Journal deletion failed:", error);

        showNotification("Unable to delete entry.");
    }
}

/* ========================================
   EDITOR TOOLBAR
======================================== */

function initializeEditorToolbar() {
    if (editorInitialized || !elements.contentInput) {
        return;
    }

    editorInitialized = true;

    document.querySelectorAll("[data-editor-command]")
        .forEach(button => {

            button.addEventListener("click", () => {

                const command = button.dataset.editorCommand;

                elements.contentInput.focus();

                if (command === "createLink") {
                    const url = prompt("Enter link URL:");

                    if (url) {
                        document.execCommand(
                            command,
                            false,
                            url
                        );
                    }

                } else {
                    document.execCommand(
                        command,
                        false,
                        null
                    );
                }
            });
        });
}

/* ========================================
   JOURNAL EVENTS
======================================== */

function initializeEvents() {

    elements.newEntryButton?.addEventListener(
        "click",
        () => showEditor()
    );

    elements.emptyNewEntryButton?.addEventListener(
        "click",
        () => showEditor()
    );

    elements.saveButton?.addEventListener(
        "click",
        saveCurrentEntry
    );

    elements.backButton?.addEventListener(
        "click",
        showJournal
    );

    elements.readerBackButton?.addEventListener(
        "click",
        showJournal
    );

    /* DATE FILTERS */

    elements.monthSelect?.addEventListener(
        "change",
        () => {
            selectedMonth = elements.monthSelect.value;

            updateMonthButtonLabel();

            renderEntries();
        }
    );

    elements.yearSelect?.addEventListener(
        "change",
        () => {
            selectedYear = elements.yearSelect.value;

            updateMonthButtonLabel();

            renderEntries();
        }
    );

    elements.allMonthsButton?.addEventListener(
        "click",
        resetDateFilters
    );

    elements.monthButton?.addEventListener(
        "click",
        event => {
            event.stopPropagation();

            elements.monthMenu?.classList.toggle("hidden");
        }
    );

    document.addEventListener("click", event => {
        if (!event.target.closest(".month-filter")) {
            elements.monthMenu?.classList.add("hidden");
        }
    });

    /* READER */

    elements.readerEditButton?.addEventListener(
        "click",
        () => {
            if (currentEntry) {
                showEditor(currentEntry);
            }
        }
    );

    /* SORTING */

    elements.sortSelect?.addEventListener(
        "change",
        renderEntries
    );

    /* ENTRY ACTIONS */

    elements.entriesContainer?.addEventListener(
        "click",
        event => {

            const button = event.target.closest("[data-action]");

            if (!button) return;

            const { action, id } = button.dataset;

            const entry = entries.find(
                item => String(item.id) === String(id)
            );

            if (!entry) return;

            if (action === "open") {
                showReader(entry);
            }

            if (action === "edit") {
                showEditor(entry);
            }

            if (action === "delete") {
                removeEntry(id);
            }
        }
    );
}

/* ========================================
   INITIALIZATION
======================================== */

async function initializeJournal() {
    if (isInitialized) return;

    isInitialized = true;

    initializeEvents();

    initializeEditorToolbar();

    setView("journal");

    if (auth.currentUser) {
        await loadEntries();
    }
}

/* ========================================
   FIREBASE AUTHENTICATION
======================================== */

onAuthStateChanged(auth, async user => {

    const uid = user?.uid || null;

    if (uid === lastAuthUid) return;

    lastAuthUid = uid;

    if (!uid) {
        entries = [];

        currentEntry = null;

        renderEntries();

        setView("journal");

        return;
    }

    await loadEntries();
});

/* ========================================
   DOM READY
======================================== */

if (document.readyState === "loading") {

    document.addEventListener(
        "DOMContentLoaded",
        initializeJournal,
        { once: true }
    );

} else {
    initializeJournal();
}

/* ========================================
   EDITOR COMPONENT EVENTS
======================================== */

window.addEventListener(
    "components-loaded",
    initializeEditorToolbar
);
