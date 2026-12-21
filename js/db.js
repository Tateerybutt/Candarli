
import { auth, db as firestoreDB } from "./firebase.js";

import {
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-auth.js";

import {
    collection,
    doc,
    setDoc,
    getDocs,
    deleteDoc
} from "https://www.gstatic.com/firebasejs/12.1.0/firebase-firestore.js";

/* ========================================
   DATABASE CONFIGURATION
======================================== */

const DB_NAME = "çandarli";
const DB_VERSION = 12;

let localDB = null;
let openingDatabase = null;
let syncInProgress = false;

const activeUser = () => auth.currentUser;

/* ========================================
   DATABASE INITIALIZATION
======================================== */

function createIndex(store, name, keyPath) {
    if (!store.indexNames.contains(name)) {
        store.createIndex(name, keyPath);
    }
}

function openDatabase() {
    if (localDB) return Promise.resolve(localDB);
    if (openingDatabase) return openingDatabase;

    openingDatabase = new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = event => {
            const database = event.target.result;
            const transaction = event.target.transaction;

            // Preserve legacy stores during migration.
            const legacyStores = [
                ["entries", ["createdAt", "updatedAt", "syncStatus"]],
                ["scripts", ["createdAt", "updatedAt", "syncStatus"]]
            ];

            for (const [name, indexes] of legacyStores) {
                let store;

                if (!database.objectStoreNames.contains(name)) {
                    store = database.createObjectStore(name, {
                        keyPath: "id"
                    });
                } else {
                    store = transaction.objectStore(name);
                }

                indexes.forEach(index =>
                    createIndex(store, index, index)
                );
            }

            for (const name of ["syncQueue", "scriptsSyncQueue"]) {
                if (!database.objectStoreNames.contains(name)) {
                    const store = database.createObjectStore(name, {
                        keyPath: "id"
                    });

                    createIndex(store, "createdAt", "createdAt");
                }
            }

            // Universal module records.
            let records;

            if (!database.objectStoreNames.contains("moduleRecords")) {
                records = database.createObjectStore("moduleRecords", {
                    keyPath: "key"
                });
            } else {
                records = transaction.objectStore("moduleRecords");
            }

            createIndex(records, "moduleName", "moduleName");
            createIndex(records, "userId", "userId");
            createIndex(records, "updatedAt", "updatedAt");

            // Universal sync queue.
            let queue;

            if (!database.objectStoreNames.contains("moduleSyncQueue")) {
                queue = database.createObjectStore("moduleSyncQueue", {
                    keyPath: "id"
                });
            } else {
                queue = transaction.objectStore("moduleSyncQueue");
            }

            createIndex(queue, "createdAt", "createdAt");
            createIndex(queue, "moduleName", "moduleName");
            createIndex(queue, "recordKey", "recordKey");
            createIndex(queue, "userId", "userId");

            // Migration tracking.
            if (!database.objectStoreNames.contains("moduleMigrations")) {
                database.createObjectStore("moduleMigrations", {
                    keyPath: "id"
                });
            }
        };

        request.onsuccess = event => {
            localDB = event.target.result;

            localDB.onversionchange = () => {
                localDB.close();
                localDB = null;
                openingDatabase = null;
            };

            resolve(localDB);
        };

        request.onerror = () => reject(request.error);

        request.onblocked = () => {
            console.warn("Database upgrade blocked. Close other Çandarli tabs.");
        };
    });

    openingDatabase = openingDatabase.finally(() => {
        openingDatabase = null;
    });

    return openingDatabase;
}

async function initializeDatabase() {
    return openDatabase();
}

function requireDatabase() {
    if (!localDB) {
        throw new Error("Database not initialized.");
    }

    return localDB;
}

/* ========================================
   INDEXEDDB HELPERS
======================================== */

function requestResult(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function transactionDone(transaction) {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
    });
}

async function getAllFromStore(storeName) {
    await initializeDatabase();

    const transaction = requireDatabase().transaction(
        storeName,
        "readonly"
    );

    return requestResult(
        transaction.objectStore(storeName).getAll()
    );
}

async function putInStore(storeName, record) {
    await initializeDatabase();

    const transaction = requireDatabase().transaction(
        storeName,
        "readwrite"
    );

    transaction.objectStore(storeName).put(record);

    await transactionDone(transaction);
}

async function removeFromStore(storeName, id) {
    await initializeDatabase();

    const transaction = requireDatabase().transaction(
        storeName,
        "readwrite"
    );

    transaction.objectStore(storeName).delete(id);

    await transactionDone(transaction);
}

/* ========================================
   VALIDATION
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

function getRecordKey(userId, moduleName, id) {
    return `${userId}:${moduleName}:${id}`;
}

function cleanRecord(record) {
    if (!record) return null;

    const { key, ...data } = record;
    return data;
}

/* ========================================
   UNIVERSAL MODULE RECORDS
======================================== */

async function getModuleRecords(moduleName) {
    validateModuleName(moduleName);
    await initializeDatabase();

    const user = activeUser();
    if (!user) return [];

    const transaction = requireDatabase().transaction(
        "moduleRecords",
        "readonly"
    );

    const index = transaction
        .objectStore("moduleRecords")
        .index("moduleName");

    const records = await requestResult(index.getAll(moduleName));

    return records
        .filter(record => record.userId === user.uid)
        .map(cleanRecord)
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

async function getModuleRecord(moduleName, id) {
    validateModuleName(moduleName);
    validateRecordId(id);
    await initializeDatabase();

    const user = activeUser();
    if (!user) return null;

    const transaction = requireDatabase().transaction(
        "moduleRecords",
        "readonly"
    );

    const record = await requestResult(
        transaction.objectStore("moduleRecords").get(
            getRecordKey(user.uid, moduleName, id)
        )
    );

    return cleanRecord(record);
}

/* ========================================
   UNIVERSAL SYNC QUEUE
======================================== */

async function getModuleQueue() {
    return getAllFromStore("moduleSyncQueue");
}

async function queueModuleOperation(operation) {
    const user = activeUser();
    if (!user) throw new Error("Authentication required.");

    const moduleName = validateModuleName(operation.moduleName);
    const id = validateRecordId(
        operation.record?.id || operation.recordId
    );

    const key = getRecordKey(user.uid, moduleName, id);
    const queue = await getModuleQueue();

    const related = queue.filter(item =>
        item.userId === user.uid &&
        item.recordKey === key
    );

    const existingCreate = related.find(item => item.type === "create");
    const existingUpdate = related.find(item => item.type === "update");

    if (operation.type === "create" || operation.type === "update") {
        if (existingCreate || existingUpdate) {
            const existing = existingCreate || existingUpdate;

            await putInStore("moduleSyncQueue", {
                ...existing,
                record: operation.record,
                updatedAt: Date.now()
            });

            return;
        }

        for (const item of related) {
            if (item.type === "delete") {
                await removeFromStore("moduleSyncQueue", item.id);
            }
        }
    }

    if (operation.type === "delete") {
        if (existingCreate) {
            for (const item of related) {
                await removeFromStore("moduleSyncQueue", item.id);
            }

            return;
        }

        for (const item of related) {
            if (item.type === "update") {
                await removeFromStore("moduleSyncQueue", item.id);
            }
        }

        if (related.some(item => item.type === "delete")) return;
    }

    await putInStore("moduleSyncQueue", {
        id: crypto.randomUUID(),
        userId: user.uid,
        moduleName,
        recordId: id,
        recordKey: key,
        type: operation.type,
        record: operation.record || null,
        createdAt: Date.now()
    });
}

/* ========================================
   SAVE RECORD
======================================== */

async function saveModuleRecord(moduleName, record, options = {}) {
    validateModuleName(moduleName);

    if (!record || typeof record !== "object") {
        throw new Error("A record object is required.");
    }

    const user = activeUser();
    if (!user) throw new Error("Authentication required.");

    const id = validateRecordId(record.id);

    await initializeDatabase();

    const existing = await getModuleRecord(moduleName, id);
    const now = Date.now();

    const localRecord = {
        ...existing,
        ...record,
        id,
        userId: user.uid,
        moduleName,
        createdAt: record.createdAt ?? existing?.createdAt ?? now,
        updatedAt: now,
        syncStatus: options.queue === false ? "synced" : "pending"
    };

    await putInStore("moduleRecords", {
        ...localRecord,
        key: getRecordKey(user.uid, moduleName, id)
    });

    if (options.queue !== false) {
        await queueModuleOperation({
            type: existing ? "update" : "create",
            moduleName,
            record: localRecord
        });
    }

    if (
        options.sync !== false &&
        options.queue !== false &&
        navigator.onLine
    ) {
        void syncPendingChanges();
    }

    return localRecord;
}

/* ========================================
   DELETE RECORD
======================================== */

async function deleteModuleRecord(moduleName, id, options = {}) {
    validateModuleName(moduleName);
    validateRecordId(id);

    const user = activeUser();
    if (!user) throw new Error("Authentication required.");

    await initializeDatabase();

    if (options.queue !== false) {
        await queueModuleOperation({
            type: "delete",
            moduleName,
            recordId: id
        });
    }

    await removeFromStore(
        "moduleRecords",
        getRecordKey(user.uid, moduleName, id)
    );

    if (
        options.sync !== false &&
        options.queue !== false &&
        navigator.onLine
    ) {
        void syncPendingChanges();
    }

    return true;
}

/* ========================================
   LOAD CLOUD RECORDS
======================================== */

async function loadModuleRecords(moduleName, options = {}) {
    validateModuleName(moduleName);
    await initializeDatabase();

    const user = activeUser();

    if (user && navigator.onLine && options.cloud !== false) {
        try {
            const cloudCollection = collection(
                firestoreDB,
                "users",
                user.uid,
                moduleName
            );

            const snapshot = await getDocs(cloudCollection);
            const queue = await getModuleQueue();

            const pending = queue.filter(item =>
                item.userId === user.uid &&
                item.moduleName === moduleName
            );

            const pendingDeletes = new Set(
                pending
                    .filter(item => item.type === "delete")
                    .map(item => item.recordId)
            );

            for (const document of snapshot.docs) {
                const cloudRecord = {
                    ...document.data(),
                    id: document.id
                };

                if (pendingDeletes.has(cloudRecord.id)) continue;

                const localRecord = await getModuleRecord(
                    moduleName,
                    cloudRecord.id
                );

                if (
                    localRecord &&
                    localRecord.syncStatus === "pending"
                ) {
                    continue;
                }

                await putInStore("moduleRecords", {
                    ...cloudRecord,
                    userId: user.uid,
                    moduleName,
                    key: getRecordKey(
                        user.uid,
                        moduleName,
                        cloudRecord.id
                    ),
                    syncStatus: "synced"
                });
            }
        } catch (error) {
            console.error(`Could not load ${moduleName}:`, error);
        }
    }

    return getModuleRecords(moduleName);
}

/* ========================================
   UNIVERSAL CLOUD SYNC
======================================== */

async function syncPendingChanges() {
    if (
        syncInProgress ||
        !navigator.onLine ||
        !activeUser()
    ) {
        return;
    }

    await initializeDatabase();

    syncInProgress = true;

    try {
        const userId = activeUser()?.uid;
        if (!userId) return;

        const queue = (await getModuleQueue())
            .filter(item => item.userId === userId)
            .sort((a, b) => a.createdAt - b.createdAt);

        for (const operation of queue) {
            if (
                !navigator.onLine ||
                activeUser()?.uid !== userId
            ) {
                break;
            }

            try {
                const reference = doc(
                    firestoreDB,
                    "users",
                    userId,
                    operation.moduleName,
                    operation.recordId
                );

                if (
                    operation.type === "create" ||
                    operation.type === "update"
                ) {
                    const record = { ...operation.record };

                    delete record.userId;
                    delete record.moduleName;
                    delete record.syncStatus;

                    await setDoc(reference, record);

                    const current = await getModuleRecord(
                        operation.moduleName,
                        operation.recordId
                    );

                    if (
                        current &&
                        current.updatedAt === operation.record.updatedAt
                    ) {
                        await putInStore("moduleRecords", {
                            ...current,
                            key: getRecordKey(
                                userId,
                                operation.moduleName,
                                operation.recordId
                            ),
                            syncStatus: "synced"
                        });
                    }
                } else if (operation.type === "delete") {
                    await deleteDoc(reference);
                } else {
                    console.warn("Unknown sync operation:", operation);
                    break;
                }

                await removeFromStore(
                    "moduleSyncQueue",
                    operation.id
                );
            } catch (error) {
                console.error(
                    `Sync failed for ${operation.moduleName}:`,
                    error
                );

                break;
            }
        }
    } finally {
        syncInProgress = false;
    }
}

/* ========================================
   LEGACY DATA MIGRATION
======================================== */

async function migrateLegacyModule(
    legacyStoreName,
    legacyQueueName,
    moduleName,
    userId
) {
    const migrationId = `${userId}:${moduleName}`;

    const migrationTransaction = requireDatabase().transaction(
        "moduleMigrations",
        "readonly"
    );

    const completed = await requestResult(
        migrationTransaction
            .objectStore("moduleMigrations")
            .get(migrationId)
    );

    if (completed) return;

    const legacyRecords = await getAllFromStore(legacyStoreName);
    const legacyQueue = await getAllFromStore(legacyQueueName);

    for (const record of legacyRecords) {
        if (!record?.id) continue;

        const key = getRecordKey(userId, moduleName, record.id);

        const existingTransaction = requireDatabase().transaction(
            "moduleRecords",
            "readonly"
        );

        const existing = await requestResult(
            existingTransaction.objectStore("moduleRecords").get(key)
        );

        if (!existing) {
            await putInStore("moduleRecords", {
                ...record,
                userId,
                moduleName,
                key,
                syncStatus: record.syncStatus || "pending"
            });
        }
    }

    for (const operation of legacyQueue) {
        const record = operation.entry || operation.script;
        if (!record?.id) continue;

        const key = getRecordKey(userId, moduleName, record.id);

        const alreadyQueued = (await getModuleQueue()).some(item =>
            item.userId === userId &&
            item.recordKey === key &&
            item.type === operation.type
        );

        if (alreadyQueued) continue;

        await putInStore("moduleSyncQueue", {
            id: crypto.randomUUID(),
            userId,
            moduleName,
            recordId: record.id,
            recordKey: key,
            type: operation.type,
            record: operation.type === "delete" ? null : {
                ...record,
                userId,
                moduleName
            },
            createdAt: operation.createdAt || Date.now()
        });
    }

    // Queue pending legacy records that had no queue entry.
    for (const record of legacyRecords) {
        if (!record?.id || record.syncStatus !== "pending") continue;

        const key = getRecordKey(userId, moduleName, record.id);

        const queue = await getModuleQueue();

        if (queue.some(item =>
            item.userId === userId && item.recordKey === key
        )) {
            continue;
        }

        await putInStore("moduleSyncQueue", {
            id: crypto.randomUUID(),
            userId,
            moduleName,
            recordId: record.id,
            recordKey: key,
            type: "update",
            record: {
                ...record,
                userId,
                moduleName
            },
            createdAt: Date.now()
        });
    }

    await putInStore("moduleMigrations", {
        id: migrationId,
        completedAt: Date.now()
    });

    console.log(`${moduleName} migration completed.`);

    console.log("MIGRATION CHECK:", {
        legacyStoreName,
        moduleName,
        userId,
        legacyRecords,
        legacyQueue
    });
}

async function migrateLegacyData(userId) {
    await initializeDatabase();

    await migrateLegacyModule(
        "entries",
        "syncQueue",
        "journals",
        userId
    );

    await migrateLegacyModule(
        "scripts",
        "scriptsSyncQueue",
        "scripts",
        userId
    );
}

/* ========================================
   AUTHENTICATION
======================================== */

onAuthStateChanged(auth, async user => {
    if (!user) {
        console.log("No authenticated user.");
        return;
    }

    try {
        await initializeDatabase();
        await migrateLegacyData(user.uid);

        if (navigator.onLine) {
            await syncPendingChanges();
        }

        window.dispatchEvent(
            new CustomEvent("database-ready")
        );
    } catch (error) {
        console.error("Database initialization failed:", error);
    }
});

/* ========================================
   ONLINE EVENT
======================================== */

window.addEventListener("online", async () => {
    try {
        await initializeDatabase();

        const user = activeUser();
        if (!user) return;

        await migrateLegacyData(user.uid);
        await syncPendingChanges();

        window.dispatchEvent(
            new CustomEvent("database-ready")
        );
    } catch (error) {
        console.error("Automatic sync failed:", error);
    }
});

/* ========================================
   EXPORTS
======================================== */

export {
    initializeDatabase,
    openDatabase,

    getModuleRecords,
    getModuleRecord,
    saveModuleRecord,
    deleteModuleRecord,
    loadModuleRecords,
    syncPendingChanges
};
