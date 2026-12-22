/* ========================================
   START
======================================== */

import {
    loadModuleRecords,
    saveModuleRecord
} from "./db.js";

import { auth } from "./firebase.js";

import {
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-auth.js";


/* ========================================
   CONFIGURATION
======================================== */

const COAL_MODULE = "coal";
const JOURNAL_MODULE = "journals";
const NOTE_DEBOUNCE_MS = 300;

const PRAYERS = [
    { id: "fajr", name: "Fajr" },
    { id: "dhuhr", name: "Dhuhr" },
    { id: "asr", name: "Asr" },
    { id: "maghrib", name: "Maghrib" },
    { id: "isha", name: "Isha" }
];

const SUNNAH_PRAYERS = [
    { id: "fajr", name: "Fajr Sunnah", hint: "2 before" },
    { id: "dhuhr", name: "Dhuhr Sunnah", hint: "4 before, 2 after" },
    { id: "asr", name: "Asr Sunnah", hint: "Voluntary" },
    { id: "maghrib", name: "Maghrib Sunnah", hint: "2 after" },
    { id: "isha", name: "Isha Sunnah", hint: "2 after" }
];

const PILLARS = [
    {
        id: "salah",
        name: "Salah",
        subtitle: "Five daily prayers",
        description: "Track all five obligatory prayers and whether each was prayed in Jamat or individually.",
        icon: "fa-mosque",
        countsTowardOverall: true
    },
    {
        id: "journal",
        name: "Journaling",
        subtitle: "Write something meaningful",
        description: "Automatically synced with your Journal entries so writing once fuels your streak.",
        icon: "fa-book-open",
        countsTowardOverall: true
    },
    {
        id: "reading",
        name: "Reading",
        subtitle: "Read every day",
        description: "Build a daily reading habit and capture quick notes from books or articles.",
        icon: "fa-book",
        countsTowardOverall: true
    },
    {
        id: "turkish",
        name: "Turkish",
        subtitle: "Learn something new",
        description: "Practice vocabulary, grammar, or listening every day with short study notes.",
        icon: "fa-language",
        countsTowardOverall: true
    },
    {
        id: "chess",
        name: "Chess",
        subtitle: "Play and improve",
        description: "Log games, openings, tactics, or analysis to keep your chess streak alive.",
        icon: "fa-chess-knight",
        countsTowardOverall: true
    },
    {
        id: "sunnah",
        name: "Sunnah",
        subtitle: "Separate Sunnah streak",
        description: "One checkbox per prayer's Sunnah. Tracked independently from your overall streak.",
        icon: "fa-star-and-crescent",
        countsTowardOverall: false
    }
];

const OVERALL_PILLARS = PILLARS.filter(p => p.countsTowardOverall);
const TOGGLEABLE_COAL_PILLARS = ["salah", "reading", "turkish", "chess", "sunnah"];


/* ========================================
   STATE
======================================== */

let coalRecords = {};
let journalRecords = [];
let settings = {};

let currentUser = null;
let activePillarId = null;
let resetPanelOpen = false;
let resetInProgress = false;

let writeQueue = Promise.resolve();
let pendingQueueCount = 0;
const noteSaveTimers = new Map();

const calendarOffsets = Object.fromEntries(
    PILLARS.map(pillar => [pillar.id, 0])
);


/* ========================================
   DOM
======================================== */

const overviewView = document.getElementById("coal-overview-view");
const detailView = document.getElementById("coal-detail-view");
const detailContent = document.getElementById("coal-detail-content");
const detailTodayDateElement = document.getElementById("detail-today-date");

const grid = document.getElementById("coal-grid");
const message = document.getElementById("coal-message");

const overallStreakElement = document.getElementById("overall-streak");
const overallStatusElement = document.getElementById("overall-status");
const completedCountElement = document.getElementById("completed-count");
const progressFill = document.getElementById("progress-fill");
const progressMessage = document.getElementById("progress-message");
const todayDateElement = document.getElementById("today-date");
const resetPanel = document.getElementById("reset-confirmation");
const checkAllStreaksTrigger = document.getElementById("check-all-streaks");


/* ========================================
   DATE HELPERS
======================================== */

function dateKey(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

function dateFromKey(key) {
    const [year, month, day] = key.split("-").map(Number);
    return new Date(year, month - 1, day);
}

function addDays(date, amount) {
    const result = new Date(date);
    result.setDate(result.getDate() + amount);
    return result;
}

function formatMonth(date) {
    return date.toLocaleDateString("en", {
        month: "long",
        year: "numeric"
    });
}

function formatToday(date) {
    return date.toLocaleDateString("en", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric"
    });
}

function getDateFromTimestamp(value) {
    if (!value) return null;

    let date;
    if (typeof value === "number" || typeof value === "string") {
        date = new Date(value);
    } else if (typeof value.toDate === "function") {
        date = value.toDate();
    } else {
        return null;
    }

    if (Number.isNaN(date.getTime())) return null;
    return dateKey(date);
}


/* ========================================
   GENERAL HELPERS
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

function showMessage(text, isError = false) {
    if (!message) return;
    message.textContent = text;
    message.classList.toggle("error", isError);
}

function emptySunnahMap() {
    return Object.fromEntries(SUNNAH_PRAYERS.map(p => [p.id, false]));
}

function emptyDayRecord(id) {
    return {
        id,
        salah: {},
        sunnah: emptySunnahMap(),
        reading: { done: false, note: "" },
        turkish: { done: false, note: "" },
        chess: { done: false, note: "" }
    };
}

function normalizeDayRecord(record, key) {
    const normalized = {
        ...emptyDayRecord(key),
        ...(record || {})
    };

    normalized.id = key;
    normalized.salah = {};

    for (const prayer of PRAYERS) {
        const value = record?.salah?.[prayer.id] || {};
        const offered = value.offered === true;
        normalized.salah[prayer.id] = {
            offered,
            method: offered ? (value.method || "individual") : ""
        };
    }

    const sunnahMap = emptySunnahMap();
    if (Array.isArray(record?.sunnah)) {
        sunnahMap.fajr = Boolean(record.sunnah[0] || record.sunnah[1]);
        sunnahMap.dhuhr = Boolean(record.sunnah[2] || record.sunnah[6]);
        sunnahMap.maghrib = Boolean(record.sunnah[8]);
        sunnahMap.isha = Boolean(record.sunnah[10]);
    } else if (record?.sunnah && typeof record.sunnah === "object") {
        for (const p of SUNNAH_PRAYERS) {
            sunnahMap[p.id] = record.sunnah[p.id] === true;
        }
    }
    normalized.sunnah = sunnahMap;

    for (const activity of ["reading", "turkish", "chess"]) {
        normalized[activity] = {
            done: record?.[activity]?.done === true,
            note: record?.[activity]?.note || ""
        };
    }

    return normalized;
}

function getTodayRecord() {
    const today = dateKey();
    coalRecords[today] = normalizeDayRecord(coalRecords[today], today);
    return coalRecords[today];
}

function getDayRecord(key) {
    return normalizeDayRecord(coalRecords[key], key);
}


/* ========================================
   JOURNAL INTEGRATION
======================================== */

function getJournalDates() {
    const dates = new Set();

    for (const entry of journalRecords) {
        const timestamp = entry.createdAt || entry.updatedAt;
        const key = getDateFromTimestamp(timestamp);
        if (key) dates.add(key);
    }

    return dates;
}

async function refreshJournalRecords() {
    if (!currentUser) return;

    try {
        const records = await loadModuleRecords(JOURNAL_MODULE);
        if (!currentUser) return;
        journalRecords = records || [];
        render();
    } catch (error) {
        console.error("Journal refresh error:", error);
        showMessage("Couldn't refresh your Journal streak.", true);
    }
}


/* ========================================
   PILLAR COMPLETION
======================================== */

function isSalahComplete(record) {
    return PRAYERS.every(prayer => record.salah?.[prayer.id]?.offered === true);
}

function isSunnahComplete(record) {
    return SUNNAH_PRAYERS.every(prayer => record.sunnah?.[prayer.id] === true);
}

function isPillarComplete(pillarId, key, record, journalDates) {
    switch (pillarId) {
        case "journal":
            return journalDates.has(key);
        case "salah":
            return isSalahComplete(record);
        case "sunnah":
            return isSunnahComplete(record);
        case "reading":
        case "turkish":
        case "chess":
            return record[pillarId]?.done === true;
        default:
            return false;
    }
}

function getCompletedDates(pillarId) {
    const journalDates = getJournalDates();
    if (pillarId === "journal") return journalDates;

    const dates = new Set();
    for (const [key, rawRecord] of Object.entries(coalRecords)) {
        if (key === "settings") continue;
        const record = normalizeDayRecord(rawRecord, key);
        if (isPillarComplete(pillarId, key, record, journalDates)) {
            dates.add(key);
        }
    }
    return dates;
}

function getOverallCompletedDates() {
    const dates = new Set();
    const journalDates = getJournalDates();

    const allDates = new Set([
        ...Object.keys(coalRecords).filter(key => key !== "settings"),
        ...journalDates
    ]);

    for (const key of allDates) {
        const record = getDayRecord(key);
        const complete = OVERALL_PILLARS.every(pillar =>
            isPillarComplete(pillar.id, key, record, journalDates)
        );
        if (complete) dates.add(key);
    }

    return dates;
}


/* ========================================
   STREAK CALCULATION
======================================== */

function calculateStreak(completedDates, resetDate = null) {
    const today = dateFromKey(dateKey());
    let cursor = completedDates.has(dateKey(today))
        ? today
        : addDays(today, -1);

    let streak = 0;

    while (true) {
        const key = dateKey(cursor);
        if (resetDate && key <= resetDate) break;
        if (!completedDates.has(key)) break;
        streak++;
        cursor = addDays(cursor, -1);
    }

    return streak;
}

function getPillarStreak(pillarId) {
    const resetDate = pillarId === "salah"
        ? settings.salahResetDate || null
        : null;

    return calculateStreak(getCompletedDates(pillarId), resetDate);
}

function getOverallStreak() {
    return calculateStreak(
        getOverallCompletedDates(),
        settings.overallResetDate || null
    );
}


/* ========================================
   LEGACY STREAK CARRY-OVER
======================================== */

async function seedLegacyStreaks() {
    if (settings.legacyStreaksSeeded) return;

    const today = dateFromKey(dateKey());

    for (let offset = 0; offset <= 10; offset++) {
        const key = dateKey(addDays(today, -offset));
        const existing = getDayRecord(key);
        let changed = false;

        if (offset <= 9 && !existing.turkish.done) {
            existing.turkish = { done: true, note: "Existing streak carry-over" };
            changed = true;
        }

        if (!existing.chess.done) {
            existing.chess = { done: true, note: "Existing streak carry-over" };
            changed = true;
        }

        if (changed) {
            await saveModuleRecord(COAL_MODULE, existing);
            coalRecords[key] = existing;
        }
    }

    settings = {
        ...settings,
        id: "settings",
        legacyStreaksSeeded: true
    };

    await saveModuleRecord(COAL_MODULE, settings);
}


/* ========================================
   CALENDAR
======================================== */

function calendarHTML(pillarId, completedDates, { isDetail = false } = {}) {
    const offset = calendarOffsets[pillarId] || 0;

    const month = new Date();
    month.setDate(1);
    month.setMonth(month.getMonth() + offset);

    const year = month.getFullYear();
    const monthIndex = month.getMonth();

    const firstDay = new Date(year, monthIndex, 1);
    const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
    const startOffset = (firstDay.getDay() + 6) % 7;

    const today = dateKey();
    const weekdays = ["M", "T", "W", "T", "F", "S", "S"];

    let cells = "";

    for (let i = 0; i < startOffset; i++) {
        cells += `<div class="calendar-day empty"></div>`;
    }

    for (let day = 1; day <= daysInMonth; day++) {
        const key = dateKey(new Date(year, monthIndex, day));
        const isFuture = key > today;
        const isToday = key === today;
        const completed = completedDates.has(key);

        let status = "cold";
        let icon = "assets/icons/coal-frozen.png";
        let tooltip = "Not Fueled";

        if (isFuture) {
            status = "future";
            icon = "";
            tooltip = "Future";
        } else if (completed) {
            status = "fuel";
            icon = "assets/icons/coal-burning.png";
            tooltip = "Fueled";
        } else if (isToday) {
            status = "today";
            icon = "assets/icons/coal-ember.png";
            tooltip = "Not Fueled today";
        }

        cells += `
            <div class="calendar-day ${status}" title="${key} · ${tooltip}">
                ${icon
                ? `<img src="${icon}" alt="" loading="lazy">`
                : `<span class="calendar-future-number">${day}</span>`
            }
                <span class="calendar-date">${day}</span>
                <span class="calendar-tooltip">${tooltip}</span>
            </div>
        `;
    }

    return `
        <div class="coal-calendar ${isDetail ? "is-detail" : ""}">
            <div class="calendar-header">
                <button
                    class="calendar-nav"
                    data-action="calendar-prev"
                    data-pillar="${pillarId}"
                    type="button"
                    aria-label="Previous month">
                    <i class="fa-solid fa-chevron-left"></i>
                </button>

                <strong class="calendar-month">${formatMonth(month)}</strong>

                <button
                    class="calendar-nav"
                    data-action="calendar-next"
                    data-pillar="${pillarId}"
                    type="button"
                    ${offset >= 0 ? "disabled" : ""}
                    aria-label="Next month">
                    <i class="fa-solid fa-chevron-right"></i>
                </button>
            </div>

            <div class="calendar-weekdays">
                ${weekdays.map(day => `<span>${day}</span>`).join("")}
            </div>

            <div class="coal-calendar-grid">${cells}</div>
        </div>
    `;
}


/* ========================================
   DETAIL CHECK-INS
======================================== */

function checkinState(complete) {
    return complete
        ? `<span class="checkin-state done">Completed today</span>`
        : `<span class="checkin-state">Not completed</span>`;
}

function journalBody() {
    const todayHasEntry = getJournalDates().has(dateKey());

    return `
        <div class="today-checkin">
            <div class="checkin-title">
                <span>Today's journal</span>
                <span class="checkin-state ${todayHasEntry ? "done" : ""}">
                    ${todayHasEntry ? "Entry found" : "Waiting for entry"}
                </span>
            </div>

            <p class="journal-hint">
                Your existing Journal entries count automatically.
                Create an entry in Journal to complete this pillar.
            </p>

            <a href="journal.html" class="journal-link">
                Open Journal
                <i class="fa-solid fa-arrow-up-right-from-square"></i>
            </a>
        </div>
    `;
}

function salahBody(record) {
    const allOffered = isSalahComplete(record);

    return `
        <div class="today-checkin">
            <div class="checkin-title">
                <div class="checkin-title-left">
                    <span>Today's prayers</span>
                    ${checkinState(allOffered)}
                </div>

                <span
                    class="quick-link ${allOffered ? "is-active" : ""}"
                    role="button"
                    tabindex="0"
                    data-action="check-all-prayers"
                    aria-pressed="${allOffered}">
                    <i class="fa-solid ${allOffered ? "fa-rotate-left" : "fa-check-double"}"></i>
                    ${allOffered ? "Uncheck all" : "Check in all"}
                </span>
            </div>

            <div class="prayer-list">
                ${PRAYERS.map(prayer => {
        const value = record.salah?.[prayer.id] || {};
        return `
                        <div class="prayer-row">
                            <label class="check-row">
                                <input
                                    type="checkbox"
                                    data-action="prayer-toggle"
                                    data-prayer="${prayer.id}"
                                    ${value.offered ? "checked" : ""}>
                                <span>${prayer.name}</span>
                            </label>

                            <select
                                class="prayer-method"
                                data-action="prayer-method"
                                data-prayer="${prayer.id}"
                                ${value.offered ? "" : "disabled"}>
                                <option value="">Method</option>
                                <option value="jamat" ${value.method === "jamat" ? "selected" : ""}>
                                    Jamat
                                </option>
                                <option value="individual" ${value.method === "individual" ? "selected" : ""}>
                                    Individual
                                </option>
                            </select>
                        </div>
                    `;
    }).join("")}
            </div>
        </div>
    `;
}

function sunnahBody(record) {
    const completed = SUNNAH_PRAYERS.filter(p => record.sunnah?.[p.id]).length;

    return `
        <div class="today-checkin">
            <div class="checkin-title">
                <span>Daily Sunnah</span>
                <span class="checkin-state ${completed === SUNNAH_PRAYERS.length ? "done" : ""}">
                    ${completed} / ${SUNNAH_PRAYERS.length}
                </span>
            </div>

            <div class="prayer-list">
                ${SUNNAH_PRAYERS.map(prayer => {
        const checked = record.sunnah?.[prayer.id] === true;
        return `
                        <div class="prayer-row">
                            <label class="check-row">
                                <input
                                    type="checkbox"
                                    data-action="sunnah-toggle"
                                    data-prayer="${prayer.id}"
                                    ${checked ? "checked" : ""}>
                                <span>${prayer.name}</span>
                            </label>
                            <span class="sunnah-meta">${prayer.hint}</span>
                        </div>
                    `;
    }).join("")}
            </div>

            <p class="sunnah-hint">
                Tracked independently — does not affect your overall streak.
            </p>
        </div>
    `;
}

function activityBody(id, record) {
    const activity = record[id];

    const labels = {
        reading: {
            title: "Today's reading",
            placeholder: "What did you read today?"
        },
        turkish: {
            title: "Today's Turkish",
            placeholder: "Words, grammar, lesson..."
        },
        chess: {
            title: "Today's chess",
            placeholder: "A game, an opening, or practice..."
        }
    };

    const config = labels[id];

    return `
        <div class="today-checkin">
            <div class="checkin-title">
                <label class="check-row">
                    <input
                        type="checkbox"
                        data-action="activity-toggle"
                        data-activity="${id}"
                        ${activity.done ? "checked" : ""}>
                    <span>${config.title}</span>
                </label>

                ${checkinState(activity.done)}
            </div>

            <textarea
                class="activity-note"
                data-action="activity-note"
                data-activity="${id}"
                maxlength="1000"
                placeholder="${config.placeholder}">${escapeHTML(activity.note)}</textarea>
        </div>
    `;
}

function historyHTML(pillarId, completedDates) {
    const today = dateFromKey(dateKey());
    const rows = Array.from({ length: 7 }, (_, offset) => {
        const key = dateKey(addDays(today, -offset));
        const done = completedDates.has(key);
        const rec = getDayRecord(key);

        let detail = done ? "Completed" : "Missed";
        if (pillarId === "salah") {
            const count = PRAYERS.filter(p => rec.salah?.[p.id]?.offered).length;
            detail = `${count} / 5 prayers`;
        } else if (pillarId === "sunnah") {
            const count = SUNNAH_PRAYERS.filter(p => rec.sunnah?.[p.id]).length;
            detail = `${count} / 5 Sunnah`;
        } else if (["reading", "turkish", "chess"].includes(pillarId) && rec[pillarId]?.note) {
            detail = rec[pillarId].note.slice(0, 48);
        }

        return `
            <div class="history-row">
                <span>${key}</span>
                <span class="checkin-state ${done ? "done" : ""}">${escapeHTML(detail)}</span>
            </div>
        `;
    }).join("");

    return `
        <div class="detail-history">
            <h4>Last 7 days</h4>
            <div class="history-list">${rows}</div>
        </div>
    `;
}


/* ========================================
   RENDER OVERVIEW & DETAIL
======================================== */

function renderPillarCard(pillar) {
    const today = dateKey();
    const record = getDayRecord(today);
    const journalDates = getJournalDates();
    const completedDates = getCompletedDates(pillar.id);
    const complete = isPillarComplete(pillar.id, today, record, journalDates);
    const streak = getPillarStreak(pillar.id);

    return `
        <article
            class="coal-card ${pillar.id === "sunnah" ? "sunnah-pillar" : ""}"
            data-open-pillar="${pillar.id}"
            role="button"
            tabindex="0">
            <div class="coal-card-top">
                <div class="pillar-identity">
                    <div class="pillar-icon">
                        <i class="fa-solid ${pillar.icon}"></i>
                    </div>
                    <div>
                        <h3>${pillar.name}</h3>
                        <p>${pillar.subtitle}</p>
                    </div>
                </div>

                <div class="pillar-streak ${complete ? "pillar-complete" : "pillar-incomplete"}">
                    <strong>
                        ${streak}
                        <i class="fa-solid fa-fire"></i>
                    </strong>
                    <span>STREAK</span>
                </div>
            </div>

            ${calendarHTML(pillar.id, completedDates)}

            <div class="pillar-card-footer">
                <span>${complete ? "Completed today" : "Pending today"}</span>
                <span class="pillar-open-hint">
                    Open <i class="fa-solid fa-arrow-right"></i>
                </span>
            </div>
        </article>
    `;
}

function renderDetailView() {
    if (!activePillarId || !detailContent) return;

    const pillar = PILLARS.find(p => p.id === activePillarId);
    if (!pillar) {
        activePillarId = null;
        return;
    }

    const today = dateKey();
    const record = getDayRecord(today);
    const journalDates = getJournalDates();
    const completedDates = getCompletedDates(pillar.id);
    const complete = isPillarComplete(pillar.id, today, record, journalDates);
    const streak = getPillarStreak(pillar.id);

    let checkinHTML = "";
    switch (pillar.id) {
        case "journal":
            checkinHTML = journalBody();
            break;
        case "salah":
            checkinHTML = salahBody(record);
            break;
        case "sunnah":
            checkinHTML = sunnahBody(record);
            break;
        case "reading":
        case "turkish":
        case "chess":
            checkinHTML = activityBody(pillar.id, record);
            break;
    }

    detailContent.innerHTML = `
        <div class="detail-shell">
            <div class="detail-header">
                <div class="pillar-identity">
                    <div class="pillar-icon">
                        <i class="fa-solid ${pillar.icon}"></i>
                    </div>
                    <div>
                        <h2>${pillar.name}</h2>
                        <p>${pillar.description}</p>
                    </div>
                </div>

                <div class="pillar-streak ${complete ? "pillar-complete" : "pillar-incomplete"}">
                    <strong>
                        ${streak}
                        <i class="fa-solid fa-fire"></i>
                    </strong>
                    <span>DAY STREAK</span>
                </div>
            </div>

            <div class="detail-stats">
                <div class="detail-stat">
                    <span>Today's status</span>
                    <strong>${complete ? "Complete" : "Incomplete"}</strong>
                </div>
                <div class="detail-stat">
                    <span>Total days fueled</span>
                    <strong>${completedDates.size}</strong>
                </div>
                <div class="detail-stat">
                    <span>Overall streak impact</span>
                    <strong>${pillar.countsTowardOverall ? "Included" : "Separate"}</strong>
                </div>
            </div>

            <div class="detail-grid">
                <div>${checkinHTML}</div>
                <div class="coal-view">
                    ${calendarHTML(pillar.id, completedDates, { isDetail: true })}
                    ${historyHTML(pillar.id, completedDates)}
                </div>
            </div>
        </div>
    `;
}

function render() {
    if (!currentUser) return;

    const today = dateKey();
    const record = getDayRecord(today);
    const journalDates = getJournalDates();

    const completedOverallToday = OVERALL_PILLARS.filter(pillar =>
        isPillarComplete(pillar.id, today, record, journalDates)
    ).length;

    const totalOverall = OVERALL_PILLARS.length;
    const remainingOverall = totalOverall - completedOverallToday;
    const overall = getOverallStreak();

    if (overallStreakElement) overallStreakElement.textContent = String(overall);

    if (overallStatusElement) {
        overallStatusElement.textContent =
            completedOverallToday === totalOverall
                ? "All five core pillars completed today"
                : `${remainingOverall} core pillar(s) remaining today`;
    }

    if (completedCountElement) {
        completedCountElement.textContent = `${completedOverallToday} / ${totalOverall}`;
    }

    if (progressFill) {
        progressFill.style.width = `${(completedOverallToday / totalOverall) * 100}%`;
    }

    if (progressMessage) {
        progressMessage.textContent =
            completedOverallToday === totalOverall
                ? "All five core pillars. The fire stays alive."
                : completedOverallToday === 0
                    ? "Start with one small action."
                    : "Keep going. One action at a time.";
    }

    if (checkAllStreaksTrigger) {
        const allCoalDone = TOGGLEABLE_COAL_PILLARS.every(pillarId =>
            isPillarComplete(pillarId, today, record, journalDates)
        );
        checkAllStreaksTrigger.classList.toggle("is-active", allCoalDone);
        checkAllStreaksTrigger.setAttribute("aria-pressed", String(allCoalDone));
        checkAllStreaksTrigger.innerHTML = allCoalDone
            ? `<i class="fa-solid fa-rotate-left"></i> Uncheck all streaks`
            : `<i class="fa-solid fa-check-double"></i> Check all streaks`;
    }

    const formattedToday = formatToday(new Date());
    if (todayDateElement) todayDateElement.textContent = formattedToday;
    if (detailTodayDateElement) detailTodayDateElement.textContent = formattedToday;

    const inDetail = Boolean(activePillarId);
    if (overviewView) overviewView.hidden = inDetail;
    if (detailView) detailView.hidden = !inDetail;

    if (inDetail) {
        renderDetailView();
    } else if (grid) {
        grid.innerHTML = PILLARS.map(renderPillarCard).join("");
    }

    if (resetPanel) resetPanel.hidden = !resetPanelOpen;
}


/* ========================================
   ACTION QUEUE & PERSISTENCE
======================================== */

function enqueueCoalAction(mutateFn, postMessage = "Saved.") {
    if (!currentUser) return Promise.resolve();

    pendingQueueCount++;
    showMessage(
        pendingQueueCount > 1
            ? `Saving... (${pendingQueueCount} queued)`
            : "Saving..."
    );

    const run = writeQueue.then(async () => {
        if (!currentUser) return;
        const today = dateKey();
        const record = getTodayRecord();

        const customMessage = await mutateFn(record, today);
        await saveModuleRecord(COAL_MODULE, record);
        coalRecords[today] = record;

        pendingQueueCount = Math.max(0, pendingQueueCount - 1);
        render();

        if (pendingQueueCount > 0) {
            showMessage(`Saving... (${pendingQueueCount} queued)`);
        } else {
            showMessage(typeof customMessage === "string" ? customMessage : postMessage);
        }
    });

    writeQueue = run.catch(error => {
        pendingQueueCount = Math.max(0, pendingQueueCount - 1);
        console.error("Coal save error:", error);
        render();
        showMessage("Couldn't save your changes. Please try again.", true);
    });

    return writeQueue;
}

function flushPendingNoteTimers() {
    for (const [key, timerId] of noteSaveTimers.entries()) {
        clearTimeout(timerId);
        noteSaveTimers.delete(key);
    }
}


/* ========================================
   LOAD DATA
======================================== */

async function loadCoalData() {
    if (!currentUser) return;

    if (grid) grid.innerHTML = `<div class="coal-loading">Loading your records...</div>`;

    try {
        const [coalData, journals] = await Promise.all([
            loadModuleRecords(COAL_MODULE),
            loadModuleRecords(JOURNAL_MODULE)
        ]);

        if (!currentUser) return;

        coalRecords = {};
        settings = {};
        journalRecords = journals || [];

        for (const record of coalData || []) {
            if (record.id === "settings") {
                settings = record;
            } else if (record.id) {
                coalRecords[record.id] = normalizeDayRecord(record, record.id);
            }
        }

        await seedLegacyStreaks();
        if (!currentUser) return;

        render();
        showMessage("Your Coal records are ready.");
    } catch (error) {
        console.error("Coal loading error:", error);
        if (grid) {
            grid.innerHTML = `
                <div class="coal-loading">
                    Couldn't load Coal. Check your connection and try again.
                </div>
            `;
        }
        showMessage("Couldn't load your records.", true);
    }
}


/* ========================================
   RESET LOGIC
======================================== */

async function resetStreaks() {
    if (!currentUser || resetInProgress) return;

    resetInProgress = true;
    flushPendingNoteTimers();
    showMessage("Resetting streaks...");

    const today = dateKey();
    const updatedSettings = {
        ...settings,
        id: "settings",
        salahResetDate: today,
        overallResetDate: today
    };

    try {
        await writeQueue.catch(() => { });
        await saveModuleRecord(COAL_MODULE, updatedSettings);
        settings = updatedSettings;
        resetPanelOpen = false;
        render();
        showMessage("Salah and overall streaks have been reset.");
    } catch (error) {
        console.error("Coal reset error:", error);
        showMessage(`Couldn't reset streaks: ${error?.message || "try again."}`, true);
    } finally {
        resetInProgress = false;
    }
}


/* ========================================
   QUICK ACTIONS
======================================== */

async function toggleAllPrayers() {
    await enqueueCoalAction(record => {
        const nextState = !isSalahComplete(record);

        for (const prayer of PRAYERS) {
            const existing = record.salah[prayer.id] || {};
            record.salah[prayer.id] = {
                offered: nextState,
                method: nextState ? (existing.method || "individual") : ""
            };
        }
    });
}

async function toggleAllStreaks() {
    await enqueueCoalAction((record, today) => {
        const journalDates = getJournalDates();

        const allCoalDone = TOGGLEABLE_COAL_PILLARS.every(pillarId =>
            isPillarComplete(pillarId, today, record, journalDates)
        );
        const nextState = !allCoalDone;

        for (const prayer of PRAYERS) {
            const existing = record.salah[prayer.id] || {};
            record.salah[prayer.id] = {
                offered: nextState,
                method: nextState ? (existing.method || "individual") : ""
            };
        }

        for (const prayer of SUNNAH_PRAYERS) {
            record.sunnah[prayer.id] = nextState;
        }

        for (const activity of ["reading", "turkish", "chess"]) {
            record[activity] = {
                ...record[activity],
                done: nextState
            };
        }

        if (!journalDates.has(today) && nextState) {
            return "Saved. Note: Journal streak requires an entry in Journal.";
        }
        return "Saved.";
    });
}


/* ========================================
   EVENTS
======================================== */

function handleInput(event) {
    const target = event.target;
    if (target.dataset.action !== "activity-note") return;

    const activity = target.dataset.activity;
    if (!["reading", "turkish", "chess"].includes(activity)) return;

    const value = target.value;
    const existingTimer = noteSaveTimers.get(activity);
    if (existingTimer) clearTimeout(existingTimer);

    const timerId = setTimeout(() => {
        noteSaveTimers.delete(activity);
        enqueueCoalAction(record => {
            record[activity].note = value;
        });
    }, NOTE_DEBOUNCE_MS);

    noteSaveTimers.set(activity, timerId);
}

grid?.addEventListener("input", handleInput);
detailContent?.addEventListener("input", handleInput);

async function handleChange(event) {
    const target = event.target;
    const action = target.dataset.action;
    if (!action) return;

    switch (action) {
        case "prayer-toggle": {
            const prayerId = target.dataset.prayer;
            if (!PRAYERS.some(p => p.id === prayerId)) return;
            const checked = target.checked;
            await enqueueCoalAction(record => {
                const previous = record.salah[prayerId];
                record.salah[prayerId] = {
                    offered: checked,
                    method: checked ? (previous?.method || "individual") : ""
                };
            });
            break;
        }
        case "prayer-method": {
            const prayerId = target.dataset.prayer;
            if (!PRAYERS.some(p => p.id === prayerId)) return;
            const method = target.value;
            await enqueueCoalAction(record => {
                record.salah[prayerId] = {
                    ...record.salah[prayerId],
                    method
                };
            });
            break;
        }
        case "sunnah-toggle": {
            const prayerId = target.dataset.prayer;
            if (!SUNNAH_PRAYERS.some(p => p.id === prayerId)) return;
            const checked = target.checked;
            await enqueueCoalAction(record => {
                record.sunnah[prayerId] = checked;
            });
            break;
        }
        case "activity-toggle": {
            const activity = target.dataset.activity;
            if (!["reading", "turkish", "chess"].includes(activity)) return;
            const checked = target.checked;
            await enqueueCoalAction(record => {
                record[activity].done = checked;
            });
            break;
        }
        case "activity-note": {
            const activity = target.dataset.activity;
            if (!["reading", "turkish", "chess"].includes(activity)) return;
            const existingTimer = noteSaveTimers.get(activity);
            if (existingTimer) {
                clearTimeout(existingTimer);
                noteSaveTimers.delete(activity);
            }
            const value = target.value;
            await enqueueCoalAction(record => {
                record[activity].note = value;
            });
            break;
        }
        default:
            return;
    }
}

grid?.addEventListener("change", handleChange);
detailContent?.addEventListener("change", handleChange);

async function handleActionClick(event) {
    const actionEl = event.target.closest("[data-action]");
    if (actionEl) {
        const action = actionEl.dataset.action;

        if (action === "check-all-prayers") {
            event.stopPropagation();
            await toggleAllPrayers();
            return;
        }

        const pillar = actionEl.dataset.pillar;
        if (pillar && pillar in calendarOffsets) {
            event.stopPropagation();
            if (action === "calendar-prev") {
                calendarOffsets[pillar]--;
                render();
            } else if (action === "calendar-next" && calendarOffsets[pillar] < 0) {
                calendarOffsets[pillar]++;
                render();
            }
            return;
        }
    }

    const card = event.target.closest("[data-open-pillar]");
    if (card) {
        activePillarId = card.dataset.openPillar;
        render();
        window.scrollTo({ top: 0, behavior: "smooth" });
    }
}

grid?.addEventListener("click", handleActionClick);
detailContent?.addEventListener("click", handleActionClick);

grid?.addEventListener("keydown", event => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const card = event.target.closest("[data-open-pillar]");
    if (!card) return;
    event.preventDefault();
    activePillarId = card.dataset.openPillar;
    render();
    window.scrollTo({ top: 0, behavior: "smooth" });
});

detailContent?.addEventListener("keydown", async event => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const actionEl = event.target.closest('[data-action="check-all-prayers"]');
    if (!actionEl) return;
    event.preventDefault();
    await toggleAllPrayers();
});

if (checkAllStreaksTrigger) {
    checkAllStreaksTrigger.addEventListener("click", toggleAllStreaks);
    checkAllStreaksTrigger.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            toggleAllStreaks();
        }
    });
}

document.addEventListener("click", event => {
    if (event.target.closest("#back-to-pillars")) {
        activePillarId = null;
        render();
    } else if (event.target.closest("#open-reset")) {
        resetPanelOpen = true;
        render();
    } else if (event.target.closest("#cancel-reset")) {
        resetPanelOpen = false;
        render();
    } else if (event.target.closest("#confirm-reset")) {
        resetStreaks();
    }
});

window.addEventListener("journal-updated", () => {
    refreshJournalRecords();
});


/* ========================================
   AUTHENTICATION
======================================== */

onAuthStateChanged(auth, async user => {
    currentUser = user;

    if (!user) {
        flushPendingNoteTimers();
        pendingQueueCount = 0;
        coalRecords = {};
        journalRecords = [];
        settings = {};
        activePillarId = null;

        if (overviewView) overviewView.hidden = false;
        if (detailView) detailView.hidden = true;
        if (grid) grid.innerHTML = `<div class="coal-loading">Sign in to use Coal.</div>`;
        if (overallStreakElement) overallStreakElement.textContent = "0";
        if (overallStatusElement) overallStatusElement.textContent = "Sign in to continue";
        if (completedCountElement) completedCountElement.textContent = `0 / ${OVERALL_PILLARS.length}`;
        if (progressFill) progressFill.style.width = "0%";
        if (progressMessage) progressMessage.textContent = "Your daily practice starts here.";
        showMessage("");
        return;
    }

    await loadCoalData();
});