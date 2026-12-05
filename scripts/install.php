<?php
// Create (or update) the TRACE tables. Idempotent: safe to run on every deploy.
//   php scripts/install.php
// Reads the DB_* environment variables (see api/config.php). With TRACE_DEMO=1 and an empty
// database it also loads the sample data.
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}
require __DIR__ . '/../api/config.php';

$db = null;
$attempts = (int) (getenv('INSTALL_WAIT_TRIES') ?: 40);
for ($i = 1; $i <= $attempts; $i++) {
    try {
        $db = getDB();
        break;
    } catch (ApiError $e) {
        fwrite(STDERR, "Waiting for the database ($i/$attempts)...\n");
        sleep(2);
    }
}
if (!$db) {
    fwrite(STDERR, "Could not connect to the database. Check DB_HOST, DB_USER, DB_PASS, DB_NAME and DB_PORT.\n");
    exit(1);
}

$sql = (string) file_get_contents(__DIR__ . '/../schema.sql');
$sql = preg_replace('/^\s*--.*$/m', '', $sql);
$statements = preg_split('/;\s*[\r\n]+/', $sql);
$ran = 0;
foreach ($statements as $stmt) {
    $stmt = trim($stmt, " \t\r\n;");
    if ($stmt === '') continue;
    $db->exec($stmt);
    $ran++;
}
echo "Schema ready ($ran statements).\n";

if (TRACE_DEMO) {
    $count = (int) db_one($db, 'SELECT COUNT(*) AS c FROM users')['c'];
    if ($count === 0) {
        require_once __DIR__ . '/../api/lib/seed.php';
        seed_demo($db);
        echo "Demo data loaded (password for every demo account: trace123).\n";
    }
}
