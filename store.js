/**
 * TRACE data + logic layer.
 *
 * Front-end demo: everything lives in localStorage. A production deployment
 * would move this behind a server API (see README.md) - the shape of the
 * functions here is intentionally close to what that API would expose.
 *
 * Key ideas:
 *  - One account type. "Instructor" vs "student" is decided per class
 *    (you create a class -> you teach it; you join with a code -> you're a student).
 *  - Every grade change is appended to a hash-chained audit log
 *    (who, what, when, why). verify() detects edited/removed entries AND
 *    scores that were changed without a matching log entry.
 */
(function (global) {
  'use strict';

  var DB_KEY = 'trace_db_v1';
  var SESSION_KEY = 'trace_session_v1';
  var GENESIS = new Array(65).join('0');
  var DAY = 86400000;

  var DB = null;
  var clock = null; // used only while seeding demo data

  /* ------------------------------------------------------------------ utils */

  function now() { return clock != null ? clock : Date.now(); }

  var uidCounter = 0;
  function uid(prefix) {
    uidCounter++;
    return prefix + '_' + Math.random().toString(36).slice(2, 8) + now().toString(36) + uidCounter.toString(36);
  }

  function ror(x, n) { return (x >>> n) | (x << (32 - n)); }
  var SHA_K = null, SHA_H = null;
  function shaInit() {
    SHA_K = []; SHA_H = [];
    var n = 2, count = 0;
    while (count < 64) {
      var prime = true;
      for (var d = 2; d * d <= n; d++) { if (n % d === 0) { prime = false; break; } }
      if (prime) {
        if (count < 8) SHA_H.push(Math.floor((Math.sqrt(n) % 1) * 4294967296) >>> 0);
        SHA_K.push(Math.floor((Math.cbrt(n) % 1) * 4294967296) >>> 0);
        count++;
      }
      n++;
    }
  }
  /** Synchronous SHA-256 (hex). Works on any origin (crypto.subtle needs https). */
  function sha256(str) {
    if (!SHA_K) shaInit();
    var bytes = new TextEncoder().encode(String(str));
    var l = bytes.length;
    var padded = ((l + 9 + 63) >> 6) << 6;
    var buf = new Uint8Array(padded);
    buf.set(bytes); buf[l] = 0x80;
    var dv = new DataView(buf.buffer);
    dv.setUint32(padded - 8, Math.floor((l * 8) / 4294967296));
    dv.setUint32(padded - 4, (l * 8) >>> 0);
    var H = SHA_H.slice(), w = new Uint32Array(64), i;
    for (var off = 0; off < padded; off += 64) {
      for (i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
      for (i = 16; i < 64; i++) {
        var s0 = ror(w[i - 15], 7) ^ ror(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        var s1 = ror(w[i - 2], 17) ^ ror(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (i = 0; i < 64; i++) {
        var S1 = ror(e, 6) ^ ror(e, 11) ^ ror(e, 25);
        var ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + SHA_K[i] + w[i]) >>> 0;
        var S0 = ror(a, 2) ^ ror(a, 13) ^ ror(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return H.map(function (x) { return ('00000000' + x.toString(16)).slice(-8); }).join('');
  }

  function fail(msg) { var e = new Error(msg); e.userFacing = true; throw e; }
  function sum(arr, fn) { var t = 0; for (var i = 0; i < arr.length; i++) t += fn ? fn(arr[i]) : arr[i]; return t; }
  function round1(n) { return Math.round(n * 10) / 10; }

  /* ---------------------------------------------------------------- storage */

  function emptyDB() {
    return { v: 1, users: [], classes: [], assessments: [], scores: {}, log: [], logHead: GENESIS, concerns: [], notifs: [] };
  }

  function save() {
    try { localStorage.setItem(DB_KEY, JSON.stringify(DB)); }
    catch (e) { fail('Browser storage is full. Try a smaller proof file or reset the demo data in Settings.'); }
  }

  function load() {
    if (DB) return DB;
    try {
      var raw = localStorage.getItem(DB_KEY);
      if (raw) DB = JSON.parse(raw);
    } catch (e) { DB = null; }
    if (!DB || !DB.users) {
      DB = emptyDB();
      seed();
      save();
    }
    return DB;
  }

  function resetDemo() {
    DB = emptyDB();
    seed();
    save();
    return DB;
  }

  /* ------------------------------------------------------------------- auth */

  function hashPw(salt, pw) { return sha256(salt + '::' + pw); }

  function userById(id) { for (var i = 0; i < DB.users.length; i++) if (DB.users[i].id === id) return DB.users[i]; return null; }
  function publicUser(u) { return u ? { id: u.id, name: u.name, idNumber: u.idNumber, email: u.email } : null; }

  function register(o) {
    var name = String(o.name || '').trim().replace(/\s+/g, ' ');
    var idNumber = String(o.idNumber || '').trim();
    var email = String(o.email || '').trim().toLowerCase();
    var pw = String(o.password || '');
    if (name.length < 3) fail('Please enter your full name.');
    if (!idNumber) fail('Please enter your ID number.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail('Please enter a valid email address.');
    if (pw.length < 6) fail('Password must be at least 6 characters.');
    if (DB.users.some(function (u) { return u.email === email; })) fail('That email is already registered.');
    if (DB.users.some(function (u) { return u.idNumber.toLowerCase() === idNumber.toLowerCase(); })) fail('That ID number is already registered.');
    var salt = Math.random().toString(36).slice(2, 10);
    var u = { id: uid('u'), name: name, idNumber: idNumber, email: email, salt: salt, pwHash: hashPw(salt, pw), createdAt: now() };
    DB.users.push(u);
    save();
    return publicUser(u);
  }

  function login(identifier, pw) {
    var key = String(identifier || '').trim().toLowerCase();
    var u = DB.users.filter(function (x) { return x.email === key || x.idNumber.toLowerCase() === key; })[0];
    if (!u || u.pwHash !== hashPw(u.salt, String(pw || ''))) fail('Incorrect ID / email or password.');
    return publicUser(u);
  }

  function setSession(userId, remember) {
    try {
      localStorage.removeItem(SESSION_KEY); sessionStorage.removeItem(SESSION_KEY);
      (remember ? localStorage : sessionStorage).setItem(SESSION_KEY, userId);
    } catch (e) { /* ignore */ }
  }
  function clearSession() { try { localStorage.removeItem(SESSION_KEY); sessionStorage.removeItem(SESSION_KEY); } catch (e) { /* ignore */ } }
  function currentUser() {
    var id = null;
    try { id = sessionStorage.getItem(SESSION_KEY) || localStorage.getItem(SESSION_KEY); } catch (e) { /* ignore */ }
    return id ? publicUser(userById(id)) : null;
  }

  function updateProfile(userId, o) {
    var u = userById(userId); if (!u) fail('Account not found.');
    var name = String(o.name || '').trim().replace(/\s+/g, ' ');
    if (name.length < 3) fail('Please enter your full name.');
    u.name = name; save(); return publicUser(u);
  }
  function changePassword(userId, oldPw, newPw) {
    var u = userById(userId); if (!u) fail('Account not found.');
    if (u.pwHash !== hashPw(u.salt, oldPw)) fail('Current password is incorrect.');
    if (String(newPw).length < 6) fail('New password must be at least 6 characters.');
    u.salt = Math.random().toString(36).slice(2, 10); u.pwHash = hashPw(u.salt, newPw); save();
  }

  /* ---------------------------------------------------------------- classes */

  var COLORS = ['#0d9488', '#2563eb', '#7c3aed', '#db2777', '#ea580c', '#0891b2', '#65a30d', '#b45309'];

  function classById(id) { for (var i = 0; i < DB.classes.length; i++) if (DB.classes[i].id === id) return DB.classes[i]; return null; }
  function assessmentById(id) { for (var i = 0; i < DB.assessments.length; i++) if (DB.assessments[i].id === id) return DB.assessments[i]; return null; }

  function newJoinCode() {
    var chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', code;
    do {
      code = '';
      for (var i = 0; i < 6; i++) code += chars.charAt(Math.floor(Math.random() * chars.length));
    } while (DB.classes.some(function (c) { return c.joinCode === code; }));
    return code;
  }

  function defaultComponents() {
    return [
      { id: uid('k'), name: 'Quizzes', weight: 25 },
      { id: uid('k'), name: 'Projects', weight: 25 },
      { id: uid('k'), name: 'Oral Recitation', weight: 15 },
      { id: uid('k'), name: 'Exams', weight: 35 }
    ];
  }

  function role(cls, userId) {
    if (!cls) return null;
    if (cls.teacherId === userId) return 'teacher';
    if (cls.students.indexOf(userId) >= 0) return 'student';
    return null;
  }

  function createClass(userId, o) {
    var code = String(o.code || '').trim().toUpperCase();
    var title = String(o.title || '').trim();
    if (!code) fail('Enter a subject code, e.g. HCI.');
    if (code.length > 12) fail('Subject code is too long.');
    var cls = {
      id: uid('c'), code: code, title: title || code, section: String(o.section || '').trim(),
      joinCode: o.joinCode || newJoinCode(), teacherId: userId,
      color: o.color || COLORS[DB.classes.length % COLORS.length],
      components: o.components || defaultComponents(), students: [], passing: 75, createdAt: now()
    };
    DB.classes.push(cls);
    save();
    return cls;
  }

  function joinClass(userId, joinCode) {
    var code = String(joinCode || '').trim().toUpperCase();
    if (!code) fail('Enter the class code from your instructor.');
    var cls = DB.classes.filter(function (c) { return c.joinCode === code; })[0];
    if (!cls) fail('No class found with that code.');
    if (cls.teacherId === userId) fail('You created this class, so you already manage it.');
    if (cls.students.indexOf(userId) >= 0) fail('You already joined ' + cls.code + '.');
    cls.students.push(userId);
    var u = userById(userId);
    notify(cls.teacherId, u.name + ' joined ' + cls.code + '.', '#/class/' + cls.id + '/people');
    save();
    return cls;
  }

  function leaveClass(userId, classId) {
    var cls = classById(classId); if (!cls) return;
    cls.students = cls.students.filter(function (s) { return s !== userId; });
    save();
  }

  function myClasses(userId) {
    return {
      teaching: DB.classes.filter(function (c) { return c.teacherId === userId; }),
      enrolled: DB.classes.filter(function (c) { return c.students.indexOf(userId) >= 0; })
    };
  }

  function assessmentsOf(classId) {
    var cls = classById(classId);
    var order = {}; (cls ? cls.components : []).forEach(function (c, i) { order[c.id] = i; });
    return DB.assessments.filter(function (a) { return a.classId === classId; })
      .sort(function (a, b) { return (order[a.componentId] - order[b.componentId]) || (a.createdAt - b.createdAt); });
  }

  function addAssessment(userId, classId, o) {
    var cls = classById(classId);
    if (!cls || cls.teacherId !== userId) fail('Only the class instructor can add graded items.');
    var title = String(o.title || '').trim();
    var max = Number(o.max);
    if (!title) fail('Give the item a title.');
    if (!(max > 0) || max > 1000) fail('Maximum points must be a number above 0.');
    if (!cls.components.some(function (c) { return c.id === o.componentId; })) fail('Choose a grading component.');
    if (assessmentsOf(classId).some(function (a) { return a.title.toLowerCase() === title.toLowerCase(); })) fail('An item with that title already exists.');
    var a = { id: uid('a'), classId: classId, componentId: o.componentId, title: title, max: max, due: o.due || null, createdAt: now() };
    DB.assessments.push(a);
    var comp = cls.components.filter(function (c) { return c.id === a.componentId; })[0];
    appendLog({ classId: classId, action: 'setup', by: userId, reason: 'Added graded item "' + title + '" (' + max + ' pts) under ' + comp.name + '.' });
    save();
    return a;
  }

  function removeAssessment(userId, classId, assessmentId) {
    var cls = classById(classId);
    if (!cls || cls.teacherId !== userId) fail('Only the class instructor can remove graded items.');
    var has = Object.keys(DB.scores).some(function (k) { return k.indexOf(assessmentId + '|') === 0; });
    if (has) fail('This item already has recorded scores, so it can no longer be removed. Grades are never silently deleted.');
    var a = assessmentById(assessmentId);
    DB.assessments = DB.assessments.filter(function (x) { return x.id !== assessmentId; });
    if (a) appendLog({ classId: classId, action: 'setup', by: userId, reason: 'Removed empty graded item "' + a.title + '".' });
    save();
  }

  function updateSetup(userId, classId, o) {
    var cls = classById(classId);
    if (!cls || cls.teacherId !== userId) fail('Only the class instructor can change grading setup.');
    var comps = (o.components || []).map(function (c) {
      return { id: c.id || uid('k'), name: String(c.name || '').trim(), weight: Number(c.weight) };
    });
    if (!comps.length) fail('Add at least one grading component.');
    comps.forEach(function (c) {
      if (!c.name) fail('Every component needs a name.');
      if (!(c.weight >= 0) || c.weight > 100) fail('Weights must be between 0 and 100.');
    });
    if (round1(sum(comps, function (c) { return c.weight; })) !== 100) fail('Component weights must add up to exactly 100%.');
    var names = comps.map(function (c) { return c.name.toLowerCase(); });
    if (names.some(function (n, i) { return names.indexOf(n) !== i; })) fail('Component names must be different.');
    var passing = Number(o.passing);
    if (!(passing > 0 && passing <= 100)) fail('Passing mark must be between 1 and 100.');
    var removed = cls.components.filter(function (old) { return !comps.some(function (c) { return c.id === old.id; }); });
    removed.forEach(function (r) {
      if (DB.assessments.some(function (a) { return a.classId === classId && a.componentId === r.id; })) fail('"' + r.name + '" still has graded items, so it cannot be removed.');
    });
    var changes = [];
    comps.forEach(function (c) {
      var old = cls.components.filter(function (x) { return x.id === c.id; })[0];
      if (!old) changes.push('added ' + c.name + ' (' + c.weight + '%)');
      else {
        if (old.weight !== c.weight) changes.push(old.name + ' weight ' + old.weight + '% -> ' + c.weight + '%');
        if (old.name !== c.name) changes.push('renamed ' + old.name + ' to ' + c.name);
      }
    });
    removed.forEach(function (r) { changes.push('removed ' + r.name); });
    if (passing !== cls.passing) changes.push('passing mark ' + cls.passing + '% -> ' + passing + '%');
    if (!changes.length) return cls;
    cls.components = comps; cls.passing = passing;
    appendLog({ classId: classId, action: 'setup', by: userId, reason: 'Grading setup changed: ' + changes.join('; ') + '.' });
    cls.students.forEach(function (sid) { notify(sid, cls.code + ': the grading setup was updated (' + changes.join('; ') + ').', '#/class/' + cls.id + '/standing'); });
    save();
    return cls;
  }

  /* ----------------------------------------------------------------- scores */

  function scoreKey(aid, sid) { return aid + '|' + sid; }
  function getScore(aid, sid) { var v = DB.scores[scoreKey(aid, sid)]; return v == null ? null : v; }

  /**
   * Grade calculation shown to students AND instructors.
   * component % = points earned / points possible (graded items only)
   * standing    = sum(component % x weight) / sum(weight of components graded so far)
   * `overlay` (optional) = { "assessmentId|studentId": value } for live previews.
   */
  function standing(cls, studentId, overlay) {
    var items = assessmentsOf(cls.id);
    var comps = cls.components.map(function (c) {
      var rows = items.filter(function (a) { return a.componentId === c.id; }).map(function (a) {
        var k = scoreKey(a.id, studentId);
        var v = overlay && Object.prototype.hasOwnProperty.call(overlay, k) ? overlay[k] : getScore(a.id, studentId);
        return { a: a, score: v == null ? null : v };
      });
      var graded = rows.filter(function (r) { return r.score != null; });
      var earned = sum(graded, function (r) { return r.score; });
      var possible = sum(graded, function (r) { return r.a.max; });
      var pct = possible > 0 ? (earned / possible) * 100 : null;
      return {
        id: c.id, name: c.name, weight: c.weight, rows: rows, earned: earned, possible: possible, pct: pct,
        contribution: pct == null ? null : (pct * c.weight) / 100, gradedCount: graded.length, total: rows.length
      };
    });
    var gradedWeight = sum(comps.filter(function (c) { return c.pct != null; }), function (c) { return c.weight; });
    var points = sum(comps.filter(function (c) { return c.pct != null; }), function (c) { return c.contribution; });
    var grade = gradedWeight > 0 ? (points / gradedWeight) * 100 : null;
    var level = grade == null ? 'none' : grade >= cls.passing + 10 ? 'good' : grade >= cls.passing ? 'warn' : 'bad';
    var weak = comps.filter(function (c) { return c.pct != null && c.pct < cls.passing; }).sort(function (a, b) { return a.pct - b.pct; });
    return { comps: comps, gradedWeight: gradedWeight, points: points, grade: grade, level: level, weak: weak };
  }

  var LEVEL_LABEL = { good: 'On track', warn: 'Borderline', bad: 'At risk', none: 'No grades yet' };

  function applyScore(cls, a, studentId, value, by, action, reason, concernId) {
    var key = scoreKey(a.id, studentId);
    var old = getScore(a.id, studentId);
    DB.scores[key] = value;
    appendLog({
      classId: cls.id, assessmentId: a.id, studentId: studentId, action: action,
      oldValue: old, newValue: value, by: by, reason: reason, concernId: concernId || null
    });
  }

  /** changes: [{assessmentId, studentId, value, reason?}] */
  function saveScores(userId, classId, changes) {
    var cls = classById(classId);
    if (!cls || cls.teacherId !== userId) fail('Only the class instructor can record grades.');
    var byStudent = {};
    var saved = 0;
    // Pass 1: validate everything. Nothing is written unless every change is valid.
    var ops = [];
    changes.forEach(function (ch) {
      var a = assessmentById(ch.assessmentId);
      if (!a || a.classId !== classId) fail('Unknown graded item.');
      if (cls.students.indexOf(ch.studentId) < 0) fail('That student is not in this class.');
      var v = Number(ch.value);
      if (ch.value === '' || ch.value == null || isNaN(v)) fail('Scores must be numbers.');
      if (v < 0 || v > a.max) fail(a.title + ': score must be between 0 and ' + a.max + '.');
      v = round1(v);
      var old = getScore(a.id, ch.studentId);
      if (old === v) return;
      var reason = String(ch.reason || '').trim();
      if (old != null && reason.length < 3) {
        var who = userById(ch.studentId);
        fail((who ? who.name + ' - ' : '') + a.title + ': a reason is required when changing an existing grade.');
      }
      ops.push({ a: a, studentId: ch.studentId, v: v, old: old, reason: reason });
    });
    // Pass 2: apply.
    ops.forEach(function (op) {
      applyScore(cls, op.a, op.studentId, op.v, userId, op.old == null ? 'recorded' : 'changed', op.reason || 'Initial entry');
      (byStudent[op.studentId] = byStudent[op.studentId] || []).push({ a: op.a, v: op.v, isNew: op.old == null });
      saved++;
    });
    Object.keys(byStudent).forEach(function (sid) {
      var list = byStudent[sid];
      var text = list.length === 1
        ? cls.code + ': ' + list[0].a.title + ' was ' + (list[0].isNew ? 'recorded' : 'updated') + ' - ' + list[0].v + '/' + list[0].a.max + '.'
        : cls.code + ': ' + list.length + ' grades were posted or updated.';
      notify(sid, text, '#/class/' + cls.id + '/standing');
    });
    if (saved) save();
    return { saved: saved };
  }

  /* --------------------------------------------------------------- audit log */

  function entryPayload(e) {
    return JSON.stringify([e.n, e.at, e.classId, e.assessmentId || null, e.studentId || null, e.action,
      e.oldValue == null ? null : e.oldValue, e.newValue == null ? null : e.newValue, e.by, e.reason || '', e.concernId || null, e.prev]);
  }

  function appendLog(o) {
    var by = userById(o.by);
    var e = {
      n: DB.log.length + 1, at: now(), classId: o.classId, assessmentId: o.assessmentId || null, studentId: o.studentId || null,
      action: o.action, oldValue: o.oldValue == null ? null : o.oldValue, newValue: o.newValue == null ? null : o.newValue,
      by: o.by, byName: by ? by.name : 'Unknown', reason: o.reason || '', concernId: o.concernId || null, prev: DB.logHead
    };
    e.hash = sha256(entryPayload(e));
    DB.log.push(e);
    DB.logHead = e.hash;
    return e;
  }

  function verify() {
    var prev = GENESIS, problems = [];
    DB.log.forEach(function (e, i) {
      if (e.n !== i + 1) problems.push({ n: e.n, type: 'order', msg: 'Entry number out of sequence (an entry may have been removed).' });
      if (e.prev !== prev) problems.push({ n: e.n, type: 'chain', msg: 'Link to the previous entry is broken.' });
      if (sha256(entryPayload(e)) !== e.hash) problems.push({ n: e.n, type: 'hash', msg: 'Entry contents were edited after it was recorded.' });
      prev = e.hash;
    });
    if (DB.logHead !== prev) problems.push({ n: DB.log.length, type: 'head', msg: 'The newest log entries are missing.' });
    var last = {};
    DB.log.forEach(function (e) { if (e.assessmentId && e.studentId) last[scoreKey(e.assessmentId, e.studentId)] = e; });
    Object.keys(DB.scores).forEach(function (k) {
      var le = last[k];
      if (!le || le.newValue !== DB.scores[k]) {
        var parts = k.split('|');
        problems.push({ n: le ? le.n : null, type: 'unlogged', key: k, assessmentId: parts[0], studentId: parts[1],
          msg: 'Stored score (' + DB.scores[k] + ') does not match the last logged value' + (le ? ' (' + le.newValue + ').' : ' (no entry).') });
      }
    });
    Object.keys(last).forEach(function (k) {
      if (DB.scores[k] == null && last[k].newValue != null) {
        var parts = k.split('|');
        problems.push({ n: last[k].n, type: 'unlogged', key: k, assessmentId: parts[0], studentId: parts[1], msg: 'A logged score was removed without a log entry.' });
      }
    });
    return { ok: problems.length === 0, checked: DB.log.length, head: DB.logHead, problems: problems };
  }

  function logFor(filter) {
    return DB.log.filter(function (e) {
      if (filter.classId && e.classId !== filter.classId) return false;
      if (filter.studentId && e.studentId && e.studentId !== filter.studentId) return false;
      if (filter.studentId && !e.studentId && e.action !== 'setup') return false;
      if (filter.assessmentId && e.assessmentId !== filter.assessmentId) return false;
      return true;
    }).slice().reverse();
  }

  /** Demo tool: change a score behind the log's back, like a tamperer would. */
  function simulateTamper(userId) {
    var keys = Object.keys(DB.scores).filter(function (k) {
      var a = assessmentById(k.split('|')[0]); var c = a && classById(a.classId);
      return c && c.teacherId === userId;
    });
    if (!keys.length) fail('You need at least one recorded grade in a class you teach.');
    var k = keys[Math.floor(Math.random() * keys.length)];
    var a = assessmentById(k.split('|')[0]);
    var oldV = DB.scores[k];
    DB.scores[k] = Math.min(a.max, oldV + 5) === oldV ? Math.max(0, oldV - 5) : Math.min(a.max, oldV + 5);
    save();
    return { key: k, from: oldV, to: DB.scores[k], title: a.title };
  }

  /* ---------------------------------------------------------------- concerns */

  function concernById(id) { for (var i = 0; i < DB.concerns.length; i++) if (DB.concerns[i].id === id) return DB.concerns[i]; return null; }

  function submitConcern(userId, o) {
    var cls = classById(o.classId);
    if (!cls || cls.students.indexOf(userId) < 0) fail('You are not a student in this class.');
    var a = assessmentById(o.assessmentId);
    if (!a || a.classId !== cls.id) fail('Choose the graded item you are asking about.');
    var current = getScore(a.id, userId);
    var reason = String(o.reason || '').trim();
    if (reason.length < 10) fail('Please explain your concern in at least a sentence (10+ characters).');
    if (DB.concerns.some(function (c) { return c.studentId === userId && c.assessmentId === a.id && c.status === 'pending'; })) fail('You already have a pending concern for this item.');
    if (o.proof && o.proof.data && o.proof.data.length > 1600000) fail('Proof file is too large (max about 1 MB).');
    var c = {
      id: uid('q'), classId: cls.id, studentId: userId, assessmentId: a.id, reason: reason, proof: o.proof || null,
      status: 'pending', createdAt: now(), scoreAtFiling: current, decision: null
    };
    DB.concerns.push(c);
    var u = userById(userId);
    notify(cls.teacherId, u.name + ' sent a grade concern about ' + a.title + ' (' + cls.code + ').', '#/class/' + cls.id + '/concerns');
    save();
    return c;
  }

  function decideConcern(userId, concernId, o) {
    var c = concernById(concernId); if (!c) fail('Concern not found.');
    var cls = classById(c.classId);
    if (!cls || cls.teacherId !== userId) fail('Only the class instructor can decide on this concern.');
    if (c.status !== 'pending') fail('This concern was already decided.');
    var a = assessmentById(c.assessmentId);
    var reason = String(o.reason || '').trim();
    if (reason.length < 3) fail('Please record a reason for your decision.');
    if (o.outcome === 'approved') {
      var v = Number(o.newValue);
      if (o.newValue === '' || o.newValue == null || isNaN(v) || v < 0 || v > a.max) fail('Enter the corrected score (0 to ' + a.max + ').');
      v = round1(v);
      var old = getScore(a.id, c.studentId);
      if (old === v) fail('The corrected score is the same as the current score. Change it, or reject the concern.');
      applyScore(cls, a, c.studentId, v, userId, 'corrected', reason, c.id);
      c.decision = { by: userId, byName: userById(userId).name, at: now(), outcome: 'approved', reason: reason, newValue: v, oldValue: old };
      c.status = 'approved';
      notify(c.studentId, cls.code + ': your concern about ' + a.title + ' was approved. New score: ' + v + '/' + a.max + '.', '#/class/' + cls.id + '/concerns');
    } else if (o.outcome === 'rejected') {
      c.decision = { by: userId, byName: userById(userId).name, at: now(), outcome: 'rejected', reason: reason, newValue: null, oldValue: getScore(a.id, c.studentId) };
      c.status = 'rejected';
      notify(c.studentId, cls.code + ': your concern about ' + a.title + ' was reviewed and the score stays as is.', '#/class/' + cls.id + '/concerns');
    } else fail('Choose approve or reject.');
    save();
    return c;
  }

  /* ----------------------------------------------------------- notifications */

  function notify(userId, text, link) {
    DB.notifs.push({ id: uid('n'), userId: userId, text: text, link: link || '', at: now(), read: false });
  }
  function notifsFor(userId) { return DB.notifs.filter(function (n) { return n.userId === userId; }).sort(function (a, b) { return b.at - a.at; }); }
  function markRead(userId, id) {
    DB.notifs.forEach(function (n) { if (n.userId === userId && (!id || n.id === id)) n.read = true; });
    save();
  }

  /* ----------------------------------------------------------------- seeding */

  function seed() {
    var t0 = Date.now();
    function at(daysAgo) { clock = t0 - daysAgo * DAY; }
    function mkUser(name, idNumber, pw) {
      var email = name.toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, '.') + '@ctu.edu.ph';
      var salt = 'seed' + idNumber.replace(/\W/g, '');
      var u = { id: uid('u'), name: name, idNumber: idNumber, email: email, salt: salt, pwHash: hashPw(salt, pw), createdAt: now() };
      DB.users.push(u); return u;
    }
    at(60);
    var maria = mkUser('Maria Santos', 'T-2019-014', 'trace123');
    var ramon = mkUser('Ramon Bautista', 'T-2016-052', 'trace123');
    var names = ['Ashton Notarte', 'Jamie Cruz', 'Kyla Ramos', 'Paolo Mendoza', 'Bea Villanueva', 'Carlo Reyes', 'Dana Lopez', 'Miguel Tan'];
    var S = names.map(function (n, i) { return mkUser(n, '2023-' + ('00' + (142 + i)).slice(-5), 'trace123'); });

    function mkClass(teacher, code, title, section, joinCode, color, comps, students, passing) {
      var cls = createClass(teacher.id, {
        code: code, title: title, section: section, joinCode: joinCode, color: color,
        components: comps.map(function (c) { return { id: uid('k'), name: c[0], weight: c[1] }; })
      });
      cls.passing = passing || 75;
      cls.students = students.map(function (s) { return s.id; });
      return cls;
    }
    function mkAssess(cls, compName, title, max, dueDays, createdDays) {
      var comp = cls.components.filter(function (c) { return c.name === compName; })[0];
      at(createdDays);
      var a = { id: uid('a'), classId: cls.id, componentId: comp.id, title: title, max: max, due: dueDays == null ? null : t0 + dueDays * DAY, createdAt: now() };
      DB.assessments.push(a); return a;
    }
    function rec(cls, a, student, value, daysAgo, by) {
      if (value == null) return;
      at(daysAgo);
      applyScore(cls, a, student.id, value, (by || cls.teacherId), 'recorded', 'Initial entry');
    }

    // ---- HCI (Prof. Santos)
    at(58);
    var hci = mkClass(maria, 'HCI', 'Human-Computer Interaction', 'BSIT 3A', 'H7K2QM', '#0d9488',
      [['Quiz', 25], ['Projects', 25], ['Oral Recitation', 15], ['Midterm Exam', 35]], S);
    var hq1 = mkAssess(hci, 'Quiz', 'Quiz 1', 20, -35, 58), hq2 = mkAssess(hci, 'Quiz', 'Quiz 2', 20, -21, 56), hq3 = mkAssess(hci, 'Quiz', 'Quiz 3', 25, -9, 40);
    var hp1 = mkAssess(hci, 'Projects', 'Project 1 - Paper Prototype', 50, -28, 55), hp2 = mkAssess(hci, 'Projects', 'Project 2 - Usability Test', 100, 6, 20);
    var hr1 = mkAssess(hci, 'Oral Recitation', 'Recitation 1', 10, -30, 55), hr2 = mkAssess(hci, 'Oral Recitation', 'Recitation 2', 10, -16, 40), hr3 = mkAssess(hci, 'Oral Recitation', 'Recitation 3', 10, -2, 20);
    var hm = mkAssess(hci, 'Midterm Exam', 'Midterm Exam', 100, -12, 30);
    var data = {
      q1: [18, 15, 19, 12, 17, 14, 20, 11], q2: [17, 16, 13, 10, 13, 13, 19, 12], q3: [22, 18, 24, 15, 20, 16, 23, 14],
      p1: [44, 40, 48, 35, 42, 38, 47, 33], r1: [4, 8, 9, 6, 7, 5, 10, 6], r2: [3, 7, 8, 5, 8, 6, 9, 5],
      r3: [3, 8, null, null, 8, null, 9, 6], m: [60, 78, 92, 66, 80, 70, 95, 64]
    };
    S.forEach(function (s, i) {
      rec(hci, hq1, s, data.q1[i], 35); rec(hci, hq2, s, data.q2[i], 21); rec(hci, hq3, s, data.q3[i], 9);
      rec(hci, hp1, s, data.p1[i], 28); rec(hci, hr1, s, data.r1[i], 30); rec(hci, hr2, s, data.r2[i], 16);
      rec(hci, hr3, s, data.r3[i], 2); rec(hci, hm, s, data.m[i], 12);
    });
    // Kyla: participation credit added later (a normal logged change)
    at(15);
    applyScore(hci, hr2, S[2].id, 9, maria.id, 'changed', 'Late participation credit added after consultation.');
    // Bea's concern on Quiz 2 -> approved & corrected
    at(19);
    var c1 = { id: uid('q'), classId: hci.id, studentId: S[4].id, assessmentId: hq2.id, reason: 'Item 7 was marked wrong, but the answer key accepts both options. Please re-check my paper.', proof: null, status: 'pending', createdAt: now(), scoreAtFiling: 13, decision: null };
    DB.concerns.push(c1);
    at(18);
    applyScore(hci, hq2, S[4].id, 15, maria.id, 'corrected', 'Item 7 accepted per the answer key. +2 points.', c1.id);
    c1.status = 'approved'; c1.decision = { by: maria.id, byName: maria.name, at: now(), outcome: 'approved', reason: 'Item 7 accepted per the answer key. +2 points.', newValue: 15, oldValue: 13 };
    // Paolo's concern on Quiz 3 -> rejected
    at(7);
    var c2 = { id: uid('q'), classId: hci.id, studentId: S[3].id, assessmentId: hq3.id, reason: 'I think my essay answer deserved more points because I answered every part of the question.', proof: null, status: 'pending', createdAt: now(), scoreAtFiling: 15, decision: null };
    DB.concerns.push(c2);
    at(6);
    c2.status = 'rejected'; c2.decision = { by: maria.id, byName: maria.name, at: now(), outcome: 'rejected', reason: 'Rubric reviewed: the answer missed the required usability heuristic. Score stands.', newValue: null, oldValue: 15 };
    // Jamie's pending concern on Project 1
    at(1);
    DB.concerns.push({ id: uid('q'), classId: hci.id, studentId: S[1].id, assessmentId: hp1.id, reason: 'My group submitted the revised wireframes on time, but my score seems to count only the first draft. Attached is the submission receipt.', proof: null, status: 'pending', createdAt: now(), scoreAtFiling: 40, decision: null });

    // ---- CC 316 (Prof. Santos)
    at(58);
    var cc = mkClass(maria, 'CC 316', 'Information Management', 'BSIT 3A', 'C3X9PD', '#2563eb',
      [['Quizzes', 30], ['Activities', 30], ['Prelim Exam', 40]], S.slice(0, 4));
    var cq1 = mkAssess(cc, 'Quizzes', 'Quiz 1', 30, -40, 58), cq2 = mkAssess(cc, 'Quizzes', 'Quiz 2', 30, -25, 50);
    var ca1 = mkAssess(cc, 'Activities', 'Activity 1', 50, -32, 55), ca2 = mkAssess(cc, 'Activities', 'Activity 2', 50, -18, 40);
    var ce = mkAssess(cc, 'Prelim Exam', 'Prelim Exam', 100, -14, 30);
    var ccd = [[27, 24, 28, 20], [26, 21, 27, 18], [46, 41, 45, 36], [48, 40, 44, 38], [91, 82, 88, 71]];
    S.slice(0, 4).forEach(function (s, i) {
      rec(cc, cq1, s, ccd[0][i], 40); rec(cc, cq2, s, ccd[1][i], 25); rec(cc, ca1, s, ccd[2][i], 32);
      rec(cc, ca2, s, ccd[3][i], 18); rec(cc, ce, s, ccd[4][i], 14);
    });

    // ---- PC 224 (Engr. Bautista)
    at(58);
    var pc = mkClass(ramon, 'PC 224', 'Network Fundamentals', 'BSIT 3A', 'P2R5TW', '#7c3aed',
      [['Quizzes', 20], ['Laboratory', 30], ['Exams', 50]], [S[0], S[6]]);
    var pq1 = mkAssess(pc, 'Quizzes', 'Quiz 1', 20, -33, 58), pq2 = mkAssess(pc, 'Quizzes', 'Quiz 2', 20, -19, 45);
    var pl1 = mkAssess(pc, 'Laboratory', 'Lab 1 - Subnetting', 100, -26, 50);
    var pe = mkAssess(pc, 'Exams', 'Midterm Exam', 100, -10, 30);
    [S[0], S[6]].forEach(function (s, i) {
      rec(pc, pq1, s, [16, 19][i], 33, ramon.id); rec(pc, pq2, s, [12, 18][i], 19, ramon.id);
      rec(pc, pl1, s, [85, 93][i], 26, ramon.id); rec(pc, pe, s, [78, 90][i], 10, ramon.id);
    });

    // ---- notifications (a few recent, unread)
    function note(user, daysAgo, text, link, read) { at(daysAgo); DB.notifs.push({ id: uid('n'), userId: user.id, text: text, link: link, at: now(), read: !!read }); }
    note(S[0], 12, 'HCI: Midterm Exam was recorded - 60/100.', '#/class/' + hci.id + '/standing', true);
    note(S[0], 2, 'HCI: Recitation 3 was recorded - 3/10.', '#/class/' + hci.id + '/standing', false);
    at(1);
    appendLog({ classId: pc.id, action: 'setup', by: ramon.id, reason: 'Grading setup changed: Laboratory weight 40% -> 30%; Exams weight 40% -> 50%.' });
    note(S[0], 1, 'PC 224: the grading setup was updated (Laboratory weight 40% -> 30%; Exams weight 40% -> 50%).', '#/class/' + pc.id + '/standing', false);
    note(maria, 1, 'Jamie Cruz sent a grade concern about Project 1 - Paper Prototype (HCI).', '#/class/' + hci.id + '/concerns', false);
    note(maria, 1, 'Reminder: Recitation 3 (HCI) was due 2 days ago and 3 students have no score yet.', '#/class/' + hci.id + '/gradebook', false);
    note(maria, 6, 'Paolo Mendoza sent a grade concern about Quiz 3 (HCI).', '#/class/' + hci.id + '/concerns', true);

    // Seed data was written class by class; a real log is strictly chronological,
    // so order it by time and rebuild the hash chain.
    DB.log.sort(function (a, b) { return a.at - b.at; });
    var prev = GENESIS;
    DB.log.forEach(function (e, i) { e.n = i + 1; e.prev = prev; e.hash = sha256(entryPayload(e)); prev = e.hash; });
    DB.logHead = prev;

    clock = null;
  }

  global.TRACE = {
    DAY: DAY, COLORS: COLORS, LEVEL_LABEL: LEVEL_LABEL, sha256: sha256, load: load, save: save, resetDemo: resetDemo,
    db: function () { return DB; },
    register: register, login: login, setSession: setSession, clearSession: clearSession, currentUser: currentUser,
    updateProfile: updateProfile, changePassword: changePassword, userById: userById,
    classById: classById, role: role, createClass: createClass, joinClass: joinClass, leaveClass: leaveClass, myClasses: myClasses,
    assessmentsOf: assessmentsOf, assessmentById: assessmentById, addAssessment: addAssessment, removeAssessment: removeAssessment, updateSetup: updateSetup,
    getScore: getScore, scoreKey: scoreKey, standing: standing, saveScores: saveScores,
    verify: verify, logFor: logFor, simulateTamper: simulateTamper,
    concernById: concernById, submitConcern: submitConcern, decideConcern: decideConcern,
    notify: notify, notifsFor: notifsFor, markRead: markRead
  };
})(typeof window !== 'undefined' ? window : globalThis);
