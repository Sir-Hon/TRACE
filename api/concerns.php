<?php
// Grade concerns.
//   POST concerns.php?action=submit  { classId, assessmentId, reason, proof?:{name,type,data} }   students
//   POST concerns.php?action=decide  { id, outcome:'approved'|'rejected', reason, newValue? }    the class instructor
require __DIR__ . '/config.php';
set_api_headers();
require_method('POST');
$user = require_login();
$db = getDB();
$b = json_body();
$uid = $user['id'];
$action = (string) ($_GET['action'] ?? '');

const PROOF_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf'];

/**
 * Validate an uploaded proof file. The browser sends a data URL; we decode it and decide the
 * type from the file's own bytes (never from what the browser claims). SVG and HTML are refused.
 * Returns [name, mime, bytes] or null.
 */
function read_proof($proof): ?array
{
    if (!is_array($proof) || !isset($proof['data'])) return null;
    $data = $proof['data'];
    if (!is_string($data) || !preg_match('#^data:[a-z0-9.+/-]+;base64,(.+)$#is', $data, $m)) {
        fail('That proof file could not be read.');
    }
    $bytes = base64_decode($m[1], true);
    if ($bytes === false || $bytes === '') fail('That proof file could not be read.');
    if (strlen($bytes) > MAX_PROOF_BYTES) fail('Proof file is too large (max about 1.5 MB).', 413);
    $mime = (new finfo(FILEINFO_MIME_TYPE))->buffer($bytes);
    if (!in_array($mime, PROOF_TYPES, true)) fail('Proof must be a photo, screenshot or PDF.');
    $name = clean_line(basename(str_replace('\\', '/', (string) ($proof['name'] ?? 'proof'))), 120);
    return [$name !== '' ? $name : 'proof', $mime, $bytes];
}

switch ($action) {
    case 'submit': {
        $classId = body_str($b, 'classId');
        $aid = body_str($b, 'assessmentId');
        $reason = clean_text(body_str($b, 'reason'), 600);
        $proof = read_proof($b['proof'] ?? null);
        if (mb_strlen($reason) < 10) fail('Please explain your concern in at least a sentence (10+ characters).');

        $id = db_tx($db, function () use ($db, $classId, $aid, $reason, $proof, $uid, $user) {
            $cls = get_class_row($db, $classId, true);
            if (!$cls || !is_enrolled($db, $classId, $uid)) fail('You are not a student in this class.', 403);
            $a = db_one($db, 'SELECT * FROM assessments WHERE id = ? AND class_id = ?', [$aid, $classId]);
            if (!$a) fail('Choose the graded item you are asking about.');
            $current = get_score($db, $aid, $uid);
            if ($current === null) fail('That item has no recorded score yet.');
            if (db_one($db, "SELECT 1 AS x FROM concerns WHERE student_id = ? AND assessment_id = ? AND status = 'pending'", [$uid, $aid])) {
                fail('You already have a pending concern for this item.', 409);
            }
            $cid = new_id('q');
            db_exec(
                $db,
                "INSERT INTO concerns (id, class_id, student_id, assessment_id, reason, status, score_at_filing, created_at) VALUES (?,?,?,?,?,'pending',?,?)",
                [$cid, $classId, $uid, $aid, $reason, score_str($current), now_ms()]
            );
            if ($proof) {
                $st = $db->prepare('INSERT INTO concern_proofs (concern_id, name, mime, bytes) VALUES (?,?,?,?)');
                $st->bindValue(1, $cid);
                $st->bindValue(2, $proof[0]);
                $st->bindValue(3, $proof[1]);
                $st->bindValue(4, $proof[2], PDO::PARAM_LOB);
                $st->execute();
            }
            notify($db, $cls['teacher_id'], $user['name'] . ' sent a grade concern about ' . $a['title'] . ' (' . $cls['code'] . ').', '#/class/' . $classId . '/concerns');
            return $cid;
        });
        ok(['id' => $id]);
    }

    case 'decide': {
        $cid = body_str($b, 'id');
        $outcome = body_str($b, 'outcome');
        $reason = clean_line(body_str($b, 'reason'), 200);
        if (mb_strlen($reason) < 3) fail('Please record a reason for your decision.');
        if ($outcome !== 'approved' && $outcome !== 'rejected') fail('Choose approve or reject.');

        db_tx($db, function () use ($db, $cid, $outcome, $reason, $b, $uid, $user) {
            $peek = db_one($db, 'SELECT class_id FROM concerns WHERE id = ?', [$cid]);
            if (!$peek) fail('Concern not found.', 404);
            $cls = require_teacher_of($db, $peek['class_id'], $uid, 'Only the class instructor can decide on this concern.', true);
            $c = db_one($db, 'SELECT * FROM concerns WHERE id = ? FOR UPDATE', [$cid]);
            if ($c['status'] !== 'pending') fail('This concern was already decided.', 409);
            $a = get_assessment($db, $c['assessment_id']);
            $old = get_score($db, $a['id'], $c['student_id'], true);
            $max = (float) $a['max_points'];

            if ($outcome === 'approved') {
                $v = parse_num($b['newValue'] ?? null);
                if ($v === null || $v < 0 || $v > $max) fail('Enter the corrected score (0 to ' . fmt_num($max) . ').');
                $v = round1($v);
                if ($old !== null && abs($old - $v) < 0.05) fail('The corrected score is the same as the current score. Change it, or reject the concern.');
                apply_score($db, $cls, $a, $c['student_id'], $v, $uid, 'corrected', $reason, $cid);
                db_exec(
                    $db,
                    "UPDATE concerns SET status = 'approved', decided_by = ?, decided_by_name = ?, decided_at = ?, decision_reason = ?, decision_old = ?, decision_new = ? WHERE id = ?",
                    [$uid, $user['name'], now_ms(), $reason, score_str($old), score_str($v), $cid]
                );
                notify($db, $c['student_id'], $cls['code'] . ': your concern about ' . $a['title'] . ' was approved. New score: ' . fmt_num($v) . '/' . fmt_num($max) . '.', '#/class/' . $cls['id'] . '/concerns');
            } else {
                db_exec(
                    $db,
                    "UPDATE concerns SET status = 'rejected', decided_by = ?, decided_by_name = ?, decided_at = ?, decision_reason = ?, decision_old = ?, decision_new = NULL WHERE id = ?",
                    [$uid, $user['name'], now_ms(), $reason, score_str($old), $cid]
                );
                notify($db, $c['student_id'], $cls['code'] . ': your concern about ' . $a['title'] . ' was reviewed and the score stays as is.', '#/class/' . $cls['id'] . '/concerns');
            }
        });
        ok();
    }

    default:
        fail('Unknown action', 404);
}
