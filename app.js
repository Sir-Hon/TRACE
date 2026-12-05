/**
 * TRACE portal UI. Hash-routed single page:
 *   #/dashboard  #/classes  #/class/:id/:tab  #/concerns  #/notifications  #/settings
 */
(function () {
  'use strict';
  var T = window.TRACE;
  var user = null;
  var ready = false;   // true once the first snapshot has loaded from the server
  T.onSessionExpired = function () { location.replace('login.html?expired=1'); };

  var state = {
    pending: {},       // classId -> { "assessmentId|studentId": {assessmentId, studentId, value} }
    setupDraft: {},    // classId -> { passing, comps[] }
    audit: { student: '', action: '' },
    currentClass: null,
    proofPromise: null
  };

  /* ───────────────────────────── helpers ───────────────────────────── */

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function fmt(n) { return n == null ? '—' : String(Math.round(n * 10) / 10); }
  function pctTxt(n) { return n == null ? '—' : fmt(n) + '%'; }
  function initials(name) { return String(name || '?').trim().split(/\s+/).slice(0, 2).map(function (w) { return w.charAt(0).toUpperCase(); }).join(''); }
  function fmtDT(ts) { return new Date(ts).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }); }
  function fmtD(ts) { return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); }
  function ago(ts) {
    var s = (Date.now() - ts) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    if (s < 86400) return Math.floor(s / 3600) + ' h ago';
    if (s < 86400 * 30) return Math.floor(s / 86400) + ' d ago';
    return fmtD(ts);
  }
  function dueText(a) {
    if (!a.due) return 'No due date';
    var d = Math.ceil((a.due - Date.now()) / T.DAY);
    if (a.due >= Date.now()) return 'Due ' + fmtD(a.due) + (d <= 14 ? ' (in ' + d + ' d)' : '');
    var late = Math.max(1, Math.floor((Date.now() - a.due) / T.DAY));
    return 'Was due ' + fmtD(a.due) + ' (' + late + ' d ago)';
  }
  function chip(level) { return '<span class="chip ' + level + '">' + esc(T.LEVEL_LABEL[level]) + '</span>'; }
  function barClass(p, passing) { return p == null ? '' : p >= passing + 10 ? '' : p >= passing ? 'warn' : 'bad'; }

  var ICON = {
    dashboard: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
    classes: '<path d="M4 19V6a2 2 0 0 1 2-2h9l5 5v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M15 4v5h5"/>',
    concerns: '<path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 8v4M12 15h.01"/>',
    bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>',
    settings: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5M21 12H9"/>',
    menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M21 14.5A8.5 8.5 0 1 1 9.5 3 7 7 0 0 0 21 14.5z"/>',
    back: '<path d="M15 18l-6-6 6-6"/>',
    check: '<path d="M20 6L9 17l-5-5"/>',
    alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/>',
    upload: '<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
    download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
    trend: '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>'
  };
  function ic(name, size) {
    size = size || 18;
    return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[name] + '</svg>';
  }

  function toast(msg, kind) {
    var el = document.createElement('div');
    el.className = 'toast ' + (kind || '');
    el.innerHTML = (kind === 'ok' ? ic('check', 16) : kind === 'err' ? ic('alert', 16) : '') + '<span>' + esc(msg) + '</span>';
    $('#toasts').appendChild(el);
    setTimeout(function () { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(function () { el.remove(); }, 320); }, kind === 'err' ? 5200 : 3200);
  }

  var modalEl = null;
  function openModal(html, cls) {
    closeModal();
    var o = document.createElement('div');
    o.className = 'modal-overlay';
    o.innerHTML = '<div class="modal ' + (cls || '') + '" role="dialog" aria-modal="true"><button type="button" class="modal-close" data-action="close-modal" aria-label="Close">&times;</button>' + html + '</div>';
    o.addEventListener('mousedown', function (e) { if (e.target === o) closeModal(); });
    document.body.appendChild(o);
    modalEl = o;
    var first = $('input:not([type=hidden]):not([type=file]), textarea, select', o);
    if (first && !(first.type === 'radio')) setTimeout(function () { first.focus(); }, 30);
    return o;
  }
  function closeModal() { if (modalEl) { modalEl.remove(); modalEl = null; state.proofPromise = null; } }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeModal(); });

  function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }
  function getTheme() { try { return localStorage.getItem('trace_theme') === 'dark' ? 'dark' : 'light'; } catch (e) { return 'light'; } }
  function setTheme(t) {
    if (t === 'dark') document.documentElement.setAttribute('data-theme', 'dark'); else document.documentElement.removeAttribute('data-theme');
    try { localStorage.setItem('trace_theme', t); } catch (e) { /* ignore */ }
  }

  function byName(a, b) { return a.name.localeCompare(b.name); }
  function concernsAll() { return T.db().concerns; }
  function pendingInbox() {
    var mine = {}; T.myClasses(user.id).teaching.forEach(function (c) { mine[c.id] = 1; });
    return concernsAll().filter(function (c) { return mine[c.classId] && c.status === 'pending'; });
  }
  function pendingMine() { return concernsAll().filter(function (c) { return c.studentId === user.id && c.status === 'pending'; }); }

  function classStats(cls) {
    var items = T.assessmentsOf(cls.id);
    var rows = cls.students.map(function (sid) { var u = T.userById(sid); return { u: u, st: T.standing(cls, sid) }; }).sort(function (a, b) { return byName(a.u, b.u); });
    var graded = rows.filter(function (r) { return r.st.grade != null; });
    var avg = graded.length ? graded.reduce(function (t, r) { return t + r.st.grade; }, 0) / graded.length : null;
    var below = graded.filter(function (r) { return r.st.grade < cls.passing; });
    var overdue = [], upcoming = [];
    items.forEach(function (a) {
      var missing = cls.students.filter(function (sid) { return T.getScore(a.id, sid) == null; });
      if (!missing.length || !a.due) return;
      if (a.due < Date.now()) overdue.push({ a: a, missing: missing }); else upcoming.push(a);
    });
    var missingTotal = overdue.reduce(function (t, o) { return t + o.missing.length; }, 0);
    var pend = concernsAll().filter(function (c) { return c.classId === cls.id && c.status === 'pending'; });
    var compAvg = cls.components.map(function (c) {
      var vals = rows.map(function (r) { return r.st.comps.filter(function (x) { return x.id === c.id; })[0]; }).filter(function (x) { return x && x.pct != null; });
      return { c: c, avg: vals.length ? vals.reduce(function (t, x) { return t + x.pct; }, 0) / vals.length : null };
    });
    return { items: items, rows: rows, avg: avg, below: below, overdue: overdue, upcoming: upcoming, missingTotal: missingTotal, pend: pend, compAvg: compAvg };
  }

  /* ───────────────────────────── shell ───────────────────────────── */

  function parseRoute() {
    var p = location.hash.replace(/^#\/?/, '').split('/');
    return { name: p[0] || 'dashboard', id: p[1] || '', tab: p[2] || '' };
  }

  function renderShell(r) {
    var mc = T.myClasses(user.id);
    var unread = T.notifsFor(user.id).filter(function (n) { return !n.read; }).length;
    var inbox = pendingInbox().length;
    var nav = [
      ['dashboard', 'Dashboard', 'dashboard', 0],
      ['classes', 'My Classes', 'classes', 0],
      ['concerns', 'My Concerns', 'concerns', inbox],
      ['notifications', 'Notifications', 'bell', unread],
      ['settings', 'Settings', 'settings', 0]
    ];
    var all = mc.teaching.concat(mc.enrolled);
    var roleLine = (mc.teaching.length ? 'Teaching ' + mc.teaching.length : '') + (mc.teaching.length && mc.enrolled.length ? ' · ' : '') + (mc.enrolled.length ? 'Enrolled in ' + mc.enrolled.length : '') || 'No classes yet';
    $('#shell').innerHTML =
      '<div class="topbar">' +
        '<button type="button" class="topbar-icon-btn topbar-menu" data-action="toggle-sidebar" aria-label="Menu">' + ic('menu') + '</button>' +
        '<a class="topbar-logo" href="#/dashboard"><img src="logo.svg" alt=""/>TRACE</a>' +
        '<div class="topbar-spacer"></div>' +
        '<div class="topbar-right">' +
          '<button type="button" class="topbar-icon-btn" data-action="toggle-theme" title="Switch theme" aria-label="Switch theme">' + ic(getTheme() === 'dark' ? 'sun' : 'moon', 16) + '</button>' +
          '<a class="topbar-icon-btn" href="#/notifications" aria-label="Notifications">' + ic('bell', 17) + (unread ? '<span class="topbar-badge">' + unread + '</span>' : '') + '</a>' +
          '<span class="topbar-name">' + esc(user.name) + '</span>' +
          '<a class="topbar-avatar" href="#/settings" title="Settings">' + esc(initials(user.name)) + '</a>' +
        '</div>' +
      '</div>' +
      '<div class="app-layout">' +
        '<aside class="sidebar">' +
          '<div class="sidebar-user-card"><div class="sidebar-user-avatar">' + esc(initials(user.name)) + '</div><div class="sidebar-user-info"><div class="sidebar-user-name">' + esc(user.name) + '</div><div class="sidebar-user-role">' + esc(roleLine) + '</div></div></div>' +
          '<nav aria-label="Main">' + nav.map(function (n) {
            var active = r.name === n[0] || (n[0] === 'classes' && r.name === 'class');
            return '<a class="sidebar-link' + (active ? ' active' : '') + '" href="#/' + n[0] + '">' + ic(n[2]) + '<span>' + n[1] + '</span>' + (n[3] ? '<span class="pill' + (n[0] === 'notifications' ? '' : ' soft') + '">' + n[3] + '</span>' : '') + '</a>';
          }).join('') + '</nav>' +
          (all.length ? '<div class="sidebar-divider"></div><div class="sidebar-section"><div class="sidebar-section-label">Subjects</div>' +
            all.slice(0, 10).map(function (c) {
              return '<a class="sidebar-class-item' + (r.name === 'class' && r.id === c.id ? ' active' : '') + '" href="#/class/' + c.id + '"><span class="sidebar-dot" style="background:' + esc(c.color) + '"></span><span class="sidebar-class-name">' + esc(c.code) + (c.teacherId === user.id ? ' <small class="muted">(teaching)</small>' : '') + '</span></a>';
            }).join('') + '</div>' : '') +
          '<div class="sidebar-bottom"><div class="sidebar-divider"></div><button type="button" class="sidebar-link" data-action="logout">' + ic('logout') + '<span>Log Out</span></button></div>' +
        '</aside>' +
        '<div class="sidebar-backdrop" data-action="toggle-sidebar"></div>' +
        '<main class="main-content" id="view" tabindex="-1"></main>' +
      '</div>';
  }

  /* ───────────────────────────── dashboard ───────────────────────────── */

  function viewDashboard() {
    var mc = T.myClasses(user.id);
    var first = user.name.split(' ')[0];
    var unread = T.notifsFor(user.id).filter(function (n) { return !n.read; }).length;
    var standings = mc.enrolled.map(function (c) { return { c: c, s: T.standing(c, user.id) }; });
    var graded = standings.filter(function (x) { return x.s.grade != null; });
    var avg = graded.length ? graded.reduce(function (t, x) { return t + x.s.grade; }, 0) / graded.length : null;
    var openConcerns = pendingMine().length + pendingInbox().length;
    var h = '<div class="hero"><div class="hero-label">TRACE · Dashboard</div><h1>Welcome back, ' + esc(first) + '</h1><p>Every grade, with the receipts. See where you stand, how it was computed, and who changed what.</p></div>';

    if (!mc.teaching.length && !mc.enrolled.length) {
      return h + '<div class="empty-state"><b>You are not in any class yet</b>Join a class with the code from your instructor, or create a class to start recording grades.<br/><a class="btn btn-primary" href="#/classes">Go to My Classes</a></div>';
    }

    h += '<div class="stats-row">' +
      '<div class="stat-card"><div class="sv">' + (mc.teaching.length + mc.enrolled.length) + '</div><div class="sl">Classes</div></div>' +
      (mc.enrolled.length ? '<div class="stat-card"><div class="sv">' + pctTxt(avg) + '</div><div class="sl">Average standing (as student)</div></div>' : '') +
      '<div class="stat-card"><div class="sv' + (openConcerns ? ' bad' : '') + '">' + openConcerns + '</div><div class="sl">Open concerns</div></div>' +
      '<div class="stat-card"><div class="sv">' + unread + '</div><div class="sl">Unread notifications</div></div></div>';

    if (mc.enrolled.length) {
      h += '<div class="section-heading" style="margin-top:.4rem">Your standing</div><div class="gc-grid">' + standings.map(function (x) { return standingCard(x.c, x.s); }).join('') + '</div>';
      var up = [];
      mc.enrolled.forEach(function (c) {
        T.assessmentsOf(c.id).forEach(function (a) { if (a.due && a.due > Date.now() && T.getScore(a.id, user.id) == null) up.push({ c: c, a: a }); });
      });
      up.sort(function (a, b) { return a.a.due - b.a.due; });
      if (up.length) {
        h += '<div class="section-heading">Coming up</div>' + up.slice(0, 4).map(function (x) {
          return '<a class="list-row" href="#/class/' + x.c.id + '/standing"><span class="sidebar-dot" style="background:' + esc(x.c.color) + '"></span><div class="txt"><b>' + esc(x.a.title) + '</b> <span class="muted">· ' + esc(x.c.code) + '</span></div><span class="when">' + esc(dueText(x.a)) + '</span></a>';
        }).join('');
      }
    }

    if (mc.teaching.length) {
      h += '<div class="section-heading">Classes you teach</div><div class="table-wrap"><table class="t"><thead><tr><th>Class</th><th class="num">Students</th><th class="num">Class average</th><th class="num">Missing scores</th><th class="num">Pending concerns</th><th></th></tr></thead><tbody>' +
        mc.teaching.map(function (c) {
          var s = classStats(c);
          return '<tr><td><b>' + esc(c.code) + '</b> <span class="muted small">' + esc(c.title) + '</span></td><td class="num">' + c.students.length + '</td><td class="num">' + pctTxt(s.avg) + '</td>' +
            '<td class="num">' + (s.missingTotal ? '<span class="chip bad">' + s.missingTotal + '</span>' : '<span class="chip good">0</span>') + '</td>' +
            '<td class="num">' + (s.pend.length ? '<span class="chip warn">' + s.pend.length + '</span>' : '0') + '</td>' +
            '<td class="num"><a class="btn btn-ghost btn-sm" href="#/class/' + c.id + '">Open</a></td></tr>';
        }).join('') + '</tbody></table></div>';
    }

    var teachingIds = {}; mc.teaching.forEach(function (c) { teachingIds[c.id] = 1; });
    var recent = T.db().log.filter(function (e) { return e.studentId === user.id || (teachingIds[e.classId]); }).slice(-6).reverse();
    if (recent.length) {
      h += '<div class="section-heading">Recent grade activity</div><div class="panel"><ul class="timeline">' + recent.map(function (e) { return timelineItem(e, true); }).join('') + '</ul></div>';
    }
    return h;
  }

  function standingCard(c, s) {
    var t = T.userById(c.teacherId);
    return '<a class="gc-card" href="#/class/' + c.id + '/standing"><div class="gc-card-top" style="background:' + esc(c.color) + '"><div class="gc-card-title">' + esc(c.code) + '</div><div class="gc-card-sub">' + esc(c.title) + '</div></div>' +
      '<div class="gc-card-body"><div class="gc-card-row"><span>Current standing</span><span><b>' + pctTxt(s.grade) + '</b> ' + chip(s.level) + '</span></div>' +
      s.comps.map(function (k) {
        return '<div class="mini"><span>' + esc(k.name) + '</span><div class="bar ' + barClass(k.pct, c.passing) + '"><span style="width:' + (k.pct == null ? 0 : Math.min(100, k.pct)) + '%"></span></div><b>' + (k.pct == null ? '—' : Math.round(k.pct) + '%') + '</b></div>';
      }).join('') +
      '<div class="small muted">Instructor: ' + esc(t ? t.name : '—') + '</div></div></a>';
  }

  /* ───────────────────────────── classes ───────────────────────────── */

  function viewClasses() {
    var mc = T.myClasses(user.id);
    var h = '<div class="gc-head"><h2>My Classes</h2><button type="button" class="gc-plus" data-action="toggle-add" aria-expanded="false" title="Join or create a class" aria-label="Join or create a class">+</button></div>' +
      '<div class="gc-create" id="add-panel">' +
        '<div class="seg" role="tablist"><button type="button" class="on" data-action="add-seg" data-seg="join">Join a class</button><button type="button" data-action="add-seg" data-seg="create">Create a class</button></div>' +
        '<form data-form="join" id="seg-join"><div class="field"><label for="join-code">Class code</label><input class="input" id="join-code" maxlength="6" placeholder="e.g. H7K2QM" style="text-transform:uppercase;letter-spacing:.14em;font-weight:800" autocomplete="off"/></div>' +
        '<button class="btn btn-primary" type="submit">Join class</button><div class="form-msg err" role="alert"></div></form>' +
        '<form data-form="create" id="seg-create" hidden><div class="field-row"><div class="field" style="flex:0 1 150px"><label for="cc-code">Subject code</label><input class="input" id="cc-code" maxlength="12" placeholder="HCI" autocomplete="off"/></div>' +
        '<div class="field"><label for="cc-section">Section</label><input class="input" id="cc-section" placeholder="BSIT 3A" autocomplete="off"/></div></div>' +
        '<div class="field"><label for="cc-title">Subject title</label><input class="input" id="cc-title" placeholder="Human-Computer Interaction" autocomplete="off"/></div>' +
        '<p class="small muted" style="margin-bottom:.8rem">A class code is generated for your students to join. You can set grading weights afterwards in Grading setup.</p>' +
        '<button class="btn btn-primary" type="submit">Create class</button><div class="form-msg err" role="alert"></div></form>' +
      '</div>';

    if (!mc.teaching.length && !mc.enrolled.length) {
      return h + '<div class="empty-state"><b>No classes yet</b>Press <b style="display:inline">+</b> to join with a class code or create a class you teach.</div>';
    }
    if (mc.teaching.length) {
      h += '<div class="section-heading" style="margin-top:.2rem">Teaching</div><div class="gc-grid">' + mc.teaching.map(function (c) {
        var s = classStats(c);
        return '<a class="gc-card" href="#/class/' + c.id + '"><div class="gc-card-top" style="background:' + esc(c.color) + '"><div class="gc-card-title">' + esc(c.code) + '</div><div class="gc-card-sub">' + esc(c.title) + (c.section ? ' · ' + esc(c.section) : '') + '</div></div>' +
          '<div class="gc-card-body"><div class="gc-card-row"><span>Students</span><b>' + c.students.length + '</b></div><div class="gc-card-row"><span>Class average</span><b>' + pctTxt(s.avg) + '</b></div>' +
          '<div class="gc-card-row"><span>Class code</span><span class="chip mute mono" style="letter-spacing:.12em">' + esc(c.joinCode) + '</span></div>' +
          (s.pend.length || s.missingTotal ? '<div>' + (s.pend.length ? '<span class="chip warn">' + s.pend.length + ' concern' + (s.pend.length > 1 ? 's' : '') + '</span> ' : '') + (s.missingTotal ? '<span class="chip bad">' + s.missingTotal + ' missing</span>' : '') + '</div>' : '') +
          '</div></a>';
      }).join('') + '</div>';
    }
    if (mc.enrolled.length) {
      h += '<div class="section-heading" style="margin-top:.2rem">Enrolled</div><div class="gc-grid">' + mc.enrolled.map(function (c) { return standingCard(c, T.standing(c, user.id)); }).join('') + '</div>';
    }
    return h;
  }

  /* ───────────────────────────── class view ───────────────────────────── */

  function notFound(t, m) { return '<div class="empty-state"><b>' + esc(t) + '</b>' + esc(m) + '<br/><a class="btn btn-primary" href="#/classes">Back to My Classes</a></div>'; }

  function viewClass(r) {
    var cls = T.classById(r.id);
    var role = cls && T.role(cls, user.id);
    if (!role) return notFound('Class not found', 'It may not exist or you are not a member of it.');
    state.currentClass = cls.id;
    var teacher = T.userById(cls.teacherId);
    var tabs = role === 'teacher'
      ? [['overview', 'Overview'], ['gradebook', 'Gradebook'], ['concerns', 'Concerns'], ['audit', 'Audit log'], ['setup', 'Grading setup'], ['people', 'People']]
      : [['standing', 'Standing'], ['history', 'Grade history'], ['concerns', 'Concerns'], ['people', 'People']];
    var tab = tabs.some(function (t) { return t[0] === r.tab; }) ? r.tab : tabs[0][0];
    var pend = concernsAll().filter(function (c) { return c.classId === cls.id && c.status === 'pending' && (role === 'teacher' || c.studentId === user.id); }).length;

    var h = '<div class="class-banner" style="background:' + esc(cls.color) + '"><a class="class-back" href="#/classes" aria-label="Back to classes">' + ic('back') + '</a>' +
      '<div class="class-banner-content"><div class="class-name">' + esc(cls.code) + ' <span style="font-weight:600;opacity:.9;font-size:.6em">' + esc(cls.title !== cls.code ? cls.title : '') + '</span></div>' +
      '<div class="class-teacher">' + (role === 'teacher' ? 'You are the instructor' : 'Instructor: ' + esc(teacher ? teacher.name : '—')) + (cls.section ? ' · ' + esc(cls.section) : '') + ' · ' + cls.students.length + ' student' + (cls.students.length === 1 ? '' : 's') + '</div></div>' +
      (role === 'teacher' ? '<button type="button" class="class-code" data-action="copy-code" data-code="' + esc(cls.joinCode) + '" title="Click to copy">Class code<b>' + esc(cls.joinCode) + '</b></button>' : '') + '</div>' +
      '<div class="tabs" role="tablist">' + tabs.map(function (t) {
        return '<a class="tab' + (t[0] === tab ? ' active' : '') + '" href="#/class/' + cls.id + '/' + t[0] + '" role="tab">' + t[1] + (t[0] === 'concerns' && pend ? '<span class="pill">' + pend + '</span>' : '') + '</a>';
      }).join('') + '</div>';

    var fn = (role === 'teacher' ? { overview: tOverview, gradebook: tGradebook, concerns: tConcerns, audit: tAudit, setup: tSetup, people: tPeople }
      : { standing: sStanding, history: sHistory, concerns: sConcerns, people: sPeople })[tab];
    return h + fn(cls);
  }

  /* ---------- student tabs ---------- */

  function sStanding(cls) {
    var s = T.standing(cls, user.id), g = s.grade;
    var h = '<div class="panel"><div class="standing-top"><div class="ring ' + s.level + '" style="--p:' + (g == null ? 0 : Math.min(100, g)) + '"><div><b>' + (g == null ? '—' : fmt(g) + '%') + '</b><small>standing</small></div></div>' +
      '<div class="standing-meta"><h3>' + chip(s.level) + '</h3><p>' + (g == null ? 'Nothing has been graded yet.' : 'Based on graded work worth <b>' + fmt(s.gradedWeight) + '%</b> of the final grade so far.') + ' Passing mark: <b>' + cls.passing + '%</b>.</p></div></div>';
    if (g == null) h += '<div class="callout info">' + ic('alert') + '<div>No grades have been recorded yet. You will get a notification when your instructor posts your first score.</div></div>';
    else if (s.weak.length) {
      var w = s.weak[0], gain = ((cls.passing - w.pct) / 100 * w.weight) / s.gradedWeight * 100;
      h += '<div class="callout ' + (s.level === 'bad' ? 'bad' : 'warn') + '">' + ic('trend') + '<div><b>' + esc(w.name) + '</b> is your weakest part at <b>' + fmt(w.pct) + '%</b>. Bringing it up to the passing mark (' + cls.passing + '%) would raise your standing by about <b>+' + fmt(gain) + ' points</b>.' +
        (s.weak.length > 1 ? ' Also below passing: ' + s.weak.slice(1).map(function (x) { return esc(x.name) + ' (' + fmt(x.pct) + '%)'; }).join(', ') + '.' : '') + '</div></div>';
    } else h += '<div class="callout good">' + ic('check') + '<div>Every graded component is at or above the passing mark. Keep it up.</div></div>';
    h += '</div>';

    h += '<div class="section-heading">How your grade is computed</div><div class="formula">Standing = &Sigma; (component % &times; weight) &divide; weight graded so far. Component % = points earned &divide; points possible.</div>' +
      '<div class="table-wrap"><table class="t"><thead><tr><th>Component</th><th class="num">Weight</th><th class="num">Score</th><th class="num">Component %</th><th class="num">Counts toward grade</th></tr></thead><tbody>' +
      s.comps.map(function (c) {
        return '<tr' + (c.pct == null ? ' style="color:var(--text-muted)"' : '') + '><td><b>' + esc(c.name) + '</b></td><td class="num">' + fmt(c.weight) + '%</td><td class="num">' + (c.pct == null ? 'Not graded yet' : fmt(c.earned) + ' / ' + fmt(c.possible)) + '</td><td class="num">' + pctTxt(c.pct) + '</td><td class="num">' + (c.contribution == null ? '—' : fmt(c.contribution) + ' pts') + '</td></tr>';
      }).join('') +
      '</tbody><tfoot><tr><td>Graded so far</td><td class="num">' + fmt(s.gradedWeight) + '%</td><td></td><td class="num">' + (g == null ? '—' : fmt(g) + '%') + '</td><td class="num">' + fmt(s.points) + ' pts</td></tr></tfoot></table></div>' +
      (g != null ? '<p class="small muted" style="margin-top:.5rem">' + fmt(s.points) + ' pts &divide; ' + fmt(s.gradedWeight) + '% graded weight = <b>' + fmt(g) + '%</b></p>' : '');

    h += '<div class="section-heading">Score breakdown</div>' + s.comps.map(function (c) {
      return '<div class="comp-card"><div class="comp-head"><div class="name">' + esc(c.name) + '<small>' + fmt(c.weight) + '% of grade · ' + c.gradedCount + '/' + c.total + ' graded</small></div>' +
        '<div class="comp-bar"><div class="bar ' + barClass(c.pct, cls.passing) + '"><span style="width:' + (c.pct == null ? 0 : Math.min(100, c.pct)) + '%"></span><i class="mark" style="left:' + cls.passing + '%" title="Passing mark"></i></div></div><div class="comp-pct">' + pctTxt(c.pct) + '</div></div>' +
        (c.rows.length ? c.rows.map(function (r) {
          return '<div class="item-row"><div class="title">' + esc(r.a.title) + '<small>' + esc(dueText(r.a)) + '</small></div>' +
            '<div class="item-score">' + (r.score == null ? '<span class="chip none">Not graded</span>' : fmt(r.score) + ' / ' + fmt(r.a.max)) + '</div>' +
            '<div class="item-actions">' + (r.score != null ? '<button type="button" class="btn btn-ghost btn-sm" data-action="item-history" data-a="' + r.a.id + '">' + ic('history', 14) + ' History</button><button type="button" class="btn btn-ghost btn-sm" data-action="new-concern" data-class="' + cls.id + '" data-assessment="' + r.a.id + '">Report</button>' : '') + '</div></div>';
        }).join('') : '<div class="item-row muted">No items yet.</div>') + '</div>';
    }).join('');
    return h;
  }

  function sHistory(cls) {
    var list = T.logFor({ classId: cls.id, studentId: user.id });
    return integrityBanner(cls.id, false) + '<div class="panel"><div class="panel-title">' + ic('history') + ' Every change to your grades in ' + esc(cls.code) + '</div>' +
      (list.length ? '<ul class="timeline">' + list.map(function (e) { return timelineItem(e, false); }).join('') + '</ul>' : '<p class="muted">Nothing has been recorded yet.</p>') + '</div>';
  }

  function sConcerns(cls) {
    var mine = concernsAll().filter(function (c) { return c.classId === cls.id && c.studentId === user.id; }).sort(function (a, b) { return b.createdAt - a.createdAt; });
    return '<div class="toolbar"><div><b>Your grade concerns</b><div class="small muted">If a score looks wrong, tell your instructor with a reason and proof. The decision is recorded in the audit log.</div></div><div class="grow"></div>' +
      '<button type="button" class="btn btn-primary" data-action="new-concern" data-class="' + cls.id + '">' + ic('plus', 16) + ' New concern</button></div>' +
      (mine.length ? mine.map(function (c) { return concernCard(c, 'student', false); }).join('') : '<div class="empty-state"><b>No concerns sent</b>When a score looks off, open the Standing tab and press <b style="display:inline">Report</b> next to it.</div>');
  }

  function sPeople(cls) {
    var t = T.userById(cls.teacherId);
    var mates = cls.students.map(T.userById).sort(byName);
    return '<div class="people-block"><h2>Instructor</h2>' + personRow(t, 'teacher', false) + '</div>' +
      '<div class="people-block"><h2>Classmates · ' + mates.length + '</h2>' + mates.map(function (u) { return personRow(u, 'student', u.id === user.id); }).join('') + '</div>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-action="leave-class" data-class="' + cls.id + '">Leave this class</button>';
  }

  function personRow(u, kind, you) {
    return '<div class="list-row" style="cursor:default"><span class="avatar ' + kind + '">' + esc(initials(u.name)) + '</span><div class="txt"><b>' + esc(u.name) + '</b></div>' + (you ? '<span class="chip mute">You</span>' : '') + '</div>';
  }

  /* ---------- timeline / audit helpers ---------- */

  var DOT = { recorded: '+', changed: '↻', corrected: '✓', setup: '•' };
  var ACT = { recorded: 'Recorded', changed: 'Changed', corrected: 'Corrected', setup: 'Setup' };

  function entryTitle(e) {
    if (e.action === 'setup') return esc(e.reason);
    var a = T.assessmentById(e.assessmentId);
    var max = a ? '/' + fmt(a.max) : '';
    return '<b>' + esc(a ? a.title : 'Item') + '</b>: ' + (e.oldValue != null ? fmt(e.oldValue) + max + ' <span class="arrow">&rarr;</span> ' : '') + '<b>' + fmt(e.newValue) + max + '</b>';
  }
  function timelineItem(e, showClass) {
    var cls = T.classById(e.classId), stu = e.studentId ? T.userById(e.studentId) : null;
    return '<li><span class="tl-dot ' + e.action + '" aria-hidden="true">' + DOT[e.action] + '</span><div class="tl-title">' + (showClass && cls ? '<span class="chip mute">' + esc(cls.code) + '</span> ' : '') + (showClass && stu ? esc(stu.name) + ' · ' : '') + entryTitle(e) + ' <span class="chip ' + (e.action === 'recorded' ? 'good' : e.action === 'changed' ? 'warn' : e.action === 'corrected' ? 'info' : 'none') + '">' + ACT[e.action] + '</span></div>' +
      '<div class="tl-meta">' + (e.action === 'setup' ? 'Set by ' : e.action === 'corrected' ? 'Corrected by ' : e.action === 'changed' ? 'Changed by ' : 'Entered by ') + esc(e.byName) + ' · ' + esc(fmtDT(e.at)) + ' · entry #' + e.n + ' <span class="hash" title="Fingerprint: ' + esc(e.hash) + '">' + esc(e.hash.slice(0, 10)) + '</span></div>' +
      (e.action !== 'setup' && e.reason ? '<div class="tl-reason">Reason: ' + esc(e.reason) + '</div>' : '') + '</li>';
  }

  /** The server recomputes the whole hash chain on every load; here we only narrow it to one class. */
  function integrity(classId) {
    var v = T.verify();
    var probs = v.problems.filter(function (p) {
      if (!classId || p.type === 'chain' || p.type === 'head' || p.type === 'order') return true;
      return p.classId === classId;
    });
    return { ok: probs.length === 0, checked: v.checked, head: v.head, problems: probs };
  }
  function integrityBanner(classId, withButton) {
    var v = integrity(classId);
    if (v.ok) {
      return '<div class="integrity ok">' + ic('shield', 22) + '<div><b>Audit log verified.</b> ' + v.checked + ' entries are chained together and every stored score matches its last logged value. No tampering detected.<div class="small" style="opacity:.85">Latest fingerprint <span class="hash">' + esc(v.head.slice(0, 16)) + '</span></div></div>' +
        (withButton ? '<button type="button" class="btn btn-ghost btn-sm" data-action="verify">Verify again</button>' : '') + '</div>';
    }
    return '<div class="integrity broken">' + ic('alert', 22) + '<div><b>Tampering detected.</b> The audit log and the stored grades no longer agree.<ul>' + v.problems.slice(0, 5).map(function (p) {
      var a = p.assessmentId ? T.assessmentById(p.assessmentId) : null, u = p.studentId ? T.userById(p.studentId) : null;
      return '<li>' + (a && u ? esc(u.name) + ' — ' + esc(a.title) + ': ' : (p.n ? 'Entry #' + p.n + ': ' : '')) + esc(p.msg) + '</li>';
    }).join('') + (v.problems.length > 5 ? '<li>…and ' + (v.problems.length - 5) + ' more</li>' : '') + '</ul></div>' +
      (withButton ? '<button type="button" class="btn btn-ghost btn-sm" data-action="verify">Verify again</button>' : '') + '</div>';
  }

  /* ---------- concerns ---------- */

  function concernCard(c, mode, showClass) {
    var cls = T.classById(c.classId), a = T.assessmentById(c.assessmentId), stu = T.userById(c.studentId);
    if (!cls || !a) return '';
    var cur = T.getScore(a.id, c.studentId);
    var statusChip = c.status === 'pending' ? '<span class="chip warn">Pending</span>' : c.status === 'approved' ? '<span class="chip good">Approved &amp; corrected</span>' : '<span class="chip bad">Score kept</span>';
    var h = '<div class="concern" data-concern-card="' + c.id + '"><div class="concern-head">' +
      (showClass ? '<a class="chip mute" href="#/class/' + cls.id + '/concerns" style="text-decoration:none">' + esc(cls.code) + '</a>' : '') +
      '<span class="who">' + esc(a.title) + '</span>' + (mode === 'teacher' ? '<span class="muted">· ' + esc(stu.name) + '</span>' : '') + '<span class="grow"></span>' + statusChip + '<span class="small muted">' + esc(ago(c.createdAt)) + '</span></div>' +
      '<div class="small muted" style="margin-bottom:.4rem">Score when filed: <b>' + fmt(c.scoreAtFiling) + '/' + fmt(a.max) + '</b>' + (cur !== c.scoreAtFiling ? ' · Current: <b>' + fmt(cur) + '/' + fmt(a.max) + '</b>' : '') + '</div>' +
      '<div class="concern-body">' + esc(c.reason) + '</div>';
    if (c.proof) {
      h += c.proof.type && c.proof.type.indexOf('image/') === 0
        ? '<img class="proof-img" alt="Proof: ' + esc(c.proof.name) + '" src="' + esc(c.proof.url) + '" data-action="view-proof" data-id="' + c.id + '"/>'
        : '<a class="proof-file" href="' + esc(c.proof.url) + '" download="' + esc(c.proof.name) + '">' + ic('file', 15) + ' ' + esc(c.proof.name) + '</a>';
    }
    if (c.decision) {
      h += '<div class="concern-decision ' + c.decision.outcome + '"><b>' + (c.decision.outcome === 'approved' ? 'Approved by ' : 'Reviewed by ') + esc(c.decision.byName) + '</b> · ' + esc(fmtDT(c.decision.at)) + '<br/>' +
        (c.decision.outcome === 'approved' ? 'Score corrected ' + fmt(c.decision.oldValue) + ' &rarr; <b>' + fmt(c.decision.newValue) + '/' + fmt(a.max) + '</b>. ' : 'Score stays at ' + fmt(c.decision.oldValue) + '/' + fmt(a.max) + '. ') + 'Reason: ' + esc(c.decision.reason) + '</div>';
    }
    if (mode === 'teacher' && c.status === 'pending') {
      var hist = T.logFor({ classId: cls.id, studentId: c.studentId, assessmentId: a.id });
      h += '<div class="mini-log"><b>Grade history for this score</b>' + hist.map(function (e) {
        return '<div>#' + e.n + ' · ' + esc(ACT[e.action]) + ' ' + (e.oldValue != null ? fmt(e.oldValue) + ' &rarr; ' : '') + fmt(e.newValue) + ' by ' + esc(e.byName) + ' · ' + esc(fmtDT(e.at)) + (e.reason ? ' · ' + esc(e.reason) : '') + '</div>';
      }).join('') + '</div>' +
        '<div class="decide" data-decide="' + c.id + '"><div class="radio-row"><label><input type="radio" name="out-' + c.id + '" value="approved"/> Approve &amp; correct</label><label><input type="radio" name="out-' + c.id + '" value="rejected"/> Keep score</label></div>' +
        '<div class="only-approve field"><label>Corrected score (max ' + fmt(a.max) + ')</label><input class="input" data-f="newValue" inputmode="decimal" placeholder="e.g. ' + fmt(Math.min(a.max, (cur || 0) + 5)) + '" style="max-width:160px"/></div>' +
        '<div class="only-any field"><label>Reason (saved in the audit log)</label><input class="input" data-f="reason" placeholder="Why is the score being changed or kept?" maxlength="200"/></div>' +
        '<div class="only-any"><button type="button" class="btn btn-primary" data-action="decide" data-id="' + c.id + '">Record decision</button><span class="form-msg err" role="alert" style="margin-left:.6rem"></span></div></div>';
    }
    return h + '</div>';
  }

  function openConcernModal(classId, assessmentId) {
    var enrolled = T.myClasses(user.id).enrolled;
    if (!enrolled.length) { toast('Join a class first to send a grade concern.', 'err'); return; }
    var cls = (classId && T.classById(classId)) || enrolled[0];
    state.proofPromise = null;
    var h = '<h3>Report a grade concern</h3><p class="sub">Your instructor is notified and must respond with a recorded decision.</p>' +
      '<form data-form="concern"><div class="field"' + (classId ? ' hidden' : '') + '><label for="cn-class">Class</label><select class="input" id="cn-class">' + enrolled.map(function (c) { return '<option value="' + c.id + '"' + (c.id === cls.id ? ' selected' : '') + '>' + esc(c.code) + ' — ' + esc(c.title) + '</option>'; }).join('') + '</select></div>' +
      '<div class="field"><label for="cn-item">Which score?</label><select class="input" id="cn-item"></select></div>' +
      '<div class="field"><label for="cn-reason">What looks wrong?</label><textarea class="input" id="cn-reason" placeholder="Explain what you expected and why." maxlength="600"></textarea></div>' +
      '<div class="field"><label for="cn-proof">Proof (optional — photo, screenshot or PDF)</label><input class="input" type="file" id="cn-proof" accept="image/*,.pdf"/><div class="small muted" id="cn-proof-note"></div></div>' +
      '<div class="form-msg err" role="alert"></div><div class="modal-actions"><button type="button" class="btn btn-ghost" data-action="close-modal">Cancel</button><button type="submit" class="btn btn-primary">Send concern</button></div></form>';
    openModal(h);
    function fillItems(cid, pick) {
      var c = T.classById(cid);
      var rows = T.assessmentsOf(cid).filter(function (a) { return T.getScore(a.id, user.id) != null; });
      $('#cn-item').innerHTML = rows.length ? rows.map(function (a) { return '<option value="' + a.id + '"' + (a.id === pick ? ' selected' : '') + '>' + esc(a.title) + ' — ' + fmt(T.getScore(a.id, user.id)) + '/' + fmt(a.max) + '</option>'; }).join('') : '<option value="">No graded items in ' + esc(c.code) + ' yet</option>';
    }
    fillItems(cls.id, assessmentId);
    $('#cn-class').addEventListener('change', function (e) { fillItems(e.target.value); });
    $('#cn-proof').addEventListener('change', function (e) {
      var f = e.target.files[0]; var note = $('#cn-proof-note');
      state.proofPromise = null; note.textContent = '';
      if (!f) return;
      note.textContent = 'Reading file…';
      state.proofPromise = fileToProof(f).then(function (p) { note.textContent = 'Attached: ' + p.name; return p; }, function (err) { note.textContent = ''; $('.form-msg', modalEl).textContent = err.message; return null; });
    });
  }

  function fileToProof(f) {
    return new Promise(function (resolve, reject) {
      if (f.size > 8 * 1024 * 1024) return reject(new Error('That file is too large. Please use one under 8 MB.'));
      var rd = new FileReader();
      rd.onerror = function () { reject(new Error('Could not read that file.')); };
      rd.onload = function () {
        if (f.type.indexOf('image/') === 0) {
          var img = new Image();
          img.onload = function () {
            var max = 1100, s = Math.min(1, max / Math.max(img.width, img.height));
            var cv = document.createElement('canvas'); cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s);
            cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
            resolve({ name: f.name, type: 'image/jpeg', data: cv.toDataURL('image/jpeg', 0.8) });
          };
          img.onerror = function () { reject(new Error('That image could not be read.')); };
          img.src = rd.result;
        } else if (f.size > 1000000) reject(new Error('PDFs must be under 1 MB.'));
        else resolve({ name: f.name, type: f.type || 'application/octet-stream', data: rd.result });
      };
      rd.readAsDataURL(f);
    });
  }

  function viewConcerns() {
    var mc = T.myClasses(user.id);
    var mine = concernsAll().filter(function (c) { return c.studentId === user.id; }).sort(function (a, b) { return b.createdAt - a.createdAt; });
    var ids = {}; mc.teaching.forEach(function (c) { ids[c.id] = 1; });
    var inbox = concernsAll().filter(function (c) { return ids[c.classId]; }).sort(function (a, b) { return (a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1) || b.createdAt - a.createdAt; });
    var h = '<div class="toolbar"><div><div class="page-title">My Concerns</div><div class="page-sub" style="margin:0">Grade concerns you sent' + (mc.teaching.length ? ' and concerns waiting for your decision' : '') + '.</div></div><div class="grow"></div>' +
      (mc.enrolled.length ? '<button type="button" class="btn btn-primary" data-action="new-concern">' + ic('plus', 16) + ' New concern</button>' : '') + '</div>';
    if (mc.teaching.length) {
      h += '<div class="section-heading" style="margin-top:.4rem">Inbox <span class="chip ' + (pendingInbox().length ? 'warn' : 'none') + '">' + pendingInbox().length + ' pending</span></div>' +
        (inbox.length ? inbox.map(function (c) { return concernCard(c, 'teacher', true); }).join('') : '<div class="empty-state"><b>Inbox is empty</b>Students\' concerns about your classes will show up here.</div>');
    }
    if (mc.enrolled.length || mine.length) {
      h += '<div class="section-heading">Sent by me</div>' + (mine.length ? mine.map(function (c) { return concernCard(c, 'student', true); }).join('') : '<div class="empty-state"><b>No concerns sent</b>If a score looks wrong, open the class and press Report next to it.</div>');
    }
    if (!mc.teaching.length && !mc.enrolled.length) h += '<div class="empty-state"><b>No concerns yet</b>Join a class first.</div>';
    return h;
  }

  /* ---------- teacher tabs ---------- */

  function tOverview(cls) {
    var s = classStats(cls);
    var h = '<div class="stats-row">' +
      '<div class="stat-card"><div class="sv">' + cls.students.length + '</div><div class="sl">Students</div></div>' +
      '<div class="stat-card"><div class="sv">' + pctTxt(s.avg) + '</div><div class="sl">Class average</div></div>' +
      '<div class="stat-card"><div class="sv' + (s.below.length ? ' bad' : '') + '">' + s.below.length + '</div><div class="sl">Below passing (' + cls.passing + '%)</div></div>' +
      '<div class="stat-card"><div class="sv' + (s.missingTotal ? ' bad' : '') + '">' + s.missingTotal + '</div><div class="sl">Missing scores (overdue)</div></div>' +
      '<div class="stat-card"><div class="sv">' + s.pend.length + '</div><div class="sl">Pending concerns</div></div></div>';

    h += '<div class="grid-2-1"><div>';
    h += '<div class="panel"><div class="panel-title">' + ic('alert') + ' Needs your attention</div>';
    var rows = '';
    s.overdue.forEach(function (o) {
      rows += '<a class="list-row" href="#/class/' + cls.id + '/gradebook"><span class="chip bad">Overdue</span><div class="txt"><b>' + esc(o.a.title) + '</b> — ' + o.missing.length + ' student' + (o.missing.length > 1 ? 's have' : ' has') + ' no score yet<div class="small muted">' + esc(dueText(o.a)) + '</div></div><span class="btn btn-ghost btn-sm">Enter scores</span></a>';
    });
    if (s.pend.length) rows += '<a class="list-row" href="#/class/' + cls.id + '/concerns"><span class="chip warn">Concerns</span><div class="txt"><b>' + s.pend.length + ' grade concern' + (s.pend.length > 1 ? 's' : '') + '</b> waiting for a decision</div><span class="btn btn-ghost btn-sm">Review</span></a>';
    s.upcoming.slice(0, 3).forEach(function (a) { rows += '<a class="list-row" href="#/class/' + cls.id + '/gradebook"><span class="chip info">Upcoming</span><div class="txt"><b>' + esc(a.title) + '</b><div class="small muted">' + esc(dueText(a)) + '</div></div></a>'; });
    h += (rows || '<div class="callout good">' + ic('check') + '<div>All caught up. No overdue scores or pending concerns.</div></div>') + '</div>';

    h += '<div class="panel"><div class="panel-title">Students to watch</div>';
    var watch = s.rows.filter(function (r) { return r.st.level === 'bad' || r.st.level === 'warn'; }).sort(function (a, b) { return a.st.grade - b.st.grade; });
    h += watch.length ? '<div class="table-wrap"><table class="t"><thead><tr><th>Student</th><th class="num">Standing</th><th>Status</th><th>Weakest part</th></tr></thead><tbody>' + watch.map(function (r) {
      return '<tr><td><b>' + esc(r.u.name) + '</b></td><td class="num">' + pctTxt(r.st.grade) + '</td><td>' + chip(r.st.level) + '</td><td>' + (r.st.weak[0] ? esc(r.st.weak[0].name) + ' (' + fmt(r.st.weak[0].pct) + '%)' : '—') + '</td></tr>';
    }).join('') + '</tbody></table></div>' : '<p class="muted small">Everyone with grades is on track.</p>';
    h += '</div></div><div>';

    h += '<div class="panel"><div class="panel-title">Class code</div><div class="code-box"><span class="code mono">' + esc(cls.joinCode) + '</span><button type="button" class="btn btn-ghost btn-sm" data-action="copy-code" data-code="' + esc(cls.joinCode) + '">' + ic('copy', 14) + ' Copy</button></div><p class="small muted" style="margin-top:.5rem">Students join from <b>My Classes &rarr; +</b> using this code.</p></div>';
    h += '<div class="panel"><div class="panel-title">Component averages</div>' + s.compAvg.map(function (x) {
      return '<div style="margin-bottom:.7rem"><div class="small" style="display:flex;justify-content:space-between"><b>' + esc(x.c.name) + '</b><span class="muted">' + fmt(x.c.weight) + '% · ' + pctTxt(x.avg) + '</span></div><div class="bar ' + barClass(x.avg, cls.passing) + '"><span style="width:' + (x.avg == null ? 0 : Math.min(100, x.avg)) + '%"></span><i class="mark" style="left:' + cls.passing + '%"></i></div></div>';
    }).join('') + '</div></div></div>';
    return h;
  }

  function stdPreview(cls, sid) {
    var overlay = {}, pend = state.pending[cls.id] || {};
    Object.keys(pend).forEach(function (k) { overlay[k] = pend[k].value; });
    var s = T.standing(cls, sid, overlay);
    return s.grade == null ? '<span class="muted">—</span>' : '<span class="chip ' + s.level + '">' + fmt(s.grade) + '%</span>';
  }

  function tGradebook(cls) {
    var items = T.assessmentsOf(cls.id);
    var pend = state.pending[cls.id] = state.pending[cls.id] || {};
    var tb = '<div class="toolbar"><button type="button" class="btn btn-ghost" data-action="add-item" data-class="' + cls.id + '">' + ic('plus', 16) + ' Add graded item</button>' +
      '<button type="button" class="btn btn-ghost" data-action="bulk" data-class="' + cls.id + '">' + ic('upload', 16) + ' Bulk upload</button><div class="grow"></div>' +
      '<span class="small muted" id="gb-count"></span><button type="button" class="btn btn-ghost" id="gb-discard" data-action="gb-discard">Discard</button><button type="button" class="btn btn-primary" id="gb-confirm" data-action="gb-confirm">Confirm changes</button></div>';
    if (!cls.students.length) return tb + '<div class="empty-state"><b>No students yet</b>Share the class code <b class="mono" style="display:inline;letter-spacing:.14em">' + esc(cls.joinCode) + '</b> so students can join.</div>';
    if (!items.length) return tb + '<div class="empty-state"><b>No graded items yet</b>Add a quiz, project or exam to start recording scores.<br/><button type="button" class="btn btn-primary" data-action="add-item" data-class="' + cls.id + '">Add graded item</button></div>';

    var students = cls.students.map(T.userById).sort(byName);
    var head1 = '<tr><th class="sticky-col" rowspan="2">Student</th>', head2 = '<tr>';
    cls.components.forEach(function (c) {
      var its = items.filter(function (a) { return a.componentId === c.id; });
      if (!its.length) return;
      head1 += '<th class="comp-th" colspan="' + its.length + '">' + esc(c.name) + ' · ' + fmt(c.weight) + '%</th>';
      its.forEach(function (a) {
        var overdue = a.due && a.due < Date.now() && cls.students.some(function (sid) { return T.getScore(a.id, sid) == null; });
        head2 += '<th class="item-th" title="' + esc(a.title) + '">' + esc(a.title) + '<small>/ ' + fmt(a.max) + '</small>' + (a.due ? '<small class="' + (overdue ? 'late' : '') + '">' + (overdue ? 'overdue · ' : 'due ') + esc(fmtD(a.due)) + '</small>' : '') + '</th>';
      });
    });
    head1 += '<th class="std-col" rowspan="2">Standing</th></tr>'; head2 += '</tr>';
    var ordered = [];
    cls.components.forEach(function (c) { items.forEach(function (a) { if (a.componentId === c.id) ordered.push(a); }); });
    var body = students.map(function (s) {
      return '<tr><td class="sticky-col"><div class="student-cell"><b>' + esc(s.name) + '</b><small>' + esc(s.idNumber) + '</small></div></td>' + ordered.map(function (a) {
        var key = T.scoreKey(a.id, s.id), orig = T.getScore(a.id, s.id), p = pend[key], val = p ? p.value : orig;
        var late = a.due && a.due < Date.now() && val == null;
        return '<td class="cell' + (late ? ' missing' : '') + '"><input class="cell-in' + (p ? ' dirty' : '') + '" inputmode="decimal" autocomplete="off" value="' + (val == null ? '' : val) + '" placeholder="–" data-a="' + a.id + '" data-s="' + s.id + '" data-max="' + a.max + '" data-orig="' + (orig == null ? '' : orig) + '" aria-label="' + esc(s.name + ' — ' + a.title + ' (max ' + a.max + ')') + '"/></td>';
      }).join('') + '<td class="std-col" data-std="' + s.id + '">' + stdPreview(cls, s.id) + '</td></tr>';
    }).join('');
    return tb + '<div class="gb-wrap"><table class="gb"><thead>' + head1 + head2 + '</thead><tbody>' + body + '</tbody></table></div>' +
      '<div class="legend"><span><i style="background:var(--warn-bg);border:1px solid var(--warn)"></i>Unsaved change</span><span><i style="background:repeating-linear-gradient(45deg,var(--bad-bg),var(--bad-bg) 3px,transparent 3px,transparent 6px)"></i>Overdue and not scored</span><span>Standing updates live as you type. Nothing is saved until you press Confirm; every saved grade is written to the audit log and the student is notified.</span></div>';
  }

  function updateGbToolbar(cls) {
    var n = Object.keys(state.pending[cls.id] || {}).length;
    var c = $('#gb-count'); if (!c) return;
    c.textContent = n ? n + ' unsaved change' + (n > 1 ? 's' : '') : '';
    $('#gb-confirm').disabled = !n; $('#gb-discard').disabled = !n;
  }

  function onCell(inp) {
    var cls = T.classById(state.currentClass); if (!cls) return;
    var pend = state.pending[cls.id] = state.pending[cls.id] || {};
    var key = T.scoreKey(inp.dataset.a, inp.dataset.s);
    var raw = inp.value.trim().replace(',', '.');
    var orig = inp.dataset.orig === '' ? null : Number(inp.dataset.orig), max = Number(inp.dataset.max);
    inp.classList.remove('invalid', 'dirty');
    if (raw === '') delete pend[key];
    else {
      var v = Number(raw);
      if (isNaN(v) || v < 0 || v > max) { inp.classList.add('invalid'); delete pend[key]; }
      else {
        v = Math.round(v * 10) / 10;
        if (v === orig) delete pend[key]; else { pend[key] = { assessmentId: inp.dataset.a, studentId: inp.dataset.s, value: v }; inp.classList.add('dirty'); }
      }
    }
    var cell = $('[data-std="' + inp.dataset.s + '"]'); if (cell) cell.innerHTML = stdPreview(cls, inp.dataset.s);
    updateGbToolbar(cls);
  }

  function parseCSV(text) {
    var rows = [], row = [], cur = '', q = false, i, ch;
    text = String(text).replace(/\r\n?/g, '\n');
    for (i = 0; i < text.length; i++) {
      ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
      else if (ch === '"') q = true;
      else if (ch === ',' || ch === '\t') { row.push(cur); cur = ''; }
      else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
      else cur += ch;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows.filter(function (r) { return r.some(function (c) { return c.trim() !== ''; }); });
  }
  function csvEscape(v) { v = String(v == null ? '' : v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  function download(name, text) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }

  function stageCSV(cls, text) {
    var rows = parseCSV(text);
    if (rows.length < 2) throw Object.assign(new Error('Nothing to import. Include a header row and at least one student row.'), { userFacing: true });
    var norm = function (s) { return String(s).trim().toLowerCase().replace(/\s+/g, ' '); };
    var head = rows[0].map(norm);
    var idCol = head.findIndex(function (h) { return /^(student ?id|id|id number|email|ctu email)$/.test(h); });
    if (idCol < 0) throw Object.assign(new Error('The first row needs a "Student ID" (or Email) column.'), { userFacing: true });
    var items = T.assessmentsOf(cls.id), colMap = {}, unknown = [];
    head.forEach(function (h, i) {
      if (i === idCol || h === 'name' || h === 'student' || h === 'student name' || h === '') return;
      var a = items.filter(function (x) { return norm(x.title) === h; })[0];
      if (a) colMap[i] = a; else unknown.push(rows[0][i].trim());
    });
    if (!Object.keys(colMap).length) throw Object.assign(new Error('No column matches a graded item in this class. Download the spreadsheet to get the exact headers.'), { userFacing: true });
    var pend = state.pending[cls.id] = state.pending[cls.id] || {};
    var staged = 0, badRows = 0, badVals = 0;
    rows.slice(1).forEach(function (r) {
      var key = norm(r[idCol] || '');
      var stu = cls.students.map(T.userById).filter(function (u) { return norm(u.idNumber) === key || u.email === key; })[0];
      if (!stu) { badRows++; return; }
      Object.keys(colMap).forEach(function (ci) {
        var raw = String(r[ci] == null ? '' : r[ci]).trim().replace(',', '.');
        if (raw === '') return;
        var a = colMap[ci], v = Number(raw);
        if (isNaN(v) || v < 0 || v > a.max) { badVals++; return; }
        v = Math.round(v * 10) / 10;
        var k = T.scoreKey(a.id, stu.id);
        if (v === T.getScore(a.id, stu.id)) { delete pend[k]; return; }
        pend[k] = { assessmentId: a.id, studentId: stu.id, value: v }; staged++;
      });
    });
    return { staged: staged, badRows: badRows, badVals: badVals, unknown: unknown };
  }

  function tConcerns(cls) {
    var list = concernsAll().filter(function (c) { return c.classId === cls.id; }).sort(function (a, b) { return (a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1) || b.createdAt - a.createdAt; });
    return '<div class="toolbar"><div><b>Concern inbox</b><div class="small muted">Compare the student\'s proof with the grade history, then correct the score or keep it. Either way the decision is recorded.</div></div></div>' +
      (list.length ? list.map(function (c) { return concernCard(c, 'teacher', false); }).join('') : '<div class="empty-state"><b>No concerns</b>When a student questions a score, it appears here with their reason and proof.</div>');
  }

  function tAudit(cls) {
    var f = state.audit;
    var list = T.logFor({ classId: cls.id }).filter(function (e) { return (!f.student || e.studentId === f.student) && (!f.action || e.action === f.action); });
    var studs = cls.students.map(T.userById).sort(byName);
    return integrityBanner(cls.id, true) +
      '<div class="toolbar"><select class="input" style="max-width:220px" data-filter="student" aria-label="Filter by student"><option value="">All students</option>' + studs.map(function (u) { return '<option value="' + u.id + '"' + (f.student === u.id ? ' selected' : '') + '>' + esc(u.name) + '</option>'; }).join('') + '</select>' +
      '<select class="input" style="max-width:180px" data-filter="action" aria-label="Filter by action"><option value="">All actions</option>' + ['recorded', 'changed', 'corrected', 'setup'].map(function (a) { return '<option value="' + a + '"' + (f.action === a ? ' selected' : '') + '>' + ACT[a] + '</option>'; }).join('') + '</select><div class="grow"></div>' +
      '<button type="button" class="btn btn-ghost" data-action="export-audit" data-class="' + cls.id + '">' + ic('download', 16) + ' Export CSV</button></div>' +
      (list.length ? '<div class="table-wrap"><table class="t"><thead><tr><th>#</th><th>When</th><th>Student</th><th>Item / change</th><th>Action</th><th>By</th><th>Reason</th><th>Fingerprint</th></tr></thead><tbody>' + list.map(function (e) {
        var u = e.studentId ? T.userById(e.studentId) : null;
        return '<tr><td>' + e.n + '</td><td class="nowrap">' + esc(fmtDT(e.at)) + '</td><td>' + (u ? esc(u.name) : '<span class="muted">Class</span>') + '</td><td>' + entryTitle(e) + '</td><td><span class="chip ' + (e.action === 'recorded' ? 'good' : e.action === 'changed' ? 'warn' : e.action === 'corrected' ? 'info' : 'none') + '">' + ACT[e.action] + '</span></td><td>' + esc(e.byName) + '</td><td>' + (e.action === 'setup' ? '' : esc(e.reason)) + '</td><td><span class="hash" title="' + esc(e.hash) + '">' + esc(e.hash.slice(0, 10)) + '</span></td></tr>';
      }).join('') + '</tbody></table></div>' : '<div class="empty-state"><b>No entries match</b>Try clearing the filters.</div>') +
      '<p class="small muted" style="margin-top:.7rem">Each entry stores a fingerprint (SHA-256) of its contents plus the previous entry\'s fingerprint. Editing or deleting any entry breaks the chain, and a score changed outside the log no longer matches its last entry. Entry numbers run across all classes, so gaps here are normal.</p>';
  }

  function tSetup(cls) {
    var d = state.setupDraft[cls.id] = state.setupDraft[cls.id] || { passing: cls.passing, comps: cls.components.map(function (c) { return { id: c.id, name: c.name, weight: c.weight }; }) };
    var items = T.assessmentsOf(cls.id), scores = T.db().scores;
    var used = {}; items.forEach(function (a) { used[a.componentId] = 1; });
    var total = d.comps.reduce(function (t, c) { return t + (Number(c.weight) || 0); }, 0);
    return '<div class="grid-2"><div class="panel"><div class="panel-title">Grading components</div><p class="small muted" style="margin-bottom:.8rem">Students see these weights and the exact formula on their Standing tab. Changes are written to the audit log and students are notified.</p>' +
      d.comps.map(function (c, i) {
        return '<div class="setup-row"><input class="input" data-setup="name" data-i="' + i + '" value="' + esc(c.name) + '" aria-label="Component name" maxlength="30"/><div style="position:relative"><input class="input" type="number" min="0" max="100" step="any" data-setup="weight" data-i="' + i + '" value="' + esc(c.weight) + '" aria-label="Weight percent"/></div>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-action="setup-del" data-i="' + i + '" ' + (c.id && used[c.id] ? 'disabled title="Has graded items"' : '') + ' aria-label="Remove component">&times;</button></div>';
      }).join('') +
      '<div class="sum-line ' + (Math.round(total * 10) / 10 === 100 ? 'ok' : 'bad') + '" id="setup-sum">Total: ' + fmt(total) + '% ' + (Math.round(total * 10) / 10 === 100 ? '✓' : '(must equal 100%)') + '</div>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-action="setup-add">' + ic('plus', 14) + ' Add component</button>' +
      '<div class="field" style="margin-top:1rem"><label for="setup-pass">Passing mark (%)</label><input class="input" id="setup-pass" data-setup="passing" type="number" min="1" max="100" value="' + esc(d.passing) + '" style="max-width:130px"/></div>' +
      '<div class="modal-actions" style="justify-content:flex-start"><button type="button" class="btn btn-primary" data-action="setup-save">Save grading setup</button><button type="button" class="btn btn-ghost" data-action="setup-reset">Reset</button></div></div>' +
      '<div class="panel"><div class="panel-title"><span class="grow">Graded items</span><button type="button" class="btn btn-ghost btn-sm" data-action="add-item" data-class="' + cls.id + '">' + ic('plus', 14) + ' Add</button></div>' +
      (items.length ? '<div class="table-wrap"><table class="t"><thead><tr><th>Item</th><th>Component</th><th class="num">Max</th><th></th></tr></thead><tbody>' + items.map(function (a) {
        var comp = cls.components.filter(function (c) { return c.id === a.componentId; })[0];
        var has = Object.keys(scores).some(function (k) { return k.indexOf(a.id + '|') === 0; });
        return '<tr><td><b>' + esc(a.title) + '</b><div class="small muted">' + esc(dueText(a)) + '</div></td><td>' + esc(comp ? comp.name : '') + '</td><td class="num">' + fmt(a.max) + '</td><td class="num">' + (has ? '<span class="chip none" title="Items with recorded scores cannot be removed">Locked</span>' : '<button type="button" class="btn btn-ghost btn-sm" data-action="del-item" data-class="' + cls.id + '" data-a="' + a.id + '">Remove</button>') + '</td></tr>';
      }).join('') + '</tbody></table></div>' : '<p class="muted small">No items yet.</p>') +
      '<p class="small muted" style="margin-top:.6rem">Items that already have scores are locked: grades are never silently deleted.</p></div></div>';
  }

  function tPeople(cls) {
    var s = classStats(cls);
    return '<div class="panel" style="margin-bottom:1rem"><div class="code-box"><span class="small muted" style="font-weight:700">CLASS CODE</span><span class="code mono">' + esc(cls.joinCode) + '</span><button type="button" class="btn btn-ghost btn-sm" data-action="copy-code" data-code="' + esc(cls.joinCode) + '">' + ic('copy', 14) + ' Copy</button></div></div>' +
      (s.rows.length ? '<div class="table-wrap"><table class="t"><thead><tr><th>Student</th><th>ID number</th><th>Email</th><th class="num">Standing</th><th>Status</th></tr></thead><tbody>' + s.rows.map(function (r) {
        return '<tr><td><span class="avatar" style="width:26px;height:26px;font-size:.66rem;margin-right:.5rem">' + esc(initials(r.u.name)) + '</span><b>' + esc(r.u.name) + '</b></td><td>' + esc(r.u.idNumber) + '</td><td>' + esc(r.u.email) + '</td><td class="num">' + pctTxt(r.st.grade) + '</td><td>' + chip(r.st.level) + '</td></tr>';
      }).join('') + '</tbody></table></div>' : '<div class="empty-state"><b>No students yet</b>Share the class code above.</div>');
  }

  /* ───────────────────────────── notifications / settings ───────────────────────────── */

  function viewNotifications() {
    var list = T.notifsFor(user.id), unread = list.filter(function (n) { return !n.read; }).length;
    return '<div class="toolbar"><div><div class="page-title">Notifications</div><div class="page-sub" style="margin:0">New and changed grades, concerns, and reminders.</div></div><div class="grow"></div>' +
      '<button type="button" class="btn btn-ghost" data-action="read-all"' + (unread ? '' : ' disabled') + '>Mark all as read</button></div>' +
      (list.length ? list.map(function (n) {
        return '<button type="button" class="list-row' + (n.read ? '' : ' unread') + '" data-action="open-notif" data-id="' + n.id + '" data-link="' + esc(n.link) + '"><div class="txt">' + esc(n.text) + '</div><span class="when">' + esc(ago(n.at)) + '</span></button>';
      }).join('') : '<div class="empty-state"><b>You are all caught up</b>Notifications appear here when grades are posted or changed.</div>');
  }

  function viewSettings() {
    var dark = getTheme() === 'dark';
    var demo = !!T.config().demo;
    var teaches = T.myClasses(user.id).teaching.length;
    return '<div class="page-title">Settings</div><div class="page-sub">Your profile, appearance and security.</div><div class="grid-2">' +
      '<div><div class="panel"><div class="panel-title">Profile</div><form data-form="profile"><div class="field"><label for="pf-name">Full name</label><input class="input" id="pf-name" value="' + esc(user.name) + '"/></div>' +
      '<dl class="kv" style="margin-bottom:1rem"><dt>ID number</dt><dd>' + esc(user.idNumber) + '</dd><dt>Email</dt><dd>' + esc(user.email) + '</dd></dl><button class="btn btn-primary" type="submit">Save profile</button><div class="form-msg err" role="alert"></div></form></div>' +
      '<div class="panel"><div class="panel-title">Appearance</div><label class="switch"><input type="checkbox" id="dark-sw" data-action="toggle-theme-sw"' + (dark ? ' checked' : '') + '/><span class="sw"></span>Dark mode</label></div>' +
      '<div class="panel"><div class="panel-title">Change password</div><form data-form="password"><div class="field"><label for="pw-old">Current password</label><input class="input" type="password" id="pw-old" autocomplete="current-password"/></div>' +
      '<div class="field-row"><div class="field"><label for="pw-new">New password</label><input class="input" type="password" id="pw-new" autocomplete="new-password"/></div><div class="field"><label for="pw-new2">Confirm</label><input class="input" type="password" id="pw-new2" autocomplete="new-password"/></div></div>' +
      '<button class="btn btn-primary" type="submit">Update password</button><div class="form-msg err" role="alert"></div></form></div></div>' +
      '<div><div class="panel"><div class="panel-title">' + ic('shield') + ' Audit log' + (demo ? ' &amp; demo tools' : '') + '</div><p class="small muted" style="margin-bottom:.8rem">TRACE chains every grade entry together, and the server re-checks the whole chain every time you open the app.' + (demo ? ' Try breaking it: silently change a score behind the log\'s back, then verify.' : '') + '</p>' +
      '<div style="display:flex;gap:.5rem;flex-wrap:wrap"><button type="button" class="btn btn-ghost" data-action="verify-modal">Verify audit log</button>' +
      (demo ? '<button type="button" class="btn btn-ghost" data-action="tamper"' + (teaches ? '' : ' disabled title="Create or teach a class with scores first"') + '>Simulate tampering</button>' : '') + '</div></div>' +
      (demo ? '<div class="panel"><div class="panel-title">Demo data</div><p class="small muted" style="margin-bottom:.8rem">This server is in demo mode. Reset wipes <b>every</b> account, class and grade on it and restores the sample data.</p><button type="button" class="btn btn-danger" data-action="reset-demo">Reset demo data</button></div>' : '') +
      '<div class="panel"><div class="panel-title">About TRACE</div><p class="small muted"><b>T</b>ransparent <b>R</b>ecording and <b>A</b>cademic <b>C</b>redential <b>E</b>ngine. A grade management system where students always see their standing and instructors can prove every grade is fair and traceable.</p></div></div></div>';
  }

  /* ───────────────────────────── actions ───────────────────────────── */

  function showFormErr(root, msg) { var m = $('.form-msg', root); if (m) m.textContent = msg; else toast(msg, 'err'); }
  function userMsg(e) { if (e && e.userFacing) return e.message; console.error(e); return 'Something went wrong. Please try again.'; }

  var actions = {
    'toggle-sidebar': function () { document.body.classList.toggle('sidebar-open'); },
    'toggle-theme': function () { setTheme(getTheme() === 'dark' ? 'light' : 'dark'); render(); },
    'toggle-theme-sw': function (el) { setTheme(el.checked ? 'dark' : 'light'); render(); },
    'close-modal': function () { closeModal(); },
    'logout': function () {
      openModal('<h3>Log out?</h3><p class="sub">Are you sure you want to log out of TRACE?</p><div class="modal-actions"><button type="button" class="btn btn-primary" data-action="logout-yes">Yes</button><button type="button" class="btn btn-ghost" data-action="close-modal">No</button></div>', 'small');
    },
    'logout-yes': function () { return T.logout().then(function () { location.replace('login.html'); }); },
    'toggle-add': function (el) {
      var p = $('#add-panel'); var open = p.classList.toggle('open'); el.setAttribute('aria-expanded', open);
      if (open) setTimeout(function () { var i = $('#join-code'); if (i) i.focus(); }, 20);
    },
    'add-seg': function (el) {
      $$('[data-action="add-seg"]').forEach(function (b) { b.classList.toggle('on', b === el); });
      $('#seg-join').hidden = el.dataset.seg !== 'join'; $('#seg-create').hidden = el.dataset.seg !== 'create';
    },
    'copy-code': function (el) {
      var code = el.dataset.code;
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(code).then(function () { toast('Class code ' + code + ' copied.', 'ok'); }, function () { toast('Class code: ' + code); });
      else toast('Class code: ' + code);
    },
    'leave-class': function (el) {
      var cls = T.classById(el.dataset.class);
      openModal('<h3>Leave ' + esc(cls.code) + '?</h3><p class="sub">You will lose access to your grades here. Your past entries stay in the audit log. You can rejoin with the class code.</p><div class="modal-actions"><button type="button" class="btn btn-ghost" data-action="close-modal">Cancel</button><button type="button" class="btn btn-danger" data-action="leave-yes" data-class="' + cls.id + '">Leave class</button></div>', 'small');
    },
    'leave-yes': function (el) {
      return T.leaveClass(el.dataset.class).then(function () { closeModal(); toast('You left the class.'); go('#/classes'); });
    },
    'item-history': function (el) {
      var a = T.assessmentById(el.dataset.a), cls = T.classById(a.classId);
      var list = T.logFor({ classId: cls.id, studentId: user.id, assessmentId: a.id });
      openModal('<h3>' + esc(a.title) + ' · history</h3><p class="sub">' + esc(cls.code) + ' — every time this score was recorded or changed.</p><ul class="timeline">' + list.map(function (e) { return timelineItem(e, false); }).join('') + '</ul><div class="modal-actions"><button type="button" class="btn btn-primary" data-action="new-concern" data-class="' + cls.id + '" data-assessment="' + a.id + '">Something looks wrong</button><button type="button" class="btn btn-ghost" data-action="close-modal">Close</button></div>');
    },
    'new-concern': function (el) { openConcernModal(el.dataset.class, el.dataset.assessment); },
    'view-proof': function (el) {
      var c = T.concernById(el.dataset.id);
      openModal('<h3>Proof</h3><p class="sub">' + esc(c.proof.name) + '</p><img alt="Proof" style="width:100%;border-radius:10px;border:1px solid var(--border)" src="' + esc(c.proof.url) + '"/>', 'wide');
    },
    'decide': function (el) {
      var box = el.closest('[data-decide]'), id = box.dataset.decide;
      var out = ($('input[name="out-' + id + '"]:checked', box) || {}).value;
      var m = $('.form-msg', box);
      m.textContent = '';
      if (!out) { m.textContent = 'Choose approve or keep score.'; return; }
      el.disabled = true;
      return T.decideConcern(id, { outcome: out, reason: $('[data-f=reason]', box).value, newValue: $('[data-f=newValue]', box).value }).then(function () {
        toast(out === 'approved' ? 'Grade corrected and logged. The student was notified.' : 'Decision recorded. The student was notified.', 'ok');
        render();
      }, function (e) { el.disabled = false; m.textContent = userMsg(e); });
    },
    'add-item': function (el) {
      var cls = T.classById(el.dataset.class);
      openModal('<h3>Add graded item</h3><p class="sub">Appears as a new column in the gradebook for ' + esc(cls.code) + '.</p><form data-form="add-item" data-class="' + cls.id + '">' +
        '<div class="field"><label for="ai-comp">Component</label><select class="input" id="ai-comp">' + cls.components.map(function (c) { return '<option value="' + c.id + '">' + esc(c.name) + ' (' + fmt(c.weight) + '%)</option>'; }).join('') + '</select></div>' +
        '<div class="field"><label for="ai-title">Title</label><input class="input" id="ai-title" placeholder="e.g. Quiz 4" maxlength="60"/></div>' +
        '<div class="field-row"><div class="field"><label for="ai-max">Maximum points</label><input class="input" id="ai-max" inputmode="decimal" placeholder="e.g. 50"/></div><div class="field"><label for="ai-due">Due date (optional)</label><input class="input" id="ai-due" type="date"/></div></div>' +
        '<div class="form-msg err" role="alert"></div><div class="modal-actions"><button type="button" class="btn btn-ghost" data-action="close-modal">Cancel</button><button type="submit" class="btn btn-primary">Add item</button></div></form>');
    },
    'del-item': function (el) { return T.removeAssessment(el.dataset.class, el.dataset.a).then(function () { toast('Item removed.'); render(); }); },
    'gb-discard': function () { state.pending[state.currentClass] = {}; render(); },
    'gb-confirm': function () {
      var cls = T.classById(state.currentClass), pend = state.pending[cls.id] || {}, keys = Object.keys(pend);
      if (!keys.length) return;
      var rows = keys.map(function (k) {
        var p = pend[k], a = T.assessmentById(p.assessmentId), s = T.userById(p.studentId), old = T.getScore(a.id, s.id);
        return { k: k, a: a, s: s, old: old, v: p.value };
      }).sort(function (x, y) { return byName(x.s, y.s) || x.a.title.localeCompare(y.a.title); });
      var changed = rows.filter(function (r) { return r.old != null; }).length;
      openModal('<h3>Confirm ' + rows.length + ' change' + (rows.length > 1 ? 's' : '') + '</h3><p class="sub">Each one is written to the permanent audit log (who, what, when, why) and the student is notified.</p>' +
        '<form data-form="gb-save"><div class="table-wrap" style="max-height:44vh;overflow:auto"><table class="t"><thead><tr><th>Student</th><th>Item</th><th class="num">Change</th>' + (changed ? '<th>Reason</th>' : '') + '</tr></thead><tbody>' +
        rows.map(function (r) {
          return '<tr><td>' + esc(r.s.name) + '</td><td>' + esc(r.a.title) + '</td><td class="num nowrap">' + (r.old == null ? '<span class="chip good">New</span> ' : fmt(r.old) + ' <span class="arrow">&rarr;</span> ') + '<b>' + fmt(r.v) + '</b>/' + fmt(r.a.max) + '</td>' +
            (changed ? '<td>' + (r.old != null ? '<input class="input" style="padding:.3rem .5rem;min-width:150px" data-reason-key="' + esc(r.k) + '" placeholder="Reason (optional if shared)"/>' : '<span class="muted small">Initial entry</span>') + '</td>' : '') + '</tr>';
        }).join('') + '</tbody></table></div>' +
        (changed ? '<div class="field" style="margin-top:.9rem"><label for="gb-shared">Reason for changing existing grades</label><input class="input" id="gb-shared" placeholder="e.g. Typo when encoding / re-checked paper" maxlength="200"/></div>' : '') +
        '<div class="form-msg err" role="alert"></div><div class="modal-actions"><button type="button" class="btn btn-ghost" data-action="close-modal">Back to gradebook</button><button type="submit" class="btn btn-primary">Confirm &amp; save</button></div></form>', 'wide');
    },
    'bulk': function (el) {
      var cls = T.classById(el.dataset.class);
      openModal('<h3>Bulk upload scores</h3><p class="sub">Paste or upload a CSV exported from Excel or Google Sheets. Scores are staged in the gradebook for you to review before you confirm.</p>' +
        '<form data-form="bulk" data-class="' + cls.id + '"><p class="small muted" style="margin-bottom:.6rem">Columns: <b>Student ID</b> (or Email) plus one column per graded item, named exactly like the item. <button type="button" class="btn-link" data-action="template" data-class="' + cls.id + '">Download spreadsheet</button></p>' +
        '<div class="field"><label for="bk-file">CSV file</label><input class="input" type="file" id="bk-file" accept=".csv,.txt,text/csv"/></div>' +
        '<div class="field"><label for="bk-text">…or paste rows</label><textarea class="input mono" id="bk-text" style="min-height:130px;font-size:.8rem" placeholder="Student ID,Quiz 1\n2023-00142,18\n2023-00143,15"></textarea></div>' +
        '<div class="form-msg err" role="alert"></div><div class="modal-actions"><button type="button" class="btn btn-ghost" data-action="close-modal">Cancel</button><button type="submit" class="btn btn-primary">Stage scores</button></div></form>');
      $('#bk-file').addEventListener('change', function (e) {
        var f = e.target.files[0]; if (!f) return;
        var rd = new FileReader(); rd.onload = function () { $('#bk-text').value = rd.result; }; rd.readAsText(f);
      });
    },
    'template': function (el) {
      var cls = T.classById(el.dataset.class), items = T.assessmentsOf(cls.id);
      var lines = [['Student ID', 'Name'].concat(items.map(function (a) { return a.title; })).map(csvEscape).join(',')];
      cls.students.map(T.userById).sort(byName).forEach(function (u) {
        lines.push([u.idNumber, u.name].concat(items.map(function (a) { var v = T.getScore(a.id, u.id); return v == null ? '' : v; })).map(csvEscape).join(','));
      });
      download(cls.code.replace(/\W+/g, '_') + '_gradebook.csv', lines.join('\n'));
    },
    'export-audit': function (el) {
      var cls = T.classById(el.dataset.class);
      var lines = [['#', 'When', 'Student', 'Item', 'Action', 'Old', 'New', 'By', 'Reason', 'Fingerprint'].join(',')];
      T.logFor({ classId: cls.id }).reverse().forEach(function (e) {
        var u = e.studentId ? T.userById(e.studentId) : null, a = e.assessmentId ? T.assessmentById(e.assessmentId) : null;
        lines.push([e.n, new Date(e.at).toISOString(), u ? u.name : '', a ? a.title : '', e.action, e.oldValue == null ? '' : e.oldValue, e.newValue == null ? '' : e.newValue, e.byName, e.reason, e.hash].map(csvEscape).join(','));
      });
      download(cls.code.replace(/\W+/g, '_') + '_audit_log.csv', lines.join('\n'));
    },
    'verify': function () {
      return T.refresh().then(function () {
        var v = integrity(state.currentClass);
        toast(v.ok ? 'Audit log verified: no tampering detected.' : 'Tampering detected. See the details above.', v.ok ? 'ok' : 'err');
        render();
      });
    },
    'verify-modal': function () {
      return T.refresh().then(function () {
        var v = integrity(null);
        openModal('<h3>Audit log check</h3><p class="sub">The server recomputed every fingerprint and compared stored scores with the log.</p>' + integrityBanner(null, false) + '<div class="modal-actions"><button type="button" class="btn btn-primary" data-action="close-modal">Close</button></div>');
        if (v.ok) toast('Verified ' + v.checked + ' entries.', 'ok');
      });
    },
    'tamper': function () {
      return T.simulateTamper().then(function (r) {
        toast('Changed "' + r.title + '" from ' + r.from + ' to ' + r.to + ' without logging it. Now verify the log.', 'err');
        return actions['verify-modal']();
      });
    },
    'reset-demo': function () {
      openModal('<h3>Reset demo data?</h3><p class="sub">This wipes every account, class and grade on this demo server and restores the sample data. You will be signed out.</p><div class="modal-actions"><button type="button" class="btn btn-ghost" data-action="close-modal">Cancel</button><button type="button" class="btn btn-danger" data-action="reset-yes">Reset</button></div>', 'small');
    },
    'reset-yes': function () { return T.resetDemo().then(function () { location.replace('login.html'); }); },
    'read-all': function () { return T.markRead().then(render); },
    'open-notif': function (el) {
      var l = el.dataset.link;
      return T.markRead(el.dataset.id).then(function () { if (l) go(l); else render(); });
    },
    'setup-add': function () { var d = state.setupDraft[state.currentClass]; d.comps.push({ id: '', name: 'New component', weight: 0 }); render(); },
    'setup-del': function (el) { var d = state.setupDraft[state.currentClass]; d.comps.splice(Number(el.dataset.i), 1); render(); },
    'setup-reset': function () { delete state.setupDraft[state.currentClass]; render(); },
    'setup-save': function () {
      var d = state.setupDraft[state.currentClass];
      var classId = state.currentClass;
      return T.updateSetup(classId, { components: d.comps, passing: d.passing }).then(function () {
        delete state.setupDraft[classId];
        toast('Grading setup saved and logged. Students were notified.', 'ok'); render();
      });
    }
  };

  var forms = {
    join: function (f) {
      return T.joinClass($('#join-code').value).then(function (cls) { toast('Joined ' + cls.code + '.', 'ok'); go('#/class/' + cls.id); }, function (e) { showFormErr(f, userMsg(e)); });
    },
    create: function (f) {
      return T.createClass({ code: $('#cc-code').value, title: $('#cc-title').value, section: $('#cc-section').value }).then(function (cls) {
        toast(cls.code + ' created. Class code: ' + cls.joinCode, 'ok'); go('#/class/' + cls.id + '/setup');
      }, function (e) { showFormErr(f, userMsg(e)); });
    },
    profile: function (f) {
      return T.updateProfile($('#pf-name').value).then(function () { user = T.currentUser(); toast('Profile saved.', 'ok'); render(); }, function (e) { showFormErr(f, userMsg(e)); });
    },
    password: function (f) {
      if ($('#pw-new').value !== $('#pw-new2').value) { showFormErr(f, 'New passwords do not match.'); return; }
      return T.changePassword($('#pw-old').value, $('#pw-new').value).then(function () {
        $('#pw-old').value = $('#pw-new').value = $('#pw-new2').value = ''; toast('Password updated.', 'ok');
      }, function (e) { showFormErr(f, userMsg(e)); });
    },
    concern: function (f) {
      var wait = state.proofPromise || Promise.resolve(null);
      return wait.then(function (proof) {
        var classId = $('#cn-class').value;
        return T.submitConcern({ classId: classId, assessmentId: $('#cn-item').value, reason: $('#cn-reason').value, proof: proof }).then(function () {
          var cls = T.classById(classId), t = T.userById(cls.teacherId);
          $('.modal', modalEl).innerHTML = '<div style="text-align:center;padding:.6rem 0"><div class="saved-burst">' + ic('check', 30) + '</div><h3 style="padding:0">Concern sent!</h3><p class="sub" style="margin:.3rem 0 1rem">' + esc(t.name) + ' was notified. You will get a notification with the decision, and any correction will appear in your grade history.</p><button type="button" class="btn btn-primary" data-action="close-modal">Done</button></div>';
          render();
        });
      }).then(null, function (e) { showFormErr(f, userMsg(e)); });
    },
    'add-item': function (f) {
      var due = $('#ai-due').value ? new Date($('#ai-due').value + 'T23:59:00').getTime() : null;
      return T.addAssessment(f.dataset.class, { componentId: $('#ai-comp').value, title: $('#ai-title').value, max: String($('#ai-max').value).replace(',', '.'), due: due }).then(function () {
        closeModal(); toast('Item added.', 'ok'); render();
      }, function (e) { showFormErr(f, userMsg(e)); });
    },
    bulk: function (f) {
      try {
        var cls = T.classById(f.dataset.class), r = stageCSV(cls, $('#bk-text').value);
        closeModal(); render();
        toast('Staged ' + r.staged + ' score' + (r.staged === 1 ? '' : 's') + ' for review.' + (r.badRows ? ' ' + r.badRows + ' row(s) skipped (unknown student).' : '') + (r.badVals ? ' ' + r.badVals + ' invalid value(s) skipped.' : '') + (r.unknown.length ? ' Ignored columns: ' + r.unknown.join(', ') + '.' : ''), r.staged ? 'ok' : 'err');
      } catch (e) { showFormErr(f, userMsg(e)); }
    },
    'gb-save': function (f) {
      var cls = T.classById(state.currentClass), pend = state.pending[cls.id] || {};
      var shared = ($('#gb-shared') || { value: '' }).value.trim();
      var changes = Object.keys(pend).map(function (k) {
        var p = pend[k], own = $('[data-reason-key="' + k + '"]', f);
        return { assessmentId: p.assessmentId, studentId: p.studentId, value: p.value, reason: (own && own.value.trim()) || shared };
      });
      var btn = $('button[type=submit]', f);
      if (btn) btn.disabled = true;
      return T.saveScores(cls.id, changes).then(function (res) {
        state.pending[cls.id] = {};
        $('.modal', modalEl).innerHTML = '<div style="text-align:center;padding:.6rem 0"><div class="saved-burst">' + ic('check', 30) + '</div><h3 style="padding:0">Records saved!</h3><p class="sub" style="margin:.3rem 0 1rem">' + res.saved + ' grade' + (res.saved === 1 ? '' : 's') + ' written to the audit log. Students were notified.</p><button type="button" class="btn btn-primary" data-action="close-modal">Done</button></div>';
        render();
      }, function (e) { if (btn) btn.disabled = false; showFormErr(f, userMsg(e)); });
    }
  };

  /* ───────────────────────────── events ───────────────────────────── */

  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-action]');
    if (!el) return;
    var fn = actions[el.dataset.action];
    if (!fn) return;
    if (el.tagName !== 'INPUT') e.preventDefault();
    try {
      var r = fn(el, e);
      if (r && typeof r.then === 'function') r.then(null, function (err) { toast(userMsg(err), 'err'); });
    } catch (err) { toast(userMsg(err), 'err'); }
  });
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t.dataset && t.dataset.action === 'toggle-theme-sw') { actions['toggle-theme-sw'](t); return; }
    if (t.dataset && t.dataset.filter) { state.audit[t.dataset.filter] = t.value; render(); return; }
    if (t.classList.contains('cell-in') && t.value.trim() === '' && t.dataset.orig !== '') { t.value = t.dataset.orig; onCell(t); }
  });
  document.addEventListener('input', function (e) {
    var t = e.target;
    if (t.classList.contains('cell-in')) { onCell(t); return; }
    if (t.dataset && t.dataset.setup) {
      var d = state.setupDraft[state.currentClass]; if (!d) return;
      if (t.dataset.setup === 'passing') d.passing = t.value;
      else d.comps[Number(t.dataset.i)][t.dataset.setup] = t.value;
      var total = d.comps.reduce(function (s, c) { return s + (Number(c.weight) || 0); }, 0), ok = Math.round(total * 10) / 10 === 100, sum = $('#setup-sum');
      if (sum) { sum.className = 'sum-line ' + (ok ? 'ok' : 'bad'); sum.textContent = 'Total: ' + fmt(total) + '% ' + (ok ? '✓' : '(must equal 100%)'); }
    }
  });
  document.addEventListener('submit', function (e) {
    var f = e.target.closest('form[data-form]'); if (!f) return;
    e.preventDefault();
    var m = $('.form-msg', f); if (m) m.textContent = '';
    var fn = forms[f.dataset.form]; if (!fn) return;
    var r = fn(f);
    if (r && typeof r.then === 'function') r.then(null, function (err) { showFormErr(f, userMsg(err)); });
  });

  /* ───────────────────────────── render ───────────────────────────── */

  var lastRouteKey = '';
  function render() {
    user = T.currentUser();
    if (!user) { location.replace('login.html'); return; }
    var r = parseRoute();
    var key = r.name + '/' + r.id + '/' + r.tab;
    var y = window.scrollY;
    document.body.classList.remove('sidebar-open');
    renderShell(r);
    var html;
    try {
      html = ({ dashboard: viewDashboard, classes: viewClasses, class: function () { return viewClass(r); }, concerns: viewConcerns, notifications: viewNotifications, settings: viewSettings }[r.name] || viewDashboard)();
    } catch (err) { console.error(err); html = '<div class="empty-state"><b>Something went wrong</b>' + esc(userMsg(err)) + '</div>'; }
    $('#view').innerHTML = html;
    var cls = r.name === 'class' ? T.classById(r.id) : null;
    if (cls) updateGbToolbar(cls);
    var titles = { dashboard: 'Dashboard', classes: 'My Classes', concerns: 'My Concerns', notifications: 'Notifications', settings: 'Settings' };
    document.title = 'TRACE — ' + (cls ? cls.code : titles[r.name] || 'Portal');
    if (key !== lastRouteKey) window.scrollTo(0, 0); else window.scrollTo(0, y);
    lastRouteKey = key;
  }
  window.addEventListener('hashchange', function () { if (ready) render(); });

  // Pick up new notifications and grades when the tab regains focus (never while typing or in a dialog).
  var lastSync = Date.now();
  function resync() {
    if (!ready || document.hidden || modalEl || Date.now() - lastSync < 20000) return;
    var ae = document.activeElement;
    if (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) return;
    lastSync = Date.now();
    T.refresh().then(render, function () { /* offline: keep what is on screen */ });
  }
  window.addEventListener('focus', resync);
  document.addEventListener('visibilitychange', resync);

  function showStartupError(e) {
    var shell = $('#shell');
    shell.innerHTML = '<div class="empty-state" style="margin:4rem auto;max-width:520px"><b>TRACE could not load</b>' + esc(e && e.userFacing ? e.message : 'Something went wrong. Please try again.') + '<br/><button type="button" class="btn btn-primary" onclick="location.reload()">Try again</button></div>';
  }

  T.init().then(function () {
    user = T.currentUser();
    if (!user) { location.replace('login.html'); return; }
    ready = true;
    if (!location.hash) location.hash = '#/dashboard'; else render();
  }, function (e) {
    if (e && e.status === 401) return;   // onSessionExpired already redirected
    showStartupError(e);
  });
})();
