import { auth, db as firestoreDB } from "./firebase.js";

import {
    collection,
    doc,
    getDoc,
    getDocs,
    setDoc,
    deleteDoc
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-firestore.js";

/* ========================================
   VALIDATION & HELPERS
======================================== */

function validateModuleName(moduleName) {
    if (
        typeof moduleName !== "string" ||
        !/^[a-zA-Z0-9_-]+$/.test(moduleName)
    ) {
        throw new Error("Invalid module name.");
    }

    return moduleName;
}

function validateRecordId(id) {
    if (typeof id !== "string" || !id.trim()) {
        throw new Error("Invalid record ID.");
    }

    return id;
}

function requireUserId() {
    const uid = auth.currentUser?.uid;

    if (!uid) {
        throw new Error("Authentication required.");
    }

    return uid;
}

function getModuleCollection(userId, moduleName) {
    return collection(firestoreDB, "users", userId, moduleName);
}

function getRecordDoc(userId, moduleName, id) {
    return doc(firestoreDB, "users", userId, moduleName, id);
}

function normalizeRecord(docId, data = {}) {
    const { userId, moduleName, ...clean } = data;

    return {
        ...clean,
        id: data.id || docId,
        syncStatus: "synced"
    };
}

/* ========================================
   GENERIC FIRESTORE MODULE API
======================================== */

async function getModuleRecords(moduleName) {
    validateModuleName(moduleName);

    const userId = auth.currentUser?.uid;
    if (!userId) return [];

    const snapshot = await getDocs(
        getModuleCollection(userId, moduleName)
    );

    return snapshot.docs
        .map(document => normalizeRecord(document.id, document.data()))
        .sort(
            (a, b) =>
                (b.updatedAt || b.createdAt || 0) -
                (a.updatedAt || a.createdAt || 0)
        );
}

async function getModuleRecord(moduleName, id) {
    validateModuleName(moduleName);
    validateRecordId(id);

    const userId = auth.currentUser?.uid;
    if (!userId) return null;

    const snapshot = await getDoc(
        getRecordDoc(userId, moduleName, id)
    );

    if (!snapshot.exists()) return null;

    return normalizeRecord(snapshot.id, snapshot.data());
}

async function saveModuleRecord(moduleName, record) {
    validateModuleName(moduleName);

    if (!record || typeof record !== "object") {
        throw new Error("A record object is required.");
    }

    const id = validateRecordId(record.id);
    const userId = requireUserId();
    const reference = getRecordDoc(userId, moduleName, id);

    const existingSnap = await getDoc(reference);
    const existing = existingSnap.exists() ? existingSnap.data() : null;
    const now = Date.now();

    const payload = {
        ...existing,
        ...record,
        id,
        createdAt: record.createdAt ?? existing?.createdAt ?? now,
        updatedAt: now
    };

    delete payload.userId;
    delete payload.moduleName;
    delete payload.syncStatus;

    await setDoc(reference, payload);

    return {
        ...payload,
        syncStatus: "synced"
    };
}

async function deleteModuleRecord(moduleName, id) {
    validateModuleName(moduleName);
    validateRecordId(id);

    const userId = requireUserId();

    await deleteDoc(getRecordDoc(userId, moduleName, id));

    return true;
}

async function loadModuleRecords(moduleName) {
    return getModuleRecords(moduleName);
}

/* ========================================
   EXPORTS
======================================== */

export {
    getModuleRecords,
    getModuleRecord,
    saveModuleRecord,
    deleteModuleRecord,
    loadModuleRecords
};