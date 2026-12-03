# Architecture

## Authentication

Next.js rewrites browser requests on `/api/v1` to the configured NestJS
upstream. The API sets a host-only HttpOnly SameSite=Lax session cookie after
login or account activation. Production cookies require HTTPS. The JWT
strategy checks the signature, expiry, user state, and token version.
The frontend reloads the user profile to restore a session. Logout clears
the cookie and releases the current user's holds. A password change revokes
previous JWTs by incrementing the account's token version. Logout alone does
not revoke a copied JWT before its expiry.

Unsafe HTTP methods under `/api/v1` require an exact configured Origin.
Authorization still depends on the route and the resource owner.
OTP digests incorporate the account or event, purpose, salt, and server
secret. Verification updates require the unchanged challenge and an
available attempt. Reset and activation invalidate the challenge when used.

## Assigned seats

An event references a theater layout. Active seat holds and bookings occupy
entries in the event's seat map. One conditional MongoDB update excludes
already-reserved seats before inserting a hold. On release the API removes the
claims and recalculates availability in one event document update. TTL may
remove the hold document first. The periodic reconciler can remove those
claims by ID and recompute the count using the current document.

Each process schedules reconciliation. Each process prevents overlapping runs
of its own timer, and repeated removal of the same claim produces the same
seat count. Some operations still cross MongoDB collections without a
transaction, and the next cleanup cycle may be needed after a crash.

## QR tickets

Confirmation issues a ticket per booked seat. A unique index guards the same
booking and seat, and new tickets use a random 256-bit token in the QR image.
The lookup record stores a digest. Older ticket images continue to work
through their legacy lookup values. The QR image itself contains the token
needed at the door, so it remains sensitive.

Admission verifies the performance, section, booking status and caller
access. A conditional update changes an unscanned ticket to scanned.
The first request is admitted; later attempts return HTTP 409 with the
already-scanned result.
