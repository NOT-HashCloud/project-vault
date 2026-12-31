// ProjectVault v1.3.0 -- Multi-Project, Section-Based Notes & 4-Bucket Tracker UI Controller
// Integrates with web/vault-core.js and web/section-presets.js across Web PWA, Windows .exe, and Android .apk.
// Covers Fixes #4, #6-#25, #27, #28, CSP-safe templates (zero inline style attrs), mobile drawer auto-close,
// compact board advance buttons, and Ideas #08, #09, r1-r11.
(function () {
  "use strict";

  var Core = window.PV_CORE;
  var Presets = window.PV_SECTION_PRESETS;

  var DB_NAME = "projectvault_idb_v1";
  var STORE_NAME = "kv";
  var VAULT_KEY = "vault_state";
  var PRE_IMPORT_BACKUP_KEY = "pre_import_backup_v1";
  var SYNC_META_IDB_PREFIX = "sync_meta_v1_";

  var LS_MIRROR_KEY = "pv_vault_mirror_v1";
  var LS_AUTH_KEY = "pv_google_auth_v1";
  var LS_VAULT_OWNER_KEY = "pv_vault_owner_v1";
  var LS_OAUTH_PENDING_KEY = "pv_oauth_pending_v1";
  var LS_SYNC_META_PREFIX = "pv_sync_meta_v1_";
  var LS_CFG_OVERRIDE_KEY = "pv_firebase_cfg_override_v1";
  var LS_APP_LOCK_KEY = "pv_app_lock_v1";
  var LS_CLOUD_ENC_META_KEY = "pv_cloud_enc_meta_v1";
  var LS_WATCH_FOLDER_KEY = "pv_watch_folder_v1";
  var LS_WATCH_SEEN_KEY = "pv_watch_seen_v1";
  var LS_WEEKLY_BACKUP_KEY = "pv_last_weekly_backup_v1";

  var DEFAULT_RELAY_URL = "https://not-hashcloud.github.io/project-vault/";
  var GITHUB_LATEST_API = "https://api.github.com/repos/NOT-HashCloud/project-vault/releases/latest";
  var OAUTH_TTL_MS = 180000; // 3 minutes (#4)
  var AUTO_LOCK_IDLE_BG_MS = 120000; // 2 minutes in background

  var SHORT_ADVANCE_LABELS = {
    idea: "Ideas \u2192",
    todo: "To Do \u2192",
    test: "Test \u2192",
    done: "Done \u2713"
  };

  var state = {
    vault: null,
    activeProjectId: null,
    activeSectionId: "all",
    activeNoteId: null,
    lastQuickSectionId: "",
    viewMode: "split",
    notePreviewMode: false,
    renderedCodeBlocks: [],
    boardFilter: "",
    globalQuery: "",
    highlightItemId: "",

    // Editor version & note-binding guard (#7, #8, #37)
    editorCtx: {
      projId: null,
      noteId: null,
      loadedContent: "",
      loadedUpdatedAt: 0,
      baselineContent: "",
      baselineUpdatedAt: 0,
      dirty: false
    },
    historyIdleTimer: null,

    // Auth, Owner & ETag Cloud Sync (#4, #12, #14, #17, #18)
    auth: null,
    vaultOwner: null,
    pendingAuthSession: null,
    syncError: null,
    lastSyncedEtag: null,
    lastSyncedFingerprint: "",
    baseNotes: null,
    syncTimer: null,
    idbTimer: null,
    isSyncing: false,
    syncQueued: false,
    firebaseSdkLoaded: false,

    // Modal dirty protection (#19)
    openModalId: "",
    modalInitialSnapshot: "",
    backdropMouseDownTarget: null,

    // Undo, History, Selective Import & Drag-and-Drop (#15, #16, r2, r3, r5)
    lastDeleted: null,
    hasPreImportBackup: false,
    selectedHistoryIdx: 0,
    pendingImportRaw: null,
    pendingImportPreview: null,
    pendingImportSelections: {},
    importIncludeOlder: false,
    pendingAccountDecision: null,
    dragItemId: "",

    // Security: App Lock & Cloud Encryption (r10, #34, #43, #44)
    isAppLocked: false,
    deferredBootPending: false,
    biometricMode: "none",
    biometricSupported: false,
    bgHiddenAt: 0,
    cloudEncryptionEnabled: false,
    cloudPassphrase: "",
    previousCloudPassphrase: "",
    pendingCloudDisable: false,
    pendingDisableAfterUnlock: false,
    forceCloudFormatPut: false,
    lastEncryptedCloudSample: null,

    // Desktop Automation (r4, r9, #45)
    watchFolderPath: "",
    isPollingWatchFolder: false,
    pendingWatchedFile: null
  };

  function byId(id) {
    return document.getElementById(id);
  }

  function closestEl(target, selector) {
    var el = target && target.nodeType === 3 ? target.parentElement : target;
    return el && el.closest ? el.closest(selector) : null;
  }

  function escHtml(s) {
    return Core.escHtml(s);
  }

  function nowMs() {
    return Core.trustedNowMs();
  }

  function formatStamp(ms) {
    if (!ms) return "";
    var d = new Date(ms);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }

  function formatDateTime(ms) {
    if (!ms) return "";
    var d = new Date(ms);
    return Core.localDateYmd(d) + " " + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function showToast(msg, withUndo) {
    var box = byId("toast");
    var txt = byId("toast-msg");
    var undoBtn = byId("toast-undo-btn");
    if (!box || !txt) return;
    txt.textContent = msg;
    if (undoBtn) {
      undoBtn.style.display = withUndo ? "inline-flex" : "none";
    }
    box.style.display = "inline-flex";
    clearTimeout(showToast._t);
    showToast._t = setTimeout(
      function () {
        box.style.display = "none";
        if (undoBtn) undoBtn.style.display = "none";
      },
      withUndo ? 8000 : 3200
    );
  }

  function isTauriDesktop() {
    return Boolean(window.__TAURI_INTERNALS__ || window.__TAURI__);
  }

  function getTauriInvoke() {
    return (
      (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) ||
      (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) ||
      null
    );
  }

  function isCapacitorApk() {
    return Boolean(
      window.Capacitor &&
        typeof window.Capacitor.isNativePlatform === "function" &&
        window.Capacitor.isNativePlatform()
    );
  }

  // ---------------- WebCrypto Helpers (#4, #43, Idea r10) ----------------
  function randomHex(byteLen) {
    var arr = new Uint8Array(byteLen || 16);
    window.crypto.getRandomValues(arr);
    var out = "";
    for (var i = 0; i < arr.length; i++) {
      var h = arr[i].toString(16);
      out += h.length < 2 ? "0" + h : h;
    }
    return out;
  }

  function bytesToB64(bytes) {
    return Core.bytesToB64(bytes);
  }

  function b64ToBytes(b64) {
    return Core.b64ToBytes(b64);
  }

  function derivePbkdf2Bits(secretStr, saltBytes, iterations) {
    return Core.derivePbkdf2Bits(secretStr, saltBytes, iterations);
  }

  function encryptVaultPayload(vaultObj, passphrase) {
    return Core.encryptVaultPayload(vaultObj, passphrase);
  }

  function decryptVaultPayload(encObj, passphrase) {
    return Core.decryptVaultPayload(encObj, passphrase);
  }

  // ---------------- IndexedDB + Storage Error Warning (#25) ----------------
  function openIdb() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) {
        reject(new Error("IndexedDB unavailable"));
        return;
      }
      var req = window.indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function (e) {
        var db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = function (e) {
        resolve(e.target.result);
      };
      req.onerror = function () {
        reject(req.error || new Error("IndexedDB open failed"));
      };
    });
  }

  function idbGet(key) {
    return openIdb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE_NAME, "readonly");
        var st = tx.objectStore(STORE_NAME);
        var r = st.get(key);
        r.onsuccess = function () {
          db.close();
          resolve(r.result || null);
        };
        r.onerror = function () {
          db.close();
          reject(r.error || new Error("IndexedDB read failed"));
        };
      });
    });
  }

  function idbSet(key, val) {
    return openIdb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE_NAME, "readwrite");
        var st = tx.objectStore(STORE_NAME);
        st.put(val, key);
        tx.oncomplete = function () {
          db.close();
          resolve();
        };
        tx.onerror = function () {
          db.close();
          reject(tx.error || new Error("IndexedDB write failed"));
        };
      });
    });
  }

  function persistLocalImmediate() {
    if (!state.vault) return Promise.resolve();
    var lsErr = null;
    try {
      window.localStorage.setItem(LS_MIRROR_KEY, JSON.stringify(state.vault));
    } catch (e) {
      lsErr = e;
    }
    return idbSet(VAULT_KEY, state.vault).catch(function (idbErr) {
      var stamp = byId("draft-save-state");
      var msg =
        "Storage full or blocked: " +
        ((idbErr && idbErr.message) || (lsErr && lsErr.message) || "Export a JSON backup now");
      if (stamp) stamp.textContent = "Save failed!";
      showToast(msg);
    });
  }

  function schedulePersistAndSync(isTypingDraft) {
    if (!state.vault) return;
    state.vault.updatedAt = Core.nextStamp(state.vault.updatedAt);

    var stamp = byId("draft-save-state");
    if (stamp) stamp.textContent = "Saving...";

    clearTimeout(state.idbTimer);
    state.idbTimer = setTimeout(
      function () {
        persistLocalImmediate().then(function () {
          if (stamp) {
            stamp.textContent = "Saved locally " + formatStamp(nowMs());
          }
        });
      },
      isTypingDraft ? 240 : 40
    );

    if (state.auth && state.auth.uid && !state.pendingAuthSession) {
      clearTimeout(state.syncTimer);
      state.syncTimer = setTimeout(
        function () {
          syncWithCloud(false);
        },
        isTypingDraft ? 1400 : 450
      );
    }
  }

  // ---------------- Cross-Platform File Export (#22, #24, #25) ----------------
  function exportFileCrossPlatform(contentStr, filename, mimeType, labelForToast) {
    if (
      isCapacitorApk() &&
      window.Capacitor.Plugins &&
      window.Capacitor.Plugins.Filesystem
    ) {
      var fsPlugin = window.Capacitor.Plugins.Filesystem;
      var sharePlugin = window.Capacitor.Plugins.Share;
      fsPlugin
        .writeFile({
          path: filename,
          data: contentStr,
          directory: "CACHE",
          encoding: "utf8"
        })
        .then(function (res) {
          fsPlugin
            .writeFile({
              path: "ProjectVault/" + filename,
              data: contentStr,
              directory: "DOCUMENTS",
              encoding: "utf8",
              recursive: true
            })
            .catch(function () {});

          if (sharePlugin && res && res.uri) {
            return sharePlugin.share({
              title: filename,
              url: res.uri,
              dialogTitle: "Save or Share " + filename
            });
          }
          showToast("Saved " + filename);
        })
        .then(function () {
          showToast("Exported " + labelForToast);
        })
        .catch(function (err) {
          showToast("Android export error: " + (err && err.message ? err.message : err));
        });
      return;
    }

    var inv = isTauriDesktop() ? getTauriInvoke() : null;
    if (inv) {
      inv("pv_save_export_file", {
        defaultName: filename,
        content: contentStr
      })
        .then(function (savedPath) {
          if (savedPath) {
            showToast("Saved " + labelForToast);
          }
        })
        .catch(function (err) {
          var errTxt = String(err || "");
          if (errTxt.toLowerCase().indexOf("already open") >= 0) {
            showToast("Finish or close the open file window first");
            return;
          }
          if (errTxt.toLowerCase().indexOf("cancel") >= 0) return;
          browserBlobDownload(contentStr, filename, mimeType);
          showToast("Exported " + labelForToast);
        });
      return;
    }

    browserBlobDownload(contentStr, filename, mimeType);
    showToast("Exported " + labelForToast);
  }

  function browserBlobDownload(contentStr, filename, mimeType) {
    var blob = new Blob([contentStr], { type: mimeType || "application/octet-stream" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 10000);
  }

  // ---------------- Active Project, Section & Note Selectors ----------------
  function getLiveProjects() {
    return Core.getLiveProjectsFrom(state.vault);
  }

  function getActiveProject() {
    if (!state.vault) return null;
    var p = state.vault.projects[state.activeProjectId];
    if (p && !p.deletedAt) return p;
    var live = getLiveProjects();
    if (live.length > 0) {
      state.activeProjectId = live[0].id;
      return live[0];
    }
    return null;
  }

  function getActiveSectionObj(proj) {
    if (!proj || state.activeSectionId === "all") return null;
    var s = proj.sections && proj.sections[state.activeSectionId];
    if (s && !s.deletedAt) return s;
    state.activeSectionId = "all";
    return null;
  }

  function getSectionName(proj, secId) {
    if (!proj || !proj.sections) return "General";
    var s = proj.sections[secId];
    if (s && !s.deletedAt) return s.name;
    var live = Core.getLiveSections(proj);
    return live.length > 0 ? live[0].name : "General";
  }

  function getDefaultTargetSectionId(proj) {
    var live = Core.getLiveSections(proj);
    if (live.length === 0) return "sec_general";
    var activeSec = getActiveSectionObj(proj);
    if (activeSec) return activeSec.id;
    if (state.lastQuickSectionId) {
      for (var i = 0; i < live.length; i++) {
        if (live[i].id === state.lastQuickSectionId) return live[i].id;
      }
    }
    return live[0].id;
  }

  function getScopedNotes(proj) {
    getActiveSectionObj(proj);
    return Core.getLiveNotes(proj, state.activeSectionId);
  }

  function getActiveNote(proj) {
    var notes = getScopedNotes(proj);
    if (notes.length === 0) return null;
    for (var i = 0; i < notes.length; i++) {
      if (notes[i].id === state.activeNoteId) return notes[i];
    }
    state.activeNoteId = notes[0].id;
    return notes[0];
  }

  function hasAnyLocalUserEdits() {
    if (!state.vault || !state.vault.projects) return false;
    var live = getLiveProjects();
    if (live.length === 0) return false;
    if (live.length === 1 && Core.isUntouchedStarterProject(live[0])) return false;
    return true;
  }

  // ---------------- Markdown Handoff Builder ----------------
  function buildHandoffMarkdown(proj, onlySectionObj) {
    var hDate = Core.localDateYmd();
    var sectionsToExport = onlySectionObj ? [onlySectionObj] : Core.getLiveSections(proj);
    var scopedItemsAll = Core.getLiveItems(proj, onlySectionObj ? onlySectionObj.id : "all");
    var totals = { idea: 0, todo: 0, test: 0, done: 0 };
    for (var ti = 0; ti < scopedItemsAll.length; ti++) {
      var bk = scopedItemsAll[ti].bucket;
      if (totals[bk] !== undefined) totals[bk]++;
      else totals.idea++;
    }

    var lines = [];
    if (onlySectionObj) {
      lines.push("# " + proj.name + " \u2014 Section Handoff: " + onlySectionObj.name);
    } else {
      lines.push("# " + proj.name + " \u2014 Full Project Handoff (" + sectionsToExport.length + " Sections)");
    }
    lines.push("Exported: " + hDate + "  |  Source: ProjectVault v" + Core.PV_APP_VERSION);
    if (proj.subtitle) lines.push("Path / Repo: " + proj.subtitle);
    lines.push(
      "Status Summary: " +
        totals.done + " Done  |  " +
        totals.test + " To Be Tested  |  " +
        totals.todo + " To Do  |  " +
        totals.idea + " Ideas"
    );
    lines.push("");

    var bucketMeta = [
      { key: "test", label: "To Be Tested" },
      { key: "todo", label: "To Do (Not Done)" },
      { key: "idea", label: "Ideas" },
      { key: "done", label: "Done" }
    ];

    for (var si = 0; si < sectionsToExport.length; si++) {
      var sec = sectionsToExport[si];
      var secNotes = Core.getLiveNotes(proj, sec.id);
      var secItems = Core.getLiveItems(proj, sec.id);
      var byB = { idea: [], todo: [], test: [], done: [] };
      for (var ii = 0; ii < secItems.length; ii++) {
        var it = secItems[ii];
        if (byB[it.bucket]) byB[it.bucket].push(it);
        else byB.idea.push(it);
      }

      if (!onlySectionObj) {
        lines.push("====================================================================");
        lines.push(
          "## Section " +
            (si + 1) +
            ": " +
            sec.name +
            " (" +
            byB.done.length +
            " Done | " +
            byB.test.length +
            " Test | " +
            byB.todo.length +
            " To Do | " +
            byB.idea.length +
            " Ideas)"
        );
        lines.push("====================================================================");
        lines.push("");
      }

      if (secNotes.length > 0) {
        lines.push("### Drafts & Notes (" + sec.name + ")");
        for (var ni = 0; ni < secNotes.length; ni++) {
          var nObj = secNotes[ni];
          lines.push("#### " + nObj.title);
          lines.push(nObj.content && nObj.content.trim() ? nObj.content.trim() : "_(empty)_");
          lines.push("");
        }
      }

      if (secItems.length === 0) {
        lines.push("_No tracker items in this section._");
        lines.push("");
      } else {
        for (var bmi = 0; bmi < bucketMeta.length; bmi++) {
          var bm = bucketMeta[bmi];
          var bArr = byB[bm.key];
          if (!onlySectionObj && bArr.length === 0) continue;
          lines.push("### " + bm.label + " (" + bArr.length + ")");
          if (bArr.length === 0) {
            lines.push("- None");
          } else {
            for (var ai = 0; ai < bArr.length; ai++) {
              var itObj = bArr[ai];
              var tags = [];
              if (itObj.pinned) tags.push("PINNED");
              if (itObj.priority) tags.push("Priority: " + (Core.PRIORITY_LABELS[itObj.priority] || itObj.priority));
              if (itObj.dueDate) tags.push("Due: " + itObj.dueDate);
              var tagSuffix = tags.length > 0 ? " [" + tags.join(" | ") + "]" : "";
              lines.push(
                "- **" +
                  itObj.title +
                  "**" +
                  tagSuffix +
                  (itObj.notes ? "\n  - " + itObj.notes.replace(/\r?\n/g, "\n  - ") : "")
              );
            }
          }
          lines.push("");
        }
      }
    }

    return lines.join("\n");
  }

  // ---------------- Firebase Config, OAuth State Nonce & Account Guard (#4, #12, #18) ----------------
  function getFirebaseConfig() {
    try {
      var raw = window.localStorage.getItem(LS_CFG_OVERRIDE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.apiKey && parsed.databaseURL) return parsed;
      }
    } catch (e) {}
    var cfg = window.PV_FIREBASE_CONFIG || null;
    if (cfg && cfg.apiKey && cfg.apiKey.indexOf("PASTE_") !== 0) {
      return cfg;
    }
    return null;
  }

  function getRelayBaseUrl() {
    var cfg = getFirebaseConfig();
    if (cfg && cfg.relayUrl) return cfg.relayUrl;
    return DEFAULT_RELAY_URL;
  }

  function sanitizeLoadedBaseNotes(rawBase) {
    if (!rawBase || typeof rawBase !== "object") return { map: null, upgraded: false };
    var clean = {};
    var upgraded = false;
    Object.keys(rawBase).forEach(function (k) {
      var entry = rawBase[k];
      if (!entry || typeof entry !== "object") return;
      if (entry.hash) {
        clean[k] = { hash: String(entry.hash), updatedAt: Number(entry.updatedAt) || 0 };
      } else if (typeof entry.content === "string") {
        clean[k] = { hash: Core.hashNoteText(entry.content), updatedAt: Number(entry.updatedAt) || 0 };
        upgraded = true;
      }
    });
    return { map: clean, upgraded: upgraded };
  }

  function applySyncMetaRecord(uidStr, rec) {
    if (!rec || typeof rec !== "object") return;
    state.lastSyncedEtag = rec.etag || null;
    state.lastSyncedFingerprint = rec.fingerprint || "";
    var cleaned = sanitizeLoadedBaseNotes(rec.baseNotes);
    state.baseNotes = cleaned.map;
    if (cleaned.upgraded && uidStr) {
      saveSyncMetaForUid(uidStr);
    }
  }

  function loadSyncMetaForUid(uidStr) {
    state.lastSyncedEtag = null;
    state.lastSyncedFingerprint = "";
    state.baseNotes = null;
    if (!uidStr) return;
    try {
      var raw = window.localStorage.getItem(LS_SYNC_META_PREFIX + uidStr);
      if (raw) {
        applySyncMetaRecord(uidStr, JSON.parse(raw));
      }
    } catch (e) {}
    idbGet(SYNC_META_IDB_PREFIX + uidStr)
      .then(function (idbRec) {
        if (idbRec && state.auth && state.auth.uid === uidStr) {
          applySyncMetaRecord(uidStr, idbRec);
        }
      })
      .catch(function () {});
  }

  function saveSyncMetaForUid(uidStr) {
    if (!uidStr) return;
    var payload = {
      etag: state.lastSyncedEtag,
      fingerprint: state.lastSyncedFingerprint,
      baseNotes: sanitizeLoadedBaseNotes(state.baseNotes).map
    };
    idbSet(SYNC_META_IDB_PREFIX + uidStr, payload).catch(function () {});
    try {
      window.localStorage.setItem(LS_SYNC_META_PREFIX + uidStr, JSON.stringify(payload));
    } catch (e) {}
  }

  function saveVaultOwner(ownerObj) {
    state.vaultOwner = ownerObj;
    try {
      if (ownerObj) {
        window.localStorage.setItem(LS_VAULT_OWNER_KEY, JSON.stringify(ownerObj));
      } else {
        window.localStorage.removeItem(LS_VAULT_OWNER_KEY);
      }
    } catch (e) {}
  }

  function saveAuthSession(session) {
    state.auth = session;
    state.syncError = null;
    try {
      if (session) {
        window.localStorage.setItem(LS_AUTH_KEY, JSON.stringify(session));
        loadSyncMetaForUid(session.uid);
      } else {
        window.localStorage.removeItem(LS_AUTH_KEY);
      }
    } catch (e) {}
    renderAuthUi();
  }

  function createPendingOAuthNonce() {
    var nonce = randomHex(16);
    var rec = {
      state: nonce,
      expiresAt: Date.now() + OAUTH_TTL_MS
    };
    try {
      window.localStorage.setItem(LS_OAUTH_PENDING_KEY, JSON.stringify(rec));
    } catch (e) {}
    return nonce;
  }

  function verifyAndConsumeOAuthNonce(incomingState) {
    var cleanState = String(incomingState || "").trim();
    if (!cleanState) return false;
    try {
      var raw = window.localStorage.getItem(LS_OAUTH_PENDING_KEY);
      if (!raw) return false;
      var rec = JSON.parse(raw);
      if (Date.now() > Number(rec && rec.expiresAt)) {
        window.localStorage.removeItem(LS_OAUTH_PENDING_KEY);
        return false;
      }
      if (!Core.validateOAuthStateNonce(rec, cleanState, Date.now())) {
        return false;
      }
      window.localStorage.removeItem(LS_OAUTH_PENDING_KEY);
      return true;
    } catch (e) {
      return false;
    }
  }

  function loadFirebaseWebSdk() {
    if (state.firebaseSdkLoaded && window.firebase) {
      return Promise.resolve(window.firebase);
    }
    function loadScript(src) {
      return new Promise(function (resolve, reject) {
        var s = document.createElement("script");
        s.src = src;
        s.onload = resolve;
        s.onerror = function () {
          reject(new Error("Failed to load " + src));
        };
        document.head.appendChild(s);
      });
    }
    return loadScript("https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js")
      .then(function () {
        return loadScript("https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js");
      })
      .then(function () {
        var cfg = getFirebaseConfig();
        if (!cfg) throw new Error("Firebase config missing in firebase-config.js");
        if (!window.firebase.apps || window.firebase.apps.length === 0) {
          window.firebase.initializeApp(cfg);
        }
        state.firebaseSdkLoaded = true;
        return window.firebase;
      });
  }

  function exchangeGoogleCredentialWithFirebase(googleIdToken, googleAccessToken) {
    var cfg = getFirebaseConfig();
    if (!cfg) return Promise.reject(new Error("Configure web/firebase-config.js first"));
    var postBody = googleIdToken
      ? "id_token=" + encodeURIComponent(googleIdToken) + "&providerId=google.com"
      : "access_token=" + encodeURIComponent(googleAccessToken) + "&providerId=google.com";

    return fetch(
      "https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=" +
        encodeURIComponent(cfg.apiKey),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          postBody: postBody,
          requestUri: "http://localhost",
          returnIdpCredential: true,
          returnSecureToken: true
        })
      }
    ).then(function (r) {
      var dateHdr = r.headers.get("date");
      if (dateHdr && !Number.isNaN(Date.parse(dateHdr))) {
        Core.setServerTimeOffset(Date.parse(dateHdr) - Date.now());
      }
      return r.json().then(function (data) {
        if (!r.ok || data.error) {
          throw new Error((data.error && data.error.message) || "Google token exchange failed");
        }
        return {
          uid: data.localId,
          email: data.email || "Google Account",
          idToken: data.idToken,
          refreshToken: data.refreshToken,
          expiresAt: Date.now() + (Number(data.expiresIn) || 3600) * 1000 - 120000
        };
      });
    });
  }

  function completeLoginWithAccountGuard(session) {
    var localHasEdits = hasAnyLocalUserEdits();
    var decision = Core.evaluateAccountSwitchMode(state.vaultOwner, session, localHasEdits);
    if (decision.mode === "same_owner") {
      saveAuthSession(session);
      closeAllModals(true);
      showToast("Signed in as " + session.email);
      return syncWithCloud(true);
    }

    state.pendingAuthSession = session;
    state.pendingAccountDecision = decision;
    var titleEl = byId("acct-confirm-title");
    var descEl = byId("acct-confirm-desc");
    var mergeBtn = byId("btn-acct-merge");
    var cloudBtn = byId("btn-acct-cloud-only");
    var actionsWrap = byId("acct-confirm-actions");

    if (decision.mode === "different_owner") {
      if (titleEl) titleEl.textContent = "Different Google Account Detected";
      if (descEl) {
        descEl.textContent =
          "This local vault belongs to " +
          (state.vaultOwner.email || "another account") +
          ". You signed in as " +
          session.email +
          ". Choose Use Only Cloud Copy (recommended) so private projects do not leak across accounts:";
      }
      if (cloudBtn) cloudBtn.textContent = "Switch & Use Only Cloud Copy of " + session.email;
      if (mergeBtn) mergeBtn.textContent = "Merge Local Vault Into " + session.email;
    } else {
      if (titleEl) titleEl.textContent = "Confirm Google Account Sync";
      if (descEl) {
        descEl.textContent = localHasEdits
          ? "Connect Google account " +
            session.email +
            "? Merge & Upload (recommended) keeps your offline edits. Load Cloud Copy saves an undoable backup before replacing local data."
          : "Connect Google account " + session.email + " and load your cloud vault?";
      }
      if (mergeBtn) mergeBtn.textContent = "Merge & Upload Local Vault to " + session.email;
      if (cloudBtn) cloudBtn.textContent = "Load Cloud Copy From " + session.email;
    }

    var mergePrimary = decision.primaryAction === "merge";
    if (mergeBtn) mergeBtn.classList.toggle("btn-accent", mergePrimary);
    if (cloudBtn) cloudBtn.classList.toggle("btn-accent", !mergePrimary);
    if (actionsWrap && mergeBtn && cloudBtn) {
      if (mergePrimary) {
        actionsWrap.insertBefore(mergeBtn, cloudBtn);
      } else {
        actionsWrap.insertBefore(cloudBtn, mergeBtn);
      }
    }

    openModal("account-confirm-modal", true);
    return Promise.resolve();
  }

  function ensureFreshIdToken() {
    if (!state.auth) return Promise.reject(new Error("Not signed in"));
    if (state.auth.idToken && state.auth.expiresAt > Date.now()) {
      return Promise.resolve(state.auth.idToken);
    }
    var cfg = getFirebaseConfig();
    if (!cfg || !state.auth.refreshToken) {
      var missingErr = new Error("Login expired \u2014 sign in again");
      missingErr.authExpired = true;
      return Promise.reject(missingErr);
    }
    return fetch(
      "https://securetoken.googleapis.com/v1/token?key=" + encodeURIComponent(cfg.apiKey),
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body:
          "grant_type=refresh_token&refresh_token=" +
          encodeURIComponent(state.auth.refreshToken)
      }
    ).then(function (r) {
      return r.json().then(function (data) {
        if (!r.ok || data.error) {
          var errMsg = (data && data.error && data.error.message) || "Token refresh failed";
          var tokErr = new Error("Login expired (" + errMsg + ")");
          if (r.status === 400 || r.status === 401 || r.status === 403) {
            tokErr.authExpired = true;
          }
          throw tokErr;
        }
        state.auth.idToken = data.id_token;
        state.auth.refreshToken = data.refresh_token || state.auth.refreshToken;
        state.auth.uid = data.user_id || state.auth.uid;
        state.auth.expiresAt = Date.now() + (Number(data.expires_in) || 3600) * 1000 - 120000;
        saveAuthSession(state.auth);
        return state.auth.idToken;
      });
    });
  }

  // ---------------- Focused Editor Sync Reconciliation (#7, #8) ----------------
  function reconcileFocusedEditorAfterSync(prevEditorCtx) {
    var draftEl = byId("draft-editor");
    if (!draftEl || document.activeElement !== draftEl || !prevEditorCtx.noteId) {
      return;
    }
    var proj =
      (prevEditorCtx.projId && state.vault.projects[prevEditorCtx.projId]) ||
      getActiveProject();
    if (!proj || proj.deletedAt) return;

    var res = Core.reconcileOpenEditorState(
      state.vault,
      prevEditorCtx,
      draftEl.value,
      getDefaultTargetSectionId(proj),
      nowMs()
    );

    if (res.outcome === "note_gone_clean") {
      state.activeNoteId = null;
      renderNoteTabs();
      renderDraftEditor();
      return;
    }
    if (res.outcome === "recovered_deleted") {
      state.activeNoteId = res.noteId;
      state.editorCtx = {
        projId: res.projId,
        noteId: res.noteId,
        loadedContent: res.content,
        loadedUpdatedAt: res.updatedAt,
        dirty: false
      };
      renderNoteTabs();
      schedulePersistAndSync(false);
      showToast("Open note was deleted elsewhere \u2014 saved your typing as a new note");
      return;
    }
    if (res.outcome === "update_clean_editor") {
      draftEl.value = res.content;
      state.editorCtx = {
        projId: res.projId,
        noteId: res.noteId,
        loadedContent: res.content,
        loadedUpdatedAt: res.updatedAt,
        dirty: false
      };
      if (state.notePreviewMode) renderDraftPreview();
      return;
    }
    if (res.outcome === "kept_both_versions") {
      state.editorCtx = {
        projId: res.projId,
        noteId: res.noteId,
        loadedContent: res.content,
        loadedUpdatedAt: res.updatedAt,
        dirty: false
      };
      renderNoteTabs();
      schedulePersistAndSync(false);
      showToast("Note changed on another device while typing \u2014 kept both versions");
    }
  }

  function decryptIncomingRemotePayload(rawRemote) {
    if (!rawRemote || rawRemote.encrypted !== true) {
      state.lastEncryptedCloudSample = null;
      return Promise.resolve(rawRemote);
    }
    state.lastEncryptedCloudSample = rawRemote;
    var candidates = [];
    if (state.cloudPassphrase) candidates.push(state.cloudPassphrase);
    if (state.previousCloudPassphrase && state.previousCloudPassphrase !== state.cloudPassphrase) {
      candidates.push(state.previousCloudPassphrase);
    }
    if (candidates.length === 0) {
      var reqErr = new Error("Encrypted cloud vault requires password");
      reqErr.cloudPassRequired = true;
      return Promise.reject(reqErr);
    }
    return decryptVaultPayload(rawRemote, candidates[0])
      .catch(function (firstErr) {
        if (candidates.length > 1) {
          return decryptVaultPayload(rawRemote, candidates[1]);
        }
        throw firstErr;
      })
      .then(
        function (dec) {
          if (!state.pendingCloudDisable) {
            state.cloudEncryptionEnabled = true;
            saveCloudEncMeta(true);
          }
          return dec;
        },
        function () {
          var badErr = new Error("Incorrect cloud encryption password");
          badErr.badCloudPass = true;
          throw badErr;
        }
      );
  }

  function showCloudPassModal(promptText, errorText) {
    var descEl = byId("cloud-pass-desc");
    var errEl = byId("cloud-pass-err");
    var inpEl = byId("cloud-unlock-pass-inp");
    if (descEl) {
      descEl.textContent =
        promptText ||
        "Your Google cloud copy is protected with an encryption password. Enter it to decrypt and sync on this device.";
    }
    if (errEl) {
      if (errorText) {
        errEl.textContent = errorText;
        errEl.style.display = "block";
      } else {
        errEl.textContent = "";
        errEl.style.display = "none";
      }
    }
    if (state.openModalId !== "cloud-pass-modal") {
      openModal("cloud-pass-modal", true);
    }
    if (inpEl) {
      setTimeout(function () { inpEl.focus(); }, 40);
    }
  }

  // ---------------- ETag Cloud Sync Engine (#14, #17, #18, #43, Idea r10) ----------------
  function syncWithCloud(showFeedback, cloudOnlyPull, preserveLocalIfCloudEmpty) {
    var cfg = getFirebaseConfig();
    if (!cfg || !state.auth || !state.auth.uid || state.pendingAuthSession || state.isAppLocked) {
      return Promise.resolve();
    }

    if (state.isSyncing) {
      state.syncQueued = true;
      return Promise.resolve();
    }

    state.isSyncing = true;
    state.syncQueued = false;
    renderAuthUi();

    var baseDb = String(cfg.databaseURL || "").replace(/\/+$/, "");
    var prevEditorSnap = {
      projId: state.editorCtx.projId,
      noteId: state.editorCtx.noteId,
      loadedContent: state.editorCtx.loadedContent,
      loadedUpdatedAt: state.editorCtx.loadedUpdatedAt,
      dirty: state.editorCtx.dirty
    };

    return ensureFreshIdToken()
      .then(function (token) {
        var url =
          baseDb +
          "/users/" +
          encodeURIComponent(state.auth.uid) +
          "/vault.json?auth=" +
          encodeURIComponent(token);

        if (cloudOnlyPull) {
          return fetch(url, {
            method: "GET",
            headers: { "X-Firebase-ETag": "true" }
          })
            .then(function (r) {
              if (!r.ok) {
                var e = new Error("Cloud read HTTP " + r.status);
                e.status = r.status;
                throw e;
              }
              var etag = r.headers.get("etag") || null;
              return r.json().then(function (rawRemote) {
                return decryptIncomingRemotePayload(rawRemote).then(function (dec) {
                  return { remote: dec, etag: etag };
                });
              });
            })
            .then(function (pulled) {
              if (pulled.remote && pulled.remote.projects) {
                state.vault = Core.normalizeVault(pulled.remote);
              } else if (preserveLocalIfCloudEmpty && hasAnyLocalUserEdits()) {
                state.isSyncing = false;
                state.syncError = null;
                if (showFeedback) {
                  showToast("Cloud was empty for " + state.auth.email + " \u2014 kept & uploaded local vault");
                }
                return syncWithCloud(false, false, false);
              } else {
                state.vault = Core.createEmptyVault({ isAutoStarter: true });
              }
              state.activeProjectId = null;
              state.activeSectionId = "all";
              state.activeNoteId = null;
              state.lastSyncedEtag = pulled.etag;
              state.lastSyncedFingerprint = Core.vaultContentFingerprint(state.vault);
              state.baseNotes = Core.extractNotesBaseMap(state.vault);
              saveSyncMetaForUid(state.auth.uid);
              persistLocalImmediate();
              state.isSyncing = false;
              state.syncError = null;
              renderAll();
              if (showFeedback) showToast("Loaded cloud vault for " + state.auth.email);
            });
        }

        var hadPendingDisable = state.pendingCloudDisable;
        var hadFormatChange = state.forceCloudFormatPut;

        return Core.runEtagSyncEngine({
          forcePut: Boolean(state.forceCloudFormatPut),
          getLocalVault: function () {
            if (state.vault) {
              state.vault.cloudEncryptedMode = Boolean(state.cloudEncryptionEnabled && !state.pendingCloudDisable);
            }
            return state.vault;
          },
          setLocalVault: function (mergedV) {
            state.vault = mergedV;
            persistLocalImmediate();
          },
          lastSyncedEtag: state.lastSyncedEtag,
          lastSyncedFingerprint: state.lastSyncedFingerprint,
          baseNotes: state.baseNotes,
          httpGet: function (hdrs) {
            return fetch(url, { method: "GET", headers: hdrs }).then(function (r) {
              var dateHdr = r.headers.get("date");
              if (dateHdr && !Number.isNaN(Date.parse(dateHdr))) {
                Core.setServerTimeOffset(Date.parse(dateHdr) - Date.now());
              }
              var etag = r.headers.get("etag") || null;
              if (r.status === 304) {
                return { status: 304, etag: etag, data: null };
              }
              if (!r.ok) {
                return { status: r.status, etag: etag, data: null };
              }
              return r.json().then(function (rawRemote) {
                return decryptIncomingRemotePayload(rawRemote).then(function (dec) {
                  return { status: r.status, etag: etag, data: dec };
                });
              });
            });
          },
          httpPut: function (mergedBody, putHeaders) {
            var shouldEncrypt = Boolean(state.cloudEncryptionEnabled && !state.pendingCloudDisable);
            if (shouldEncrypt && !state.cloudPassphrase) {
              var pErr = new Error("Encrypted cloud vault requires password");
              pErr.cloudPassRequired = true;
              return Promise.reject(pErr);
            }
            var preparePayload = shouldEncrypt
              ? encryptVaultPayload(mergedBody, state.cloudPassphrase)
              : Promise.resolve(mergedBody);

            return preparePayload.then(function (payloadObj) {
              return fetch(url, {
                method: "PUT",
                headers: putHeaders,
                body: JSON.stringify(payloadObj)
              }).then(function (putRes) {
                var dateHdr = putRes.headers.get("date");
                if (dateHdr && !Number.isNaN(Date.parse(dateHdr))) {
                  Core.setServerTimeOffset(Date.parse(dateHdr) - Date.now());
                }
                return {
                  status: putRes.status,
                  etag: putRes.headers.get("etag") || null
                };
              });
            });
          }
        }).then(function (syncRes) {
          state.isSyncing = false;
          state.syncError = null;
          state.lastSyncedEtag = syncRes.etag;
          state.lastSyncedFingerprint = syncRes.fingerprint;
          state.baseNotes = syncRes.baseNotes;
          if (!syncRes.skippedPut || hadFormatChange) {
            state.previousCloudPassphrase = "";
            state.pendingCloudDisable = false;
            state.forceCloudFormatPut = false;
            if (!state.cloudEncryptionEnabled) {
              state.lastEncryptedCloudSample = null;
            }
          }
          saveSyncMetaForUid(state.auth.uid);

          renderAuthUi();
          if (state.openModalId === "security-modal") {
            renderSecurityModalStatus();
          }

          if (syncRes.localChanged) {
            var editorFocused = document.activeElement === byId("draft-editor");
            renderSidebar();
            renderProjectHeader();
            renderSectionBar();
            renderQuickSectionSelect();
            renderBoard();
            renderTrashBadge();
            if (editorFocused) {
              reconcileFocusedEditorAfterSync(prevEditorSnap);
            } else {
              renderNoteTabs();
              renderDraftEditor();
            }
          }

          if (syncRes.conflicts && syncRes.conflicts.length > 0) {
            showToast(
              "Kept conflict copy for " + syncRes.conflicts.length + " concurrently edited note(s)"
            );
          } else if (showFeedback) {
            if (hadPendingDisable) {
              showToast("Cloud encryption disabled & plain JSON synced");
            } else {
              showToast(
                syncRes.skippedPut ? "Already up to date with Google Cloud" : "Synced with Google Account"
              );
            }
          }

          if (state.syncQueued) {
            state.syncQueued = false;
            setTimeout(function () {
              syncWithCloud(false);
            }, 150);
          }
        });
      })
      .catch(function (err) {
        state.isSyncing = false;
        state.syncQueued = false;

        if (err && err.badCloudPass) {
          if (state.previousCloudPassphrase && !state.pendingCloudDisable) {
            state.cloudPassphrase = "";
            state.previousCloudPassphrase = "";
          } else {
            state.cloudPassphrase = "";
          }
          state.syncError = { kind: "other", message: "Wrong cloud password (Retry)" };
          renderAuthUi();
          if (state.openModalId === "security-modal") renderSecurityModalStatus();
          showCloudPassModal("", "Incorrect cloud encryption password \u2014 please try again.");
          return;
        }

        if (err && err.cloudPassRequired) {
          state.syncError = { kind: "other", message: "Cloud Encrypted (Unlock)" };
          renderAuthUi();
          if (!state.openModalId || state.openModalId === "security-modal") {
            showCloudPassModal("", "");
          }
          return;
        }

        var stCode = err && err.status;
        if ((err && err.authExpired) || stCode === 401) {
          state.syncError = { kind: "auth", message: "Login expired \u2014 sign in again" };
        } else if (stCode === 403) {
          state.syncError = { kind: "denied", message: "Access refused (403)" };
        } else if (!navigator.onLine || (err && /network|fetch|failed to load/i.test(String(err.message)))) {
          state.syncError = { kind: "offline", message: "Offline (Saved locally)" };
        } else {
          state.syncError = {
            kind: "other",
            message: (err && err.message) || "Sync error"
          };
        }

        renderAuthUi();
        if (showFeedback) {
          showToast(state.syncError.message);
        }
      });
  }

  // ---------------- Google Sign-In Launchers & Nonce-Guarded Relay (#4) ----------------
  function startGoogleLogin() {
    var cfg = getFirebaseConfig();
    if (!cfg) {
      openModal("settings-modal");
      showToast("Add your Firebase config first");
      return;
    }

    if (isTauriDesktop()) {
      var inv = getTauriInvoke();
      if (inv) {
        var desktopNonce = createPendingOAuthNonce();
        showToast("Complete Google login in your browser...");
        inv("pv_google_oauth_start", {
          relayBase: getRelayBaseUrl(),
          expectedState: desktopNonce
        })
          .then(function (packedWithState) {
            return applyIncomingOAuthPayload(packedWithState, desktopNonce);
          })
          .catch(function (err) {
            showToast("Browser login note: " + err);
            openModal("settings-modal");
          });
        return;
      }
    }

    if (isCapacitorApk()) {
      var apkNonce = createPendingOAuthNonce();
      var base = getRelayBaseUrl();
      var sep = base.indexOf("?") >= 0 ? "&" : "?";
      var target = base + sep + "relay=apk&state=" + encodeURIComponent(apkNonce);
      window.open(target, "_system");
      showToast("Sign in with Google in browser within 3 minutes");
      return;
    }

    loadFirebaseWebSdk()
      .then(function (fb) {
        var provider = new fb.auth.GoogleAuthProvider();
        return fb.auth().signInWithPopup(provider);
      })
      .then(function (result) {
        var cred = result.credential || {};
        return exchangeGoogleCredentialWithFirebase(cred.idToken, cred.accessToken);
      })
      .then(function (session) {
        return completeLoginWithAccountGuard(session);
      })
      .catch(function (err) {
        showToast("Login error: " + (err && err.message ? err.message : String(err)));
      });
  }

  function packCredentialToken(cred) {
    if (cred && cred.idToken) return "id:" + cred.idToken;
    if (cred && cred.accessToken) return "ac:" + cred.accessToken;
    return "";
  }

  function applyIncomingOAuthPayload(rawTokenOrPair, explicitState) {
    var clean = String(rawTokenOrPair || "").trim();
    if (!clean) return Promise.reject(new Error("Empty token"));

    var incomingState = String(explicitState || "").trim();
    var tokenPart = clean;
    var pipeIdx = clean.indexOf("|");
    if (pipeIdx > 0) {
      incomingState = clean.slice(0, pipeIdx).trim();
      tokenPart = clean.slice(pipeIdx + 1).trim();
    }

    if (!verifyAndConsumeOAuthNonce(incomingState)) {
      showToast("Blocked unexpected or expired login link (start login inside app first)");
      return Promise.reject(new Error("Invalid or expired OAuth state"));
    }

    var idTok = "";
    var acTok = "";
    if (tokenPart.indexOf("ac:") === 0) {
      acTok = tokenPart.slice(3);
    } else if (tokenPart.indexOf("id:") === 0) {
      idTok = tokenPart.slice(3);
    } else {
      idTok = tokenPart;
    }

    return exchangeGoogleCredentialWithFirebase(idTok, acTok).then(function (session) {
      return completeLoginWithAccountGuard(session);
    });
  }

  function checkRelayAndShareParamsOnBoot() {
    var params = new URLSearchParams(window.location.search || "");
    var relayMode = params.get("relay");
    if (relayMode) {
      var card = byId("auth-relay-card");
      if (card) card.style.display = "flex";
    }

    var sharedText = params.get("share_text") || params.get("text") || "";
    var sharedTitle = params.get("share_title") || params.get("title") || "";
    var sharedUrl = params.get("share_url") || params.get("url") || "";
    if (sharedText || sharedTitle || sharedUrl) {
      setTimeout(function () {
        openQuickSharedIdea(sharedTitle, [sharedText, sharedUrl].filter(Boolean).join("\n"));
      }, 300);
    }
  }

  function runRelayGooglePopup() {
    var params = new URLSearchParams(window.location.search || "");
    var relayMode = params.get("relay");
    var port = params.get("port");
    var relayState = String(params.get("state") || "").trim();

    if (!relayState) {
      showToast("Missing security state parameter \u2014 start login from inside the app.");
      return;
    }

    loadFirebaseWebSdk()
      .then(function (fb) {
        var provider = new fb.auth.GoogleAuthProvider();
        return fb.auth().signInWithPopup(provider);
      })
      .then(function (result) {
        var packed = packCredentialToken(result.credential);
        if (!packed) throw new Error("No Google OAuth token returned");

        var statePair = relayState + "|" + packed;
        var fbWrap = byId("relay-fallback-wrap");
        var box = byId("relay-token-box");
        if (fbWrap && box) {
          fbWrap.style.display = "flex";
          box.value = statePair;
        }

        if (relayMode === "desktop" && port) {
          window.location.href =
            "http://127.0.0.1:" +
            encodeURIComponent(port) +
            "/callback?state=" +
            encodeURIComponent(relayState) +
            "&gtoken=" +
            encodeURIComponent(packed);
        } else if (relayMode === "apk") {
          window.location.href =
            "projectvault://auth?state=" +
            encodeURIComponent(relayState) +
            "&gtoken=" +
            encodeURIComponent(packed);
        }
      })
      .catch(function (err) {
        showToast("Relay login failed: " + err.message);
      });
  }

  // ---------------- Security: App Lock & Cloud Encryption (Idea r10, #34, #43, #44) ----------------
  function getAppLockConfig() {
    try {
      var raw = window.localStorage.getItem(LS_APP_LOCK_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function saveCloudEncMeta(enabled) {
    try {
      window.localStorage.setItem(LS_CLOUD_ENC_META_KEY, JSON.stringify({ enabled: Boolean(enabled) }));
    } catch (e) {}
  }

  function getAndroidNativeBridge() {
    var b = window.PVAndroidNative;
    return b && typeof b === "object" ? b : null;
  }

  function updateBiometricButtonsUi() {
    var cfg = getAppLockConfig();
    var regBtn = byId("btn-reg-bio");
    if (regBtn) {
      regBtn.style.display = state.biometricSupported ? "inline-flex" : "none";
    }
    var unlockBtn = byId("btn-unlock-bio");
    if (unlockBtn) {
      var canUnlock =
        state.biometricSupported &&
        Boolean(
          cfg &&
            ((state.biometricMode === "native_android" && cfg.nativeBio) ||
              (state.biometricMode === "webauthn" && cfg.credId))
        );
      unlockBtn.style.display = canUnlock ? "inline-flex" : "none";
    }
  }

  function detectBiometricSupport() {
    var bridge = getAndroidNativeBridge();
    var hasNative = Boolean(bridge && typeof bridge.canUseBiometrics === "function");
    if (hasNative) {
      var canAuth = false;
      try {
        canAuth = Boolean(bridge.canUseBiometrics());
      } catch (e) {}
      var capN = Core.evaluateBiometricCapability({
        isCapacitorApk: isCapacitorApk(),
        hasNativeBridge: true,
        nativeCanAuth: canAuth
      });
      state.biometricSupported = capN.supported;
      state.biometricMode = capN.mode;
      updateBiometricButtonsUi();
      return;
    }
    if (isCapacitorApk()) {
      state.biometricSupported = false;
      state.biometricMode = "none";
      updateBiometricButtonsUi();
      return;
    }
    if (
      window.PublicKeyCredential &&
      typeof window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === "function"
    ) {
      window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
        .then(function (avail) {
          var capW = Core.evaluateBiometricCapability({
            isCapacitorApk: false,
            hasNativeBridge: false,
            hasWebAuthn: true,
            platformAuthAvailable: Boolean(avail)
          });
          state.biometricSupported = capW.supported;
          state.biometricMode = capW.mode;
          updateBiometricButtonsUi();
          if (state.openModalId === "security-modal") renderSecurityModalStatus();
        })
        .catch(function () {
          state.biometricSupported = false;
          state.biometricMode = "none";
          updateBiometricButtonsUi();
        });
      return;
    }
    state.biometricSupported = false;
    state.biometricMode = "none";
    updateBiometricButtonsUi();
  }

  window.__pvNativeBiometricResult = function (mode, ok, message) {
    if (mode === "register") {
      if (ok) {
        var cfg = getAppLockConfig();
        if (cfg && cfg.pinHash) {
          cfg.nativeBio = true;
          window.localStorage.setItem(LS_APP_LOCK_KEY, JSON.stringify(cfg));
          renderSecurityModalStatus();
          updateBiometricButtonsUi();
          showToast("Fingerprint / Biometric unlock enabled");
        }
      } else {
        showToast("Biometric setup cancelled: " + (message || "Unavailable"));
      }
      return;
    }
    if (mode === "unlock") {
      if (ok) {
        onAppUnlocked();
      } else {
        var msgEl = byId("lock-msg");
        if (msgEl) {
          msgEl.textContent = (message || "Biometric check cancelled") + " \u2014 use PIN";
          msgEl.style.display = "block";
        }
      }
    }
  };

  function setWorkspaceInert(isLocked) {
    var layout = document.querySelector(".app-layout");
    if (!layout) return;
    if (isLocked) {
      layout.setAttribute("inert", "");
      layout.setAttribute("aria-hidden", "true");
      layout.inert = true;
    } else {
      layout.removeAttribute("inert");
      layout.removeAttribute("aria-hidden");
      layout.inert = false;
    }
  }

  function checkAppLockOnBoot() {
    var cfg = getAppLockConfig();
    if (!cfg || !cfg.pinHash) {
      state.isAppLocked = false;
      setWorkspaceInert(false);
      return;
    }
    lockAppScreen();
  }

  function lockAppScreen() {
    var cfg = getAppLockConfig();
    if (!cfg || !cfg.pinHash) return;
    state.isAppLocked = true;
    var openModals = document.querySelectorAll(".modal-backdrop.open");
    for (var i = 0; i < openModals.length; i++) {
      openModals[i].classList.remove("open");
    }
    state.openModalId = "";
    state.modalInitialSnapshot = "";
    var side = byId("sidebar");
    if (side) side.classList.remove("open");
    setWorkspaceInert(true);
    var overlay = byId("lock-overlay");
    var msgEl = byId("lock-msg");
    var pinInp = byId("lock-pin-inp");
    if (msgEl) msgEl.style.display = "none";
    if (pinInp) pinInp.value = "";
    updateBiometricButtonsUi();
    if (overlay) overlay.classList.add("open");
    if (pinInp) setTimeout(function () { pinInp.focus(); }, 50);
  }

  function onAppUnlocked() {
    state.isAppLocked = false;
    setWorkspaceInert(false);
    var overlay = byId("lock-overlay");
    if (overlay) overlay.classList.remove("open");
    var pinInp = byId("lock-pin-inp");
    if (pinInp) pinInp.value = "";
    var msgEl = byId("lock-msg");
    if (msgEl) msgEl.style.display = "none";

    if (state.deferredBootPending) {
      state.deferredBootPending = false;
      checkRelayAndShareParamsOnBoot();
      renderAll();
      initDesktopAutomation();
      registerOfflineServiceWorker();
      checkLatestGitHubRelease();
    }
    pullPendingAndroidShare();
    if (state.auth && state.auth.uid) {
      syncWithCloud(false);
    }
  }

  function unlockAppWithPin() {
    var cfg = getAppLockConfig();
    if (!cfg || !cfg.pinHash) {
      onAppUnlocked();
      return;
    }
    var entered = byId("lock-pin-inp").value.trim();
    var msgEl = byId("lock-msg");
    if (!entered) return;

    derivePbkdf2Bits(entered, b64ToBytes(cfg.salt), cfg.iter || 120000)
      .then(function (bits) {
        if (bytesToB64(bits) === cfg.pinHash) {
          onAppUnlocked();
        } else if (msgEl) {
          msgEl.textContent = "Incorrect PIN";
          msgEl.style.display = "block";
        }
      })
      .catch(function () {
        if (msgEl) {
          msgEl.textContent = "Verification error";
          msgEl.style.display = "block";
        }
      });
  }

  function registerBiometricCredential() {
    var cfg = getAppLockConfig();
    if (!cfg || !cfg.pinHash) {
      showToast("Set a fallback PIN first before enabling biometrics");
      return;
    }
    if (state.biometricMode === "native_android") {
      var bridge = getAndroidNativeBridge();
      if (bridge && typeof bridge.promptBiometric === "function") {
        bridge.promptBiometric("Confirm fingerprint to enable ProjectVault unlock", "register");
        return;
      }
    }
    if (!state.biometricSupported || state.biometricMode !== "webauthn" || !navigator.credentials) {
      showToast("Biometrics / Windows Hello not supported on this device");
      return;
    }
    var challenge = new Uint8Array(32);
    var userId = new Uint8Array(16);
    window.crypto.getRandomValues(challenge);
    window.crypto.getRandomValues(userId);

    navigator.credentials
      .create({
        publicKey: {
          challenge: challenge,
          rp: { name: "ProjectVault" },
          user: {
            id: userId,
            name: "projectvault-local",
            displayName: "ProjectVault Owner"
          },
          pubKeyCredParams: [
            { type: "public-key", alg: -7 },
            { type: "public-key", alg: -257 }
          ],
          authenticatorSelection: {
            authenticatorAttachment: "platform",
            userVerification: "required"
          },
          timeout: 45000
        }
      })
      .then(function (cred) {
        if (!cred || !cred.rawId) throw new Error("No credential created");
        cfg.credId = bytesToB64(new Uint8Array(cred.rawId));
        window.localStorage.setItem(LS_APP_LOCK_KEY, JSON.stringify(cfg));
        renderSecurityModalStatus();
        updateBiometricButtonsUi();
        showToast("Biometric unlock enabled");
      })
      .catch(function (err) {
        showToast("Biometric setup cancelled or unavailable: " + err.message);
      });
  }

  function unlockAppWithBiometric() {
    var cfg = getAppLockConfig();
    if (!cfg) return;
    if (state.biometricMode === "native_android" && cfg.nativeBio) {
      var bridge = getAndroidNativeBridge();
      if (bridge && typeof bridge.promptBiometric === "function") {
        bridge.promptBiometric("Unlock ProjectVault", "unlock");
        return;
      }
    }
    if (!cfg.credId || !navigator.credentials) return;
    var challenge = new Uint8Array(32);
    window.crypto.getRandomValues(challenge);

    navigator.credentials
      .get({
        publicKey: {
          challenge: challenge,
          allowCredentials: [
            {
              type: "public-key",
              id: b64ToBytes(cfg.credId)
            }
          ],
          userVerification: "required",
          timeout: 45000
        }
      })
      .then(function (assertion) {
        if (assertion) {
          onAppUnlocked();
        }
      })
      .catch(function () {
        var msgEl = byId("lock-msg");
        if (msgEl) {
          msgEl.textContent = "Biometric check cancelled \u2014 use PIN";
          msgEl.style.display = "block";
        }
      });
  }

  function renderSecurityModalStatus() {
    var cfg = getAppLockConfig();
    var pinStat = byId("sec-pin-status");
    var cloudStat = byId("sec-cloud-status");
    updateBiometricButtonsUi();
    if (pinStat) {
      if (cfg && cfg.pinHash) {
        var bioOn = Boolean(cfg.nativeBio || cfg.credId);
        pinStat.textContent =
          "Status: Active (PIN set" + (bioOn ? " + Biometrics enabled" : "") + ")";
      } else {
        pinStat.textContent = "Status: Off";
      }
    }
    if (cloudStat) {
      if (state.cloudEncryptionEnabled) {
        cloudStat.textContent = state.cloudPassphrase
          ? "Status: Active (AES-256-GCM unlocked for this session)"
          : "Status: Active (Password required to sync)";
      } else {
        cloudStat.textContent = "Status: Off (Standard JSON inside your private Firebase UID)";
      }
    }
  }

  // ---------------- Desktop Automation: Watch Folder & Weekly 8-Copy Backup (r4, r9) ----------------
  function initDesktopAutomation() {
    if (!isTauriDesktop()) return;
    var box = byId("desktop-automation-box");
    if (box) box.style.display = "flex";

    try {
      state.watchFolderPath = window.localStorage.getItem(LS_WATCH_FOLDER_KEY) || "";
    } catch (e) {}
    var inp = byId("watch-folder-inp");
    if (inp) inp.value = state.watchFolderPath;

    runWeeklyBackupIfDue(false);
    if (state.watchFolderPath) {
      pollWatchedFolder(false);
    }
    setInterval(function () {
      if (!state.isAppLocked && state.watchFolderPath && !state.openModalId && !state.pendingWatchedFile) {
        pollWatchedFolder(false);
      }
    }, 45000);
  }

  function getWatchSeenMap() {
    try {
      var raw = window.localStorage.getItem(LS_WATCH_SEEN_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (e) {
      return {};
    }
  }

  function markWatchedFileSeen(sig) {
    if (!sig) return;
    var seen = getWatchSeenMap();
    seen[sig] = Date.now();
    try {
      window.localStorage.setItem(LS_WATCH_SEEN_KEY, JSON.stringify(seen));
    } catch (e) {}
  }

  function pollWatchedFolder(manualFeedback) {
    var inv = getTauriInvoke();
    var activeFolder = String(state.watchFolderPath || "").trim();
    if (!inv || !activeFolder) return;
    if (state.isPollingWatchFolder) {
      if (manualFeedback) showToast("Watch folder scan already in progress...");
      return;
    }
    state.isPollingWatchFolder = true;

    inv("pv_scan_watch_folder", { folder: activeFolder })
      .then(function (filesMeta) {
        if (!Array.isArray(filesMeta) || filesMeta.length === 0) {
          state.isPollingWatchFolder = false;
          if (manualFeedback) showToast("No JSON files found in watch folder");
          return;
        }
        var unseen = Core.filterUnseenWatchMeta(filesMeta, getWatchSeenMap());
        if (unseen.length === 0) {
          state.isPollingWatchFolder = false;
          if (manualFeedback) showToast("Watch folder checked \u2014 no new updates");
          return;
        }

        function inspectNext(idx) {
          if (idx >= unseen.length) {
            state.isPollingWatchFolder = false;
            if (manualFeedback) showToast("Watch folder checked \u2014 no new updates");
            return;
          }
          var meta = unseen[idx];
          var sig = Core.buildWatchedFileSig(meta);
          var readPromise =
            typeof meta.content === "string"
              ? Promise.resolve(meta.content)
              : inv("pv_read_watched_file", { folder: activeFolder, filePath: meta.path });

          return readPromise
            .then(function (rawText) {
              var txt = String(rawText || "");
              if (txt.indexOf('"projects"') === -1) {
                markWatchedFileSeen(sig);
                return inspectNext(idx + 1);
              }
              var parsed = JSON.parse(txt);
              var preview = Core.buildImportPreview(state.vault, parsed);
              if (preview.ok && preview.entries.length > 0) {
                state.pendingWatchedFile = {
                  name: meta.name,
                  path: meta.path,
                  sig: sig,
                  parsed: parsed,
                  preview: preview
                };
                var banner = byId("watch-folder-banner");
                var msg = byId("watch-folder-msg");
                if (msg) {
                  msg.textContent =
                    "New update file in watch folder: " +
                    meta.name +
                    " (" +
                    preview.entries.length +
                    " new/updated entries)";
                }
                if (banner) banner.style.display = "flex";
                state.isPollingWatchFolder = false;
                return;
              }
              markWatchedFileSeen(sig);
              return inspectNext(idx + 1);
            })
            .catch(function () {
              markWatchedFileSeen(sig);
              return inspectNext(idx + 1);
            });
        }

        return inspectNext(0);
      })
      .catch(function (err) {
        state.isPollingWatchFolder = false;
        if (manualFeedback) showToast("Watch folder check: " + err);
      });
  }

  function runWeeklyBackupIfDue(forceNow) {
    var inv = getTauriInvoke();
    if (!inv || !state.vault) return;
    var lastMs = 0;
    try {
      lastMs = Number(window.localStorage.getItem(LS_WEEKLY_BACKUP_KEY)) || 0;
    } catch (e) {}
    var sevenDaysMs = 7 * 86400000;
    if (!forceNow && lastMs > 0 && Date.now() - lastMs < sevenDaysMs) {
      updateWeeklyBackupLabel(lastMs);
      return;
    }

    inv("pv_write_weekly_backup", {
      vaultJson: JSON.stringify(state.vault, null, 2),
      maxCopies: 8
    })
      .then(function (savedPath) {
        var stamp = Date.now();
        try {
          window.localStorage.setItem(LS_WEEKLY_BACKUP_KEY, String(stamp));
        } catch (e) {}
        updateWeeklyBackupLabel(stamp);
        if (forceNow) showToast("Saved private backup (" + savedPath + ")");
      })
      .catch(function (err) {
        if (forceNow) showToast("Backup note: " + err);
      });
  }

  function updateWeeklyBackupLabel(ts) {
    var el = byId("weekly-backup-status");
    if (!el) return;
    el.textContent = ts
      ? "Last private backup (keeps 8 copies): " + formatDateTime(ts)
      : "Weekly private backup: Ready (keeps last 8 copies in AppData)";
  }

  // ---------------- Android Share Receiver (Idea r11, Fix #40) ----------------
  function pullPendingAndroidShare() {
    if (state.isAppLocked || !state.vault) return;
    var bridge = getAndroidNativeBridge();
    if (bridge && typeof bridge.consumePendingShare === "function") {
      try {
        var raw = bridge.consumePendingShare();
        var parsed = Core.parsePendingSharePayload(raw);
        if (parsed) {
          openQuickSharedIdea(parsed.title, parsed.text);
          return;
        }
      } catch (e) {}
    }
    if (window.__PV_SHARED_PAYLOAD) {
      var spInit = window.__PV_SHARED_PAYLOAD;
      window.__PV_SHARED_PAYLOAD = null;
      var pFallback = Core.parsePendingSharePayload(spInit);
      if (pFallback) {
        openQuickSharedIdea(pFallback.title, pFallback.text);
      }
    }
  }

  function openQuickSharedIdea(sharedTitle, sharedBody) {
    var proj = getActiveProject();
    if (!proj) return;
    var cleanTitle = String(sharedTitle || "").trim();
    var cleanBody = String(sharedBody || "").trim();
    if (!cleanTitle && cleanBody) {
      var firstLine = cleanBody.split(/\r?\n/)[0].trim();
      cleanTitle = firstLine.slice(0, 90);
    }
    if (!cleanTitle) return;

    byId("item-modal-title").textContent = "Save Shared Item to ProjectVault";
    byId("item-edit-id").value = "";
    byId("item-title-inp").value = cleanTitle;
    populateSectionSelect(byId("item-section-sel"), proj, getDefaultTargetSectionId(proj));
    byId("item-bucket-sel").value = "idea";
    byId("item-priority-sel").value = "";
    byId("item-due-inp").value = "";
    byId("item-pin-chk").checked = false;
    byId("item-notes-inp").value = cleanBody;
    openModal("item-modal", true);
  }

  // ---------------- Version Check (#27, #28) ----------------
  function checkLatestGitHubRelease() {
    if (!navigator.onLine) return;
    if (!isTauriDesktop() && !isCapacitorApk()) return;
    fetch(GITHUB_LATEST_API, { method: "GET" })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (rel) {
        if (!rel) return;
        var hay = String(rel.name || "") + " " + String(rel.body || "");
        var m = hay.match(/\bv(\d+\.\d+\.\d+)\b/i);
        if (!m) return;
        if (compareSemver(m[1], Core.PV_APP_VERSION) > 0) {
          var banner = byId("update-banner");
          var txt = byId("update-banner-txt");
          if (txt) txt.textContent = "Update v" + m[1] + " available";
          if (banner) banner.style.display = "flex";
        }
      })
      .catch(function () {});
  }

  function compareSemver(a, b) {
    var pa = String(a || "0.0.0").split(".").map(Number);
    var pb = String(b || "0.0.0").split(".").map(Number);
    for (var i = 0; i < 3; i++) {
      var na = pa[i] || 0;
      var nb = pb[i] || 0;
      if (na !== nb) return na > nb ? 1 : -1;
    }
    return 0;
  }

  // ---------------- Rendering (100% CSP-safe: zero inline style attributes) ----------------
  function populateSectionSelect(selectEl, proj, selectedSecId) {
    if (!selectEl || !proj) return;
    var secs = Core.getLiveSections(proj);
    var target = selectedSecId || getDefaultTargetSectionId(proj);
    var found = false;
    var html = "";
    for (var i = 0; i < secs.length; i++) {
      var s = secs[i];
      if (s.id === target) found = true;
      html += '<option value="' + escHtml(s.id) + '">' + escHtml(s.name) + "</option>";
    }
    selectEl.innerHTML = html;
    if (found) selectEl.value = target;
    else if (secs.length > 0) selectEl.value = secs[0].id;
  }

  function renderQuickSectionSelect() {
    var proj = getActiveProject();
    var sel = byId("quick-section-sel");
    if (!proj || !sel) return;
    var target = getDefaultTargetSectionId(proj);
    populateSectionSelect(sel, proj, target);
    state.lastQuickSectionId = sel.value;
  }

  function renderTrashBadge() {
    var badge = byId("trash-cnt-badge");
    if (!badge || !state.vault) return;
    var cnt = Core.getTrashEntries(state.vault).length;
    badge.textContent = cnt > 0 ? "(" + cnt + ")" : "";
  }

  function renderAuthUi() {
    var dot = byId("sync-dot");
    var lbl = byId("sync-label");
    var mail = byId("user-email-txt");
    var btnIn = byId("btn-google-login");
    var btnOut = byId("btn-google-logout");
    var btnReauth = byId("btn-reauth");

    if (state.auth && state.auth.uid) {
      if (btnIn) btnIn.style.display = "none";
      if (btnOut) btnOut.style.display = "inline-flex";
      if (mail) {
        mail.style.display = "block";
        mail.textContent = state.auth.email || state.auth.uid;
      }

      var needsReauth =
        state.syncError && (state.syncError.kind === "auth" || state.syncError.kind === "denied");
      if (btnReauth) {
        btnReauth.style.display = needsReauth ? "inline-flex" : "none";
      }

      if (state.isSyncing) {
        if (dot) dot.className = "status-dot syncing";
        if (lbl) lbl.textContent = "Syncing with Google...";
      } else if (state.syncError) {
        if (dot) dot.className = needsReauth ? "status-dot error" : "status-dot";
        if (lbl) lbl.textContent = state.syncError.message;
      } else {
        if (dot) dot.className = "status-dot online";
        if (lbl) {
          lbl.textContent = state.cloudEncryptionEnabled
            ? "Encrypted Cloud Synced"
            : "Google Cloud Synced";
        }
      }
    } else {
      if (btnIn) btnIn.style.display = "inline-flex";
      if (btnOut) btnOut.style.display = "none";
      if (btnReauth) btnReauth.style.display = "none";
      if (mail) mail.style.display = "none";
      if (dot) dot.className = "status-dot";
      if (lbl) lbl.textContent = "Local Vault (Offline)";
    }
  }

  function renderSidebar() {
    var nav = byId("projects-nav");
    if (!nav) return;
    var projects = getLiveProjects();
    var active = getActiveProject();
    var html = "";

    for (var i = 0; i < projects.length; i++) {
      var p = projects[i];
      var items = Core.getLiveItems(p, "all");
      var openCount = items.filter(function (it) {
        return it.bucket !== "done";
      }).length;
      var cls = active && active.id === p.id ? "proj-item active" : "proj-item";
      html +=
        '<button type="button" class="' +
        cls +
        '" dir="auto" data-action="select-project" data-proj-id="' +
        escHtml(p.id) +
        '">' +
        '<span class="proj-item-name">' +
        escHtml(p.name) +
        "</span>" +
        '<span class="proj-item-cnt" title="Open items">' +
        openCount +
        "</span>" +
        "</button>";
    }
    nav.innerHTML = html;
  }

  function renderProjectHeader() {
    var proj = getActiveProject();
    if (!proj) return;
    var h = byId("proj-heading");
    var m = byId("proj-meta");
    if (h) h.textContent = proj.name;

    var secs = Core.getLiveSections(proj);
    var items = Core.getLiveItems(proj, "all");
    var doneCnt = items.filter(function (x) {
      return x.bucket === "done";
    }).length;
    var notesCnt = Core.getLiveNotes(proj, "all").length;
    var metaParts = [];
    if (proj.subtitle) metaParts.push(proj.subtitle);
    metaParts.push(secs.length + (secs.length === 1 ? " section" : " sections"));
    metaParts.push(notesCnt + (notesCnt === 1 ? " note" : " notes"));
    metaParts.push(doneCnt + "/" + items.length + " done");
    if (m) m.textContent = metaParts.join("  \u2022  ");

    var viewBtns = document.querySelectorAll("#view-tabs [data-view]");
    for (var i = 0; i < viewBtns.length; i++) {
      var b = viewBtns[i];
      b.classList.toggle("active", b.getAttribute("data-view") === state.viewMode);
    }

    var draftPane = byId("draft-pane");
    var boardPane = byId("board-pane");
    var editor = byId("draft-editor");
    var mdView = byId("draft-preview");
    if (draftPane) {
      draftPane.style.display = state.viewMode === "board" ? "none" : "flex";
    }
    if (boardPane) {
      boardPane.style.display = state.viewMode === "draft" ? "none" : "flex";
    }
    if (editor) editor.classList.toggle("tall", state.viewMode === "draft");
    if (mdView) mdView.classList.toggle("tall", state.viewMode === "draft");
  }

  function renderSectionBar() {
    var proj = getActiveProject();
    var wrap = byId("section-tabs");
    var editBtn = byId("btn-edit-section");
    var secHandoffBtn = byId("btn-export-sec-handoff");
    if (!proj || !wrap) return;

    var activeSec = getActiveSectionObj(proj);
    var secs = Core.getLiveSections(proj);
    var allItems = Core.getLiveItems(proj, "all");

    var countsBySec = {};
    var openBySec = {};
    for (var i = 0; i < allItems.length; i++) {
      var sid = allItems[i].sectionId;
      countsBySec[sid] = (countsBySec[sid] || 0) + 1;
      if (allItems[i].bucket !== "done") {
        openBySec[sid] = (openBySec[sid] || 0) + 1;
      }
    }

    var html = "";
    var allActive = !activeSec;
    html +=
      '<button type="button" class="' +
      (allActive ? "sec-tab active" : "sec-tab") +
      '" data-action="select-section" data-sec-id="all">' +
      "<span>All Sections</span>" +
      '<span class="sec-tab-cnt">' +
      allItems.length +
      "</span>" +
      "</button>";

    for (var j = 0; j < secs.length; j++) {
      var s = secs[j];
      var isAct = activeSec && activeSec.id === s.id;
      var tot = countsBySec[s.id] || 0;
      var opn = openBySec[s.id] || 0;
      html +=
        '<button type="button" class="' +
        (isAct ? "sec-tab active" : "sec-tab") +
        '" dir="auto" data-action="select-section" data-sec-id="' +
        escHtml(s.id) +
        '" title="' +
        opn +
        " open / " +
        tot +
        ' total">' +
        "<span>" +
        escHtml(s.name) +
        "</span>" +
        '<span class="sec-tab-cnt">' +
        tot +
        "</span>" +
        "</button>";
    }

    wrap.innerHTML = html;

    if (editBtn) {
      editBtn.style.display = activeSec ? "inline-flex" : "none";
    }
    if (secHandoffBtn) {
      secHandoffBtn.textContent = activeSec
        ? 'Export "' + activeSec.name + '" Handoff (.md)'
        : "Export Active Section Handoff (.md)";
    }
  }

  function renderNoteTabs() {
    var proj = getActiveProject();
    var wrap = byId("note-tabs");
    var hint = byId("draft-section-hint");
    if (!proj || !wrap) return;

    var activeSec = getActiveSectionObj(proj);
    var notes = getScopedNotes(proj);
    var activeNote = getActiveNote(proj);

    if (hint) {
      if (activeSec) {
        hint.textContent = activeSec.name;
      } else if (activeNote) {
        hint.textContent = "All \u2022 " + getSectionName(proj, activeNote.sectionId);
      } else {
        hint.textContent = "All Sections";
      }
    }

    if (notes.length === 0) {
      wrap.innerHTML =
        '<span class="muted-hint">No notes in this section yet (type below or click + Note)</span>';
    } else {
      var html = "";
      for (var i = 0; i < notes.length; i++) {
        var n = notes[i];
        var cls = activeNote && activeNote.id === n.id ? "note-tab active" : "note-tab";
        var secTip = !activeSec ? "Section: " + getSectionName(proj, n.sectionId) : "";
        html +=
          '<button type="button" class="' +
          cls +
          '" dir="auto" data-action="select-note" data-note-id="' +
          escHtml(n.id) +
          '"' +
          (secTip ? ' title="' + escHtml(secTip) + '"' : "") +
          ">" +
          escHtml(n.title) +
          "</button>";
      }
      wrap.innerHTML = html;
    }

    var allProjNotes = Core.getLiveNotes(proj, "all");
    var delBtn = byId("btn-delete-note");
    if (delBtn) {
      delBtn.style.display = activeNote && allProjNotes.length > 1 ? "inline-flex" : "none";
    }
  }

  function renderDraftPreview() {
    var proj = getActiveProject();
    var previewEl = byId("draft-preview");
    var editorEl = byId("draft-editor");
    var btnPrev = byId("btn-note-preview");
    if (!proj || !previewEl || !editorEl) return;

    var note = getActiveNote(proj);
    if (btnPrev) {
      btnPrev.textContent = state.notePreviewMode ? "Edit Text" : "Markdown View";
      btnPrev.classList.toggle("btn-accent", state.notePreviewMode);
    }

    if (!state.notePreviewMode) {
      previewEl.style.display = "none";
      editorEl.style.display = "block";
      return;
    }

    editorEl.style.display = "none";
    previewEl.style.display = "flex";
    var rendered = Core.renderMarkdownHtml(note ? note.content : "");
    state.renderedCodeBlocks = rendered.codeBlocks;
    previewEl.innerHTML = rendered.html;
  }

  var NOTE_HISTORY_IDLE_MS = 20000;

  function flushPendingNoteHistory() {
    clearTimeout(state.historyIdleTimer);
    state.historyIdleTimer = null;
    if (!state.vault || !state.editorCtx.projId || !state.editorCtx.noteId) return;
    var proj = state.vault.projects[state.editorCtx.projId];
    var note = proj && proj.notes && proj.notes[state.editorCtx.noteId];
    if (!proj || proj.deletedAt || !note || note.deletedAt) return;

    var baseTxt =
      typeof state.editorCtx.baselineContent === "string"
        ? state.editorCtx.baselineContent
        : state.editorCtx.loadedContent;
    var baseTs = Number(state.editorCtx.baselineUpdatedAt || state.editorCtx.loadedUpdatedAt) || nowMs();
    if (baseTxt && baseTxt !== note.content) {
      if (Core.recordNoteBaselineIfDue(note, note.title, baseTxt, baseTs, nowMs())) {
        state.editorCtx.baselineContent = note.content;
        state.editorCtx.baselineUpdatedAt = Number(note.updatedAt) || nowMs();
        schedulePersistAndSync(true);
      }
    }
  }

  function scheduleIdleNoteHistoryFlush() {
    clearTimeout(state.historyIdleTimer);
    state.historyIdleTimer = setTimeout(function () {
      flushPendingNoteHistory();
    }, NOTE_HISTORY_IDLE_MS);
  }

  function renderDraftEditor() {
    clearTimeout(state.historyIdleTimer);
    state.historyIdleTimer = null;
    var proj = getActiveProject();
    var editor = byId("draft-editor");
    if (!proj || !editor) return;
    var activeSec = getActiveSectionObj(proj);
    var note = getActiveNote(proj);
    var contentStr = note ? note.content : "";
    var noteTs = note ? Number(note.updatedAt) || 0 : 0;
    editor.value = contentStr;
    editor.placeholder = activeSec
      ? "Write drafts, file paths, checklists (- [ ] step), or ```code``` blocks for " + activeSec.name + "..."
      : "Write section drafts, module paths, architecture notes, checklists (- [ ] step), or ```code``` blocks freely here...";

    state.editorCtx = {
      projId: proj.id,
      noteId: note ? note.id : null,
      loadedContent: contentStr,
      loadedUpdatedAt: noteTs,
      baselineContent: contentStr,
      baselineUpdatedAt: noteTs,
      dirty: false
    };

    renderDraftPreview();
  }

  function renderBoard() {
    var proj = getActiveProject();
    if (!proj) return;
    var activeSec = getActiveSectionObj(proj);
    var showSecBadges = !activeSec;
    var items = Core.getLiveItems(proj, activeSec ? activeSec.id : "all");
    var q = state.boardFilter.trim().toLowerCase();
    var todayYmd = Core.localDateYmd();

    var grouped = { idea: [], todo: [], test: [], done: [] };
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var secName = getSectionName(proj, it.sectionId);
      if (q) {
        var hay = (it.title + "\n" + it.notes + "\n" + secName).toLowerCase();
        if (hay.indexOf(q) === -1) continue;
      }
      if (!grouped[it.bucket]) grouped.idea.push(it);
      else grouped[it.bucket].push(it);
    }

    Core.BUCKET_ORDER.forEach(function (bKey, idx) {
      var col = byId("col-" + bKey);
      var cnt = byId("cnt-" + bKey);
      var arr = grouped[bKey] || [];
      if (cnt) cnt.textContent = String(arr.length);
      if (!col) return;

      if (arr.length === 0) {
        col.innerHTML = '<div class="empty-hint">No items (drop here)</div>';
        return;
      }

      var prevBucket = idx > 0 ? Core.BUCKET_ORDER[idx - 1] : null;
      var nextBucket = idx < Core.BUCKET_ORDER.length - 1 ? Core.BUCKET_ORDER[idx + 1] : null;

      var html = "";
      for (var j = 0; j < arr.length; j++) {
        var item = arr[j];
        var classes = ["item-card"];
        if (bKey === "done") classes.push("is-done");
        if (item.pinned) classes.push("is-pinned");
        if (state.highlightItemId && state.highlightItemId === item.id) {
          classes.push("pulse-highlight");
        }

        html +=
          '<div class="' +
          classes.join(" ") +
          '" data-card-item-id="' +
          escHtml(item.id) +
          '" data-card-bucket="' +
          bKey +
          '">';

        var badgesHtml = "";
        if (showSecBadges) {
          var badgeLbl = getSectionName(proj, item.sectionId);
          badgesHtml +=
            '<button type="button" class="item-sec-badge" dir="auto" title="Jump to section: ' +
            escHtml(badgeLbl) +
            '" data-action="select-section" data-sec-id="' +
            escHtml(item.sectionId) +
            '">' +
            escHtml(badgeLbl) +
            "</button>";
        }
        if (item.pinned) {
          badgesHtml += '<span class="meta-badge pin-badge">PIN</span>';
        }
        if (item.priority && Core.PRIORITY_LABELS[item.priority]) {
          badgesHtml +=
            '<span class="meta-badge prio-' +
            escHtml(item.priority) +
            '">' +
            escHtml(Core.PRIORITY_LABELS[item.priority]) +
            "</span>";
        }
        if (item.dueDate) {
          var isOverdue = bKey !== "done" && item.dueDate < todayYmd;
          badgesHtml +=
            '<span class="meta-badge' +
            (isOverdue ? " due-overdue" : "") +
            '">Due ' +
            escHtml(item.dueDate) +
            "</span>";
        }

        var canMoveUp = j > 0 && Boolean(arr[j - 1].pinned) === Boolean(item.pinned);
        var canMoveDown = j + 1 < arr.length && Boolean(arr[j + 1].pinned) === Boolean(item.pinned);
        var orderToolsHtml = '<div class="card-order-tools">';
        if (canMoveUp) {
          orderToolsHtml +=
            '<button type="button" class="btn btn-xs" title="Move up in column" data-action="reorder-item" data-item-id="' +
            escHtml(item.id) +
            '" data-dir="-1">&uarr;</button>';
        }
        if (canMoveDown) {
          orderToolsHtml +=
            '<button type="button" class="btn btn-xs" title="Move down in column" data-action="reorder-item" data-item-id="' +
            escHtml(item.id) +
            '" data-dir="1">&darr;</button>';
        }
        orderToolsHtml +=
          '<span class="card-drag-grip" draggable="true" title="Drag handle to move or reorder card">::</span></div>';
        html += '<div class="card-top-bar"><div class="card-badges">' + badgesHtml + "</div>" + orderToolsHtml + "</div>";

        html += '<div class="item-title" dir="auto">' + escHtml(item.title) + "</div>";
        if (item.notes) {
          html += '<div class="item-notes" dir="auto">' + escHtml(item.notes) + "</div>";
        }
        html += '<div class="item-foot">';
        html += '<div class="move-group">';
        if (prevBucket) {
          html +=
            '<button type="button" class="btn btn-sm" title="Move back to ' +
            escHtml(Core.BUCKET_LABELS[prevBucket]) +
            '" data-action="move-item" data-item-id="' +
            escHtml(item.id) +
            '" data-bucket="' +
            prevBucket +
            '">&larr;</button>';
        }
        if (nextBucket) {
          var advLabel = SHORT_ADVANCE_LABELS[nextBucket] || Core.BUCKET_LABELS[nextBucket];
          html +=
            '<button type="button" class="btn btn-sm btn-accent" title="Advance to ' +
            escHtml(Core.BUCKET_LABELS[nextBucket]) +
            '" data-action="move-item" data-item-id="' +
            escHtml(item.id) +
            '" data-bucket="' +
            nextBucket +
            '">' +
            escHtml(advLabel) +
            "</button>";
        }
        html += "</div>";
        html += '<div class="move-group">';
        html +=
          '<button type="button" class="btn btn-sm" title="Pin / Unpin" data-action="toggle-pin-item" data-item-id="' +
          escHtml(item.id) +
          '">' +
          (item.pinned ? "\u2605" : "\u2606") +
          "</button>";
        html +=
          '<button type="button" class="btn btn-sm" data-action="edit-item" data-item-id="' +
          escHtml(item.id) +
          '">Edit</button>';
        html +=
          '<button type="button" class="btn btn-sm btn-danger" title="Delete" data-action="delete-item" data-item-id="' +
          escHtml(item.id) +
          '">&times;</button>';
        html += "</div></div></div>";
      }
      col.innerHTML = html;
    });
  }

  function renderGlobalSearch() {
    var box = byId("global-search-box");
    if (!box) return;
    var q = state.globalQuery.trim().toLowerCase();
    if (!q) {
      box.style.display = "none";
      box.innerHTML = "";
      return;
    }

    var hits = [];
    var projects = getLiveProjects();
    for (var i = 0; i < projects.length; i++) {
      var p = projects[i];
      if ((p.name + " " + p.subtitle).toLowerCase().indexOf(q) >= 0) {
        hits.push({
          projId: p.id,
          secId: "all",
          label: p.name,
          sub: "Project Page" + (p.subtitle ? " \u2022 " + p.subtitle : "")
        });
      }
      var secs = Core.getLiveSections(p);
      for (var s = 0; s < secs.length; s++) {
        if (secs[s].name.toLowerCase().indexOf(q) >= 0) {
          hits.push({
            projId: p.id,
            secId: secs[s].id,
            label: p.name + " / Section: " + secs[s].name,
            sub: "Jump to section workspace"
          });
        }
      }
      var notes = Core.getLiveNotes(p, "all");
      for (var n = 0; n < notes.length; n++) {
        var note = notes[n];
        var pos = (note.title + "\n" + note.content).toLowerCase().indexOf(q);
        if (pos >= 0) {
          var snippet = note.content.replace(/\s+/g, " ").slice(Math.max(0, pos - 24), pos + 70);
          var nSecName = getSectionName(p, note.sectionId);
          hits.push({
            projId: p.id,
            secId: note.sectionId || "all",
            noteId: note.id,
            label: p.name + " / [" + nSecName + "] Note: " + note.title,
            sub: snippet || "(Draft match)"
          });
        }
      }
      var items = Core.getLiveItems(p, "all");
      for (var k = 0; k < items.length; k++) {
        var it = items[k];
        var iSecName = getSectionName(p, it.sectionId);
        if ((it.title + "\n" + it.notes + "\n" + iSecName).toLowerCase().indexOf(q) >= 0) {
          hits.push({
            projId: p.id,
            secId: it.sectionId || "all",
            itemId: it.id,
            label: p.name + " / [" + iSecName + " \u2022 " + Core.BUCKET_LABELS[it.bucket] + "] " + it.title,
            sub: it.notes || ""
          });
        }
      }
    }

    box.style.display = "flex";
    if (hits.length === 0) {
      box.innerHTML = '<div class="muted-hint">No matches across your vault.</div>';
      return;
    }

    var html = '<div class="search-head">Search Results (' + hits.length + ")</div>";
    var maxHits = Math.min(hits.length, 18);
    for (var h = 0; h < maxHits; h++) {
      var hit = hits[h];
      html +=
        '<div class="search-hit" dir="auto" data-action="jump-hit" data-proj-id="' +
        escHtml(hit.projId) +
        '" data-sec-id="' +
        escHtml(hit.secId || "all") +
        '" data-note-id="' +
        escHtml(hit.noteId || "") +
        '" data-item-id="' +
        escHtml(hit.itemId || "") +
        '">' +
        '<div class="search-hit-title">' +
        escHtml(hit.label) +
        "</div>" +
        (hit.sub ? '<div class="search-hit-sub">' + escHtml(hit.sub) + "</div>" : "") +
        "</div>";
    }
    box.innerHTML = html;
  }

  function renderTrashModal() {
    var wrap = byId("trash-list");
    var emptyBtn = byId("btn-empty-trash");
    if (!wrap || !state.vault) return;
    var entries = Core.getTrashEntries(state.vault);
    if (emptyBtn) {
      emptyBtn.style.display = entries.length > 0 ? "inline-flex" : "none";
    }
    if (entries.length === 0) {
      wrap.innerHTML = '<div class="empty-hint">Trash is empty.</div>';
      return;
    }
    var html = "";
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      html +=
        '<div class="list-row" dir="auto">' +
        '<div class="list-row-main">' +
        '<div class="list-row-title">[' +
        escHtml(e.kind.toUpperCase()) +
        "] " +
        escHtml(e.title) +
        "</div>" +
        '<div class="list-row-sub">' +
        escHtml(e.location) +
        " \u2022 Deleted " +
        escHtml(formatDateTime(e.deletedAt)) +
        "</div></div>" +
        '<div class="flex-row">' +
        '<button type="button" class="btn btn-sm btn-accent" data-action="restore-trash-entry" data-kind="' +
        escHtml(e.kind) +
        '" data-proj-id="' +
        escHtml(e.projId) +
        '" data-entity-id="' +
        escHtml(e.id) +
        '">Restore</button>' +
        '<button type="button" class="btn btn-sm btn-danger" data-action="purge-trash-entry" data-kind="' +
        escHtml(e.kind) +
        '" data-proj-id="' +
        escHtml(e.projId) +
        '" data-entity-id="' +
        escHtml(e.id) +
        '">Delete Forever</button></div></div>';
    }
    wrap.innerHTML = html;
  }

  function renderNoteHistoryModal() {
    var proj = getActiveProject();
    var note = proj ? getActiveNote(proj) : null;
    var titleEl = byId("history-note-title");
    var listEl = byId("history-list");
    var diffEl = byId("history-diff-view");
    var restoreBtn = byId("btn-restore-version");
    if (!listEl || !diffEl) return;

    if (!note || !Array.isArray(note.history) || note.history.length === 0) {
      if (titleEl) titleEl.textContent = note ? "History: " + note.title : "Note History";
      listEl.innerHTML = '<div class="empty-hint">No previous versions saved for this note yet.</div>';
      diffEl.innerHTML = '<span class="diff-same">Edit this note to automatically record up to 10 snapshots.</span>';
      if (restoreBtn) restoreBtn.style.display = "none";
      return;
    }

    if (titleEl) titleEl.textContent = "History: " + note.title;
    if (restoreBtn) restoreBtn.style.display = "inline-flex";

    var hist = note.history;
    if (state.selectedHistoryIdx < 0 || state.selectedHistoryIdx >= hist.length) {
      state.selectedHistoryIdx = hist.length - 1;
    }

    var html = "";
    for (var i = hist.length - 1; i >= 0; i--) {
      var h = hist[i];
      var isSel = i === state.selectedHistoryIdx;
      html +=
        '<div class="list-row' +
        (isSel ? " is-selected" : "") +
        '">' +
        '<div class="list-row-main">' +
        '<div class="list-row-title">Snapshot #' +
        (i + 1) +
        " \u2022 " +
        escHtml(formatDateTime(h.ts)) +
        "</div>" +
        '<div class="list-row-sub">' +
        h.content.length +
        " chars</div></div>" +
        '<button type="button" class="btn btn-sm' +
        (isSel ? " btn-accent" : "") +
        '" data-action="select-history-version" data-hist-idx="' +
        i +
        '">Compare</button></div>';
    }
    listEl.innerHTML = html;

    var chosen = hist[state.selectedHistoryIdx];
    var diffRows = Core.diffLines(chosen.content, note.content);
    var dHtml = "";
    for (var d = 0; d < diffRows.length; d++) {
      var row = diffRows[d];
      if (row.type === "add") {
        dHtml += '<span class="diff-add">+ ' + escHtml(row.line) + "</span>";
      } else if (row.type === "del") {
        dHtml += '<span class="diff-del">- ' + escHtml(row.line) + "</span>";
      } else {
        dHtml += '<span class="diff-same">  ' + escHtml(row.line) + "</span>";
      }
    }
    diffEl.innerHTML = dHtml;
  }

  function renderImportPreviewModal() {
    var sumEl = byId("import-summary-box");
    var listEl = byId("import-entries-list");
    if (!sumEl || !listEl || !state.pendingImportPreview) return;

    var pv = state.pendingImportPreview;
    var s = pv.summary;
    var delTotal = (s.deletedProjects || 0) + (s.deletedSections || 0) + (s.deletedNotes || 0) + (s.deletedItems || 0);
    var secTotal = (s.newSections || 0) + (s.updatedSections || 0);
    var olderHint =
      !state.importIncludeOlder && (s.olderDiffSkipped || 0) > 0
        ? " [" + s.olderDiffSkipped + " older backup version(s) hidden \u2014 tick Include older backup versions to recover]"
        : "";
    sumEl.textContent =
      "Found " +
      pv.entries.length +
      " actionable entries (" +
      s.newProjects +
      " new projects, " +
      secTotal +
      " section changes, " +
      s.newNotes +
      " new notes, " +
      s.updatedNotes +
      " updated notes, " +
      s.newItems +
      " new tasks, " +
      s.updatedItems +
      " updated tasks, " +
      delTotal +
      " deletions; " +
      s.unchangedSkipped +
      " skipped)." +
      olderHint;

    if (pv.entries.length === 0) {
      listEl.innerHTML =
        '<div class="empty-hint">Everything in this file is already up to date in your vault.</div>';
      return;
    }

    var html = "";
    for (var i = 0; i < pv.entries.length; i++) {
      var e = pv.entries[i];
      var checked = Boolean(state.pendingImportSelections[e.key]);
      html +=
        '<label class="list-row is-clickable" dir="auto">' +
        '<div class="import-row-left">' +
        '<input type="checkbox" class="import-chk" data-import-key="' +
        escHtml(e.key) +
        '"' +
        (checked ? " checked" : "") +
        " />" +
        '<div class="list-row-main">' +
        '<div class="list-row-title">' +
        escHtml(e.title) +
        "</div>" +
        '<div class="list-row-sub">' +
        escHtml(e.detail) +
        "</div></div></div>" +
        '<span class="meta-badge">' +
        escHtml(e.status.toUpperCase()) +
        "</span></label>";
    }
    listEl.innerHTML = html;
  }

  function renderAll() {
    var badge = byId("brand-ver-badge");
    if (badge) badge.textContent = "v" + Core.PV_APP_VERSION;
    renderAuthUi();
    renderSidebar();
    renderProjectHeader();
    renderSectionBar();
    renderNoteTabs();
    renderDraftEditor();
    renderQuickSectionSelect();
    renderBoard();
    renderGlobalSearch();
    renderTrashBadge();
  }

  // ---------------- Modals & Dirty Text Protection (#19 + Mobile Sidebar Auto-Close) ----------------
  function computeModalFormSnapshot(modalId) {
    if (
      modalId !== "project-modal" &&
      modalId !== "section-modal" &&
      modalId !== "item-modal" &&
      modalId !== "note-modal"
    ) {
      return "";
    }
    var m = byId(modalId);
    if (!m) return "";
    var fields = m.querySelectorAll('input:not([type="hidden"]), textarea, select');
    var vals = [];
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      vals.push(f.type === "checkbox" ? String(f.checked) : String(f.value || ""));
    }
    return vals.join("\x1F");
  }

  function isOpenModalDirty() {
    if (!state.openModalId || !state.modalInitialSnapshot) return false;
    var cur = computeModalFormSnapshot(state.openModalId);
    return cur !== "" && cur !== state.modalInitialSnapshot;
  }

  function openModal(id, forceCloseExisting) {
    var side = byId("sidebar");
    if (side) side.classList.remove("open");
    if (!closeAllModals(Boolean(forceCloseExisting))) return;
    var m = byId(id);
    if (!m) return;
    m.classList.add("open");
    state.openModalId = id;
    state.modalInitialSnapshot = "";
    setTimeout(function () {
      if (state.openModalId === id) {
        state.modalInitialSnapshot = computeModalFormSnapshot(id);
      }
    }, 0);
  }

  function closeAllModals(force) {
    if (!force && state.openModalId === "account-confirm-modal" && state.pendingAuthSession) {
      return false;
    }
    if (!force && isOpenModalDirty()) {
      if (!window.confirm("Discard unsaved text in this window?")) {
        return false;
      }
    }
    var list = document.querySelectorAll(".modal-backdrop.open");
    for (var i = 0; i < list.length; i++) {
      list[i].classList.remove("open");
    }
    state.openModalId = "";
    state.modalInitialSnapshot = "";
    return true;
  }

  // ---------------- Section Reordering (#21) ----------------
  function moveActiveSectionBy(proj, delta) {
    var editId = byId("sec-edit-id").value || state.activeSectionId;
    var secs = Core.getLiveSections(proj);
    var prevOrders = {};
    var idx = -1;

    for (var i = 0; i < secs.length; i++) {
      prevOrders[secs[i].id] = secs[i].order;
      secs[i].order = (i + 1) * 10;
      if (secs[i].id === editId) idx = i;
    }
    var targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= secs.length) return;

    var tmpOrd = secs[idx].order;
    secs[idx].order = secs[targetIdx].order;
    secs[targetIdx].order = tmpOrd;

    var ts = Core.nextStamp(proj.updatedAt);
    for (var j = 0; j < secs.length; j++) {
      var sObj = secs[j];
      if (sObj.order !== prevOrders[sObj.id] || j === idx || j === targetIdx) {
        ts = Core.nextStamp(Math.max(ts, sObj.updatedAt || 0));
        sObj.updatedAt = ts;
      }
    }
    proj.updatedAt = ts;

    renderSectionBar();
    renderQuickSectionSelect();
    renderNoteTabs();
    schedulePersistAndSync(false);
  }

  // ---------------- Import Preview Workflow (#15, Idea r3) ----------------
  function openSelectiveImportFlow(parsedRaw, includeOlderFlag) {
    var showOlder = Boolean(includeOlderFlag);
    var preview = Core.buildImportPreview(state.vault, parsedRaw, nowMs(), { includeOlder: showOlder });
    if (!preview.ok) {
      showToast(preview.error);
      return;
    }
    state.importIncludeOlder = showOlder;
    var olderChk = byId("import-show-older-chk");
    if (olderChk) olderChk.checked = showOlder;
    state.pendingImportRaw = parsedRaw;
    state.pendingImportPreview = preview;
    state.pendingImportSelections = {};
    for (var i = 0; i < preview.entries.length; i++) {
      var entry = preview.entries[i];
      state.pendingImportSelections[entry.key] = entry.status !== "older";
    }
    renderImportPreviewModal();
    if (state.openModalId !== "import-preview-modal") {
      openModal("import-preview-modal", true);
    }
  }

  // ---------------- Action Router ----------------
  function handleAction(action, btn) {
    if (!Core.isActionAllowedWhenLocked(state.isAppLocked, action)) {
      return;
    }
    var proj = getActiveProject();

    if (action === "unlock-pin") {
      unlockAppWithPin();
      return;
    }
    if (action === "unlock-biometric") {
      unlockAppWithBiometric();
      return;
    }

    if (action === "close-modals") {
      closeAllModals(false);
      return;
    }
    if (action === "open-sidebar") {
      byId("sidebar").classList.add("open");
      return;
    }
    if (action === "close-sidebar") {
      byId("sidebar").classList.remove("open");
      return;
    }
    if (action === "select-project") {
      flushPendingNoteHistory();
      state.activeProjectId = btn.getAttribute("data-proj-id");
      state.activeSectionId = "all";
      state.activeNoteId = null;
      state.lastQuickSectionId = "";
      state.highlightItemId = "";
      state.boardFilter = "";
      var bfInp = byId("board-filter-inp");
      if (bfInp) bfInp.value = "";
      byId("sidebar").classList.remove("open");
      renderAll();
      return;
    }
    if (action === "select-section") {
      flushPendingNoteHistory();
      var nextSec = btn.getAttribute("data-sec-id") || "all";
      state.activeSectionId = nextSec;
      state.activeNoteId = null;
      if (nextSec !== "all") {
        state.lastQuickSectionId = nextSec;
      }
      renderSectionBar();
      renderNoteTabs();
      renderDraftEditor();
      renderQuickSectionSelect();
      renderBoard();
      return;
    }
    if (action === "set-view") {
      state.viewMode = btn.getAttribute("data-view") || "split";
      renderProjectHeader();
      return;
    }

    if (action === "toggle-note-preview") {
      state.notePreviewMode = !state.notePreviewMode;
      renderDraftPreview();
      return;
    }
    if (action === "copy-md-code") {
      var cIdx = Number(btn.getAttribute("data-code-idx"));
      var rawCode = state.renderedCodeBlocks[cIdx] || "";
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(rawCode).then(function () {
          showToast("Copied code block");
        });
      } else {
        var ta = document.createElement("textarea");
        ta.value = rawCode;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        showToast("Copied code block");
      }
      return;
    }

    if (action === "open-note-history" && proj) {
      flushPendingNoteHistory();
      var hNote = getActiveNote(proj);
      state.selectedHistoryIdx =
        hNote && Array.isArray(hNote.history) ? hNote.history.length - 1 : 0;
      renderNoteHistoryModal();
      openModal("history-modal");
      return;
    }
    if (action === "select-history-version") {
      state.selectedHistoryIdx = Number(btn.getAttribute("data-hist-idx")) || 0;
      renderNoteHistoryModal();
      return;
    }
    if (action === "restore-note-version" && proj) {
      var targetNote = getActiveNote(proj);
      if (!targetNote || !Array.isArray(targetNote.history) || !targetNote.history[state.selectedHistoryIdx]) {
        return;
      }
      var snap = targetNote.history[state.selectedHistoryIdx];
      var rStamp = Core.nextStamp(Math.max(proj.updatedAt || 0, targetNote.updatedAt || 0));
      Core.pushNoteHistory(targetNote, targetNote.title, targetNote.content, targetNote.updatedAt);
      targetNote.content = snap.content;
      targetNote.updatedAt = rStamp;
      proj.updatedAt = rStamp;
      closeAllModals(true);
      renderDraftEditor();
      schedulePersistAndSync(false);
      showToast("Restored selected note version");
      return;
    }

    if (action === "open-trash") {
      renderTrashModal();
      openModal("trash-modal");
      return;
    }
    if (action === "restore-trash-entry") {
      var desc = {
        kind: btn.getAttribute("data-kind"),
        projId: btn.getAttribute("data-proj-id"),
        id: btn.getAttribute("data-entity-id")
      };
      if (Core.restoreTrashEntry(state.vault, desc)) {
        renderTrashModal();
        renderAll();
        schedulePersistAndSync(false);
        showToast("Restored from Trash");
      }
      return;
    }
    if (action === "purge-trash-entry") {
      if (!window.confirm("Permanently delete this item? Its text and history will be wiped and cannot be restored.")) {
        return;
      }
      var pDesc = {
        kind: btn.getAttribute("data-kind"),
        projId: btn.getAttribute("data-proj-id"),
        id: btn.getAttribute("data-entity-id")
      };
      if (Core.purgeTrashEntry(state.vault, pDesc, nowMs())) {
        if (state.lastDeleted && state.lastDeleted.id === pDesc.id) state.lastDeleted = null;
        renderTrashModal();
        renderTrashBadge();
        schedulePersistAndSync(false);
        showToast("Permanently deleted from Trash");
      }
      return;
    }
    if (action === "empty-trash") {
      if (!window.confirm("Empty Trash forever? All deleted projects, notes, and tasks will be permanently wiped.")) {
        return;
      }
      var purgedCnt = Core.emptyTrash(state.vault, nowMs());
      state.lastDeleted = null;
      renderTrashModal();
      renderTrashBadge();
      schedulePersistAndSync(false);
      showToast("Emptied Trash (" + purgedCnt + " item(s) permanently wiped)");
      return;
    }
    if (action === "undo-last-delete") {
      if (state.lastDeleted && Core.restoreTrashEntry(state.vault, state.lastDeleted)) {
        state.lastDeleted = null;
        var toastEl = byId("toast");
        if (toastEl) toastEl.style.display = "none";
        renderAll();
        schedulePersistAndSync(false);
        showToast("Restored task");
      }
      return;
    }

    if (action === "new-project") {
      byId("proj-modal-title").textContent = "New Project Page";
      byId("proj-edit-id").value = "";
      byId("proj-name-inp").value = "";
      byId("proj-sub-inp").value = "";
      openModal("project-modal");
      byId("proj-name-inp").focus();
      return;
    }
    if (action === "edit-project" && proj) {
      byId("proj-modal-title").textContent = "Edit Project Page";
      byId("proj-edit-id").value = proj.id;
      byId("proj-name-inp").value = proj.name;
      byId("proj-sub-inp").value = proj.subtitle || "";
      openModal("project-modal");
      byId("proj-name-inp").focus();
      return;
    }
    if (action === "save-project") {
      var nameVal = byId("proj-name-inp").value.trim();
      var subVal = byId("proj-sub-inp").value.trim();
      if (!nameVal) {
        showToast("Enter a project name");
        return;
      }
      var editId = byId("proj-edit-id").value;
      if (editId && state.vault.projects[editId]) {
        var target = state.vault.projects[editId];
        target.name = nameVal;
        target.subtitle = subVal;
        target.isStarter = false;
        target.updatedAt = Core.nextStamp(target.updatedAt);
      } else {
        var created = Core.createStarterProject(nameVal, subVal, { isAutoStarter: false });
        state.vault.projects[created.id] = created;
        state.activeProjectId = created.id;
        state.activeSectionId = "all";
        state.activeNoteId = null;
      }
      closeAllModals(true);
      renderAll();
      schedulePersistAndSync(false);
      return;
    }
    if (action === "delete-project" && proj) {
      if (!window.confirm('Move project page "' + proj.name + '" to 30-day Trash?')) return;
      var ts = Core.nextStamp(proj.updatedAt);
      proj.deletedAt = ts;
      proj.updatedAt = ts;
      if (getLiveProjects().length === 0) {
        var fresh = Core.createStarterProject("My First Project", "", { isAutoStarter: true });
        state.vault.projects[fresh.id] = fresh;
      }
      state.activeProjectId = getLiveProjects()[0].id;
      state.activeSectionId = "all";
      state.activeNoteId = null;
      renderAll();
      schedulePersistAndSync(false);
      return;
    }

    if (action === "new-section" && proj) {
      byId("sec-modal-title").textContent = "New Section / Tab";
      byId("sec-edit-id").value = "";
      byId("sec-name-inp").value = "";
      byId("sec-manage-row").style.display = "none";
      openModal("section-modal");
      byId("sec-name-inp").focus();
      return;
    }
    if (action === "edit-section" && proj) {
      var curSec = getActiveSectionObj(proj);
      if (!curSec) {
        showToast("Select a section tab first");
        return;
      }
      var liveSecs = Core.getLiveSections(proj);
      byId("sec-modal-title").textContent = "Edit Section";
      byId("sec-edit-id").value = curSec.id;
      byId("sec-name-inp").value = curSec.name;
      byId("sec-manage-row").style.display = "flex";
      var delSecBtn = byId("btn-delete-section");
      if (delSecBtn) {
        delSecBtn.style.display = liveSecs.length > 1 ? "inline-flex" : "none";
      }
      openModal("section-modal");
      byId("sec-name-inp").focus();
      return;
    }
    if (action === "save-section" && proj) {
      var sName = byId("sec-name-inp").value.trim();
      if (!sName) {
        showToast("Enter a section name");
        return;
      }
      var secEditId = byId("sec-edit-id").value;
      var sTs = Core.nextStamp(proj.updatedAt);
      if (!proj.sections) proj.sections = {};

      if (secEditId && proj.sections[secEditId]) {
        var exSec = proj.sections[secEditId];
        sTs = Core.nextStamp(Math.max(proj.updatedAt || 0, exSec.updatedAt || 0));
        exSec.name = sName;
        exSec.updatedAt = sTs;
      } else {
        var curSecs = Core.getLiveSections(proj);
        var maxOrd = 0;
        for (var oi = 0; oi < curSecs.length; oi++) {
          if ((curSecs[oi].order || 0) > maxOrd) maxOrd = curSecs[oi].order;
        }
        var newSecId = Core.uid("sec");
        proj.sections[newSecId] = {
          id: newSecId,
          name: sName,
          order: maxOrd + 10,
          createdAt: sTs,
          updatedAt: sTs,
          deletedAt: 0
        };
        var starterNid = Core.uid("note");
        proj.notes[starterNid] = {
          id: starterNid,
          title: sName + " Notes",
          content: "",
          sectionId: newSecId,
          sectionManual: true,
          history: [],
          createdAt: sTs + 1,
          updatedAt: sTs + 1,
          deletedAt: 0
        };
        state.activeSectionId = newSecId;
        state.lastQuickSectionId = newSecId;
        state.activeNoteId = starterNid;
        sTs = sTs + 1;
      }
      proj.isStarter = false;
      proj.updatedAt = sTs;
      closeAllModals(true);
      renderAll();
      schedulePersistAndSync(false);
      return;
    }
    if (action === "move-section-left" && proj) {
      moveActiveSectionBy(proj, -1);
      return;
    }
    if (action === "move-section-right" && proj) {
      moveActiveSectionBy(proj, 1);
      return;
    }
    if (action === "delete-section" && proj) {
      var delSecId = byId("sec-edit-id").value || state.activeSectionId;
      var secObj = proj.sections && proj.sections[delSecId];
      var remSecs = Core.getLiveSections(proj).filter(function (s) {
        return s.id !== delSecId;
      });
      if (!secObj || remSecs.length === 0) {
        showToast("A project must keep at least one section");
        return;
      }
      var fallbackSec = remSecs[0];
      if (
        !window.confirm(
          'Delete section "' +
            secObj.name +
            '"? Any notes and items in it will move safely to "' +
            fallbackSec.name +
            '".'
        )
      ) {
        return;
      }
      var dSecTs = Core.nextStamp(Math.max(proj.updatedAt || 0, secObj.updatedAt || 0));
      secObj.deletedAt = dSecTs;
      secObj.updatedAt = dSecTs;

      Object.keys(proj.notes || {}).forEach(function (nid) {
        var n = proj.notes[nid];
        if (n && !n.deletedAt && n.sectionId === delSecId) {
          dSecTs = Core.nextStamp(dSecTs);
          n.sectionId = fallbackSec.id;
          n.sectionManual = true;
          n.updatedAt = dSecTs;
        }
      });
      Object.keys(proj.items || {}).forEach(function (iid) {
        var it = proj.items[iid];
        if (it && !it.deletedAt && it.sectionId === delSecId) {
          dSecTs = Core.nextStamp(dSecTs);
          it.sectionId = fallbackSec.id;
          it.sectionManual = true;
          it.updatedAt = dSecTs;
        }
      });

      proj.updatedAt = dSecTs;
      state.activeSectionId = "all";
      state.activeNoteId = null;
      closeAllModals(true);
      renderAll();
      schedulePersistAndSync(false);
      return;
    }

    if (action === "select-note" && proj) {
      flushPendingNoteHistory();
      state.activeNoteId = btn.getAttribute("data-note-id");
      renderNoteTabs();
      renderDraftEditor();
      return;
    }
    if (action === "new-note" && proj) {
      byId("note-modal-title").textContent = "New Draft Note Tab";
      byId("note-modal-mode").value = "new";
      byId("note-title-inp").value = "";
      populateSectionSelect(byId("note-section-sel"), proj, getDefaultTargetSectionId(proj));
      openModal("note-modal");
      byId("note-title-inp").focus();
      return;
    }
    if (action === "rename-note" && proj) {
      var curNote = getActiveNote(proj);
      if (!curNote) {
        showToast("No active note in this section yet");
        return;
      }
      byId("note-modal-title").textContent = "Edit / Move Note Tab";
      byId("note-modal-mode").value = "rename";
      byId("note-title-inp").value = curNote.title;
      populateSectionSelect(byId("note-section-sel"), proj, curNote.sectionId);
      openModal("note-modal");
      byId("note-title-inp").focus();
      return;
    }
    if (action === "save-note-tab" && proj) {
      var nTitle = byId("note-title-inp").value.trim();
      if (!nTitle) {
        showToast("Enter a note title");
        return;
      }
      var chosenNoteSec = byId("note-section-sel").value || getDefaultTargetSectionId(proj);
      var mode = byId("note-modal-mode").value;
      var tNow = Core.nextStamp(proj.updatedAt);

      if (mode === "rename") {
        var activeN = getActiveNote(proj);
        if (activeN) {
          tNow = Core.nextStamp(Math.max(proj.updatedAt || 0, activeN.updatedAt || 0));
          activeN.title = nTitle;
          activeN.sectionId = chosenNoteSec;
          activeN.sectionManual = true;
          activeN.updatedAt = tNow;
          if (state.activeSectionId !== "all" && state.activeSectionId !== chosenNoteSec) {
            state.activeSectionId = chosenNoteSec;
          }
        }
      } else {
        var nid = Core.uid("note");
        proj.notes[nid] = {
          id: nid,
          title: nTitle,
          content: "",
          sectionId: chosenNoteSec,
          sectionManual: true,
          history: [],
          createdAt: tNow,
          updatedAt: tNow,
          deletedAt: 0
        };
        state.activeNoteId = nid;
        if (state.activeSectionId !== "all" && state.activeSectionId !== chosenNoteSec) {
          state.activeSectionId = chosenNoteSec;
        }
      }
      proj.isStarter = false;
      proj.updatedAt = tNow;
      closeAllModals(true);
      renderProjectHeader();
      renderSectionBar();
      renderNoteTabs();
      renderDraftEditor();
      renderQuickSectionSelect();
      renderBoard();
      schedulePersistAndSync(false);
      return;
    }
    if (action === "delete-note" && proj) {
      var allNotesList = Core.getLiveNotes(proj, "all");
      if (allNotesList.length <= 1) return;
      var noteToDel = getActiveNote(proj);
      if (!noteToDel) return;
      if (!window.confirm('Move note tab "' + noteToDel.title + '" to 30-day Trash?')) return;
      var dTs = Core.nextStamp(Math.max(proj.updatedAt || 0, noteToDel.updatedAt || 0));
      noteToDel.deletedAt = dTs;
      noteToDel.updatedAt = dTs;
      proj.updatedAt = dTs;
      state.activeNoteId = null;
      renderProjectHeader();
      renderNoteTabs();
      renderDraftEditor();
      renderTrashBadge();
      schedulePersistAndSync(false);
      return;
    }

    if (action === "quick-add-item" && proj) {
      var qInp = byId("quick-item-inp");
      var title = qInp.value.trim();
      if (!title) return;
      var qSecSel = byId("quick-section-sel");
      var itemSecId = (qSecSel && qSecSel.value) || getDefaultTargetSectionId(proj);
      state.lastQuickSectionId = itemSecId;
      var bucket = byId("quick-bucket-sel").value || "idea";
      var itId = Core.uid("item");
      var now = Core.nextStamp(proj.updatedAt);
      proj.items[itId] = {
        id: itId,
        title: title,
        bucket: bucket,
        notes: "",
        sectionId: itemSecId,
        sectionManual: true,
        priority: "",
        pinned: false,
        dueDate: "",
        order: null,
        createdAt: now,
        updatedAt: now,
        deletedAt: 0
      };
      proj.isStarter = false;
      proj.updatedAt = now;
      qInp.value = "";
      renderSidebar();
      renderProjectHeader();
      renderSectionBar();
      renderBoard();
      schedulePersistAndSync(false);
      return;
    }
    if (action === "open-item-modal" && proj) {
      var defSec =
        (byId("quick-section-sel") && byId("quick-section-sel").value) ||
        getDefaultTargetSectionId(proj);
      byId("item-modal-title").textContent = "Add Project Item";
      byId("item-edit-id").value = "";
      byId("item-title-inp").value = byId("quick-item-inp").value.trim();
      populateSectionSelect(byId("item-section-sel"), proj, defSec);
      byId("item-bucket-sel").value = byId("quick-bucket-sel").value || "idea";
      byId("item-priority-sel").value = "";
      byId("item-due-inp").value = "";
      byId("item-pin-chk").checked = false;
      byId("item-notes-inp").value = "";
      openModal("item-modal");
      byId("item-title-inp").focus();
      return;
    }
    if (action === "edit-item" && proj) {
      var iid = btn.getAttribute("data-item-id");
      var item = proj.items[iid];
      if (!item) return;
      byId("item-modal-title").textContent = "Edit Project Item";
      byId("item-edit-id").value = item.id;
      byId("item-title-inp").value = item.title;
      populateSectionSelect(byId("item-section-sel"), proj, item.sectionId);
      byId("item-bucket-sel").value = item.bucket;
      byId("item-priority-sel").value = item.priority || "";
      byId("item-due-inp").value = item.dueDate || "";
      byId("item-pin-chk").checked = Boolean(item.pinned);
      byId("item-notes-inp").value = item.notes || "";
      openModal("item-modal");
      byId("item-title-inp").focus();
      return;
    }
    if (action === "save-item" && proj) {
      var itTitle = byId("item-title-inp").value.trim();
      if (!itTitle) {
        showToast("Enter an item title");
        return;
      }
      var itSec = byId("item-section-sel").value || getDefaultTargetSectionId(proj);
      var itBucket = byId("item-bucket-sel").value || "idea";
      var itPrio = byId("item-priority-sel").value || "";
      var itDue = byId("item-due-inp").value || "";
      var itPin = Boolean(byId("item-pin-chk").checked);
      var itNotes = byId("item-notes-inp").value.trim();
      var existingId = byId("item-edit-id").value;
      var stampNow = Core.nextStamp(proj.updatedAt);

      if (existingId && proj.items[existingId]) {
        var ex = proj.items[existingId];
        stampNow = Core.nextStamp(Math.max(proj.updatedAt || 0, ex.updatedAt || 0));
        ex.title = itTitle;
        ex.sectionId = itSec;
        ex.sectionManual = true;
        ex.bucket = itBucket;
        ex.priority = itPrio;
        ex.dueDate = itDue;
        ex.pinned = itPin;
        ex.notes = itNotes;
        ex.updatedAt = stampNow;
      } else {
        var newId = Core.uid("item");
        proj.items[newId] = {
          id: newId,
          title: itTitle,
          bucket: itBucket,
          notes: itNotes,
          sectionId: itSec,
          sectionManual: true,
          priority: itPrio,
          pinned: itPin,
          dueDate: itDue,
          order: null,
          createdAt: stampNow,
          updatedAt: stampNow,
          deletedAt: 0
        };
        state.lastQuickSectionId = itSec;
        byId("quick-item-inp").value = "";
      }
      proj.isStarter = false;
      proj.updatedAt = stampNow;
      closeAllModals(true);
      renderSidebar();
      renderProjectHeader();
      renderSectionBar();
      renderQuickSectionSelect();
      renderBoard();
      schedulePersistAndSync(false);
      return;
    }
    if (action === "toggle-pin-item" && proj) {
      var pinId = btn.getAttribute("data-item-id");
      var pItem = proj.items[pinId];
      if (!pItem) return;
      var pStamp = Core.nextStamp(Math.max(proj.updatedAt || 0, pItem.updatedAt || 0));
      pItem.pinned = !pItem.pinned;
      pItem.updatedAt = pStamp;
      proj.updatedAt = pStamp;
      renderBoard();
      schedulePersistAndSync(false);
      return;
    }
    if (action === "reorder-item" && proj) {
      var rId = btn.getAttribute("data-item-id");
      var rDir = Number(btn.getAttribute("data-dir")) || 1;
      var activeSecObj = getActiveSectionObj(proj);
      if (Core.reorderBucketItemByStep(proj, rId, activeSecObj ? activeSecObj.id : "all", rDir, nowMs())) {
        renderBoard();
        schedulePersistAndSync(false);
      }
      return;
    }
    if (action === "move-item" && proj) {
      var moveId = btn.getAttribute("data-item-id");
      var destBucket = btn.getAttribute("data-bucket");
      var mItem = proj.items[moveId];
      if (!mItem || Core.BUCKET_ORDER.indexOf(destBucket) === -1) return;
      var mStamp = Core.nextStamp(Math.max(proj.updatedAt || 0, mItem.updatedAt || 0));
      mItem.bucket = destBucket;
      mItem.order = null;
      mItem.updatedAt = mStamp;
      proj.updatedAt = mStamp;
      renderSidebar();
      renderProjectHeader();
      renderSectionBar();
      renderBoard();
      schedulePersistAndSync(false);
      return;
    }
    if (action === "delete-item" && proj) {
      var delId = btn.getAttribute("data-item-id");
      var dItem = proj.items[delId];
      if (!dItem) return;
      var delStamp = Core.nextStamp(Math.max(proj.updatedAt || 0, dItem.updatedAt || 0));
      dItem.deletedAt = delStamp;
      dItem.updatedAt = delStamp;
      proj.updatedAt = delStamp;
      state.lastDeleted = { kind: "item", projId: proj.id, id: delId };
      renderSidebar();
      renderProjectHeader();
      renderSectionBar();
      renderBoard();
      renderTrashBadge();
      schedulePersistAndSync(false);
      showToast('Deleted "' + dItem.title.slice(0, 38) + '"', true);
      return;
    }

    if (action === "jump-hit") {
      var jPid = btn.getAttribute("data-proj-id");
      var jSid = btn.getAttribute("data-sec-id") || "all";
      var jNid = btn.getAttribute("data-note-id");
      var jIid = btn.getAttribute("data-item-id");
      if (jPid) state.activeProjectId = jPid;
      state.activeSectionId = jSid;
      state.activeNoteId = jNid || null;
      state.boardFilter = "";
      var bfEl = byId("board-filter-inp");
      if (bfEl) bfEl.value = "";
      state.globalQuery = "";
      byId("global-search-inp").value = "";

      if (jIid) {
        if (state.viewMode === "draft") state.viewMode = "split";
        state.highlightItemId = jIid;
      } else if (jNid && state.viewMode === "board") {
        state.viewMode = "split";
      }

      renderAll();

      if (jIid) {
        setTimeout(function () {
          var card = document.querySelector('[data-card-item-id="' + CSS.escape(jIid) + '"]');
          if (card) {
            card.scrollIntoView({ behavior: "smooth", block: "center" });
          }
        }, 40);
        setTimeout(function () {
          if (state.highlightItemId === jIid) {
            state.highlightItemId = "";
            var card2 = document.querySelector('[data-card-item-id="' + CSS.escape(jIid) + '"]');
            if (card2) card2.classList.remove("pulse-highlight");
          }
        }, 2600);
      }
      return;
    }

    if (action === "acct-use-cloud") {
      if (!state.pendingAuthSession) return;
      var sCloud = state.pendingAuthSession;
      var dec = state.pendingAccountDecision || Core.evaluateAccountSwitchMode(state.vaultOwner, sCloud, hasAnyLocalUserEdits());
      if (dec.requireBackupBeforeCloudOnly) {
        var okReplace = window.confirm(
          "Replace your current local vault on this device with the cloud copy from " +
            sCloud.email +
            "? An undoable local backup will be saved first."
        );
        if (!okReplace) return;
      }
      var preCloudSnap = JSON.parse(JSON.stringify(state.vault));
      state.pendingAuthSession = null;
      state.pendingAccountDecision = null;
      idbSet(PRE_IMPORT_BACKUP_KEY, preCloudSnap)
        .catch(function () {})
        .then(function () {
          if (dec.requireBackupBeforeCloudOnly) state.hasPreImportBackup = true;
          saveVaultOwner({ uid: sCloud.uid, email: sCloud.email });
          saveAuthSession(sCloud);
          closeAllModals(true);
          syncWithCloud(true, true, dec.preserveLocalIfCloudEmpty);
        });
      return;
    }
    if (action === "acct-merge-both") {
      if (!state.pendingAuthSession) return;
      var sMerge = state.pendingAuthSession;
      state.pendingAuthSession = null;
      state.pendingAccountDecision = null;
      saveVaultOwner({ uid: sMerge.uid, email: sMerge.email });
      saveAuthSession(sMerge);
      closeAllModals(true);
      syncWithCloud(true, false, true);
      return;
    }
    if (action === "acct-cancel") {
      state.pendingAuthSession = null;
      state.pendingAccountDecision = null;
      closeAllModals(true);
      showToast("Sign-in cancelled");
      return;
    }

    if (action === "import-select-all" && state.pendingImportPreview) {
      state.pendingImportPreview.entries.forEach(function (e) {
        state.pendingImportSelections[e.key] = true;
      });
      renderImportPreviewModal();
      return;
    }
    if (action === "import-select-none" && state.pendingImportPreview) {
      state.pendingImportPreview.entries.forEach(function (e) {
        state.pendingImportSelections[e.key] = false;
      });
      renderImportPreviewModal();
      return;
    }
    if (action === "confirm-selective-import") {
      if (!state.pendingImportRaw) return;
      var preBackupSnapshot = JSON.parse(JSON.stringify(state.vault));
      idbSet(PRE_IMPORT_BACKUP_KEY, preBackupSnapshot)
        .catch(function () {})
        .then(function () {
          state.hasPreImportBackup = true;
          var res = Core.applySelectiveImport(
            state.vault,
            state.pendingImportRaw,
            state.pendingImportSelections,
            { baseNotes: state.baseNotes }
          );
          state.vault = res.merged;
          if (state.pendingWatchedFile) {
            markWatchedFileSeen(state.pendingWatchedFile.sig);
            state.pendingWatchedFile = null;
            byId("watch-folder-banner").style.display = "none";
          }
          state.pendingImportRaw = null;
          state.pendingImportPreview = null;
          persistLocalImmediate();
          closeAllModals(true);
          renderAll();
          schedulePersistAndSync(false);
          showToast("Backed up & imported " + res.importedCount + " selected item(s)");
        });
      return;
    }
    if (action === "restore-pre-import") {
      idbGet(PRE_IMPORT_BACKUP_KEY).then(function (snap) {
        if (!snap || !snap.projects) {
          showToast("No pre-import backup available");
          return;
        }
        if (!window.confirm("Restore vault to the exact snapshot saved before your last import?")) {
          return;
        }
        state.vault = Core.buildPreImportRollbackVault(state.vault, snap, nowMs());
        state.lastSyncedEtag = null;
        state.lastSyncedFingerprint = "";
        persistLocalImmediate();
        closeAllModals(true);
        renderAll();
        schedulePersistAndSync(false);
        showToast("Restored pre-import snapshot");
      });
      return;
    }
    if (action === "preview-watched-file" && state.pendingWatchedFile) {
      openSelectiveImportFlow(state.pendingWatchedFile.parsed);
      return;
    }
    if (action === "dismiss-watched-file" && state.pendingWatchedFile) {
      markWatchedFileSeen(state.pendingWatchedFile.sig);
      state.pendingWatchedFile = null;
      byId("watch-folder-banner").style.display = "none";
      return;
    }

    if (action === "open-security") {
      byId("sec-pin-inp").value = "";
      byId("sec-cloud-pass-inp").value = "";
      renderSecurityModalStatus();
      openModal("security-modal");
      return;
    }
    if (action === "save-app-pin") {
      var rawPin = byId("sec-pin-inp").value.trim();
      if (rawPin.length < 4) {
        showToast("Enter a PIN with at least 4 characters/digits");
        return;
      }
      var salt = new Uint8Array(16);
      window.crypto.getRandomValues(salt);
      var iter = 120000;
      derivePbkdf2Bits(rawPin, salt, iter).then(function (bits) {
        var existing = getAppLockConfig() || {};
        var saved = {
          salt: bytesToB64(salt),
          iter: iter,
          pinHash: bytesToB64(bits),
          credId: existing.credId || "",
          nativeBio: Boolean(existing.nativeBio)
        };
        window.localStorage.setItem(LS_APP_LOCK_KEY, JSON.stringify(saved));
        byId("sec-pin-inp").value = "";
        renderSecurityModalStatus();
        showToast("App Lock PIN enabled");
      });
      return;
    }
    if (action === "register-biometric") {
      registerBiometricCredential();
      return;
    }
    if (action === "lock-app-now") {
      var curLock = getAppLockConfig();
      if (!curLock || !curLock.pinHash) {
        showToast("Set a PIN first");
        return;
      }
      closeAllModals(true);
      lockAppScreen();
      return;
    }
    if (action === "clear-app-pin") {
      window.localStorage.removeItem(LS_APP_LOCK_KEY);
      state.isAppLocked = false;
      renderSecurityModalStatus();
      showToast("App Lock turned off");
      return;
    }
    if (action === "save-cloud-password") {
      var cPass = byId("sec-cloud-pass-inp").value.trim();
      if (cPass.length < 6) {
        showToast("Use at least 6 characters for cloud encryption password");
        return;
      }
      if (state.cloudEncryptionEnabled && !state.cloudPassphrase && state.auth && state.auth.uid) {
        showCloudPassModal(
          "Unlock your current encrypted cloud vault first before changing to a new password.",
          ""
        );
        return;
      }
      if (state.cloudEncryptionEnabled && state.cloudPassphrase && state.cloudPassphrase !== cPass) {
        state.previousCloudPassphrase = state.cloudPassphrase;
      }
      state.cloudPassphrase = cPass;
      state.cloudEncryptionEnabled = true;
      state.pendingCloudDisable = false;
      state.pendingDisableAfterUnlock = false;
      state.forceCloudFormatPut = true;
      saveCloudEncMeta(true);
      byId("sec-cloud-pass-inp").value = "";
      renderSecurityModalStatus();
      renderAuthUi();
      if (state.auth && state.auth.uid) {
        syncWithCloud(true);
      } else {
        schedulePersistAndSync(false);
      }
      showToast("AES-256-GCM cloud encryption enabled");
      return;
    }
    if (action === "disable-cloud-password") {
      if (!window.confirm("Disable cloud encryption and store standard JSON inside your private Google UID?")) {
        return;
      }
      if (state.cloudEncryptionEnabled && !state.cloudPassphrase && state.auth && state.auth.uid) {
        state.pendingDisableAfterUnlock = true;
        showCloudPassModal(
          "Enter your current cloud password once to decrypt and disable cloud encryption.",
          ""
        );
        return;
      }
      state.previousCloudPassphrase = state.cloudPassphrase;
      state.cloudPassphrase = "";
      state.cloudEncryptionEnabled = false;
      state.pendingCloudDisable = true;
      state.pendingDisableAfterUnlock = false;
      state.forceCloudFormatPut = true;
      saveCloudEncMeta(false);
      renderSecurityModalStatus();
      renderAuthUi();
      if (state.auth && state.auth.uid) {
        syncWithCloud(true);
      } else {
        state.pendingCloudDisable = false;
        state.forceCloudFormatPut = false;
        state.previousCloudPassphrase = "";
        schedulePersistAndSync(false);
        showToast("Cloud encryption disabled");
      }
      return;
    }
    if (action === "submit-cloud-unlock-pass") {
      var uPass = byId("cloud-unlock-pass-inp").value.trim();
      if (!uPass) return;
      var errEl = byId("cloud-pass-err");
      if (errEl) {
        errEl.textContent = "";
        errEl.style.display = "none";
      }
      var verifyPromise = state.lastEncryptedCloudSample
        ? decryptVaultPayload(state.lastEncryptedCloudSample, uPass)
        : Promise.resolve(null);

      verifyPromise
        .then(function () {
          byId("cloud-unlock-pass-inp").value = "";
          if (state.pendingDisableAfterUnlock) {
            state.pendingDisableAfterUnlock = false;
            state.previousCloudPassphrase = uPass;
            state.cloudPassphrase = "";
            state.cloudEncryptionEnabled = false;
            state.pendingCloudDisable = true;
            state.forceCloudFormatPut = true;
            saveCloudEncMeta(false);
            closeAllModals(true);
            renderAuthUi();
            syncWithCloud(true);
            return;
          }
          state.cloudPassphrase = uPass;
          state.cloudEncryptionEnabled = true;
          state.pendingCloudDisable = false;
          saveCloudEncMeta(true);
          closeAllModals(true);
          renderAuthUi();
          syncWithCloud(true);
        })
        .catch(function () {
          state.cloudPassphrase = "";
          if (errEl) {
            errEl.textContent = "Incorrect cloud encryption password \u2014 please try again.";
            errEl.style.display = "block";
          }
        });
      return;
    }

    if (action === "pick-watch-folder") {
      var invPick = getTauriInvoke();
      if (!invPick) return;
      invPick("pv_pick_folder")
        .then(function (chosen) {
          if (chosen) {
            byId("watch-folder-inp").value = chosen;
            state.watchFolderPath = chosen;
            window.localStorage.setItem(LS_WATCH_FOLDER_KEY, chosen);
            showToast("Watch folder set");
            pollWatchedFolder(true);
          }
        })
        .catch(function (err) {
          showToast("Folder picker: " + err);
        });
      return;
    }
    if (action === "save-watch-folder") {
      var wf = byId("watch-folder-inp").value.trim();
      state.watchFolderPath = wf;
      if (wf) {
        window.localStorage.setItem(LS_WATCH_FOLDER_KEY, wf);
        showToast("Saved watch folder");
        pollWatchedFolder(true);
      } else {
        window.localStorage.removeItem(LS_WATCH_FOLDER_KEY);
        showToast("Cleared watch folder");
      }
      return;
    }
    if (action === "scan-watch-folder") {
      pollWatchedFolder(true);
      return;
    }
    if (action === "run-weekly-backup-now") {
      runWeeklyBackupIfDue(true);
      return;
    }

    if (action === "open-settings") {
      var rawCfg = window.localStorage.getItem(LS_CFG_OVERRIDE_KEY) || "";
      byId("cfg-override-inp").value = rawCfg;
      byId("manual-token-inp").value = "";
      var preBtn = byId("btn-restore-preimport");
      if (preBtn) preBtn.style.display = state.hasPreImportBackup ? "inline-flex" : "none";
      renderSectionBar();
      openModal("settings-modal");
      return;
    }
    if (action === "save-cfg-override") {
      var txt = byId("cfg-override-inp").value.trim();
      if (!txt) {
        window.localStorage.removeItem(LS_CFG_OVERRIDE_KEY);
        closeAllModals(true);
        showToast("Cleared override (using firebase-config.js)");
        return;
      }
      try {
        var parsed = JSON.parse(txt);
        if (!parsed.apiKey || !parsed.databaseURL) {
          showToast("JSON needs apiKey and databaseURL");
          return;
        }
        window.localStorage.setItem(LS_CFG_OVERRIDE_KEY, JSON.stringify(parsed));
        state.firebaseSdkLoaded = false;
        closeAllModals(true);
        showToast("Saved Firebase config");
      } catch (e) {
        showToast("Invalid JSON format");
      }
      return;
    }
    if (action === "export-vault") {
      var vDate = Core.localDateYmd();
      exportFileCrossPlatform(
        JSON.stringify(state.vault, null, 2),
        "projectvault_backup_" + vDate + ".json",
        "application/json",
        "full vault (.json)"
      );
      return;
    }
    if (action === "export-project-json" && proj) {
      var singleMap = {};
      singleMap[proj.id] = proj;
      var singlePayload = {
        schema: Math.max(Core.CURRENT_SCHEMA, Number(state.vault.schema) || 1),
        updatedAt: nowMs(),
        projects: singleMap
      };
      exportFileCrossPlatform(
        JSON.stringify(singlePayload, null, 2),
        Core.slugify(proj.name) + "_project_" + Core.localDateYmd() + ".json",
        "application/json",
        proj.name + " (.json)"
      );
      return;
    }
    if (action === "export-project-handoff" && proj) {
      var fullMd = buildHandoffMarkdown(proj, null);
      exportFileCrossPlatform(
        fullMd,
        Core.slugify(proj.name) + "_handoff_" + Core.localDateYmd() + ".md",
        "text/markdown;charset=utf-8",
        proj.name + " handoff (.md)"
      );
      return;
    }
    if (action === "export-section-handoff" && proj) {
      var secForHandoff = getActiveSectionObj(proj);
      if (!secForHandoff) {
        showToast("Select a section tab first (or use Export Project Handoff)");
        return;
      }
      var secMd = buildHandoffMarkdown(proj, secForHandoff);
      exportFileCrossPlatform(
        secMd,
        Core.slugify(proj.name) +
          "__" +
          Core.slugify(secForHandoff.name) +
          "_handoff_" +
          Core.localDateYmd() +
          ".md",
        "text/markdown;charset=utf-8",
        secForHandoff.name + " handoff (.md)"
      );
      return;
    }
    if (action === "rerun-section-split" && proj) {
      if (!Presets || !Presets.detectPresetKey(proj)) {
        showToast("Custom project: use + Section and Edit to organize items");
        return;
      }
      Presets.applyPresetToProject(proj, Core.nextStamp, true);
      Core.ensureFallbackSectionIntegrity(proj, nowMs());
      closeAllModals(true);
      renderAll();
      schedulePersistAndSync(false);
      showToast("Sorted " + proj.name + " into sections");
      return;
    }
    if (action === "force-sync") {
      if (!state.auth || !state.auth.uid) {
        showToast("Sign in with Google first");
        return;
      }
      syncWithCloud(true);
      return;
    }
    if (action === "apply-manual-token") {
      var tok = byId("manual-token-inp").value.trim();
      if (!tok) {
        showToast("Paste a state token first");
        return;
      }
      applyIncomingOAuthPayload(tok, "").catch(function (err) {
        showToast("Token error: " + err.message);
      });
      return;
    }
    if (action === "google-login") {
      startGoogleLogin();
      return;
    }
    if (action === "relay-google-login") {
      runRelayGooglePopup();
      return;
    }
    if (action === "google-logout") {
      openModal("signout-modal", true);
      return;
    }
    if (action === "confirm-signout-keep") {
      var prevUid = state.auth && state.auth.uid;
      saveAuthSession(null);
      state.cloudPassphrase = "";
      state.previousCloudPassphrase = "";
      state.lastEncryptedCloudSample = null;
      try {
        if (prevUid) window.localStorage.removeItem(LS_SYNC_META_PREFIX + prevUid);
      } catch (e) {}
      if (window.firebase && window.firebase.auth) {
        try { window.firebase.auth().signOut(); } catch (e) {}
      }
      closeAllModals(true);
      showToast("Signed out (local vault kept on this device)");
      return;
    }
    if (action === "confirm-signout-wipe") {
      if (!window.confirm("Sign out and wipe all local projects, notes, tasks, and lock settings from this device? (Your Google Cloud copy is untouched.)")) {
        return;
      }
      var wipeUid = state.auth && state.auth.uid;
      saveAuthSession(null);
      saveVaultOwner(null);
      state.cloudPassphrase = "";
      state.previousCloudPassphrase = "";
      state.cloudEncryptionEnabled = false;
      state.pendingCloudDisable = false;
      state.forceCloudFormatPut = false;
      state.lastEncryptedCloudSample = null;
      state.lastSyncedEtag = null;
      state.lastSyncedFingerprint = "";
      state.baseNotes = null;
      state.hasPreImportBackup = false;
      state.lastDeleted = null;
      if (window.firebase && window.firebase.auth) {
        try { window.firebase.auth().signOut(); } catch (e) {}
      }
      try {
        window.localStorage.removeItem(LS_MIRROR_KEY);
        window.localStorage.removeItem(LS_APP_LOCK_KEY);
        window.localStorage.removeItem(LS_CLOUD_ENC_META_KEY);
        window.localStorage.removeItem(LS_OAUTH_PENDING_KEY);
        Object.keys(window.localStorage).forEach(function (k) {
          if (k.indexOf(LS_SYNC_META_PREFIX) === 0) {
            window.localStorage.removeItem(k);
          }
        });
      } catch (e) {}
      state.vault = Core.createEmptyVault({ isAutoStarter: true });
      state.activeProjectId = null;
      state.activeSectionId = "all";
      state.activeNoteId = null;
      Promise.all([
        idbSet(VAULT_KEY, state.vault).catch(function () {}),
        idbSet(PRE_IMPORT_BACKUP_KEY, null).catch(function () {}),
        wipeUid ? idbSet(SYNC_META_IDB_PREFIX + wipeUid, null).catch(function () {}) : Promise.resolve()
      ]).then(function () {
        closeAllModals(true);
        renderAll();
        showToast("Signed out & wiped local device data");
      });
      return;
    }
  }

  // ---------------- Drag-and-Drop Board Handlers (Idea r5) ----------------
  function bindBoardDragAndDrop() {
    document.addEventListener("dragstart", function (e) {
      if (state.isAppLocked) {
        e.preventDefault();
        return;
      }
      var grip = closestEl(e.target, ".card-drag-grip");
      if (!grip) return;
      var card = closestEl(grip, ".item-card[data-card-item-id]");
      if (!card) return;
      state.dragItemId = card.getAttribute("data-card-item-id") || "";
      card.classList.add("dragging");
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        try {
          e.dataTransfer.setData("text/plain", state.dragItemId);
          if (typeof e.dataTransfer.setDragImage === "function") {
            e.dataTransfer.setDragImage(card, 20, 16);
          }
        } catch (err) {}
      }
    });

    document.addEventListener("dragend", function () {
      state.dragItemId = "";
      document.querySelectorAll(".dragging, .drag-over, .drag-target").forEach(function (el) {
        el.classList.remove("dragging", "drag-over", "drag-target");
      });
    });

    document.addEventListener("dragover", function (e) {
      if (!state.dragItemId) return;
      var col = closestEl(e.target, ".bucket-col[data-drop-bucket]");
      if (!col) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      document.querySelectorAll(".bucket-col.drag-over").forEach(function (c) {
        if (c !== col) c.classList.remove("drag-over");
      });
      col.classList.add("drag-over");

      var overCard = closestEl(e.target, ".item-card[data-card-item-id]");
      document.querySelectorAll(".item-card.drag-target").forEach(function (c) {
        if (c !== overCard) c.classList.remove("drag-target");
      });
      if (overCard && overCard.getAttribute("data-card-item-id") !== state.dragItemId) {
        overCard.classList.add("drag-target");
      }
    });

    document.addEventListener("drop", function (e) {
      if (!state.dragItemId) return;
      var col = closestEl(e.target, ".bucket-col[data-drop-bucket]");
      if (!col) return;
      e.preventDefault();

      var proj = getActiveProject();
      if (!proj || !proj.items[state.dragItemId]) return;

      var destBucket = col.getAttribute("data-drop-bucket");
      if (Core.BUCKET_ORDER.indexOf(destBucket) === -1) return;

      var overCard = closestEl(e.target, ".item-card[data-card-item-id]");
      var beforeId = overCard ? overCard.getAttribute("data-card-item-id") : "";

      var activeSec = getActiveSectionObj(proj);
      var visibleBucketItems = Core.getLiveItems(proj, activeSec ? activeSec.id : "all").filter(function (x) {
        return x.bucket === destBucket && x.id !== state.dragItemId;
      });

      var dragged = proj.items[state.dragItemId];
      var insertIdx = visibleBucketItems.length;
      if (beforeId) {
        for (var i = 0; i < visibleBucketItems.length; i++) {
          if (visibleBucketItems[i].id === beforeId) {
            insertIdx = i;
            break;
          }
        }
      }
      visibleBucketItems.splice(insertIdx, 0, dragged);

      var ts = Core.nextStamp(proj.updatedAt);
      dragged.bucket = destBucket;
      for (var k = 0; k < visibleBucketItems.length; k++) {
        var it = visibleBucketItems[k];
        var nextOrd = (k + 1) * 100;
        if (it.order !== nextOrd || it.id === dragged.id) {
          ts = Core.nextStamp(Math.max(ts, it.updatedAt || 0));
          it.order = nextOrd;
          it.updatedAt = ts;
        }
      }
      proj.updatedAt = ts;
      state.dragItemId = "";

      renderSidebar();
      renderProjectHeader();
      renderSectionBar();
      renderBoard();
      schedulePersistAndSync(false);
    });
  }

  // ---------------- Event Wiring & Keyboard Shortcuts (#08, #19, r8) ----------------
  function bindEvents() {
    document.addEventListener("mousedown", function (e) {
      state.backdropMouseDownTarget = e.target;
    });

    document.addEventListener("click", function (e) {
      var btn = closestEl(e.target, "[data-action]");
      if (!btn) {
        if (
          e.target.classList &&
          e.target.classList.contains("modal-backdrop") &&
          state.backdropMouseDownTarget === e.target
        ) {
          closeAllModals(false);
        }
        return;
      }
      if (btn.getAttribute("data-action") === "toggle-md-check") return;
      handleAction(btn.getAttribute("data-action"), btn);
    });

    document.addEventListener("change", function (e) {
      if (state.isAppLocked) return;
      var t = e.target;
      if (!t) return;
      if (t.getAttribute("data-action") === "toggle-md-check") {
        var proj = getActiveProject();
        var note = proj ? getActiveNote(proj) : null;
        if (!proj || !note) return;
        var lineIdx = Number(t.getAttribute("data-line"));
        var stamp = Core.nextStamp(Math.max(proj.updatedAt || 0, note.updatedAt || 0));
        var prevTxt = note.content;
        var prevTs = note.updatedAt;
        note.content = Core.toggleMarkdownChecklistLine(note.content, lineIdx);
        Core.recordNoteBaselineIfDue(note, note.title, prevTxt, prevTs, stamp);
        note.updatedAt = stamp;
        proj.updatedAt = stamp;
        renderDraftEditor();
        schedulePersistAndSync(false);
        return;
      }
      if (t.id === "import-show-older-chk" && state.pendingImportRaw) {
        openSelectiveImportFlow(state.pendingImportRaw, Boolean(t.checked));
        return;
      }
      var impKey = t.getAttribute("data-import-key");
      if (impKey) {
        state.pendingImportSelections[impKey] = Boolean(t.checked);
      }
    });

    var draftEl = byId("draft-editor");
    if (draftEl) {
      draftEl.addEventListener("input", function () {
        var proj =
          (state.editorCtx.projId && state.vault.projects[state.editorCtx.projId]) ||
          getActiveProject();
        if (!proj || proj.deletedAt) return;

        var boundId = state.editorCtx.noteId;
        var existingNote = boundId && proj.notes ? proj.notes[boundId] : null;
        var nStamp = Core.nextStamp(proj.updatedAt);

        if (!existingNote || existingNote.deletedAt) {
          var targetSec =
            existingNote &&
            existingNote.sectionId &&
            proj.sections[existingNote.sectionId] &&
            !proj.sections[existingNote.sectionId].deletedAt
              ? existingNote.sectionId
              : getDefaultTargetSectionId(proj);
          var secLbl = getSectionName(proj, targetSec);
          var autoNid = Core.uid("note");
          var recTitle = existingNote ? existingNote.title + " (Recovered)" : secLbl + " Notes";
          var createdNote = {
            id: autoNid,
            title: recTitle,
            content: draftEl.value,
            sectionId: targetSec,
            sectionManual: true,
            history: [],
            createdAt: nStamp,
            updatedAt: nStamp,
            deletedAt: 0
          };
          proj.notes[autoNid] = createdNote;
          proj.isStarter = false;
          proj.updatedAt = nStamp;
          state.activeNoteId = autoNid;
          state.editorCtx = {
            projId: proj.id,
            noteId: autoNid,
            loadedContent: draftEl.value,
            loadedUpdatedAt: nStamp,
            dirty: true
          };
          renderProjectHeader();
          renderNoteTabs();
          schedulePersistAndSync(true);
          if (existingNote) {
            showToast("Note was removed elsewhere \u2014 saved your typing as a new note");
          }
          return;
        }

        if (
          (Number(existingNote.updatedAt) || 0) > state.editorCtx.loadedUpdatedAt &&
          existingNote.content !== state.editorCtx.loadedContent &&
          existingNote.content.trim() !== ""
        ) {
          var cId = existingNote.id + "_conflict_" + nStamp;
          proj.notes[cId] = {
            id: cId,
            title: existingNote.title + " (Cloud Version)",
            content: existingNote.content,
            sectionId: existingNote.sectionId,
            sectionManual: true,
            conflictOf: existingNote.id,
            history: [],
            createdAt: nStamp,
            updatedAt: nStamp,
            deletedAt: 0
          };
          Core.pushNoteHistory(
            existingNote,
            existingNote.title,
            existingNote.content,
            existingNote.updatedAt
          );
          nStamp = nStamp + 1;
          renderNoteTabs();
          showToast("Note changed remotely \u2014 kept both versions");
        } else {
          var histArr = Array.isArray(existingNote.history) ? existingNote.history : [];
          var lastEntry = histArr.length > 0 ? histArr[histArr.length - 1] : null;
          var sessionCold = !lastEntry || nowMs() - (Number(lastEntry.ts) || 0) >= 600000;
          if (sessionCold && String(existingNote.content || "").trim()) {
            var preTxt = existingNote.content;
            var preTs = existingNote.updatedAt;
            existingNote.content = draftEl.value;
            if (Core.recordNoteBaselineIfDue(existingNote, existingNote.title, preTxt, preTs, nStamp)) {
              state.editorCtx.baselineContent = draftEl.value;
              state.editorCtx.baselineUpdatedAt = nStamp;
            }
          }
        }

        nStamp = Core.nextStamp(Math.max(nStamp, existingNote.updatedAt || 0));
        existingNote.content = draftEl.value;
        existingNote.updatedAt = nStamp;
        proj.isStarter = false;
        proj.updatedAt = nStamp;
        state.editorCtx.loadedContent = draftEl.value;
        state.editorCtx.loadedUpdatedAt = nStamp;
        state.editorCtx.dirty = true;
        scheduleIdleNoteHistoryFlush();
        schedulePersistAndSync(true);
      });
      draftEl.addEventListener("blur", function () {
        flushPendingNoteHistory();
      });
    }

    var qSecEl = byId("quick-section-sel");
    if (qSecEl) {
      qSecEl.addEventListener("change", function () {
        state.lastQuickSectionId = qSecEl.value;
      });
    }

    var boardFilterEl = byId("board-filter-inp");
    if (boardFilterEl) {
      boardFilterEl.addEventListener("input", function () {
        state.boardFilter = boardFilterEl.value;
        renderBoard();
      });
    }

    var globalSearchEl = byId("global-search-inp");
    if (globalSearchEl) {
      globalSearchEl.addEventListener("input", function () {
        state.globalQuery = globalSearchEl.value;
        renderGlobalSearch();
      });
    }

    var lockPinInp = byId("lock-pin-inp");
    if (lockPinInp) {
      lockPinInp.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          unlockAppWithPin();
        }
      });
    }

    var cloudPassInp = byId("cloud-unlock-pass-inp");
    if (cloudPassInp) {
      cloudPassInp.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          handleAction("submit-cloud-unlock-pass");
        }
      });
    }

    var quickInp = byId("quick-item-inp");
    if (quickInp) {
      quickInp.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          handleAction("quick-add-item");
        }
      });
    }

    var projNameInp = byId("proj-name-inp");
    if (projNameInp) {
      projNameInp.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          handleAction("save-project");
        }
      });
    }

    var secNameInp = byId("sec-name-inp");
    if (secNameInp) {
      secNameInp.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          handleAction("save-section");
        }
      });
    }

    var noteTitleInp = byId("note-title-inp");
    if (noteTitleInp) {
      noteTitleInp.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          handleAction("save-note-tab");
        }
      });
    }

    var importInp = byId("import-vault-inp");
    if (importInp) {
      importInp.addEventListener("change", function () {
        var file = importInp.files && importInp.files[0];
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function () {
          try {
            var imported = JSON.parse(String(reader.result || ""));
            openSelectiveImportFlow(imported);
          } catch (err) {
            showToast("Invalid JSON file: could not parse JSON");
          }
          importInp.value = "";
        };
        reader.readAsText(file);
      });
    }

    document.addEventListener("keydown", function (e) {
      if (state.isAppLocked) {
        var overlay = byId("lock-overlay");
        if (e.key === "Tab" && overlay) {
          var candidates = overlay.querySelectorAll("input, button");
          var focusables = [];
          for (var fi = 0; fi < candidates.length; fi++) {
            var el = candidates[fi];
            if (!el.disabled && el.offsetParent !== null) focusables.push(el);
          }
          if (focusables.length > 0) {
            var first = focusables[0];
            var last = focusables[focusables.length - 1];
            var cur = document.activeElement;
            if (!overlay.contains(cur)) {
              e.preventDefault();
              first.focus();
            } else if (e.shiftKey && cur === first) {
              e.preventDefault();
              last.focus();
            } else if (!e.shiftKey && cur === last) {
              e.preventDefault();
              first.focus();
            }
          } else {
            e.preventDefault();
          }
          return;
        }
        if (overlay && !overlay.contains(document.activeElement)) {
          e.preventDefault();
          var pinBox = byId("lock-pin-inp");
          if (pinBox) pinBox.focus();
        }
        return;
      }

      if (e.key === "Escape") {
        if (state.openModalId) {
          e.preventDefault();
          closeAllModals(false);
        } else if (state.globalQuery) {
          state.globalQuery = "";
          byId("global-search-inp").value = "";
          renderGlobalSearch();
        }
        return;
      }

      var ctrlOrMeta = e.ctrlKey || e.metaKey;
      var kLow = String(e.key || "").toLowerCase();

      if (ctrlOrMeta && kLow === "k") {
        e.preventDefault();
        closeAllModals(false);
        var sInp = byId("global-search-inp");
        if (sInp) {
          sInp.focus();
          sInp.select();
        }
        return;
      }

      if (ctrlOrMeta && kLow === "s") {
        e.preventDefault();
        persistLocalImmediate().then(function () {
          var stamp = byId("draft-save-state");
          if (stamp) stamp.textContent = "Saved locally " + formatStamp(nowMs());
          if (state.auth && state.auth.uid) {
            syncWithCloud(true);
          } else {
            showToast("Saved to local vault");
          }
        });
        return;
      }

      if (ctrlOrMeta && kLow === "e" && !state.openModalId) {
        e.preventDefault();
        handleAction("toggle-note-preview");
        return;
      }

      if (e.altKey && kLow === "n" && !state.openModalId) {
        e.preventDefault();
        handleAction("open-item-modal");
        return;
      }

      // FIX #41: Always block Browser Back/Forward on Alt+Left/Right and allow Alt+Arrows inside editor/inputs
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          if (state.openModalId) return;
          var projSec = getActiveProject();
          if (!projSec) return;
          flushPendingNoteHistory();
          var secOrder = ["all"].concat(
            Core.getLiveSections(projSec).map(function (s) {
              return s.id;
            })
          );
          var curIdx = secOrder.indexOf(state.activeSectionId);
          if (curIdx < 0) curIdx = 0;
          var nextIdx =
            (curIdx + (e.key === "ArrowRight" ? 1 : -1) + secOrder.length) % secOrder.length;
          state.activeSectionId = secOrder[nextIdx];
          state.activeNoteId = null;
          renderSectionBar();
          renderNoteTabs();
          renderDraftEditor();
          renderQuickSectionSelect();
          renderBoard();
          return;
        }

        var tag = (document.activeElement && document.activeElement.tagName) || "";
        if (tag !== "SELECT" && !state.openModalId && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
          e.preventDefault();
          var projCur = getActiveProject();
          var projs = getLiveProjects();
          if (!projCur || projs.length <= 1) return;
          flushPendingNoteHistory();
          var pIdx = 0;
          for (var i = 0; i < projs.length; i++) {
            if (projs[i].id === projCur.id) pIdx = i;
          }
          var nextP =
            (pIdx + (e.key === "ArrowDown" ? 1 : -1) + projs.length) % projs.length;
          state.activeProjectId = projs[nextP].id;
          state.activeSectionId = "all";
          state.activeNoteId = null;
          state.boardFilter = "";
          byId("board-filter-inp").value = "";
          renderAll();
        }
      }
    });

    bindBoardDragAndDrop();

    window.addEventListener("beforeunload", function () {
      persistLocalImmediate();
    });

    window.addEventListener("online", function () {
      syncWithCloud(false);
    });

    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") {
        if (
          state.bgHiddenAt > 0 &&
          Date.now() - state.bgHiddenAt > AUTO_LOCK_IDLE_BG_MS
        ) {
          lockAppScreen();
        }
        state.bgHiddenAt = 0;
        syncWithCloud(false);
      } else {
        state.bgHiddenAt = Date.now();
        persistLocalImmediate();
      }
    });

    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App) {
      window.Capacitor.Plugins.App.addListener("appUrlOpen", function (ev) {
        if (!ev || !ev.url) return;
        try {
          var qIndex = ev.url.indexOf("?");
          if (qIndex >= 0) {
            var sp = new URLSearchParams(ev.url.slice(qIndex));
            var gt = sp.get("gtoken");
            var stNonce = sp.get("state") || "";
            if (gt) {
              applyIncomingOAuthPayload(gt, stNonce).catch(function () {});
            }
          }
        } catch (e) {}
      });
    }

    window.addEventListener("pv-android-share", function (ev) {
      if (state.isAppLocked) return;
      var p = Core.parsePendingSharePayload((ev && ev.detail) || null);
      if (p) openQuickSharedIdea(p.title, p.text);
    });
    window.addEventListener("pv-android-share-ready", function () {
      pullPendingAndroidShare();
    });

    setInterval(function () {
      if (
        document.visibilityState === "visible" &&
        !state.isAppLocked &&
        state.auth &&
        state.auth.uid
      ) {
        syncWithCloud(false);
      }
    }, 25000);
  }

  function registerOfflineServiceWorker() {
    if (isTauriDesktop() || isCapacitorApk()) return;
    if ("serviceWorker" in navigator && window.location.protocol === "https:") {
      navigator.serviceWorker.register("./sw.js").catch(function () {});
    }
  }

  // ---------------- Boot ----------------
  function boot() {
    try {
      var savedOwner = window.localStorage.getItem(LS_VAULT_OWNER_KEY);
      if (savedOwner) state.vaultOwner = JSON.parse(savedOwner);
    } catch (e) {}

    try {
      var savedAuth = window.localStorage.getItem(LS_AUTH_KEY);
      if (savedAuth) {
        state.auth = JSON.parse(savedAuth);
        if (state.auth && state.auth.uid) {
          loadSyncMetaForUid(state.auth.uid);
          if (!state.vaultOwner) {
            saveVaultOwner({ uid: state.auth.uid, email: state.auth.email || "" });
          }
        }
      }
    } catch (e) {}

    try {
      var encMeta = window.localStorage.getItem(LS_CLOUD_ENC_META_KEY);
      if (encMeta) {
        state.cloudEncryptionEnabled = Boolean(JSON.parse(encMeta).enabled);
      }
    } catch (e) {}

    var mirror = null;
    try {
      var rawMirror = window.localStorage.getItem(LS_MIRROR_KEY);
      if (rawMirror) mirror = JSON.parse(rawMirror);
    } catch (e) {}

    Promise.all([
      idbGet(VAULT_KEY).catch(function () {
        return null;
      }),
      idbGet(PRE_IMPORT_BACKUP_KEY).catch(function () {
        return null;
      }),
      state.auth && state.auth.uid
        ? idbGet(SYNC_META_IDB_PREFIX + state.auth.uid).catch(function () {
            return null;
          })
        : Promise.resolve(null)
    ]).then(function (results) {
      var idbVault = results[0];
      state.hasPreImportBackup = Boolean(results[1] && results[1].projects);
      if (results[2] && state.auth && state.auth.uid) {
        applySyncMetaRecord(state.auth.uid, results[2]);
      }

      if (idbVault && mirror) {
        state.vault = Core.mergeVaults(idbVault, mirror).merged;
      } else if (idbVault) {
        state.vault = Core.normalizeVault(idbVault);
      } else if (mirror) {
        state.vault = Core.normalizeVault(mirror);
      } else {
        state.vault = Core.createEmptyVault({ isAutoStarter: true });
      }

      persistLocalImmediate();
      bindEvents();
      detectBiometricSupport();
      checkAppLockOnBoot();
      if (state.isAppLocked) {
        state.deferredBootPending = true;
        return;
      }
      checkRelayAndShareParamsOnBoot();
      renderAll();
      pullPendingAndroidShare();
      initDesktopAutomation();
      registerOfflineServiceWorker();
      checkLatestGitHubRelease();

      if (state.auth && state.auth.uid) {
        syncWithCloud(false);
      }
    });
  }

  boot();
})();