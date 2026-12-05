<?php
// Accounts and sessions.
//   GET  auth.php?action=me        who am I (also tells the login page whether demo mode is on)
//   POST auth.php?action=register  create an account and sign in
//   POST auth.php?action=login     sign in
//   POST auth.php?action=logout
//   POST auth.php?action=profile   change display name
//   POST auth.php?action=password  change password
require __DIR__ . '/config.php';
set_api_headers();

$action = (string) ($_GET['action'] ?? '');

/** Hash used to keep login timing the same when the account does not exist. */
function dummy_hash(): string
{
    static $h = null;
    if ($h === null) {
        $h = password_hash('trace-dummy-password', PASSWORD_DEFAULT);
    }
    return $h;
}

function begin_user_session(array $u, bool $remember): string
{
    start_session();
    session_regenerate_id(true);
    $_SESSION['uid'] = $u['id'];
    $_SESSION['remember'] = $remember;
    $_SESSION['last'] = time();
    $_SESSION['csrf'] = bin2hex(random_bytes(32));
    commit_cookie($remember);
    return $_SESSION['csrf'];
}

function check_password_rules(string $pw): void
{
    if (strlen($pw) < PASSWORD_MIN) fail('Password must be at least ' . PASSWORD_MIN . ' characters.');
    if (strlen($pw) > PASSWORD_MAX) fail('Password is too long (at most ' . PASSWORD_MAX . ' characters).');
}

switch ($action) {
    case 'me': {
        require_method('GET');
        $user = null;
        $token = null;
        if (!empty($_COOKIE[SESSION_NAME])) {
            start_session();
            if (!empty($_SESSION['uid'])) {
                $row = db_one(getDB(), 'SELECT id, id_number, email, name FROM users WHERE id = ?', [$_SESSION['uid']]);
                if ($row) {
                    $user = public_user($row);
                    $token = csrf_token();
                } else {
                    destroy_session();
                }
            }
        }
        ok(['user' => $user, 'csrf_token' => $token, 'demo' => TRACE_DEMO]);
    }

    case 'register': {
        require_method('POST');
        guard_write(false);
        $db = getDB();
        $b = json_body();
        rate_guard($db, rate_key('register-ip', client_ip()), 10, 3600);
        $name = clean_line(body_str($b, 'name'), 120);
        $idNumber = clean_line(body_str($b, 'idNumber'), 40);
        $email = strtolower(trim(body_str($b, 'email')));
        $pw = body_str($b, 'password');
        if (mb_strlen($name) < 3) fail('Please enter your full name.');
        if ($idNumber === '') fail('Please enter your ID number.');
        if (!preg_match('/^[A-Za-z0-9][A-Za-z0-9 ._\/-]{1,38}[A-Za-z0-9]$/', $idNumber)) fail('ID numbers can only contain letters, numbers, dashes and dots.');
        if (strlen($email) > 190 || !filter_var($email, FILTER_VALIDATE_EMAIL)) fail('Please enter a valid email address.');
        check_password_rules($pw);
        rate_hit($db, rate_key('register-ip', client_ip()));
        if (db_one($db, 'SELECT 1 AS x FROM users WHERE email = ?', [$email])) fail('That email is already registered.', 409);
        if (db_one($db, 'SELECT 1 AS x FROM users WHERE id_number = ?', [$idNumber])) fail('That ID number is already registered.', 409);
        $u = ['id' => new_id('u'), 'id_number' => $idNumber, 'email' => $email, 'name' => $name];
        try {
            db_exec(
                $db,
                'INSERT INTO users (id, id_number, email, name, pw_hash, created_at) VALUES (?,?,?,?,?,?)',
                [$u['id'], $idNumber, $email, $name, password_hash($pw, PASSWORD_DEFAULT), now_ms()]
            );
        } catch (PDOException $e) {
            if ((string) $e->getCode() === '23000') fail('That email or ID number is already registered.', 409);
            throw $e;
        }
        $token = begin_user_session($u, true);
        ok(['user' => public_user($u), 'csrf_token' => $token]);
    }

    case 'login': {
        require_method('POST');
        guard_write(false);
        $db = getDB();
        $b = json_body();
        $id = clean_line(body_str($b, 'username'), 190);
        $pw = body_str($b, 'password');
        $remember = !empty($b['remember']);
        if ($id === '' || $pw === '') fail('Enter your ID number or email and your password.');
        $ipKey = rate_key('login-ip', client_ip());
        $acctKey = rate_key('login-acct', $id);
        rate_guard($db, $ipKey, 30, 900);
        rate_guard($db, $acctKey, 8, 900);
        $row = db_one($db, 'SELECT * FROM users WHERE email = ? OR id_number = ? LIMIT 1', [strtolower($id), $id]);
        $valid = password_verify(strlen($pw) > 256 ? '' : $pw, $row ? $row['pw_hash'] : dummy_hash());
        if (!$row || !$valid) {
            rate_hit($db, $ipKey);
            rate_hit($db, $acctKey);
            fail('Incorrect ID / email or password.', 401);
        }
        rate_clear($db, $acctKey);
        if (password_needs_rehash($row['pw_hash'], PASSWORD_DEFAULT)) {
            db_exec($db, 'UPDATE users SET pw_hash = ? WHERE id = ?', [password_hash($pw, PASSWORD_DEFAULT), $row['id']]);
        }
        $token = begin_user_session($row, $remember);
        ok(['user' => public_user($row), 'csrf_token' => $token]);
    }

    case 'logout': {
        require_method('POST');
        start_session();
        guard_write(true);
        destroy_session();
        ok();
    }

    case 'profile': {
        require_method('POST');
        $user = require_login();
        $name = clean_line(body_str(json_body(), 'name'), 120);
        if (mb_strlen($name) < 3) fail('Please enter your full name.');
        db_exec(getDB(), 'UPDATE users SET name = ? WHERE id = ?', [$name, $user['id']]);
        $user['name'] = $name;
        ok(['user' => public_user($user)]);
    }

    case 'password': {
        require_method('POST');
        $user = require_login();
        $db = getDB();
        $b = json_body();
        $old = body_str($b, 'oldPassword');
        $new = body_str($b, 'newPassword');
        $key = rate_key('pw-change', $user['id']);
        rate_guard($db, $key, 8, 900);
        $row = db_one($db, 'SELECT pw_hash FROM users WHERE id = ?', [$user['id']]);
        if (!$row || !password_verify(strlen($old) > 256 ? '' : $old, $row['pw_hash'])) {
            rate_hit($db, $key);
            fail('Current password is incorrect.', 403);
        }
        check_password_rules($new);
        db_exec($db, 'UPDATE users SET pw_hash = ? WHERE id = ?', [password_hash($new, PASSWORD_DEFAULT), $user['id']]);
        session_regenerate_id(true);
        ok();
    }

    default:
        fail('Unknown action', 404);
}
