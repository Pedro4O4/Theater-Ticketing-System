# Security hardening

## Phase 0: Audit

References are relative to the repository at baseline `27fbb7e`. Captured
credentials and response values are deliberately omitted.

| # | Result | Baseline evidence | Severity | Effort |
|---|---|---|---|---|
| 1 | Confirmed with corrections. 59 IDE files were tracked, with 52 JSON captures. The JSON captures contained password hashes and OTPs. A captured JWT appears in the tracked HTTP log. | `.idea/httpRequests/2025-06-07T012027.200.json:7,11`, `.idea/httpRequests/http-requests-log.http:325`, root `.gitignore:63` | High | Small |
| 2 | Confirmed. Public test mail sends to a caller-supplied recipient. | `backend-nest/src/app.controller.ts:17` | High | Small |
| 3 | Confirmed. Credentialed CORS reflects origins, JSON and form parsing accept 50 MB, and bootstrap installs no Helmet or validation pipe. Auth accepts an untyped registration body. | `backend-nest/src/main.ts:9-24`, `backend-nest/src/auth/auth.controller.ts:23-26` | High | Medium |
| 4 | Confirmed hybrid auth. Production sets a cross-site cookie and returns a JWT that the browser stores and replays. Cookie-based CSRF exposure is conditional on cookie parsing, which baseline bootstrap does not install. | `backend-nest/src/auth/auth.controller.ts:7-14,38-44`, `backend-nest/src/main.ts:9-24`, `frontend-next/src/auth/AuthContext.tsx:62,82-85`, `frontend-next/src/services/api.ts:13-25` | High | Large |
| 5 | Confirmed for OTP generation, plaintext storage, and missing per-code attempt limits. Math.random for QR: NOT CONFIRMED. Existing QR uses a UUID and a database lookup. | `backend-nest/src/auth/auth.service.ts:46-66,106-109,222-249`, `backend-nest/src/tickets/tickets.service.ts:65,228` | High | Large |
| 6 | Non-atomic scan: NOT CONFIRMED. The write already checks `isScanned:false`. Duplicate scans use a success response with an already-scanned flag. | `backend-nest/src/tickets/tickets.service.ts:299-324` | Low | Small |
| 7 | Confirmed in part. Cleanup is in-process; conditional deletion claims work once across replicas, but deletion and seat release are separate writes. Atomic hold exclusion exists. | `backend-nest/src/bookings/bookings.service.ts:79,92-105,436-441`, `backend-nest/src/bookings/schemas/seat-hold.schema.ts:37` | High | Large |
| 8 | Confirmed missing boot validation. Bcrypt uses cost 10, JWT expiry comes from config, password changes increment token version, and JWT validation checks it. No refresh flow. Historical secret strength: not verified. | `backend-nest/src/app.module.ts:20-29`, `backend-nest/src/auth/auth.service.ts:48,253-257`, `backend-nest/src/auth/auth.module.ts:24-31`, `backend-nest/src/auth/jwt.strategy.ts:29-40` | High | Medium |
| 9 | Confirmed. Backend tests cannot block deployment. Backend workflow has no lint, dependency audit or secret scan, and actions use mutable tags. | `.github/workflows/master_backend-nest.yml:28-47,60-67` | Medium | Medium |
| 10 | Confirmed. Ten provider smoke assertions coexist with real integration tests. | `backend-nest/src/auth/auth.service.spec.ts:15`, `backend-nest/src/bookings/bookings.service.spec.ts:47`, `backend-nest/test/ticketing.integration-spec.ts:52` | Low | Medium |
| 11 | Confirmed in part. Mail errors log provider objects and an auth error logs a recipient. Profile images have no content/size check. Receipts match a data-URL pattern but do not validate decoded bytes or set a dedicated limit. Admin user details serialize a raw user document. Runtime token or OTP logging: NOT CONFIRMED. | `backend-nest/src/mail/mail.service.ts:31,242-244`, `backend-nest/src/auth/auth.service.ts:286-287`, `backend-nest/src/users/users.service.ts:102`, `backend-nest/src/users/users.controller.ts:104-107`, `backend-nest/src/bookings/bookings.service.ts:1208-1218` | High | Medium |
| 12 | Confirmed. Root README uses the old clone URL and lists three roles. | `README.md:1,41,58,121`, `backend-nest/src/users/schemas/user.schema.ts:6-11` | Low | Small |

Additional finding: the managed-account password setup could replace the temporary
password before checking it. The fix requires the temporary password and binds
the OTP to the chosen replacement. Baseline `backend-nest/src/auth/auth.service.ts:263-286`.

## Phase 1: Rollout plan

1. Stop tracking local captures and env files, remove debug mail, and redact admin user responses. Keep the untracked files locally. Revert individual behavior changes if needed, without reintroducing captures.
2. Add boot validation, HTTP middleware, route validation, body budgets and throttling. Verify approved deployment origins and settings before starting the new backend. Roll back the backend and its new settings together if startup or supported requests fail.
3. Ship cookie-only auth with the matching frontend. Use a same-origin Next.js proxy, host-only secure cookies with SameSite=Lax, and exact Origin verification for writes. Microsoft documents linked App Service APIs as unsupported on hybrid Next.js Static Web Apps. Smoke-test the Next.js proxy on Azure before switching production. Users sign in again. Roll back both apps together if the proxy fails.
4. Harden OTP challenges, QR lookup and seat release. Legacy OTPs require a new code. Support existing QR tickets during rollout. Inspect existing MongoDB indexes before activation. Keep old QR lookup until legacy events have ended.
5. Add blocking CI gates and images. Check repository Actions permissions and registry availability. Revert CI or image changes independently of application code.
6. Document local verification, migration and known limits. The owner handles Azure settings, credential rotation and history remediation.

Assumptions: browser traffic enters through Next.js, MongoDB is shared by
backend replicas, QR images already distributed must keep working, and local
verification uses a disposable database and fake mail.

Source: [Microsoft Learn, hybrid Next.js deployment](https://learn.microsoft.com/en-us/azure/static-web-apps/deploy-nextjs-hybrid).

## Phase 2: Implementation notes

- `helmet` adds security headers to the NestJS 11 Express adapter.
- `@nestjs/throttler` supplies default and endpoint-specific request limits.
- `joi` validates environment settings at startup and reports only setting names and rule identifiers.
- Runtime dependency updates address advisories in the existing NestJS, Next.js, MongoDB, HTTP and mail dependencies. The Nodemailer major update retains the existing MIME stream transport.
- The Jest MongoDB fixture supplies the Node OS adapter explicitly for [MongoDB driver issue NODE-7832](https://jira.mongodb.org/browse/NODE-7832).
- Images are validated by MIME signature and decoded size and stored as images in the existing MongoDB fields. The application does not create user-named upload files.
- The lint gate uses ESLint bulk suppressions for existing violations. New violations above the recorded per-file rule counts fail CI. Review reductions with `eslint --prune-suppressions`.

## Phase 3: Verification

Run with the Node.js version declared in each package. Use a disposable MongoDB
and test accounts for manual checks.

```sh
cd backend-nest
npm ci
npm run lint
npm run typecheck
npm test -- --runInBand
npm run test:e2e -- --runInBand
npm run test:integration -- --coverage --collectCoverageFrom=src/auth/auth.service.ts --collectCoverageFrom=src/bookings/bookings.service.ts --collectCoverageFrom=src/tickets/tickets.service.ts
npm audit --omit=dev --audit-level=high
npm run build

cd ../frontend-next
npm ci
npm run lint
npm run typecheck
npm test
npm audit --omit=dev --audit-level=high
npm run build

cd ..
docker build -t theater-ticketing-backend:local backend-nest
docker compose config --quiet
```

Expected: build and typecheck exit 0, Jest and Vitest show passing suites, and
the dependency gate exits 0 when there are no high or critical runtime advisories.
The liveness endpoint returns HTTP 200 with `{"status":"ok"}`. Coverage is for
the three core services selected above.

| Integration coverage | Lines | Branches |
|---|---:|---:|
| Auth service | 82.79% | 63.54% |
| Bookings service | 79.57% | 63.74% |
| Tickets service | 85.24% | 66.90% |
| Combined | 80.70% | 64.26% |

The local integration run passed 89 tests. The production Next.js build passed
a local proxy smoke test that checked forwarding of Origin, Cookie and Set-Cookie.
Compose configuration validation passed. The Docker image build requires a running
Docker daemon and remains a CI or staging check.

Local checks also passed 33 backend unit, five HTTP boundary and 30 frontend
tests, along with builds and typechecks for both packages. Runtime audits reported
zero advisories at verification time. Azure deployment and workflow execution
were not run locally.

### Manual staging checks

- [ ] Register, verify a code, and log in. Reload and verify the profile still loads. Check for the HttpOnly Lax cookie and absence of an auth token in browser storage or the login body.
- [ ] Log out with an active hold. Verify the seat reappears and opening the profile requires sign-in.
- [ ] Use a staging frontend origin outside the allow-list to verify an authenticated mutation gets 403. Verify first-party writes still work.
- [ ] On staging, verify a route with a strict limit responds with 429 after its configured threshold. Check a fresh OTP succeeds before five wrong attempts and is rejected afterward.
- [ ] Scan one test QR simultaneously from two stations. Expect one HTTP 201 and one HTTP 409. Repeat with a pre-upgrade QR.
- [ ] Let a held chair expire and verify availability returns after reconciliation. Verify a seat can only have one active owner.
- [ ] Verify each role's normal workflows. A standard user must receive 403 when requesting a management route.

### Owner rollout checklist

Existing deployments may still use `CLIENT_ORIGIN` and `CLIENT_ORIGINS`.
When `CORS_ORIGINS` is absent, those values now supply the same validated,
exact-origin allow-list. An explicit `CORS_ORIGINS` takes precedence. Legacy
JWT durations such as `7d` are capped at `30m` rather than stopping startup;
shorter positive durations in seconds or minutes retain their value.
This compatibility does not relax signing-key validation: a short or numeric
`JWT_SECRET` still needs the owner's credential rotation before the service
can start. No credential rotation is performed by the application.

The optional `diagnose_only` dispatch input on the backend workflow reads
App Service startup log classifications using the existing deployment profile.
It prints known error categories and setting names, never raw logs or values,
and skips builds and deployment. SCM permissions or availability can still
prevent diagnostics. A successful package upload alone does not establish
that the application is healthy.

- [ ] Rotate exposed credentials, invalidate exposed sessions and OTPs, and handle history remediation on the canonical repository and fork. Review retained artifacts outside Git.
- [ ] Configure Azure App Service `NODE_ENV=production`, `CORS_ORIGINS`, a new `JWT_SECRET`, `JWT_EXPIRES_IN=30m`, `MONGODB_URI`, and the Gmail OAuth settings.
- [ ] Update repository deployment secrets and the `API_UPSTREAM_URL` variable. Include staging and approved preview origins in `CORS_ORIGINS` where needed.
- [ ] Convert the existing `seatholds.expiresAt_1` index to TTL in MongoDB 5.1+ with `collMod` and `expireAfterSeconds: 0` after testing it on staging. Preserve the existing compound event/expiry index. Rollback may require rebuilding the original non-TTL index.
- [ ] Coordinate the frontend and backend cutover, run the staging checks, and have users sign in again. In-flight OTPs issued before the upgrade must be re-requested. Roll back both apps together if the same-origin proxy fails.

## Phase 4: Documentation

See the root README, SECURITY.md, the architecture notes, and the contributions
template. The contribution template does not assign work to a person.

### What changed and what I can honestly claim in a CV

- Implemented cookie-only authentication, exact Origin validation, OTP hashing,
  attempt limits, and temporary-password verification for managed accounts.
- Hardened QR ticket lookup and tested concurrent admission with one successful
  scan and one HTTP 409.
- Added repeatable MongoDB tests for hold expiry, seat integrity, and role-based
  access. Verified 89 integration cases against a disposable database.
