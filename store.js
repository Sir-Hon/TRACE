/**
 * TRACE client data layer.
 *
 * The server (api/*.php + MySQL) owns all data, rules and security. This file:
 *   - loads one snapshot of what the signed-in user is allowed to see (GET api/state.php),
 *   - exposes synchronous read helpers over that snapshot (standing(), logFor(), ...),
 *   - turns every change into an API call, then reloads the snapshot.
 *
 * Nothing here is trusted: hiding a button is only cosmetic. The server re-checks every
 * request (who you are, whether you teach/belong to the class, the CSRF token, the values).
 */
(function (global) {
  'use strict';

  var API = 'api/';
  var DAY = 86400000;
  var DB = null;
  var csrf = null;
  var cfg = { demo: false };
  var idx = { users: {}, classes: {}, assessments: {}, concerns: {} };

  var T = { DAY: DAY, onSessionExpired: null };

  /* ------------------------------------------------------------------ http */

  function request(method, path, body, opts) {
    opts = opts || {};
    var init = { method: method, credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store' };
    if (method !== 'GET') {
      init.headers['Content-Type'] = 'application/json';
      if (csrf) init.headers['X-CSRF-Token'] = csrf;
      init.body = JSON.stringify(body || {});
    }
    return fetch(API + path, init).then(function (res) {
      return res.json().then(function (d) { return d; }, function () { return {}; }).then(function (data) {
        if (res.ok && data && !data.error) return data;
        if (res.status === 401 && !opts.public && typeof T.onSessionExpired === 'function') T.onSessionExpired();
        var e = new Error((data && data.error) || 'Something went wrong. Please try again.');
        e.userFacing = true;
        e.status = res.status;
        throw e;
      });
    }, function () {
      var e = new Error('Cannot reach the server. Check your connection and try again.');
      e.userFacing = true;
      throw e;
    });
  }

  /** Change something on the server, then reload the snapshot so every screen agrees. */
  function write(path, body) {
    return request('POST', path, body).then(function (data) {
      return T.refresh().then(function () { return data; });
    });
  }

  /* -------------------------------------------------------------- snapshot */

  function build(s) {
    DB = {
      me: s.me, users: s.users || [], classes: s.classes || [], assessments: s.assessments || [],
      scores: s.scores || {}, log: s.log || [], concerns: s.concerns || [], notifs: s.notifs || [],
      integrity: s.integrity || { ok: true, checked: 0, head: '', problems: [] }
    };
    csrf = s.csrf_token || csrf;
    cfg = s.config || cfg;
    idx = { users: {}, classes: {}, assessments: {}, concerns: {} };
    DB.users.forEach(function (u) { idx.users[u.id] = u; });
    DB.classes.forEach(function (c) { idx.classes[c.id] = c; });
    DB.assessments.forEach(function (a) { idx.assessments[a.id] = a; });
    DB.concerns.forEach(function (c) { idx.concerns[c.id] = c; });
    return DB;
  }

  T.refresh = function () { return request('GET', 'state.php').then(build); };
  T.init = T.refresh;
  T.db = function () { return DB; };
  T.config = function () { return cfg; };

  /* ------------------------------------------------------------ read helpers */

  T.currentUser = function () { return DB ? DB.me : null; };
  T.userById = function (id) { return idx.users[id] || null; };
  T.classById = function (id) { return idx.classes[id] || null; };
  T.assessmentById = function (id) { return idx.assessments[id] || null; };
  T.concernById = function (id) { return idx.concerns[id] || null; };

  T.role = function (cls, userId) {
    if (!cls) return null;
    if (cls.teacherId === userId) return 'teacher';
    if (cls.students.indexOf(userId) >= 0) return 'student';
    return null;
  };

  T.myClasses = function (userId) {
    return {
      teaching: DB.classes.filter(function (c) { return c.teacherId === userId; }),
      enrolled: DB.classes.filter(function (c) { return c.students.indexOf(userId) >= 0; })
    };
  };

  T.assessmentsOf = function (classId) {
    var cls = idx.classes[classId];
    var order = {};
    (cls ? cls.components : []).forEach(function (c, i) { order[c.id] = i; });
    return DB.assessments.filter(function (a) { return a.classId === classId; })
      .sort(function (a, b) { return (order[a.componentId] - order[b.componentId]) || (a.createdAt - b.createdAt); });
  };

  T.scoreKey = function (aid, sid) { return aid + '|' + sid; };
  T.getScore = function (aid, sid) { var v = DB.scores[aid + '|' + sid]; return v == null ? null : v; };

  function sum(arr, fn) { var t = 0; for (var i = 0; i < arr.length; i++) t += fn ? fn(arr[i]) : arr[i]; return t; }

  /**
   * Grade calculation shown to students AND instructors.
   * component % = points earned / points possible (graded items only)
   * standing    = sum(component % x weight) / sum(weight of components graded so far)
   * `overlay` (optional) = { "assessmentId|studentId": value } for live previews in the gradebook.
   */
  T.standing = function (cls, studentId, overlay) {
    var items = T.assessmentsOf(cls.id);
    var comps = cls.components.map(function (c) {
      var rows = items.filter(function (a) { return a.componentId === c.id; }).map(function (a) {
        var k = T.scoreKey(a.id, studentId);
        var v = overlay && Object.prototype.hasOwnProperty.call(overlay, k) ? overlay[k] : T.getScore(a.id, studentId);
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
  };

  T.LEVEL_LABEL = { good: 'On track', warn: 'Borderline', bad: 'At risk', none: 'No grades yet' };

  /** Newest first. The server already limited the log to what this user may see. */
  T.logFor = function (filter) {
    return DB.log.filter(function (e) {
      if (filter.classId && e.classId !== filter.classId) return false;
      if (filter.studentId && e.studentId && e.studentId !== filter.studentId) return false;
      if (filter.studentId && !e.studentId && e.action !== 'setup') return false;
      if (filter.assessmentId && e.assessmentId !== filter.assessmentId) return false;
      return true;
    }).slice().reverse();
  };

  T.notifsFor = function (userId) {
    return DB.notifs.filter(function (n) { return n.userId === userId; }).sort(function (a, b) { return b.at - a.at; });
  };

  /** Integrity result computed by the server on the last load. */
  T.verify = function () { return DB.integrity; };

  /* ------------------------------------------------------------ account calls */

  T.me = function () { return request('GET', 'auth.php?action=me', null, { public: true }); };

  T.register = function (o) {
    return request('POST', 'auth.php?action=register', o, { public: true }).then(function (d) { csrf = d.csrf_token || csrf; return d.user; });
  };

  T.login = function (username, password, remember) {
    return request('POST', 'auth.php?action=login', { username: username, password: password, remember: !!remember }, { public: true })
      .then(function (d) { csrf = d.csrf_token || csrf; return d.user; });
  };

  T.logout = function () {
    return request('POST', 'auth.php?action=logout', {}, { public: true }).then(function () { }, function () { });
  };

  T.updateProfile = function (name) { return write('auth.php?action=profile', { name: name }); };
  T.changePassword = function (oldPw, newPw) { return request('POST', 'auth.php?action=password', { oldPassword: oldPw, newPassword: newPw }); };

  /* ---------------------------------------------------------- classes + items */

  T.createClass = function (o) {
    return write('classes.php?action=create', o).then(function (d) { return { id: d.classId, code: d.code, joinCode: d.joinCode }; });
  };
  T.joinClass = function (code) {
    return write('classes.php?action=join', { code: code }).then(function (d) { return { id: d.classId, code: d.code }; });
  };
  T.leaveClass = function (classId) { return write('classes.php?action=leave', { classId: classId }); };
  T.addAssessment = function (classId, o) {
    return write('classes.php?action=add_item', { classId: classId, componentId: o.componentId, title: o.title, max: o.max, due: o.due });
  };
  T.removeAssessment = function (classId, assessmentId) { return write('classes.php?action=remove_item', { classId: classId, assessmentId: assessmentId }); };
  T.updateSetup = function (classId, o) { return write('classes.php?action=setup', { classId: classId, components: o.components, passing: o.passing }); };

  /* ------------------------------------------------------------------ grades */

  /** changes: [{assessmentId, studentId, value, reason?}] */
  T.saveScores = function (classId, changes) { return write('grades.php?action=save', { classId: classId, changes: changes }); };

  /* ---------------------------------------------------------------- concerns */

  T.submitConcern = function (o) {
    return write('concerns.php?action=submit', { classId: o.classId, assessmentId: o.assessmentId, reason: o.reason, proof: o.proof || null });
  };
  T.decideConcern = function (id, o) {
    return write('concerns.php?action=decide', { id: id, outcome: o.outcome, reason: o.reason, newValue: o.newValue });
  };

  /* ----------------------------------------------------------- notifications */

  T.markRead = function (id) { return write('notifications.php?action=read', { id: id || '' }); };

  /* --------------------------------------------------------------- demo tools */

  T.simulateTamper = function () { return write('demo.php?action=tamper', {}); };
  T.resetDemo = function () { return request('POST', 'demo.php?action=reset', {}); };

  global.TRACE = T;
})(window);
