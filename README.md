# Multi-tenant Restaurant Ordering Platform

Fullstack app with React + TypeScript frontend, Express backend, PostgreSQL storage, JWT auth, role-based admin analytics, and Stripe payment support.

## Highlights
- **Single React app for many restaurants** via route `/t/:tenantSlug`.
- **Multi-tenant backend** resolves tenant config/data dynamically from PostgreSQL.
- **Auth**: customer registration/login and JWT sessions.
- **Admin analytics dashboard** (`admin` role only).
- **Ordering + cart + checkout** with Stripe Payment Intents.
- **Card saving support** through Stripe customer + `setup_future_usage`.

> Security note: Card details are never stored directly in this codebase. Saved payment methods are tokenized and stored by Stripe.

## Quick start

1. Start PostgreSQL:
   ```bash
   docker compose up -d
   ```
2. Install deps:
   ```bash
   npm install
   ```
3. Create env file:
   ```bash
   cp backend/.env.example backend/.env
   ```
4. Run app:
   ```bash
   npm run dev
   ```

If the target database in `DATABASE_URL` does not exist, the backend now attempts to create it automatically (using the same DB user by connecting to the `postgres` database first).

Frontend: `http://localhost:5173/t/demo-diner`
Backend: `http://localhost:4000`

## Multi-tenant behavior
Tenant config is loaded from `GET /api/tenant/:tenantSlug/config` (name/theme/Stripe publishable key), and menu items are loaded from tenant-scoped tables.

## Creating an admin owner account
To view analytics, set a user role to `admin` in DB:
```sql
UPDATE users SET role='admin' WHERE email='owner@demo.com';
```
