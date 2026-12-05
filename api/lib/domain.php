<?php
defined('TRACE_API') or exit;

const TRACE_COLORS = ['#0d9488', '#2563eb', '#7c3aed', '#db2777', '#ea580c', '#0891b2', '#65a30d', '#b45309'];
const TRACE_JOIN_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** 25 -> "25", 12.5 -> "12.5" (how numbers appear in log and notification text). */
function fmt_num($v): string
{
    $s = number_format((float) $v, 1, '.', '');
    return rtrim(rtrim($s, '0'), '.');
}

/** Notify a user. $link is an in-app hash route such as "#/class/c_x/standing". */
function notify(PDO $db, string $userId, string $text, string $link = '', ?int $at = null): void
{
    db_exec(
        $db,
        'INSERT INTO notifications (id, user_id, text, link, at, is_read) VALUES (?,?,?,?,?,0)',
        [new_id('n'), $userId, mb_substr($text, 0, 500), mb_substr($link, 0, 200), $at ?? now_ms()]
    );
}

function get_class_row(PDO $db, string $classId, bool $forUpdate = false): ?array
{
    return db_one($db, 'SELECT * FROM classes WHERE id = ?' . ($forUpdate ? ' FOR UPDATE' : ''), [$classId]);
}

/** The class if the user teaches it, otherwise fails. $lock = take a row lock for the rest of the transaction. */
function require_teacher_of(PDO $db, string $classId, string $userId, string $msg, bool $lock = false): array
{
    $cls = get_class_row($db, $classId, $lock);
    if (!$cls || $cls['teacher_id'] !== $userId) {
        fail($msg, 403);
    }
    return $cls;
}

function is_enrolled(PDO $db, string $classId, string $userId): bool
{
    return (bool) db_one($db, 'SELECT 1 AS x FROM enrollments WHERE class_id = ? AND student_id = ?', [$classId, $userId]);
}

function get_assessment(PDO $db, string $id): ?array
{
    return db_one($db, 'SELECT * FROM assessments WHERE id = ?', [$id]);
}

function get_score(PDO $db, string $assessmentId, string $studentId, bool $forUpdate = false): ?float
{
    $r = db_one(
        $db,
        'SELECT value FROM scores WHERE assessment_id = ? AND student_id = ?' . ($forUpdate ? ' FOR UPDATE' : ''),
        [$assessmentId, $studentId]
    );
    return $r ? (float) $r['value'] : null;
}

/**
 * Write one score and log it. Call inside a transaction, after locking the class.
 * $action: recorded | changed | corrected
 */
function apply_score(PDO $db, array $cls, array $assessment, string $studentId, float $value, string $by, string $action, string $reason, ?string $concernId = null, ?int $at = null): void
{
    $at = $at ?? now_ms();
    $old = get_score($db, $assessment['id'], $studentId, true);
    db_exec(
        $db,
        'INSERT INTO scores (assessment_id, student_id, value, updated_at) VALUES (?,?,?,?)
         ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at = VALUES(updated_at)',
        [$assessment['id'], $studentId, score_str($value), $at]
    );
    audit_append($db, [
        'classId' => $cls['id'], 'assessmentId' => $assessment['id'], 'studentId' => $studentId,
        'action' => $action, 'oldValue' => $old, 'newValue' => $value, 'by' => $by,
        'reason' => $reason, 'concernId' => $concernId, 'at' => $at,
    ]);
}

function default_components(): array
{
    return [['Quizzes', 25], ['Projects', 25], ['Oral Recitation', 15], ['Exams', 35]];
}

function insert_components(PDO $db, string $classId, array $pairs): array
{
    $ids = [];
    foreach (array_values($pairs) as $i => $p) {
        $id = new_id('k');
        db_exec($db, 'INSERT INTO components (id, class_id, name, weight, position) VALUES (?,?,?,?,?)', [$id, $classId, $p[0], score_str($p[1]), $i]);
        $ids[$p[0]] = $id;
    }
    return $ids;
}

function new_join_code(PDO $db): string
{
    $max = strlen(TRACE_JOIN_CHARS) - 1;
    for ($try = 0; $try < 30; $try++) {
        $code = '';
        for ($i = 0; $i < 6; $i++) {
            $code .= TRACE_JOIN_CHARS[random_int(0, $max)];
        }
        if (!db_one($db, 'SELECT 1 AS x FROM classes WHERE join_code = ?', [$code])) {
            return $code;
        }
    }
    fail('Could not generate a class code. Please try again.', 500);
}

/** Create a class and its components. Returns the class row. */
function create_class_row(PDO $db, string $teacherId, string $code, string $title, string $section, array $componentPairs, ?string $joinCode = null, ?string $color = null, float $passing = 75.0, ?int $at = null): array
{
    $id = new_id('c');
    $count = (int) (db_one($db, 'SELECT COUNT(*) AS c FROM classes WHERE teacher_id = ?', [$teacherId])['c'] ?? 0);
    $color = $color ?? TRACE_COLORS[$count % count(TRACE_COLORS)];
    $joinCode = $joinCode ?? new_join_code($db);
    db_exec(
        $db,
        'INSERT INTO classes (id, code, title, section, join_code, teacher_id, color, passing, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        [$id, $code, $title, $section, $joinCode, $teacherId, $color, score_str($passing), $at ?? now_ms()]
    );
    insert_components($db, $id, $componentPairs);
    return get_class_row($db, $id);
}
