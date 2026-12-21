import {
    initializeDatabase,
    getModuleRecords,
    saveModuleRecord,
    deleteModuleRecord,
    loadModuleRecords,
    syncPendingChanges
} from "./db.js";

import { auth } from "./firebase.js";

import {
    showNotification,
    showConfirmModal
} from "./component.js";

import {
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-auth.js";


/* =====================================================
   CONFIGURATION
===================================================== */

const MODULES = Object.freeze({
    transactions: "dag-transactions",
    accounts: "dag-accounts",
    budgets: "dag-budgets",
    goals: "dag-savings-goals",
    events: "dag-events",
    contributions: "dag-savings-contributions"
});

const CATEGORIES = [
    "Food & dining",
    "Shopping",
    "Transport",
    "Bills",
    "Education",
    "Entertainment",
    "Health",
    "Travel",
    "Other"
];

const ACCOUNT_TYPES = [
    "Cash",
    "Bank",
    "Digital wallet",
    "Other"
];

const state = {
    transactions: [],
    accounts: [],
    budgets: [],
    goals: [],
    events: [],
    contributions: [],

    currentMonth: new Date().getMonth(),
    currentYear: new Date().getFullYear(),

    search: "",
    typeFilter: "All types",
    categoryFilter: "All categories",

    currentUserId: null,
    initialized: false
};

let databaseQueue = Promise.resolve();
let authListenerRegistered = false;


/* =====================================================
   HELPERS
===================================================== */

const $ = (selector, parent = document) =>
    parent.querySelector(selector);

const $$ = (selector, parent = document) =>
    [...parent.querySelectorAll(selector)];

function createId() {
    return crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function number(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
}

function money(value) {
    return new Intl.NumberFormat("en-PK", {
        style: "currency",
        currency: "PKR",
        maximumFractionDigits: 0
    }).format(number(value));
}

function escapeHTML(value = "") {
    return String(value).replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[character]);
}

function notify(message) {
    showNotification(message);
}

function todayString() {
    const date = new Date();

    return [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0")
    ].join("-");
}

function parseDate(value) {
    if (!value) return null;

    if (
        typeof value === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(value)
    ) {
        const [year, month, day] = value.split("-").map(Number);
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

    return Number.isNaN(date.getTime()) ? null : date;
}

function dateString(value) {
    const date = parseDate(value);

    return date
        ? date.toLocaleDateString("en-GB", {
            day: "2-digit",
            month: "short",
            year: "numeric"
        })
        : "Unknown date";
}

function sortNewest(records) {
    return [...records].sort((a, b) => {
        const dateA = parseDate(a.date || a.updatedAt || a.createdAt);
        const dateB = parseDate(b.date || b.updatedAt || b.createdAt);

        return (dateB?.getTime() || 0) -
            (dateA?.getTime() || 0);
    });
}

function emptyState(message) {
    return `
        <div class="dag-empty-state">
            <p>${escapeHTML(message)}</p>
        </div>
    `;
}

function percentage(current, target) {
    if (target <= 0) return 0;

    return Math.min(
        100,
        Math.max(0, current / target * 100)
    );
}

function getAccount(id) {
    return state.accounts.find(item => item.id === id);
}

function getGoal(id) {
    return state.goals.find(item => item.id === id);
}

function getEvent(id) {
    return state.events.find(item => item.id === id);
}

function isInSelectedMonth(record) {
    const date = parseDate(record.date);

    return Boolean(
        date &&
        date.getMonth() === state.currentMonth &&
        date.getFullYear() === state.currentYear
    );
}

function getValidDate(value) {
    return Boolean(value && parseDate(value));
}


/* =====================================================
   FINANCIAL CALCULATIONS

   Account balance:
   Opening balance + income - expenses

   Available balance:
   Account balance - savings contributions

   Goal savings:
   Base savings + contributions

   Total wealth:
   Sum of account balances ONLY.

   Contributions are allocations, NOT expenses.
===================================================== */

function getAccountTransactions(accountId) {
    return state.transactions.filter(
        item => item.accountId === accountId
    );
}

function getAccountContributions(accountId, excludeId = null) {
    return state.contributions.filter(item =>
        item.accountId === accountId &&
        item.id !== excludeId
    );
}

function getAccountBalance(account) {
    return number(account.openingBalance) +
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
}

function getAccountAllocated(accountId, excludeContributionId = null) {
    return getAccountContributions(
        accountId,
        excludeContributionId
    ).reduce(
        (total, item) => total + number(item.amount),
        0
    );
}

function getAvailableBalance(account, excludeContributionId = null) {
    return getAccountBalance(account) -
        getAccountAllocated(account.id, excludeContributionId);
}

function getTotalBalance() {
    return state.accounts.reduce(
        (total, account) => total + getAccountBalance(account),
        0
    );
}

function getGoalBase(goal) {
    return number(
        goal.baseSavedAmount !== undefined
            ? goal.baseSavedAmount
            : goal.savedAmount
    );
}

function getGoalContributions(goalId) {
    return state.contributions.filter(
        item => item.goalId === goalId
    );
}

function getGoalSaved(goal) {
    return getGoalBase(goal) +
        getGoalContributions(goal.id).reduce(
            (total, item) => total + number(item.amount),
            0
        );
}

function getMonthTransactions() {
    return state.transactions.filter(isInSelectedMonth);
}

function getMonthIncome() {
    return getMonthTransactions()
        .filter(item => item.type === "income")
        .reduce(
            (total, item) => total + number(item.amount),
            0
        );
}

function getMonthExpenses() {
    return getMonthTransactions()
        .filter(item => item.type === "expense")
        .reduce(
            (total, item) => total + number(item.amount),
            0
        );
}

function getMonthNetSavings() {
    return getMonthIncome() - getMonthExpenses();
}

function getCategoryExpenses() {
    const totals = {};

    getMonthTransactions()
        .filter(item => item.type === "expense")
        .forEach(item => {
            const category = item.category || "Other";

            totals[category] =
                (totals[category] || 0) +
                number(item.amount);
        });

    return totals;
}

function getEventTransactions(eventId) {
    return state.transactions.filter(
        item => item.eventId === eventId
    );
}

function getEventSpending(eventId) {
    return getEventTransactions(eventId)
        .filter(item => item.type === "expense")
        .reduce(
            (total, item) => total + number(item.amount),
            0
        );
}

function getBudgetSpending(budget) {
    return getMonthTransactions()
        .filter(item =>
            item.type === "expense" &&
            item.category === budget.category
        )
        .reduce(
            (total, item) => total + number(item.amount),
            0
        );
}


/* =====================================================
   DATABASE
===================================================== */

function loadAllData(cloud = false) {
    const task = databaseQueue.then(async () => {
        await initializeDatabase();

        const loader = cloud
            ? loadModuleRecords
            : getModuleRecords;

        const [
            transactions,
            accounts,
            budgets,
            goals,
            events,
            contributions
        ] = await Promise.all([
            loader(MODULES.transactions),
            loader(MODULES.accounts),
            loader(MODULES.budgets),
            loader(MODULES.goals),
            loader(MODULES.events),
            loader(MODULES.contributions)
        ]);

        state.transactions = Array.isArray(transactions)
            ? transactions : [];

        state.accounts = Array.isArray(accounts)
            ? accounts : [];

        state.budgets = Array.isArray(budgets)
            ? budgets : [];

        state.goals = Array.isArray(goals)
            ? goals : [];

        state.events = Array.isArray(events)
            ? events : [];

        state.contributions = Array.isArray(contributions)
            ? contributions : [];

        renderAll();
    });

    databaseQueue = task.catch(error => {
        console.error("Dağ database queue:", error);
    });

    return task;
}

async function saveRecord(
    moduleName,
    record,
    successMessage = "Saved successfully."
) {
    try {
        await saveModuleRecord(moduleName, record);
        await loadAllData(false);

        notify(successMessage);

        return true;
    } catch (error) {
        console.error("Dağ save error:", error);

        notify(error.message || "Could not save this record.");

        return false;
    }
}

async function deleteRecord(moduleName, id) {
    const confirmed = await showConfirmModal({
        title: "Delete record?",
        message: "This record will be deleted from your financial records.",
        actionText: "Delete"
    });

    if (!confirmed) return false;

    try {
        await deleteModuleRecord(moduleName, id);
        await loadAllData(false);

        notify("Record deleted.");

        return true;
    } catch (error) {
        console.error("Dağ delete error:", error);

        notify("Could not delete this record.");

        return false;
    }
}


/* =====================================================
   TRANSACTION WORKSPACE
===================================================== */

const workspace = $("#transaction-workspace");
const transactionForm = $("#transaction-form");

let editingContribution = null;
let workspaceEditing = false;
let workspaceEditingType = null;

const WORKSPACE_HIDDEN_SELECTORS = [
    ".dag-header",
    ".dag-nav",
    ".dag-section",
    "#navbar",
    "#footer"
];

function setWorkspaceView(active) {
    if (!workspace) return;

    workspace.hidden = !active;

    WORKSPACE_HIDDEN_SELECTORS.forEach(selector => {
        $$(selector).forEach(element => {
            element.hidden = active;
        });
    });

    document.body.classList.toggle(
        "dag-workspace-active",
        active
    );

    $(".dag-container")?.classList.toggle(
        "is-workspace",
        active
    );

    if (active) {
        window.scrollTo({
            top: 0,
            behavior: "instant"
        });
    }
}

function setFieldRequired(fieldName, required) {
    const field = $(`[data-field="${fieldName}"]`, transactionForm);

    if (!field) return;

    const control = $("input, select, textarea", field);

    if (control) {
        control.required = required;
    }
}

/*
 * This is the single source of truth for workspace mode.
 * It handles visibility, disabled controls, validation,
 * labels, tabs and the hidden mode input.
 */
function applyWorkspaceMode() {
    if (!transactionForm) return;

    const typeInput = transactionForm.elements.namedItem("type");
    const type = typeInput?.value || "expense";
    const isSavings = type === "savings";

    const modeInput = transactionForm.elements.namedItem("mode");

    // Keep the internal form mode consistent.
    if (modeInput) {
        modeInput.value = "transaction";
    }

    // Show or hide fields according to the selected type.
    $$("[data-field]", transactionForm).forEach(field => {
        const name = field.dataset.field;

        const shouldHide = isSavings
            ? ["title", "category", "eventId"].includes(name)
            : name === "goalId";

        field.hidden = shouldHide;

        const control = $("input, select, textarea", field);

        if (control) {
            control.disabled = shouldHide;
        }
    });

    // Update validation requirements.
    setFieldRequired("type", true);
    setFieldRequired("title", !isSavings);
    setFieldRequired("category", !isSavings);
    setFieldRequired("eventId", false);
    setFieldRequired("goalId", isSavings);

    setFieldRequired("amount", true);
    setFieldRequired("date", true);
    setFieldRequired("accountId", true);

    $("#contribution-explanation").hidden = !isSavings;

    if (!workspaceEditing) {
        $("#workspace-title").textContent = "Add transaction";

        $("#workspace-description").textContent = isSavings
            ? "Allocate money from an account towards your savings."
            : "Record an expense or income.";

        $("#workspace-submit").textContent = isSavings
            ? "Save savings"
            : "Save transaction";
    }

    updateAccountHint();
}

function setWorkspaceMode(mode) {
    // A record cannot be switched into another module while editing.
    if (workspaceEditing) return;

    applyWorkspaceMode(mode);
}

function populateWorkspaceSelects() {
    const accountSelect = $("#transaction-account");
    const eventSelect = $("#transaction-event");
    const goalSelect = $("#contribution-goal");

    if (!accountSelect || !eventSelect || !goalSelect) {
        return;
    }

    const previousAccount = accountSelect.value;
    const previousEvent = eventSelect.value;
    const previousGoal = goalSelect.value;

    accountSelect.innerHTML = state.accounts.map(account => `
        <option value="${escapeHTML(account.id)}">
            ${escapeHTML(account.name)}
        </option>
    `).join("");

    eventSelect.innerHTML = `
        <option value="">No event</option>
        ${state.events.map(event => `
            <option value="${escapeHTML(event.id)}">
                ${escapeHTML(event.name)}
            </option>
        `).join("")}
    `;

    goalSelect.innerHTML = state.goals.map(goal => `
        <option value="${escapeHTML(goal.id)}">
            ${escapeHTML(goal.name)}
        </option>
    `).join("");

    if (!state.accounts.length) {
        accountSelect.innerHTML = `
            <option value="">Create an account first</option>
        `;
    }

    if (!state.goals.length) {
        goalSelect.innerHTML = `
            <option value="">Create a savings goal first</option>
        `;
    }

    if (state.accounts.some(item => item.id === previousAccount)) {
        accountSelect.value = previousAccount;
    }

    if (state.events.some(item => item.id === previousEvent)) {
        eventSelect.value = previousEvent;
    }

    if (state.goals.some(item => item.id === previousGoal)) {
        goalSelect.value = previousGoal;
    }
}

function updateAccountHint() {
    const account = getAccount($("#transaction-account")?.value);
    const hint = $("#account-balance-hint");

    if (!account || !hint) {
        if (hint) hint.textContent = "";
        return;
    }

    const available = getAvailableBalance(
        account,
        editingContribution?.id || null
    );

    hint.textContent = `Available: ${money(available)}`;
}

function openTransactionWorkspace(existing = null) {
    if (!transactionForm || !workspace) return;

    if (!state.accounts.length) {
        notify("Create an account before adding transactions.");
        openAccountForm();
        return;
    }

    editingContribution = null;
    workspaceEditing = Boolean(existing);
    workspaceEditingType = existing?.type || null;

    transactionForm.reset();

    transactionForm.elements.recordId.value = existing?.id || "";

    populateWorkspaceSelects();

    transactionForm.elements.type.value =
        existing?.type || "expense";

    transactionForm.elements.title.value =
        existing?.title || "";

    transactionForm.elements.amount.value =
        existing?.amount ?? "";

    transactionForm.elements.category.value =
        existing?.category || "Other";

    transactionForm.elements.date.value =
        existing?.date || todayString();

    transactionForm.elements.accountId.value =
        existing?.accountId || state.accounts[0].id;

    transactionForm.elements.eventId.value =
        existing?.eventId || "";

    transactionForm.elements.note.value =
        existing?.note || "";

    applyWorkspaceMode();

    if (workspaceEditing) {
        $("#workspace-title").textContent = "Edit transaction";
        $("#workspace-description").textContent =
            "Update the details of this transaction.";
        $("#workspace-submit").textContent = "Save changes";
    }

    showWorkspace();
}

function openContributionWorkspace(existing = null, goalId = null) {
    if (!transactionForm || !workspace) return;

    if (!state.accounts.length) {
        notify("Create an account before contributing to savings.");
        openAccountForm();
        return;
    }

    if (!state.goals.length) {
        notify("Create a savings goal first.");
        openGoalForm();
        return;
    }

    editingContribution = existing;
    workspaceEditing = Boolean(existing);
    workspaceEditingType = existing ? "savings" : null;

    transactionForm.reset();

    transactionForm.elements.recordId.value =
        existing?.id || "";

    populateWorkspaceSelects();

    transactionForm.elements.type.value = "savings";

    transactionForm.elements.amount.value =
        existing?.amount ?? "";

    transactionForm.elements.date.value =
        existing?.date || todayString();

    transactionForm.elements.accountId.value =
        existing?.accountId || state.accounts[0].id;

    transactionForm.elements.goalId.value =
        existing?.goalId || goalId || state.goals[0].id;

    transactionForm.elements.note.value =
        existing?.note || "";

    applyWorkspaceMode();

    if (workspaceEditing) {
        $("#workspace-title").textContent = "Edit savings";
        $("#workspace-description").textContent =
            "Update this savings contribution.";
        $("#workspace-submit").textContent = "Save changes";
    }

    showWorkspace();
}

function showWorkspace() {
    setWorkspaceView(true);

    workspace.scrollIntoView({
        behavior: "smooth",
        block: "start"
    });

    $("#transaction-amount")?.focus();
}

function closeWorkspace() {
    setWorkspaceView(false);

    editingContribution = null;
    workspaceEditing = false;
    workspaceEditingType = null;

    transactionForm?.reset();

    if (transactionForm) {
        transactionForm.elements.recordId.value = "";
        transactionForm.elements.mode.value = "transaction";
        transactionForm.elements.type.value = "expense";
    }

    applyWorkspaceMode();
}

function setupWorkspace() {
    if (!workspace || !transactionForm) return;

    $$("[data-add-transaction]").forEach(button => {
        button.addEventListener("click", () => {
            openTransactionWorkspace();
        });
    });

    $$("[data-close-workspace]").forEach(button => {
        button.addEventListener("click", closeWorkspace);
    });

    transactionForm.elements.type.addEventListener("change", event => {
        // Don't allow changing the record's type while editing.
        // Converting between transaction and contribution records
        // requires a separate data migration.
        if (workspaceEditing) {
            event.target.value = workspaceEditingType;
            return;
        }

        applyWorkspaceMode();
    });


    $("#transaction-account")?.addEventListener(
        "change",
        updateAccountHint
    );

    transactionForm.addEventListener("submit", async event => {
        event.preventDefault();

        if (!transactionForm.reportValidity()) {
            return;
        }

        const submitButton = $("#workspace-submit");

        if (submitButton.disabled) return;

        submitButton.disabled = true;

        try {
            const values = Object.fromEntries(
                new FormData(transactionForm).entries()
            );

            const amount = Number(values.amount);

            if (!Number.isFinite(amount) || amount <= 0) {
                notify("Enter a valid amount.");
                return;
            }

            if (values.type === "savings") {
                await saveContribution(values, amount);
            } else {
                await saveTransaction(values, amount);
            }
        } finally {
            submitButton.disabled = false;
        }
    });

    document.addEventListener("keydown", event => {
        if (
            event.key === "Escape" &&
            workspace &&
            !workspace.hidden
        ) {
            closeWorkspace();
        }
    });
}

async function saveTransaction(values, amount) {
    const title = values.title.trim();

    if (!title) {
        notify("Enter a transaction description.");
        return;
    }

    if (!["income", "expense"].includes(values.type)) {
        notify("Select a valid transaction type.");
        return;
    }

    if (!CATEGORIES.includes(values.category)) {
        notify("Select a valid category.");
        return;
    }

    if (!getValidDate(values.date)) {
        notify("Select a valid date.");
        return;
    }

    if (!getAccount(values.accountId)) {
        notify("Select a valid account.");
        return;
    }

    if (values.eventId && !getEvent(values.eventId)) {
        notify("Select a valid event.");
        return;
    }

    const existing = state.transactions.find(
        item => item.id === values.recordId
    );

    const record = {
        ...(existing || {}),
        id: existing?.id || createId(),
        type: values.type,
        title,
        amount,
        category: values.category,
        date: values.date,
        accountId: values.accountId,
        eventId: values.eventId || null,
        note: values.note.trim()
    };

    const success = await saveRecord(
        MODULES.transactions,
        record,
        "Transaction saved."
    );

    if (success) closeWorkspace();
}

async function saveContribution(values, amount) {
    const account = getAccount(values.accountId);
    const goal = getGoal(values.goalId);

    if (!account || !goal) {
        notify("Select a valid account and savings goal.");
        return;
    }

    if (!getValidDate(values.date)) {
        notify("Select a valid contribution date.");
        return;
    }

    const existing = state.contributions.find(
        item => item.id === values.recordId
    );

    // Exclude the contribution being edited from the available balance.
    const available = getAvailableBalance(
        account,
        existing?.id || null
    );

    if (amount > available) {
        notify(
            `Insufficient available balance. You have ${money(available)} available.`
        );
        return;
    }

    const record = {
        ...(existing || {}),
        id: existing?.id || createId(),
        goalId: goal.id,
        accountId: account.id,
        amount,
        date: values.date,
        note: values.note.trim()
    };

    const success = await saveRecord(
        MODULES.contributions,
        record,
        "Savings contribution saved."
    );

    if (success) closeWorkspace();
}


/* =====================================================
   GENERAL FORM MODAL
===================================================== */

function setupFormStyles() {
    if ($("#dag-form-styles")) return;

    const style = document.createElement("style");
    style.id = "dag-form-styles";

    style.textContent = `
        .dag-modal-backdrop {
            position: fixed;
            inset: 0;
            z-index: 9998;
            background: rgba(0,0,0,.48);
            display: grid;
            place-items: center;
            padding: 18px;
        }

        .dag-modal {
            width: min(100%, 480px);
            max-height: 90vh;
            overflow-y: auto;
            background: var(--surface);
            color: var(--text);
            border: 1px solid var(--border);
            border-radius: var(--radius);
            padding: 24px;
            box-shadow: 0 20px 60px rgba(0,0,0,.2);
        }

        .dag-modal h2 {
            margin: 0 0 6px;
            color: var(--navy);
            font-size: 21px;
        }

        .dag-modal-description {
            color: var(--text-muted);
            margin: 0 0 22px;
            font-size: 13px;
        }

        .dag-form-field {
            display: flex;
            flex-direction: column;
            gap: 7px;
            margin-bottom: 16px;
        }

        .dag-form-field label {
            color: var(--text);
            font-size: 13px;
            font-weight: 700;
        }

        .dag-form-field input,
        .dag-form-field select,
        .dag-form-field textarea {
            width: 100%;
            min-height: 43px;
            padding: 10px 12px;
            color: var(--text);
            background: var(--background);
            border: 1px solid var(--border);
            border-radius: 9px;
            font: inherit;
        }

        .dag-form-field textarea {
            min-height: 85px;
            resize: vertical;
        }

        .dag-modal-actions {
            display: flex;
            justify-content: flex-end;
            gap: 10px;
            margin-top: 24px;
        }

        .dag-modal-actions button {
            border: 1px solid var(--border);
            border-radius: 9px;
            padding: 10px 16px;
            cursor: pointer;
            font: inherit;
            font-weight: 700;
        }

        .dag-modal-cancel {
            background: var(--surface);
            color: var(--text);
        }

        .dag-modal-submit {
            background: var(--navy);
            color: white;
        }

        .dag-row-actions {
            display: flex;
            gap: 7px;
            flex-wrap: wrap;
        }

        .dag-row-actions button {
            border: 1px solid var(--border);
            background: var(--surface);
            color: var(--text);
            border-radius: 7px;
            padding: 5px 9px;
            cursor: pointer;
        }

        .dag-row-actions button:disabled {
            opacity: .5;
            cursor: not-allowed;
        }

        .dag-sync-label,
        .dag-field-hint {
            font-size: 12px;
            color: var(--text-muted);
        }

        .dag-contribution-list {
            margin-top: 18px;
            padding-top: 14px;
            border-top: 1px solid var(--border);
        }

        .dag-contribution-row {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 12px;
            padding: 9px 0;
            font-size: 12px;
        }

        .dag-contribution-row > div:first-child {
            display: flex;
            flex-direction: column;
            gap: 3px;
        }

        [hidden] {
            display: none !important;
        }
    `;

    document.head.appendChild(style);
}

function openForm({
    title,
    description = "",
    fields,
    initial = {},
    onSubmit
}) {
    $(".dag-modal-backdrop")?.remove();

    const backdrop = document.createElement("div");
    backdrop.className = "dag-modal-backdrop";

    const modal = document.createElement("form");
    modal.className = "dag-modal";

    const fieldHTML = fields.map(field => {
        const value = initial[field.name] ?? field.value ?? "";
        const id = `dag-field-${field.name}`;

        let control;

        if (field.type === "select") {
            control = `
                <select
                    id="${id}"
                    name="${escapeHTML(field.name)}"
                    ${field.required ? "required" : ""}
                >
                    ${field.options.map(option => {
                const optionValue = option.value ?? option;
                const optionLabel = option.label ?? option;

                return `
                            <option
                                value="${escapeHTML(optionValue)}"
                                ${String(value) === String(optionValue)
                        ? "selected" : ""}
                            >
                                ${escapeHTML(optionLabel)}
                            </option>
                        `;
            }).join("")}
                </select>
            `;
        } else if (field.type === "textarea") {
            control = `
                <textarea
                    id="${id}"
                    name="${escapeHTML(field.name)}"
                    placeholder="${escapeHTML(field.placeholder || "")}"
                    ${field.required ? "required" : ""}
                >${escapeHTML(value)}</textarea>
            `;
        } else {
            control = `
                <input
                    id="${id}"
                    type="${escapeHTML(field.type || "text")}"
                    name="${escapeHTML(field.name)}"
                    value="${escapeHTML(value)}"
                    placeholder="${escapeHTML(field.placeholder || "")}"
                    ${field.required ? "required" : ""}
                    ${field.min !== undefined ? `min="${field.min}"` : ""}
                    ${field.step !== undefined ? `step="${field.step}"` : ""}
                >
            `;
        }

        return `
            <div class="dag-form-field">
                <label for="${id}">
                    ${escapeHTML(field.label)}
                </label>
                ${control}
            </div>
        `;
    }).join("");

    modal.innerHTML = `
        <h2>${escapeHTML(title)}</h2>

        <p class="dag-modal-description">
            ${escapeHTML(description)}
        </p>

        ${fieldHTML}

        <div class="dag-modal-actions">
            <button
                type="button"
                class="dag-modal-cancel"
                data-cancel
            >
                Cancel
            </button>

            <button type="submit" class="dag-modal-submit">
                Save
            </button>
        </div>
    `;

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const close = () => backdrop.remove();

    backdrop.addEventListener("click", event => {
        if (event.target === backdrop) close();
    });

    $("[data-cancel]", modal).addEventListener("click", close);

    modal.addEventListener("submit", async event => {
        event.preventDefault();

        if (!modal.reportValidity()) return;

        const values = Object.fromEntries(
            new FormData(modal).entries()
        );

        const button = $('button[type="submit"]', modal);

        if (button.disabled) return;

        button.disabled = true;
        button.textContent = "Saving...";

        try {
            const success = await onSubmit(values);

            if (success !== false) close();
        } catch (error) {
            console.error("Dağ form error:", error);
            notify("Something went wrong.");
        } finally {
            if (button.isConnected) {
                button.disabled = false;
                button.textContent = "Save";
            }
        }
    });

    $("input, select, textarea", modal)?.focus();
}


/* =====================================================
   ACCOUNT FORM
===================================================== */

function openAccountForm(existing = null) {
    openForm({
        title: existing ? "Edit account" : "Add account",
        description: "Create a cash, bank or digital account.",

        initial: existing || {
            type: "Cash",
            openingBalance: 0
        },

        fields: [
            {
                name: "name",
                label: "Account name",
                required: true
            },
            {
                name: "type",
                label: "Account type",
                type: "select",
                required: true,
                options: ACCOUNT_TYPES
            },
            {
                name: "openingBalance",
                label: "Opening balance (Rs.)",
                type: "number",
                min: "0",
                step: "0.01",
                required: true
            },
            {
                name: "description",
                label: "Description (optional)"
            }
        ],

        onSubmit: async values => {
            const openingBalance = Number(values.openingBalance);

            if (
                !values.name.trim() ||
                !Number.isFinite(openingBalance) ||
                openingBalance < 0
            ) {
                notify("Enter valid account details.");
                return false;
            }

            return saveRecord(MODULES.accounts, {
                ...(existing || {}),
                id: existing?.id || createId(),
                name: values.name.trim(),
                type: values.type,
                openingBalance,
                description: values.description.trim()
            });
        }
    });
}


/* =====================================================
   BUDGET FORM
===================================================== */

function openBudgetForm(existing = null) {
    const used = state.budgets
        .filter(item => item.id !== existing?.id)
        .map(item => item.category);

    const options = CATEGORIES.filter(category =>
        !used.includes(category) ||
        category === existing?.category
    );

    openForm({
        title: existing ? "Edit budget" : "Create budget",
        description: "Set a monthly spending limit.",
        initial: existing || {},

        fields: [
            {
                name: "category",
                label: "Category",
                type: "select",
                required: true,
                options
            },
            {
                name: "limit",
                label: "Monthly limit (Rs.)",
                type: "number",
                min: "0.01",
                step: "0.01",
                required: true
            }
        ],

        onSubmit: async values => {
            const limit = Number(values.limit);

            if (!Number.isFinite(limit) || limit <= 0) {
                notify("Enter a valid budget.");
                return false;
            }

            const duplicate = state.budgets.some(item =>
                item.category === values.category &&
                item.id !== existing?.id
            );

            if (duplicate) {
                notify("A budget already exists for this category.");
                return false;
            }

            return saveRecord(MODULES.budgets, {
                ...(existing || {}),
                id: existing?.id || createId(),
                category: values.category,
                limit,
                period: "monthly"
            });
        }
    });
}


/* =====================================================
   EVENT FORM
===================================================== */

function openEventForm(existing = null) {
    openForm({
        title: existing ? "Edit event" : "Create event",
        description: "Group expenses for a trip, wedding or occasion.",

        initial: existing || {
            date: todayString()
        },

        fields: [
            {
                name: "name",
                label: "Event name",
                required: true
            },
            {
                name: "date",
                label: "Date",
                type: "date",
                required: true
            },
            {
                name: "budget",
                label: "Budget (optional)",
                type: "number",
                min: "0",
                step: "0.01"
            },
            {
                name: "description",
                label: "Description (optional)",
                type: "textarea"
            }
        ],

        onSubmit: async values => {
            const budget = values.budget === ""
                ? null
                : Number(values.budget);

            if (
                budget !== null &&
                (!Number.isFinite(budget) || budget < 0)
            ) {
                notify("Enter a valid event budget.");
                return false;
            }

            return saveRecord(MODULES.events, {
                ...(existing || {}),
                id: existing?.id || createId(),
                name: values.name.trim(),
                date: values.date,
                budget,
                description: values.description.trim()
            });
        }
    });
}


/* =====================================================
   SAVINGS GOAL FORM
===================================================== */

function openGoalForm(existing = null) {
    const baseSaved = existing
        ? getGoalBase(existing)
        : 0;

    openForm({
        title: existing ? "Edit savings goal" : "New savings goal",
        description: "Set a target and track your progress.",

        initial: {
            ...(existing || {}),
            savedAmount: baseSaved
        },

        fields: [
            {
                name: "name",
                label: "Goal name",
                required: true,
                placeholder: "e.g. New laptop"
            },
            {
                name: "target",
                label: "Target amount (Rs.)",
                type: "number",
                min: "0.01",
                step: "0.01",
                required: true
            },
            {
                name: "savedAmount",
                label: "Already saved before tracking (Rs.)",
                type: "number",
                min: "0",
                step: "0.01",
                required: true
            },
            {
                name: "description",
                label: "Description (optional)"
            }
        ],

        onSubmit: async values => {
            const target = Number(values.target);
            const baseSavedAmount = Number(values.savedAmount);

            if (
                !values.name.trim() ||
                !Number.isFinite(target) ||
                target <= 0 ||
                !Number.isFinite(baseSavedAmount) ||
                baseSavedAmount < 0
            ) {
                notify("Enter valid savings details.");
                return false;
            }

            return saveRecord(MODULES.goals, {
                ...(existing || {}),
                id: existing?.id || createId(),
                name: values.name.trim(),
                target,
                baseSavedAmount,
                savedAmount: baseSavedAmount,
                description: values.description.trim()
            });
        }
    });
}


/* =====================================================
   OVERVIEW
===================================================== */

function renderOverview() {
    $("#stat-balance").textContent = money(getTotalBalance());
    $("#stat-income").textContent = money(getMonthIncome());
    $("#stat-expenses").textContent = money(getMonthExpenses());
    $("#stat-savings").textContent = money(getMonthNetSavings());

    const period = $("#period-selector");

    if (period) {
        period.value =
            `${state.currentYear}-${String(state.currentMonth + 1).padStart(2, "0")}`;
    }

    renderRecentTransactions();
    renderSpendingBreakdown();
}

function renderRecentTransactions() {
    const container = $(".dag-transaction-list");

    if (!container) return;

    const records = sortNewest(state.transactions).slice(0, 5);

    if (!records.length) {
        container.innerHTML = emptyState(
            "No transactions yet. Add your first transaction to get started."
        );

        return;
    }

    container.innerHTML = records.map(item => {
        const account = getAccount(item.accountId);
        const income = item.type === "income";

        return `
            <div class="dag-transaction">
                <div class="dag-transaction-icon">
                    ${income ? "↙" : "↗"}
                </div>

                <div class="dag-transaction-info">
                    <strong>${escapeHTML(item.title)}</strong>

                    <span>
                        ${escapeHTML(dateString(item.date))}
                        ·
                        ${escapeHTML(account?.name || "Unknown account")}
                    </span>
                </div>

                <div class="dag-transaction-amount ${income ? "income" : "expense"}">
                    ${income ? "+" : "−"} ${money(item.amount)}
                </div>
            </div>
        `;
    }).join("");
}

function renderSpendingBreakdown() {
    const card = $(".dag-spending-card");

    if (!card) return;

    const totals = getCategoryExpenses();

    const entries = Object.entries(totals)
        .sort((a, b) => b[1] - a[1]);

    const total = entries.reduce(
        (sum, item) => sum + item[1],
        0
    );

    $(".dag-spending-total strong", card).textContent =
        money(total);

    $(".dag-spending-bar", card).innerHTML =
        entries.map(([category, amount]) => `
            <span
                title="${escapeHTML(category)}: ${money(amount)}"
                style="width:${total ? amount / total * 100 : 0}%"
            ></span>
        `).join("");

    $(".dag-category-list", card).innerHTML = entries.length
        ? entries.map(([category, amount]) => `
            <div class="dag-category-row">
                <span>${escapeHTML(category)}</span>
                <strong>${money(amount)}</strong>
            </div>
        `).join("")
        : emptyState("Your spending breakdown will appear here.");
}


/* =====================================================
   TRANSACTION TABLE
===================================================== */

function getFilteredTransactions() {
    return sortNewest(state.transactions).filter(item => {
        const searchText = [
            item.title,
            item.category,
            item.note,
            getAccount(item.accountId)?.name,
            getEvent(item.eventId)?.name
        ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();

        const matchesSearch =
            !state.search ||
            searchText.includes(state.search.toLowerCase());

        const matchesType =
            state.typeFilter === "All types" ||
            item.type === state.typeFilter.toLowerCase();

        const matchesCategory =
            state.categoryFilter === "All categories" ||
            item.category === state.categoryFilter;

        return (
            matchesSearch &&
            matchesType &&
            matchesCategory
        );
    });
}

function renderTransactions() {
    const body = $(".dag-table tbody");

    if (!body) return;

    const records = getFilteredTransactions();

    body.innerHTML = records.length
        ? records.map(item => {
            const income = item.type === "income";
            const account = getAccount(item.accountId);
            const event = getEvent(item.eventId);

            return `
                <tr>
                    <td>
                        <div class="dag-table-name">
                            <span class="dag-table-icon">
                                ${income ? "↙" : "↗"}
                            </span>

                            <div>
                                <strong>${escapeHTML(item.title)}</strong>
                                <small>${escapeHTML(item.category)}</small>
                            </div>
                        </div>
                    </td>

                    <td>${escapeHTML(dateString(item.date))}</td>

                    <td>${escapeHTML(account?.name || "Unknown")}</td>

                    <td>
                        ${event
                    ? `<span class="dag-event-tag">${escapeHTML(event.name)}</span>`
                    : `<span class="dag-no-event">—</span>`
                }
                    </td>

                    <td class="${income ? "income" : "expense"}">
                        ${income ? "+" : "−"} ${money(item.amount)}
                    </td>

                    <td>
                        <div class="dag-row-actions">
                            <button
                                type="button"
                                data-edit-transaction="${escapeHTML(item.id)}"
                            >
                                Edit
                            </button>

                            <button
                                type="button"
                                data-delete-transaction="${escapeHTML(item.id)}"
                            >
                                Delete
                            </button>
                        </div>
                    </td>
                </tr>
            `;
        }).join("")
        : `
            <tr>
                <td colspan="6">
                    ${emptyState("No matching transactions found.")}
                </td>
            </tr>
        `;

    const footer = $(".dag-table-footer span");

    if (footer) {
        footer.textContent =
            `Showing ${records.length} transaction(s)`;
    }
}


/* =====================================================
   ACCOUNTS
===================================================== */

function renderAccounts() {
    const container = $(".dag-account-grid");

    if (!container) return;

    if (!state.accounts.length) {
        container.innerHTML = emptyState(
            "No accounts yet. Create your first account."
        );

        return;
    }

    container.innerHTML = state.accounts.map(account => {
        const balance = getAccountBalance(account);
        const available = getAvailableBalance(account);
        const allocated = getAccountAllocated(account.id);

        const linkedTransactions =
            getAccountTransactions(account.id).length;

        const linkedContributions =
            getAccountContributions(account.id).length;

        return `
            <article class="dag-account-card">
                <div class="dag-account-top">
                    <span class="dag-account-icon">
                        ${account.type === "Cash" ? "₨" : "◈"}
                    </span>

                    <span class="dag-account-type">
                        ${escapeHTML(account.type)}
                    </span>
                </div>

                <h3>${escapeHTML(account.name)}</h3>

                <p>
                    ${escapeHTML(account.description || "Personal account")}
                </p>

                <div class="dag-account-balance">
                    ${money(balance)}
                </div>

                <div class="dag-account-available">
                    <small>Available balance</small>
                    <strong>${money(available)}</strong>
                </div>

                ${allocated > 0 ? `
                    <small class="dag-sync-label">
                        ${money(allocated)} allocated to savings goals
                    </small>
                ` : ""}

                <div class="dag-row-actions">
                    <button
                        type="button"
                        data-edit-account="${escapeHTML(account.id)}"
                    >
                        Edit
                    </button>

                    <button
                        type="button"
                        data-delete-account="${escapeHTML(account.id)}"
                        ${(linkedTransactions || linkedContributions)
                ? "disabled title='This account has linked records'"
                : ""}
                    >
                        Delete
                    </button>
                </div>
            </article>
        `;
    }).join("");
}


/* =====================================================
   BUDGETS
===================================================== */

function renderBudgets() {
    const container = $(".dag-budget-grid");

    if (!container) return;

    if (!state.budgets.length) {
        container.innerHTML = emptyState(
            "No budgets yet. Create a monthly budget to monitor spending."
        );

        return;
    }

    container.innerHTML = state.budgets.map(budget => {
        const spent = getBudgetSpending(budget);
        const limit = number(budget.limit);
        const progress = percentage(spent, limit);
        const remaining = limit - spent;
        const warning = progress >= 80;

        return `
            <article class="dag-card dag-budget-card">
                <div class="dag-budget-top">
                    <div class="dag-budget-category">
                        <div>
                            <h3>${escapeHTML(budget.category)}</h3>
                            <span>Monthly budget</span>
                        </div>
                    </div>

                    <span class="dag-budget-status ${warning ? "warning" : ""}">
                        ${progress >= 100
                ? "Limit reached"
                : warning
                    ? "Near limit"
                    : "On track"}
                    </span>
                </div>

                <div class="dag-budget-numbers">
                    <strong>${money(spent)}</strong>
                    <span>of ${money(limit)}</span>
                </div>

                <div class="dag-progress-track">
                    <div
                        class="dag-progress-fill ${warning ? "warning-fill" : ""}"
                        style="width:${progress}%"
                    ></div>
                </div>

                <div class="dag-budget-bottom">
                    <span>${Math.round(progress)}% used</span>

                    <strong>
                        ${remaining >= 0
                ? `${money(remaining)} left`
                : `${money(Math.abs(remaining))} over`}
                    </strong>
                </div>

                <div class="dag-row-actions">
                    <button
                        type="button"
                        data-edit-budget="${escapeHTML(budget.id)}"
                    >
                        Edit
                    </button>

                    <button
                        type="button"
                        data-delete-budget="${escapeHTML(budget.id)}"
                    >
                        Delete
                    </button>
                </div>
            </article>
        `;
    }).join("");
}


/* =====================================================
   EVENTS
===================================================== */

function renderEvents() {
    const container = $(".dag-event-grid");

    if (!container) return;

    if (!state.events.length) {
        container.innerHTML = emptyState(
            "No events yet. Create an event to group special expenses."
        );

        return;
    }

    container.innerHTML = state.events.map(event => {
        const transactions = getEventTransactions(event.id);
        const spending = getEventSpending(event.id);

        const budget =
            event.budget === null ||
                event.budget === undefined
                ? null
                : number(event.budget);

        const progress = budget
            ? percentage(spending, budget)
            : 0;

        return `
            <article class="dag-card dag-event-card">
                <div class="dag-event-top">
                    <span class="dag-event-icon">✦</span>

                    <span class="dag-event-date">
                        ${escapeHTML(dateString(event.date))}
                    </span>
                </div>

                <h3>${escapeHTML(event.name)}</h3>

                <p>
                    ${escapeHTML(event.description || "Event expenses")}
                </p>

                <div class="dag-event-spending">
                    <div>
                        <span>Total spent</span>
                        <strong>${money(spending)}</strong>
                    </div>

                    <div class="dag-event-count">
                        ${transactions.length} transactions
                    </div>
                </div>

                ${budget !== null ? `
                    <div class="dag-event-progress">
                        <div style="width:${progress}%"></div>
                    </div>

                    <div class="dag-event-bottom">
                        <span>Budget: ${money(budget)}</span>

                        <strong>
                            ${budget >= spending
                    ? `${money(budget - spending)} left`
                    : `${money(spending - budget)} over`}
                        </strong>
                    </div>
                ` : `
                    <div class="dag-event-bottom">
                        <span>No budget set</span>
                        <strong>${transactions.length} transactions</strong>
                    </div>
                `}

                <div class="dag-row-actions">
                    <button
                        type="button"
                        data-view-event="${escapeHTML(event.id)}"
                    >
                        View
                    </button>

                    <button
                        type="button"
                        data-edit-event="${escapeHTML(event.id)}"
                    >
                        Edit
                    </button>

                    <button
                        type="button"
                        data-delete-event="${escapeHTML(event.id)}"
                        ${transactions.length
                ? "disabled title='This event has transactions'"
                : ""}
                    >
                        Delete
                    </button>
                </div>
            </article>
        `;
    }).join("");
}

function viewEvent(eventId) {
    const event = getEvent(eventId);

    if (!event) return;

    const records = sortNewest(
        getEventTransactions(eventId)
    );

    const spending = getEventSpending(eventId);

    const details = records.length
        ? records.map(item => `
            <div class="dag-transaction">
                <div class="dag-transaction-info">
                    <strong>${escapeHTML(item.title)}</strong>

                    <span>
                        ${escapeHTML(dateString(item.date))}
                        ·
                        ${escapeHTML(getAccount(item.accountId)?.name || "Unknown account")}
                    </span>
                </div>

                <strong class="${item.type === "income" ? "income" : "expense"}">
                    ${item.type === "income" ? "+" : "−"}
                    ${money(item.amount)}
                </strong>
            </div>
        `).join("")
        : emptyState("No transactions linked to this event.");

    const backdrop = document.createElement("div");

    backdrop.className = "dag-modal-backdrop";

    backdrop.innerHTML = `
        <div class="dag-modal">
            <h2>${escapeHTML(event.name)}</h2>

            <p class="dag-modal-description">
                ${escapeHTML(event.description || "")}
            </p>

            <h3>Total spending: ${money(spending)}</h3>

            ${event.budget !== null && event.budget !== undefined
            ? `<p>Budget remaining: ${money(number(event.budget) - spending)}</p>`
            : ""}

            <div>${details}</div>

            <div class="dag-modal-actions">
                <button
                    type="button"
                    class="dag-modal-cancel"
                    data-close
                >
                    Close
                </button>
            </div>
        </div>
    `;

    document.body.appendChild(backdrop);

    backdrop.addEventListener("click", event => {
        if (
            event.target === backdrop ||
            event.target.closest("[data-close]")
        ) {
            backdrop.remove();
        }
    });
}


/* =====================================================
   SAVINGS GOALS AND CONTRIBUTIONS
===================================================== */

function renderGoals() {
    const container = $(".dag-savings-grid");

    if (!container) return;

    if (!state.goals.length) {
        container.innerHTML = emptyState(
            "No savings goals yet. Create one to start tracking progress."
        );

        return;
    }

    container.innerHTML = state.goals.map(goal => {
        const saved = getGoalSaved(goal);
        const target = number(goal.target);
        const progress = percentage(saved, target);

        const contributions = sortNewest(
            getGoalContributions(goal.id)
        );

        return `
            <article class="dag-card dag-savings-card">
                <div class="dag-savings-icon">✧</div>

                <h3>${escapeHTML(goal.name)}</h3>

                <p>
                    ${escapeHTML(goal.description || "Savings goal")}
                </p>

                <div class="dag-savings-amount">
                    <strong>${money(saved)}</strong>
                    <span>of ${money(target)}</span>
                </div>

                <div class="dag-progress-track">
                    <div
                        class="dag-progress-fill"
                        style="width:${progress}%"
                    ></div>
                </div>

                <div class="dag-budget-bottom">
                    <span>${Math.round(progress)}% completed</span>

                    <strong>
                        ${money(Math.max(0, target - saved))} to go
                    </strong>
                </div>

                <div class="dag-row-actions">
                    <button
                        type="button"
                        data-add-contribution="${escapeHTML(goal.id)}"
                    >
                        + Contribute
                    </button>

                    <button
                        type="button"
                        data-edit-goal="${escapeHTML(goal.id)}"
                    >
                        Edit
                    </button>

                    <button
                        type="button"
                        data-delete-goal="${escapeHTML(goal.id)}"
                        ${contributions.length
                ? "disabled title='Delete linked contributions first'"
                : ""}
                    >
                        Delete
                    </button>
                </div>

                ${contributions.length ? `
                    <div class="dag-contribution-list">
                        <strong>Recent contributions</strong>

                        ${contributions.slice(0, 5).map(item => `
                            <div class="dag-contribution-row">
                                <div>
                                    <strong>${money(item.amount)}</strong>

                                    <span>
                                        ${escapeHTML(dateString(item.date))}
                                        ·
                                        ${escapeHTML(getAccount(item.accountId)?.name || "Unknown account")}
                                    </span>
                                </div>

                                <div class="dag-row-actions">
                                    <button
                                        type="button"
                                        data-edit-contribution="${escapeHTML(item.id)}"
                                    >
                                        Edit
                                    </button>

                                    <button
                                        type="button"
                                        data-delete-contribution="${escapeHTML(item.id)}"
                                    >
                                        Delete
                                    </button>
                                </div>
                            </div>
                        `).join("")}
                    </div>
                ` : ""}
            </article>
        `;
    }).join("");
}


/* =====================================================
   RENDER ALL
===================================================== */

function renderAll() {
    renderOverview();
    renderTransactions();
    renderAccounts();
    renderBudgets();
    renderEvents();
    renderGoals();

    if (workspace && !workspace.hidden) {
        populateWorkspaceSelects();
        updateAccountHint();
    }
}


/* =====================================================
   FILTERS AND PERIOD
===================================================== */

function setupFilters() {
    $(".dag-search input")?.addEventListener("input", event => {
        state.search = event.target.value.trim();
        renderTransactions();
    });

    const selects = $$(".dag-filters select");

    selects[0]?.addEventListener("change", event => {
        state.typeFilter = event.target.value;
        renderTransactions();
    });

    selects[1]?.addEventListener("change", event => {
        state.categoryFilter = event.target.value;
        renderTransactions();
    });

    $("#period-selector")?.addEventListener("change", event => {
        const [year, month] = event.target.value
            .split("-")
            .map(Number);

        if (!year || !month) return;

        state.currentYear = year;
        state.currentMonth = month - 1;

        renderAll();
    });
}


/* =====================================================
   EXPORT
===================================================== */

function csvSafeValue(value) {
    let text = String(value ?? "");

    if (/^[\s]*[=+\-@]/.test(text)) {
        text = `'${text}`;
    }

    return `"${text.replace(/"/g, '""')}"`;
}

function exportTransactions() {
    if (!state.transactions.length) {
        notify("There are no transactions to export.");
        return;
    }

    const rows = [
        [
            "Date",
            "Description",
            "Type",
            "Category",
            "Account",
            "Event",
            "Amount",
            "Note"
        ],

        ...sortNewest(state.transactions).map(item => [
            item.date,
            item.title,
            item.type,
            item.category,
            getAccount(item.accountId)?.name || "",
            getEvent(item.eventId)?.name || "",
            item.amount,
            item.note || ""
        ])
    ];

    const csv = rows
        .map(row => row.map(csvSafeValue).join(","))
        .join("\r\n");

    const blob = new Blob(
        ["\uFEFF" + csv],
        { type: "text/csv;charset=utf-8;" }
    );

    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");

    anchor.href = url;
    anchor.download = "dag-transactions.csv";

    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();

    setTimeout(() => URL.revokeObjectURL(url), 1000);

    notify("Transactions exported.");
}


/* =====================================================
   BUTTONS
===================================================== */

function setupButtons() {
    $$("[data-export]").forEach(button => {
        button.addEventListener("click", exportTransactions);
    });

    $$("[data-add-account]").forEach(button => {
        button.addEventListener("click", () => openAccountForm());
    });

    $$("[data-add-budget]").forEach(button => {
        button.addEventListener("click", () => openBudgetForm());
    });

    $$("[data-add-event]").forEach(button => {
        button.addEventListener("click", () => openEventForm());
    });

    $$("[data-add-goal]").forEach(button => {
        button.addEventListener("click", () => openGoalForm());
    });
}


/* =====================================================
   DELEGATED ACTIONS
===================================================== */

function setupActions() {
    document.addEventListener("click", async event => {
        const button = event.target.closest("button");

        if (!button) return;

        const actions = [
            ["editTransaction", state.transactions, openTransactionWorkspace],
            ["editAccount", state.accounts, openAccountForm],
            ["editBudget", state.budgets, openBudgetForm],
            ["editEvent", state.events, openEventForm],
            ["editGoal", state.goals, openGoalForm]
        ];

        for (const [attribute, records, handler] of actions) {
            const id = button.dataset[attribute];

            if (!id) continue;

            const record = records.find(item => item.id === id);

            if (record) {
                handler(record);
            }

            return;
        }

        if (button.dataset.addContribution) {
            openContributionWorkspace(
                null,
                button.dataset.addContribution
            );

            return;
        }

        if (button.dataset.editContribution) {
            const contribution = state.contributions.find(
                item => item.id === button.dataset.editContribution
            );

            if (contribution) {
                openContributionWorkspace(contribution);
            }

            return;
        }

        if (button.dataset.deleteContribution) {
            await deleteRecord(
                MODULES.contributions,
                button.dataset.deleteContribution
            );

            return;
        }

        if (button.dataset.viewEvent) {
            viewEvent(button.dataset.viewEvent);
            return;
        }

        const deleteActions = [
            ["deleteTransaction", MODULES.transactions, () => true],

            [
                "deleteAccount",
                MODULES.accounts,
                id =>
                    getAccountTransactions(id).length === 0 &&
                    getAccountContributions(id).length === 0
            ],

            ["deleteBudget", MODULES.budgets, () => true],

            [
                "deleteEvent",
                MODULES.events,
                id => getEventTransactions(id).length === 0
            ],

            [
                "deleteGoal",
                MODULES.goals,
                id => getGoalContributions(id).length === 0
            ]
        ];

        for (const [attribute, moduleName, canDelete] of deleteActions) {
            const id = button.dataset[attribute];

            if (!id) continue;

            if (!canDelete(id)) {
                notify(
                    "This record still has linked financial activity."
                );

                return;
            }

            await deleteRecord(moduleName, id);

            return;
        }
    });
}


/* =====================================================
   NAVIGATION
===================================================== */

function setupNavigation() {
    $$(".dag-nav-link").forEach(link => {
        link.addEventListener("click", () => {
            $$(".dag-nav-link").forEach(item => {
                item.classList.remove("active");
            });

            link.classList.add("active");
        });
    });
}


/* =====================================================
   AUTHENTICATION AND SYNC
===================================================== */

function setupAuthentication() {
    if (authListenerRegistered) return;

    authListenerRegistered = true;

    onAuthStateChanged(auth, async user => {
        const newUserId = user?.uid || null;

        if (newUserId === state.currentUserId) return;

        state.currentUserId = newUserId;

        if (!newUserId) {
            state.transactions = [];
            state.accounts = [];
            state.budgets = [];
            state.goals = [];
            state.events = [];
            state.contributions = [];

            closeWorkspace();
            renderAll();

            return;
        }

        try {
            await loadAllData(true);
        } catch (error) {
            console.error("Dağ cloud loading failed:", error);
            notify("Could not load your cloud data.");
        }
    });
}

window.addEventListener("online", async () => {
    try {
        await syncPendingChanges();
        await loadAllData(true);

        notify("Connection restored. Data synced.");
    } catch (error) {
        console.error("Dağ sync error:", error);

        notify("Connection restored, but syncing failed.");
    }
});

window.addEventListener("offline", () => {
    notify("You're offline. Changes will be saved locally.");
});


/* =====================================================
   DEBUG HELPERS
===================================================== */

window.debugDagSavings = async () => {
    const [goals, contributions] = await Promise.all([
        getModuleRecords(MODULES.goals),
        getModuleRecords(MODULES.contributions)
    ]);

    console.table(goals);
    console.table(contributions);

    return {
        goals,
        contributions
    };
};

window.debugDagData = async () => {
    const result = {};

    for (const [key, moduleName] of Object.entries(MODULES)) {
        result[key] = await getModuleRecords(moduleName);
    }

    console.log("Dağ data:", result);

    return result;
};


/* =====================================================
   INITIALIZATION
===================================================== */

async function initializeDag() {
    if (
        document.body.dataset.page !== "dag" ||
        state.initialized
    ) {
        return;
    }

    state.initialized = true;

    setupFormStyles();
    setupNavigation();
    setupWorkspace();
    setupFilters();
    setupButtons();
    setupActions();

    try {
        await initializeDatabase();
        await loadAllData(false);

        setupAuthentication();
    } catch (error) {
        console.error("Dağ initialization failed:", error);

        notify("Dağ could not be initialized.");

        state.initialized = false;
    }
}

if (document.readyState === "loading") {
    document.addEventListener(
        "DOMContentLoaded",
        initializeDag,
        { once: true }
    );
} else {
    initializeDag();
}