# Theater Ticketing System

A university project for publishing theater performances, reserving assigned seats,
reviewing InstaPay receipts, issuing QR tickets, and checking tickets at the venue.

```mermaid
flowchart LR
    Browser --> Next["Next.js application"]
    Next -->|"Same-origin /api/v1 proxy"| Nest["NestJS API"]
    Nest --> Mongo[("MongoDB")]
    Nest --> Gmail["Gmail API"]
```

| Role | Main workflows |
|---|---|
| Standard User | Reserve seats, submit receipts, view QR tickets, request cancellation. |
| Organizer | Configure performances, review bookings, manage cancellations, scan tickets for owned events. |
| System Admin | Manage users and roles, maintain theater layouts, approve and manage events. |
| Scanner | Scan tickets at the venue and view admission counts. |

## Local setup

1. Clone `https://github.com/Pedro4O4/Theater-Ticketing-System.git`.
2. Use Node.js 24 for the backend and Node.js 22 for the frontend. Install dependencies with `npm ci` in each package.
3. Create local `.env` files from the package examples. Fill in `MONGODB_URI`, a randomly generated `JWT_SECRET` of at least 32 characters, and `CORS_ORIGINS=http://localhost:3000`. Set `API_UPSTREAM_URL=http://localhost:8000` in the frontend.
4. Start MongoDB. Run `npm run start:dev` in `backend-nest` and `npm run dev` in `frontend-next`. Open `http://localhost:3000`.
5. With Docker installed, `docker compose up --build` starts the three services and uses its own MongoDB database. Local email needs valid Gmail OAuth settings.

Run `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build` in
both packages. Run `npm run test:integration` in `backend-nest` for the
disposable MongoDB tests. See [verification](docs/SECURITY-HARDENING.md#phase-3-verification).

## Azure deployment

The workflows deploy the Next.js app to Azure Static Web Apps and NestJS to
Azure App Service. Set the GitHub variable `API_UPSTREAM_URL` to the backend
origin at build time and set the backend environment in App Service. Review the
[rollout and migration steps](docs/SECURITY-HARDENING.md#phase-3-verification)
before deploying both packages.

## Known limitations

- Authentication sessions expire after 30 minutes at most. Sign in again when prompted.
- OTP and mail delivery depend on Gmail OAuth configuration and provider availability.
- Rate-limit counters are process-local. OTP attempts are tracked in MongoDB.
- Expired seats can take a cleanup cycle to become available. Some booking and administrative operations span multiple documents.
- Deployment and capacity figures: TODO(me).

[Architecture](docs/ARCHITECTURE.md) | [Security](SECURITY.md) | [Contributions](CONTRIBUTIONS.md)
