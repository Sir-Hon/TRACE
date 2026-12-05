<?php
// GET state.php — everything the signed-in user is allowed to see, in one snapshot.
//
// What each role receives:
//   instructor (of a class): the roster with ID numbers/emails, every score, the whole
//                            class audit log, every concern, and the class code.
//   student    (in a class): their own scores and audit entries, their own concerns,
//                            classmates' names only (no IDs, emails, scores) and no class code.
require __DIR__ . '/config.php';
set_api_headers();
require_method('GET');
$me = require_login();
$db = getDB();
$uid = $me['id'];

$teaching = db_all($db, 'SELECT * FROM classes WHERE teacher_id = ? ORDER BY created_at, id', [$uid]);
$enrolled = db_all(
    $db,
    'SELECT c.* FROM classes c JOIN enrollments e ON e.class_id = c.id WHERE e.student_id = ? ORDER BY c.created_at, c.id',
    [$uid]
);
$teachIds = array_column($teaching, 'id');
$enrolIds = array_column($enrolled, 'id');
$classRows = array_merge($teaching, $enrolled);
$classIds = array_column($classRows, 'id');

$out = [
    'ok'         => true,
    'me'         => public_user($me),
    'csrf_token' => csrf_token(),
    'config'     => ['demo' => TRACE_DEMO],
    'users' => [], 'classes' => [], 'assessments' => [], 'scores' => new stdClass(),
    'log' => [], 'concerns' => [], 'notifs' => [],
    'integrity' => ['ok' => true, 'checked' => 0, 'head' => TRACE_GENESIS, 'problems' => []],
];

/* ---- notifications (always) ---- */
foreach (db_all($db, 'SELECT * FROM notifications WHERE user_id = ? ORDER BY at DESC LIMIT 200', [$uid]) as $n) {
    $out['notifs'][] = ['id' => $n['id'], 'userId' => $n['user_id'], 'text' => $n['text'], 'link' => $n['link'], 'at' => (int) $n['at'], 'read' => (bool) $n['is_read']];
}

if (!$classIds) {
    $out['users'][] = public_user($me);
    send_json($out);
}

/* ---- components ---- */
$components = [];
foreach (db_all($db, 'SELECT id, class_id, name, weight FROM components WHERE class_id IN (' . in_list($classIds) . ') ORDER BY class_id, position, id', $classIds) as $k) {
    $components[$k['class_id']][] = ['id' => $k['id'], 'name' => $k['name'], 'weight' => (float) $k['weight']];
}

/* ---- enrollments ---- */
$students = [];
$studentIds = [];
foreach (db_all($db, 'SELECT class_id, student_id FROM enrollments WHERE class_id IN (' . in_list($classIds) . ') ORDER BY joined_at, student_id', $classIds) as $e) {
    $students[$e['class_id']][] = $e['student_id'];
    $studentIds[$e['student_id']] = true;
}

/* ---- users (details only where the viewer is entitled to them) ---- */
$wanted = array_keys($studentIds);
foreach ($classRows as $c) {
    $wanted[] = $c['teacher_id'];
}
$wanted[] = $uid;
$wanted = array_values(array_unique($wanted));
$fullFor = [];   // ids the viewer may see ID number + email for
$fullFor[$uid] = true;
foreach ($teachIds as $cid) {
    foreach ($students[$cid] ?? [] as $sid) {
        $fullFor[$sid] = true;
    }
}
foreach (db_all($db, 'SELECT id, id_number, email, name FROM users WHERE id IN (' . in_list($wanted) . ')', $wanted) as $u) {
    $full = !empty($fullFor[$u['id']]);
    $out['users'][] = ['id' => $u['id'], 'name' => $u['name'], 'idNumber' => $full ? $u['id_number'] : '', 'email' => $full ? $u['email'] : ''];
}

/* ---- classes ---- */
foreach ($classRows as $c) {
    $mine = $c['teacher_id'] === $uid;
    $out['classes'][] = [
        'id' => $c['id'], 'code' => $c['code'], 'title' => $c['title'], 'section' => $c['section'],
        'joinCode' => $mine ? $c['join_code'] : '',
        'teacherId' => $c['teacher_id'], 'color' => $c['color'], 'passing' => (float) $c['passing'],
        'createdAt' => (int) $c['created_at'],
        'components' => $components[$c['id']] ?? [],
        'students' => $students[$c['id']] ?? [],
    ];
}

/* ---- assessments ---- */
foreach (db_all($db, 'SELECT * FROM assessments WHERE class_id IN (' . in_list($classIds) . ') ORDER BY created_at, id', $classIds) as $a) {
    $out['assessments'][] = [
        'id' => $a['id'], 'classId' => $a['class_id'], 'componentId' => $a['component_id'], 'title' => $a['title'],
        'max' => (float) $a['max_points'], 'due' => $a['due_at'] === null ? null : (int) $a['due_at'], 'createdAt' => (int) $a['created_at'],
    ];
}

/* ---- scores: all of them for classes I teach, only my own elsewhere ---- */
$scores = [];
if ($teachIds) {
    foreach (db_all($db, 'SELECT s.assessment_id, s.student_id, s.value FROM scores s JOIN assessments a ON a.id = s.assessment_id WHERE a.class_id IN (' . in_list($teachIds) . ')', $teachIds) as $s) {
        $scores[$s['assessment_id'] . '|' . $s['student_id']] = (float) $s['value'];
    }
}
if ($enrolIds) {
    foreach (db_all($db, 'SELECT s.assessment_id, s.student_id, s.value FROM scores s JOIN assessments a ON a.id = s.assessment_id WHERE s.student_id = ? AND a.class_id IN (' . in_list($enrolIds) . ')', array_merge([$uid], $enrolIds)) as $s) {
        $scores[$s['assessment_id'] . '|' . $s['student_id']] = (float) $s['value'];
    }
}
if ($scores) {
    $out['scores'] = $scores;
}

/* ---- audit log ---- */
$logRows = [];
if ($teachIds) {
    $logRows = db_all($db, 'SELECT * FROM audit_log WHERE class_id IN (' . in_list($teachIds) . ')', $teachIds);
}
if ($enrolIds) {
    $logRows = array_merge($logRows, db_all(
        $db,
        'SELECT * FROM audit_log WHERE class_id IN (' . in_list($enrolIds) . ") AND (student_id = ? OR (student_id IS NULL AND action = 'setup'))",
        array_merge($enrolIds, [$uid])
    ));
}
usort($logRows, function ($a, $b) { return (int) $a['n'] <=> (int) $b['n']; });
foreach ($logRows as $r) {
    $out['log'][] = audit_row_to_entry($r);
}

/* ---- concerns ---- */
$concernRows = [];
if ($teachIds) {
    $concernRows = db_all($db, 'SELECT * FROM concerns WHERE class_id IN (' . in_list($teachIds) . ')', $teachIds);
}
$concernRows = array_merge($concernRows, db_all($db, 'SELECT * FROM concerns WHERE student_id = ?', [$uid]));
$seenConcern = [];
$proofs = [];
if ($concernRows) {
    $cids = array_values(array_unique(array_column($concernRows, 'id')));
    foreach (db_all($db, 'SELECT concern_id, name, mime FROM concern_proofs WHERE concern_id IN (' . in_list($cids) . ')', $cids) as $p) {
        $proofs[$p['concern_id']] = $p;
    }
}
foreach ($concernRows as $c) {
    if (isset($seenConcern[$c['id']])) continue;
    $seenConcern[$c['id']] = true;
    $proof = null;
    if (isset($proofs[$c['id']])) {
        $proof = ['name' => $proofs[$c['id']]['name'], 'type' => $proofs[$c['id']]['mime'], 'url' => 'api/proof.php?id=' . rawurlencode($c['id'])];
    }
    $decision = null;
    if ($c['status'] !== 'pending') {
        $decision = [
            'by' => $c['decided_by'], 'byName' => $c['decided_by_name'], 'at' => (int) $c['decided_at'],
            'outcome' => $c['status'], 'reason' => $c['decision_reason'],
            'newValue' => num_out($c['decision_new']), 'oldValue' => num_out($c['decision_old']),
        ];
    }
    $out['concerns'][] = [
        'id' => $c['id'], 'classId' => $c['class_id'], 'studentId' => $c['student_id'], 'assessmentId' => $c['assessment_id'],
        'reason' => $c['reason'], 'proof' => $proof, 'status' => $c['status'], 'createdAt' => (int) $c['created_at'],
        'scoreAtFiling' => num_out($c['score_at_filing']), 'decision' => $decision,
    ];
}

/* ---- integrity (recomputed on every load) ---- */
$v = audit_verify($db);
$mineSet = array_flip($classIds);
$teachSet = array_flip($teachIds);
$problems = [];
foreach ($v['problems'] as $p) {
    $type = $p['type'];
    $cid = $p['classId'];
    if ($type === 'hash' && !isset($mineSet[$cid])) continue;
    if ($type === 'unlogged') {
        $teacher = isset($teachSet[$cid]);
        if (!$teacher && !(isset($mineSet[$cid]) && $p['studentId'] === $uid)) continue;
    }
    if (!isset($teachSet[$cid]) && $p['studentId'] !== $uid) {
        $p['studentId'] = null;
        $p['assessmentId'] = null;
    }
    if (!isset($mineSet[$cid])) {
        $p['classId'] = null;   // chain-level problem from a class the viewer is not in
    }
    $problems[] = $p;
}
$out['integrity'] = ['ok' => count($problems) === 0, 'checked' => $v['checked'], 'head' => $v['head'], 'problems' => $problems];

send_json($out);
