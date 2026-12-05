<?php
// ═══════════════════════════════════════════════════════
//  TRACE — shared server code: configuration, database, sessions,
//  CSRF protection, throttling and JSON helpers.
//  Every endpoint in api/ starts with: require __DIR__ . '/config.php';
// ═══════════════════════════════════════════════════════

define('TRACE_API', true);
ob_start();

// Optional local overrides (not committed): api/config.local.php may define DB_* constants.
if (is_readable(__DIR__ . '/config.local.php')) {
    require __DIR__ . '/config.local.php';
}
if (!defined('DB_HOST')) define('DB_HOST', getenv('DB_HOST') ?: 'localhost');
if (!defined('DB_USER')) define('DB_USER', getenv('DB_USER') ?: 'root');
if (!defined('DB_PASS')) define('DB_PASS', getenv('DB_PASS') !== false ? getenv('DB_PASS') : '');
if (!defined('DB_NAME')) define('DB_NAME', getenv('DB_NAME') ?: 'trace_db');
if (!defined('DB_PORT')) define('DB_PORT', (int) (getenv('DB_PORT') ?: 3306));

/** TRACE_DEMO=1 turns on the sample accounts and the "simulate tampering / reset" tools. Never enable in production. */
define('TRACE_DEMO', in_array(strtolower((string) getenv('TRACE_DEMO')), ['1', 'true', 'yes', 'on'], true));
/** Set TRUST_PROXY=1 only when the app sits behind a reverse proxy you control (Render does). */
define('TRACE_TRUST_PROXY', in_array(strtolower((string) getenv('TRUST_PROXY')), ['1', 'true', 'yes', 'on'], true));

define('SESSION_NAME', 'trace_session');
define('SESSION_IDLE_SECONDS', 12 * 3600);           // browser-session logins
define('SESSION_REMEMBER_SECONDS', 30 * 86400);      // "Remember me"
define('MAX_PROOF_BYTES', 1500000);                  // decoded proof file, about 1.5 MB
define('MAX_BODY_BYTES', 4 * 1024 * 1024);           // JSON request body
define('PASSWORD_MIN', 8);
define('PASSWORD_MAX', 72);                          // bcrypt only uses the first 72 bytes

/* ───────────────────────────── errors and JSON ───────────────────────────── */

class ApiError extends Exception
{
    public $httpCode;
    public function __construct(string $message, int $httpCode = 400)
    {
        parent::__construct($message);
        $this->httpCode = $httpCode;
    }
}

function send_json($data, int $httpCode = 200)
{
    while (ob_get_level() > 0) {
        ob_end_clean();
    }
    http_response_code($httpCode);
    header('Content-Type: application/json; charset=utf-8');
    $flags = JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES;
    if (defined('JSON_INVALID_UTF8_SUBSTITUTE')) {
        $flags |= JSON_INVALID_UTF8_SUBSTITUTE;
    }
    echo json_encode($data, $flags);
    exit;
}

function ok(array $data = [])
{
    send_json(['ok' => true] + $data);
}

/** Throws an ApiError the top-level handler turns into {"error": "..."}. Use for anything a user can fix. */
function fail(string $msg, int $code = 400)
{
    throw new ApiError($msg, $code);
}

set_exception_handler(function (Throwable $e) {
    if ($e instanceof ApiError) {
        send_json(['error' => $e->getMessage()], $e->httpCode);
    }
    error_log('TRACE: ' . get_class($e) . ': ' . $e->getMessage() . ' @ ' . $e->getFile() . ':' . $e->getLine());
    send_json(['error' => 'Something went wrong. Please try again.'], 500);
});

/* ───────────────────────────── small helpers ───────────────────────────── */

function now_ms(): int
{
    return (int) round(microtime(true) * 1000);
}

function new_id(string $prefix): string
{
    return $prefix . '_' . bin2hex(random_bytes(7));
}

function round1($n): float
{
    return round((float) $n, 1);
}

/** Trim and collapse whitespace; remove control characters. */
function clean_line($s, int $max = 255): string
{
    $s = preg_replace('/[\x00-\x1F\x7F]+/u', ' ', (string) $s);
    $s = trim(preg_replace('/\s+/u', ' ', (string) $s));
    return mb_substr($s, 0, $max);
}

/** Free text: keep line breaks, drop other control characters. */
function clean_text($s, int $max = 2000): string
{
    $s = preg_replace('/[^\P{C}\n]+/u', '', str_replace(["\r\n", "\r"], "\n", (string) $s));
    return mb_substr(trim((string) $s), 0, $max);
}

/** "12", "12.5", "12,5" -> float. Anything else (empty, text, INF, NAN) -> null. */
function parse_num($v): ?float
{
    if (is_int($v) || is_float($v)) {
        $f = (float) $v;
    } elseif (is_string($v)) {
        $t = str_replace(',', '.', trim($v));
        if ($t === '' || !is_numeric($t)) {
            return null;
        }
        $f = (float) $t;
    } else {
        return null;
    }
    return is_finite($f) ? $f : null;
}

/** Format a score exactly the way it is hashed in the audit log. */
function score_str($v): ?string
{
    return $v === null ? null : number_format((float) $v, 1, '.', '');
}

function num_out($v): ?float
{
    return $v === null ? null : (float) $v;
}

/* ───────────────────────────── database ───────────────────────────── */

function pdo_options(): array
{
    $options = [
        PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES   => false,
    ];
    // Managed MySQL (Aiven etc.) refuses plaintext. Same switches PRISM uses.
    $sslCa = getenv('MYSQL_ATTR_SSL_CA');
    if (!is_string($sslCa) || $sslCa === '') {
        $host = (string) DB_HOST;
        if (stripos($host, 'aivencloud.com') !== false || stripos($host, 'aiven.io') !== false) {
            $sslCa = '/etc/ssl/certs/ca-certificates.crt';
        }
    }
    if (is_string($sslCa) && $sslCa !== '' && defined('PDO::MYSQL_ATTR_SSL_CA')) {
        $options[PDO::MYSQL_ATTR_SSL_CA] = $sslCa;
        if (defined('PDO::MYSQL_ATTR_SSL_VERIFY_SERVER_CERT')) {
            $verify = getenv('MYSQL_ATTR_SSL_VERIFY_SERVER_CERT');
            $options[PDO::MYSQL_ATTR_SSL_VERIFY_SERVER_CERT] = ($verify === '1' || strcasecmp((string) $verify, 'true') === 0);
        }
    }
    return $options;
}

function getDB(): PDO
{
    static $pdo = null;
    if ($pdo === null) {
        try {
            $dsn = 'mysql:host=' . DB_HOST . ';port=' . DB_PORT . ';dbname=' . DB_NAME . ';charset=utf8mb4';
            $pdo = new PDO($dsn, DB_USER, DB_PASS, pdo_options());
            $pdo->exec("SET SESSION sql_mode = REPLACE(@@SESSION.sql_mode, 'ANSI_QUOTES', '')");
        } catch (PDOException $e) {
            error_log('TRACE DB connection failed: ' . $e->getMessage());
            fail('The service cannot reach its database right now. Please try again shortly.', 503);
        }
    }
    return $pdo;
}

/** Run $fn inside a transaction; roll back on any error. */
function db_tx(PDO $db, callable $fn)
{
    $db->beginTransaction();
    try {
        $result = $fn();
        $db->commit();
        return $result;
    } catch (Throwable $e) {
        if ($db->inTransaction()) {
            $db->rollBack();
        }
        throw $e;
    }
}

function db_all(PDO $db, string $sql, array $params = []): array
{
    $st = $db->prepare($sql);
    $st->execute($params);
    return $st->fetchAll();
}

function db_one(PDO $db, string $sql, array $params = []): ?array
{
    $st = $db->prepare($sql);
    $st->execute($params);
    $row = $st->fetch();
    return $row === false ? null : $row;
}

function db_exec(PDO $db, string $sql, array $params = []): int
{
    $st = $db->prepare($sql);
    $st->execute($params);
    return $st->rowCount();
}

/** "(?,?,?)" placeholder list for an IN clause. */
function in_list(array $values): string
{
    return implode(',', array_fill(0, count($values), '?'));
}

/* ───────────────────────────── request guards ───────────────────────────── */

function is_https(): bool
{
    if (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') return true;
    if ((int) ($_SERVER['SERVER_PORT'] ?? 0) === 443) return true;
    return strtolower((string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https';
}

function request_host(): string
{
    $host = strtolower((string) ($_SERVER['HTTP_HOST'] ?? ''));
    return preg_replace('/:\d+$/', '', $host);
}

function url_host(string $url): string
{
    return strtolower((string) parse_url($url, PHP_URL_HOST));
}

function client_ip(): string
{
    $ip = (string) ($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0');
    if (TRACE_TRUST_PROXY && !empty($_SERVER['HTTP_X_FORWARDED_FOR'])) {
        // The last entry is the one our own proxy appended; earlier ones are client-supplied.
        $parts = array_map('trim', explode(',', (string) $_SERVER['HTTP_X_FORWARDED_FOR']));
        $last = end($parts);
        if ($last !== '' && filter_var($last, FILTER_VALIDATE_IP)) {
            $ip = $last;
        }
    }
    return $ip;
}

function set_api_headers(): void
{
    header('Content-Type: application/json; charset=utf-8');
    header('X-Content-Type-Options: nosniff');
    header('X-Frame-Options: DENY');
    header('Referrer-Policy: same-origin');
    header('Cache-Control: no-store');
}

function require_method(string ...$methods): string
{
    $m = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));
    if (!in_array($m, $methods, true)) {
        header('Allow: ' . implode(', ', $methods));
        fail('Method not allowed', 405);
    }
    return $m;
}

/** Cross-site writes are refused outright. */
function assert_same_origin(): void
{
    $host = request_host();
    if ($host === '') return;
    $origin = (string) ($_SERVER['HTTP_ORIGIN'] ?? '');
    if ($origin !== '') {
        if (url_host($origin) !== $host) fail('Forbidden', 403);
        return;
    }
    $referer = (string) ($_SERVER['HTTP_REFERER'] ?? '');
    if ($referer !== '' && url_host($referer) !== $host) fail('Forbidden', 403);
}

function json_body(): array
{
    static $cached = null;
    if ($cached !== null) return $cached;
    if ((int) ($_SERVER['CONTENT_LENGTH'] ?? 0) > MAX_BODY_BYTES) {
        fail('That request is too large.', 413);
    }
    $raw = file_get_contents('php://input', false, null, 0, MAX_BODY_BYTES + 1);
    if ($raw !== false && strlen($raw) > MAX_BODY_BYTES) {
        fail('That request is too large.', 413);
    }
    $decoded = json_decode((string) $raw, true);
    $cached = is_array($decoded) ? $decoded : [];
    return $cached;
}

/** String field from the JSON body ('' when missing or not a string). */
function body_str(array $b, string $key): string
{
    return isset($b[$key]) && is_string($b[$key]) ? $b[$key] : '';
}

/* ───────────────────────────── sessions + CSRF ───────────────────────────── */

function session_ttl(): int
{
    return !empty($_SESSION['remember']) ? SESSION_REMEMBER_SECONDS : SESSION_IDLE_SECONDS;
}

function start_session(): void
{
    if (session_status() === PHP_SESSION_ACTIVE) return;
    ini_set('session.use_strict_mode', '1');
    ini_set('session.use_only_cookies', '1');
    ini_set('session.gc_maxlifetime', (string) SESSION_REMEMBER_SECONDS);
    session_name(SESSION_NAME);
    session_set_cookie_params([
        'lifetime' => 0,
        'path'     => '/',
        'secure'   => is_https(),
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    session_start();
    // Idle timeout.
    if (!empty($_SESSION['uid']) && isset($_SESSION['last']) && (time() - (int) $_SESSION['last']) > session_ttl()) {
        destroy_session();
        session_start();
    }
    if (!empty($_SESSION['uid'])) {
        $_SESSION['last'] = time();
        if (!empty($_SESSION['remember'])) {
            commit_cookie(true);   // sliding expiry for "Remember me"
        }
    }
}

function commit_cookie(bool $persist): void
{
    if (session_status() !== PHP_SESSION_ACTIVE || headers_sent()) return;
    setcookie(session_name(), session_id(), [
        'expires'  => $persist ? time() + SESSION_REMEMBER_SECONDS : 0,
        'path'     => '/',
        'secure'   => is_https(),
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
}

function destroy_session(): void
{
    if (session_status() !== PHP_SESSION_ACTIVE) {
        session_start();
    }
    $_SESSION = [];
    if (!headers_sent()) {
        setcookie(session_name(), '', [
            'expires'  => time() - 42000,
            'path'     => '/',
            'secure'   => is_https(),
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
    }
    session_destroy();
}

function csrf_token(): string
{
    start_session();
    if (empty($_SESSION['csrf']) || !is_string($_SESSION['csrf'])) {
        $_SESSION['csrf'] = bin2hex(random_bytes(32));
    }
    return $_SESSION['csrf'];
}

/** Writes need the same origin AND the per-session token (sent as X-CSRF-Token). */
function guard_write(bool $needsToken = true): void
{
    $method = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));
    if (in_array($method, ['GET', 'HEAD', 'OPTIONS'], true)) return;
    assert_same_origin();
    if (!$needsToken) return;
    start_session();
    $want = (string) ($_SESSION['csrf'] ?? '');
    $sent = (string) ($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');
    if ($want === '' || $sent === '' || !hash_equals($want, $sent)) {
        fail('Your session expired. Refresh the page and try again.', 403);
    }
}

/** Returns the signed-in user row, or fails with 401. Writes are CSRF-checked. */
function require_login(): array
{
    start_session();
    if (empty($_SESSION['uid'])) {
        fail('Please sign in.', 401);   // checked first so an expired session sends the browser back to the login page
    }
    guard_write(true);
    $u = db_one(getDB(), 'SELECT id, id_number, email, name FROM users WHERE id = ?', [$_SESSION['uid']]);
    if (!$u) {
        destroy_session();
        fail('Please sign in.', 401);
    }
    return $u;
}

function public_user(array $u): array
{
    return ['id' => $u['id'], 'name' => $u['name'], 'idNumber' => $u['id_number'], 'email' => $u['email']];
}

/* ───────────────────────────── throttling ───────────────────────────── */

function rate_key(string $kind, string $subject): string
{
    return hash('sha256', $kind . '|' . strtolower($subject));
}

function rate_count(PDO $db, string $key, int $windowSec): int
{
    $row = db_one($db, 'SELECT COUNT(*) AS c FROM rate_events WHERE bucket = ? AND at > ?', [$key, now_ms() - $windowSec * 1000]);
    return (int) ($row['c'] ?? 0);
}

function rate_hit(PDO $db, string $key): void
{
    db_exec($db, 'INSERT INTO rate_events (bucket, at) VALUES (?, ?)', [$key, now_ms()]);
    if (random_int(1, 50) === 1) {
        db_exec($db, 'DELETE FROM rate_events WHERE at < ?', [now_ms() - 86400000]);
    }
}

function rate_clear(PDO $db, string $key): void
{
    db_exec($db, 'DELETE FROM rate_events WHERE bucket = ?', [$key]);
}

function rate_guard(PDO $db, string $key, int $max, int $windowSec): void
{
    if (rate_count($db, $key, $windowSec) >= $max) {
        fail('Too many attempts. Please wait a few minutes and try again.', 429);
    }
}

/* ───────────────────────────── shared domain code ───────────────────────────── */

require_once __DIR__ . '/lib/audit.php';
require_once __DIR__ . '/lib/domain.php';
