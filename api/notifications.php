<?php
// POST notifications.php?action=read  { id? }   mark one (or all) of your notifications as read.
require __DIR__ . '/config.php';
set_api_headers();
require_method('POST');
$user = require_login();
$db = getDB();

if ((string) ($_GET['action'] ?? '') !== 'read') {
    fail('Unknown action', 404);
}
$id = body_str(json_body(), 'id');
if ($id !== '') {
    db_exec($db, 'UPDATE notifications SET is_read = 1 WHERE user_id = ? AND id = ?', [$user['id'], $id]);
} else {
    db_exec($db, 'UPDATE notifications SET is_read = 1 WHERE user_id = ?', [$user['id']]);
}
ok();
