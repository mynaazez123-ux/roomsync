# RoomSync

Shared-household management app, delivered as ONE file (`index.html`): expenses with proof, ledger, voting, objections, reversals, settlements, tasks, chat, house rules, audit history. English and Spanish, mobile-first, dark mode.

## Branches and hosting
- `main` is the live site (GitHub Pages: https://mynaazez123-ux.github.io/roomsync/). Do not commit or push to `main` from development work.
- All development happens on the `next` branch. Nothing on `next` is deployed.
- Firebase Hosting and its workflow (`.github/workflows/firebase-hosting.yml`) are unchanged and must not be edited without explicit approval.

## Firebase (Spark plan only)
- Stay on the free Spark plan. Do not add billing, upgrade to Blaze, or use Cloud Functions.
- Firebase Storage is **not used and not required**. Proof images are stored as compressed bytes in Firestore (max 2 per invoice, max 900 KB each).
- `firestore.rules` on `next` is a **development draft**. It is not published and must not be published to the production project without a reviewed, approved change. It has not yet passed the emulator tests.
- Existing Firebase test data (`households`, `invites`, `users`) must not be deleted or overwritten. The new schema needs a migration that has not been written or approved.
- The old `storage.rules` file is unused (Storage is not enabled).

## Supported currencies
USD, EUR, GBP, CAD, AUD (one currency per household, chosen at creation).

## Tests
Unit tests (Node 20+, no network needed):

    npm ci
    npm test

Rules tests (need Node 20+ and Java 21 and the Firebase emulator; use the demo project, never a real one):

    npm ci
    npx firebase emulators:exec --only firestore --project demo-roomsync "npm run test:emulator"

Browser tests (headless Chrome, in-memory stand-in for Firebase): `python3 tests/e2e/e2e.py`.
Status: Node unit tests (15), browser tests (112) and the adapter check (30) pass locally; the 170 Firestore Emulator rules tests pass on GitHub Actions (emulator only, project `demo-roomsync`). This is NOT proof the rules are tamper-proof, and the app has never been run against the real Firebase project.
`package-lock.json` must be generated once on a computer with `npm install --package-lock-only` and committed, so `npm ci` works.

## Limits (honest)
No rate limiting; the Firebase project owner and service accounts bypass rules; the audit log is not tamper-proof against the project owner; account-deletion blocking and rounding fairness are enforced by the app, not by rules.

## Working from Android
Edit or upload files in the GitHub app or github.com with the branch selector set to `next` before committing.

## Adapter check (added)
`python3 tests/adapter/adapter.py` runs the REAL Firebase adapter from `index.html` against an in-memory stand-in for the SDK and checks every written document against the key lists in `firestore.rules`. It is not the emulator, does not evaluate rule logic, and is not real Firebase.
