# Security

Report suspected issues privately. Contact or private reporting link: TODO(me).

## Threat model

1. A guest may submit malformed input, spam mail, or probe account endpoints.
2. A signed-in user may try to read or change another user's booking.
3. An organizer may try to manage a different organizer's event.
4. Admission staff have broader scanning access than ticket buyers.
5. Authentication secrets and deployment credentials may leak through local tooling or build logs.
6. Browser sessions can be targeted by cross-origin requests or script injection.
7. Password recovery and account activation can be targeted by guessing or resends.
8. A QR image can be shared or copied before admission.
9. Two scanners may submit the same QR concurrently.
10. Holds may expire or release concurrently and leave stale inventory.
11. Image uploads can be oversized or mislabeled.
12. Compromised dependencies or GitHub Actions can affect builds and deployments.

Controls include host-only HttpOnly cookies and Origin verification, scoped authorization checks,
HMAC-protected OTP challenges, hashed new QR lookups, conditional admission updates,
body and image limits, safe HTTP logs, and blocking CI dependency and secret checks.

Out of scope: credential rotation and history remediation, handling copies of
QR images outside the app, distributed request rate limiting, payment-provider
identity verification, and Azure production access validation.
