
import {
    openDatabase,
    getModuleRecords,
    getModuleRecord,
    saveModuleRecord
} from "./db.js";

import { auth, db as firestoreDB } from "./firebase.js";

import {
    doc,
    getDoc
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-firestore.js";


/* ========================================
   CONFIGURATION
======================================== */

const MODULE_NAME = "coal";
const COAL_RECORD_ID = "state";
const JOURNAL_MODULE = "journals";

const STREAK_REWARD_DAYS = 7;
const SMOLDERS_PER_REWARD = 1;
const MAX_SMOLDERS = 3;

const DEFAULT_COAL_DATA = {
    id: COAL_RECORD_ID,
    streak: 0,
    smolders: 0,
    rewardedMilestones: [],
    protectedDates: [],
    lastActiveDate: null
};


/* ========================================
   COAL ELEMENTS
======================================== */

const streakValue = document.querySelector("#streak-value");
const streakLabel = document.querySelector("#streak-label");
const smolderValue = document.querySelector("#smolder-value");
const smolderLabel = document.querySelector("#smolder-label");

const calendarPrev = document.querySelector("#calendar-prev");
const calendarNext = document.querySelector("#calendar-next");
const calendarMonth = document.querySelector("#calendar-month");
const calendarGrid = document.querySelector("#coal-calendar-grid");


/* ========================================
   CALENDAR STATE
======================================== */

let calendarDate = new Date();
calendarDate.setDate(1);


/* ========================================
   DATE HELPERS
======================================== */

function normalizeDate(date) {
    const normalized = new Date(date);
    normalized.setHours(0, 0, 0, 0);
    return normalized;
}

function getDateKey(date) {
    return [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0")
    ].join("-");
}

function parseDateKey(dateKey) {
    if (typeof dateKey !== "string") return null;

    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
    if (!match) return null;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);

    const date = new Date(year, month - 1, day);
    date.setHours(0, 0, 0, 0);

    if (
        date.getFullYear() !== year ||
        date.getMonth() !== month - 1 ||
        date.getDate() !== day
    ) {
        return null;
    }

    return date;
}

function addDays(date, amount) {
    const result = new Date(date);
    result.setDate(result.getDate() + amount);
    result.setHours(0, 0, 0, 0);
    return result;
}

function getCalendarDate() {
    return new Date(calendarDate);
}


/* ========================================
   NORMALIZE COAL DATA
======================================== */

function normalizeCoalData(data = {}) {
    const streak = Number(data.streak);
    const smolders = Number(data.smolders);

    const protectedDates = Array.isArray(data.protectedDates)
        ? data.protectedDates.filter(date => parseDateKey(date))
        : [];

    const rewardedMilestones = Array.isArray(data.rewardedMilestones)
        ? data.rewardedMilestones
            .map(Number)
            .filter(value => Number.isFinite(value) && value > 0)
            .map(Math.floor)
        : [];

    return {
        id: COAL_RECORD_ID,

        streak: Number.isFinite(streak)
            ? Math.max(0, Math.floor(streak))
            : 0,

        smolders: Number.isFinite(smolders)
            ? Math.max(0, Math.min(Math.floor(smolders), MAX_SMOLDERS))
            : 0,

        rewardedMilestones: [...new Set(rewardedMilestones)],

        protectedDates: [...new Set(protectedDates)],

        lastActiveDate: parseDateKey(data.lastActiveDate)
            ? data.lastActiveDate
            : null
    };
}


/* ========================================
   LEGACY LOCAL CACHE
======================================== */

function getCachedCoalData() {
    try {
        const cached = JSON.parse(
            localStorage.getItem("coal-user-data") || "null"
        );

        return cached ? normalizeCoalData(cached) : null;
    } catch (error) {
        console.error("Failed to read legacy Coal cache:", error);
        return null;
    }
}

function cacheCoalData(data) {
    try {
        localStorage.setItem(
            "coal-user-data",
            JSON.stringify(normalizeCoalData(data))
        );
    } catch (error) {
        console.error("Failed to cache Coal data:", error);
    }
}


/* ========================================
   LEGACY FIRESTORE MIGRATION
======================================== */

async function getLegacyFirestoreCoalData() {
    const user = auth.currentUser;

    if (!user || !navigator.onLine) return null;

    try {
        const userRef = doc(firestoreDB, "users", user.uid);
        const snapshot = await getDoc(userRef);

        if (!snapshot.exists()) return null;

        const data = snapshot.data();

        const hasCoalFields = [
            "streak",
            "smolders",
            "rewardedMilestones",
            "protectedDates",
            "lastActiveDate"
        ].some(key => Object.prototype.hasOwnProperty.call(data, key));

        if (!hasCoalFields) return null;

        return normalizeCoalData(data);
    } catch (error) {
        console.error("Legacy Coal migration read failed:", error);
        return null;
    }
}


/* ========================================
   GET COAL DATA
======================================== */

async function getCoalData() {
    await openDatabase();

    const user = auth.currentUser;

    if (!user) {
        return getCachedCoalData() || { ...DEFAULT_COAL_DATA };
    }

    /*
       New database record is the primary source.
    */

    const storedRecord = await getModuleRecord(
        MODULE_NAME,
        COAL_RECORD_ID
    );

    if (storedRecord) {
        const normalized = normalizeCoalData(storedRecord);
        cacheCoalData(normalized);
        return normalized;
    }

    /*
       First migration fallback:
       preserve any locally cached Coal state.
    */

    const cachedData = getCachedCoalData();

    if (cachedData) {
        await saveModuleRecord(MODULE_NAME, cachedData);
        cacheCoalData(cachedData);
        return cachedData;
    }

    /*
       Second migration fallback:
       read the old users/{uid} Firestore document.
       The old document is never modified or deleted.
    */

    const legacyCloudData = await getLegacyFirestoreCoalData();

    if (legacyCloudData) {
        await saveModuleRecord(MODULE_NAME, legacyCloudData);
        cacheCoalData(legacyCloudData);
        return legacyCloudData;
    }

    return { ...DEFAULT_COAL_DATA };
}


/* ========================================
   SAVE COAL DATA
======================================== */

async function saveCoalData(data) {
    const user = auth.currentUser;

    if (!user) {
        console.warn("Coal data was not saved: no authenticated user.");
        return false;
    }

    const coalData = normalizeCoalData(data);

    try {
        await saveModuleRecord(MODULE_NAME, coalData);
        cacheCoalData(coalData);

        window.dispatchEvent(
            new CustomEvent("coal-updated")
        );

        return true;
    } catch (error) {
        console.error("Failed to save Coal data:", error);
        return false;
    }
}


/* ========================================
   GET JOURNAL ENTRY DATES
======================================== */

function getEntryDates(entries) {
    const dates = new Set();

    entries.forEach(entry => {
        if (!entry?.createdAt) return;

        let date;

        if (entry.createdAt instanceof Date) {
            date = new Date(entry.createdAt);
        } else if (typeof entry.createdAt?.toDate === "function") {
            date = entry.createdAt.toDate();
        } else {
            date = new Date(entry.createdAt);
        }

        if (Number.isNaN(date.getTime())) return;

        dates.add(getDateKey(date));
    });

    return dates;
}


/* ========================================
   CALCULATE STREAK
======================================== */

function calculateStreak(entryDates, coalData) {
    const today = normalizeDate(new Date());
    const todayKey = getDateKey(today);

    let streak = coalData.streak;
    let smolders = coalData.smolders;

    const protectedDates = new Set(coalData.protectedDates || []);

    let lastActiveDate = coalData.lastActiveDate;

    /*
       FIRST-TIME MIGRATION

       Preserve the existing streak.
       Use the latest journal date as the baseline.
    */

    if (!lastActiveDate) {
        const sortedEntryDates = [...entryDates]
            .map(parseDateKey)
            .filter(Boolean)
            .sort((a, b) => a.getTime() - b.getTime());

        if (!sortedEntryDates.length) {
            return {
                streak,
                smolders,
                protectedDates: [...protectedDates],
                lastActiveDate: null
            };
        }

        lastActiveDate = getDateKey(
            sortedEntryDates[sortedEntryDates.length - 1]
        );

        return {
            streak,
            smolders,
            protectedDates: [...protectedDates],
            lastActiveDate
        };
    }

    let lastProcessedDate = parseDateKey(lastActiveDate);

    if (!lastProcessedDate) {
        return {
            streak,
            smolders,
            protectedDates: [...protectedDates],
            lastActiveDate: null
        };
    }

    /*
       Today's missing entry never consumes a Smolder.
    */

    const processUntil = entryDates.has(todayKey)
        ? today
        : addDays(today, -1);

    if (lastProcessedDate >= processUntil) {
        return {
            streak,
            smolders,
            protectedDates: [...protectedDates],
            lastActiveDate
        };
    }

    let cursor = addDays(lastProcessedDate, 1);

    while (cursor <= processUntil) {
        const dateKey = getDateKey(cursor);
        const hasEntry = entryDates.has(dateKey);

        if (hasEntry) {
            streak = streak > 0 ? streak + 1 : 1;

            console.log(
                `Coal: ${dateKey} fueled. Streak = ${streak}`
            );
        } else if (protectedDates.has(dateKey)) {
            console.log(
                `Coal: ${dateKey} already protected.`
            );
        } else if (smolders > 0 && streak > 0) {
            smolders--;
            protectedDates.add(dateKey);

            console.log(
                `Coal: Smolder consumed for ${dateKey}. Streak preserved at ${streak}.`
            );
        } else {
            streak = 0;

            console.log(
                `Coal: Streak broken on ${dateKey}.`
            );
        }

        lastProcessedDate = cursor;
        cursor = addDays(cursor, 1);
    }

    lastActiveDate = getDateKey(lastProcessedDate);

    return {
        streak,
        smolders,
        protectedDates: [...protectedDates],
        lastActiveDate
    };
}


/* ========================================
   PROCESS STREAK REWARDS
======================================== */

async function processStreakRewards(
    rawStreak,
    coalData,
    protectedDates,
    lastActiveDate
) {
    let smolders = coalData.smolders;

    let rewardedMilestones = [
        ...coalData.rewardedMilestones
    ];

    rewardedMilestones = rewardedMilestones.filter(
        milestone => milestone <= rawStreak
    );

    const earnedMilestones = [];

    for (
        let milestone = STREAK_REWARD_DAYS;
        milestone <= rawStreak;
        milestone += STREAK_REWARD_DAYS
    ) {
        earnedMilestones.push(milestone);
    }

    for (const milestone of earnedMilestones) {
        if (rewardedMilestones.includes(milestone)) continue;

        rewardedMilestones.push(milestone);

        smolders = Math.min(
            smolders + SMOLDERS_PER_REWARD,
            MAX_SMOLDERS
        );

        console.log(
            `Coal milestone reached: ${milestone} days. +${SMOLDERS_PER_REWARD} Smolder.`
        );
    }

    rewardedMilestones.sort((a, b) => a - b);

    const newProtectedDates = [
        ...new Set(protectedDates)
    ].sort();

    const updatedCoal = normalizeCoalData({
        streak: rawStreak,
        smolders,
        rewardedMilestones,
        protectedDates: newProtectedDates,
        lastActiveDate
    });

    const changed =
        coalData.streak !== updatedCoal.streak ||
        coalData.smolders !== updatedCoal.smolders ||
        JSON.stringify(coalData.rewardedMilestones) !==
        JSON.stringify(updatedCoal.rewardedMilestones) ||
        JSON.stringify(coalData.protectedDates) !==
        JSON.stringify(updatedCoal.protectedDates) ||
        coalData.lastActiveDate !== updatedCoal.lastActiveDate;

    if (changed) {
        await saveCoalData(updatedCoal);
    }

    return updatedCoal;
}


/* ========================================
   UPDATE COAL UI
======================================== */

function updateCoalUI(streak, smolders) {
    if (streakValue) streakValue.textContent = streak;
    if (streakLabel) streakLabel.textContent = "days";

    if (smolderValue) smolderValue.textContent = smolders;
    if (smolderLabel) smolderLabel.textContent = "Smolders";
}


/* ========================================
   RENDER CALENDAR
======================================== */

async function renderCalendar() {
    if (!calendarGrid) return;

    try {
        const entries = await getModuleRecords(JOURNAL_MODULE);
        const entryDates = getEntryDates(entries);

        const coalData = await getCoalData();

        const streakData = calculateStreak(
            entryDates,
            coalData
        );

        const updatedCoal = await processStreakRewards(
            streakData.streak,
            {
                ...coalData,
                smolders: streakData.smolders,
                protectedDates: streakData.protectedDates,
                lastActiveDate: streakData.lastActiveDate
            },
            streakData.protectedDates,
            streakData.lastActiveDate
        );

        updateCoalUI(
            updatedCoal.streak,
            updatedCoal.smolders
        );

        const year = calendarDate.getFullYear();
        const month = calendarDate.getMonth();

        if (calendarMonth) {
            calendarMonth.textContent =
                calendarDate.toLocaleDateString(undefined, {
                    month: "long",
                    year: "numeric"
                });
        }

        const firstDay = new Date(year, month, 1);
        const daysInMonth = new Date(year, month + 1, 0).getDate();

        const startingDay = (firstDay.getDay() + 6) % 7;
        const today = normalizeDate(new Date());

        calendarGrid.innerHTML = "";

        for (let i = 0; i < startingDay; i++) {
            const emptyDay = document.createElement("div");
            emptyDay.className = "calendar-day empty";
            calendarGrid.appendChild(emptyDay);
        }

        for (let day = 1; day <= daysInMonth; day++) {
            const date = new Date(year, month, day);
            date.setHours(0, 0, 0, 0);

            const dateKey = getDateKey(date);
            const hasEntry = entryDates.has(dateKey);
            const isProtected = updatedCoal.protectedDates.includes(dateKey);

            const dayElement = document.createElement("div");
            dayElement.className = "calendar-day";

            const dateLabel = date.toLocaleDateString(undefined, {
                month: "long",
                day: "numeric"
            });

            if (date > today) {
                dayElement.classList.add("future");

                dayElement.innerHTML = `
                    <span class="calendar-day-number">${day}</span>
                    <span class="calendar-tooltip">${dateLabel}</span>
                `;
            } else if (hasEntry) {
                dayElement.classList.add("fuel");

                dayElement.innerHTML = `
                    <img
                        src="assets/icons/coal-burning.png"
                        alt=""
                        class="calendar-coal-icon"
                    >
                    <span class="calendar-tooltip">
                        ${dateLabel}<br>Fueled
                    </span>
                `;
            } else if (isProtected) {
                dayElement.classList.add("protected");

                dayElement.innerHTML = `
                    <img
                        src="assets/icons/coal-ember.png"
                        alt=""
                        class="calendar-coal-icon"
                    >
                    <span class="calendar-tooltip">
                        ${dateLabel}<br>Smolder Protected
                    </span>
                `;
            } else if (date.getTime() === today.getTime()) {
                dayElement.classList.add("today");

                dayElement.innerHTML = `
                    <img
                        src="assets/icons/coal-ember.png"
                        alt=""
                        class="calendar-coal-icon"
                    >
                    <span class="calendar-tooltip">
                        ${dateLabel}<br>Not Fueled today
                    </span>
                `;
            } else {
                dayElement.classList.add("cold");

                dayElement.innerHTML = `
                    <img
                        src="assets/icons/coal-frozen.png"
                        alt=""
                        class="calendar-coal-icon"
                    >
                    <span class="calendar-tooltip">
                        ${dateLabel}<br>Not Fueled
                    </span>
                `;
            }

            calendarGrid.appendChild(dayElement);
        }

        window.dispatchEvent(
            new CustomEvent("coal-calendar-updated")
        );

    } catch (error) {
        console.error("Failed to render Coal calendar:", error);
    }
}


/* ========================================
   CURRENT COAL STATS
======================================== */

async function getCurrentCoalStats() {
    const entries = await getModuleRecords(JOURNAL_MODULE);
    const entryDates = getEntryDates(entries);

    const coalData = await getCoalData();

    const streakData = calculateStreak(
        entryDates,
        coalData
    );

    const updatedCoal = await processStreakRewards(
        streakData.streak,
        {
            ...coalData,
            smolders: streakData.smolders,
            protectedDates: streakData.protectedDates,
            lastActiveDate: streakData.lastActiveDate
        },
        streakData.protectedDates,
        streakData.lastActiveDate
    );

    return {
        streak: updatedCoal.streak,
        smolders: updatedCoal.smolders
    };
}


/* ========================================
   CALENDAR NAVIGATION
======================================== */

calendarPrev?.addEventListener("click", event => {
    event.stopPropagation();

    calendarDate.setMonth(
        calendarDate.getMonth() - 1
    );

    renderCalendar();
});

calendarNext?.addEventListener("click", event => {
    event.stopPropagation();

    calendarDate.setMonth(
        calendarDate.getMonth() + 1
    );

    renderCalendar();
});


/* ========================================
   EVENTS
======================================== */

window.addEventListener("journal-updated", renderCalendar);
window.addEventListener("coal-updated", renderCalendar);
window.addEventListener("database-ready", renderCalendar);

window.addEventListener("online", () => {
    renderCalendar();
});


/* ========================================
   INITIALIZATION
======================================== */

let coalInitialized = false;

async function initializeCoal() {
    if (coalInitialized) {
        await renderCalendar();
        return;
    }

    coalInitialized = true;

    try {
        await openDatabase();
        await renderCalendar();
    } catch (error) {
        console.error("Failed to initialize Coal:", error);
    }
}

document.addEventListener(
    "DOMContentLoaded",
    initializeCoal
);


/* ========================================
   DEV TEST
======================================== */

window.testSmolder = function () {
    const today = normalizeDate(new Date());
    const yesterday = addDays(today, -1);
    const dayBefore = addDays(today, -2);

    const fakeEntryDates = new Set([
        getDateKey(dayBefore)
    ]);

    const fakeCoalData = {
        streak: 13,
        smolders: 1,
        rewardedMilestones: [7],
        protectedDates: [],
        lastActiveDate: getDateKey(dayBefore)
    };

    console.group("Çandarli Smolder Test");

    const result = calculateStreak(
        fakeEntryDates,
        fakeCoalData
    );

    console.log("Result:", result);

    const passed =
        result.streak === 13 &&
        result.smolders === 0 &&
        result.protectedDates.includes(getDateKey(yesterday));

    console.log(
        passed ? "TEST PASSED" : "TEST FAILED"
    );

    console.groupEnd();

    return result;
};


/* ========================================
   EXPORTS
======================================== */

export {
    getCurrentCoalStats,
    getCalendarDate
};
