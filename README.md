# TRACE — Transparent Recording and Academic Credential Engine

A grade-management web app for students and instructors, in the same app-shell style as the PRISM portal
(topbar + sidebar, hero banner, class cards, tabbed class view, dark mode) with TRACE's own teal/navy identity.

It is a real, server-backed application, built the same way as PRISM: **PHP 8.2 + MySQL (PDO) on Apache, in Docker**.

## Run it locally

You need Docker Desktop.

```
docker compose up --build
```

Then open <http://localhost:8080>. The first start creates the tables and loads the demo data
(`TRACE_DEMO=1` in `docker-compose.yml`). PHP files are mounted live, so edits show up without a rebuild;
rebuild (`docker compose up --build -d`) only after changing the `Dockerfile` or `docker/` config.

Without Docker: any PHP 8.2 + MySQL 8 setup (e.g. XAMPP) works. Create a database, set the `DB_*` variables below,
serve this folder, and run `php scripts/install.php` once.

## Demo accounts (demo mode only)

Password for all: `trace123`

- Student: `ashton.notarte@ctu.edu.ph`
- Instructor: `maria.santos@ctu.edu.ph` (teaches HCI and CC 316)
- Another instructor: `ramon.bautista@ctu.edu.ph` (teaches PC 224)

Demo class codes: `H7K2QM` (HCI), `C3X9PD` (CC 316), `P2R5TW` (PC 224).
Reset to a clean demo any time: `docker compose exec web php scripts/seed_demo.php`
(or *Settings → Reset demo data* in the app).

## Configuration (environment variables)

| Variable | Purpose |
| --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASS` | MySQL connection |
| `MYSQL_ATTR_SSL_CA` | CA bundle for managed MySQL that needs TLS (`aivencloud.com` hosts are detected automatically) |
| `TRUST_PROXY` | `1` behind Render/any reverse proxy, so rate limiting sees the real client IP |
| `TRACE_DEMO` | `1` = sample data, demo sign-in shortcuts, *simulate tampering* and *reset* tools. **Keep `0` in production** |
| `PORT` | Port Apache listens on (Render sets this; the entrypoint applies it) |

See `.env.example`.

## Deploy on Render

1. Create a MySQL database (e.g. Aiven). Note host, port, name, user, password.
2. New **Web Service** → this repo → runtime **Docker**.
3. Set the variables above (`TRUST_PROXY=1`, `TRACE_DEMO=0`). Tables are created automatically on boot
   (`schema.sql` is idempotent).
4. A second site (such as PRISM) is simply a second Render service with its own database.

## How it is built

| Path | What it is |
| --- | --- |
| `index.html` | Public landing page |
| `login.html`, `login.js` | One sign-in / create-account screen for everyone (no role picker) |
| `app.html`, `app.js` | The portal (Dashboard, My Classes, My Concerns, Notifications, Settings) |
| `store.js` | API client + snapshot cache used by the UI |
| `api/*.php` | The backend: `auth`, `state`, `classes`, `grades`, `concerns`, `proof`, `notifications`, `demo` |
| `api/lib/` | Shared code: audit chain, domain rules, demo seed |
| `schema.sql` | MySQL schema |
| `scripts/` | CLI: `install.php` (schema + demo seed), `seed_demo.php` |
| `tests/api.test.mjs` | End-to-end API tests (`node tests/api.test.mjs`, server must be running) |

## How it follows the HCI document

- **One account, no roles.** Create a class to teach it; join with a class code to be a student in it.
- **Student:** live standing per subject, weighted breakdown with the exact formula, weakest-part hint,
  per-score history, concern form with reason + proof, notifications.
- **Instructor:** spreadsheet-style gradebook with live standing preview, CSV bulk upload, Confirm step
  ("Records saved!"), overdue/ungraded reminders, concern inbox with approve/reject + recorded reason,
  grading weights students can see.
- **Audit trail:** every grade write is appended to a SHA-256 hash chain on the server. Changing a grade requires a
  reason. *Verify* detects edited or removed entries, a trimmed tail, and scores changed without a log entry.

## Security notes

- Passwords are hashed with `password_hash`; sign-in is constant-time and throttled per IP and per account.
- Sessions are server-side with an idle timeout; every write requires a CSRF token and a same-origin request.
- All queries use prepared statements.
- **Authorization is enforced on the server.** A student only ever receives their own scores; only a class's
  instructor can write grades. Proof files are served only to the student who filed them and that class's instructor.
- The audit chain is verified on the server, not trusted from the browser.
- Source files, SQL and scripts are blocked from direct download by `.htaccess`.

Known limits: notifications are in-app only (no email), and proof uploads are limited to images and PDFs up to 1.5 MB.
