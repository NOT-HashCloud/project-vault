// ProjectVault v1.3.0 -- Section Presets & Non-Destructive Auto-Classifier
// FIX #6: Contains ONLY generic section titles and topic rules (zero personal paths, names, MACs, or private notes).
// FIX #9: Respects manual section assignments (including manual moves to "General").
// FIX #30: Expands ZM Core classification rules dynamically beyond #283 for future tasks.
(function () {
  "use strict";

  var PRESETS = {
    // ==================== 1. ZM CORE ====================
    zm_core: {
      defaultSectionId: "sec_zm_core",
      sections: [
        { id: "sec_zm_core", name: "Core, Security & Installer", order: 10 },
        { id: "sec_zm_home", name: "Home Tab", order: 20 },
        { id: "sec_zm_games", name: "My Games", order: 30 },
        { id: "sec_zm_offline", name: "Offline, Playtime & Repacks", order: 40 },
        { id: "sec_zm_websites", name: "Websites Tab", order: 50 },
        { id: "sec_zm_guide", name: "Guide AI", order: 60 },
        { id: "sec_zm_perf", name: "Perf, HUD & Clips", order: 70 },
        { id: "sec_zm_ping", name: "Ping Tester", order: 80 },
        { id: "sec_zm_customize", name: "Customize & Support", order: 90 }
      ],
      fixMap: {
        "194": "sec_zm_perf", "195": "sec_zm_perf", "196": "sec_zm_perf", "197": "sec_zm_perf",
        "198": "sec_zm_home",
        "199": "sec_zm_perf",
        "200": "sec_zm_websites",
        "201": "sec_zm_games",
        "202": "sec_zm_perf", "203": "sec_zm_perf", "204": "sec_zm_perf",
        "205": "sec_zm_offline",
        "206": "sec_zm_guide",
        "207": "sec_zm_perf",
        "208": "sec_zm_games",
        "209": "sec_zm_core",
        "210": "sec_zm_websites",
        "211": "sec_zm_core",
        "212": "sec_zm_perf", "213": "sec_zm_perf",
        "214": "sec_zm_offline", "215": "sec_zm_offline",
        "216": "sec_zm_guide", "217": "sec_zm_guide",
        "218": "sec_zm_core",
        "219": "sec_zm_customize", "220": "sec_zm_customize", "221": "sec_zm_customize",
        "222": "sec_zm_customize", "223": "sec_zm_customize", "224": "sec_zm_customize", "225": "sec_zm_customize",
        "226": "sec_zm_guide",
        "227": "sec_zm_perf", "228": "sec_zm_perf",
        "229": "sec_zm_websites",
        "230": "sec_zm_offline",
        "231": "sec_zm_core", "232": "sec_zm_core",
        "233": "sec_zm_perf",
        "236": "sec_zm_core",
        "245": "sec_zm_customize", "246": "sec_zm_customize",
        "248": "sec_zm_websites",
        "249": "sec_zm_guide", "250": "sec_zm_guide", "251": "sec_zm_guide", "252": "sec_zm_guide", "253": "sec_zm_guide",
        "254": "sec_zm_ping",
        "255": "sec_zm_perf",
        "256": "sec_zm_websites", "257": "sec_zm_websites",
        "258": "sec_zm_offline",
        "259": "sec_zm_customize", "260": "sec_zm_customize",
        "261": "sec_zm_perf", "262": "sec_zm_perf",
        "263": "sec_zm_customize",
        "264": "sec_zm_guide",
        "267": "sec_zm_core", "269": "sec_zm_core", "273": "sec_zm_core",
        "274": "sec_zm_perf",
        "275": "sec_zm_websites",
        "276": "sec_zm_core",
        "277": "sec_zm_customize", "278": "sec_zm_customize", "279": "sec_zm_customize", "280": "sec_zm_customize",
        "281": "sec_zm_offline",
        "282": "sec_zm_games",
        "283": "sec_zm_home"
      },
      // FIX #30: Broadened module & topic rules so #284+ tasks classify accurately by subsystem
      rules: [
        { sec: "sec_zm_ping", re: /\b(ping\.rs|ping\.js|ping\s+log|ping\s+test|euw|eune|mena|latency|jitter\s+test|packet\s+loss)\b/i },
        { sec: "sec_zm_home", re: /\b(pity\s+counter|gacha|home_customizer|home\s+tab|customize\s+home|home\s+builder|home\s+grid|greeting\s+card)\b/i },
        { sec: "sec_zm_guide", re: /\b(guide_ai|guide\s+ai|game\s+brain|pcgamingwiki|spoiler|omni-route|dpapi|ollama|openrouter|groq|gemini\s+key|rag\s+cache)\b/i },
        { sec: "sec_zm_websites", re: /\b(website|webdock|webview2|trysuspend|webresourcerequested|ad\/stream|ad\s+blocker|web\s+shield|twitch|floating\s+site|float\s+keep-on-top|close-when-leaving|close\s+when\s+leaving|lite\s+cap|lite\s+mode)\b/i },
        { sec: "sec_zm_offline", re: /\b(repack|fitgirl|dodi|crack|hydra|game_watcher|game\s+watcher|playtime|time-to-finish|mark\s+finished|screen\s+time|break\s+reminder|offline\.js|offline\s+library)\b/i },
        { sec: "sec_zm_games", re: /\b(games\.rs|games\.js|riot|launch-product|drive-wide|scan\s+games|games\s+cover|dsx|auraforge|controller\s+profile|companion\s+bundle)\b/i },
        { sec: "sec_zm_perf", re: /\b(perf_clips|etw_fps|hw_sensors|oem_pizza|autoclip|mp4_trim|hud_studio|overlay\.html|clip\s+studio|asus|proart|tuf|fan\s+mode|atkacpi|lenovo|gamezone|wmi|hwmonitor|hwinfo|nvml|etw|in-game\s+fps|1%\s+low|2xko|tft|souls|fifa|ea\s+fc|ea\s+sports\s+fc|auto-clip|auto\s+clip|storage\s+limit\s+on\s+clips|clip\s+storage|alt\+shift\+c|fault\s+a|monitor\s+stats)\b/i },
        { sec: "sec_zm_customize", re: /\b(customize_vault|custom_ui|support_report|vault_io|auto-theme|wallpaper|moewalls|wallhaven|blob\s+loop|icon\s+studio|app\s+icon|changeable|layout|discord|theme|customization|font|\.ttf|\.otf|\.woff2|page\s+zoom|support\s+report)\b/i },
        { sec: "sec_zm_core", re: /\b(phase\s+10|setup_zm_core|inno\s+setup|installer|asinvoker|sandbox|job\s+object|alt-tab|alt\+tab|smooth|strict_tests|security\.rs|curl\s+-k|ipc\s+firewall|v3\.0\s+core)\b/i }
      ]
    },

    // ==================== 2. AURAFORGE GAMEPAD SUITE ====================
    auraforge: {
      defaultSectionId: "sec_af_arch",
      sections: [
        { id: "sec_af_arch", name: "Architecture & Python v2.1", order: 10 },
        { id: "sec_af_protocol", name: "auraforge-protocol", order: 20 },
        { id: "sec_af_drivers", name: "auraforge-drivers & CLI", order: 30 },
        { id: "sec_af_engine", name: "auraforge-engine", order: 40 },
        { id: "sec_af_audio", name: "auraforge-audio & DSX Mods", order: 50 },
        { id: "sec_af_app", name: "auraforge-app (UI & Setup)", order: 60 }
      ],
      fixMap: {},
      rules: [
        { sec: "sec_af_protocol", re: /\b(sprint\s+1a|auraforge-protocol|0x31|0x82|0x83|valid_flag2|golden_vectors|crc32|trigger\s+modes)\b/i },
        { sec: "sec_af_drivers", re: /\b(sprint\s+1b|auraforge-drivers|auraforge-cli|hidhide|vigembus|viiper|usb\/ip|sendinput|hidapi)\b/i },
        { sec: "sec_af_engine", re: /\b(sprint\s+2a|auraforge-engine|supervisor|arcswap|gyro|flick\s+stick|macro\s+timeline|paddles)\b/i },
        { sec: "sec_af_audio", re: /\b(sprint\s+2b|auraforge-audio|wasapi|vcm|0x32-0x39|dsx\s+udp|6969|qc\s+report|audio)\b/i },
        { sec: "sec_af_app", re: /\b(sprint\s+3a|sprint\s+3b|auraforge-app|egui|winit|0-vram|tray\s+mode|polar\s+radar|gauges\.rs|installer_v3)\b/i },
        { sec: "sec_af_arch", re: /\b(python\s+v2\.1|stage\s+5\.1|bootstrap|unslop)\b/i }
      ]
    },

    // ==================== 3. SPACEBUDSZ ====================
    spacebudsz: {
      defaultSectionId: "sec_sb_proto",
      sections: [
        { id: "sec_sb_proto", name: "AB-Mate Protocol & TLVs", order: 10 },
        { id: "sec_sb_swap", name: "No-Wi-Fi Audio Handover", order: 20 },
        { id: "sec_sb_android", name: "Android App (Compose)", order: 30 },
        { id: "sec_sb_win", name: "Windows App (Python)", order: 40 }
      ],
      fixMap: {},
      rules: [
        { sec: "sec_sb_swap", re: /\b(option\s+b|fix_swap|hfp|sco|a2dp|audio\s+swap|handover|hands-free|phone\s+calls\s+profile|silent\s+pulse)\b/i },
        { sec: "sec_sb_android", re: /\b(jetpack\s+compose|quick\s+settings\s+tile|androidmanifest|mainactivity\.kt|apk\s+workflow|android)\b/i },
        { sec: "sec_sb_win", re: /\b(spacebuds_app\.py|customtkinter|system\s+tray\s+\.exe|windows\s+app)\b/i },
        { sec: "sec_sb_proto", re: /\b(tlv|rfcomm|ab-mate|0x22|0x20|0x33|touch\s+gesture|10-band\s+eq|equalizer)\b/i }
      ]
    },

    // ==================== 4. SIFT ====================
    sift: {
      defaultSectionId: "sec_sf_release",
      sections: [
        { id: "sec_sf_clean", name: "Clean & Tweaks Tab", order: 10 },
        { id: "sec_sf_space", name: "Find Space & Files Tab", order: 20 },
        { id: "sec_sf_apps", name: "Apps & Revo Uninstaller", order: 30 },
        { id: "sec_sf_health", name: "Health, UI & C# Shell", order: 40 },
        { id: "sec_sf_release", name: "Build, Tests & Release", order: 50 }
      ],
      fixMap: {},
      rules: [
        { sec: "sec_sf_space", re: /\b(treemap|recycle\s+bin|shred|image\s+preview|mft|wiztree|duplicates|biggest\s+files)\b/i },
        { sec: "sec_sf_apps", re: /\b(patches\s+12-15|revo|uninstaller|restart\s+manager|leftover\b(?!\s+safety))/i },
        { sec: "sec_sf_clean", re: /\b(patches\s+1-7|patches\s+8-11|browser\s+database|cookie\s+keep-list|vacuum|tweak)\b/i },
        { sec: "sec_sf_health", re: /\b(on-demand\s+winforms|c#\s+shell|arabic|startup\s+control-build|smart\s+disk)\b/i },
        { sec: "sec_sf_release", re: /\b(sift-portable-v2|final-check\.cmd|code-signing|github\s+release|virustotal|cleanup-sift-laptop|signpath|run-tests\.ps1|published\s+sift)\b/i }
      ]
    },

    // ==================== 5. PROJECTVAULT ====================
    projectvault: {
      defaultSectionId: "sec_pv_core",
      sections: [
        { id: "sec_pv_core", name: "Vault UI, Sections & Exports", order: 10 },
        { id: "sec_pv_sync", name: "Firebase Auth & Cloud Sync", order: 20 },
        { id: "sec_pv_builds", name: "Desktop .exe & Android .apk", order: 30 }
      ],
      fixMap: {},
      rules: [
        { sec: "sec_pv_sync", re: /\b(3-way\s+google|restrict\s+firebase|api\s+key|timestamp|cloud\s+sync|etag|conflict\s+copy|app\s+lock|login\s+link|google\s+account)\b/i },
        { sec: "sec_pv_builds", re: /\b(projectvault\.exe|tauri|github\s+pages|keystore|git\s+pull|apk|service\s+worker|gitignore|csp|watch\s+folder|weekly\s+automatic\s+backup|share\s+to\s+projectvault)\b/i },
        { sec: "sec_pv_core", re: /\b(vault\s+engine|imported\s+all\s+5|keyboard\s+shortcuts|markdown|checklist|export|section|trash|note\s+history|drag\s+and\s+drop|priority|arabic)\b/i }
      ]
    }
  };

  function detectPresetKey(proj) {
    if (!proj) return null;
    var id = String(proj.id || "").toLowerCase();
    var name = String(proj.name || "").toLowerCase();
    if (id.indexOf("zm_core") >= 0 || /\bzm[\s_-]*core\b/.test(name)) return "zm_core";
    if (id.indexOf("auraforge") >= 0 || /auraforge|gamepad/.test(name)) return "auraforge";
    if (id.indexOf("spacebuds") >= 0 || /spacebuds/.test(name)) return "spacebudsz";
    if (id.indexOf("sift") >= 0 || /\bsift\b/.test(name)) return "sift";
    if (id.indexOf("projectvault") >= 0 || /project\s*vault/.test(name)) return "projectvault";
    return null;
  }

  function classifyText(presetKey, title, body) {
    var preset = PRESETS[presetKey];
    if (!preset) return null;
    var t = String(title || "");
    var full = t + "\n" + String(body || "");

    if (preset.fixMap) {
      var titleFixes = t.match(/#(\d{2,4})\b/g);
      if (titleFixes) {
        for (var i = 0; i < titleFixes.length; i++) {
          var num = titleFixes[i].slice(1);
          if (preset.fixMap[num]) return preset.fixMap[num];
        }
      }
    }

    for (var r = 0; r < preset.rules.length; r++) {
      if (preset.rules[r].re.test(t)) return preset.rules[r].sec;
    }
    for (var r2 = 0; r2 < preset.rules.length; r2++) {
      if (preset.rules[r2].re.test(full)) return preset.rules[r2].sec;
    }

    return preset.defaultSectionId;
  }

  function classifyExistingNote(presetKey, note) {
    var preset = PRESETS[presetKey];
    if (!preset || !note) return null;
    var nid = String(note.id || "");
    var ntitle = String(note.title || "");

    if (presetKey === "zm_core") {
      if (/^note_zm_(01|02|v3\d)/i.test(nid) || /architecture|v3\.\d|checklist/i.test(ntitle)) {
        return "sec_zm_core";
      }
    }
    if (presetKey === "auraforge") {
      if (nid === "note_af_01" || /branches|architecture/i.test(ntitle)) return "sec_af_arch";
      if (nid === "note_af_02" || /wire\s+protocol/i.test(ntitle)) return "sec_af_protocol";
    }
    if (presetKey === "spacebudsz") {
      if (nid === "note_sb_01" || /ab-mate|protocol/i.test(ntitle)) return "sec_sb_proto";
      if (nid === "note_sb_02" || /fix_swap|stopping\s+point|handover/i.test(ntitle)) return "sec_sb_swap";
    }
    if (presetKey === "sift") {
      if (nid === "note_sf_01" || nid === "note_sf_02") return "sec_sf_release";
    }
    if (presetKey === "projectvault") {
      if (nid === "note_pv_01") return "sec_pv_builds";
    }

    return classifyText(presetKey, ntitle, note.content);
  }

  // FIX #6 & #9: Ensures preset sections exist without injecting public personal seed notes
  // and without overriding manual moves (including manual moves to sec_general).
  function applyPresetToProject(proj, stampFn, forceReclassifyUnpinned) {
    var key = detectPresetKey(proj);
    if (!key) return false;
    var preset = PRESETS[key];
    if (!proj.sections || typeof proj.sections !== "object") proj.sections = {};

    var changed = false;
    var ts = typeof stampFn === "function" ? stampFn(proj.updatedAt || 0) : Date.now();

    for (var s = 0; s < preset.sections.length; s++) {
      var def = preset.sections[s];
      if (!proj.sections[def.id]) {
        proj.sections[def.id] = {
          id: def.id,
          name: def.name,
          order: def.order,
          createdAt: ts + s,
          updatedAt: ts + s,
          deletedAt: 0
        };
        changed = true;
      }
    }

    var validSecIds = {};
    Object.keys(proj.sections).forEach(function (sid) {
      if (proj.sections[sid] && !proj.sections[sid].deletedAt) validSecIds[sid] = true;
    });

    Object.keys(proj.notes || {}).forEach(function (nid) {
      var n = proj.notes[nid];
      if (!n || n.deletedAt) return;
      var needsAssign =
        !n.sectionId ||
        !validSecIds[n.sectionId] ||
        (!n.sectionManual && (n.sectionId === "sec_general" || forceReclassifyUnpinned));

      if (needsAssign) {
        var targetSec = classifyExistingNote(key, n);
        if (targetSec && validSecIds[targetSec] && n.sectionId !== targetSec) {
          n.sectionId = targetSec;
          n.updatedAt = typeof stampFn === "function" ? stampFn(n.updatedAt || ts) : ts;
          changed = true;
        }
      }
    });

    Object.keys(proj.items || {}).forEach(function (iid) {
      var it = proj.items[iid];
      if (!it || it.deletedAt) return;
      var needsAssign =
        !it.sectionId ||
        !validSecIds[it.sectionId] ||
        (!it.sectionManual && (it.sectionId === "sec_general" || forceReclassifyUnpinned));

      if (needsAssign) {
        var targetSec = classifyText(key, it.title, it.notes);
        if (targetSec && validSecIds[targetSec] && it.sectionId !== targetSec) {
          it.sectionId = targetSec;
          it.updatedAt = typeof stampFn === "function" ? stampFn(it.updatedAt || ts) : ts;
          changed = true;
        }
      }
    });

    if (proj.sections.sec_general && !proj.sections.sec_general.deletedAt && !proj.sections.sec_general.manualKeep) {
      var generalUsed = false;
      Object.keys(proj.notes || {}).forEach(function (nid) {
        var n = proj.notes[nid];
        if (n && !n.deletedAt && n.sectionId === "sec_general") generalUsed = true;
      });
      Object.keys(proj.items || {}).forEach(function (iid) {
        var it = proj.items[iid];
        if (it && !it.deletedAt && it.sectionId === "sec_general") generalUsed = true;
      });
      if (!generalUsed) {
        var delTs = typeof stampFn === "function" ? stampFn(ts) : ts;
        proj.sections.sec_general.deletedAt = delTs;
        proj.sections.sec_general.updatedAt = delTs;
        changed = true;
      }
    }

    if (changed) {
      proj.updatedAt = typeof stampFn === "function" ? stampFn(proj.updatedAt || ts) : ts;
    }
    return changed;
  }

  var api = {
    PRESETS: PRESETS,
    detectPresetKey: detectPresetKey,
    classifyText: classifyText,
    classifyExistingNote: classifyExistingNote,
    applyPresetToProject: applyPresetToProject
  };

  var rootObj = typeof window !== "undefined" ? window : globalThis;
  rootObj.PV_SECTION_PRESETS = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})();