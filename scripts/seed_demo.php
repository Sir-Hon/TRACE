<?php
// Wipe ALL data and reload the sample classes, accounts and grades.
//   TRACE_DEMO=1 php scripts/seed_demo.php
// Refuses to run unless TRACE_DEMO is on, so it cannot erase a real database by accident.
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}
require __DIR__ . '/../api/config.php';
if (!TRACE_DEMO) {
    fwrite(STDERR, "Refusing to run: this deletes every record. Set TRACE_DEMO=1 if you really want sample data.\n");
    exit(1);
}
require_once __DIR__ . '/../api/lib/seed.php';
seed_demo(getDB());
echo "Demo data loaded. Sign in with maria.santos@ctu.edu.ph or ashton.notarte@ctu.edu.ph (password trace123).\n";
