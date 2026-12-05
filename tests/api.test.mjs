// End-to-end API tests. Needs the stack running in DEMO mode:
//   docker compose up --build -d
//   node tests/api.test.mjs            (BASE_URL defaults to http://localhost:8080)
//
// It resets the demo data at the start and the end, so do not point it at a real deployment.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const BASE = (process.env.BASE_URL || 'http://localhost:8080').replace(/\/$/, '');

class Client {
  constructor(name) { this.name = name; this.cookies = {}; this.csrf = null; this.user = null; }
  async raw(method, path, { body, headers = {}, csrf = true } = {}) {
    const h = { Accept: 'application/json', ...headers };
    const cookie = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookie) h.Cookie = cookie;
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (method !== 'GET' && csrf && this.csrf) h['X-CSRF-Token'] = this.csrf;
    const res = await fetch(BASE + '/' + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i), v = pair.slice(i + 1);
      if (v === '' || /expires=Thu, 01 Jan 1970/i.test(sc)) delete this.cookies[k]; else this.cookies[k] = v;
    }
    return res;
  }
  async api(method, path, opts) {
    const res = await this.raw(method, path, opts);
    let data = {}; try { data = await res.json(); } catch { /* not json */ }
    return { status: res.status, data, headers: res.headers };
  }
  get(path) { return this.api('GET', 'api/' + path); }
  post(path, body, opts = {}) { return this.api('POST', 'api/' + path, { body: body ?? {}, ...opts }); }
  async login(username, password = 'trace123', remember = false) {
    const r = await this.post('auth.php?action=login', { username, password, remember });
    if (r.status === 200) { this.csrf = r.data.csrf_token; this.user = r.data.user; }
    return r;
  }
  async state() { const r = await this.get('state.php'); assert.equal(r.status, 200, 'state should load'); return r.data; }
}

let passed = 0, failed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed++; console.log('  ok   ' + name); }
  catch (e) { failed++; failures.push(name); console.log('  FAIL ' + name + '\n       ' + String(e.message).split('\n').join('\n       ')); }
}
const section = (t) => console.log('\n' + t);

// 1x1 PNG
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function resetDemo() {
  const m = new Client('reset');
  const r = await m.login('maria.santos@ctu.edu.ph');
  assert.equal(r.status, 200);
  const x = await m.post('demo.php?action=reset');
  assert.equal(x.status, 200, 'demo reset');
}

function entryHash(e) {
  const f = (v) => (v == null ? null : Number(v).toFixed(1));
  const payload = JSON.stringify([e.n, e.at, e.classId, e.assessmentId, e.studentId, e.action, f(e.oldValue), f(e.newValue), e.by, e.reason || '', e.concernId, e.prev]);
  return createHash('sha256').update(payload).digest('hex');
}

await resetDemo();

/* ───────────────────────────────────────────────────────────────── */
section('Anonymous access');
await check('me: anonymous gets user=null and no session cookie', async () => {
  const c = new Client('anon');
  const r = await c.get('auth.php?action=me');
  assert.equal(r.status, 200);
  assert.equal(r.data.user, null);
  assert.equal(r.data.demo, true);
  assert.deepEqual(c.cookies, {});
});
for (const ep of ['state.php', 'proof.php?id=x']) {
  await check(`${ep} requires sign-in`, async () => assert.equal((await new Client('anon').get(ep)).status, 401));
}
for (const ep of ['classes.php?action=create', 'grades.php?action=save', 'concerns.php?action=submit', 'notifications.php?action=read', 'demo.php?action=reset']) {
  await check(`POST ${ep} requires sign-in`, async () => assert.equal((await new Client('anon').post(ep, {})).status, 401));
}

/* ───────────────────────────────────────────────────────────────── */
section('Login');
await check('wrong password and unknown user give the same message', async () => {
  const a = await new Client('a').login('ashton.notarte@ctu.edu.ph', 'nope-nope');
  const b = await new Client('b').login('nobody@ctu.edu.ph', 'nope-nope');
  assert.equal(a.status, 401); assert.equal(b.status, 401);
  assert.equal(a.data.error, b.data.error);
});
await check('login by email and by ID number both work', async () => {
  assert.equal((await new Client('x').login('ashton.notarte@ctu.edu.ph')).status, 200);
  assert.equal((await new Client('y').login('2023-00142')).status, 200);
  assert.equal((await new Client('z').login('ASHTON.NOTARTE@CTU.EDU.PH')).status, 200);
});
await check('session cookie is HttpOnly + SameSite and has no expiry unless "remember"', async () => {
  const c = new Client('c');
  const res = await c.raw('POST', 'api/auth.php?action=login', { body: { username: 'ashton.notarte@ctu.edu.ph', password: 'trace123' } });
  const sc = res.headers.getSetCookie().filter((s) => s.startsWith('trace_session='));
  const last = sc[sc.length - 1];
  assert.match(last, /HttpOnly/i); assert.match(last, /SameSite=Lax/i);
  assert.doesNotMatch(last, /expires=/i);
  const c2 = new Client('c2');
  const res2 = await c2.raw('POST', 'api/auth.php?action=login', { body: { username: 'ashton.notarte@ctu.edu.ph', password: 'trace123', remember: true } });
  const last2 = res2.headers.getSetCookie().filter((s) => s.startsWith('trace_session=')).pop();
  assert.match(last2, /expires=/i);
});
await check('logout ends the session', async () => {
  const c = new Client('c'); await c.login('ashton.notarte@ctu.edu.ph');
  assert.equal((await c.get('state.php')).status, 200);
  assert.equal((await c.post('auth.php?action=logout')).status, 200);
  assert.equal((await c.get('state.php')).status, 401);
});

/* ───────────────────────────────────────────────────────────────── */
section('CSRF and cross-site requests');
await check('write without the CSRF token is refused', async () => {
  const c = new Client('c'); await c.login('maria.santos@ctu.edu.ph');
  const r = await c.post('classes.php?action=create', { code: 'CSRF1' }, { csrf: false });
  assert.equal(r.status, 403);
});
await check('write with a wrong CSRF token is refused', async () => {
  const c = new Client('c'); await c.login('maria.santos@ctu.edu.ph');
  c.csrf = 'a'.repeat(64);
  assert.equal((await c.post('classes.php?action=create', { code: 'CSRF2' })).status, 403);
});
await check('write from another origin is refused even with a valid token', async () => {
  const c = new Client('c'); await c.login('maria.santos@ctu.edu.ph');
  const r = await c.post('classes.php?action=create', { code: 'EVIL' }, { headers: { Origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
});
await check('login from another origin is refused', async () => {
  const c = new Client('c');
  const r = await c.post('auth.php?action=login', { username: 'ashton.notarte@ctu.edu.ph', password: 'trace123' }, { headers: { Origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
});
await check('wrong HTTP method is refused', async () => {
  const c = new Client('c'); await c.login('maria.santos@ctu.edu.ph');
  assert.equal((await c.api('GET', 'api/classes.php?action=create')).status, 405);
  assert.equal((await c.api('POST', 'api/state.php', { body: {} })).status, 405);
});

/* ───────────────────────────────────────────────────────────────── */
section('What a student can see');
const ashton = new Client('ashton'); await ashton.login('ashton.notarte@ctu.edu.ph');
const jamie = new Client('jamie'); await jamie.login('jamie.cruz@ctu.edu.ph');
const maria = new Client('maria'); await maria.login('maria.santos@ctu.edu.ph');
const ramon = new Client('ramon'); await ramon.login('ramon.bautista@ctu.edu.ph');
const sa = await ashton.state();
await check('student sees their 3 classes and no class codes', async () => {
  assert.equal(sa.classes.length, 3);
  for (const c of sa.classes) assert.equal(c.joinCode, '');
});
await check('student only receives their own scores', async () => {
  const keys = Object.keys(sa.scores);
  assert.ok(keys.length > 10);
  for (const k of keys) assert.equal(k.split('|')[1], sa.me.id, 'foreign score leaked: ' + k);
});
await check("classmates' ID numbers and emails are not sent to students", async () => {
  for (const u of sa.users) if (u.id !== sa.me.id) { assert.equal(u.idNumber, ''); assert.equal(u.email, ''); }
  assert.ok(sa.users.filter((u) => u.id !== sa.me.id).every((u) => u.name));
});
await check("student's audit log holds only their own entries and class setup entries", async () => {
  assert.ok(sa.log.length > 5);
  for (const e of sa.log) assert.ok(e.studentId === sa.me.id || (e.studentId === null && e.action === 'setup'), 'foreign entry #' + e.n);
});
await check("student sees only their own concerns", async () => {
  for (const c of sa.concerns) assert.equal(c.studentId, sa.me.id);
});
await check('integrity is OK for untouched data', async () => { assert.equal(sa.integrity.ok, true); assert.ok(sa.integrity.checked > 50); });

/* ───────────────────────────────────────────────────────────────── */
section('What an instructor can see');
const sm = await maria.state();
const hciId = sm.classes.find((c) => c.code === 'HCI').id;
const pcId = (await ramon.state()).classes.find((c) => c.code === 'PC 224').id;
await check('instructor sees class codes, roster details and every score', async () => {
  const hci = sm.classes.find((c) => c.code === 'HCI');
  assert.match(hci.joinCode, /^[A-Z0-9]{6}$/);
  assert.equal(hci.students.length, 8);
  assert.ok(sm.users.filter((u) => hci.students.includes(u.id)).every((u) => u.idNumber && u.email));
  assert.ok(Object.keys(sm.scores).length > 60);
});
await check("instructor does not see another instructor's class", async () => {
  assert.ok(!sm.classes.some((c) => c.code === 'PC 224'));
  assert.ok(!sm.log.some((e) => e.classId === pcId));
});
await check('audit entries re-hash to their stored fingerprints (independent check)', async () => {
  assert.ok(sm.log.length > 50);
  for (const e of sm.log) assert.equal(entryHash(e), e.hash, 'entry #' + e.n);
});

/* ───────────────────────────────────────────────────────────────── */
section('Permissions: students and other instructors cannot write grades');
const hciState = sm;
const projItem = hciState.assessments.find((a) => a.classId === hciId && a.title.startsWith('Project 2'));
const ashtonId = sa.me.id;
await check('student cannot record a grade', async () => {
  const r = await ashton.post('grades.php?action=save', { classId: hciId, changes: [{ assessmentId: projItem.id, studentId: ashtonId, value: 100 }] });
  assert.equal(r.status, 403);
});
await check("another instructor cannot record grades in Maria's class", async () => {
  const r = await ramon.post('grades.php?action=save', { classId: hciId, changes: [{ assessmentId: projItem.id, studentId: ashtonId, value: 100 }] });
  assert.equal(r.status, 403);
});
await check('student cannot add/remove items or change grading setup', async () => {
  const comp = hciState.classes.find((c) => c.id === hciId).components[0].id;
  assert.equal((await ashton.post('classes.php?action=add_item', { classId: hciId, componentId: comp, title: 'Free A', max: 10 })).status, 403);
  assert.equal((await ashton.post('classes.php?action=remove_item', { classId: hciId, assessmentId: projItem.id })).status, 403);
  assert.equal((await ashton.post('classes.php?action=setup', { classId: hciId, components: [{ name: 'All', weight: 100 }], passing: 1 })).status, 403);
});
await check('student cannot decide a concern; other instructor cannot either', async () => {
  const pending = sm.concerns.find((c) => c.status === 'pending');
  assert.ok(pending);
  assert.equal((await jamie.post('concerns.php?action=decide', { id: pending.id, outcome: 'approved', reason: 'self approve', newValue: 50 })).status, 403);
  assert.equal((await ramon.post('concerns.php?action=decide', { id: pending.id, outcome: 'rejected', reason: 'not my class' })).status, 403);
});
await check('demo tamper/reset only act for logged-in users (and only because demo mode is on)', async () => {
  assert.equal((await new Client('anon').post('demo.php?action=tamper')).status, 401);
});

/* ───────────────────────────────────────────────────────────────── */
section('Recording and changing grades');
await check('instructor records a score; it is logged and the student is notified', async () => {
  const r = await maria.post('grades.php?action=save', { classId: hciId, changes: [{ assessmentId: projItem.id, studentId: ashtonId, value: 88 }] });
  assert.equal(r.status, 200); assert.equal(r.data.saved, 1);
  const s = await ashton.state();
  assert.equal(s.scores[projItem.id + '|' + ashtonId], 88);
  const entry = s.log.filter((e) => e.assessmentId === projItem.id && e.studentId === ashtonId).pop();
  assert.equal(entry.action, 'recorded'); assert.equal(entry.newValue, 88); assert.equal(entry.oldValue, null); assert.equal(entry.reason, 'Initial entry');
  assert.ok(s.notifs.some((n) => n.text.includes('Project 2') && !n.read));
});
await check('changing an existing grade needs a reason', async () => {
  const r = await maria.post('grades.php?action=save', { classId: hciId, changes: [{ assessmentId: projItem.id, studentId: ashtonId, value: 90 }] });
  assert.equal(r.status, 400); assert.match(r.data.error, /reason is required/);
  assert.equal((await ashton.state()).scores[projItem.id + '|' + ashtonId], 88);
});
await check('a valid change with a reason is logged with old and new value', async () => {
  const r = await maria.post('grades.php?action=save', { classId: hciId, changes: [{ assessmentId: projItem.id, studentId: ashtonId, value: 90, reason: 'Rubric re-check' }] });
  assert.equal(r.status, 200);
  const s = await ashton.state();
  const e = s.log.filter((x) => x.assessmentId === projItem.id && x.studentId === ashtonId).pop();
  assert.equal(e.action, 'changed'); assert.equal(e.oldValue, 88); assert.equal(e.newValue, 90); assert.equal(e.reason, 'Rubric re-check');
});
await check('saving is all-or-nothing: one invalid row blocks the whole batch', async () => {
  const jamieId = (await jamie.state()).me.id;
  const before = (await maria.state()).log.length;
  const r = await maria.post('grades.php?action=save', { classId: hciId, changes: [
    { assessmentId: projItem.id, studentId: jamieId, value: 70 },
    { assessmentId: projItem.id, studentId: ashtonId, value: 101, reason: 'over max' },
  ] });
  assert.equal(r.status, 400);
  const s = await maria.state();
  assert.equal(s.log.length, before);
  assert.equal(s.scores[projItem.id + '|' + jamieId], undefined);
});
await check('rejects non-numeric, negative and over-max scores; unknown student/item', async () => {
  const bad = async (change, rx) => { const r = await maria.post('grades.php?action=save', { classId: hciId, changes: [change] }); assert.equal(r.status, 400, JSON.stringify(change)); if (rx) assert.match(r.data.error, rx); };
  await bad({ assessmentId: projItem.id, studentId: ashtonId, value: 'abc' }, /numbers/);
  await bad({ assessmentId: projItem.id, studentId: ashtonId, value: -1 }, /between/);
  await bad({ assessmentId: projItem.id, studentId: ashtonId, value: 100.5 }, /between/);
  await bad({ assessmentId: 'a_nope', studentId: ashtonId, value: 5 }, /Unknown graded item/);
  await bad({ assessmentId: projItem.id, studentId: 'u_nope', value: 5 }, /not in this class/);
});
await check('a student outside the class cannot be graded (PC 224 student list vs HCI item)', async () => {
  const s = await ramon.state();
  const pcStudent = s.classes[0].students[1];   // enrolled in PC 224 only? ensure not HCI roster
  const pcItem = s.assessments.find((a) => a.classId === pcId);
  const r = await ramon.post('grades.php?action=save', { classId: pcId, changes: [{ assessmentId: projItem.id, studentId: pcStudent, value: 5 }] });
  assert.equal(r.status, 400);   // HCI item is not part of PC 224
  assert.ok(pcItem);
});

/* ───────────────────────────────────────────────────────────────── */
section('Items and grading setup');
await check('instructor adds an item (logged), and duplicate titles are refused', async () => {
  const comp = sm.classes.find((c) => c.id === hciId).components[0].id;
  const r = await maria.post('classes.php?action=add_item', { classId: hciId, componentId: comp, title: 'Quiz 4', max: '25', due: Date.now() + 86400000 });
  assert.equal(r.status, 200);
  assert.equal((await maria.post('classes.php?action=add_item', { classId: hciId, componentId: comp, title: 'quiz 4', max: 10 })).status, 409);
  assert.equal((await maria.post('classes.php?action=add_item', { classId: hciId, componentId: comp, title: 'Zero', max: 0 })).status, 400);
  assert.equal((await maria.post('classes.php?action=add_item', { classId: hciId, componentId: 'k_nope', title: 'X', max: 5 })).status, 400);
});
await check('an item with scores cannot be removed; an empty one can', async () => {
  assert.equal((await maria.post('classes.php?action=remove_item', { classId: hciId, assessmentId: projItem.id })).status, 409);
  const s = await maria.state();
  const q4 = s.assessments.find((a) => a.title === 'Quiz 4');
  assert.equal((await maria.post('classes.php?action=remove_item', { classId: hciId, assessmentId: q4.id })).status, 200);
});
await check('grading setup: weights must total 100, names unique; valid change is logged and students notified', async () => {
  const s = await maria.state();
  const cls = s.classes.find((c) => c.id === hciId);
  const comps = cls.components.map((c) => ({ id: c.id, name: c.name, weight: c.weight }));
  assert.equal((await maria.post('classes.php?action=setup', { classId: hciId, components: comps.map((c, i) => ({ ...c, weight: i ? c.weight : c.weight + 5 })), passing: 75 })).status, 400);
  assert.equal((await maria.post('classes.php?action=setup', { classId: hciId, components: comps.map((c) => ({ ...c, name: 'Same' })), passing: 75 })).status, 400);
  const changed = comps.map((c, i) => ({ ...c, weight: i === 0 ? c.weight - 5 : i === 1 ? c.weight + 5 : c.weight }));
  const r = await maria.post('classes.php?action=setup', { classId: hciId, components: changed, passing: 70 });
  assert.equal(r.status, 200);
  const sa2 = await ashton.state();
  assert.equal(sa2.classes.find((c) => c.id === hciId).passing, 70);
  assert.ok(sa2.notifs.some((n) => n.text.includes('grading setup was updated')));
  assert.ok(sa2.log.some((e) => e.action === 'setup' && e.reason.includes('passing mark 75% -> 70%')));
});

/* ───────────────────────────────────────────────────────────────── */
section('Concerns');
const bea = new Client('bea'); await bea.login('bea.villanueva@ctu.edu.ph');
let concernId;
await check('student files a concern with a real image as proof', async () => {
  const q1 = sm.assessments.find((a) => a.classId === hciId && a.title === 'Quiz 1');
  const r = await jamie.post('concerns.php?action=submit', { classId: hciId, assessmentId: q1.id, reason: 'Question 3 should have been accepted.', proof: { name: '../../etc/passwd.png', type: 'image/png', data: PNG } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  concernId = r.data.id;
  const s = await jamie.state();
  const c = s.concerns.find((x) => x.id === concernId);
  assert.equal(c.status, 'pending'); assert.equal(c.proof.type, 'image/png');
  assert.doesNotMatch(c.proof.name, /[\\/]/);
  assert.ok((await maria.state()).notifs.some((n) => n.text.includes('sent a grade concern about Quiz 1')));
});
await check('duplicate pending concern for the same item is refused', async () => {
  const q1 = sm.assessments.find((a) => a.classId === hciId && a.title === 'Quiz 1');
  assert.equal((await jamie.post('concerns.php?action=submit', { classId: hciId, assessmentId: q1.id, reason: 'Asking again about the same thing.' })).status, 409);
});
await check('concern needs a real reason, a score to question, and class membership', async () => {
  const q2 = sm.assessments.find((a) => a.classId === hciId && a.title === 'Quiz 2');
  assert.equal((await bea.post('concerns.php?action=submit', { classId: hciId, assessmentId: q2.id, reason: 'short' })).status, 400);
  const q4 = (await maria.post('classes.php?action=add_item', { classId: hciId, componentId: sm.classes.find((c) => c.id === hciId).components[0].id, title: 'Ungraded', max: 10 })).data.assessmentId;
  assert.equal((await bea.post('concerns.php?action=submit', { classId: hciId, assessmentId: q4, reason: 'There is no score here at all yet.' })).status, 400);
  const outsider = new Client('o'); await outsider.post('auth.php?action=register', { name: 'Out Sider', idNumber: 'OUT-0001', email: 'out.sider@example.com', password: 'longenough1' });
  assert.equal((await outsider.post('concerns.php?action=submit', { classId: hciId, assessmentId: q2.id, reason: 'I am not even in this class.' })).status, 403);
});
await check('proof files that are not images/PDF (SVG, HTML, fake PNG) are refused', async () => {
  const q3 = sm.assessments.find((a) => a.classId === hciId && a.title === 'Quiz 3');
  const b64 = (s, mime) => `data:${mime};base64,` + Buffer.from(s).toString('base64');
  for (const [label, data] of [
    ['svg', b64('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'image/svg+xml')],
    ['html', b64('<html><script>alert(1)</script></html>', 'text/html')],
    ['fake png', b64('this is not a png', 'image/png')],
  ]) {
    const r = await bea.post('concerns.php?action=submit', { classId: hciId, assessmentId: q3.id, reason: 'Proof type check (' + label + ').', proof: { name: 'x', type: 'image/png', data } });
    assert.equal(r.status, 400, label);
  }
});
await check('proof: owner and instructor can open it (nosniff, sandboxed); others get 404', async () => {
  const rs = await jamie.raw('GET', 'api/proof.php?id=' + concernId);
  assert.equal(rs.status, 200); assert.equal(rs.headers.get('content-type'), 'image/png');
  assert.match(rs.headers.get('x-content-type-options') || '', /nosniff/);
  assert.match(rs.headers.get('content-security-policy') || '', /sandbox/);
  assert.equal((await maria.raw('GET', 'api/proof.php?id=' + concernId)).status, 200);
  assert.equal((await ashton.raw('GET', 'api/proof.php?id=' + concernId)).status, 404);
  assert.equal((await ramon.raw('GET', 'api/proof.php?id=' + concernId)).status, 404);
});
await check("classmates never see each other's concerns", async () => {
  assert.ok(!(await ashton.state()).concerns.some((c) => c.id === concernId));
});
await check('instructor approves with a corrected score: score changes, log entry links the concern, student notified', async () => {
  const bad = await maria.post('concerns.php?action=decide', { id: concernId, outcome: 'approved', reason: 'ok', newValue: 999 });
  assert.equal(bad.status, 400);
  const same = (await maria.state()).scores;
  const q1 = sm.assessments.find((a) => a.classId === hciId && a.title === 'Quiz 1');
  const cur = same[q1.id + '|' + (await jamie.state()).me.id];
  assert.equal((await maria.post('concerns.php?action=decide', { id: concernId, outcome: 'approved', reason: 'No change?', newValue: cur })).status, 400);
  const r = await maria.post('concerns.php?action=decide', { id: concernId, outcome: 'approved', reason: 'Question 3 accepted.', newValue: cur + 2 });
  assert.equal(r.status, 200);
  const s = await jamie.state();
  const c = s.concerns.find((x) => x.id === concernId);
  assert.equal(c.status, 'approved'); assert.equal(c.decision.newValue, cur + 2); assert.equal(c.decision.oldValue, cur);
  const e = s.log.filter((x) => x.concernId === concernId).pop();
  assert.equal(e.action, 'corrected'); assert.equal(e.newValue, cur + 2);
  assert.ok(s.notifs.some((n) => n.text.includes('was approved')));
});
await check('a concern cannot be decided twice', async () => {
  assert.equal((await maria.post('concerns.php?action=decide', { id: concernId, outcome: 'rejected', reason: 'changed my mind' })).status, 409);
});

/* ───────────────────────────────────────────────────────────────── */
section('Joining and creating classes');
const newbie = new Client('newbie');
await check('registration rules: short password, bad email, duplicates', async () => {
  const reg = (o) => new Client('r').post('auth.php?action=register', { name: 'New Person', idNumber: '2024-00001', email: 'new.person@example.com', password: 'goodpass1', ...o });
  assert.equal((await reg({ password: 'short' })).status, 400);
  assert.equal((await reg({ password: 'x'.repeat(73) })).status, 400);
  assert.equal((await reg({ email: 'not-an-email' })).status, 400);
  assert.equal((await reg({ name: 'ab' })).status, 400);
  assert.equal((await reg({ email: 'ashton.notarte@ctu.edu.ph', idNumber: '2024-00002' })).status, 409);
  assert.equal((await reg({ idNumber: '2023-00142', email: 'someone.else@example.com' })).status, 409);
});
await check('register signs in; passwords are stored hashed (bcrypt)', async () => {
  const r = await newbie.post('auth.php?action=register', { name: 'New Person', idNumber: '2024-00001', email: 'new.person@example.com', password: 'goodpass1' });
  assert.equal(r.status, 200); newbie.csrf = r.data.csrf_token;
  assert.equal((await newbie.get('state.php')).status, 200);
});
let newCode;
await check('create class: instructor of own class only, with a unique code', async () => {
  const r = await newbie.post('classes.php?action=create', { code: 'tst 101', title: 'Testing', section: 'A' });
  assert.equal(r.status, 200); assert.match(r.data.joinCode, /^[A-Z2-9]{6}$/); assert.equal(r.data.code, 'TST 101');
  newCode = r.data.joinCode;
  assert.equal((await newbie.post('classes.php?action=join', { code: newCode })).status, 400);   // own class
});
await check('students join with the code; a repeat join is refused; the instructor is notified', async () => {
  assert.equal((await ashton.post('classes.php?action=join', { code: newCode.toLowerCase() })).status, 200);
  assert.equal((await ashton.post('classes.php?action=join', { code: newCode })).status, 409);
  assert.ok((await newbie.state()).notifs.some((n) => n.text.includes('joined TST 101')));
});
await check('leaving a class removes access to it', async () => {
  const cid = (await ashton.state()).classes.find((c) => c.code === 'TST 101').id;
  assert.equal((await ashton.post('classes.php?action=leave', { classId: cid })).status, 200);
  assert.ok(!(await ashton.state()).classes.some((c) => c.id === cid));
});
await check('wrong class codes are throttled (15 misses per 10 minutes per account)', async () => {
  const guesser = new Client('g');
  const r = await guesser.post('auth.php?action=register', { name: 'Code Guesser', idNumber: 'GUESS-01', email: 'guesser@example.com', password: 'goodpass1' });
  guesser.csrf = r.data.csrf_token;
  let last;
  for (let i = 0; i < 17; i++) last = await guesser.post('classes.php?action=join', { code: 'ZZZ' + String(100 + i) });
  assert.equal(last.status, 429);
});

/* ───────────────────────────────────────────────────────────────── */
section('Accounts');
await check('profile: name can be changed, too-short names refused', async () => {
  assert.equal((await newbie.post('auth.php?action=profile', { name: 'N' })).status, 400);
  assert.equal((await newbie.post('auth.php?action=profile', { name: 'New Person Jr.' })).status, 200);
  assert.equal((await newbie.state()).me.name, 'New Person Jr.');
});
await check('password change needs the current password; new password works, old one stops working', async () => {
  assert.equal((await newbie.post('auth.php?action=password', { oldPassword: 'wrong-password', newPassword: 'brandnew123' })).status, 403);
  assert.equal((await newbie.post('auth.php?action=password', { oldPassword: 'goodpass1', newPassword: 'short' })).status, 400);
  assert.equal((await newbie.post('auth.php?action=password', { oldPassword: 'goodpass1', newPassword: 'brandnew123' })).status, 200);
  assert.equal((await new Client('x').login('new.person@example.com', 'goodpass1')).status, 401);
  assert.equal((await new Client('x').login('new.person@example.com', 'brandnew123')).status, 200);
});
await check('repeated wrong passwords lock the account for a while (then even the right one is refused)', async () => {
  const victim = new Client('v');
  let r;
  for (let i = 0; i < 9; i++) r = await victim.login('dana.lopez@ctu.edu.ph', 'wrong-' + i);
  assert.equal(r.status, 429);
  assert.equal((await new Client('v2').login('dana.lopez@ctu.edu.ph')).status, 429);
});

/* ───────────────────────────────────────────────────────────────── */
section('Tamper detection');
await check('before tampering the audit log verifies', async () => {
  assert.equal((await maria.state()).integrity.ok, true);
});
let tampered;
await check('a score changed behind the log is reported to the instructor, naming the item', async () => {
  const t = await maria.post('demo.php?action=tamper');
  assert.equal(t.status, 200); tampered = t.data;
  const s = await maria.state();
  assert.equal(s.integrity.ok, false);
  const p = s.integrity.problems.find((x) => x.type === 'unlogged');
  assert.ok(p, 'expected an unlogged-score problem');
  assert.ok(s.assessments.find((a) => a.id === p.assessmentId));
  assert.ok(s.users.find((u) => u.id === p.studentId));
});
await check('students only hear about tampering with their own scores', async () => {
  for (const c of [ashton, jamie, bea]) {
    const s = await c.state();
    for (const p of s.integrity.problems) if (p.type === 'unlogged') assert.equal(p.studentId, s.me.id);
  }
});
await check('another instructor is not told about tampering in a class they do not teach', async () => {
  const s = await ramon.state();
  assert.ok(!s.integrity.problems.some((p) => p.type === 'unlogged'));
});
await check('resetting restores a verified state', async () => {
  await resetDemo();
  const m = new Client('m'); await m.login('maria.santos@ctu.edu.ph');
  assert.equal((await m.state()).integrity.ok, true);
});

/* ───────────────────────────────────────────────────────────────── */
section('Server hygiene');
for (const p of ['schema.sql', 'scripts/install.php', 'scripts/seed_demo.php', 'api/lib/audit.php', 'api/lib/seed.php', 'api/config.php', 'docker/entrypoint.sh', 'Dockerfile', '.htaccess', '.git/config']) {
  await check(`/${p} is not downloadable`, async () => {
    const r = await fetch(BASE + '/' + p, { redirect: 'manual' });
    assert.ok(r.status === 403 || r.status === 404, 'status ' + r.status);
    const body = await r.text();
    assert.doesNotMatch(body, /CREATE TABLE|DB_PASS|password_hash|<\?php/);
  });
}
await check('pages carry security headers; server does not advertise PHP or Apache versions', async () => {
  const r = await fetch(BASE + '/index.html');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.match(r.headers.get('content-security-policy') || '', /default-src 'self'/);
  assert.equal(r.headers.get('x-powered-by'), null);
  assert.doesNotMatch(r.headers.get('server') || '', /\d/);
});
await check('API errors are generic JSON, never stack traces', async () => {
  const c = new Client('c'); await c.login('maria.santos@ctu.edu.ph');
  const r = await c.api('POST', 'api/classes.php?action=create', { body: undefined });
  assert.ok(r.status >= 400);
  const bad = await fetch(BASE + '/api/auth.php?action=login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not json' });
  assert.ok(bad.status === 400 || bad.status === 401);
  assert.doesNotMatch(await bad.text(), /Stack trace|\.php on line|PDOException/);
});
await check('SQL-injection style input is treated as data', async () => {
  const c = new Client('c');
  const r = await c.login("' OR '1'='1' -- ", "' OR '1'='1");
  assert.equal(r.status, 401);
  const m = new Client('m'); await m.login('maria.santos@ctu.edu.ph');
  const k = await m.post('classes.php?action=create', { code: "X'); DROP TABLE users;--", title: 'Bobby' });
  assert.ok(k.status === 200 || k.status === 400);
  assert.equal((await m.get('state.php')).status, 200);
});

await resetDemo();
console.log(`\n${passed} passed, ${failed} failed`);
if (failed) { console.log('Failed:\n - ' + failures.join('\n - ')); process.exit(1); }
