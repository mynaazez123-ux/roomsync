RoomSync Firebase package

Included:
- index.html
- firestore.rules
- storage.rules

Setup:
1. Firebase Console > Authentication: enable Email/Password and Google.
2. Authentication > Settings > Authorized domains: add mynaazez123-ux.github.io.
3. Create Firestore database and deploy firestore.rules.
4. Enable Storage and deploy storage.rules.
5. Upload index.html to the roomsync repository main branch.

Important:
- This is a functional foundation, not a fully production-certified system.
- Test rules in Firebase Emulator/Rules Playground before inviting real users.
- Invite codes currently do not expire or have usage limits. A trusted Cloud Function should enforce those controls.
- Audit records are append-only for clients, but clients could omit audit writes. Complete tamper-resistant audit coverage requires Cloud Functions/backend enforcement.
- Automated recurring charges, fair-share calculations and settlement, push notifications, secure move-out settlement, and final quorum/majority decision processing are not implemented yet. These require additional tested business logic and trusted server-side functions.
- Download URLs returned by Firebase Storage may contain access tokens. For stronger privacy, avoid sharing URLs outside the authenticated app and consider server-mediated downloads.
- Do not use open/test-mode Firebase rules in production.
