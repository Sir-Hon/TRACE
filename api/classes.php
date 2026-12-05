<?php
// Classes, graded items and grading setup. All POST with a JSON body.
//   ?action=create       { code, title, section }                      you become the instructor
//   ?action=join         { code }                                      you become a student
//   ?action=leave        { classId }
//   ?action=add_item     { classId, componentId, title, max, due? }    instructor only
//   ?action=remove_item  { classId, assessmentId }                     instructor only, only if no scores yet
//   ?action=setup        { classId, components:[{id?,name,weight}], passing }   instructor only
require __DIR__ . '/config.php';
set_api_headers();
require_method('POST');
$user = require_login();
$db = getDB();
$b = json_body();
$uid = $user['id'];
$action = (string) ($_GET['action'] ?? '');

switch ($action) {
    case 'create': {
        $code = mb_strtoupper(clean_line(body_str($b, 'code'), 40));
        $title = clean_line(body_str($b, 'title'), 120);
        $section = clean_line(body_str($b, 'section'), 60);
        if ($code === '') fail('Enter a subject code, e.g. HCI.');
        if (mb_strlen($code) > 12) fail('Subject code is too long.');
        $count = (int) db_one($db, 'SELECT COUNT(*) AS c FROM classes WHERE teacher_id = ?', [$uid])['c'];
        if ($count >= 40) fail('You have reached the limit of 40 classes.');
        $cls = db_tx($db, function () use ($db, $uid, $code, $title, $section) {
            return create_class_row($db, $uid, $code, $title !== '' ? $title : $code, $section, default_components());
        });
        ok(['classId' => $cls['id'], 'code' => $cls['code'], 'joinCode' => $cls['join_code']]);
    }

    case 'join': {
        $code = strtoupper(preg_replace('/\s+/', '', body_str($b, 'code')));
        if ($code === '') fail('Enter the class code from your instructor.');
        $key = rate_key('join', $uid);
        rate_guard($db, $key, 15, 600);
        $cls = preg_match('/^[A-Z0-9]{6}$/', $code) ? db_one($db, 'SELECT * FROM classes WHERE join_code = ?', [$code]) : null;
        if (!$cls) {
            rate_hit($db, $key);
            fail('No class found with that code.', 404);
        }
        if ($cls['teacher_id'] === $uid) fail('You created this class, so you already manage it.');
        db_tx($db, function () use ($db, $cls, $uid, $user) {
            if (is_enrolled($db, $cls['id'], $uid)) fail('You already joined ' . $cls['code'] . '.', 409);
            db_exec($db, 'INSERT INTO enrollments (class_id, student_id, joined_at) VALUES (?,?,?)', [$cls['id'], $uid, now_ms()]);
            notify($db, $cls['teacher_id'], $user['name'] . ' joined ' . $cls['code'] . '.', '#/class/' . $cls['id'] . '/people');
        });
        ok(['classId' => $cls['id'], 'code' => $cls['code']]);
    }

    case 'leave': {
        $classId = body_str($b, 'classId');
        db_exec($db, 'DELETE FROM enrollments WHERE class_id = ? AND student_id = ?', [$classId, $uid]);
        ok();
    }

    case 'add_item': {
        $classId = body_str($b, 'classId');
        $title = clean_line(body_str($b, 'title'), 80);
        $max = parse_num($b['max'] ?? null);
        $componentId = body_str($b, 'componentId');
        $due = $b['due'] ?? null;
        if ($title === '') fail('Give the item a title.');
        if ($max === null || !($max > 0) || $max > 1000) fail('Maximum points must be a number above 0.');
        $max = round1($max);
        if ($due !== null) {
            $dn = parse_num($due);
            if ($dn === null || $dn < 0 || $dn > 4102444800000) fail('That due date is not valid.');
            $due = (int) $dn;
        }
        $item = db_tx($db, function () use ($db, $classId, $uid, $title, $max, $componentId, $due) {
            $cls = require_teacher_of($db, $classId, $uid, 'Only the class instructor can add graded items.', true);
            $comp = db_one($db, 'SELECT * FROM components WHERE id = ? AND class_id = ?', [$componentId, $classId]);
            if (!$comp) fail('Choose a grading component.');
            if (db_one($db, 'SELECT 1 AS x FROM assessments WHERE class_id = ? AND title = ?', [$classId, $title])) fail('An item with that title already exists.', 409);
            $id = new_id('a');
            db_exec(
                $db,
                'INSERT INTO assessments (id, class_id, component_id, title, max_points, due_at, created_at) VALUES (?,?,?,?,?,?,?)',
                [$id, $classId, $componentId, $title, score_str($max), $due, now_ms()]
            );
            audit_append($db, [
                'classId' => $classId, 'action' => 'setup', 'by' => $uid,
                'reason' => 'Added graded item "' . $title . '" (' . fmt_num($max) . ' pts) under ' . $comp['name'] . '.',
            ]);
            return $id;
        });
        ok(['assessmentId' => $item]);
    }

    case 'remove_item': {
        $classId = body_str($b, 'classId');
        $aid = body_str($b, 'assessmentId');
        db_tx($db, function () use ($db, $classId, $aid, $uid) {
            require_teacher_of($db, $classId, $uid, 'Only the class instructor can remove graded items.', true);
            $a = db_one($db, 'SELECT * FROM assessments WHERE id = ? AND class_id = ?', [$aid, $classId]);
            if (!$a) fail('Unknown graded item.', 404);
            if (db_one($db, 'SELECT 1 AS x FROM scores WHERE assessment_id = ? LIMIT 1', [$aid])) {
                fail('This item already has recorded scores, so it can no longer be removed. Grades are never silently deleted.', 409);
            }
            if (db_one($db, 'SELECT 1 AS x FROM concerns WHERE assessment_id = ? LIMIT 1', [$aid])) {
                fail('A student has raised a concern about this item, so it can no longer be removed.', 409);
            }
            db_exec($db, 'DELETE FROM assessments WHERE id = ?', [$aid]);
            audit_append($db, ['classId' => $classId, 'action' => 'setup', 'by' => $uid, 'reason' => 'Removed empty graded item "' . $a['title'] . '".']);
        });
        ok();
    }

    case 'setup': {
        $classId = body_str($b, 'classId');
        $incoming = isset($b['components']) && is_array($b['components']) ? array_values($b['components']) : [];
        $passing = parse_num($b['passing'] ?? null);
        if (!$incoming) fail('Add at least one grading component.');
        if (count($incoming) > 12) fail('A class can have at most 12 grading components.');
        $comps = [];
        foreach ($incoming as $c) {
            $c = is_array($c) ? $c : [];
            $name = clean_line($c['name'] ?? '', 40);
            $w = parse_num($c['weight'] ?? null);
            if ($name === '') fail('Every component needs a name.');
            if ($w === null || $w < 0 || $w > 100) fail('Weights must be between 0 and 100.');
            $comps[] = ['id' => is_string($c['id'] ?? null) ? $c['id'] : '', 'name' => $name, 'weight' => round1($w)];
        }
        $sum = 0.0;
        foreach ($comps as $c) $sum += $c['weight'];
        if (round1($sum) !== 100.0) fail('Component weights must add up to exactly 100%.');
        $names = array_map(function ($c) { return mb_strtolower($c['name']); }, $comps);
        if (count($names) !== count(array_unique($names))) fail('Component names must be different.');
        if ($passing === null || !($passing > 0 && $passing <= 100)) fail('Passing mark must be between 1 and 100.');
        $passing = round1($passing);

        db_tx($db, function () use ($db, $classId, $uid, $comps, $passing) {
            $cls = require_teacher_of($db, $classId, $uid, 'Only the class instructor can change grading setup.', true);
            $old = [];
            foreach (db_all($db, 'SELECT * FROM components WHERE class_id = ? ORDER BY position, id', [$classId]) as $o) {
                $old[$o['id']] = $o;
            }
            $keep = [];
            foreach ($comps as $c) {
                if ($c['id'] !== '' && isset($old[$c['id']])) $keep[$c['id']] = true;
            }
            $removed = [];
            foreach ($old as $id => $o) {
                if (!isset($keep[$id])) $removed[] = $o;
            }
            foreach ($removed as $r) {
                if (db_one($db, 'SELECT 1 AS x FROM assessments WHERE component_id = ? LIMIT 1', [$r['id']])) {
                    fail('"' . $r['name'] . '" still has graded items, so it cannot be removed.', 409);
                }
            }
            $changes = [];
            foreach ($comps as $c) {
                if ($c['id'] === '' || !isset($old[$c['id']])) {
                    $changes[] = 'added ' . $c['name'] . ' (' . fmt_num($c['weight']) . '%)';
                } else {
                    $o = $old[$c['id']];
                    if (round1($o['weight']) !== $c['weight']) $changes[] = $o['name'] . ' weight ' . fmt_num($o['weight']) . '% -> ' . fmt_num($c['weight']) . '%';
                    if ($o['name'] !== $c['name']) $changes[] = 'renamed ' . $o['name'] . ' to ' . $c['name'];
                }
            }
            foreach ($removed as $r) $changes[] = 'removed ' . $r['name'];
            if (round1($cls['passing']) !== $passing) $changes[] = 'passing mark ' . fmt_num($cls['passing']) . '% -> ' . fmt_num($passing) . '%';
            if (!$changes) return;

            foreach ($removed as $r) {
                db_exec($db, 'DELETE FROM components WHERE id = ?', [$r['id']]);
            }
            foreach ($comps as $i => $c) {
                if ($c['id'] !== '' && isset($old[$c['id']])) {
                    db_exec($db, 'UPDATE components SET name = ?, weight = ?, position = ? WHERE id = ?', [$c['name'], score_str($c['weight']), $i, $c['id']]);
                } else {
                    db_exec($db, 'INSERT INTO components (id, class_id, name, weight, position) VALUES (?,?,?,?,?)', [new_id('k'), $classId, $c['name'], score_str($c['weight']), $i]);
                }
            }
            db_exec($db, 'UPDATE classes SET passing = ? WHERE id = ?', [score_str($passing), $classId]);
            $summary = implode('; ', $changes);
            audit_append($db, ['classId' => $classId, 'action' => 'setup', 'by' => $uid, 'reason' => 'Grading setup changed: ' . $summary . '.']);
            foreach (db_all($db, 'SELECT student_id FROM enrollments WHERE class_id = ?', [$classId]) as $s) {
                notify($db, $s['student_id'], $cls['code'] . ': the grading setup was updated (' . $summary . ').', '#/class/' . $classId . '/standing');
            }
        });
        ok();
    }

    default:
        fail('Unknown action', 404);
}
