<?php
// Demo tools. Disabled unless the server runs with TRACE_DEMO=1 (never turn that on in production).
//   POST demo.php?action=tamper  change one score behind the audit log's back (to show detection)
//   POST demo.php?action=reset   wipe everything and restore the sample data
require __DIR__ . '/config.php';
set_api_headers();
require_method('POST');
$user = require_login();
if (!TRACE_DEMO) {
    fail('Demo tools are turned off on this server.', 403);
}
$db = getDB();
$action = (string) ($_GET['action'] ?? '');

switch ($action) {
    case 'tamper': {
        $rows = db_all(
            $db,
            'SELECT s.assessment_id, s.student_id, s.value, a.title, a.max_points
             FROM scores s JOIN assessments a ON a.id = s.assessment_id JOIN classes c ON c.id = a.class_id
             WHERE c.teacher_id = ?',
            [$user['id']]
        );
        if (!$rows) fail('You need at least one recorded grade in a class you teach.');
        $r = $rows[array_rand($rows)];
        $old = (float) $r['value'];
        $max = (float) $r['max_points'];
        $new = min($max, $old + 5) === $old ? max(0.0, $old - 5) : min($max, $old + 5);
        // Deliberately bypasses the audit log, exactly like someone editing the database by hand.
        db_exec($db, 'UPDATE scores SET value = ? WHERE assessment_id = ? AND student_id = ?', [score_str($new), $r['assessment_id'], $r['student_id']]);
        ok(['title' => $r['title'], 'from' => $old, 'to' => $new]);
    }

    case 'reset': {
        require_once __DIR__ . '/lib/seed.php';
        seed_demo($db);
        destroy_session();
        ok();
    }

    default:
        fail('Unknown action', 404);
}
