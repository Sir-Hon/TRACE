# TRACE — Transparent Recording and Academic Credential Engine

A grade-management website for students and instructors. Built in the same app-shell style as the PRISM portal
(topbar + sidebar, hero banner, Classroom-style class cards, tabbed class view, dark mode) with TRACE's own
teal/navy identity.

## Run it

No build step. Either:

- double-click `index.html`, or
- serve the folder, e.g. `npx serve .` or `python -m http.server`, and open the printed URL.

## Pages

| File | What it is |
| --- | --- |
| `index.html` | Public landing page (problem, features, how it works, audit trail) |
| `login.html` | One sign-in / create-account screen for everyone (no role picker) |
| `app.html` | The portal: Dashboard, My Classes, My Concerns, Notifications, Settings, Log Out |

## Demo accounts

Password for all: `trace123`

- Student: `ashton.notarte@ctu.edu.ph`
- Instructor: `maria.santos@ctu.edu.ph` (teaches HCI and CC 316)
- Another instructor: `ramon.bautista@ctu.edu.ph` (teaches PC 224)

Demo class codes: `H7K2QM` (HCI), `C3X9PD` (CC 316), `P2R5TW` (PC 224).

## How it follows the HCI document

- **One account, no roles.** Create a class to teach it; join with a class code to be a student in it.
- **Student:** live standing per subject, weighted breakdown with the exact formula, weakest-part hint,
  per-score history, concern form with reason + proof, notifications.
- **Instructor:** spreadsheet-style gradebook with live standing preview, CSV bulk upload, Confirm step
  ("Records saved!"), overdue/ungraded reminders, concern inbox with approve/reject + recorded reason,
  grading weights students can see.
- **Audit trail:** every entry is hash-chained (SHA-256). Changing a grade requires a reason. `Verify` detects
  edited/removed entries and scores changed without a log entry. Try *Settings → Simulate tampering*.

## Important: this is a front-end prototype

All data lives in the browser's `localStorage` (`trace_db_v1`). That is fine for demonstrating the flows, but it is
**not secure**: anyone with the browser can edit storage. Before real use, move `store.js` behind a server API with
real authentication, server-side authorization (students see only their own grades; only a class's instructor can
write grades), a server-held audit log, and email/in-app notification delivery. The functions in `store.js` map
one-to-one onto the endpoints that API would need.

Reset everything from *Settings → Reset demo data*.
