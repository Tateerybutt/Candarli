/* ========================================
   ÇANDARLI OS HOME
======================================== */

import { auth } from "./firebase.js";

import {
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-auth.js";

import {
    openDatabase,
    initializeDatabase,
    getModuleRecords,
    loadModuleRecords
} from "./db.js";

import {
    getCurrentCoalStats,
    getCalendarDate
} from "./coal.js";


/* ========================================
   DATABASE CONFIGURATION
======================================== */

const JOURNALS_STORE = "journals";
const SCRIPTS_STORE = "scripts";

const DAG_MODULES = Object.freeze({
    transactions: "dag-transactions",
    accounts: "dag-accounts"
});

let localDB = null;
let homeInitialized = false;
let refreshInProgress = false;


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

const greetingElement =
    document.querySelector("#home-greeting");

const dateElement =
    document.querySelector("#os-date");


/* ========================================
   LATEST SCRIPT
======================================== */

const latestNoteWidget =
    document.querySelector("#latest-note-widget");

const latestNoteTitle =
    document.querySelector("#latest-note-title");

const latestNotePreview =
    document.querySelector("#latest-note-preview");

const latestNoteDate =
    document.querySelector("#latest-note-date");


/* ========================================
   COAL
======================================== */

const streakElement =
    document.querySelector("#streak-value");

const smolderElement =
    document.querySelector("#smolder-value");


/* ========================================
   MONTHLY PROGRESS
======================================== */

const progressLabel =
    document.querySelector("#coal-progress-label");

const progressValue =
    document.querySelector("#coal-progress-value");

const progressBar =
    document.querySelector("#coal-progress-bar");


/* ========================================
   DAĞ OVERVIEW
======================================== */

const dagBalanceElement =
    document.querySelector("#home-dag-balance");

const dagIncomeElement =
    document.querySelector("#home-dag-income");

const dagExpensesElement =
    document.querySelector("#home-dag-expenses");

const dagSavingsElement =
    document.querySelector("#home-dag-savings");

let dagTransactions = [];
let dagAccounts = [];


/* ========================================
   DATABASE HELPERS
======================================== */

function openHomeDatabase() {
    if (localDB) {
        return Promise.resolve(localDB);
    }

    return openDatabase().then(database => {
        localDB = database;

        if (
            !localDB.objectStoreNames.contains(JOURNALS_STORE) ||
            !localDB.objectStoreNames.contains(SCRIPTS_STORE)
        ) {
            throw new Error(
                "Required Journal or Scripts store is missing."
            );
        }

        return localDB;
    });
}


async function getLocalRecords(storeName) {
    const database = await openHomeDatabase();

    return new Promise((resolve, reject) => {
        const transaction = database.transaction(
            storeName,
            "readonly"
        );

        const request = transaction
            .objectStore(storeName)
            .getAll();

        request.onsuccess = () => {
            resolve(request.result || []);
        };

        request.onerror = () => {
            reject(request.error);
        };
    });
}


async function getLocalScripts() {
    const user = auth.currentUser;

    if (!user) return [];

    const scripts = await getLocalRecords(SCRIPTS_STORE);

    return scripts
        .filter(script =>
            script.userId === user.uid ||
            !script.userId
        )
        .sort(
            (a, b) =>
                (b.updatedAt || b.createdAt || 0) -
                (a.updatedAt || a.createdAt || 0)
        );
}


async function getLocalEntries() {
    const user = auth.currentUser;

    if (!user) return [];

    const entries = await getLocalRecords(JOURNALS_STORE);

    return entries.filter(entry =>
        entry.userId === user.uid
    );
}


/* ========================================
   COAL WIDGET LOCK OVERLAY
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
    < div class="coal-lock-content" >
            <i class="fa-solid fa-lock" aria-hidden="true"></i>
            <span>Unlock to view Furnace</span>
        </div >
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

    const content = overlay.querySelector(".coal-lock-content");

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
                ? "Coal widget locked. Unlock to view Furnace."
                : "Coal widget. Open Furnace."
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
   DATE
======================================== */

function updateDate() {
    if (!dateElement) return;

    dateElement.textContent =
        new Date().toLocaleDateString(undefined, {
            weekday: "long",
            month: "long",
            day: "numeric",
            year: "numeric"
        });
}


/* ========================================
   USER GREETING
======================================== */

function setupGreeting() {
    if (!greetingElement) return;

    onAuthStateChanged(auth, user => {
        if (!user) return;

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
            `${ greeting }, ${ name }.`;
    });
}


/* ========================================
   DATE KEY
======================================== */

function getDateKey(date) {
    return [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0")
    ].join("-");
}


/* ========================================
   NORMALIZE DATE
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
        typeof timestamp === "number" ||
        typeof timestamp === "string"
    ) {
        date = new Date(timestamp);
    } else {
        return null;
    }

    return Number.isNaN(date.getTime())
        ? null
        : date;
}


/* ========================================
   FORMAT DATE
======================================== */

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
        return "This Script is empty.";
    }

    if (text.length <= maxLength) {
        return text;
    }

    return text.slice(0, maxLength).trim() + "…";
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
        const scripts = await getLocalScripts();

        if (!scripts || scripts.length === 0) {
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

            if (latestNoteWidget) {
                latestNoteWidget.href = "codes.html";
            }

            return;
        }

        const latestScript = scripts[0];

        if (latestNoteTitle) {
            latestNoteTitle.textContent =
                latestScript.title?.trim() || "Untitled Script";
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

        if (latestNoteWidget) {
            latestNoteWidget.href = "codes.html";
        }

    } catch (error) {
        console.error("Failed to load latest Script:", error);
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


/*
    Keep YYYY-MM-DD dates in local calendar time.
    This avoids UTC date shifts when filtering transactions.
*/

function parseDagDate(value) {
    if (!value) return null;

    if (
        typeof value === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(value)
    ) {
        const [year, month, day] =
            value.split("-").map(Number);

        const date = new Date(year, month - 1, day);

        if (
            date.getFullYear() !== year ||
            date.getMonth() !== month - 1 ||
            date.getDate() !== day
        ) {
            return null;
        }

        return date;
    }

    const date = new Date(value);

    return Number.isNaN(date.getTime())
        ? null
        : date;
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
        transaction => transaction.accountId === accountId
    );
}


function getAccountBalance(account) {
    const openingBalance = number(account.openingBalance);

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
    return dagTransactions.filter(isInCurrentMonth);
}


function getMonthIncome() {
    return getMonthTransactions()
        .filter(transaction => transaction.type === "income")
        .reduce(
            (total, transaction) =>
                total + number(transaction.amount),
            0
        );
}


function getMonthExpenses() {
    return getMonthTransactions()
        .filter(transaction => transaction.type === "expense")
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

async function loadDagOverview(syncCloud = false) {
    if (
        !dagBalanceElement &&
        !dagIncomeElement &&
        !dagExpensesElement &&
        !dagSavingsElement
    ) {
        return;
    }

    try {
        await initializeDatabase();

        const loader = syncCloud
            ? loadModuleRecords
            : getModuleRecords;

        const [transactions, accounts] = await Promise.all([
            loader(DAG_MODULES.transactions),
            loader(DAG_MODULES.accounts)
        ]);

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
   LOAD COAL STATS
======================================== */

async function loadCoalStats() {
    try {
        const stats = await getCurrentCoalStats();

        if (streakElement) {
            streakElement.textContent = stats?.streak ?? 0;
        }

        if (smolderElement) {
            smolderElement.textContent = stats?.smolders ?? 0;
        }

    } catch (error) {
        console.error("Failed to load Coal stats:", error);
    }
}


/* ========================================
   GET ENTRY DATES
======================================== */

function getEntryDates(entries) {
    const dates = new Set();

    if (!Array.isArray(entries)) {
        return dates;
    }

    entries.forEach(entry => {
        const date = normalizeDate(entry?.createdAt);

        if (!date) return;

        dates.add(getDateKey(date));
    });

    return dates;
}


/* ========================================
   UPDATE MONTHLY PROGRESS
======================================== */

async function updateMonthlyProgress() {
    if (
        !progressLabel &&
        !progressValue &&
        !progressBar
    ) {
        return;
    }

    try {
        const entries = await getLocalEntries();

        const entryDates = getEntryDates(entries);

        const calendarDate = getCalendarDate();

        const year = calendarDate.getFullYear();
        const month = calendarDate.getMonth();

        const daysInMonth =
            new Date(year, month + 1, 0).getDate();

        const monthName =
            calendarDate.toLocaleDateString(undefined, {
                month: "long"
            });

        let activeDays = 0;

        for (let day = 1; day <= daysInMonth; day++) {
            const date = new Date(year, month, day);

            if (entryDates.has(getDateKey(date))) {
                activeDays++;
            }
        }

        const percentage = daysInMonth > 0
            ? (activeDays / daysInMonth) * 100
            : 0;

        if (progressLabel) {
            progressLabel.textContent =
                `${ monthName } progress`;
        }

        if (progressValue) {
            progressValue.textContent =
                `${ activeDays } / ${daysInMonth} days`;
        }

if (progressBar) {
    progressBar.style.width =
        `${Math.min(100, percentage)}%`;
}

    } catch (error) {
    console.error(
        "Failed to update monthly Coal progress:",
        error
    );
}
}


/* ========================================
   REFRESH HOME DATA
======================================== */

async function refreshHomeData(syncDagCloud = false) {
    if (refreshInProgress || !auth.currentUser) {
        return;
    }

    refreshInProgress = true;

    try {
        await openHomeDatabase();

        await Promise.all([
            loadLatestScript(),
            loadCoalStats(),
            updateMonthlyProgress(),
            loadDagOverview(syncDagCloud)
        ]);

    } catch (error) {
        console.error(
            "Failed to refresh Çandarli Home:",
            error
        );

    } finally {
        refreshInProgress = false;
    }
}


/* ========================================
   COAL CARD NAVIGATION
======================================== */

const coalCard =
    document.querySelector("#home-coal-card");

coalCard?.addEventListener("click", event => {
    if (event.target.closest(".calendar-nav")) {
        return;
    }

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
});


/* ========================================
   INITIALIZE
======================================== */

async function initializeHome() {
    if (homeInitialized) return;

    homeInitialized = true;

    setupCoalWidgetLock();

    updateDate();

    setupGreeting();

    try {
        await openHomeDatabase();

        if (auth.currentUser) {
            await refreshHomeData(true);
        }

    } catch (error) {
        console.error(
            "Failed to initialize Çandarli Home:",
            error
        );
    }
}


/* ========================================
   AUTHENTICATION
======================================== */

onAuthStateChanged(auth, async user => {
    if (!user) {
        dagTransactions = [];
        dagAccounts = [];

        renderDagOverview();

        if (latestNoteTitle) {
            latestNoteTitle.textContent = "Sign in to continue";
        }

        return;
    }

    await refreshHomeData(true);
});


/* ========================================
   JOURNAL UPDATED
======================================== */

window.addEventListener("journal-updated", () => {
    loadCoalStats();
    updateMonthlyProgress();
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
    loadCoalStats();
    updateMonthlyProgress();
});


/* ========================================
   COAL CALENDAR UPDATED
======================================== */

window.addEventListener("coal-calendar-updated", () => {
    updateMonthlyProgress();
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
        refreshHomeData(true);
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
