# Life Tracker

A personal web app for tasks, gym training, food and health, and a wishlist. It started as a university Azure course project and is now in daily use, running on Vercel and Neon. Sign-in is limited to an allowlist, so there is no public demo.

## Features

- **Tasks:** daily and one-off tasks, with a history of each day's progress
- **Gym:** workout routines, set logging, exercise swaps, deload weeks, history and a 3D muscle map
- **Health:** weigh-ins and trend, meals, water, steps and a shopping list
- **Wishlist:** categorised items
- **Installable (PWA)** on a phone, with light and dark themes

## Stack

Next.js 16 (App Router), React, TypeScript, PostgreSQL (27 tables) with Drizzle ORM, NextAuth, Zod, Vitest, Playwright, Docker, GitHub Actions, Azure (Bicep).

## Engineering

- **Tests:** more than 1,600, with Vitest against a real PostgreSQL database and Playwright end-to-end tests that include accessibility scans
- **CI:** lint, type check, tests, container image scans (Trivy), dependency audits and secret scanning (gitleaks); `main` accepts changes only through a pull request that passes
- **Security:** every query is scoped to the signed-in user and covered by authorization tests, the app connects with a least-privilege database role, and responses carry a Content Security Policy
- **Backups:** weekly, encrypted database dumps
- **Azure setup:** private networking, Key Vault, managed identity and scripted deploy and teardown, with a queue and worker for push reminders ([`infra/main.bicep`](infra/main.bicep))
- **Built with AI coding agents** under written rules: [`CLAUDE.md`](CLAUDE.md), with the design and its decisions recorded in [`docs/kb`](docs/kb/INDEX.md)

## Run it locally

You need Node 24 and Docker.

```bash
cp .env.example .env
docker compose up -d --wait
npm ci
npm run db:migrate
npm run dev
```

Open http://localhost:3000. With `AUTH_DEV=true`, as in the example file, you can sign in locally as a development user without setting up an identity provider.

To fill it with sample data, open the Gym page once, then run `npm run seed:dev` and sign in as `demo`.

## Tests

```bash
npm run check   # lint, type check, unit and integration tests, docs check (needs the database and Python 3)
npm run e2e     # end-to-end tests (first run: npx playwright install chromium)
```

## Layout

| Path | Content |
|------|---------|
| `app/` | Pages and components, one folder per feature |
| `src/` | Server actions, data access, validation and database schema |
| `drizzle/` | SQL migrations |
| `tests/` | Vitest and Playwright tests |
| `worker/` | Push reminder worker (Azure) |
| `infra/`, `scripts/` | Azure deployment and maintenance scripts |
