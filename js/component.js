
/* ========================================
   THEME SETTINGS
======================================== */

const THEME_STORAGE_KEY = "candarli-theme";

(function applyInitialTheme() {
    const savedTheme = localStorage.getItem(THEME_STORAGE_KEY);

    document.documentElement.dataset.theme =
        savedTheme === "dark" ? "dark" : "light";
})();


import { auth } from "./firebase.js";
import { syncPendingChanges } from "./db.js";

import {
    onAuthStateChanged,
    signOut
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-auth.js";


/* ========================================
   GLOBAL SECURITY SETTINGS
======================================== */

const SITE_PIN = "1728";
const PIN_STORAGE_KEY = "candarli-site-unlocked";

const MODULE_SECURITY = {
    journal: { requiresUnlock: true },
    dag: { requiresUnlock: true },

    home: { requiresUnlock: false },
    codes: { requiresUnlock: false },
    contacts: { requiresUnlock: false },
    tasks: { requiresUnlock: false },
    coal: { requiresUnlock: false }
};

let pendingProtectedNavigation = null;


function isSiteUnlocked() {
    return sessionStorage.getItem(PIN_STORAGE_KEY) === "true";
}

function currentModuleRequiresUnlock() {
    const page = document.body.dataset.page;
    return MODULE_SECURITY[page]?.requiresUnlock === true;
}


/* ========================================
   GLOBAL SECURITY UI
======================================== */

function announceSecurityState() {
    updateFurnaceUnlockButton();

    window.dispatchEvent(
        new CustomEvent("site-lock-state-changed", {
            detail: {
                unlocked: isSiteUnlocked()
            }
        })
    );
}


/* ========================================
   PROTECTED MODULE NAVIGATION
======================================== */

window.addEventListener("request-protected-module", event => {
    const destination = event.detail?.destination;

    if (!destination) return;

    if (isSiteUnlocked()) {
        window.location.href = destination;
        return;
    }

    pendingProtectedNavigation = destination;
    showPinLock();
});


/* ========================================
   LOAD COMPONENTS
======================================== */

async function loadComponents() {
    try {
        const response = await fetch("components.html");

        if (!response.ok) {
            throw new Error("Failed to load components.html");
        }

        const html = await response.text();
        const parser = new DOMParser();
        const doc = parser.parseFromString(html, "text/html");


        const notification = doc.querySelector("#notification");

        if (notification) {
            document.body.appendChild(notification);
        }


        const pinLock = doc.querySelector("#site-pin-lock");

        if (pinLock) {
            document.body.appendChild(pinLock);
        }


        const confirmModal = doc.querySelector("#confirm-modal");

        if (confirmModal) {
            document.body.appendChild(confirmModal);
        }


        const navbar = doc.querySelector("#navbar-component");
        const navbarTarget = document.querySelector("#navbar");

        if (navbar && navbarTarget) {
            navbarTarget.replaceWith(navbar);

            setupAuthUI();
            setupTheme();
            setupFurnaceUnlockButton();
        }


        if (pinLock) {
            setupPinLock();
        }


        setActiveNav();


        const footer = doc.querySelector("#footer-component");
        const footerTarget = document.querySelector("#footer");

        if (footer && footerTarget) {
            footerTarget.replaceWith(footer);
        }


        const editorToolbar =
            doc.querySelector("#editor-toolbar-component");

        const editorToolbarTarget =
            document.querySelector("#editor-toolbar");

        if (editorToolbar && editorToolbarTarget) {
            editorToolbarTarget.replaceWith(editorToolbar);
        }


        updateConnectionStatus();

        announceSecurityState();

        window.dispatchEvent(
            new CustomEvent("components-loaded")
        );

    } catch (error) {
        console.error("Component loading error:", error);
    }
}


/* ========================================
   THEME
======================================== */

function setupTheme() {
    const toggle = document.querySelector("#theme-toggle");

    if (!toggle || toggle.dataset.themeSetup === "true") {
        return;
    }

    toggle.dataset.themeSetup = "true";

    updateThemeButton();

    toggle.addEventListener("click", () => {
        const currentTheme =
            document.documentElement.dataset.theme;

        const newTheme =
            currentTheme === "dark" ? "light" : "dark";

        document.documentElement.dataset.theme = newTheme;

        localStorage.setItem(THEME_STORAGE_KEY, newTheme);

        updateThemeButton();
    });
}


function updateThemeButton() {
    const toggle = document.querySelector("#theme-toggle");

    if (!toggle) return;

    const icon = toggle.querySelector(".theme-toggle-icon i");
    const currentTheme = document.documentElement.dataset.theme;

    if (currentTheme === "dark") {
        if (icon) icon.className = "fa-solid fa-moon";

        toggle.setAttribute("aria-label", "Switch to light mode");
        toggle.setAttribute("title", "Switch to light mode");

    } else {
        if (icon) icon.className = "fa-solid fa-sun";

        toggle.setAttribute("aria-label", "Switch to dark mode");
        toggle.setAttribute("title", "Switch to dark mode");
    }
}


/* ========================================
   GLOBAL PIN LOCK
======================================== */

function setupPinLock() {
    const lock = document.querySelector("#site-pin-lock");
    const form = document.querySelector("#site-pin-form");
    const input = document.querySelector("#site-pin-input");
    const error = document.querySelector("#site-pin-error");

    if (!lock || !form || !input) {
        console.error("PIN lock elements missing.");
        return;
    }

    if (form.dataset.pinSetup === "true") return;

    form.dataset.pinSetup = "true";

    if (currentModuleRequiresUnlock() && !isSiteUnlocked()) {
        showPinLock();
    } else {
        unlockSite();
    }

    form.addEventListener("submit", event => {
        event.preventDefault();

        if (input.value.trim() !== SITE_PIN) {
            input.value = "";
            input.focus();

            if (error) {
                error.textContent = "Incorrect PIN.";
                error.hidden = false;
            } else {
                showNotification("Incorrect PIN.");
            }

            return;
        }

        sessionStorage.setItem(PIN_STORAGE_KEY, "true");

        input.value = "";

        if (error) {
            error.textContent = "";
            error.hidden = true;
        }

        unlockSite();

        window.dispatchEvent(
            new CustomEvent("site-unlocked")
        );

        const destination = pendingProtectedNavigation;
        pendingProtectedNavigation = null;

        if (destination) {
            window.location.href = destination;
        }
    });
}


/* ========================================
   SHOW PIN LOCK
======================================== */

function showPinLock() {
    const lock = document.querySelector("#site-pin-lock");
    const input = document.querySelector("#site-pin-input");
    const error = document.querySelector("#site-pin-error");

    if (!lock) return;

    lock.style.display = "";
    lock.classList.remove("unlocked");
    lock.classList.add("open");

    if (input) {
        input.value = "";
        input.focus();
    }

    if (error) {
        error.textContent = "";
        error.hidden = true;
    }
}


/* ========================================
   UNLOCK GLOBAL ACCESS
======================================== */

function unlockSite() {
    const lock = document.querySelector("#site-pin-lock");

    if (lock) {
        lock.classList.remove("open");
        lock.classList.add("unlocked");
        lock.style.display = "none";
    }

    announceSecurityState();
}


/* ========================================
   GLOBAL SECURITY BUTTON
======================================== */

function updateFurnaceUnlockButton() {
    const button = document.querySelector("#furnace-unlock-button");

    if (!button) return;

    const unlocked = isSiteUnlocked();
    const icon = button.querySelector("i");

    if (icon) {
        icon.className = unlocked
            ? "fa-solid fa-lock-open"
            : "fa-solid fa-lock";
    }

    button.setAttribute(
        "aria-label",
        unlocked ? "Lock protected modules" : "Unlock all modules"
    );

    button.setAttribute(
        "title",
        unlocked ? "Lock protected modules" : "Unlock all modules"
    );
}


function setupFurnaceUnlockButton() {
    const button = document.querySelector("#furnace-unlock-button");

    if (!button || button.dataset.pinSetup === "true") return;

    button.dataset.pinSetup = "true";

    button.addEventListener("click", async () => {
        if (!isSiteUnlocked()) {
            pendingProtectedNavigation = null;
            showPinLock();
            return;
        }

        const confirmed = await showConfirmModal({
            title: "Lock Çandarli?",
            message:
                "Protected modules will require your PIN again. Public modules will remain accessible.",
            actionText: "Lock Çandarli"
        });

        if (!confirmed) return;

        sessionStorage.removeItem(PIN_STORAGE_KEY);

        pendingProtectedNavigation = null;

        announceSecurityState();

        if (currentModuleRequiresUnlock()) {
            showPinLock();
        }
    });

    updateFurnaceUnlockButton();
}


/* ========================================
   AUTH UI
======================================== */

function setupAuthUI() {
    const profileButton = document.querySelector("#profile-button");

    if (!profileButton || profileButton.dataset.authSetup === "true") {
        return;
    }

    profileButton.dataset.authSetup = "true";

    onAuthStateChanged(auth, user => {
        if (user) {
            const name = user.displayName || user.email || "User";
            const initial = name.charAt(0).toUpperCase();

            profileButton.textContent = initial;
            profileButton.classList.remove("nav-link");
            profileButton.classList.add("profile-button");

            profileButton.onclick = async () => {
                const confirmed = await showConfirmModal({
                    title: "Sign out?",
                    message: "Are you sure you want to sign out?",
                    actionText: "Sign Out"
                });

                if (!confirmed) return;

                try {
                    await signOut(auth);
                    console.log("User signed out.");
                } catch (error) {
                    console.error("Sign out failed:", error);
                    showNotification("Could not sign out.");
                }
            };

        } else {
            profileButton.textContent = "Sign In";

            profileButton.classList.remove("profile-button");
            profileButton.classList.add("nav-link");

            profileButton.onclick = () => {
                window.location.href = "auth.html";
            };
        }
    });
}


/* ========================================
   ACTIVE NAVIGATION
======================================== */

function setActiveNav() {
    const page = document.body.dataset.page;

    if (!page) return;

    const links = document.querySelectorAll(".nav-link");

    links.forEach(link => {
        link.classList.remove("active");

        if (link.dataset.page === page) {
            link.classList.add("active");
        }
    });
}


/* ========================================
   CONNECTION STATUS
======================================== */

function updateConnectionStatus() {
    const status = document.querySelector("#connection-status");

    if (!status) return;

    const dot = status.querySelector(".status-dot");
    const text = status.querySelector(".status-text");

    if (!dot || !text) return;

    if (navigator.onLine) {
        dot.style.background = "#4ADE80";
        text.textContent = "Online";
    } else {
        dot.style.background = "#F87171";
        text.textContent = "Offline";
    }
}


/* ========================================
   CONFIRMATION MODAL
======================================== */

export function showConfirmModal({
    title = "Are you sure?",
    message = "This action cannot be undone.",
    actionText = "Confirm"
}) {
    return new Promise(resolve => {
        const modal = document.querySelector("#confirm-modal");
        const titleElement =
            document.querySelector("#confirm-modal-title");
        const messageElement =
            document.querySelector("#confirm-modal-message");
        const actionButton =
            document.querySelector("#confirm-action");
        const cancelButton =
            document.querySelector("#confirm-cancel");

        if (
            !modal ||
            !titleElement ||
            !messageElement ||
            !actionButton ||
            !cancelButton
        ) {
            resolve(false);
            return;
        }

        titleElement.textContent = title;
        messageElement.textContent = message;
        actionButton.textContent = actionText;

        modal.classList.add("open");

        const close = result => {
            modal.classList.remove("open");
            actionButton.onclick = null;
            cancelButton.onclick = null;
            resolve(result);
        };

        cancelButton.onclick = () => close(false);
        actionButton.onclick = () => close(true);
    });
}


/* ========================================
   NOTIFICATION
======================================== */

export function showNotification(message, duration = 2500) {
    const notification = document.querySelector("#notification");
    const messageElement =
        document.querySelector("#notification-message");

    if (!notification || !messageElement) return;

    messageElement.textContent = message;
    notification.classList.add("show");

    clearTimeout(notification.timeout);

    notification.timeout = setTimeout(() => {
        notification.classList.remove("show");
    }, duration);
}


/* ========================================
   NETWORK EVENTS
======================================== */

window.addEventListener("online", async () => {
    updateConnectionStatus();

    console.log("Connection restored. Syncing...");

    try {
        await syncPendingChanges();
        console.log("Pending changes synced.");
    } catch (error) {
        console.error("Automatic sync failed:", error);
    }
});


window.addEventListener("offline", () => {
    updateConnectionStatus();
    console.log("Offline mode.");
});


/* ========================================
   LOAD
======================================== */

document.addEventListener("DOMContentLoaded", loadComponents);
