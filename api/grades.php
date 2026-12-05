<?php
// POST grades.php?action=save  { classId, changes:[{assessmentId, studentId, value, reason?}] }
//
// Instructor only, and only for their own class. All-or-nothing: if any change is invalid,
// nothing is written. Every written score is appended to the audit log and the student is notified.
require __DIR__ . '/config.php';
set_api_headers();
require_method('POST');
$user = require_login();
$db = getDB();
$b = json_body();
$uid = $user['id'];

if ((string) ($_GET['action'] ?? '') !== 'save') {
    fail('Unknown action', 404);
}

$classId = body_str($b, 'classId');
$changes = isset($b['changes']) && is_array($b['changes']) ? array_values($b['changes']) : [];
if (!$changes) fail('There is nothing to save.');
if (count($changes) > 3000) fail('That is too many changes at once. Save them in smaller batches.');

$result = db_tx($db, function () use ($db, $classId, $changes, $uid) {
    $cls = require_teacher_of($db, $classId, $uid, 'Only the class instructor can record grades.', true);

    $assessments = [];
    foreach (db_all($db, 'SELECT * FROM assessments WHERE class_id = ?', [$classId]) as $a) {
        $assessments[$a['id']] = $a;
    }
    $roster = [];
    foreach (db_all($db, 'SELECT e.student_id, u.name FROM enrollments e JOIN users u ON u.id = e.student_id WHERE e.class_id = ?', [$classId]) as $r) {
        $roster[$r['student_id']] = $r['name'];
    }

    // Pass 1: validate everything. Nothing is written unless every change is valid.
    $ops = [];
    foreach ($changes as $ch) {
        $ch = is_array($ch) ? $ch : [];
        $aid = is_string($ch['assessmentId'] ?? null) ? $ch['assessmentId'] : '';
        $sid = is_string($ch['studentId'] ?? null) ? $ch['studentId'] : '';
        if (!isset($assessments[$aid])) fail('Unknown graded item.');
        if (!isset($roster[$sid])) fail('That student is not in this class.');
        $a = $assessments[$aid];
        $v = parse_num($ch['value'] ?? null);
        if ($v === null) fail('Scores must be numbers.');
        $max = (float) $a['max_points'];
        if ($v < 0 || $v > $max) fail($a['title'] . ': score must be between 0 and ' . fmt_num($max) . '.');
        $v = round1($v);
        $old = get_score($db, $aid, $sid, true);
        $reason = clean_line($ch['reason'] ?? '', 200);
        if ($old !== null && abs($old - $v) < 0.05) {
            unset($ops[$aid . '|' . $sid]);
            continue;
        }
        if ($old !== null && mb_strlen($reason) < 3) {
            fail($roster[$sid] . ' - ' . $a['title'] . ': a reason is required when changing an existing grade.');
        }
        $ops[$aid . '|' . $sid] = ['a' => $a, 'sid' => $sid, 'v' => $v, 'old' => $old, 'reason' => $reason];
    }

    // Pass 2: apply.
    $byStudent = [];
    foreach ($ops as $op) {
        apply_score(
            $db, $cls, $op['a'], $op['sid'], $op['v'], $uid,
            $op['old'] === null ? 'recorded' : 'changed',
            $op['reason'] !== '' ? $op['reason'] : 'Initial entry'
        );
        $byStudent[$op['sid']][] = $op;
    }
    foreach ($byStudent as $sid => $list) {
        if (count($list) === 1) {
            $o = $list[0];
            $text = $cls['code'] . ': ' . $o['a']['title'] . ' was ' . ($o['old'] === null ? 'recorded' : 'updated') . ' - ' . fmt_num($o['v']) . '/' . fmt_num($o['a']['max_points']) . '.';
        } else {
            $text = $cls['code'] . ': ' . count($list) . ' grades were posted or updated.';
        }
        notify($db, $sid, $text, '#/class/' . $classId . '/standing');
    }
    return count($ops);
});

ok(['saved' => $result]);
