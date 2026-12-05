<?php
// GET proof.php?id=<concernId> — the proof file for a concern.
// Only the student who filed it and the instructor of that class may open it.
require __DIR__ . '/config.php';
require_method('GET');
$user = require_login();
$db = getDB();

$id = (string) ($_GET['id'] ?? '');
$row = db_one(
    $db,
    'SELECT p.name, p.mime, p.bytes, c.student_id, cl.teacher_id
     FROM concern_proofs p
     JOIN concerns c ON c.id = p.concern_id
     JOIN classes cl ON cl.id = c.class_id
     WHERE p.concern_id = ?',
    [$id]
);
if (!$row || ($row['student_id'] !== $user['id'] && $row['teacher_id'] !== $user['id'])) {
    set_api_headers();
    fail('Not found', 404);
}
$mime = in_array($row['mime'], ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf'], true) ? $row['mime'] : 'application/octet-stream';
$bytes = is_resource($row['bytes']) ? stream_get_contents($row['bytes']) : (string) $row['bytes'];
$safeName = preg_replace('/[^A-Za-z0-9._-]+/', '_', (string) $row['name']) ?: 'proof';

while (ob_get_level() > 0) {
    ob_end_clean();
}
header('Content-Type: ' . $mime);
header('Content-Length: ' . strlen($bytes));
header('Content-Disposition: ' . ($mime === 'application/pdf' ? 'attachment' : 'inline') . '; filename="' . $safeName . '"');
header('X-Content-Type-Options: nosniff');
header("Content-Security-Policy: default-src 'none'; sandbox");
header('Cache-Control: private, no-store');
echo $bytes;
exit;
