<?php
defined('TRACE_API') or exit;

/**
 * Tamper-evident audit trail.
 *
 * Every grade change is appended to audit_log. Each row stores the SHA-256 of
 * its own contents plus the previous row's hash, so editing or deleting any row
 * breaks the chain. audit_head remembers the newest row, which exposes a
 * deleted tail. audit_verify() additionally checks that every stored score
 * matches its last logged value (a score changed straight in the database
 * without a log entry shows up as "unlogged").
 */

const TRACE_GENESIS = '0000000000000000000000000000000000000000000000000000000000000000';

/** The exact bytes that are hashed for one entry. */
function audit_payload(array $e): string
{
    return json_encode([
        (int) $e['n'],
        (int) $e['at'],
        (string) $e['classId'],
        $e['assessmentId'] ?? null,
        $e['studentId'] ?? null,
        (string) $e['action'],
        score_str($e['oldValue'] ?? null),
        score_str($e['newValue'] ?? null),
        (string) $e['by'],
        (string) ($e['reason'] ?? ''),
        $e['concernId'] ?? null,
        (string) $e['prev'],
    ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
}

function audit_hash(array $e): string
{
    return hash('sha256', audit_payload($e));
}

function audit_row_to_entry(array $r): array
{
    return [
        'n'            => (int) $r['n'],
        'at'           => (int) $r['at'],
        'classId'      => $r['class_id'],
        'assessmentId' => $r['assessment_id'],
        'studentId'    => $r['student_id'],
        'action'       => $r['action'],
        'oldValue'     => num_out($r['old_value']),
        'newValue'     => num_out($r['new_value']),
        'by'           => $r['by_user'],
        'byName'       => $r['by_name'],
        'reason'       => $r['reason'],
        'concernId'    => $r['concern_id'],
        'prev'         => $r['prev_hash'],
        'hash'         => $r['hash'],
    ];
}

function audit_insert(PDO $db, array $e): void
{
    db_exec(
        $db,
        'INSERT INTO audit_log (n, at, class_id, assessment_id, student_id, action, old_value, new_value, by_user, by_name, reason, concern_id, prev_hash, hash)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [
            $e['n'], $e['at'], $e['classId'], $e['assessmentId'], $e['studentId'], $e['action'],
            score_str($e['oldValue']), score_str($e['newValue']), $e['by'], $e['byName'], $e['reason'],
            $e['concernId'], $e['prev'], $e['hash'],
        ]
    );
}

/**
 * Append one entry. MUST be called inside a transaction: it locks the head row,
 * so concurrent writers queue up and the chain never forks.
 * $o: classId, action, by, [assessmentId, studentId, oldValue, newValue, reason, concernId, at]
 */
function audit_append(PDO $db, array $o): array
{
    $head = db_one($db, 'SELECT last_n, last_hash FROM audit_head WHERE id = 1 FOR UPDATE');
    if (!$head) {
        error_log('TRACE: audit_head row is missing. Run scripts/install.php.');
        fail('Something went wrong. Please try again.', 500);
    }
    $by = db_one($db, 'SELECT name FROM users WHERE id = ?', [$o['by']]);
    $e = [
        'n'            => (int) $head['last_n'] + 1,
        'at'           => (int) ($o['at'] ?? now_ms()),
        'classId'      => $o['classId'],
        'assessmentId' => $o['assessmentId'] ?? null,
        'studentId'    => $o['studentId'] ?? null,
        'action'       => $o['action'],
        'oldValue'     => $o['oldValue'] ?? null,
        'newValue'     => $o['newValue'] ?? null,
        'by'           => $o['by'],
        'byName'       => $by ? $by['name'] : 'Unknown',
        'reason'       => (string) ($o['reason'] ?? ''),
        'concernId'    => $o['concernId'] ?? null,
        'prev'         => $head['last_hash'],
    ];
    $e['hash'] = audit_hash($e);
    audit_insert($db, $e);
    db_exec($db, 'UPDATE audit_head SET last_n = ?, last_hash = ? WHERE id = 1', [$e['n'], $e['hash']]);
    return $e;
}

/** Seeding only: write a whole, already time-ordered list as a fresh chain. */
function audit_write_chain(PDO $db, array $entries): void
{
    $prev = TRACE_GENESIS;
    $n = 0;
    foreach ($entries as $e) {
        $n++;
        $e['n'] = $n;
        $e['prev'] = $prev;
        $e['hash'] = audit_hash($e);
        audit_insert($db, $e);
        $prev = $e['hash'];
    }
    db_exec($db, 'UPDATE audit_head SET last_n = ?, last_hash = ? WHERE id = 1', [$n, $prev]);
}

/**
 * Recompute the whole chain and compare stored scores with the log.
 * Each problem: type (order|chain|hash|head|unlogged), msg, n, classId, assessmentId, studentId.
 */
function audit_verify(PDO $db): array
{
    $rows = db_all($db, 'SELECT * FROM audit_log ORDER BY n ASC');
    $prev = TRACE_GENESIS;
    $problems = [];
    $last = [];
    foreach ($rows as $i => $r) {
        $e = audit_row_to_entry($r);
        $ctx = ['n' => $e['n'], 'classId' => $e['classId'], 'assessmentId' => $e['assessmentId'], 'studentId' => $e['studentId']];
        if ($e['n'] !== $i + 1) {
            $problems[] = ['type' => 'order', 'msg' => 'Entry number out of sequence (an entry may have been removed).'] + $ctx;
        }
        if ($e['prev'] !== $prev) {
            $problems[] = ['type' => 'chain', 'msg' => 'Link to the previous entry is broken.'] + $ctx;
        }
        if (!hash_equals(audit_hash($e), (string) $e['hash'])) {
            $problems[] = ['type' => 'hash', 'msg' => 'Entry contents were edited after it was recorded.'] + $ctx;
        }
        $prev = $e['hash'];
        if ($e['assessmentId'] && $e['studentId']) {
            $last[$e['assessmentId'] . '|' . $e['studentId']] = $e;
        }
    }

    $head = db_one($db, 'SELECT last_n, last_hash FROM audit_head WHERE id = 1');
    if (!$head || $head['last_hash'] !== $prev || (int) $head['last_n'] !== count($rows)) {
        $problems[] = ['type' => 'head', 'msg' => 'The newest log entries are missing.', 'n' => count($rows), 'classId' => null, 'assessmentId' => null, 'studentId' => null];
    }

    $seen = [];
    $scoreRows = db_all($db, 'SELECT s.assessment_id, s.student_id, s.value, a.class_id FROM scores s JOIN assessments a ON a.id = s.assessment_id');
    foreach ($scoreRows as $s) {
        $k = $s['assessment_id'] . '|' . $s['student_id'];
        $seen[$k] = true;
        $le = $last[$k] ?? null;
        if (!$le || score_str($le['newValue']) !== score_str($s['value'])) {
            $problems[] = [
                'type' => 'unlogged', 'n' => $le ? $le['n'] : null, 'classId' => $s['class_id'],
                'assessmentId' => $s['assessment_id'], 'studentId' => $s['student_id'],
                'msg' => 'Stored score (' . score_str($s['value']) . ') does not match the last logged value' . ($le ? ' (' . score_str($le['newValue']) . ').' : ' (no entry).'),
            ];
        }
    }
    foreach ($last as $k => $le) {
        if (!isset($seen[$k]) && $le['newValue'] !== null) {
            $problems[] = [
                'type' => 'unlogged', 'n' => $le['n'], 'classId' => $le['classId'],
                'assessmentId' => $le['assessmentId'], 'studentId' => $le['studentId'],
                'msg' => 'A logged score was removed without a log entry.',
            ];
        }
    }

    return ['ok' => count($problems) === 0, 'checked' => count($rows), 'head' => $prev, 'problems' => $problems];
}
