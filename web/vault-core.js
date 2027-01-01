// ProjectVault v1.3.0 -- Pure Vault Normalization, Conflict-Safe Merge, ETag Sync & Markdown Core
// Shared between Browser/Tauri/Capacitor UI (window.PV_CORE) and Node unit tests (tests/test-sync.js).
// Covers Fixes #9-#15, #17, #21, #24-#27, #29 and Ideas #09, r1, r2, r3, r5, r6, r7.
(function () {
  "use strict";

  var PV_APP_VERSION = "1.3.0";
  var CURRENT_SCHEMA = 1;
  var MAX_NOTE_HISTORY = 10;
  var DEFAULT_TRASH_DAYS = 30;
  var BUCKET_ORDER = ["idea", "todo", "test", "done"];
  var BUCKET_LABELS = {
    idea: "Ideas",
    todo: "To Do (Not Done)",
    test: "To Be Tested",
    done: "Done"
  };
  var PRIORITY_ORDER = ["", "low", "med", "high", "crit"];
  var PRIORITY_LABELS = {
    "": "None",
    low: "Low",
    med: "Medium",
    high: "High",
    crit: "Critical"
  };

  var serverTimeOffsetMs = 0;

  function setServerTimeOffset(offsetMs) {
    var n = Number(offsetMs);
    if (Number.isFinite(n)) {
      serverTimeOffsetMs = Math.round(n);
    }
  }

  function getServerTimeOffset() {
    return serverTimeOffsetMs;
  }

  function trustedNowMs() {
    return Math.round(Date.now() + serverTimeOffsetMs);
  }

  function uid(prefix) {
    return (
      String(prefix || "id") +
      "_" +
      trustedNowMs().toString(36) +
      "_" +
      Math.random().toString(36).slice(2, 8)
    );
  }

  // FIX #10: Clamp future timestamps (>60s ahead of server-corrected time) to current ref time, NEVER to 2023.
  function sanitizeTs(ts, nowRef) {
    var n = Number(ts) || 0;
    if (!Number.isFinite(n) || n <= 0) return 0;
    var ref = Number(nowRef) > 0 ? Number(nowRef) : trustedNowMs();
    if (n > ref + 60000) {
      return ref;
    }
    return Math.round(n);
  }

  function nextStamp(prevTs, nowRef) {
    var ref = Number(nowRef) > 0 ? Number(nowRef) : trustedNowMs();
    var cleanPrev = sanitizeTs(prevTs, ref);
    return ref > cleanPrev ? ref : cleanPrev + 1;
  }

  // FIX #25: Always use local calendar date instead of UTC toISOString() so post-midnight exports match local day.
  function localDateYmd(msOrDate) {
    var d = msOrDate instanceof Date ? msOrDate : new Date(Number(msOrDate) > 0 ? Number(msOrDate) : trustedNowMs());
    var y = d.getFullYear();
    var m = String(d.getMonth() + 1);
    if (m.length < 2) m = "0" + m;
    var day = String(d.getDate());
    if (day.length < 2) day = "0" + day;
    return y + "-" + m + "-" + day;
  }

  // FIX #24: Preserve Arabic and all Unicode letters/numbers in exported file names.
  function slugify(str) {
    var raw = String(str == null ? "" : str).trim();
    if (!raw) return "project";
    var cleaned = raw
      .replace(/[<>:"/\\|?*\x00-\x1F]+/g, " ")
      .replace(/[^\p{L}\p{N}\u0600-\u06FF._-]+/gu, "_")
      .replace(/_+/g, "_")
      .replace(/^[._-]+|[._-]+$/g, "");
    return cleaned || "project";
  }

  function escHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // FIX #26: Shallow-clone objects safely (blocking prototype pollution) so unknown future fields survive.
  function clonePreserveUnknown(obj) {
    var out = {};
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
    var keys = Object.keys(obj);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      out[k] = obj[k];
    }
    return out;
  }

  function mergeUnknownFields(loseObj, winObj) {
    var base = clonePreserveUnknown(loseObj);
    var top = clonePreserveUnknown(winObj);
    Object.keys(top).forEach(function (k) {
      base[k] = top[k];
    });
    return base;
  }

  function getPresetsApi() {
    var rootObj = typeof window !== "undefined" ? window : globalThis;
    return rootObj.PV_SECTION_PRESETS || null;
  }

  // ---------------- Note Version History & Line Diff (Idea r2) ----------------
  function normalizeHistoryArray(rawHist, nowRef) {
    if (!Array.isArray(rawHist)) return [];
    var ref = Number(nowRef) > 0 ? Number(nowRef) : trustedNowMs();
    var out = [];
    for (var i = 0; i < rawHist.length; i++) {
      var h = rawHist[i];
      if (!h || typeof h !== "object") continue;
      var c = String(h.content == null ? "" : h.content);
      if (!c.trim()) continue;
      out.push({
        ts: sanitizeTs(h.ts, ref) || ref,
        title: String(h.title || "Draft"),
        content: c
      });
    }
    if (out.length > MAX_NOTE_HISTORY) {
      out = out.slice(out.length - MAX_NOTE_HISTORY);
    }
    return out;
  }

  var HISTORY_SESSION_GAP_MS = 600000;
  var HISTORY_MIN_CHAR_DELTA = 15;

  function countTextDeltaChars(aStr, bStr) {
    var a = String(aStr == null ? "" : aStr);
    var b = String(bStr == null ? "" : bStr);
    if (a === b) return 0;
    var minLen = Math.min(a.length, b.length);
    var p = 0;
    while (p < minLen && a.charCodeAt(p) === b.charCodeAt(p)) p++;
    var s = 0;
    while (
      s < minLen - p &&
      a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)
    ) {
      s++;
    }
    return Math.max(a.length - p - s, b.length - p - s);
  }

  function pushNoteHistory(note, prevTitle, prevContent, prevTs) {
    if (!note || typeof note !== "object") return false;
    var oldTxt = String(prevContent == null ? "" : prevContent);
    if (!oldTxt.trim()) return false;
    if (oldTxt === String(note.content || "")) return false;
    if (!Array.isArray(note.history)) note.history = [];
    var last = note.history.length > 0 ? note.history[note.history.length - 1] : null;
    if (last && last.content === oldTxt) return false;
    note.history.push({
      ts: Number(prevTs) > 0 ? Number(prevTs) : trustedNowMs(),
      title: String(prevTitle || note.title || "Draft"),
      content: oldTxt
    });
    if (note.history.length > MAX_NOTE_HISTORY) {
      note.history = note.history.slice(note.history.length - MAX_NOTE_HISTORY);
    }
    return true;
  }

  // FIX #37: Smart pause-point history archiver -- ignores tiny <15-char noise within a 10m session
  // and coalesces intermediate session checkpoints so older days' snapshots are not evicted.
  function recordNoteBaselineIfDue(note, prevTitle, prevContent, prevTs, nowRef) {
    if (!note || typeof note !== "object") return false;
    var oldTxt = String(prevContent == null ? "" : prevContent);
    var curTxt = String(note.content == null ? "" : note.content);
    if (!oldTxt.trim() || oldTxt === curTxt) return false;
    if (!Array.isArray(note.history)) note.history = [];

    var ref = Number(nowRef) > 0 ? Number(nowRef) : trustedNowMs();
    var snapTs = Number(prevTs) > 0 ? Number(prevTs) : ref;
    var snapTitle = String(prevTitle || note.title || "Draft");
    var last = note.history.length > 0 ? note.history[note.history.length - 1] : null;
    if (last && last.content === oldTxt) return false;

    if (!last) {
      note.history.push({ ts: snapTs, title: snapTitle, content: oldTxt });
      return true;
    }

    var ageSinceLast = ref - (Number(last.ts) || 0);
    if (ageSinceLast >= HISTORY_SESSION_GAP_MS) {
      note.history.push({ ts: snapTs, title: snapTitle, content: oldTxt });
      if (note.history.length > MAX_NOTE_HISTORY) {
        note.history = note.history.slice(note.history.length - MAX_NOTE_HISTORY);
      }
      return true;
    }

    if (countTextDeltaChars(last.content, oldTxt) < HISTORY_MIN_CHAR_DELTA) {
      return false;
    }

    if (note.history.length >= 2) {
      var prev = note.history[note.history.length - 2];
      if ((Number(last.ts) || 0) - (Number(prev.ts) || 0) < HISTORY_SESSION_GAP_MS) {
        note.history[note.history.length - 1] = {
          ts: snapTs,
          title: snapTitle,
          content: oldTxt
        };
        return true;
      }
    }

    note.history.push({ ts: snapTs, title: snapTitle, content: oldTxt });
    if (note.history.length > MAX_NOTE_HISTORY) {
      note.history = note.history.slice(note.history.length - MAX_NOTE_HISTORY);
    }
    return true;
  }

  function diffLines(oldText, newText) {
    var a = String(oldText || "").replace(/\r\n/g, "\n").split("\n");
    var b = String(newText || "").replace(/\r\n/g, "\n").split("\n");
    if (a.length * b.length > 250000) {
      var simple = [];
      var maxL = Math.max(a.length, b.length);
      for (var si = 0; si < maxL; si++) {
        if (si < a.length && si < b.length && a[si] === b[si]) {
          simple.push({ type: "same", line: a[si] });
        } else {
          if (si < a.length) simple.push({ type: "del", line: a[si] });
          if (si < b.length) simple.push({ type: "add", line: b[si] });
        }
      }
      return simple;
    }

    var n = a.length;
    var m = b.length;
    var dp = new Array(n + 1);
    for (var i = 0; i <= n; i++) {
      dp[i] = new Int32Array(m + 1);
    }
    for (var i2 = n - 1; i2 >= 0; i2--) {
      for (var j2 = m - 1; j2 >= 0; j2--) {
        if (a[i2] === b[j2]) dp[i2][j2] = dp[i2 + 1][j2 + 1] + 1;
        else dp[i2][j2] = Math.max(dp[i2 + 1][j2], dp[i2][j2 + 1]);
      }
    }

    var out = [];
    var x = 0;
    var y = 0;
    while (x < n && y < m) {
      if (a[x] === b[y]) {
        out.push({ type: "same", line: a[x] });
        x++;
        y++;
      } else if (dp[x + 1][y] >= dp[x][y + 1]) {
        out.push({ type: "del", line: a[x] });
        x++;
      } else {
        out.push({ type: "add", line: b[y] });
        y++;
      }
    }
    while (x < n) {
      out.push({ type: "del", line: a[x++] });
    }
    while (y < m) {
      out.push({ type: "add", line: b[y++] });
    }
    return out;
  }

  // ---------------- Project, Section, Note & Item Helpers ----------------
  function getLiveSections(proj) {
    if (!proj || !proj.sections) return [];
    var list = [];
    Object.keys(proj.sections).forEach(function (sid) {
      var s = proj.sections[sid];
      if (s && !s.deletedAt) list.push(s);
    });
    list.sort(function (a, b) {
      var oa = Number.isFinite(Number(a.order)) ? Number(a.order) : 9999;
      var ob = Number.isFinite(Number(b.order)) ? Number(b.order) : 9999;
      if (oa !== ob) return oa - ob;
      var ca = Number(a.createdAt) || 0;
      var cb = Number(b.createdAt) || 0;
      if (ca !== cb) return ca - cb;
      return String(a.id || "").localeCompare(String(b.id || ""));
    });
    return list;
  }

  function getSectionOrderRank(proj, secId) {
    if (!proj || !proj.sections || !proj.sections[secId]) return 9999;
    var ord = Number(proj.sections[secId].order);
    return Number.isFinite(ord) ? ord : 9999;
  }

  function getLiveProjectsFrom(vaultObj) {
    if (!vaultObj || !vaultObj.projects) return [];
    var list = [];
    Object.keys(vaultObj.projects).forEach(function (pid) {
      var p = vaultObj.projects[pid];
      if (p && !p.deletedAt) list.push(p);
    });
    list.sort(function (a, b) {
      var ca = Number(a.createdAt) || 0;
      var cb = Number(b.createdAt) || 0;
      if (ca !== cb) return ca - cb;
      return String(a.id || "").localeCompare(String(b.id || ""));
    });
    return list;
  }

  function getLiveNotes(proj, filterSecId) {
    if (!proj || !proj.notes) return [];
    var list = [];
    Object.keys(proj.notes).forEach(function (nid) {
      var n = proj.notes[nid];
      if (!n || n.deletedAt) return;
      if (filterSecId && filterSecId !== "all" && n.sectionId !== filterSecId) return;
      list.push(n);
    });
    list.sort(function (a, b) {
      if (!filterSecId || filterSecId === "all") {
        var ra = getSectionOrderRank(proj, a.sectionId);
        var rb = getSectionOrderRank(proj, b.sectionId);
        if (ra !== rb) return ra - rb;
      }
      var ca = Number(a.createdAt) || 0;
      var cb = Number(b.createdAt) || 0;
      if (ca !== cb) return ca - cb;
      return String(a.id || "").localeCompare(String(b.id || ""));
    });
    return list;
  }

  // Idea r5 & r6: Pinned first -> custom numeric drag order -> updatedAt desc -> id
  function sortBucketItems(items) {
    return items.slice().sort(function (a, b) {
      var pa = a.pinned ? 1 : 0;
      var pb = b.pinned ? 1 : 0;
      if (pa !== pb) return pb - pa;

      var hasOa = a.order !== null && a.order !== undefined && a.order !== "" && Number.isFinite(Number(a.order));
      var hasOb = b.order !== null && b.order !== undefined && b.order !== "" && Number.isFinite(Number(b.order));
      if (hasOa && hasOb) {
        var diffOrd = Number(a.order) - Number(b.order);
        if (diffOrd !== 0) return diffOrd;
      } else if (hasOa !== hasOb) {
        return hasOa ? 1 : -1;
      }

      var ua = Number(a.updatedAt) || 0;
      var ub = Number(b.updatedAt) || 0;
      if (ub !== ua) return ub - ua;
      return String(a.id || "").localeCompare(String(b.id || ""));
    });
  }

  function getLiveItems(proj, filterSecId) {
    if (!proj || !proj.items) return [];
    var list = [];
    Object.keys(proj.items).forEach(function (iid) {
      var it = proj.items[iid];
      if (!it || it.deletedAt) return;
      if (filterSecId && filterSecId !== "all" && it.sectionId !== filterSecId) return;
      list.push(it);
    });
    return sortBucketItems(list);
  }

  // FIX #36: Touch & button-friendly column reorder within the same bucket and pin group
  function reorderBucketItemByStep(proj, itemId, filterSecId, delta, nowRef) {
    if (!proj || !proj.items || !proj.items[itemId]) return false;
    var target = proj.items[itemId];
    if (target.deletedAt) return false;
    var scope = filterSecId && filterSecId !== "all" ? filterSecId : "all";
    var peers = getLiveItems(proj, scope).filter(function (x) {
      return x.bucket === target.bucket && Boolean(x.pinned) === Boolean(target.pinned);
    });
    var idx = -1;
    for (var i = 0; i < peers.length; i++) {
      if (peers[i].id === itemId) {
        idx = i;
        break;
      }
    }
    var step = Number(delta) < 0 ? -1 : 1;
    var swapIdx = idx + step;
    if (idx < 0 || swapIdx < 0 || swapIdx >= peers.length) return false;

    var neighbor = peers[swapIdx];
    peers[swapIdx] = target;
    peers[idx] = neighbor;

    var ref = Number(nowRef) > 0 ? Number(nowRef) : trustedNowMs();
    var ts = nextStamp(proj.updatedAt, ref);
    for (var k = 0; k < peers.length; k++) {
      var it = peers[k];
      var nextOrd = (k + 1) * 100;
      if (it.order !== nextOrd || it.id === target.id || it.id === neighbor.id) {
        ts = nextStamp(Math.max(ts, Number(it.updatedAt) || 0), ref);
        it.order = nextOrd;
        it.updatedAt = ts;
      }
    }
    proj.updatedAt = ts;
    return true;
  }

  // FIX #11: Detect untouched auto-created starter projects so new devices never upload "My First Project"
  function isUntouchedStarterProject(proj) {
    if (!proj || proj.deletedAt) return false;
    if (!proj.isStarter) return false;
    if (String(proj.name || "") !== "My First Project" || String(proj.subtitle || "").trim() !== "") {
      return false;
    }
    var liveItems = getLiveItems(proj, "all");
    if (liveItems.length > 0) return false;
    var liveSecs = getLiveSections(proj);
    if (liveSecs.length > 1) return false;
    var liveNotes = getLiveNotes(proj, "all");
    if (liveNotes.length > 1) return false;
    if (liveNotes.length === 1 && String(liveNotes[0].content || "").trim() !== "") return false;
    return true;
  }

  function ensureFallbackSectionIntegrity(proj, refTs) {
    if (!proj || proj.deletedAt) return false;
    var changed = false;
    var ts = Number(refTs) > 0 ? Number(refTs) : trustedNowMs();
    if (!proj.sections || typeof proj.sections !== "object") {
      proj.sections = {};
    }

    var liveSecs = getLiveSections(proj);
    if (liveSecs.length === 0) {
      proj.sections.sec_general = {
        id: "sec_general",
        name: "General",
        order: 10,
        createdAt: proj.createdAt || ts,
        updatedAt: ts,
        deletedAt: 0
      };
      liveSecs = getLiveSections(proj);
      changed = true;
    }

    var validMap = {};
    for (var i = 0; i < liveSecs.length; i++) {
      validMap[liveSecs[i].id] = liveSecs[i];
    }
    var defaultSecId = liveSecs[0].id;

    Object.keys(proj.notes || {}).forEach(function (nid) {
      var n = proj.notes[nid];
      if (!n || n.deletedAt) return;
      if (!n.sectionId || !validMap[n.sectionId]) {
        n.sectionId = defaultSecId;
        changed = true;
      }
    });

    Object.keys(proj.items || {}).forEach(function (iid) {
      var it = proj.items[iid];
      if (!it || it.deletedAt) return;
      if (!it.sectionId || !validMap[it.sectionId]) {
        it.sectionId = defaultSecId;
        changed = true;
      }
    });

    return changed;
  }

  function createStarterProject(name, subtitle, opts) {
    var options = opts || {};
    var t = Number(options.nowMs) > 0 ? Number(options.nowMs) : trustedNowMs();
    var secId = "sec_general";
    var sections = {};
    sections[secId] = {
      id: secId,
      name: "General",
      order: 10,
      createdAt: t,
      updatedAt: t,
      deletedAt: 0
    };
    var noteId = uid("note");
    var notes = {};
    notes[noteId] = {
      id: noteId,
      title: "Main Draft",
      content: "",
      sectionId: secId,
      sectionManual: false,
      history: [],
      createdAt: t,
      updatedAt: t,
      deletedAt: 0
    };
    var proj = {
      id: options.id || uid("proj"),
      name: name || "My First Project",
      subtitle: subtitle || "",
      isStarter: Boolean(options.isAutoStarter),
      sections: sections,
      notes: notes,
      items: {},
      createdAt: t,
      updatedAt: t,
      deletedAt: 0
    };
    var presets = getPresetsApi();
    if (presets && !proj.isStarter) {
      presets.applyPresetToProject(proj, function (prev) { return nextStamp(prev, t); }, false);
    }
    ensureFallbackSectionIntegrity(proj, t);
    return proj;
  }

  function createEmptyVault(opts) {
    var options = opts || {};
    var t = Number(options.nowMs) > 0 ? Number(options.nowMs) : trustedNowMs();
    var p = createStarterProject("My First Project", "", {
      nowMs: t,
      isAutoStarter: options.isAutoStarter !== false
    });
    var projects = {};
    projects[p.id] = p;
    return {
      schema: CURRENT_SCHEMA,
      updatedAt: t,
      projects: projects
    };
  }

  function normalizePriority(val) {
    var s = String(val || "").toLowerCase().trim();
    return PRIORITY_ORDER.indexOf(s) >= 0 ? s : "";
  }

  function normalizeDueDate(val) {
    var s = String(val || "").trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
  }

  function normalizeOrderVal(val) {
    if (val === null || val === undefined || val === "") return null;
    var n = Number(val);
    return Number.isFinite(n) ? n : null;
  }

  // FIX #35 & #48: Prune >30-day tombstones, keep genuine purged stubs wiped, and set purgedAt=0 on
  // live/non-purged entities so #26 unknown-field preservation never copies a stale purgedAt onto a re-import.
  function sanitizeRawVault(raw, nowRef) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || !raw.projects || typeof raw.projects !== "object") {
      return raw;
    }
    var ref = Number(nowRef) > 0 ? Number(nowRef) : trustedNowMs();
    var cutoff = ref - DEFAULT_TRASH_DAYS * 86400000;
    var rootCopy = clonePreserveUnknown(raw);
    var cleanProjects = {};

    Object.keys(raw.projects).forEach(function (pid) {
      var p = raw.projects[pid];
      if (!p || typeof p !== "object" || Array.isArray(p)) return;
      var pUpd = sanitizeTs(p.updatedAt, ref);
      var pDel = sanitizeTs(p.deletedAt, ref);
      if (pDel > 0 && pDel < cutoff) return;
      var pPurged = sanitizeTs(p.purgedAt, ref);
      if (pPurged > 0 && (pDel > 0 || pUpd <= pPurged)) {
        var pStubTs = Math.max(pUpd, pDel, pPurged);
        if (pStubTs < cutoff) return;
        cleanProjects[pid] = {
          id: p.id || pid,
          name: "",
          subtitle: "",
          isStarter: false,
          createdAt: sanitizeTs(p.createdAt, ref),
          updatedAt: pStubTs,
          deletedAt: pDel || pPurged,
          purgedAt: pPurged,
          sections: {},
          notes: {},
          items: {}
        };
        return;
      }

      var pCopy = clonePreserveUnknown(p);
      var cSections = {};
      if (p.sections && typeof p.sections === "object") {
        Object.keys(p.sections).forEach(function (sid) {
          var s = p.sections[sid];
          if (!s || typeof s !== "object" || Array.isArray(s)) return;
          var sUpd = sanitizeTs(s.updatedAt, ref);
          var sDel = sanitizeTs(s.deletedAt, ref);
          if (sDel > 0 && sDel < cutoff) return;
          var sPurged = sanitizeTs(s.purgedAt, ref);
          if (sPurged > 0 && (sDel > 0 || sUpd <= sPurged)) {
            var sStubTs = Math.max(sUpd, sDel, sPurged);
            if (sStubTs < cutoff) return;
            cSections[sid] = {
              id: s.id || sid,
              name: "",
              order: 9999,
              createdAt: sanitizeTs(s.createdAt, ref),
              updatedAt: sStubTs,
              deletedAt: sDel || sPurged,
              purgedAt: sPurged
            };
            return;
          }
          var sCopy = clonePreserveUnknown(s);
          sCopy.id = s.id || sid;
          sCopy.name = String(s.name || "General");
          sCopy.order = Number.isFinite(Number(s.order)) ? Number(s.order) : 10;
          sCopy.createdAt = sanitizeTs(s.createdAt, ref);
          sCopy.updatedAt = sUpd;
          sCopy.deletedAt = sDel;
          sCopy.purgedAt = 0;
          cSections[sid] = sCopy;
        });
      }

      var cNotes = {};
      if (p.notes && typeof p.notes === "object") {
        Object.keys(p.notes).forEach(function (nid) {
          var n = p.notes[nid];
          if (!n || typeof n !== "object" || Array.isArray(n)) return;
          var nUpd = sanitizeTs(n.updatedAt, ref);
          var nDel = sanitizeTs(n.deletedAt, ref);
          if (nDel > 0 && nDel < cutoff) return;
          var nPurged = sanitizeTs(n.purgedAt, ref);
          if (nPurged > 0 && (nDel > 0 || nUpd <= nPurged)) {
            var nStubTs = Math.max(nUpd, nDel, nPurged);
            if (nStubTs < cutoff) return;
            cNotes[nid] = {
              id: n.id || nid,
              title: "",
              content: "",
              sectionId: "",
              sectionManual: false,
              history: [],
              createdAt: sanitizeTs(n.createdAt, ref),
              updatedAt: nStubTs,
              deletedAt: nDel || nPurged,
              purgedAt: nPurged
            };
            return;
          }
          var nCopy = clonePreserveUnknown(n);
          nCopy.id = n.id || nid;
          nCopy.title = n.title;
          nCopy.content = n.content;
          nCopy.sectionId = String(n.sectionId || "");
          nCopy.sectionManual = Boolean(n.sectionManual);
          nCopy.history = normalizeHistoryArray(n.history, ref);
          nCopy.createdAt = sanitizeTs(n.createdAt, ref);
          nCopy.updatedAt = nUpd;
          nCopy.deletedAt = nDel;
          nCopy.purgedAt = 0;
          cNotes[nid] = nCopy;
        });
      }

      var cItems = {};
      if (p.items && typeof p.items === "object") {
        Object.keys(p.items).forEach(function (iid) {
          var it = p.items[iid];
          if (!it || typeof it !== "object" || Array.isArray(it)) return;
          var iUpd = sanitizeTs(it.updatedAt, ref);
          var iDel = sanitizeTs(it.deletedAt, ref);
          if (iDel > 0 && iDel < cutoff) return;
          var iPurged = sanitizeTs(it.purgedAt, ref);
          if (iPurged > 0 && (iDel > 0 || iUpd <= iPurged)) {
            var iStubTs = Math.max(iUpd, iDel, iPurged);
            if (iStubTs < cutoff) return;
            cItems[iid] = {
              id: it.id || iid,
              title: "",
              bucket: "idea",
              notes: "",
              sectionId: "",
              sectionManual: false,
              priority: "",
              pinned: false,
              dueDate: "",
              order: null,
              createdAt: sanitizeTs(it.createdAt, ref),
              updatedAt: iStubTs,
              deletedAt: iDel || iPurged,
              purgedAt: iPurged
            };
            return;
          }
          var iCopy = clonePreserveUnknown(it);
          iCopy.id = it.id || iid;
          iCopy.title = it.title;
          iCopy.bucket = it.bucket;
          iCopy.notes = it.notes;
          iCopy.sectionId = String(it.sectionId || "");
          iCopy.sectionManual = Boolean(it.sectionManual);
          iCopy.priority = normalizePriority(it.priority);
          iCopy.pinned = Boolean(it.pinned);
          iCopy.dueDate = normalizeDueDate(it.dueDate);
          iCopy.order = normalizeOrderVal(it.order);
          iCopy.createdAt = sanitizeTs(it.createdAt, ref);
          iCopy.updatedAt = iUpd;
          iCopy.deletedAt = iDel;
          iCopy.purgedAt = 0;
          cItems[iid] = iCopy;
        });
      }

      pCopy.id = p.id || pid;
      pCopy.name = p.name;
      pCopy.subtitle = p.subtitle;
      pCopy.isStarter = Boolean(p.isStarter);
      pCopy.createdAt = sanitizeTs(p.createdAt, ref);
      pCopy.updatedAt = pUpd;
      pCopy.deletedAt = pDel;
      pCopy.purgedAt = 0;
      pCopy.sections = cSections;
      pCopy.notes = cNotes;
      pCopy.items = cItems;
      cleanProjects[pid] = pCopy;
    });

    rootCopy.schema = Math.max(CURRENT_SCHEMA, Number(raw.schema) || CURRENT_SCHEMA);
    rootCopy.updatedAt = sanitizeTs(raw.updatedAt, ref) || ref;
    rootCopy.projects = cleanProjects;
    return rootCopy;
  }

  function normalizeVault(rawV, nowRef) {
    var ref = Number(nowRef) > 0 ? Number(nowRef) : trustedNowMs();
    var v = sanitizeRawVault(rawV, ref);
    if (!v || typeof v !== "object" || Array.isArray(v) || !v.projects || typeof v.projects !== "object") {
      return createEmptyVault({ nowMs: ref, isAutoStarter: true });
    }

    var out = clonePreserveUnknown(v);
    out.schema = Math.max(CURRENT_SCHEMA, Number(v.schema) || CURRENT_SCHEMA);
    out.updatedAt = sanitizeTs(v.updatedAt, ref) || ref;
    out.projects = {};

    var presets = getPresetsApi();

    Object.keys(v.projects).forEach(function (pid) {
      var p = v.projects[pid];
      if (!p || typeof p !== "object") return;
      if (p.purgedAt) {
        out.projects[pid] = clonePreserveUnknown(p);
        return;
      }
      var pOut = clonePreserveUnknown(p);

      var normSections = {};
      if (p.sections && typeof p.sections === "object") {
        Object.keys(p.sections).forEach(function (sid) {
          var s = p.sections[sid];
          if (!s || typeof s !== "object") return;
          if (s.purgedAt) {
            normSections[sid] = clonePreserveUnknown(s);
            return;
          }
          var sOut = clonePreserveUnknown(s);
          sOut.id = s.id || sid;
          sOut.name = String(s.name || "General");
          sOut.order = Number.isFinite(Number(s.order)) ? Number(s.order) : 10;
          sOut.createdAt = sanitizeTs(s.createdAt, ref);
          sOut.updatedAt = sanitizeTs(s.updatedAt, ref);
          sOut.deletedAt = sanitizeTs(s.deletedAt, ref);
          normSections[sid] = sOut;
        });
      }

      var normNotes = {};
      if (p.notes && typeof p.notes === "object") {
        Object.keys(p.notes).forEach(function (nid) {
          var n = p.notes[nid];
          if (!n || typeof n !== "object") return;
          if (n.purgedAt) {
            normNotes[nid] = clonePreserveUnknown(n);
            return;
          }
          var nOut = clonePreserveUnknown(n);
          nOut.id = n.id || nid;
          nOut.title = String(n.title || "Draft");
          nOut.content = String(n.content || "");
          nOut.sectionId = String(n.sectionId || "");
          nOut.sectionManual = Boolean(n.sectionManual);
          nOut.history = normalizeHistoryArray(n.history, ref);
          nOut.createdAt = sanitizeTs(n.createdAt, ref);
          nOut.updatedAt = sanitizeTs(n.updatedAt, ref);
          nOut.deletedAt = sanitizeTs(n.deletedAt, ref);
          normNotes[nid] = nOut;
        });
      }

      var liveNotes = Object.keys(normNotes).filter(function (nid) {
        return !normNotes[nid].deletedAt;
      });
      if (liveNotes.length === 0 && !p.deletedAt) {
        var freshId = uid("note");
        normNotes[freshId] = {
          id: freshId,
          title: "Main Draft",
          content: "",
          sectionId: "",
          sectionManual: false,
          history: [],
          createdAt: ref,
          updatedAt: ref,
          deletedAt: 0
        };
      }

      var normItems = {};
      if (p.items && typeof p.items === "object") {
        Object.keys(p.items).forEach(function (iid) {
          var it = p.items[iid];
          if (!it || typeof it !== "object") return;
          if (it.purgedAt) {
            normItems[iid] = clonePreserveUnknown(it);
            return;
          }
          var b = BUCKET_ORDER.indexOf(it.bucket) >= 0 ? it.bucket : "idea";
          var iOut = clonePreserveUnknown(it);
          iOut.id = it.id || iid;
          iOut.title = String(it.title || "Untitled");
          iOut.bucket = b;
          iOut.notes = String(it.notes || "");
          iOut.sectionId = String(it.sectionId || "");
          iOut.sectionManual = Boolean(it.sectionManual);
          iOut.priority = normalizePriority(it.priority);
          iOut.pinned = Boolean(it.pinned);
          iOut.dueDate = normalizeDueDate(it.dueDate);
          iOut.order = normalizeOrderVal(it.order);
          iOut.createdAt = sanitizeTs(it.createdAt, ref);
          iOut.updatedAt = sanitizeTs(it.updatedAt, ref);
          iOut.deletedAt = sanitizeTs(it.deletedAt, ref);
          normItems[iid] = iOut;
        });
      }

      pOut.id = p.id || pid;
      pOut.name = String(p.name || "Untitled Project");
      pOut.subtitle = String(p.subtitle || "");
      pOut.isStarter = Boolean(p.isStarter);
      pOut.sections = normSections;
      pOut.notes = normNotes;
      pOut.items = normItems;
      pOut.createdAt = sanitizeTs(p.createdAt, ref);
      pOut.updatedAt = sanitizeTs(p.updatedAt, ref);
      pOut.deletedAt = sanitizeTs(p.deletedAt, ref);

      if (pOut.isStarter && !isUntouchedStarterProject(pOut)) {
        pOut.isStarter = false;
      }

      if (!pOut.deletedAt) {
        if (presets && !pOut.isStarter) {
          presets.applyPresetToProject(
            pOut,
            function (prev) { return nextStamp(prev, ref); },
            false
          );
        }
        ensureFallbackSectionIntegrity(pOut, ref);
      }

      out.projects[pid] = pOut;
    });

    var liveProjects = getLiveProjectsFrom(out);
    if (liveProjects.length === 0) {
      var starter = createStarterProject("My First Project", "", {
        nowMs: ref,
        isAutoStarter: true
      });
      out.projects[starter.id] = starter;
    }
    return out;
  }

  // ---------------- Conflict-Safe Per-Entity Merge ----------------
  function pickNewer(a, b) {
    if (!a) return clonePreserveUnknown(b);
    if (!b) return clonePreserveUnknown(a);
    var bWins = (Number(b.updatedAt) || 0) > (Number(a.updatedAt) || 0);
    return bWins ? mergeUnknownFields(a, b) : mergeUnknownFields(b, a);
  }

  // FIX #9 & #26: Only inherit loser's sectionId when winner genuinely omitted sectionId (""),
  // NEVER when the user moved an item or note to "sec_general".
  function pickNewerWithSection(a, b) {
    if (!a) return clonePreserveUnknown(b);
    if (!b) return clonePreserveUnknown(a);
    var bWins = (Number(b.updatedAt) || 0) > (Number(a.updatedAt) || 0);
    var win = bWins ? b : a;
    var lose = bWins ? a : b;
    var copy = mergeUnknownFields(lose, win);
    if (!copy.sectionId && lose.sectionId) {
      copy.sectionId = lose.sectionId;
      copy.sectionManual = Boolean(lose.sectionManual);
    }
    return copy;
  }

  function mergeNoteHistories(hA, hB, ref) {
    var combined = (Array.isArray(hA) ? hA : []).concat(Array.isArray(hB) ? hB : []);
    if (combined.length === 0) return [];
    combined.sort(function (x, y) {
      return (Number(x && x.ts) || 0) - (Number(y && y.ts) || 0);
    });
    var dedup = [];
    for (var i = 0; i < combined.length; i++) {
      var cur = combined[i];
      if (!cur || typeof cur !== "object") continue;
      var txt = String(cur.content || "");
      if (!txt.trim()) continue;
      if (dedup.length > 0 && dedup[dedup.length - 1].content === txt) continue;
      dedup.push({
        ts: sanitizeTs(cur.ts, ref) || ref,
        title: String(cur.title || "Draft"),
        content: txt
      });
    }
    if (dedup.length > MAX_NOTE_HISTORY) {
      dedup = dedup.slice(dedup.length - MAX_NOTE_HISTORY);
    }
    return dedup;
  }

  // FIX #42: Compact dual-32-bit hash for sync baseline (stores zero raw note text)
  function hashNoteText(str) {
    var s = String(str == null ? "" : str);
    var h1 = 2166136261 >>> 0;
    var h2 = 5381 >>> 0;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 16777619) >>> 0;
      h2 = (Math.imul(h2, 33) ^ ch) >>> 0;
    }
    return "h_" + h1.toString(36) + "_" + h2.toString(36) + "_" + s.length;
  }

  function noteHistoryContainsContent(noteObj, targetTxt) {
    if (!noteObj || !Array.isArray(noteObj.history)) return false;
    for (var i = 0; i < noteObj.history.length; i++) {
      var h = noteObj.history[i];
      if (h && String(h.content || "") === targetTxt) return true;
    }
    return false;
  }

  function isNoteUneditedSinceCreate(noteObj) {
    var u = Number(noteObj && noteObj.updatedAt) || 0;
    var c = Number(noteObj && noteObj.createdAt) || 0;
    return u > 0 && c > 0 && u <= c;
  }

  // FIX #4 & #46: Pure 3-minute cryptographic OAuth state nonce check
  function validateOAuthStateNonce(pendingRec, incomingState, nowRef) {
    if (!pendingRec || typeof pendingRec !== "object") return false;
    var cleanIn = String(incomingState || "").trim();
    var expected = String(pendingRec.state || "").trim();
    var exp = Number(pendingRec.expiresAt) || 0;
    var now = Number(nowRef) > 0 ? Number(nowRef) : Date.now();
    if (!cleanIn || !expected || cleanIn.length < 16) return false;
    if (now > exp) return false;
    return cleanIn === expected;
  }

  // FIX #34 & #46: Block all actions behind App Lock screen except PIN and Biometric unlock
  var LOCK_ALLOWED_ACTIONS = { "unlock-pin": 1, "unlock-biometric": 1 };
  function isActionAllowedWhenLocked(isLocked, actionName) {
    if (!isLocked) return true;
    return Boolean(LOCK_ALLOWED_ACTIONS[String(actionName || "")]);
  }

  // FIX #45: Metadata-only Watch Folder signature & unseen filter (skips reading seen multi-MB JSONs)
  function buildWatchedFileSig(meta) {
    if (!meta || typeof meta !== "object") return "";
    var p = String(meta.path || "");
    if (!p) return "";
    var m = Number(meta.modifiedMs) || 0;
    var sz = Number(meta.sizeBytes);
    return Number.isFinite(sz) && sz > 0 ? p + "::" + m + "::" + sz : p + "::" + m;
  }

  function isWatchedFileSeen(seenMap, meta) {
    if (!seenMap || typeof seenMap !== "object" || !meta || !meta.path) return false;
    var fullSig = buildWatchedFileSig(meta);
    var legacySig = String(meta.path) + "::" + (Number(meta.modifiedMs) || 0);
    return Boolean(seenMap[fullSig] || seenMap[legacySig]);
  }

  function filterUnseenWatchMeta(filesMeta, seenMap) {
    if (!Array.isArray(filesMeta) || filesMeta.length === 0) return [];
    var out = [];
    for (var i = 0; i < filesMeta.length; i++) {
      var f = filesMeta[i];
      if (!f || !f.path) continue;
      if (isWatchedFileSeen(seenMap, f)) continue;
      out.push(f);
    }
    return out;
  }

  // FIX #40: Parse & sanitize Android cold-start/warm-start shared payload
  function parsePendingSharePayload(rawInput) {
    if (!rawInput) return null;
    var obj = rawInput;
    if (typeof rawInput === "string") {
      var trimmed = rawInput.trim();
      if (!trimmed) return null;
      try {
        obj = JSON.parse(trimmed);
      } catch (e) {
        return null;
      }
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
    var title = String(obj.title || "").trim();
    var text = String(obj.text || "").trim();
    if (!title && !text) return null;
    return { title: title, text: text };
  }

  // FIX #44: Select native Android BiometricPrompt vs. verified platform WebAuthn vs. hidden
  function evaluateBiometricCapability(env) {
    var e = env || {};
    if (e.hasNativeBridge) {
      return {
        supported: Boolean(e.nativeCanAuth),
        mode: e.nativeCanAuth ? "native_android" : "none"
      };
    }
    if (e.isCapacitorApk) {
      return { supported: false, mode: "none" };
    }
    if (e.hasWebAuthn && e.platformAuthAvailable) {
      return { supported: true, mode: "webauthn" };
    }
    return { supported: false, mode: "none" };
  }

  // FIX #43 & #46: Portable WebCrypto PBKDF2-SHA256 & AES-256-GCM helpers (Browser + Node 20+)
  function getWebCrypto() {
    var c = (typeof window !== "undefined" && window.crypto) || (typeof globalThis !== "undefined" && globalThis.crypto) || null;
    if (!c && typeof require === "function") {
      try { c = require("crypto").webcrypto; } catch (e) {}
    }
    if (!c || !c.subtle) {
      throw new Error("WebCrypto SubtleCrypto unavailable");
    }
    return c;
  }

  function bytesToB64(bytes) {
    var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (typeof window !== "undefined" && typeof window.btoa === "function") {
      var bin = "";
      for (var i = 0; i < u8.length; i++) {
        bin += String.fromCharCode(u8[i]);
      }
      return window.btoa(bin);
    }
    return Buffer.from(u8).toString("base64");
  }

  function b64ToBytes(b64) {
    var clean = String(b64 || "");
    if (typeof window !== "undefined" && typeof window.atob === "function") {
      var bin = window.atob(clean);
      var out = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) {
        out[i] = bin.charCodeAt(i);
      }
      return out;
    }
    return new Uint8Array(Buffer.from(clean, "base64"));
  }

  function derivePbkdf2Bits(secretStr, saltBytes, iterations) {
    var wc = getWebCrypto();
    var enc = new TextEncoder();
    return wc.subtle
      .importKey("raw", enc.encode(String(secretStr)), { name: "PBKDF2" }, false, ["deriveBits", "deriveKey"])
      .then(function (baseKey) {
        return wc.subtle.deriveBits(
          { name: "PBKDF2", salt: saltBytes, iterations: iterations || 120000, hash: "SHA-256" },
          baseKey,
          256
        );
      })
      .then(function (buf) {
        return new Uint8Array(buf);
      });
  }

  function deriveAesGcmKey(passphrase, saltBytes, iterations) {
    var wc = getWebCrypto();
    var enc = new TextEncoder();
    return wc.subtle
      .importKey("raw", enc.encode(String(passphrase)), { name: "PBKDF2" }, false, ["deriveKey"])
      .then(function (baseKey) {
        return wc.subtle.deriveKey(
          { name: "PBKDF2", salt: saltBytes, iterations: iterations || 150000, hash: "SHA-256" },
          baseKey,
          { name: "AES-GCM", length: 256 },
          false,
          ["encrypt", "decrypt"]
        );
      });
  }

  function encryptVaultPayload(vaultObj, passphrase, iterOverride) {
    if (!passphrase) return Promise.reject(new Error("Missing cloud encryption password"));
    var wc = getWebCrypto();
    var salt = new Uint8Array(16);
    var iv = new Uint8Array(12);
    wc.getRandomValues(salt);
    wc.getRandomValues(iv);
    var iter = Number(iterOverride) >= 10000 ? Number(iterOverride) : 150000;
    var plainBytes = new TextEncoder().encode(JSON.stringify(vaultObj));
    return deriveAesGcmKey(passphrase, salt, iter)
      .then(function (aesKey) {
        return wc.subtle.encrypt({ name: "AES-GCM", iv: iv }, aesKey, plainBytes);
      })
      .then(function (cipherBuf) {
        return {
          schema: CURRENT_SCHEMA,
          encrypted: true,
          alg: "AES-256-GCM-PBKDF2-SHA256",
          iter: iter,
          salt: bytesToB64(salt),
          iv: bytesToB64(iv),
          ct: bytesToB64(new Uint8Array(cipherBuf)),
          updatedAt: Number(vaultObj && vaultObj.updatedAt) || trustedNowMs()
        };
      });
  }

  function decryptVaultPayload(encObj, passphrase) {
    if (!encObj || !encObj.encrypted || !encObj.salt || !encObj.iv || !encObj.ct) {
      return Promise.reject(new Error("Malformed encrypted cloud payload"));
    }
    if (!passphrase) {
      return Promise.reject(new Error("Missing cloud encryption password"));
    }
    var wc = getWebCrypto();
    var salt = b64ToBytes(encObj.salt);
    var iv = b64ToBytes(encObj.iv);
    var ct = b64ToBytes(encObj.ct);
    var iter = Number(encObj.iter) >= 10000 ? Number(encObj.iter) : 150000;
    return deriveAesGcmKey(passphrase, salt, iter)
      .then(function (aesKey) {
        return wc.subtle.decrypt({ name: "AES-GCM", iv: iv }, aesKey, ct);
      })
      .then(function (plainBuf) {
        var jsonStr = new TextDecoder().decode(new Uint8Array(plainBuf));
        return JSON.parse(jsonStr);
      });
  }

  // FIX #7, #8 & #46: Pure focused-editor reconciliation after remote sync
  function reconcileOpenEditorState(vaultObj, prevEditorSnap, currentEditorText, fallbackSecId, nowRef) {
    if (!vaultObj || !vaultObj.projects || !prevEditorSnap || !prevEditorSnap.noteId) {
      return { outcome: "none" };
    }
    var ref = Number(nowRef) > 0 ? Number(nowRef) : trustedNowMs();
    var proj = prevEditorSnap.projId && vaultObj.projects[prevEditorSnap.projId];
    if (!proj || proj.deletedAt) return { outcome: "none" };

    var curText = String(currentEditorText == null ? "" : currentEditorText);
    var liveNote = proj.notes && proj.notes[prevEditorSnap.noteId];

    if (!liveNote || liveNote.deletedAt) {
      if (!prevEditorSnap.dirty) {
        return { outcome: "note_gone_clean", projId: proj.id };
      }
      var recStamp = nextStamp(proj.updatedAt, ref);
      var liveSecs = getLiveSections(proj);
      var defaultSec = fallbackSecId || (liveSecs.length > 0 ? liveSecs[0].id : "sec_general");
      var secId =
        liveNote &&
        liveNote.sectionId &&
        proj.sections &&
        proj.sections[liveNote.sectionId] &&
        !proj.sections[liveNote.sectionId].deletedAt
          ? liveNote.sectionId
          : defaultSec;
      var recId = uid("note");
      var baseTitle = liveNote && liveNote.title ? liveNote.title : "Draft";
      proj.notes[recId] = {
        id: recId,
        title: baseTitle + " (Recovered)",
        content: curText,
        sectionId: secId,
        sectionManual: true,
        history: [],
        createdAt: recStamp,
        updatedAt: recStamp,
        deletedAt: 0
      };
      proj.updatedAt = recStamp;
      return {
        outcome: "recovered_deleted",
        projId: proj.id,
        noteId: recId,
        content: curText,
        updatedAt: recStamp
      };
    }

    if (String(liveNote.content || "") !== curText) {
      if (!prevEditorSnap.dirty) {
        return {
          outcome: "update_clean_editor",
          projId: proj.id,
          noteId: liveNote.id,
          content: String(liveNote.content || ""),
          updatedAt: Number(liveNote.updatedAt) || ref
        };
      }
      var cTs = nextStamp(Math.max(Number(proj.updatedAt) || 0, Number(liveNote.updatedAt) || 0), ref);
      var conflictId = liveNote.id + "_conflict_" + cTs;
      proj.notes[conflictId] = {
        id: conflictId,
        title: String(liveNote.title || "Draft") + " (Cloud Version)",
        content: String(liveNote.content || ""),
        sectionId: liveNote.sectionId || fallbackSecId || "sec_general",
        sectionManual: true,
        conflictOf: liveNote.id,
        history: [],
        createdAt: cTs,
        updatedAt: cTs,
        deletedAt: 0
      };
      pushNoteHistory(liveNote, liveNote.title, liveNote.content, liveNote.updatedAt);
      liveNote.content = curText;
      liveNote.updatedAt = cTs + 1;
      proj.updatedAt = cTs + 1;
      return {
        outcome: "kept_both_versions",
        projId: proj.id,
        noteId: liveNote.id,
        conflictNoteId: conflictId,
        content: curText,
        updatedAt: cTs + 1
      };
    }

    return { outcome: "unchanged", projId: proj.id, noteId: liveNote.id };
  }

  // FIX #12 & #32: Pure account-link & account-switch safety policy
  function evaluateAccountSwitchMode(vaultOwner, incomingSession, localHasEdits) {
    if (!incomingSession || !incomingSession.uid) {
      return {
        mode: "invalid",
        primaryAction: "cancel",
        requireBackupBeforeCloudOnly: false,
        preserveLocalIfCloudEmpty: false
      };
    }
    var hasEdits = Boolean(localHasEdits);
    if (vaultOwner && vaultOwner.uid && vaultOwner.uid === incomingSession.uid) {
      return {
        mode: "same_owner",
        primaryAction: "merge",
        requireBackupBeforeCloudOnly: false,
        preserveLocalIfCloudEmpty: true
      };
    }
    if (vaultOwner && vaultOwner.uid && vaultOwner.uid !== incomingSession.uid) {
      return {
        mode: "different_owner",
        primaryAction: "cloud_only",
        requireBackupBeforeCloudOnly: hasEdits,
        preserveLocalIfCloudEmpty: false
      };
    }
    return {
      mode: "first_link",
      primaryAction: hasEdits ? "merge" : "cloud_only",
      requireBackupBeforeCloudOnly: hasEdits,
      preserveLocalIfCloudEmpty: hasEdits
    };
  }

  function extractNotesBaseMap(vaultObj) {
    var map = {};
    if (!vaultObj || !vaultObj.projects) return map;
    Object.keys(vaultObj.projects).forEach(function (pid) {
      var p = vaultObj.projects[pid];
      if (!p || !p.notes) return;
      Object.keys(p.notes).forEach(function (nid) {
        var n = p.notes[nid];
        if (!n) return;
        map[pid + "::" + nid] = {
          hash: hashNoteText(n.content),
          updatedAt: Number(n.updatedAt) || 0
        };
      });
    });
    return map;
  }

  // FIX #11, #13, #26: Per-entity merge with starter suppression, unknown-field preservation,
  // and automatic conflict-copy creation when two devices edit the same note concurrently.
  function mergeVaults(localV, remoteV, opts) {
    var options = opts || {};
    var ref = Number(options.nowMs) > 0 ? Number(options.nowMs) : trustedNowMs();
    var baseNotes = options.baseNotes && typeof options.baseNotes === "object" ? options.baseNotes : null;
    var loc = normalizeVault(localV, ref);

    if (!remoteV || typeof remoteV !== "object" || Array.isArray(remoteV) || !remoteV.projects) {
      return { merged: loc, conflicts: [], changedLocal: false, shouldPush: true };
    }

    var rem = sanitizeRawVault(remoteV, ref);
    var conflicts = [];
    var outProjects = {};
    var allPids = {};
    Object.keys(loc.projects || {}).forEach(function (k) { allPids[k] = true; });
    Object.keys(rem.projects || {}).forEach(function (k) { allPids[k] = true; });

    // FIX #11: Determine if either side already has real (non-starter) live projects
    var hasRealProject = false;
    Object.keys(allPids).forEach(function (pid) {
      var lp = loc.projects[pid];
      var rp = rem.projects[pid];
      if (lp && !lp.deletedAt && !isUntouchedStarterProject(lp)) hasRealProject = true;
      if (rp && !rp.deletedAt) {
        var rpNormCheck = clonePreserveUnknown(rp);
        if (!isUntouchedStarterProject(rpNormCheck)) hasRealProject = true;
      }
    });

    Object.keys(allPids).forEach(function (pid) {
      var lp = loc.projects[pid];
      var rp = rem.projects[pid];

      if (hasRealProject) {
        if (lp && !rp && isUntouchedStarterProject(lp)) return;
        if (rp && !lp && isUntouchedStarterProject(rp)) return;
      }

      if (lp && !rp) {
        outProjects[pid] = lp;
        return;
      }
      if (rp && !lp) {
        outProjects[pid] = rp;
        return;
      }

      var top = pickNewer(lp, rp);

      var mergedSections = {};
      var sIds = {};
      Object.keys(lp.sections || {}).forEach(function (k) { sIds[k] = true; });
      Object.keys(rp.sections || {}).forEach(function (k) { sIds[k] = true; });
      Object.keys(sIds).forEach(function (sid) {
        mergedSections[sid] = pickNewer(lp.sections && lp.sections[sid], rp.sections && rp.sections[sid]);
      });

      var mergedNotes = {};
      var nIds = {};
      Object.keys(lp.notes || {}).forEach(function (k) { nIds[k] = true; });
      Object.keys(rp.notes || {}).forEach(function (k) { nIds[k] = true; });

      Object.keys(nIds).forEach(function (nid) {
        var ln = lp.notes && lp.notes[nid];
        var rn = rp.notes && rp.notes[nid];
        var chosen = pickNewerWithSection(ln, rn);
        if (ln && rn) {
          chosen.history = mergeNoteHistories(ln.history, rn.history, ref);
        }

        // FIX #13 & #42: Hash-based 3-way divergence + history-ancestry guard (zero bogus conflict tabs)
        if (ln && rn && !ln.deletedAt && !rn.deletedAt) {
          var lTxt = String(ln.content || "");
          var rTxt = String(rn.content || "");
          if (lTxt.trim() !== "" && rTxt.trim() !== "" && lTxt !== rTxt) {
            var baseKey = pid + "::" + nid;
            var rWinsPrelim = (Number(rn.updatedAt) || 0) > (Number(ln.updatedAt) || 0);
            var prelimLoser = rWinsPrelim ? ln : rn;
            var prelimWinner = rWinsPrelim ? rn : ln;
            var isDivergent = false;
            if (
              noteHistoryContainsContent(prelimWinner, String(prelimLoser.content || "")) ||
              (isNoteUneditedSinceCreate(prelimLoser) &&
                (Number(prelimWinner.updatedAt) || 0) > (Number(prelimLoser.updatedAt) || 0))
            ) {
              isDivergent = false;
            } else if (baseNotes) {
              var bEntry = baseNotes[baseKey];
              if (bEntry) {
                var bHash = bEntry.hash || hashNoteText(bEntry.content || "");
                isDivergent = hashNoteText(lTxt) !== bHash && hashNoteText(rTxt) !== bHash;
              } else {
                isDivergent = true;
              }
            } else if (options.detectUntrackedNoteConflicts) {
              isDivergent = true;
            } else {
              pushNoteHistory(chosen, prelimLoser.title, prelimLoser.content, prelimLoser.updatedAt);
            }

            if (isDivergent) {
              var rWins = (Number(rn.updatedAt) || 0) > (Number(ln.updatedAt) || 0);
              var loser = rWins ? ln : rn;
              var winner = rWins ? rn : ln;
              pushNoteHistory(chosen, loser.title, loser.content, loser.updatedAt);

              var dupExists = Object.keys(lp.notes || {}).concat(Object.keys(rp.notes || {})).some(function (existingId) {
                var cand = (lp.notes && lp.notes[existingId]) || (rp.notes && rp.notes[existingId]);
                return cand && !cand.deletedAt && cand.conflictOf === nid && String(cand.content || "") === String(loser.content || "");
              });

              if (!dupExists) {
                var cStamp = Number(loser.updatedAt) || ref;
                var conflictId = nid + "_conflict_" + cStamp;
                mergedNotes[conflictId] = {
                  id: conflictId,
                  title: String(loser.title || "Note") + " (Conflict Copy)",
                  content: String(loser.content || ""),
                  sectionId: chosen.sectionId || winner.sectionId || loser.sectionId || "",
                  sectionManual: true,
                  conflictOf: nid,
                  history: [],
                  createdAt: cStamp,
                  updatedAt: nextStamp(Math.max(Number(winner.updatedAt) || 0, ref), ref),
                  deletedAt: 0
                };
                conflicts.push({
                  projId: pid,
                  noteId: nid,
                  conflictNoteId: conflictId,
                  title: String(winner.title || "Note")
                });
              }
            }
          }
        }

        mergedNotes[nid] = chosen;
      });

      var mergedItems = {};
      var iIds = {};
      Object.keys(lp.items || {}).forEach(function (k) { iIds[k] = true; });
      Object.keys(rp.items || {}).forEach(function (k) { iIds[k] = true; });
      Object.keys(iIds).forEach(function (iid) {
        mergedItems[iid] = pickNewerWithSection(lp.items && lp.items[iid], rp.items && rp.items[iid]);
      });

      var pMerged = mergeUnknownFields(
        (Number(rp.updatedAt) || 0) > (Number(lp.updatedAt) || 0) ? lp : rp,
        top
      );
      var minCreated = Math.min(lp.createdAt || top.createdAt || 0, rp.createdAt || top.createdAt || 0);
      pMerged.id = pid;
      pMerged.name = top.name;
      pMerged.subtitle = top.subtitle;
      pMerged.isStarter = Boolean(lp.isStarter && rp.isStarter);
      pMerged.createdAt = minCreated > 0 ? minCreated : ref;
      pMerged.updatedAt = Math.max(Number(lp.updatedAt) || 0, Number(rp.updatedAt) || 0);
      pMerged.deletedAt = Number(top.deletedAt) || 0;
      pMerged.sections = mergedSections;
      pMerged.notes = mergedNotes;
      pMerged.items = mergedItems;

      outProjects[pid] = pMerged;
    });

    var rootBase = mergeUnknownFields(rem, loc);
    rootBase.schema = Math.max(CURRENT_SCHEMA, Number(loc.schema) || 1, Number(rem.schema) || 1);
    rootBase.updatedAt = Math.max(Number(loc.updatedAt) || 0, Number(rem.updatedAt) || 0, ref);
    rootBase.projects = outProjects;

    var merged = normalizeVault(rootBase, ref);
    var localChanged = vaultContentFingerprint(merged) !== vaultContentFingerprint(loc);
    return {
      merged: merged,
      conflicts: conflicts,
      localChanged: localChanged,
      shouldPush: true
    };
  }

  // ---------------- Deterministic Vault Fingerprint & ETag Sync Engine (#14, #17) ----------------
  function canonicalSortValue(val) {
    if (val === null || typeof val !== "object") return val;
    if (Array.isArray(val)) return val.map(canonicalSortValue);
    var sorted = {};
    Object.keys(val)
      .sort()
      .forEach(function (k) {
        sorted[k] = canonicalSortValue(val[k]);
      });
    return sorted;
  }

  function vaultContentFingerprint(vaultObj) {
    if (!vaultObj || typeof vaultObj !== "object") return "";
    var copy = clonePreserveUnknown(vaultObj);
    delete copy.updatedAt;
    return JSON.stringify(canonicalSortValue(copy));
  }

  // FIX #14 & #17: ETag optimistic-concurrency sync with 304/unchanged skip and automatic 412 retry
  function runEtagSyncEngine(params) {
    var maxRetries = Number(params.maxRetries) > 0 ? Number(params.maxRetries) : 3;
    var forcePut = Boolean(params.forcePut);

    function attemptStep(attempt) {
      var refNow = Number(params.nowMs) > 0 ? Number(params.nowMs) : trustedNowMs();
      var localBefore = normalizeVault(params.getLocalVault(), refNow);
      var localFpBefore = vaultContentFingerprint(localBefore);
      var localDirty =
        forcePut || !params.lastSyncedFingerprint || localFpBefore !== params.lastSyncedFingerprint;

      var getHeaders = { "X-Firebase-ETag": "true" };
      if (!forcePut && !localDirty && params.lastSyncedEtag && attempt === 0) {
        getHeaders["If-None-Match"] = params.lastSyncedEtag;
      }

      return params.httpGet(getHeaders).then(function (getRes) {
        if (getRes.status === 304) {
          return {
            skippedPut: true,
            localChanged: false,
            etag: getRes.etag || params.lastSyncedEtag || null,
            fingerprint: localFpBefore,
            baseNotes: params.baseNotes || extractNotesBaseMap(localBefore),
            conflicts: [],
            attempts: attempt + 1
          };
        }

        if (getRes.status < 200 || getRes.status >= 300) {
          var readErr = new Error("Cloud read HTTP " + getRes.status);
          readErr.status = getRes.status;
          throw readErr;
        }

        var remoteData = getRes.data;
        var remoteEtag = getRes.etag || null;
        var mergeNow = Number(params.nowMs) > 0 ? Number(params.nowMs) : trustedNowMs();
        var latestLocal = normalizeVault(params.getLocalVault(), mergeNow);

        var mergeRes = mergeVaults(latestLocal, remoteData, {
          nowMs: mergeNow,
          baseNotes: params.baseNotes || null,
          detectUntrackedNoteConflicts: Boolean(params.detectUntrackedNoteConflicts)
        });
        var mergedVault = mergeRes.merged;
        var mergedFp = vaultContentFingerprint(mergedVault);
        var didLocalChange = mergedFp !== vaultContentFingerprint(latestLocal);

        params.setLocalVault(mergedVault, {
          localChanged: didLocalChange,
          conflicts: mergeRes.conflicts
        });

        var remoteHasProjects = Boolean(
          remoteData && typeof remoteData === "object" && remoteData.projects
        );
        var remoteFp = remoteHasProjects
          ? vaultContentFingerprint(normalizeVault(remoteData, mergeNow))
          : "";

        if (!forcePut && remoteHasProjects && mergedFp === remoteFp) {
          return {
            skippedPut: true,
            localChanged: didLocalChange,
            etag: remoteEtag || params.lastSyncedEtag || null,
            fingerprint: mergedFp,
            baseNotes: extractNotesBaseMap(mergedVault),
            conflicts: mergeRes.conflicts,
            attempts: attempt + 1
          };
        }

        var putHeaders = { "Content-Type": "application/json" };
        if (remoteEtag) {
          putHeaders["if-match"] = remoteEtag;
        }

        return params.httpPut(mergedVault, putHeaders).then(function (putRes) {
          if (putRes.status === 412) {
            if (attempt + 1 < maxRetries) {
              return attemptStep(attempt + 1);
            }
            var conflictErr = new Error("Cloud busy (concurrent save conflict after retries)");
            conflictErr.status = 412;
            throw conflictErr;
          }
          if (putRes.status < 200 || putRes.status >= 300) {
            var writeErr = new Error("Cloud write HTTP " + putRes.status);
            writeErr.status = putRes.status;
            throw writeErr;
          }
          return {
            skippedPut: false,
            localChanged: didLocalChange,
            etag: putRes.etag || null,
            fingerprint: mergedFp,
            baseNotes: extractNotesBaseMap(mergedVault),
            conflicts: mergeRes.conflicts,
            attempts: attempt + 1
          };
        });
      });
    }

    return attemptStep(0);
  }

  // ---------------- 30-Day Trash, Restore & Permanent Purge (Idea r1, Fix #35) ----------------
  function getTrashEntries(vaultObj, nowRef, maxAgeDays) {
    var entries = [];
    if (!vaultObj || !vaultObj.projects) return entries;
    var ref = Number(nowRef) > 0 ? Number(nowRef) : trustedNowMs();
    var days = Number(maxAgeDays) > 0 ? Number(maxAgeDays) : DEFAULT_TRASH_DAYS;
    var cutoff = ref - days * 86400000;

    Object.keys(vaultObj.projects).forEach(function (pid) {
      var p = vaultObj.projects[pid];
      if (!p || p.purgedAt) return;
      if (p.deletedAt && p.deletedAt >= cutoff) {
        entries.push({
          kind: "project",
          projId: pid,
          id: pid,
          title: String(p.name || "Untitled Project"),
          location: "Project Page",
          deletedAt: Number(p.deletedAt)
        });
        return;
      }
      if (p.deletedAt) return;

      Object.keys(p.sections || {}).forEach(function (sid) {
        var s = p.sections[sid];
        if (s && !s.purgedAt && s.deletedAt && s.deletedAt >= cutoff && sid !== "sec_general") {
          entries.push({
            kind: "section",
            projId: pid,
            id: sid,
            title: String(s.name || "Section"),
            location: p.name + " / Section",
            deletedAt: Number(s.deletedAt)
          });
        }
      });

      Object.keys(p.notes || {}).forEach(function (nid) {
        var n = p.notes[nid];
        if (n && !n.purgedAt && n.deletedAt && n.deletedAt >= cutoff) {
          var sName = (p.sections && p.sections[n.sectionId] && p.sections[n.sectionId].name) || "General";
          entries.push({
            kind: "note",
            projId: pid,
            id: nid,
            title: String(n.title || "Note"),
            location: p.name + " / " + sName,
            deletedAt: Number(n.deletedAt)
          });
        }
      });

      Object.keys(p.items || {}).forEach(function (iid) {
        var it = p.items[iid];
        if (it && !it.purgedAt && it.deletedAt && it.deletedAt >= cutoff) {
          var sName = (p.sections && p.sections[it.sectionId] && p.sections[it.sectionId].name) || "General";
          entries.push({
            kind: "item",
            projId: pid,
            id: iid,
            title: String(it.title || "Item"),
            location: p.name + " / " + sName + " (" + (BUCKET_LABELS[it.bucket] || "Ideas") + ")",
            deletedAt: Number(it.deletedAt)
          });
        }
      });
    });

    entries.sort(function (a, b) {
      return b.deletedAt - a.deletedAt;
    });
    return entries;
  }

  function restoreTrashEntry(vaultObj, descriptor, nowRef) {
    if (!vaultObj || !vaultObj.projects || !descriptor) return false;
    var ref = Number(nowRef) > 0 ? Number(nowRef) : trustedNowMs();
    var p = vaultObj.projects[descriptor.projId];
    if (!p || p.purgedAt) return false;
    var ts = nextStamp(p.updatedAt, ref);

    if (descriptor.kind === "project") {
      p.deletedAt = 0;
      p.updatedAt = ts;
      ensureFallbackSectionIntegrity(p, ts);
      return true;
    }
    if (descriptor.kind === "section" && p.sections && p.sections[descriptor.id] && !p.sections[descriptor.id].purgedAt) {
      p.sections[descriptor.id].deletedAt = 0;
      p.sections[descriptor.id].updatedAt = ts;
      p.updatedAt = ts;
      return true;
    }
    if (descriptor.kind === "note" && p.notes && p.notes[descriptor.id] && !p.notes[descriptor.id].purgedAt) {
      p.notes[descriptor.id].deletedAt = 0;
      p.notes[descriptor.id].updatedAt = ts;
      p.updatedAt = ts;
      ensureFallbackSectionIntegrity(p, ts);
      return true;
    }
    if (descriptor.kind === "item" && p.items && p.items[descriptor.id] && !p.items[descriptor.id].purgedAt) {
      p.items[descriptor.id].deletedAt = 0;
      p.items[descriptor.id].updatedAt = ts;
      p.updatedAt = ts;
      ensureFallbackSectionIntegrity(p, ts);
      return true;
    }
    return false;
  }

  function purgeTrashEntry(vaultObj, descriptor, nowRef) {
    if (!vaultObj || !vaultObj.projects || !descriptor) return false;
    var ref = Number(nowRef) > 0 ? Number(nowRef) : trustedNowMs();
    var p = vaultObj.projects[descriptor.projId];
    if (!p) return false;
    var ts = nextStamp(Math.max(Number(vaultObj.updatedAt) || 0, Number(p.updatedAt) || 0), ref);

    if (descriptor.kind === "project") {
      ts = nextStamp(Math.max(ts, Number(p.deletedAt) || 0), ref);
      vaultObj.projects[descriptor.projId] = {
        id: p.id || descriptor.projId,
        name: "",
        subtitle: "",
        isStarter: false,
        createdAt: Number(p.createdAt) || 0,
        updatedAt: ts,
        deletedAt: ts,
        purgedAt: ts,
        sections: {},
        notes: {},
        items: {}
      };
      vaultObj.updatedAt = ts;
      return true;
    }
    if (descriptor.kind === "section" && p.sections && p.sections[descriptor.id]) {
      var sec = p.sections[descriptor.id];
      ts = nextStamp(Math.max(ts, Number(sec.updatedAt) || 0, Number(sec.deletedAt) || 0), ref);
      p.sections[descriptor.id] = {
        id: sec.id || descriptor.id,
        name: "",
        order: 9999,
        createdAt: Number(sec.createdAt) || 0,
        updatedAt: ts,
        deletedAt: ts,
        purgedAt: ts
      };
      p.updatedAt = ts;
      vaultObj.updatedAt = ts;
      return true;
    }
    if (descriptor.kind === "note" && p.notes && p.notes[descriptor.id]) {
      var nt = p.notes[descriptor.id];
      ts = nextStamp(Math.max(ts, Number(nt.updatedAt) || 0, Number(nt.deletedAt) || 0), ref);
      p.notes[descriptor.id] = {
        id: nt.id || descriptor.id,
        title: "",
        content: "",
        sectionId: "",
        sectionManual: false,
        history: [],
        createdAt: Number(nt.createdAt) || 0,
        updatedAt: ts,
        deletedAt: ts,
        purgedAt: ts
      };
      p.updatedAt = ts;
      vaultObj.updatedAt = ts;
      return true;
    }
    if (descriptor.kind === "item" && p.items && p.items[descriptor.id]) {
      var it = p.items[descriptor.id];
      ts = nextStamp(Math.max(ts, Number(it.updatedAt) || 0, Number(it.deletedAt) || 0), ref);
      p.items[descriptor.id] = {
        id: it.id || descriptor.id,
        title: "",
        bucket: "idea",
        notes: "",
        sectionId: "",
        sectionManual: false,
        priority: "",
        pinned: false,
        dueDate: "",
        order: null,
        createdAt: Number(it.createdAt) || 0,
        updatedAt: ts,
        deletedAt: ts,
        purgedAt: ts
      };
      p.updatedAt = ts;
      vaultObj.updatedAt = ts;
      return true;
    }
    return false;
  }

  function emptyTrash(vaultObj, nowRef) {
    var ref = Number(nowRef) > 0 ? Number(nowRef) : trustedNowMs();
    var list = getTrashEntries(vaultObj, ref);
    var count = 0;
    for (var i = 0; i < list.length; i++) {
      if (purgeTrashEntry(vaultObj, list[i], ref + i)) count++;
    }
    return count;
  }

  // ---------------- Strict Import Validation & Selective Preview (#15, Idea r3) ----------------
  function validateImportPayload(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, error: "Invalid file: expected a ProjectVault JSON object." };
    }
    if (raw.encrypted === true) {
      return { ok: false, error: "This backup is encrypted. Unlock or decrypt it first." };
    }
    if (!raw.projects || typeof raw.projects !== "object" || Array.isArray(raw.projects)) {
      return { ok: false, error: "Invalid ProjectVault file: missing 'projects' map." };
    }
    var pKeys = Object.keys(raw.projects);
    if (pKeys.length === 0) {
      return { ok: false, error: "Invalid ProjectVault file: contains zero projects." };
    }
    var validProjCount = 0;
    for (var i = 0; i < pKeys.length; i++) {
      var p = raw.projects[pKeys[i]];
      if (!p || typeof p !== "object" || Array.isArray(p)) continue;
      var hasName = typeof p.name === "string" && p.name.trim().length > 0;
      var hasMaps =
        (p.notes && typeof p.notes === "object") ||
        (p.items && typeof p.items === "object");
      if (hasName || hasMaps) validProjCount++;
    }
    if (validProjCount === 0) {
      return { ok: false, error: "Invalid ProjectVault file: no valid project entries found." };
    }
    return { ok: true, error: "" };
  }

  function hasOwn(obj, key) {
    return Boolean(obj && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, key));
  }

  var STD_PROJ_KEYS = { id: 1, name: 1, subtitle: 1, isStarter: 1, sections: 1, notes: 1, items: 1, createdAt: 1, updatedAt: 1, deletedAt: 1, purgedAt: 1 };
  var STD_SEC_KEYS = { id: 1, name: 1, order: 1, createdAt: 1, updatedAt: 1, deletedAt: 1, purgedAt: 1 };
  var STD_NOTE_KEYS = { id: 1, title: 1, content: 1, sectionId: 1, sectionManual: 1, history: 1, conflictOf: 1, createdAt: 1, updatedAt: 1, deletedAt: 1, purgedAt: 1 };
  var STD_ITEM_KEYS = { id: 1, title: 1, bucket: 1, notes: 1, sectionId: 1, sectionManual: 1, priority: 1, pinned: 1, dueDate: 1, order: 1, createdAt: 1, updatedAt: 1, deletedAt: 1, purgedAt: 1 };

  function extraFieldsDiffer(rawIncEntity, curEntity, stdKeys) {
    if (!rawIncEntity || typeof rawIncEntity !== "object") return false;
    var keys = Object.keys(rawIncEntity);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (stdKeys[k] || k === "__proto__" || k === "constructor" || k === "prototype") continue;
      if (JSON.stringify(rawIncEntity[k]) !== JSON.stringify(curEntity ? curEntity[k] : undefined)) {
        return true;
      }
    }
    return false;
  }

  function findMaxVaultTimestamp(vaultObj, ref) {
    var maxT = Number(ref) > 0 ? Number(ref) : trustedNowMs();
    if (!vaultObj || typeof vaultObj !== "object") return maxT;
    if ((Number(vaultObj.updatedAt) || 0) > maxT) maxT = Number(vaultObj.updatedAt);
    Object.keys(vaultObj.projects || {}).forEach(function (pid) {
      var p = vaultObj.projects[pid];
      if (!p) return;
      if ((Number(p.updatedAt) || 0) > maxT) maxT = Number(p.updatedAt);
      if ((Number(p.deletedAt) || 0) > maxT) maxT = Number(p.deletedAt);
      ["sections", "notes", "items"].forEach(function (mapName) {
        var sub = p[mapName] || {};
        Object.keys(sub).forEach(function (eid) {
          var e = sub[eid];
          if (!e) return;
          if ((Number(e.updatedAt) || 0) > maxT) maxT = Number(e.updatedAt);
          if ((Number(e.deletedAt) || 0) > maxT) maxT = Number(e.deletedAt);
        });
      });
    });
    return maxT;
  }

  // FIX #31: Build a cloud-sync-safe pre-import rollback vault that tombstones post-import additions
  // and stamps all restored entities newer than what was uploaded to Firebase.
  function buildPreImportRollbackVault(currentVault, snapshotVault, nowRef) {
    var ref = Number(nowRef) > 0 ? Number(nowRef) : trustedNowMs();
    var cur = normalizeVault(currentVault, ref);
    var snap = normalizeVault(snapshotVault, ref);
    var stamp = Math.max(findMaxVaultTimestamp(cur, ref), findMaxVaultTimestamp(snap, ref));
    function bump() {
      stamp = nextStamp(stamp, ref);
      return stamp;
    }

    var out = clonePreserveUnknown(snap);
    out.projects = {};

    Object.keys(snap.projects).forEach(function (pid) {
      var sp = clonePreserveUnknown(snap.projects[pid]);
      var cp = cur.projects[pid];
      var pTs = bump();
      sp.updatedAt = pTs;
      if (sp.deletedAt) sp.deletedAt = pTs;

      var outSecs = {};
      Object.keys(sp.sections || {}).forEach(function (sid) {
        var sCopy = clonePreserveUnknown(sp.sections[sid]);
        var sTs = bump();
        sCopy.updatedAt = sTs;
        if (sCopy.deletedAt) sCopy.deletedAt = sTs;
        outSecs[sid] = sCopy;
      });
      if (cp && cp.sections) {
        Object.keys(cp.sections).forEach(function (sid) {
          if (!outSecs[sid]) {
            var delSec = clonePreserveUnknown(cp.sections[sid]);
            var dsTs = bump();
            delSec.deletedAt = dsTs;
            delSec.updatedAt = dsTs;
            outSecs[sid] = delSec;
          }
        });
      }

      var outNotes = {};
      Object.keys(sp.notes || {}).forEach(function (nid) {
        var nCopy = clonePreserveUnknown(sp.notes[nid]);
        var nTs = bump();
        nCopy.updatedAt = nTs;
        if (nCopy.deletedAt) nCopy.deletedAt = nTs;
        outNotes[nid] = nCopy;
      });
      if (cp && cp.notes) {
        Object.keys(cp.notes).forEach(function (nid) {
          if (!outNotes[nid]) {
            var delNote = clonePreserveUnknown(cp.notes[nid]);
            var dnTs = bump();
            delNote.deletedAt = dnTs;
            delNote.updatedAt = dnTs;
            outNotes[nid] = delNote;
          }
        });
      }

      var outItems = {};
      Object.keys(sp.items || {}).forEach(function (iid) {
        var iCopy = clonePreserveUnknown(sp.items[iid]);
        var iTs = bump();
        iCopy.updatedAt = iTs;
        if (iCopy.deletedAt) iCopy.deletedAt = iTs;
        outItems[iid] = iCopy;
      });
      if (cp && cp.items) {
        Object.keys(cp.items).forEach(function (iid) {
          if (!outItems[iid]) {
            var delIt = clonePreserveUnknown(cp.items[iid]);
            var diTs = bump();
            delIt.deletedAt = diTs;
            delIt.updatedAt = diTs;
            outItems[iid] = delIt;
          }
        });
      }

      sp.sections = outSecs;
      sp.notes = outNotes;
      sp.items = outItems;
      sp.updatedAt = bump();
      if (sp.deletedAt) sp.deletedAt = sp.updatedAt;
      out.projects[pid] = sp;
    });

    Object.keys(cur.projects).forEach(function (pid) {
      if (!out.projects[pid]) {
        var delProj = clonePreserveUnknown(cur.projects[pid]);
        var dpTs = bump();
        delProj.deletedAt = dpTs;
        delProj.updatedAt = dpTs;
        out.projects[pid] = delProj;
      }
    });

    out.updatedAt = bump();
    return normalizeVault(out, out.updatedAt);
  }

  // FIX #33: Full-field, section-change, tombstone & older-backup selective preview
  function buildImportPreview(currentVault, rawIncoming, nowRef, opts) {
    var check = validateImportPayload(rawIncoming);
    if (!check.ok) return check;

    var options = opts || {};
    var includeOlder = Boolean(options.includeOlder);
    var ref = Number(nowRef) > 0 ? Number(nowRef) : trustedNowMs();
    var cur = normalizeVault(currentVault, ref);
    var inc = sanitizeRawVault(rawIncoming, ref);
    var rawProjectsMap = (rawIncoming && rawIncoming.projects) || {};

    var entries = [];
    var summary = {
      newProjects: 0,
      updatedProjects: 0,
      deletedProjects: 0,
      newSections: 0,
      updatedSections: 0,
      deletedSections: 0,
      newNotes: 0,
      updatedNotes: 0,
      deletedNotes: 0,
      newItems: 0,
      updatedItems: 0,
      deletedItems: 0,
      olderDiffSkipped: 0,
      unchangedSkipped: 0
    };

    Object.keys(inc.projects).forEach(function (pid) {
      var ip = inc.projects[pid];
      var rawProj = rawProjectsMap[pid] || {};
      if (!ip || typeof ip !== "object") return;
      var cp = cur.projects[pid];
      var ipTs = Math.max(Number(ip.updatedAt) || 0, Number(ip.deletedAt) || 0);
      var cpTs = cp ? Math.max(Number(cp.updatedAt) || 0, Number(cp.deletedAt) || 0) : 0;

      if (ip.deletedAt) {
        if (cp && !cp.deletedAt) {
          if (ipTs > cpTs) {
            summary.deletedProjects++;
            entries.push({
              key: "projdel::" + pid,
              kind: "projdel",
              status: "deleted",
              projId: pid,
              entityId: pid,
              title: String(cp.name || ip.name || pid),
              detail: "Delete project page"
            });
          } else if (includeOlder) {
            entries.push({
              key: "projdel::" + pid,
              kind: "projdel",
              status: "older",
              projId: pid,
              entityId: pid,
              title: String(cp.name || ip.name || pid),
              detail: "Older deletion in backup"
            });
          } else {
            summary.olderDiffSkipped++;
            summary.unchangedSkipped++;
          }
        }
        return;
      }

      if (!cp) {
        summary.newProjects++;
        var nCount = Object.keys(ip.notes || {}).filter(function (k) { return !ip.notes[k].deletedAt; }).length;
        var iCount = Object.keys(ip.items || {}).filter(function (k) { return !ip.items[k].deletedAt; }).length;
        entries.push({
          key: "proj::" + pid,
          kind: "project",
          status: "new",
          projId: pid,
          entityId: pid,
          title: String(ip.name || pid),
          detail: "New project (" + nCount + " notes, " + iCount + " tasks)"
        });
        return;
      }

      if (cp.deletedAt) {
        if (ipTs > cpTs) {
          summary.newProjects++;
          entries.push({
            key: "proj::" + pid,
            kind: "project",
            status: "updated",
            projId: pid,
            entityId: pid,
            title: String(ip.name || cp.name || pid),
            detail: "Restore deleted project"
          });
        } else if (includeOlder) {
          entries.push({
            key: "proj::" + pid,
            kind: "project",
            status: "older",
            projId: pid,
            entityId: pid,
            title: String(ip.name || cp.name || pid),
            detail: "Restore deleted project from older backup"
          });
        } else {
          summary.olderDiffSkipped++;
          summary.unchangedSkipped++;
        }
        return;
      }

      var projMetaDiff =
        (hasOwn(rawProj, "name") && String(ip.name || "") !== String(cp.name || "")) ||
        (hasOwn(rawProj, "subtitle") && String(ip.subtitle || "") !== String(cp.subtitle || "")) ||
        extraFieldsDiffer(rawProj, cp, STD_PROJ_KEYS);
      if (projMetaDiff) {
        if (ipTs > cpTs) {
          summary.updatedProjects++;
          entries.push({
            key: "projmeta::" + pid,
            kind: "projmeta",
            status: "updated",
            projId: pid,
            entityId: pid,
            title: String(ip.name || cp.name),
            detail: "Project title / subtitle updated"
          });
        } else if (includeOlder) {
          entries.push({
            key: "projmeta::" + pid,
            kind: "projmeta",
            status: "older",
            projId: pid,
            entityId: pid,
            title: String(ip.name || cp.name),
            detail: "Older project title / subtitle from backup"
          });
        } else {
          summary.olderDiffSkipped++;
          summary.unchangedSkipped++;
        }
      }

      var rawSecsMap = (rawProj && rawProj.sections) || {};
      Object.keys(ip.sections || {}).forEach(function (sid) {
        var isec = ip.sections[sid];
        var rawSec = rawSecsMap[sid] || {};
        if (!isec) return;
        var csec = cp.sections && cp.sections[sid];
        var isTs = Math.max(Number(isec.updatedAt) || 0, Number(isec.deletedAt) || 0);
        var csTs = csec ? Math.max(Number(csec.updatedAt) || 0, Number(csec.deletedAt) || 0) : 0;

        if (isec.deletedAt) {
          if (csec && !csec.deletedAt) {
            if (isTs > csTs) {
              summary.deletedSections++;
              entries.push({
                key: "sec::" + pid + "::" + sid,
                kind: "section",
                status: "deleted",
                projId: pid,
                entityId: sid,
                title: cp.name + " / Section: " + String(csec.name || isec.name || sid),
                detail: "Delete section"
              });
            } else if (includeOlder) {
              entries.push({
                key: "sec::" + pid + "::" + sid,
                kind: "section",
                status: "older",
                projId: pid,
                entityId: sid,
                title: cp.name + " / Section: " + String(csec.name || isec.name || sid),
                detail: "Older section deletion in backup"
              });
            } else {
              summary.olderDiffSkipped++;
              summary.unchangedSkipped++;
            }
          }
          return;
        }

        if (!csec) {
          summary.newSections++;
          entries.push({
            key: "sec::" + pid + "::" + sid,
            kind: "section",
            status: "new",
            projId: pid,
            entityId: sid,
            title: cp.name + " / Section: " + String(isec.name || sid),
            detail: "New section"
          });
          return;
        }

        if (csec.deletedAt) {
          if (isTs > csTs) {
            summary.updatedSections++;
            entries.push({
              key: "sec::" + pid + "::" + sid,
              kind: "section",
              status: "updated",
              projId: pid,
              entityId: sid,
              title: cp.name + " / Section: " + String(isec.name || sid),
              detail: "Restore deleted section"
            });
          } else if (includeOlder) {
            entries.push({
              key: "sec::" + pid + "::" + sid,
              kind: "section",
              status: "older",
              projId: pid,
              entityId: sid,
              title: cp.name + " / Section: " + String(isec.name || sid),
              detail: "Restore deleted section from older backup"
            });
          } else {
            summary.olderDiffSkipped++;
            summary.unchangedSkipped++;
          }
          return;
        }

        var secDiff =
          String(isec.name || "") !== String(csec.name || "") ||
          (hasOwn(rawSec, "order") && Number(isec.order) !== Number(csec.order)) ||
          extraFieldsDiffer(rawSec, csec, STD_SEC_KEYS);
        if (secDiff) {
          if (isTs > csTs) {
            summary.updatedSections++;
            entries.push({
              key: "sec::" + pid + "::" + sid,
              kind: "section",
              status: "updated",
              projId: pid,
              entityId: sid,
              title: cp.name + " / Section: " + String(isec.name || sid),
              detail: "Section renamed / reordered"
            });
          } else if (includeOlder) {
            entries.push({
              key: "sec::" + pid + "::" + sid,
              kind: "section",
              status: "older",
              projId: pid,
              entityId: sid,
              title: cp.name + " / Section: " + String(isec.name || sid),
              detail: "Older section name / order from backup"
            });
          } else {
            summary.olderDiffSkipped++;
            summary.unchangedSkipped++;
          }
        } else {
          summary.unchangedSkipped++;
        }
      });

      var rawNotesMap = (rawProj && rawProj.notes) || {};
      Object.keys(ip.notes || {}).forEach(function (nid) {
        var inote = ip.notes[nid];
        var rawNote = rawNotesMap[nid] || {};
        if (!inote) return;
        var cnote = cp.notes && cp.notes[nid];
        var inTs = Math.max(Number(inote.updatedAt) || 0, Number(inote.deletedAt) || 0);
        var cnTs = cnote ? Math.max(Number(cnote.updatedAt) || 0, Number(cnote.deletedAt) || 0) : 0;

        if (inote.deletedAt) {
          if (cnote && !cnote.deletedAt) {
            if (inTs > cnTs) {
              summary.deletedNotes++;
              entries.push({
                key: "note::" + pid + "::" + nid,
                kind: "note",
                status: "deleted",
                projId: pid,
                entityId: nid,
                title: cp.name + " / Note: " + String(cnote.title || inote.title || nid),
                detail: "Delete note"
              });
            } else if (includeOlder) {
              entries.push({
                key: "note::" + pid + "::" + nid,
                kind: "note",
                status: "older",
                projId: pid,
                entityId: nid,
                title: cp.name + " / Note: " + String(cnote.title || inote.title || nid),
                detail: "Older note deletion in backup"
              });
            } else {
              summary.olderDiffSkipped++;
              summary.unchangedSkipped++;
            }
          }
          return;
        }

        if (!cnote) {
          summary.newNotes++;
          entries.push({
            key: "note::" + pid + "::" + nid,
            kind: "note",
            status: "new",
            projId: pid,
            entityId: nid,
            title: cp.name + " / Note: " + String(inote.title || nid),
            detail: "New note (" + String(inote.content || "").length + " chars)"
          });
          return;
        }

        if (cnote.deletedAt) {
          if (inTs > cnTs) {
            summary.updatedNotes++;
            entries.push({
              key: "note::" + pid + "::" + nid,
              kind: "note",
              status: "updated",
              projId: pid,
              entityId: nid,
              title: cp.name + " / Note: " + String(inote.title || nid),
              detail: "Restore deleted note"
            });
          } else if (includeOlder) {
            entries.push({
              key: "note::" + pid + "::" + nid,
              kind: "note",
              status: "older",
              projId: pid,
              entityId: nid,
              title: cp.name + " / Note: " + String(inote.title || nid),
              detail: "Restore deleted note from older backup"
            });
          } else {
            summary.olderDiffSkipped++;
            summary.unchangedSkipped++;
          }
          return;
        }

        var noteDiff =
          String(inote.content || "") !== String(cnote.content || "") ||
          String(inote.title || "") !== String(cnote.title || "") ||
          (inote.sectionId && String(inote.sectionId) !== String(cnote.sectionId || "")) ||
          extraFieldsDiffer(rawNote, cnote, STD_NOTE_KEYS);
        if (noteDiff) {
          if (inTs > cnTs) {
            summary.updatedNotes++;
            entries.push({
              key: "note::" + pid + "::" + nid,
              kind: "note",
              status: "updated",
              projId: pid,
              entityId: nid,
              title: cp.name + " / Note: " + String(inote.title || nid),
              detail: "Updated note"
            });
          } else if (includeOlder) {
            entries.push({
              key: "note::" + pid + "::" + nid,
              kind: "note",
              status: "older",
              projId: pid,
              entityId: nid,
              title: cp.name + " / Note: " + String(inote.title || nid),
              detail: "Older backup version (restores over newer local note)"
            });
          } else {
            summary.olderDiffSkipped++;
            summary.unchangedSkipped++;
          }
        } else {
          summary.unchangedSkipped++;
        }
      });

      var rawItemsMap = (rawProj && rawProj.items) || {};
      Object.keys(ip.items || {}).forEach(function (iid) {
        var iit = ip.items[iid];
        var rawIt = rawItemsMap[iid] || {};
        if (!iit) return;
        var cit = cp.items && cp.items[iid];
        var iiTs = Math.max(Number(iit.updatedAt) || 0, Number(iit.deletedAt) || 0);
        var ciTs = cit ? Math.max(Number(cit.updatedAt) || 0, Number(cit.deletedAt) || 0) : 0;
        var bLbl = BUCKET_LABELS[iit.bucket] || "Ideas";

        if (iit.deletedAt) {
          if (cit && !cit.deletedAt) {
            if (iiTs > ciTs) {
              summary.deletedItems++;
              entries.push({
                key: "item::" + pid + "::" + iid,
                kind: "item",
                status: "deleted",
                projId: pid,
                entityId: iid,
                title: cp.name + " / " + String(cit.title || iit.title || iid),
                detail: "Delete task"
              });
            } else if (includeOlder) {
              entries.push({
                key: "item::" + pid + "::" + iid,
                kind: "item",
                status: "older",
                projId: pid,
                entityId: iid,
                title: cp.name + " / " + String(cit.title || iit.title || iid),
                detail: "Older task deletion in backup"
              });
            } else {
              summary.olderDiffSkipped++;
              summary.unchangedSkipped++;
            }
          }
          return;
        }

        if (!cit) {
          summary.newItems++;
          entries.push({
            key: "item::" + pid + "::" + iid,
            kind: "item",
            status: "new",
            projId: pid,
            entityId: iid,
            title: cp.name + " / " + String(iit.title || iid),
            detail: "New task in " + bLbl
          });
          return;
        }

        if (cit.deletedAt) {
          if (iiTs > ciTs) {
            summary.updatedItems++;
            entries.push({
              key: "item::" + pid + "::" + iid,
              kind: "item",
              status: "updated",
              projId: pid,
              entityId: iid,
              title: cp.name + " / " + String(iit.title || iid),
              detail: "Restore deleted task in " + bLbl
            });
          } else if (includeOlder) {
            entries.push({
              key: "item::" + pid + "::" + iid,
              kind: "item",
              status: "older",
              projId: pid,
              entityId: iid,
              title: cp.name + " / " + String(iit.title || iid),
              detail: "Restore deleted task from older backup"
            });
          } else {
            summary.olderDiffSkipped++;
            summary.unchangedSkipped++;
          }
          return;
        }

        var metaDiff =
          (hasOwn(rawIt, "priority") && String(iit.priority || "") !== String(cit.priority || "")) ||
          (hasOwn(rawIt, "pinned") && Boolean(iit.pinned) !== Boolean(cit.pinned)) ||
          (hasOwn(rawIt, "dueDate") && String(iit.dueDate || "") !== String(cit.dueDate || "")) ||
          (hasOwn(rawIt, "order") && normalizeOrderVal(iit.order) !== normalizeOrderVal(cit.order)) ||
          extraFieldsDiffer(rawIt, cit, STD_ITEM_KEYS);
        var coreDiff =
          String(iit.title || "") !== String(cit.title || "") ||
          String(iit.bucket || "") !== String(cit.bucket || "") ||
          String(iit.notes || "") !== String(cit.notes || "") ||
          (iit.sectionId && String(iit.sectionId) !== String(cit.sectionId || ""));

        if (coreDiff || metaDiff) {
          var moveDesc =
            cit.bucket !== iit.bucket
              ? (BUCKET_LABELS[cit.bucket] || cit.bucket) + " -> " + bLbl
              : (coreDiff ? "Updated in " + bLbl : "Priority / Pin / Due / Order updated");
          if (iiTs > ciTs) {
            summary.updatedItems++;
            entries.push({
              key: "item::" + pid + "::" + iid,
              kind: "item",
              status: "updated",
              projId: pid,
              entityId: iid,
              title: cp.name + " / " + String(iit.title || iid),
              detail: moveDesc
            });
          } else if (includeOlder) {
            entries.push({
              key: "item::" + pid + "::" + iid,
              kind: "item",
              status: "older",
              projId: pid,
              entityId: iid,
              title: cp.name + " / " + String(iit.title || iid),
              detail: "Older backup version (" + moveDesc + ")"
            });
          } else {
            summary.olderDiffSkipped++;
            summary.unchangedSkipped++;
          }
        } else {
          summary.unchangedSkipped++;
        }
      });
    });

    return {
      ok: true,
      entries: entries,
      summary: summary
    };
  }

  function applySelectiveImport(currentVault, rawIncoming, selectedKeysMap, opts) {
    var check = validateImportPayload(rawIncoming);
    if (!check.ok) throw new Error(check.error);

    var options = opts || {};
    var ref = Number(options.nowMs) > 0 ? Number(options.nowMs) : trustedNowMs();
    var sel = selectedKeysMap || {};
    var inc = sanitizeRawVault(rawIncoming, ref);
    var cur = normalizeVault(currentVault, ref);
    var rawProjectsMap = (rawIncoming && rawIncoming.projects) || {};
    var stampFloor = Math.max(findMaxVaultTimestamp(cur, ref), ref);
    function winStampOver(curEntity, incTs) {
      var cMax = curEntity ? Math.max(Number(curEntity.updatedAt) || 0, Number(curEntity.deletedAt) || 0) : 0;
      if ((Number(incTs) || 0) > cMax) return Number(incTs);
      stampFloor = nextStamp(Math.max(stampFloor, cMax), ref);
      return stampFloor;
    }

    var filteredProjects = {};
    Object.keys(inc.projects).forEach(function (pid) {
      var ip = inc.projects[pid];
      var rawProj = rawProjectsMap[pid] || {};
      if (!ip) return;
      var cp = cur.projects[pid];

      if (sel["proj::" + pid]) {
        var ipCopy = clonePreserveUnknown(ip);
        ipCopy.deletedAt = 0;
        ipCopy.purgedAt = 0;
        ipCopy.updatedAt = winStampOver(cp, ip.updatedAt);
        filteredProjects[pid] = ipCopy;
        return;
      }

      if (sel["projdel::" + pid] && cp) {
        var delShell = clonePreserveUnknown(cp);
        var delTs = winStampOver(cp, Math.max(Number(ip.deletedAt) || 0, Number(ip.updatedAt) || 0));
        delShell.deletedAt = delTs;
        delShell.updatedAt = delTs;
        filteredProjects[pid] = delShell;
        return;
      }

      if (!cp) return;

      var pickedAny = false;
      var pShell = clonePreserveUnknown(cp);
      pShell.sections = {};
      pShell.notes = {};
      pShell.items = {};

      if (sel["projmeta::" + pid]) {
        Object.keys(rawProj).forEach(function (k) {
          if (!STD_PROJ_KEYS[k] && k !== "__proto__" && k !== "constructor" && k !== "prototype") {
            pShell[k] = rawProj[k];
          }
        });
        if (hasOwn(rawProj, "name")) pShell.name = ip.name;
        if (hasOwn(rawProj, "subtitle")) pShell.subtitle = ip.subtitle;
        pShell.updatedAt = winStampOver(cp, ip.updatedAt);
        pickedAny = true;
      }

      Object.keys(ip.sections || {}).forEach(function (sid) {
        if (sel["sec::" + pid + "::" + sid]) {
          var sInc = clonePreserveUnknown(ip.sections[sid]);
          var cSec = cp.sections && cp.sections[sid];
          var sWin = winStampOver(cSec, Math.max(Number(sInc.updatedAt) || 0, Number(sInc.deletedAt) || 0));
          sInc.updatedAt = sWin;
          if (sInc.deletedAt) sInc.deletedAt = sWin;
          else sInc.purgedAt = 0;
          pShell.sections[sid] = sInc;
          pickedAny = true;
        }
      });

      Object.keys(ip.notes || {}).forEach(function (nid) {
        if (sel["note::" + pid + "::" + nid]) {
          var nInc = clonePreserveUnknown(ip.notes[nid]);
          var cNote = cp.notes && cp.notes[nid];
          if (cNote && !cNote.purgedAt && !nInc.deletedAt && String(cNote.content || "") !== String(nInc.content || "")) {
            pushNoteHistory(nInc, cNote.title, cNote.content, cNote.updatedAt);
          }
          var nWin = winStampOver(cNote, Math.max(Number(nInc.updatedAt) || 0, Number(nInc.deletedAt) || 0));
          nInc.updatedAt = nWin;
          if (nInc.deletedAt) nInc.deletedAt = nWin;
          else nInc.purgedAt = 0;
          pShell.notes[nid] = nInc;
          if (nInc.sectionId && ip.sections && ip.sections[nInc.sectionId] && !pShell.sections[nInc.sectionId]) {
            var depSecN = cp.sections && cp.sections[nInc.sectionId];
            if (!depSecN || depSecN.deletedAt) {
              pShell.sections[nInc.sectionId] = ip.sections[nInc.sectionId];
            }
          }
          pickedAny = true;
        }
      });

      var rawItemsMap = (rawProj && rawProj.items) || {};
      Object.keys(ip.items || {}).forEach(function (iid) {
        if (sel["item::" + pid + "::" + iid]) {
          var rawIt = rawItemsMap[iid] || {};
          var iInc = clonePreserveUnknown(ip.items[iid]);
          var cIt = cp.items && cp.items[iid];
          if (cIt && !cIt.purgedAt) {
            if (!hasOwn(rawIt, "priority")) iInc.priority = cIt.priority || "";
            if (!hasOwn(rawIt, "pinned")) iInc.pinned = Boolean(cIt.pinned);
            if (!hasOwn(rawIt, "dueDate")) iInc.dueDate = cIt.dueDate || "";
            if (!hasOwn(rawIt, "order")) iInc.order = normalizeOrderVal(cIt.order);
          }
          var iWin = winStampOver(cIt, Math.max(Number(iInc.updatedAt) || 0, Number(iInc.deletedAt) || 0));
          iInc.updatedAt = iWin;
          if (iInc.deletedAt) iInc.deletedAt = iWin;
          else iInc.purgedAt = 0;
          pShell.items[iid] = iInc;
          if (iInc.sectionId && ip.sections && ip.sections[iInc.sectionId] && !pShell.sections[iInc.sectionId]) {
            var depSecI = cp.sections && cp.sections[iInc.sectionId];
            if (!depSecI || depSecI.deletedAt) {
              pShell.sections[iInc.sectionId] = ip.sections[iInc.sectionId];
            }
          }
          pickedAny = true;
        }
      });

      if (pickedAny) {
        pShell.updatedAt = Math.max(Number(pShell.updatedAt) || 0, Number(ip.updatedAt) || 0, stampFloor);
        filteredProjects[pid] = pShell;
      }
    });

    var selectedCount = Object.keys(sel).filter(function (k) { return Boolean(sel[k]); }).length;
    if (Object.keys(filteredProjects).length === 0 || selectedCount === 0) {
      return { merged: cur, conflicts: [], importedCount: 0 };
    }

    var filteredVault = clonePreserveUnknown(inc);
    filteredVault.projects = filteredProjects;
    var res = mergeVaults(cur, filteredVault, {
      nowMs: Math.max(ref, stampFloor),
      baseNotes: options.baseNotes || null
    });
    return {
      merged: res.merged,
      conflicts: res.conflicts,
      importedCount: selectedCount
    };
  }

  // ---------------- Safe Markdown, Checklists & Code Copy (#09, #38, Idea r7) ----------------
  function formatInlineMarkdown(escapedLine) {
    var s = String(escapedLine == null ? "" : escapedLine).replace(/\x00/g, "");
    var inlineCodes = [];
    var inlineLinks = [];

    // 1. Tokenize inline `code` first so ** and URLs inside code are never altered (#38)
    s = s.replace(/`([^`]+)`/g, function (_m, codeBody) {
      var idx = inlineCodes.length;
      inlineCodes.push(codeBody);
      return "\x00PVIC" + idx + "\x00";
    });

    // 2. Tokenize safe http/https links before bold formatting so URLs with ** stay intact
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, function (_m, lbl, url) {
      var idx = inlineLinks.length;
      var formattedLbl = lbl.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      inlineLinks.push(
        '<a href="' + url + '" target="_blank" rel="noopener noreferrer" class="md-link">' + formattedLbl + "</a>"
      );
      return "\x00PVLK" + idx + "\x00";
    });

    // 3. Bold **...** outside inline code and URLs
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");

    // 4. Restore links, then restore literal inline code spans
    s = s.replace(/\x00PVLK(\d+)\x00/g, function (_m, n) {
      return inlineLinks[Number(n)] || "";
    });
    s = s.replace(/\x00PVIC(\d+)\x00/g, function (_m, n) {
      return '<code class="md-inline-code">' + (inlineCodes[Number(n)] || "") + "</code>";
    });
    return s;
  }

  function renderMarkdownHtml(mdText) {
    var raw = String(mdText == null ? "" : mdText).replace(/\r\n/g, "\n");
    if (!raw.trim()) {
      return {
        html: '<div class="md-empty" dir="auto">No draft text yet. Switch to Edit to start writing.</div>',
        codeBlocks: []
      };
    }

    var lines = raw.split("\n");
    var htmlParts = [];
    var codeBlocks = [];
    var inFence = false;
    var fenceLang = "";
    var fenceLines = [];
    var listTag = "";

    function closeList() {
      if (listTag) {
        htmlParts.push("</" + listTag + ">");
        listTag = "";
      }
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var fenceMatch = line.match(/^\s*```([\w+-]*)\s*$/);
      if (fenceMatch) {
        closeList();
        if (!inFence) {
          inFence = true;
          fenceLang = fenceMatch[1] || "code";
          fenceLines = [];
        } else {
          var rawCode = fenceLines.join("\n");
          var codeIdx = codeBlocks.length;
          codeBlocks.push(rawCode);
          htmlParts.push(
            '<div class="md-code-wrap" dir="ltr">' +
              '<div class="md-code-head"><span>' +
              escHtml(fenceLang) +
              '</span><button type="button" class="btn btn-sm" data-action="copy-md-code" data-code-idx="' +
              codeIdx +
              '">Copy</button></div>' +
              '<pre class="md-pre"><code>' +
              escHtml(rawCode) +
              "</code></pre></div>"
          );
          inFence = false;
          fenceLang = "";
          fenceLines = [];
        }
        continue;
      }

      if (inFence) {
        fenceLines.push(line);
        continue;
      }

      var trimmed = line.trim();
      if (!trimmed) {
        closeList();
        htmlParts.push('<div class="md-spacer"></div>');
        continue;
      }

      if (/^[-=]{3,}$/.test(trimmed)) {
        closeList();
        htmlParts.push('<hr class="md-hr" />');
        continue;
      }

      var hMatch = line.match(/^\s*(#{1,4})\s+(.+)$/);
      if (hMatch) {
        closeList();
        var lvl = hMatch[1].length;
        htmlParts.push(
          "<h" +
            lvl +
            ' class="md-h md-h' +
            lvl +
            '" dir="auto">' +
            formatInlineMarkdown(escHtml(hMatch[2])) +
            "</h" +
            lvl +
            ">"
        );
        continue;
      }

      var chkMatch = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.*)$/);
      if (chkMatch) {
        closeList();
        var isChecked = chkMatch[1].toLowerCase() === "x";
        htmlParts.push(
          '<label class="md-check-row' +
            (isChecked ? " is-checked" : "") +
            '" dir="auto">' +
            '<input type="checkbox" data-action="toggle-md-check" data-line="' +
            i +
            '"' +
            (isChecked ? " checked" : "") +
            " />" +
            "<span>" +
            formatInlineMarkdown(escHtml(chkMatch[2])) +
            "</span></label>"
        );
        continue;
      }

      var olMatch = line.match(/^\s*(\d+)\.\s+(.+)$/);
      if (olMatch) {
        if (listTag !== "ol") {
          closeList();
          var startNum = Number(olMatch[1]);
          htmlParts.push(
            startNum > 1
              ? '<ol class="md-ol" start="' + startNum + '">'
              : '<ol class="md-ol">'
          );
          listTag = "ol";
        }
        htmlParts.push('<li dir="auto">' + formatInlineMarkdown(escHtml(olMatch[2])) + "</li>");
        continue;
      }

      var ulMatch = line.match(/^\s*[-*]\s+(.+)$/);
      if (ulMatch) {
        if (listTag !== "ul") {
          closeList();
          htmlParts.push('<ul class="md-ul">');
          listTag = "ul";
        }
        htmlParts.push('<li dir="auto">' + formatInlineMarkdown(escHtml(ulMatch[1])) + "</li>");
        continue;
      }

      closeList();
      htmlParts.push('<p class="md-p" dir="auto">' + formatInlineMarkdown(escHtml(line)) + "</p>");
    }

    closeList();
    if (inFence) {
      var unclosedCode = fenceLines.join("\n");
      var uIdx = codeBlocks.length;
      codeBlocks.push(unclosedCode);
      htmlParts.push(
        '<div class="md-code-wrap" dir="ltr">' +
          '<div class="md-code-head"><span>' +
          escHtml(fenceLang || "code") +
          '</span><button type="button" class="btn btn-sm" data-action="copy-md-code" data-code-idx="' +
          uIdx +
          '">Copy</button></div>' +
          '<pre class="md-pre"><code>' +
          escHtml(unclosedCode) +
          "</code></pre></div>"
      );
    }

    return {
      html: htmlParts.join(""),
      codeBlocks: codeBlocks
    };
  }

  function toggleMarkdownChecklistLine(mdText, lineIndex) {
    var raw = String(mdText == null ? "" : mdText);
    var useCrLf = raw.indexOf("\r\n") >= 0;
    var lines = raw.replace(/\r\n/g, "\n").split("\n");
    var idx = Number(lineIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx >= lines.length) return raw;

    var m = lines[idx].match(/^(\s*[-*]\s+\[)([ xX])(\]\s+.*)$/);
    if (!m) return raw;
    var nextChar = m[2].toLowerCase() === "x" ? " " : "x";
    lines[idx] = m[1] + nextChar + m[3];
    return lines.join(useCrLf ? "\r\n" : "\n");
  }

  var api = {
    PV_APP_VERSION: PV_APP_VERSION,
    CURRENT_SCHEMA: CURRENT_SCHEMA,
    MAX_NOTE_HISTORY: MAX_NOTE_HISTORY,
    BUCKET_ORDER: BUCKET_ORDER,
    BUCKET_LABELS: BUCKET_LABELS,
    PRIORITY_ORDER: PRIORITY_ORDER,
    PRIORITY_LABELS: PRIORITY_LABELS,
    setServerTimeOffset: setServerTimeOffset,
    getServerTimeOffset: getServerTimeOffset,
    trustedNowMs: trustedNowMs,
    uid: uid,
    sanitizeTs: sanitizeTs,
    nextStamp: nextStamp,
    localDateYmd: localDateYmd,
    slugify: slugify,
    escHtml: escHtml,
    clonePreserveUnknown: clonePreserveUnknown,
    countTextDeltaChars: countTextDeltaChars,
    pushNoteHistory: pushNoteHistory,
    recordNoteBaselineIfDue: recordNoteBaselineIfDue,
    diffLines: diffLines,
    getLiveSections: getLiveSections,
    getLiveProjectsFrom: getLiveProjectsFrom,
    getLiveNotes: getLiveNotes,
    getLiveItems: getLiveItems,
    reorderBucketItemByStep: reorderBucketItemByStep,
    sortBucketItems: sortBucketItems,
    isUntouchedStarterProject: isUntouchedStarterProject,
    ensureFallbackSectionIntegrity: ensureFallbackSectionIntegrity,
    createStarterProject: createStarterProject,
    createEmptyVault: createEmptyVault,
    sanitizeRawVault: sanitizeRawVault,
    normalizeVault: normalizeVault,
    pickNewer: pickNewer,
    pickNewerWithSection: pickNewerWithSection,
    hashNoteText: hashNoteText,
    validateOAuthStateNonce: validateOAuthStateNonce,
    isActionAllowedWhenLocked: isActionAllowedWhenLocked,
    buildWatchedFileSig: buildWatchedFileSig,
    isWatchedFileSeen: isWatchedFileSeen,
    filterUnseenWatchMeta: filterUnseenWatchMeta,
    parsePendingSharePayload: parsePendingSharePayload,
    evaluateBiometricCapability: evaluateBiometricCapability,
    bytesToB64: bytesToB64,
    b64ToBytes: b64ToBytes,
    derivePbkdf2Bits: derivePbkdf2Bits,
    encryptVaultPayload: encryptVaultPayload,
    decryptVaultPayload: decryptVaultPayload,
    reconcileOpenEditorState: reconcileOpenEditorState,
    evaluateAccountSwitchMode: evaluateAccountSwitchMode,
    buildPreImportRollbackVault: buildPreImportRollbackVault,
    extractNotesBaseMap: extractNotesBaseMap,
    vaultContentFingerprint: vaultContentFingerprint,
    mergeVaults: mergeVaults,
    runEtagSyncEngine: runEtagSyncEngine,
    getTrashEntries: getTrashEntries,
    restoreTrashEntry: restoreTrashEntry,
    purgeTrashEntry: purgeTrashEntry,
    emptyTrash: emptyTrash,
    validateImportPayload: validateImportPayload,
    buildImportPreview: buildImportPreview,
    applySelectiveImport: applySelectiveImport,
    renderMarkdownHtml: renderMarkdownHtml,
    toggleMarkdownChecklistLine: toggleMarkdownChecklistLine
  };

  var rootObj = typeof window !== "undefined" ? window : globalThis;
  rootObj.PV_CORE = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})();