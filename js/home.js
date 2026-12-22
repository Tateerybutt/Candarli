
/* ========================================
   ÇANDARLI OS HOME
======================================== */

import { auth } from "./firebase.js";

import {
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-auth.js";

import {
    loadModuleRecords
} from "./db.js";


/* ========================================
   CONFIGURATION
======================================== */

const JOURNAL_MODULE = "journals";
const SCRIPT_MODULE = "scripts";
const COAL_MODULE = "coal";

const DAG_MODULES = Object.freeze({
    transactions: "dag-transactions",
    accounts: "dag-accounts"
});


/* ========================================
   STATE
======================================== */

let homeInitialized = false;
let refreshInProgress = false;
let refreshAgain = false;

let currentUser = null;

let dagTransactions = [];
let dagAccounts = [];


/* ========================================
   SECURITY SETTINGS
======================================== */

const PIN_STORAGE_KEY = "candarli-site-unlocked";

function isSiteUnlocked() {
    return sessionStorage.getItem(PIN_STORAGE_KEY) === "true";
}


/* ========================================
   DOM ELEMENTS
======================================== */

// Greeting and date

const greetingElement =
    document.querySelector("#home-greeting");

const dateElement =
    document.querySelector("#os-date");


// Latest Script

const latestNoteTitle =
    document.querySelector("#latest-note-title");

const latestNotePreview =
    document.querySelector("#latest-note-preview");

const latestNoteDate =
    document.querySelector("#latest-note-date");


// Latest Journal Entry

const furnaceEntryTitle =
    document.querySelector("#furnace-entry-title");

const furnaceEntryPreview =
    document.querySelector("#furnace-entry-preview");

const furnaceEntryDate =
    document.querySelector("#furnace-entry-date");


// Coal Overall Streak

const coalStreakElement =
    document.querySelector("#home-coal-streak");


// Dağ

const dagBalanceElement =
    document.querySelector("#home-dag-balance");

const dagIncomeElement =
    document.querySelector("#home-dag-income");

const dagExpensesElement =
    document.querySelector("#home-dag-expenses");

const dagSavingsElement =
    document.querySelector("#home-dag-savings");


/* ========================================
   FURNACE WIDGET LOCK OVERLAY
======================================== */

function setupCoalWidgetLock() {
    const card = document.querySelector("#home-coal-card");

    if (!card || card.dataset.lockOverlaySetup === "true") {
        return;
    }

    card.dataset.lockOverlaySetup = "true";
    card.dataset.module = "journal";

    const overlay = document.createElement("div");

    overlay.className = "coal-lock-overlay";
    overlay.setAttribute("aria-hidden", "true");

    overlay.innerHTML = `
        <div class="coal-lock-content">
            <i class="fa-solid fa-lock" aria-hidden="true"></i>
            <span>Unlock to view Furnace</span>
        </div>
    `;

    const cardStyles = getComputedStyle(card);
    const rootStyles = getComputedStyle(document.documentElement);

    const isDark =
        document.documentElement.dataset.theme === "dark";

    let background = cardStyles.backgroundColor;

    if (
        !background ||
        background === "transparent" ||
        background === "rgba(0, 0, 0, 0)"
    ) {
        background = isDark ? "#111827" : "#ffffff";
    }

    const textColor =
        rootStyles.getPropertyValue("--text-primary").trim() ||
        (isDark ? "#F9FAFB" : "#111827");

    const mutedColor =
        rootStyles.getPropertyValue("--text-secondary").trim() ||
        (isDark ? "#9CA3AF" : "#6B7280");

    if (cardStyles.position === "static") {
        card.style.position = "relative";
    }

    card.style.overflow = "hidden";

    Object.assign(overlay.style, {
        position: "absolute",
        inset: "0",
        zIndex: "20",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background,
        borderRadius: "inherit",
        cursor: "pointer",
        padding: "20px",
        boxSizing: "border-box"
    });

    const content =
        overlay.querySelector(".coal-lock-content");

    Object.assign(content.style, {
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: "12px",
        color: mutedColor,
        textAlign: "center",
        fontSize: "14px",
        fontWeight: "500"
    });

    const icon = content.querySelector("i");

    Object.assign(icon.style, {
        fontSize: "32px",
        color: textColor
    });

    card.appendChild(overlay);

    function updateLockState() {
        const locked = !isSiteUnlocked();

        overlay.style.display = locked ? "flex" : "none";

        overlay.setAttribute(
            "aria-hidden",
            String(!locked)
        );

        card.classList.toggle(
            "coal-widget-locked",
            locked
        );

        card.setAttribute(
            "aria-label",
            locked
                ? "Furnace widget locked. Unlock to view Furnace."
                : "Furnace widget. Open Furnace."
        );

        icon.className = locked
            ? "fa-solid fa-lock"
            : "fa-solid fa-lock-open";
    }

    updateLockState();

    window.addEventListener(
        "site-lock-state-changed",
        updateLockState
    );

    window.addEventListener(
        "components-loaded",
        updateLockState
    );
}


/* ========================================
   DATE HELPERS
======================================== */

function normalizeDate(timestamp) {
    if (!timestamp) return null;

    let date;

    if (timestamp instanceof Date) {
        date = timestamp;

    } else if (
        typeof timestamp === "object" &&
        typeof timestamp.toDate === "function"
    ) {
        date = timestamp.toDate();

    } else if (
        typeof timestamp === "number"
    ) {
        date = new Date(
            timestamp < 1e12
                ? timestamp * 1000
                : timestamp
        );

    } else if (typeof timestamp === "string") {
        date = new Date(timestamp);

    } else {
        return null;
    }

    return Number.isNaN(date.getTime())
        ? null
        : date;
}


function formatDate(timestamp) {
    const date = normalizeDate(timestamp);

    if (!date) return "";

    return date.toLocaleDateString(undefined, {
        weekday: "long",
        month: "long",
        day: "numeric",
        year: "numeric"
    });
}


function updateDate() {
    if (!dateElement) return;

    dateElement.textContent =
        formatDate(new Date());
}


/* ========================================
   COAL DATE HELPERS
======================================== */

function getCoalDateKey(date = new Date()) {
    const year = date.getFullYear();

    const month = String(
        date.getMonth() + 1
    ).padStart(2, "0");

    const day = String(
        date.getDate()
    ).padStart(2, "0");

    return `${year}-${month}-${day}`;
}


function getCoalJournalDates(journals) {
    const dates = new Set();

    if (!Array.isArray(journals)) {
        return dates;
    }

    journals.forEach(entry => {
        const timestamp =
            entry.createdAt || entry.updatedAt;

        const date = normalizeDate(timestamp);

        if (!date) return;

        dates.add(getCoalDateKey(date));
    });

    return dates;
}


/* ========================================
   COAL PILLAR COMPLETION
======================================== */

function isCoalSalahComplete(record) {
    if (!record?.salah) return false;

    const prayers = [
        "fajr",
        "dhuhr",
        "asr",
        "maghrib",
        "isha"
    ];

    return prayers.every(prayer =>
        record.salah?.[prayer]?.offered === true
    );
}


function isCoalPillarComplete(
    pillar,
    record,
    journalDates,
    dateKey
) {
    switch (pillar) {

        case "salah":
            return isCoalSalahComplete(record);

        case "journal":
            return journalDates.has(dateKey);

        case "reading":
            return record?.reading?.done === true;

        case "turkish":
            return record?.turkish?.done === true;

        case "chess":
            return record?.chess?.done === true;

        default:
            return false;
    }
}


/* ========================================
   GET COAL COMPLETED DATES
======================================== */

function getCoalOverallCompletedDates(
    records,
    journals
) {
    const completedDates = new Set();

    if (!Array.isArray(records)) {
        return completedDates;
    }

    const journalDates =
        getCoalJournalDates(journals);

    const dailyRecords = new Map();

    records.forEach(record => {
        if (!record || record.id === "settings") {
            return;
        }

        const dateKey =
            typeof record.id === "string" &&
                /^\d{4}-\d{2}-\d{2}$/.test(record.id)
                ? record.id
                : typeof record.date === "string" &&
                    /^\d{4}-\d{2}-\d{2}$/.test(record.date)
                    ? record.date
                    : null;

        if (dateKey) {
            dailyRecords.set(dateKey, record);
        }
    });

    const allDates = new Set([
        ...dailyRecords.keys(),
        ...journalDates
    ]);

    const corePillars = [
        "salah",
        "journal",
        "reading",
        "turkish",
        "chess"
    ];

    allDates.forEach(dateKey => {
        const record =
            dailyRecords.get(dateKey);

        const isComplete = corePillars.every(pillar =>
            isCoalPillarComplete(
                pillar,
                record,
                journalDates,
                dateKey
            )
        );

        if (isComplete) {
            completedDates.add(dateKey);
        }
    });

    return completedDates;
}


/* ========================================
   CALCULATE OVERALL COAL STREAK
======================================== */

function calculateCoalOverallStreak(
    completedDates,
    resetDate = null
) {
    if (!(completedDates instanceof Set)) {
        return 0;
    }

    const today = new Date();

    today.setHours(0, 0, 0, 0);

    const todayKey = getCoalDateKey(today);

    // A streak can continue from today,
    // or from yesterday if today is not complete.

    if (!completedDates.has(todayKey)) {
        today.setDate(today.getDate() - 1);
    }

    let streak = 0;

    while (true) {
        const dateKey = getCoalDateKey(today);

        // Do not count dates on or before reset date.
        if (resetDate && dateKey <= resetDate) {
            break;
        }

        if (!completedDates.has(dateKey)) {
            break;
        }

        streak++;

        today.setDate(today.getDate() - 1);
    }

    return streak;
}


/* ========================================
   LOAD COAL OVERALL STREAK
======================================== */

async function loadCoalOverallStreak() {
    if (!coalStreakElement) return;

    try {
        const user = currentUser;

        if (!user) {
            coalStreakElement.textContent = "—";
            return;
        }

        const [coalRecords, journals] = await Promise.all([
            loadModuleRecords(COAL_MODULE),
            loadModuleRecords(JOURNAL_MODULE)
        ]);

        // Prevent stale data from another account
        // being rendered after an account change.

        if (currentUser?.uid !== user.uid) {
            return;
        }

        const safeCoalRecords =
            Array.isArray(coalRecords)
                ? coalRecords
                : [];

        const safeJournals =
            Array.isArray(journals)
                ? journals
                : [];

        const settings = safeCoalRecords.find(
            record => record?.id === "settings"
        );

        const resetDate =
            typeof settings?.overallResetDate === "string"
                ? settings.overallResetDate
                : null;

        const completedDates =
            getCoalOverallCompletedDates(
                safeCoalRecords,
                safeJournals
            );

        const streak =
            calculateCoalOverallStreak(
                completedDates,
                resetDate
            );

        coalStreakElement.textContent =
            String(streak);

    } catch (error) {
        console.error(
            "Failed to load Coal overall streak:",
            error
        );
    }
}


/* ========================================
   USER GREETING
======================================== */

function setupGreeting(user) {
    if (!greetingElement || !user) return;

    const name = user.displayName
        ? user.displayName.trim().split(/\s+/)[0]
        : "friend";

    const hour = new Date().getHours();

    let greetings;

    if (hour >= 6 && hour < 12) {
        greetings = [
            "Good morning",
            "Günaydın",
            "Hello",
            "Merhaba"
        ];

    } else if (hour >= 12 && hour < 18) {
        greetings = [
            "Good afternoon",
            "İyi günler",
            "Hello",
            "Merhaba",
            "Selam"
        ];

    } else if (hour >= 18 && hour < 22) {
        greetings = [
            "Good evening",
            "İyi akşamlar",
            "Hello",
            "Merhaba",
            "Selam"
        ];

    } else {
        greetings = [
            "İyi geceler",
            "Good night",
            "Hello",
            "Merhaba",
            "Still up"
        ];
    }

    const greeting =
        greetings[
        Math.floor(Math.random() * greetings.length)
        ];

    greetingElement.textContent =
        `${greeting}, ${name}.`;
}


/* ========================================
   PLAIN TEXT PREVIEW
======================================== */

function getPlainTextPreview(content, maxLength = 280) {
    const temp = document.createElement("div");

    temp.innerHTML = content || "";

    const text = (
        temp.textContent ||
        temp.innerText ||
        ""
    )
        .replace(/\s+/g, " ")
        .trim();

    if (!text) {
        return "This entry is empty.";
    }

    if (text.length <= maxLength) {
        return text;
    }

    return text.slice(0, maxLength).trim() + "…";
}


/* ========================================
   GET LATEST RECORD
======================================== */

function getLatestRecord(records) {
    if (!Array.isArray(records) || !records.length) {
        return null;
    }

    return [...records].sort((a, b) => {
        const dateA = normalizeDate(
            a.updatedAt || a.createdAt
        )?.getTime() || 0;

        const dateB = normalizeDate(
            b.updatedAt || b.createdAt
        )?.getTime() || 0;

        return dateB - dateA;
    })[0];
}


/* ========================================
   LOAD LATEST SCRIPT
======================================== */

async function loadLatestScript() {
    if (
        !latestNoteTitle &&
        !latestNotePreview &&
        !latestNoteDate
    ) {
        return;
    }

    try {
        const user = currentUser;

        if (!user) return;

        const scripts = await loadModuleRecords(SCRIPT_MODULE);

        if (currentUser?.uid !== user.uid) return;

        const latestScript = getLatestRecord(scripts);

        if (!latestScript) {
            if (latestNoteTitle) {
                latestNoteTitle.textContent = "No Scripts yet";
            }

            if (latestNotePreview) {
                latestNotePreview.textContent =
                    "Your latest Script will appear here.";
            }

            if (latestNoteDate) {
                latestNoteDate.textContent = "Start writing";
            }

            return;
        }

        if (latestNoteTitle) {
            latestNoteTitle.textContent =
                latestScript.title?.trim() ||
                "Untitled Script";
        }

        if (latestNotePreview) {
            latestNotePreview.textContent =
                getPlainTextPreview(latestScript.content);
        }

        if (latestNoteDate) {
            latestNoteDate.textContent = formatDate(
                latestScript.updatedAt ||
                latestScript.createdAt
            );
        }

    } catch (error) {
        console.error(
            "Failed to load latest Script:",
            error
        );
    }
}


/* ========================================
   LOAD LATEST JOURNAL ENTRY
======================================== */

async function loadLatestJournalEntry() {
    if (
        !furnaceEntryTitle &&
        !furnaceEntryPreview &&
        !furnaceEntryDate
    ) {
        return;
    }

    try {
        const user = currentUser;

        if (!user) return;

        const journals = await loadModuleRecords(JOURNAL_MODULE);

        if (currentUser?.uid !== user.uid) return;

        const latestEntry = getLatestRecord(journals);

        if (!latestEntry) {
            if (furnaceEntryTitle) {
                furnaceEntryTitle.textContent =
                    "No entries yet";
            }

            if (furnaceEntryPreview) {
                furnaceEntryPreview.textContent =
                    "Your latest journal entry will appear here.";
            }

            if (furnaceEntryDate) {
                furnaceEntryDate.textContent =
                    "Start journaling";
            }

            return;
        }

        if (furnaceEntryTitle) {
            furnaceEntryTitle.textContent =
                latestEntry.title?.trim() ||
                "Untitled Entry";
        }

        if (furnaceEntryPreview) {
            furnaceEntryPreview.textContent =
                getPlainTextPreview(latestEntry.content);
        }

        if (furnaceEntryDate) {
            furnaceEntryDate.textContent = formatDate(
                latestEntry.updatedAt ||
                latestEntry.createdAt
            );
        }

    } catch (error) {
        console.error(
            "Failed to load latest Journal entry:",
            error
        );
    }
}


/* ========================================
   DAĞ HELPERS
======================================== */

function number(value) {
    const parsed = Number(value);

    return Number.isFinite(parsed)
        ? parsed
        : 0;
}


function money(value) {
    return new Intl.NumberFormat("en-PK", {
        style: "currency",
        currency: "PKR",
        maximumFractionDigits: 0
    }).format(number(value));
}


function parseDagDate(value) {
    if (!value) return null;

    if (
        typeof value === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(value)
    ) {
        const [year, month, day] =
            value.split("-").map(Number);

        const date = new Date(
            year,
            month - 1,
            day
        );

        if (
            date.getFullYear() !== year ||
            date.getMonth() !== month - 1 ||
            date.getDate() !== day
        ) {
            return null;
        }

        return date;
    }

    return normalizeDate(value);
}


function isInCurrentMonth(record) {
    const date = parseDagDate(record.date);

    if (!date) return false;

    const now = new Date();

    return (
        date.getMonth() === now.getMonth() &&
        date.getFullYear() === now.getFullYear()
    );
}


/* ========================================
   DAĞ CALCULATIONS
======================================== */

function getAccountTransactions(accountId) {
    return dagTransactions.filter(
        transaction =>
            transaction.accountId === accountId
    );
}


function getAccountBalance(account) {
    const openingBalance =
        number(account.openingBalance);

    const transactionBalance =
        getAccountTransactions(account.id).reduce(
            (total, transaction) => {
                const amount = number(transaction.amount);

                if (transaction.type === "income") {
                    return total + amount;
                }

                if (transaction.type === "expense") {
                    return total - amount;
                }

                return total;
            },
            0
        );

    return openingBalance + transactionBalance;
}


function getTotalBalance() {
    return dagAccounts.reduce(
        (total, account) =>
            total + getAccountBalance(account),
        0
    );
}


function getMonthTransactions() {
    return dagTransactions.filter(
        isInCurrentMonth
    );
}


function getMonthIncome() {
    return getMonthTransactions()
        .filter(transaction =>
            transaction.type === "income"
        )
        .reduce(
            (total, transaction) =>
                total + number(transaction.amount),
            0
        );
}


function getMonthExpenses() {
    return getMonthTransactions()
        .filter(transaction =>
            transaction.type === "expense"
        )
        .reduce(
            (total, transaction) =>
                total + number(transaction.amount),
            0
        );
}


function getMonthNetSavings() {
    return getMonthIncome() - getMonthExpenses();
}


/* ========================================
   RENDER DAĞ OVERVIEW
======================================== */

function renderDagOverview() {
    if (
        !dagBalanceElement &&
        !dagIncomeElement &&
        !dagExpensesElement &&
        !dagSavingsElement
    ) {
        return;
    }

    if (dagBalanceElement) {
        dagBalanceElement.textContent =
            money(getTotalBalance());
    }

    if (dagIncomeElement) {
        dagIncomeElement.textContent =
            money(getMonthIncome());
    }

    if (dagExpensesElement) {
        dagExpensesElement.textContent =
            money(getMonthExpenses());
    }

    if (dagSavingsElement) {
        dagSavingsElement.textContent =
            money(getMonthNetSavings());
    }
}


/* ========================================
   LOAD DAĞ OVERVIEW
======================================== */

async function loadDagOverview() {
    if (
        !dagBalanceElement &&
        !dagIncomeElement &&
        !dagExpensesElement &&
        !dagSavingsElement
    ) {
        return;
    }

    try {
        const user = currentUser;

        if (!user) return;

        const [transactions, accounts] = await Promise.all([
            loadModuleRecords(DAG_MODULES.transactions),
            loadModuleRecords(DAG_MODULES.accounts)
        ]);

        if (currentUser?.uid !== user.uid) return;

        dagTransactions = Array.isArray(transactions)
            ? transactions
            : [];

        dagAccounts = Array.isArray(accounts)
            ? accounts
            : [];

        renderDagOverview();

    } catch (error) {
        console.error(
            "Failed to load Dağ Overview:",
            error
        );
    }
}


/* ========================================
   REFRESH HOME DATA
======================================== */

async function refreshHomeData() {
    if (!currentUser) return;

    if (refreshInProgress) {
        refreshAgain = true;
        return;
    }

    refreshInProgress = true;

    try {
        await Promise.all([
            loadLatestScript(),
            loadLatestJournalEntry(),
            loadDagOverview(),
            loadCoalOverallStreak()
        ]);

    } catch (error) {
        console.error(
            "Failed to refresh Çandarli Home:",
            error
        );

    } finally {
        refreshInProgress = false;

        if (refreshAgain && currentUser) {
            refreshAgain = false;

            queueMicrotask(() => {
                refreshHomeData();
            });
        }
    }
}


/* ========================================
   FURNACE CARD NAVIGATION
======================================== */

const coalCard =
    document.querySelector("#home-coal-card");


function openFurnace() {
    if (isSiteUnlocked()) {
        window.location.href = "journal.html";
        return;
    }

    window.dispatchEvent(
        new CustomEvent("request-protected-module", {
            detail: {
                destination: "journal.html"
            }
        })
    );
}


coalCard?.addEventListener("click", openFurnace);

coalCard?.addEventListener("keydown", event => {
    if (
        event.key === "Enter" ||
        event.key === " "
    ) {
        event.preventDefault();
        openFurnace();
    }
});


/* ========================================
   INITIALIZE
======================================== */

function initializeHome() {
    if (homeInitialized) return;

    homeInitialized = true;

    setupCoalWidgetLock();

    updateDate();

    if (auth.currentUser) {
        setupGreeting(auth.currentUser);
    }
}


/* ========================================
   AUTHENTICATION
======================================== */

onAuthStateChanged(auth, async user => {
    const previousUserId = currentUser?.uid || null;
    const nextUserId = user?.uid || null;

    currentUser = user;

    if (previousUserId !== nextUserId) {
        refreshAgain = false;

        dagTransactions = [];
        dagAccounts = [];
    }

    if (!user) {

        if (latestNoteTitle) {
            latestNoteTitle.textContent =
                "Sign in to continue";
        }

        if (latestNotePreview) {
            latestNotePreview.textContent = "";
        }

        if (latestNoteDate) {
            latestNoteDate.textContent = "";
        }

        if (furnaceEntryTitle) {
            furnaceEntryTitle.textContent =
                "Sign in to continue";
        }

        if (furnaceEntryPreview) {
            furnaceEntryPreview.textContent = "";
        }

        if (furnaceEntryDate) {
            furnaceEntryDate.textContent = "";
        }

        if (coalStreakElement) {
            coalStreakElement.textContent = "—";
        }

        dagTransactions = [];
        dagAccounts = [];

        renderDagOverview();

        return;
    }

    setupGreeting(user);

    await refreshHomeData();
});


/* ========================================
   JOURNAL UPDATED
======================================== */

window.addEventListener("journal-updated", () => {
    loadLatestJournalEntry();
    loadCoalOverallStreak();
});


/* ========================================
   SCRIPT UPDATED
======================================== */

window.addEventListener("script-updated", () => {
    loadLatestScript();
});


/* ========================================
   SCRIPT SYNC STATUS
======================================== */

window.addEventListener(
    "script-sync-status-changed",
    () => {
        loadLatestScript();
    }
);


/* ========================================
   COAL UPDATED
======================================== */

window.addEventListener("coal-updated", () => {
    loadCoalOverallStreak();
});


/* ========================================
   DATABASE READY
======================================== */

window.addEventListener("database-ready", () => {
    refreshHomeData();
});


/* ========================================
   ONLINE
======================================== */

window.addEventListener("online", () => {
    setTimeout(() => {
        refreshHomeData();
    }, 1000);
});


/* ========================================
   PAGE BECOMES VISIBLE
======================================== */

document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
        refreshHomeData();
    }
});


/* ========================================
   START
======================================== */

initializeHome();
