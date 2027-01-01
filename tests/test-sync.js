// ProjectVault v1.3.0 -- Automated Sync, Data-Safety, Privacy & UI Logic Test Suite (#29)
// Run locally via: node tests/test-sync.js (also enforced automatically in GitHub Actions CI).
"use strict";

var assert = require("assert");
var fs = require("fs");
var path = require("path");

require("../web/section-presets.js");
var Core = require("../web/vault-core.js");
var Presets = globalThis.PV_SECTION_PRESETS;

var passed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(function () {
      passed++;
      console.log("  [PASS] " + name);
    })
    .catch(function (err) {
      console.error("  [FAIL] " + name + "\n    -> " + (err && err.stack ? err.stack : err));
      process.exit(1);
    });
}

function encodeWordBase31(w) {
  var low = String(w || "").toLowerCase();
  if (low.length < 2 || low.length > 8) return -1;
  var acc = 0;
  for (var i = 0; i < low.length; i++) {
    var code = low.charCodeAt(i) - 96;
    if (code < 1 || code > 26) return -1;
    acc = acc * 31 + code;
  }
  return acc;
}

(async function runAll() {
  console.log("=== ProjectVault v" + Core.PV_APP_VERSION + " Automated Test Suite ===");
  var T0 = 1798620000000;

  await test("#26 Unknown future fields & higher schema numbers survive normalize + merge", function () {
    var raw = {
      schema: 2,
      updatedAt: T0,
      futureRootSetting: "keep_root",
      projects: {
        p1: {
          id: "p1",
          name: "Custom App",
          subtitle: "",
          futureProjField: { ownerTag: "alpha" },
          createdAt: T0 - 1000,
          updatedAt: T0,
          deletedAt: 0,
          sections: {
            sec_general: {
              id: "sec_general",
              name: "General",
              order: 10,
              futureSecColor: "#123456",
              createdAt: T0 - 1000,
              updatedAt: T0,
              deletedAt: 0
            }
          },
          notes: {
            n1: {
              id: "n1",
              title: "Draft",
              content: "Hello",
              sectionId: "sec_general",
              futureNoteMood: "focused",
              createdAt: T0 - 900,
              updatedAt: T0,
              deletedAt: 0
            }
          },
          items: {
            i1: {
              id: "i1",
              title: "Ship v2",
              bucket: "todo",
              notes: "",
              sectionId: "sec_general",
              futureEstHours: 6,
              createdAt: T0 - 800,
              updatedAt: T0,
              deletedAt: 0
            }
          }
        }
      }
    };

    var norm = Core.normalizeVault(raw, T0);
    assert.strictEqual(norm.schema, 2);
    assert.strictEqual(norm.futureRootSetting, "keep_root");
    assert.deepStrictEqual(norm.projects.p1.futureProjField, { ownerTag: "alpha" });
    assert.strictEqual(norm.projects.p1.sections.sec_general.futureSecColor, "#123456");
    assert.strictEqual(norm.projects.p1.notes.n1.futureNoteMood, "focused");
    assert.strictEqual(norm.projects.p1.items.i1.futureEstHours, 6);

    var olderEdit = JSON.parse(JSON.stringify(norm));
    delete olderEdit.projects.p1.items.i1.futureEstHours;
    olderEdit.projects.p1.items.i1.bucket = "done";
    olderEdit.projects.p1.items.i1.updatedAt = T0 + 500;

    var merged = Core.mergeVaults(norm, olderEdit, { nowMs: T0 + 600 }).merged;
    assert.strictEqual(merged.projects.p1.items.i1.bucket, "done");
    assert.strictEqual(merged.projects.p1.items.i1.futureEstHours, 6);
  });

  await test("#9 Moving a task by hand to General sticks across multiple syncs", function () {
    var remote = {
      schema: 1,
      updatedAt: T0,
      projects: {
        p_norm: {
          id: "p_norm",
          name: "Study App",
          subtitle: "",
          createdAt: T0 - 5000,
          updatedAt: T0,
          deletedAt: 0,
          sections: {
            sec_general: { id: "sec_general", name: "General", order: 10, createdAt: T0 - 5000, updatedAt: T0, deletedAt: 0 },
            sec_ui: { id: "sec_ui", name: "UI", order: 20, createdAt: T0 - 4000, updatedAt: T0, deletedAt: 0 }
          },
          notes: {},
          items: {
            t1: {
              id: "t1",
              title: "Button alignment",
              bucket: "todo",
              notes: "",
              sectionId: "sec_ui",
              sectionManual: true,
              createdAt: T0 - 3000,
              updatedAt: T0,
              deletedAt: 0
            }
          }
        }
      }
    };

    var local = JSON.parse(JSON.stringify(remote));
    local.projects.p_norm.items.t1.sectionId = "sec_general";
    local.projects.p_norm.items.t1.sectionManual = true;
    local.projects.p_norm.items.t1.updatedAt = T0 + 1000;

    var sync1 = Core.mergeVaults(local, remote, { nowMs: T0 + 1500 }).merged;
    assert.strictEqual(sync1.projects.p_norm.items.t1.sectionId, "sec_general");

    var sync2 = Core.mergeVaults(sync1, remote, { nowMs: T0 + 2000 }).merged;
    assert.strictEqual(sync2.projects.p_norm.items.t1.sectionId, "sec_general");
  });

  await test("#10 Device clock 5 minutes ahead clamps to current server time (never 2023) and wins over older cloud data", function () {
    var cloudVault = {
      schema: 1,
      updatedAt: T0 - 60000,
      projects: {
        p1: {
          id: "p1",
          name: "Clock Test",
          subtitle: "",
          createdAt: T0 - 120000,
          updatedAt: T0 - 60000,
          deletedAt: 0,
          notes: {
            n1: {
              id: "n1",
              title: "Main",
              content: "Old cloud text",
              sectionId: "sec_general",
              createdAt: T0 - 120000,
              updatedAt: T0 - 60000,
              deletedAt: 0
            }
          },
          items: {}
        }
      }
    };

    var fastDeviceVault = JSON.parse(JSON.stringify(cloudVault));
    fastDeviceVault.projects.p1.notes.n1.content = "Edited on fast-clock device";
    fastDeviceVault.projects.p1.notes.n1.updatedAt = T0 + 5 * 60 * 1000;

    var res = Core.mergeVaults(fastDeviceVault, cloudVault, {
      nowMs: T0,
      baseNotes: { "p1::n1": { content: "Old cloud text", updatedAt: T0 - 60000 } }
    });
    var mergedNote = res.merged.projects.p1.notes.n1;
    assert.strictEqual(mergedNote.content, "Edited on fast-clock device");
    assert.strictEqual(mergedNote.updatedAt, T0);
    assert.ok(mergedNote.updatedAt > 1750000000000, "Timestamp must never drop to 2023");
  });

  await test("#11 Untouched 'My First Project' on a new device is dropped when cloud has real projects", function () {
    var freshBootLocal = Core.createEmptyVault({ nowMs: T0 + 500, isAutoStarter: true });
    var starterIds = Object.keys(freshBootLocal.projects);
    assert.strictEqual(starterIds.length, 1);
    assert.strictEqual(Core.isUntouchedStarterProject(freshBootLocal.projects[starterIds[0]]), true);

    var cloudWithReal = {
      schema: 1,
      updatedAt: T0,
      projects: {
        proj_real: {
          id: "proj_real",
          name: "Real Cloud Project",
          subtitle: "",
          createdAt: T0 - 5000,
          updatedAt: T0,
          deletedAt: 0,
          notes: {},
          items: {}
        }
      }
    };

    var merged = Core.mergeVaults(freshBootLocal, cloudWithReal, { nowMs: T0 + 600 }).merged;
    var live = Core.getLiveProjectsFrom(merged);
    assert.strictEqual(live.length, 1);
    assert.strictEqual(live[0].id, "proj_real");
  });

  await test("#13 Offline edits to the same note on two devices keep both (creates Conflict Copy + History)", function () {
    var baseVault = {
      schema: 1,
      updatedAt: T0,
      projects: {
        p1: {
          id: "p1",
          name: "Notes Sync",
          subtitle: "",
          createdAt: T0 - 9000,
          updatedAt: T0,
          deletedAt: 0,
          notes: {
            n1: {
              id: "n1",
              title: "Architecture",
              content: "Base v1",
              sectionId: "sec_general",
              createdAt: T0 - 9000,
              updatedAt: T0,
              deletedAt: 0
            }
          },
          items: {}
        }
      }
    };
    var baseMap = Core.extractNotesBaseMap(Core.normalizeVault(baseVault, T0));

    var phoneVault = JSON.parse(JSON.stringify(baseVault));
    phoneVault.projects.p1.notes.n1.content = "Phone offline paragraph";
    phoneVault.projects.p1.notes.n1.updatedAt = T0 + 1000;

    var pcVault = JSON.parse(JSON.stringify(baseVault));
    pcVault.projects.p1.notes.n1.content = "PC offline paragraph";
    pcVault.projects.p1.notes.n1.updatedAt = T0 + 2000;

    var res = Core.mergeVaults(pcVault, phoneVault, { nowMs: T0 + 3000, baseNotes: baseMap });
    assert.strictEqual(res.conflicts.length, 1);

    var liveNotes = Core.getLiveNotes(res.merged.projects.p1, "all");
    assert.strictEqual(liveNotes.length, 2);
    var contents = liveNotes.map(function (n) { return n.content; });
    assert.ok(contents.indexOf("PC offline paragraph") >= 0);
    assert.ok(contents.indexOf("Phone offline paragraph") >= 0);
  });

  await test("#14 & #17 ETag sync engine skips PUT on 304/idle and retries cleanly on HTTP 412 concurrent save", async function () {
    var serverState = Core.normalizeVault({
      schema: 1,
      updatedAt: T0,
      projects: {
        p1: Core.createStarterProject("Shared App", "", { id: "p1", nowMs: T0, isAutoStarter: false })
      }
    }, T0);
    var serverEtag = "etag_v1";
    var putCalls = 0;

    var devAVault = JSON.parse(JSON.stringify(serverState));
    var syncedFp = Core.vaultContentFingerprint(devAVault);

    var idleRes = await Core.runEtagSyncEngine({
      getLocalVault: function () { return devAVault; },
      setLocalVault: function (v) { devAVault = v; },
      lastSyncedEtag: serverEtag,
      lastSyncedFingerprint: syncedFp,
      nowMs: T0 + 100,
      httpGet: function (hdrs) {
        assert.strictEqual(hdrs["If-None-Match"], "etag_v1");
        return Promise.resolve({ status: 304, etag: serverEtag, data: null });
      },
      httpPut: function () {
        putCalls++;
        return Promise.resolve({ status: 200, etag: "etag_v2", data: null });
      }
    });
    assert.strictEqual(idleRes.skippedPut, true);
    assert.strictEqual(idleRes.localChanged, false);
    assert.strictEqual(putCalls, 0);

    devAVault.projects.p1.items.itemA = {
      id: "itemA", title: "From Device A", bucket: "todo", notes: "", sectionId: "sec_general",
      sectionManual: true, createdAt: T0 + 500, updatedAt: T0 + 500, deletedAt: 0
    };

    var injectedConcurrentSave = false;
    var raceRes = await Core.runEtagSyncEngine({
      getLocalVault: function () { return devAVault; },
      setLocalVault: function (v) { devAVault = v; },
      lastSyncedEtag: serverEtag,
      lastSyncedFingerprint: syncedFp,
      nowMs: T0 + 600,
      httpGet: function () {
        return Promise.resolve({
          status: 200,
          etag: serverEtag,
          data: JSON.parse(JSON.stringify(serverState))
        });
      },
      httpPut: function (body, hdrs) {
        putCalls++;
        if (!injectedConcurrentSave) {
          injectedConcurrentSave = true;
          serverState.projects.p1.items.itemB = {
            id: "itemB", title: "From Device B", bucket: "idea", notes: "", sectionId: "sec_general",
            sectionManual: true, createdAt: T0 + 550, updatedAt: T0 + 550, deletedAt: 0
          };
          serverEtag = "etag_v2_from_B";
          assert.strictEqual(hdrs["if-match"], "etag_v1");
          return Promise.resolve({ status: 412, etag: serverEtag, data: null });
        }
        assert.strictEqual(hdrs["if-match"], "etag_v2_from_B");
        serverState = JSON.parse(JSON.stringify(body));
        serverEtag = "etag_v3_merged";
        return Promise.resolve({ status: 200, etag: serverEtag, data: serverState });
      }
    });

    assert.strictEqual(raceRes.attempts, 2);
    assert.ok(serverState.projects.p1.items.itemA, "Device A item preserved");
    assert.ok(serverState.projects.p1.items.itemB, "Device B concurrent item preserved");
  });

  await test("#15 & Idea r3 Strict import validation rejects wrong JSONs and selective import applies only chosen items", function () {
    assert.strictEqual(Core.validateImportPayload({ name: "pkg", version: "1.0.0" }).ok, false);
    assert.strictEqual(Core.validateImportPayload([]).ok, false);
    assert.strictEqual(Core.validateImportPayload({ projects: {} }).ok, false);

    var cur = Core.normalizeVault({
      schema: 1,
      updatedAt: T0,
      projects: {
        p1: Core.createStarterProject("Alpha", "", { id: "p1", nowMs: T0, isAutoStarter: false })
      }
    }, T0);

    var incoming = JSON.parse(JSON.stringify(cur));
    incoming.projects.p1.items.keep_me = {
      id: "keep_me", title: "Import This", bucket: "todo", notes: "", sectionId: "sec_general",
      createdAt: T0 + 100, updatedAt: T0 + 100, deletedAt: 0
    };
    incoming.projects.p1.items.skip_me = {
      id: "skip_me", title: "Skip This", bucket: "idea", notes: "", sectionId: "sec_general",
      createdAt: T0 + 100, updatedAt: T0 + 100, deletedAt: 0
    };

    var preview = Core.buildImportPreview(cur, incoming, T0 + 200);
    assert.strictEqual(preview.ok, true);
    assert.strictEqual(preview.summary.newItems, 2);

    var applied = Core.applySelectiveImport(
      cur,
      incoming,
      { "item::p1::keep_me": true, "item::p1::skip_me": false },
      { nowMs: T0 + 300 }
    );
    assert.ok(applied.merged.projects.p1.items.keep_me);
    assert.ok(!applied.merged.projects.p1.items.skip_me);
  });

  await test("#24 & #25 Arabic Unicode slugify and local calendar date formatting", function () {
    var arabicName = "\u0645\u0634\u0631\u0648\u0639 \u062c\u062f\u064a\u062f 2026";
    var expectedSlug = "\u0645\u0634\u0631\u0648\u0639_\u062c\u062f\u064a\u062f_2026";
    assert.strictEqual(Core.slugify(arabicName), expectedSlug);
    var localDay = Core.localDateYmd(new Date(2026, 11, 30, 0, 30, 0));
    assert.strictEqual(localDay, "2026-12-30");
  });

  await test("Ideas r1, r2, r5, r6, r7: 30-day Trash restore, Note History diff, Pin/Order sort, and Markdown checklist toggle", function () {
    var v = Core.normalizeVault({
      schema: 1,
      updatedAt: T0,
      projects: {
        p1: Core.createStarterProject("Main", "", { id: "p1", nowMs: T0, isAutoStarter: false })
      }
    }, T0);
    v.projects.p1.items.del1 = {
      id: "del1", title: "Deleted Task", bucket: "todo", notes: "", sectionId: "sec_general",
      createdAt: T0 - 1000, updatedAt: T0 - 100, deletedAt: T0 - 100
    };
    var trash = Core.getTrashEntries(v, T0, 30);
    assert.strictEqual(trash.length, 1);
    Core.restoreTrashEntry(v, trash[0], T0 + 50);
    assert.strictEqual(v.projects.p1.items.del1.deletedAt, 0);

    var note = { id: "n1", title: "Spec", content: "Line 1\nLine 2 new", history: [] };
    Core.pushNoteHistory(note, "Spec", "Line 1\nLine 2 old", T0);
    assert.strictEqual(note.history.length, 1);
    var d = Core.diffLines(note.history[0].content, note.content);
    assert.ok(d.some(function (x) { return x.type === "del" && x.line === "Line 2 old"; }));
    assert.ok(d.some(function (x) { return x.type === "add" && x.line === "Line 2 new"; }));

    var sorted = Core.sortBucketItems([
      { id: "a", pinned: false, order: 20, updatedAt: 500 },
      { id: "b", pinned: false, order: 10, updatedAt: 100 },
      { id: "c", pinned: true, order: 99, updatedAt: 50 }
    ]);
    assert.deepStrictEqual(sorted.map(function (x) { return x.id; }), ["c", "b", "a"]);

    var md = "# Heading\n<script>alert(1)</script>\n- [ ] Test step 1\n```ps1\ncargo test\n```";
    var rendered = Core.renderMarkdownHtml(md);
    assert.ok(rendered.html.indexOf("<script>") === -1, "Raw script tag must be escaped");
    assert.strictEqual(rendered.codeBlocks[0], "cargo test");
    var toggled = Core.toggleMarkdownChecklistLine(md, 2);
    assert.ok(toggled.indexOf("- [x] Test step 1") >= 0);
  });

  await test("#30 ZM Core section rules classify #284+ tasks accurately", function () {
    assert.strictEqual(
      Presets.classifyText("zm_core", "#290 Add historical ping latency comparison chart", ""),
      "sec_zm_ping"
    );
    assert.strictEqual(
      Presets.classifyText("zm_core", "#291 WebResourceRequested live stream shield tweak", ""),
      "sec_zm_websites"
    );
    assert.strictEqual(
      Presets.classifyText("zm_core", "#292 ETW 1% Low HUD graph in overlay.html", ""),
      "sec_zm_perf"
    );
  });

  await test("#6 & #46 All git-tracked repo files contain zero Windows user paths, Bluetooth MACs, or personal tokens", function () {
    var cp = require("child_process");
    var repoRoot = path.join(__dirname, "..");
    var genericPatterns = [
      /[A-Za-z]:\\+Users\\+/i,
      /[A-Za-z]:\/+Users\/+/i,
      /\b(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}\b/
    ];
    var blockedCodes = { 197: true, 783250: true, 148266544864: true };
    var tracked = cp
      .execFileSync("git", ["ls-files"], { cwd: repoRoot, encoding: "utf8" })
      .split(/\r?\n/)
      .filter(Boolean);
    assert.ok(tracked.length >= 15, "Expected git ls-files to list tracked repository files");
    tracked.forEach(function (rel) {
      if (rel === "web/firebase-config.js" || /\.(ico|png|jpg|jpeg|webp|gif)$/i.test(rel)) return;
      var full = path.join(repoRoot, rel);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return;
      var txt = fs.readFileSync(full, "utf8");
      genericPatterns.forEach(function (re) {
        assert.strictEqual(re.test(txt), false, "Forbidden path/MAC pattern in " + rel);
      });
      var words = txt.match(/\b[A-Za-z]{2,8}\b/g) || [];
      for (var i = 0; i < words.length; i++) {
        var c = encodeWordBase31(words[i]);
        assert.strictEqual(Boolean(blockedCodes[c]), false, "Forbidden personal token in " + rel);
      }
    });
  });

  await test("#4 OAuth 3-minute cryptographic state nonce validator rejects unsolicited, mismatched, and expired links", function () {
    var pending = { state: "a1b2c3d4e5f60718293a4b5c6d7e8f90", expiresAt: T0 + 180000 };
    assert.strictEqual(Core.validateOAuthStateNonce(null, pending.state, T0), false);
    assert.strictEqual(Core.validateOAuthStateNonce(pending, "", T0), false);
    assert.strictEqual(Core.validateOAuthStateNonce(pending, "wrong_nonce_value_1234567890", T0), false);
    assert.strictEqual(Core.validateOAuthStateNonce(pending, pending.state, T0 + 180001), false);
    assert.strictEqual(Core.validateOAuthStateNonce(pending, pending.state, T0 + 120000), true);
  });

  await test("#12 & #32 Account switch & first-login guard defaults to Merge with local edits and isolates second Google accounts", function () {
    var same = Core.evaluateAccountSwitchMode({ uid: "u1", email: "a@test.io" }, { uid: "u1", email: "a@test.io" }, true);
    assert.strictEqual(same.mode, "same_owner");

    var firstWithEdits = Core.evaluateAccountSwitchMode(null, { uid: "u1", email: "a@test.io" }, true);
    assert.strictEqual(firstWithEdits.mode, "first_link");
    assert.strictEqual(firstWithEdits.primaryAction, "merge");
    assert.strictEqual(firstWithEdits.requireBackupBeforeCloudOnly, true);
    assert.strictEqual(firstWithEdits.preserveLocalIfCloudEmpty, true);

    var secondAcct = Core.evaluateAccountSwitchMode({ uid: "u1", email: "a@test.io" }, { uid: "u2", email: "b@test.io" }, true);
    assert.strictEqual(secondAcct.mode, "different_owner");
    assert.strictEqual(secondAcct.primaryAction, "cloud_only");
    assert.strictEqual(secondAcct.requireBackupBeforeCloudOnly, true);
    assert.strictEqual(secondAcct.preserveLocalIfCloudEmpty, false);
  });

  await test("#31 Undo Last Import (buildPreImportRollbackVault) outranks synced cloud imports and tombstones added items", function () {
    var snap = Core.normalizeVault({
      schema: 1,
      updatedAt: T0,
      projects: {
        p1: {
          id: "p1",
          name: "Core App",
          subtitle: "",
          createdAt: T0 - 5000,
          updatedAt: T0,
          deletedAt: 0,
          notes: {
            n1: { id: "n1", title: "Spec", content: "Original spec", sectionId: "sec_general", createdAt: T0 - 4000, updatedAt: T0, deletedAt: 0 }
          },
          items: {
            t1: { id: "t1", title: "Existing Task", bucket: "todo", notes: "", sectionId: "sec_general", createdAt: T0 - 3000, updatedAt: T0, deletedAt: 0 }
          }
        }
      }
    }, T0);

    var postImport = JSON.parse(JSON.stringify(snap));
    postImport.projects.p1.items.t1.bucket = "done";
    postImport.projects.p1.items.t1.updatedAt = T0 + 2000;
    postImport.projects.p1.items.t_bad = {
      id: "t_bad", title: "Imported By Mistake", bucket: "todo", notes: "", sectionId: "sec_general",
      createdAt: T0 + 2000, updatedAt: T0 + 2000, deletedAt: 0
    };
    postImport.projects.p_extra = Core.createStarterProject("Extra Imported Proj", "", { id: "p_extra", nowMs: T0 + 2000, isAutoStarter: false });
    var syncedCloudCopy = JSON.parse(JSON.stringify(postImport));

    var rolledBack = Core.buildPreImportRollbackVault(postImport, snap, T0 + 2500);
    var afterCloudSync = Core.mergeVaults(rolledBack, syncedCloudCopy, { nowMs: T0 + 3000 }).merged;
    assert.strictEqual(afterCloudSync.projects.p1.items.t1.bucket, "todo");
    assert.ok(afterCloudSync.projects.p1.items.t_bad.deletedAt > 0, "Imported item must stay tombstoned after cloud sync");
    assert.ok(afterCloudSync.projects.p_extra.deletedAt > 0, "Imported project must stay tombstoned after cloud sync");
  });

  await test("#33 Import Preview & Selective Import handle Priority/Pin/Due, section renames, tombstones & older backup recovery", function () {
    var cur = Core.normalizeVault({
      schema: 1,
      updatedAt: T0 + 5000,
      projects: {
        p1: {
          id: "p1",
          name: "Tracker",
          subtitle: "",
          createdAt: T0,
          updatedAt: T0 + 5000,
          deletedAt: 0,
          sections: {
            sec_general: { id: "sec_general", name: "General", order: 10, createdAt: T0, updatedAt: T0, deletedAt: 0 }
          },
          notes: {
            n_main: { id: "n_main", title: "Main", content: "Accidental overwrite today", sectionId: "sec_general", createdAt: T0, updatedAt: T0 + 5000, deletedAt: 0 },
            n_junk: { id: "n_junk", title: "Conflict Junk", content: "Delete me", sectionId: "sec_general", createdAt: T0, updatedAt: T0 + 1000, deletedAt: 0 }
          },
          items: {
            t1: { id: "t1", title: "Ship patch", bucket: "todo", notes: "", sectionId: "sec_general", priority: "", pinned: false, dueDate: "", createdAt: T0, updatedAt: T0 + 1000, deletedAt: 0 }
          }
        }
      }
    }, T0 + 5000);

    var delta = JSON.parse(JSON.stringify(cur));
    delta.projects.p1.sections.sec_general.name = "Core Tab";
    delta.projects.p1.sections.sec_general.updatedAt = T0 + 6000;
    delta.projects.p1.notes.n_junk.deletedAt = T0 + 6000;
    delta.projects.p1.notes.n_junk.updatedAt = T0 + 6000;
    delta.projects.p1.items.t1.priority = "crit";
    delta.projects.p1.items.t1.pinned = true;
    delta.projects.p1.items.t1.dueDate = "2027-01-15";
    delta.projects.p1.items.t1.updatedAt = T0 + 6000;
    delta.projects.p1.notes.n_main.content = "Good backup from yesterday";
    delta.projects.p1.notes.n_main.updatedAt = T0 + 2000;

    var pvDefault = Core.buildImportPreview(cur, delta, T0 + 6500, { includeOlder: false });
    assert.strictEqual(pvDefault.summary.updatedSections, 1);
    assert.strictEqual(pvDefault.summary.deletedNotes, 1);
    assert.strictEqual(pvDefault.summary.updatedItems, 1);
    assert.strictEqual(pvDefault.summary.olderDiffSkipped, 1);

    var pvWithOlder = Core.buildImportPreview(cur, delta, T0 + 6500, { includeOlder: true });
    assert.ok(pvWithOlder.entries.some(function (e) { return e.key === "note::p1::n_main" && e.status === "older"; }));

    var sel = {
      "sec::p1::sec_general": true,
      "note::p1::n_junk": true,
      "item::p1::t1": true,
      "note::p1::n_main": true
    };
    var res = Core.applySelectiveImport(cur, delta, sel, { nowMs: T0 + 7000 });
    assert.strictEqual(res.merged.projects.p1.sections.sec_general.name, "Core Tab");
    assert.ok(res.merged.projects.p1.notes.n_junk.deletedAt > 0);
    assert.strictEqual(res.merged.projects.p1.items.t1.priority, "crit");
    assert.strictEqual(res.merged.projects.p1.items.t1.pinned, true);
    assert.strictEqual(res.merged.projects.p1.items.t1.dueDate, "2027-01-15");
    assert.strictEqual(res.merged.projects.p1.notes.n_main.content, "Good backup from yesterday");
    assert.ok(res.merged.projects.p1.notes.n_main.updatedAt > T0 + 5000);
  });

  await test("#42 Hash-based baseNotes stores zero plaintext note content and prevents bogus Conflict Copies when baseNotes is null", function () {
    var cloudV = Core.normalizeVault({
      schema: 1,
      updatedAt: T0,
      projects: {
        p1: {
          id: "p1",
          name: "Notes App",
          subtitle: "",
          createdAt: T0 - 5000,
          updatedAt: T0,
          deletedAt: 0,
          notes: {
            n1: { id: "n1", title: "Draft", content: "Secret v1 text", sectionId: "sec_general", createdAt: T0 - 5000, updatedAt: T0 - 1000, deletedAt: 0 }
          },
          items: {}
        }
      }
    }, T0);
    var bMap = Core.extractNotesBaseMap(cloudV);
    assert.strictEqual(typeof bMap["p1::n1"].hash, "string");
    assert.strictEqual(bMap["p1::n1"].content, undefined, "baseNotes must not store raw plaintext note content");

    var localEdited = JSON.parse(JSON.stringify(cloudV));
    localEdited.projects.p1.notes.n1.content = "Secret v2 updated offline";
    localEdited.projects.p1.notes.n1.updatedAt = T0 + 1000;

    var firstSyncNoBase = Core.mergeVaults(localEdited, cloudV, { nowMs: T0 + 1500, baseNotes: null });
    assert.strictEqual(firstSyncNoBase.conflicts.length, 0, "Must not spawn false Conflict Copy when baseNotes is null");
    assert.strictEqual(Core.getLiveNotes(firstSyncNoBase.merged.projects.p1, "all").length, 1);
    assert.strictEqual(firstSyncNoBase.merged.projects.p1.notes.n1.content, "Secret v2 updated offline");
    assert.strictEqual(firstSyncNoBase.merged.projects.p1.notes.n1.history.length, 1);
  });

  await test("#7 & #8 Focused open-note reconciliation updates clean screen text, preserves dual-typing, and recovers deleted notes", function () {
    var v = Core.normalizeVault({
      schema: 1,
      updatedAt: T0,
      projects: {
        p1: {
          id: "p1",
          name: "Editor Guard",
          subtitle: "",
          createdAt: T0 - 5000,
          updatedAt: T0,
          deletedAt: 0,
          notes: {
            n1: { id: "n1", title: "Live Spec", content: "Remote updated v2", sectionId: "sec_general", createdAt: T0 - 4000, updatedAt: T0 + 500, deletedAt: 0 }
          },
          items: {}
        }
      }
    }, T0 + 500);

    var cleanSnap = { projId: "p1", noteId: "n1", loadedContent: "Old v1", loadedUpdatedAt: T0, dirty: false };
    var rClean = Core.reconcileOpenEditorState(v, cleanSnap, "Old v1", "sec_general", T0 + 600);
    assert.strictEqual(rClean.outcome, "update_clean_editor");
    assert.strictEqual(rClean.content, "Remote updated v2");

    var dirtySnap = { projId: "p1", noteId: "n1", loadedContent: "Old v1", loadedUpdatedAt: T0, dirty: true };
    var rBoth = Core.reconcileOpenEditorState(v, dirtySnap, "My local unsaved typing", "sec_general", T0 + 700);
    assert.strictEqual(rBoth.outcome, "kept_both_versions");
    assert.strictEqual(v.projects.p1.notes.n1.content, "My local unsaved typing");
    assert.strictEqual(v.projects.p1.notes[rBoth.conflictNoteId].content, "Remote updated v2");

    v.projects.p1.notes.n1.deletedAt = T0 + 900;
    v.projects.p1.notes.n1.updatedAt = T0 + 900;
    var rRec = Core.reconcileOpenEditorState(v, dirtySnap, "Typed while phone deleted note", "sec_general", T0 + 1000);
    assert.strictEqual(rRec.outcome, "recovered_deleted");
    assert.strictEqual(v.projects.p1.notes[rRec.noteId].content, "Typed while phone deleted note");
    assert.ok(v.projects.p1.notes[rRec.noteId].title.indexOf("(Recovered)") >= 0);
  });

  await test("#34 App Lock action gate blocks all workspace/modal actions while locked and allows only PIN/Biometric unlock", function () {
    assert.strictEqual(Core.isActionAllowedWhenLocked(true, "open-settings"), false);
    assert.strictEqual(Core.isActionAllowedWhenLocked(true, "export-vault"), false);
    assert.strictEqual(Core.isActionAllowedWhenLocked(true, "new-project"), false);
    assert.strictEqual(Core.isActionAllowedWhenLocked(true, "delete-item"), false);
    assert.strictEqual(Core.isActionAllowedWhenLocked(true, "unlock-pin"), true);
    assert.strictEqual(Core.isActionAllowedWhenLocked(true, "unlock-biometric"), true);
    assert.strictEqual(Core.isActionAllowedWhenLocked(false, "open-settings"), true);
  });

  await test("#35 Empty Trash / Delete Forever wipes deleted text across exports + cloud sync and prunes >30-day tombstones", function () {
    var v = Core.normalizeVault({
      schema: 1,
      updatedAt: T0,
      projects: {
        p1: {
          id: "p1",
          name: "Privacy App",
          subtitle: "",
          createdAt: T0 - 9000,
          updatedAt: T0,
          deletedAt: 0,
          notes: {
            n_keep: { id: "n_keep", title: "Keep", content: "Active note", sectionId: "sec_general", createdAt: T0 - 8000, updatedAt: T0, deletedAt: 0 },
            n_secret: {
              id: "n_secret",
              title: "Retired TokenTitle",
              content: "TOP_SECRET_DELETED_STRING_991",
              sectionId: "sec_general",
              history: [{ ts: T0 - 5000, title: "Old", content: "OLD_HISTORY_SECRET_882" }],
              createdAt: T0 - 7000,
              updatedAt: T0 - 500,
              deletedAt: T0 - 500
            },
            n_expired: {
              id: "n_expired",
              title: "Expired 45d Ago",
              content: "EXPIRED_45_DAYS_SECRET",
              sectionId: "sec_general",
              createdAt: T0 - 50 * 86400000,
              updatedAt: T0 - 45 * 86400000,
              deletedAt: T0 - 45 * 86400000
            }
          },
          items: {}
        }
      }
    }, T0);

    assert.strictEqual(v.projects.p1.notes.n_expired, undefined, ">30-day tombstone must be pruned automatically");
    var cloudBeforePurge = JSON.parse(JSON.stringify(v));

    assert.strictEqual(Core.getTrashEntries(v, T0).length, 1);
    var purgedCount = Core.emptyTrash(v, T0 + 1000);
    assert.strictEqual(purgedCount, 1);
    assert.strictEqual(Core.getTrashEntries(v, T0 + 1000).length, 0);

    var exportedJson = JSON.stringify(v);
    assert.strictEqual(exportedJson.indexOf("TOP_SECRET_DELETED_STRING_991"), -1);
    assert.strictEqual(exportedJson.indexOf("OLD_HISTORY_SECRET_882"), -1);
    assert.strictEqual(exportedJson.indexOf("Retired TokenTitle"), -1);

    var afterCloudMerge = Core.mergeVaults(v, cloudBeforePurge, { nowMs: T0 + 2000 }).merged;
    assert.strictEqual(JSON.stringify(afterCloudMerge).indexOf("TOP_SECRET_DELETED_STRING_991"), -1, "Cloud sync must not resurrect purged note text");
  });

  await test("#43 AES-256-GCM cloud encryption encrypts/decrypts, rejects wrong password, rotates password, and forcePut uploads format changes", async function () {
    var plainVault = Core.normalizeVault({
      schema: 1,
      updatedAt: T0,
      projects: {
        p1: Core.createStarterProject("Encrypted Proj", "", { id: "p1", nowMs: T0, isAutoStarter: false })
      }
    }, T0);

    var enc1 = await Core.encryptVaultPayload(plainVault, "pass_alpha_123", 12000);
    assert.strictEqual(enc1.encrypted, true);
    assert.strictEqual(JSON.stringify(enc1).indexOf("Encrypted Proj"), -1);

    var wrongRejected = false;
    try {
      await Core.decryptVaultPayload(enc1, "wrong_password_999");
    } catch (e) {
      wrongRejected = true;
    }
    assert.strictEqual(wrongRejected, true, "Wrong password must reject decryption");

    var dec1 = await Core.decryptVaultPayload(enc1, "pass_alpha_123");
    assert.strictEqual(dec1.projects.p1.name, "Encrypted Proj");

    var enc2 = await Core.encryptVaultPayload(dec1, "pass_rotated_456", 12000);
    var dec2 = await Core.decryptVaultPayload(enc2, "pass_rotated_456");
    assert.strictEqual(dec2.projects.p1.name, "Encrypted Proj");

    var putCount = 0;
    var fp = Core.vaultContentFingerprint(plainVault);
    var forcedRes = await Core.runEtagSyncEngine({
      forcePut: true,
      getLocalVault: function () { return plainVault; },
      setLocalVault: function (v) { plainVault = v; },
      lastSyncedEtag: "etag_same",
      lastSyncedFingerprint: fp,
      nowMs: T0 + 100,
      httpGet: function (hdrs) {
        assert.strictEqual(hdrs["If-None-Match"], undefined, "forcePut must not send If-None-Match");
        return Promise.resolve({ status: 200, etag: "etag_same", data: JSON.parse(JSON.stringify(plainVault)) });
      },
      httpPut: function () {
        putCount++;
        return Promise.resolve({ status: 200, etag: "etag_new_enc" });
      }
    });
    assert.strictEqual(forcedRes.skippedPut, false);
    assert.strictEqual(putCount, 1, "forcePut must upload re-encrypted or disabled-encryption payload even when vault content is unchanged");
  });

  await test("#36 Column reorder helper moves items up/down within pin group without disturbing pinned-first order", function () {
    var proj = Core.createStarterProject("Board App", "", { id: "p_ord", nowMs: T0, isAutoStarter: false });
    proj.items = {
      pin1: { id: "pin1", title: "Pinned Top", bucket: "todo", notes: "", sectionId: "sec_general", pinned: true, order: null, createdAt: T0, updatedAt: T0 + 300, deletedAt: 0 },
      u1:   { id: "u1", title: "Unpinned 1", bucket: "todo", notes: "", sectionId: "sec_general", pinned: false, order: null, createdAt: T0, updatedAt: T0 + 200, deletedAt: 0 },
      u2:   { id: "u2", title: "Unpinned 2", bucket: "todo", notes: "", sectionId: "sec_general", pinned: false, order: null, createdAt: T0, updatedAt: T0 + 100, deletedAt: 0 }
    };
    assert.strictEqual(Core.reorderBucketItemByStep(proj, "u1", "all", -1, T0 + 500), false, "First unpinned item cannot jump above pinned group");
    assert.strictEqual(Core.reorderBucketItemByStep(proj, "u2", "all", -1, T0 + 600), true);
    var orderedIds = Core.getLiveItems(proj, "all").map(function (x) { return x.id; });
    assert.deepStrictEqual(orderedIds, ["pin1", "u2", "u1"]);
  });

  await test("#37 Smart Note History preserves pre-session baseline, ignores <15-char noise, and coalesces rapid burst pauses", function () {
    var note = {
      id: "n_hist",
      title: "Architecture",
      content: "Day 1 baseline content",
      history: [
        { ts: T0 - 3 * 86400000, title: "Architecture", content: "Day -3 version" },
        { ts: T0 - 2 * 86400000, title: "Architecture", content: "Day -2 version" },
        { ts: T0 - 1 * 86400000, title: "Architecture", content: "Day -1 version" }
      ]
    };

    note.content = "Day 1 baseline content + first major paragraph added in today session";
    assert.strictEqual(Core.recordNoteBaselineIfDue(note, "Architecture", "Day 1 baseline content", T0, T0 + 1000), true);
    assert.strictEqual(note.history.length, 4);
    assert.strictEqual(note.history[3].content, "Day 1 baseline content");

    note.content = "Day 1 baseline content!";
    assert.strictEqual(
      Core.recordNoteBaselineIfDue(note, "Architecture", "Day 1 baseline content?", T0 + 20000, T0 + 20000),
      false,
      "<15-char noise within 10m session must be ignored"
    );

    var pause1 = "Day 1 baseline content + first major paragraph added in today session";
    var pause2 = pause1 + " + second substantial paragraph added 1m later";
    var pause3 = pause2 + " + third substantial paragraph added 2m later";
    note.content = pause2;
    assert.strictEqual(Core.recordNoteBaselineIfDue(note, "Architecture", pause1, T0 + 60000, T0 + 60000), true);
    assert.strictEqual(note.history.length, 5);

    note.content = pause3;
    assert.strictEqual(Core.recordNoteBaselineIfDue(note, "Architecture", pause2, T0 + 120000, T0 + 120000), true);
    assert.strictEqual(note.history.length, 5, "Burst checkpoint within 10m must coalesce in place without evicting older days");
    assert.strictEqual(note.history[0].content, "Day -3 version");
    assert.strictEqual(note.history[3].content, "Day 1 baseline content");
    assert.strictEqual(note.history[4].content, pause2);
  });

  await test("#38 Markdown View protects ** and links inside inline backticks and renders numbered lists as <ol>", function () {
    var md = [
      "Check `src/**/*.rs` and `lib/**/*.rs` plus `[raw](https://example.com)` and **Real Bold**.",
      "1. First step",
      "2. Second step",
      "- Bullet item"
    ].join("\n");
    var out = Core.renderMarkdownHtml(md).html;
    assert.ok(out.indexOf('<code class="md-inline-code">src/**/*.rs</code>') >= 0, "Glob ** inside backticks must remain untouched");
    assert.ok(out.indexOf('<code class="md-inline-code">lib/**/*.rs</code>') >= 0, "Pair of ** globs across two code spans must not turn into <strong>");
    assert.ok(out.indexOf('<code class="md-inline-code">[raw](https://example.com)</code>') >= 0, "Markdown link inside backticks must remain literal code");
    assert.ok(out.indexOf("<strong>Real Bold</strong>") >= 0);
    assert.ok(out.indexOf('<ol class="md-ol"><li dir="auto">First step</li><li dir="auto">Second step</li></ol>') >= 0, "1./2. lines must render inside <ol>");
    assert.ok(out.indexOf('<ul class="md-ul"><li dir="auto">Bullet item</li></ul>') >= 0);
  });

  await test("#36 & r5 Tauri Windows config sets dragDropEnabled: false and UI stays CSP & Text-node drag-safe", function () {
    var repoRoot = path.join(__dirname, "..");
    var tauriCfg = JSON.parse(fs.readFileSync(path.join(repoRoot, "src-tauri", "tauri.conf.json"), "utf8"));
    var wins = (tauriCfg && tauriCfg.app && tauriCfg.app.windows) || [];
    assert.ok(wins.length >= 1, "Expected at least one Tauri window config");
    wins.forEach(function (w) {
      assert.strictEqual(
        w.dragDropEnabled,
        false,
        "Tauri window must set dragDropEnabled: false so HTML5 drag-and-drop works on Windows WebView2"
      );
    });
    ["web/index.html", "web/app.js"].forEach(function (rel) {
      var txt = fs.readFileSync(path.join(repoRoot, rel), "utf8");
      assert.strictEqual(/style\s*=\s*['\x22]/i.test(txt), false, "Forbidden inline style attribute in " + rel);
    });
    var appJs = fs.readFileSync(path.join(repoRoot, "web", "app.js"), "utf8");
    assert.ok(appJs.indexOf('closestEl(e.target, ".card-drag-grip")') >= 0);
    assert.ok(appJs.indexOf('closestEl(e.target, ".bucket-col[data-drop-bucket]")') >= 0);
  });

  await test("#39 & #45 Win32 dialogs bind owner HWND with DialogGuard, and Watch Folder skips file reads for seen metadata", function () {
    var repoRoot = path.join(__dirname, "..");
    var rustMain = fs.readFileSync(path.join(repoRoot, "src-tauri", "src", "main.rs"), "utf8");
    assert.strictEqual(rustMain.indexOf("hwnd_owner: 0"), -1, "Win32 dialogs must not pass unowned hwnd_owner: 0");
    assert.strictEqual((rustMain.match(/hwnd_owner:\s*owner_hwnd/g) || []).length, 2, "Both Save-As and Browse-Folder must bind owner_hwnd");
    assert.ok(rustMain.indexOf("DialogGuard::try_acquire()") >= 0, "Win32 dialogs must guard against duplicate concurrent windows");

    var scanStart = rustMain.indexOf("async fn pv_scan_watch_folder");
    var readStart = rustMain.indexOf("async fn pv_read_watched_file");
    assert.ok(scanStart > 0 && readStart > scanStart, "Expected both pv_scan_watch_folder and pv_read_watched_file commands");
    var scanBody = rustMain.slice(scanStart, readStart);
    assert.strictEqual(scanBody.indexOf("read_to_string"), -1, "pv_scan_watch_folder must return metadata only without reading file contents");
    assert.ok(rustMain.slice(readStart).indexOf("canon_file.parent() != Some(canon_dir.as_path())") >= 0, "pv_read_watched_file must confine reads to watched folder");

    var metaList = [
      { name: "delta_a.json", path: "/watch/delta_a.json", modifiedMs: 1000, sizeBytes: 4096 },
      { name: "delta_b.json", path: "/watch/delta_b.json", modifiedMs: 2000, sizeBytes: 8192 }
    ];
    var seenMap = {};
    seenMap[Core.buildWatchedFileSig(metaList[0])] = T0;
    seenMap["/watch/delta_b.json::2000"] = T0;
    assert.strictEqual(Core.filterUnseenWatchMeta(metaList, seenMap).length, 0, "Second scan with unchanged metadata must schedule 0 file reads");

    var updatedList = [
      metaList[0],
      { name: "delta_b.json", path: "/watch/delta_b.json", modifiedMs: 2500, sizeBytes: 8300 }
    ];
    var unseenAfterEdit = Core.filterUnseenWatchMeta(updatedList, seenMap);
    assert.strictEqual(unseenAfterEdit.length, 1, "Modified timestamp/size must schedule exactly 1 file read");
    assert.strictEqual(unseenAfterEdit[0].name, "delta_b.json");
  });

  await test("#47 CI workflow separates Pages upload from deploy, scopes Pages artifact by run_attempt, and sets overwrite:true on binary artifacts", function () {
    var repoRoot = path.join(__dirname, "..");
    var wf = fs.readFileSync(path.join(repoRoot, ".github", "workflows", "deploy_web_and_apk.yml"), "utf8");
    var prepIdx = wf.indexOf("  prepare-web:");
    var depIdx  = wf.indexOf("  deploy-web:");
    var apkIdx  = wf.indexOf("  build-apk:");
    assert.ok(prepIdx > 0 && depIdx > prepIdx && apkIdx > depIdx, "prepare-web and deploy-web must be separate sequential jobs");

    var prepBlock = wf.slice(prepIdx, depIdx);
    var depBlock  = wf.slice(depIdx, apkIdx);
    assert.ok(prepBlock.indexOf("actions/upload-pages-artifact@v5") >= 0, "prepare-web must upload Pages artifact via v5");
    assert.strictEqual(prepBlock.indexOf("actions/deploy-pages"), -1, "prepare-web must not run deploy-pages in the same job");
    assert.ok(prepBlock.indexOf("github-pages-${GITHUB_RUN_ATTEMPT}") >= 0, "Pages artifact name must include GITHUB_RUN_ATTEMPT");

    assert.strictEqual(depBlock.indexOf("actions/upload-pages-artifact"), -1, "deploy-web must not re-upload Pages artifact");
    assert.ok(depBlock.indexOf("needs: prepare-web") >= 0, "deploy-web must depend on prepare-web");
    assert.ok(depBlock.indexOf("artifact_name: ${{ needs.prepare-web.outputs.pages_artifact }}") >= 0, "deploy-web must consume prepare-web pages_artifact output");
    assert.ok(depBlock.indexOf("sleep 20") >= 0, "deploy-web must include delayed retry fallback for GitHub index lag");

    var binUploads = (wf.match(/uses:\s*actions\/upload-artifact@v4/g) || []).length;
    var overwrites = (wf.match(/overwrite:\s*true/g) || []).length;
    assert.strictEqual(binUploads, 2, "Expected 2 upload-artifact@v4 steps (APK + EXE)");
    assert.strictEqual(overwrites, 2, "Every upload-artifact@v4 step must set overwrite: true for safe job re-runs");
  });

  await test("#40 Android Share-to-ProjectVault uses buffered consumePendingShare handshake with zero 450ms race", function () {
    assert.strictEqual(Core.parsePendingSharePayload(""), null);
    assert.strictEqual(Core.parsePendingSharePayload("{bad json"), null);
    assert.strictEqual(Core.parsePendingSharePayload({ title: "   ", text: "" }), null);
    assert.deepStrictEqual(
      Core.parsePendingSharePayload(JSON.stringify({ title: "  Bug Link  ", text: "https://example.com" })),
      { title: "Bug Link", text: "https://example.com" }
    );
    var repoRoot = path.join(__dirname, "..");
    var wf = fs.readFileSync(path.join(repoRoot, ".github", "workflows", "deploy_web_and_apk.yml"), "utf8");
    assert.ok(wf.indexOf("consumePendingShare()") >= 0, "MainActivity must expose consumePendingShare() pull bridge");
    assert.ok(wf.indexOf("addJavascriptInterface(new NativeBridge(), \"PVAndroidNative\")") >= 0);
    assert.strictEqual(wf.indexOf("postDelayed("), -1, "Must not use fragile 450ms postDelayed share injection");
  });

  await test("#44 Native Android BiometricPrompt bridge wired in APK build and unsupported WebViews hide Biometrics cleanly", function () {
    assert.deepStrictEqual(
      Core.evaluateBiometricCapability({ isCapacitorApk: true, hasNativeBridge: true, nativeCanAuth: true }),
      { supported: true, mode: "native_android" }
    );
    assert.deepStrictEqual(
      Core.evaluateBiometricCapability({ isCapacitorApk: true, hasNativeBridge: true, nativeCanAuth: false }),
      { supported: false, mode: "none" }
    );
    assert.deepStrictEqual(
      Core.evaluateBiometricCapability({ isCapacitorApk: true, hasNativeBridge: false, hasWebAuthn: true, platformAuthAvailable: true }),
      { supported: false, mode: "none" }
    );
    assert.deepStrictEqual(
      Core.evaluateBiometricCapability({ isCapacitorApk: false, hasNativeBridge: false, hasWebAuthn: true, platformAuthAvailable: true }),
      { supported: true, mode: "webauthn" }
    );
    assert.deepStrictEqual(
      Core.evaluateBiometricCapability({ isCapacitorApk: false, hasNativeBridge: false, hasWebAuthn: true, platformAuthAvailable: false }),
      { supported: false, mode: "none" }
    );
    var repoRoot = path.join(__dirname, "..");
    var wf = fs.readFileSync(path.join(repoRoot, ".github", "workflows", "deploy_web_and_apk.yml"), "utf8");
    assert.ok(wf.indexOf("androidx.biometric:biometric:1.1.0") >= 0, "Android build must include androidx.biometric:biometric:1.1.0");
    assert.ok(wf.indexOf("android.permission.USE_BIOMETRIC") >= 0, "AndroidManifest must declare USE_BIOMETRIC");
    assert.ok(wf.indexOf("canUseBiometrics()") >= 0 && wf.indexOf("promptBiometric(") >= 0);
    assert.ok(wf.indexOf("BiometricPrompt.PromptInfo.Builder()") >= 0);
  });

  await test("#48 Re-importing or syncing a live project/section/note/task over a purged Trash stub clears purgedAt automatically without purgedAt:0 in JSON", function () {
    var v = Core.normalizeVault({
      schema: 1,
      updatedAt: T0,
      projects: {
        p1: {
          id: "p1",
          name: "Main App",
          subtitle: "",
          createdAt: T0 - 9000,
          updatedAt: T0,
          deletedAt: 0,
          sections: {
            sec_general: { id: "sec_general", name: "General", order: 10, createdAt: T0 - 9000, updatedAt: T0, deletedAt: 0 },
            sec_purged:  { id: "sec_purged", name: "Old Tab", order: 20, createdAt: T0 - 8000, updatedAt: T0 - 500, deletedAt: T0 - 500 }
          },
          notes: {
            n_keep:   { id: "n_keep", title: "Keep", content: "Stay", sectionId: "sec_general", createdAt: T0 - 8000, updatedAt: T0, deletedAt: 0 },
            n_purged: { id: "n_purged", title: "Review", content: "Old review", sectionId: "sec_general", createdAt: T0 - 7000, updatedAt: T0 - 500, deletedAt: T0 - 500 }
          },
          items: {
            t_purged: { id: "t_purged", title: "Fix #34", bucket: "todo", notes: "Old", sectionId: "sec_general", priority: "high", createdAt: T0 - 6000, updatedAt: T0 - 500, deletedAt: T0 - 500 }
          }
        },
        p_purged: {
          id: "p_purged",
          name: "Archived App",
          subtitle: "",
          createdAt: T0 - 9000,
          updatedAt: T0 - 500,
          deletedAt: T0 - 500,
          notes: {},
          items: {}
        }
      }
    }, T0);

    var emptied = Core.emptyTrash(v, T0 + 1000);
    assert.strictEqual(emptied, 4, "Expected project, section, note, and task to be permanently purged");
    assert.ok(v.projects.p1.items.t_purged.purgedAt > 0);
    assert.ok(v.projects.p1.notes.n_purged.purgedAt > 0);
    assert.ok(v.projects.p1.sections.sec_purged.purgedAt > 0);
    assert.ok(v.projects.p_purged.purgedAt > 0);

    // Newer delta JSON that omits purgedAt completely
    var newerDelta = {
      schema: 1,
      updatedAt: T0 + 3000,
      projects: {
        p1: {
          id: "p1",
          name: "Main App",
          subtitle: "",
          updatedAt: T0 + 3000,
          sections: {
            sec_purged: { id: "sec_purged", name: "Restored Tab", order: 20, createdAt: T0 - 8000, updatedAt: T0 + 3000, deletedAt: 0 }
          },
          notes: {
            n_purged: { id: "n_purged", title: "Restored Review", content: "Fresh review body", sectionId: "sec_general", sectionManual: true, createdAt: T0 - 7000, updatedAt: T0 + 3000, deletedAt: 0 }
          },
          items: {
            t_purged: { id: "t_purged", title: "#34 Fixed", bucket: "done", notes: "Verified", sectionId: "sec_general", sectionManual: true, priority: "high", createdAt: T0 - 6000, updatedAt: T0 + 3000, deletedAt: 0 }
          }
        },
        p_purged: {
          id: "p_purged",
          name: "Restored App",
          subtitle: "Back online",
          createdAt: T0 - 9000,
          updatedAt: T0 + 3000,
          deletedAt: 0,
          notes: {},
          items: {}
        }
      }
    };

    // 1. Direct Selective Import without purgedAt:0 in JSON
    var pv = Core.buildImportPreview(v, newerDelta, T0 + 3100);
    assert.strictEqual(pv.ok, true);
    assert.strictEqual(pv.entries.length, 4);
    var sel = {};
    pv.entries.forEach(function (e) { sel[e.key] = true; });
    var imp = Core.applySelectiveImport(v, newerDelta, sel, { nowMs: T0 + 3200 }).merged;
    var reloaded = Core.normalizeVault(JSON.parse(JSON.stringify(imp)), T0 + 3300);
    assert.strictEqual(reloaded.projects.p1.items.t_purged.title, "#34 Fixed");
    assert.strictEqual(reloaded.projects.p1.items.t_purged.bucket, "done");
    assert.strictEqual(reloaded.projects.p1.items.t_purged.purgedAt, 0);
    assert.strictEqual(reloaded.projects.p1.notes.n_purged.content, "Fresh review body");
    assert.strictEqual(reloaded.projects.p1.notes.n_purged.purgedAt, 0);
    assert.strictEqual(reloaded.projects.p1.sections.sec_purged.name, "Restored Tab");
    assert.strictEqual(reloaded.projects.p1.sections.sec_purged.purgedAt, 0);
    assert.strictEqual(reloaded.projects.p_purged.name, "Restored App");
    assert.strictEqual(reloaded.projects.p_purged.purgedAt, 0);

    // 2. Older backup recovery (includeOlder: true) over a purged stub without purgedAt in JSON
    var olderBackup = JSON.parse(JSON.stringify(newerDelta));
    olderBackup.updatedAt = T0 - 200;
    olderBackup.projects.p1.items.t_purged.updatedAt = T0 - 200;
    var pvOld = Core.buildImportPreview(v, olderBackup, T0 + 3500, { includeOlder: true });
    assert.ok(pvOld.entries.some(function (e) { return e.key === "item::p1::t_purged" && e.status === "older"; }));
    var recOld = Core.applySelectiveImport(v, olderBackup, { "item::p1::t_purged": true }, { nowMs: T0 + 3600 }).merged;
    var syncedAfterRec = Core.mergeVaults(recOld, v, { nowMs: T0 + 3700 }).merged;
    assert.strictEqual(syncedAfterRec.projects.p1.items.t_purged.title, "#34 Fixed");
    assert.strictEqual(syncedAfterRec.projects.p1.items.t_purged.purgedAt, 0);
  });

  console.log("=== ALL " + passed + " TEST SUITES PASSED (0 ERRORS) ===");
})();