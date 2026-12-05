<?php
defined('TRACE_API') or exit;

/**
 * Sample data for demos (TRACE_DEMO=1 only). Three classes, nine accounts, a believable
 * history with corrections and concerns, and a correctly chained audit log.
 * All demo accounts use the password "trace123".
 */

const SEED_DAY = 86400000;

/** Delete every row, children first. Keeps the schema. */
function wipe_all_data(PDO $db): void
{
    foreach (['concern_proofs', 'concerns', 'notifications', 'rate_events', 'scores', 'audit_log', 'assessments', 'components', 'enrollments', 'classes', 'users'] as $t) {
        $db->exec('DELETE FROM `' . $t . '`');
    }
    db_exec($db, 'UPDATE audit_head SET last_n = 0, last_hash = ? WHERE id = 1', [TRACE_GENESIS]);
}

function seed_demo(PDO $db): void
{
    db_tx($db, function () use ($db) {
        wipe_all_data($db);
        $t0 = now_ms();
        $at = function (float $daysAgo) use ($t0): int { return (int) ($t0 - $daysAgo * SEED_DAY); };
        $pwHash = password_hash('trace123', PASSWORD_DEFAULT);

        $mkUser = function (string $name, string $idNumber) use ($db, $pwHash, $at): array {
            $email = preg_replace('/\s+/', '.', trim(preg_replace('/[^a-z ]/', '', strtolower($name)))) . '@ctu.edu.ph';
            $u = ['id' => new_id('u'), 'name' => $name, 'id_number' => $idNumber, 'email' => $email];
            db_exec($db, 'INSERT INTO users (id, id_number, email, name, pw_hash, created_at) VALUES (?,?,?,?,?,?)', [$u['id'], $idNumber, $email, $name, $pwHash, $at(60)]);
            return $u;
        };

        $maria = $mkUser('Maria Santos', 'T-2019-014');
        $ramon = $mkUser('Ramon Bautista', 'T-2016-052');
        $names = ['Ashton Notarte', 'Jamie Cruz', 'Kyla Ramos', 'Paolo Mendoza', 'Bea Villanueva', 'Carlo Reyes', 'Dana Lopez', 'Miguel Tan'];
        $S = [];
        foreach ($names as $i => $n) {
            $S[] = $mkUser($n, sprintf('2023-%05d', 142 + $i));
        }

        $log = [];      // audit entries (time-ordered and chained at the end)
        $cur = [];      // current score per "assessmentId|studentId"

        $mkClass = function (array $teacher, string $code, string $title, string $section, string $joinCode, string $color, array $comps, array $students, float $daysAgo = 58) use ($db, $at): array {
            $cls = create_class_row($db, $teacher['id'], $code, $title, $section, $comps, $joinCode, $color, 75.0, $at($daysAgo));
            $cls['comp'] = [];
            foreach (db_all($db, 'SELECT id, name FROM components WHERE class_id = ?', [$cls['id']]) as $c) {
                $cls['comp'][$c['name']] = $c['id'];
            }
            foreach ($students as $s) {
                db_exec($db, 'INSERT INTO enrollments (class_id, student_id, joined_at) VALUES (?,?,?)', [$cls['id'], $s['id'], $at($daysAgo)]);
            }
            return $cls;
        };
        $mkAssess = function (array $cls, string $comp, string $title, float $max, ?float $dueDays, float $createdDays) use ($db, $at, $t0): array {
            $a = ['id' => new_id('a'), 'class_id' => $cls['id'], 'title' => $title, 'max' => $max];
            db_exec(
                $db,
                'INSERT INTO assessments (id, class_id, component_id, title, max_points, due_at, created_at) VALUES (?,?,?,?,?,?,?)',
                [$a['id'], $cls['id'], $cls['comp'][$comp], $title, score_str($max), $dueDays === null ? null : (int) ($t0 + $dueDays * SEED_DAY), $at($createdDays)]
            );
            return $a;
        };
        // Write a score now and queue its audit entry.
        $score = function (array $cls, array $a, array $student, float $value, float $daysAgo, string $by, string $action, string $reason, ?string $concernId = null) use ($db, $at, &$log, &$cur): void {
            $key = $a['id'] . '|' . $student['id'];
            $old = $cur[$key] ?? null;
            $cur[$key] = $value;
            $when = $at($daysAgo);
            db_exec(
                $db,
                'INSERT INTO scores (assessment_id, student_id, value, updated_at) VALUES (?,?,?,?)
                 ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at = VALUES(updated_at)',
                [$a['id'], $student['id'], score_str($value), $when]
            );
            $name = db_one($db, 'SELECT name FROM users WHERE id = ?', [$by])['name'];
            $log[] = [
                'at' => $when, 'classId' => $cls['id'], 'assessmentId' => $a['id'], 'studentId' => $student['id'], 'action' => $action,
                'oldValue' => $old, 'newValue' => $value, 'by' => $by, 'byName' => $name, 'reason' => $reason, 'concernId' => $concernId,
            ];
        };
        $setupLog = function (array $cls, string $by, float $daysAgo, string $reason) use ($db, $at, &$log): void {
            $log[] = [
                'at' => $at($daysAgo), 'classId' => $cls['id'], 'assessmentId' => null, 'studentId' => null, 'action' => 'setup',
                'oldValue' => null, 'newValue' => null, 'by' => $by, 'byName' => db_one($db, 'SELECT name FROM users WHERE id = ?', [$by])['name'],
                'reason' => $reason, 'concernId' => null,
            ];
        };
        $initial = function (array $cls, array $a, array $student, $value, float $daysAgo, ?string $by = null) use ($score): void {
            if ($value === null) return;
            $score($cls, $a, $student, (float) $value, $daysAgo, $by ?? $cls['teacher_id'], 'recorded', 'Initial entry');
        };
        $concern = function (array $cls, array $a, array $student, string $reason, float $filedDaysAgo, float $scoreAtFiling, ?array $decision = null) use ($db, $at): string {
            $id = new_id('q');
            db_exec(
                $db,
                "INSERT INTO concerns (id, class_id, student_id, assessment_id, reason, status, score_at_filing, created_at, decided_by, decided_by_name, decided_at, decision_reason, decision_old, decision_new)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                [
                    $id, $cls['id'], $student['id'], $a['id'], $reason, $decision ? $decision['outcome'] : 'pending', score_str($scoreAtFiling), $at($filedDaysAgo),
                    $decision['by'] ?? null, $decision['byName'] ?? null, $decision ? $at($decision['daysAgo']) : null,
                    $decision['reason'] ?? null, score_str($decision['old'] ?? null), score_str($decision['new'] ?? null),
                ]
            );
            return $id;
        };

        /* ---- HCI (Prof. Santos) ---- */
        $hci = $mkClass($maria, 'HCI', 'Human-Computer Interaction', 'BSIT 3A', 'H7K2QM', '#0d9488',
            [['Quiz', 25], ['Projects', 25], ['Oral Recitation', 15], ['Midterm Exam', 35]], $S);
        $hq1 = $mkAssess($hci, 'Quiz', 'Quiz 1', 20, -35, 58);
        $hq2 = $mkAssess($hci, 'Quiz', 'Quiz 2', 20, -21, 56);
        $hq3 = $mkAssess($hci, 'Quiz', 'Quiz 3', 25, -9, 40);
        $hp1 = $mkAssess($hci, 'Projects', 'Project 1 - Paper Prototype', 50, -28, 55);
        $hp2 = $mkAssess($hci, 'Projects', 'Project 2 - Usability Test', 100, 6, 20);
        $hr1 = $mkAssess($hci, 'Oral Recitation', 'Recitation 1', 10, -30, 55);
        $hr2 = $mkAssess($hci, 'Oral Recitation', 'Recitation 2', 10, -16, 40);
        $hr3 = $mkAssess($hci, 'Oral Recitation', 'Recitation 3', 10, -2, 20);
        $hm = $mkAssess($hci, 'Midterm Exam', 'Midterm Exam', 100, -12, 30);
        $data = [
            'q1' => [18, 15, 19, 12, 17, 14, 20, 11], 'q2' => [17, 16, 13, 10, 13, 13, 19, 12], 'q3' => [22, 18, 24, 15, 20, 16, 23, 14],
            'p1' => [44, 40, 48, 35, 42, 38, 47, 33], 'r1' => [4, 8, 9, 6, 7, 5, 10, 6], 'r2' => [3, 7, 8, 5, 8, 6, 9, 5],
            'r3' => [3, 8, null, null, 8, null, 9, 6], 'm' => [60, 78, 92, 66, 80, 70, 95, 64],
        ];
        foreach ($S as $i => $s) {
            $initial($hci, $hq1, $s, $data['q1'][$i], 35);
            $initial($hci, $hq2, $s, $data['q2'][$i], 21);
            $initial($hci, $hq3, $s, $data['q3'][$i], 9);
            $initial($hci, $hp1, $s, $data['p1'][$i], 28);
            $initial($hci, $hr1, $s, $data['r1'][$i], 30);
            $initial($hci, $hr2, $s, $data['r2'][$i], 16);
            $initial($hci, $hr3, $s, $data['r3'][$i], 2);
            $initial($hci, $hm, $s, $data['m'][$i], 12);
        }
        // Kyla: participation credit added later (a normal logged change).
        $score($hci, $hr2, $S[2], 9, 15, $maria['id'], 'changed', 'Late participation credit added after consultation.');
        // Bea's concern on Quiz 2 -> approved and corrected.
        $why = 'Item 7 accepted per the answer key. +2 points.';
        $c1 = $concern($hci, $hq2, $S[4], 'Item 7 was marked wrong, but the answer key accepts both options. Please re-check my paper.', 19, 13,
            ['outcome' => 'approved', 'by' => $maria['id'], 'byName' => $maria['name'], 'daysAgo' => 18, 'reason' => $why, 'old' => 13, 'new' => 15]);
        $score($hci, $hq2, $S[4], 15, 18, $maria['id'], 'corrected', $why, $c1);
        // Paolo's concern on Quiz 3 -> rejected.
        $concern($hci, $hq3, $S[3], 'I think my essay answer deserved more points because I answered every part of the question.', 7, 15,
            ['outcome' => 'rejected', 'by' => $maria['id'], 'byName' => $maria['name'], 'daysAgo' => 6,
             'reason' => 'Rubric reviewed: the answer missed the required usability heuristic. Score stands.', 'old' => 15, 'new' => null]);
        // Jamie's pending concern on Project 1.
        $concern($hci, $hp1, $S[1], 'My group submitted the revised wireframes on time, but my score seems to count only the first draft. Attached is the submission receipt.', 1, 40);

        /* ---- CC 316 (Prof. Santos) ---- */
        $cc = $mkClass($maria, 'CC 316', 'Information Management', 'BSIT 3A', 'C3X9PD', '#2563eb',
            [['Quizzes', 30], ['Activities', 30], ['Prelim Exam', 40]], array_slice($S, 0, 4), 57.9);
        $cq1 = $mkAssess($cc, 'Quizzes', 'Quiz 1', 30, -40, 58);
        $cq2 = $mkAssess($cc, 'Quizzes', 'Quiz 2', 30, -25, 50);
        $ca1 = $mkAssess($cc, 'Activities', 'Activity 1', 50, -32, 55);
        $ca2 = $mkAssess($cc, 'Activities', 'Activity 2', 50, -18, 40);
        $ce = $mkAssess($cc, 'Prelim Exam', 'Prelim Exam', 100, -14, 30);
        $ccd = [[27, 24, 28, 20], [26, 21, 27, 18], [46, 41, 45, 36], [48, 40, 44, 38], [91, 82, 88, 71]];
        foreach (array_slice($S, 0, 4) as $i => $s) {
            $initial($cc, $cq1, $s, $ccd[0][$i], 40);
            $initial($cc, $cq2, $s, $ccd[1][$i], 25);
            $initial($cc, $ca1, $s, $ccd[2][$i], 32);
            $initial($cc, $ca2, $s, $ccd[3][$i], 18);
            $initial($cc, $ce, $s, $ccd[4][$i], 14);
        }

        /* ---- PC 224 (Engr. Bautista) ---- */
        $pc = $mkClass($ramon, 'PC 224', 'Network Fundamentals', 'BSIT 3A', 'P2R5TW', '#7c3aed',
            [['Quizzes', 20], ['Laboratory', 30], ['Exams', 50]], [$S[0], $S[6]], 57.8);
        $pq1 = $mkAssess($pc, 'Quizzes', 'Quiz 1', 20, -33, 58);
        $pq2 = $mkAssess($pc, 'Quizzes', 'Quiz 2', 20, -19, 45);
        $pl1 = $mkAssess($pc, 'Laboratory', 'Lab 1 - Subnetting', 100, -26, 50);
        $pe = $mkAssess($pc, 'Exams', 'Midterm Exam', 100, -10, 30);
        foreach ([$S[0], $S[6]] as $i => $s) {
            $initial($pc, $pq1, $s, [16, 19][$i], 33, $ramon['id']);
            $initial($pc, $pq2, $s, [12, 18][$i], 19, $ramon['id']);
            $initial($pc, $pl1, $s, [85, 93][$i], 26, $ramon['id']);
            $initial($pc, $pe, $s, [78, 90][$i], 10, $ramon['id']);
        }
        $setupLog($pc, $ramon['id'], 1, 'Grading setup changed: Laboratory weight 40% -> 30%; Exams weight 40% -> 50%.');

        /* ---- notifications (a few recent, unread) ---- */
        $note = function (array $user, float $daysAgo, string $text, string $link, bool $read) use ($db, $at): void {
            db_exec($db, 'INSERT INTO notifications (id, user_id, text, link, at, is_read) VALUES (?,?,?,?,?,?)', [new_id('n'), $user['id'], $text, $link, $at($daysAgo), $read ? 1 : 0]);
        };
        $note($S[0], 12, 'HCI: Midterm Exam was recorded - 60/100.', '#/class/' . $hci['id'] . '/standing', true);
        $note($S[0], 2, 'HCI: Recitation 3 was recorded - 3/10.', '#/class/' . $hci['id'] . '/standing', false);
        $note($S[0], 1, 'PC 224: the grading setup was updated (Laboratory weight 40% -> 30%; Exams weight 40% -> 50%).', '#/class/' . $pc['id'] . '/standing', false);
        $note($maria, 1, 'Jamie Cruz sent a grade concern about Project 1 - Paper Prototype (HCI).', '#/class/' . $hci['id'] . '/concerns', false);
        $note($maria, 1, 'Reminder: Recitation 3 (HCI) was due 2 days ago and 3 students have no score yet.', '#/class/' . $hci['id'] . '/gradebook', false);
        $note($maria, 6, 'Paolo Mendoza sent a grade concern about Quiz 3 (HCI).', '#/class/' . $hci['id'] . '/concerns', true);

        // Entries were queued class by class; a real log is strictly chronological.
        usort($log, function ($a, $b) { return $a['at'] <=> $b['at']; });
        audit_write_chain($db, $log);
    });
}
