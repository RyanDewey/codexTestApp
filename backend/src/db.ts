import { Pool } from "pg";
import dotenv from "dotenv";

dotenv.config();

const connectionString = process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5432/ordering";

export const pool = new Pool({
  connectionString
});

function quoteIdentifier(identifier: string) {
  return `"${identifier.replace(/"/g, '""')}"`;
}

async function ensureDatabaseExists() {
  try {
    await pool.query("SELECT 1");
    return;
  } catch (error) {
    const pgError = error as { code?: string; message?: string };
    if (pgError.code !== "3D000") {
      throw error;
    }
  }

  const url = new URL(connectionString);
  const databaseName = url.pathname.replace(/^\//, "");
  if (!databaseName) {
    throw new Error("DATABASE_URL must include a database name");
  }

  const adminUrl = new URL(connectionString);
  adminUrl.pathname = "/postgres";

  const adminPool = new Pool({ connectionString: adminUrl.toString() });
  try {
    await adminPool.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`);
    console.log(`Created missing database \"${databaseName}\".`);
  } catch (error) {
    const pgError = error as { code?: string };
    if (pgError.code !== "42P04") {
      throw error;
    }
  } finally {
    await adminPool.end();
  }
}

export async function runMigrations() {
  await ensureDatabaseExists();

  await pool.query(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    CREATE TABLE IF NOT EXISTS tenants (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      slug TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      theme_color TEXT NOT NULL DEFAULT '#1d4ed8',
      stripe_account_id TEXT
    );

    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('customer','admin')),
      stripe_customer_id TEXT,
      UNIQUE(tenant_id, email)
    );

    CREATE TABLE IF NOT EXISTS menu_items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      price_cents INTEGER NOT NULL,
      image_url TEXT,
      is_active BOOLEAN NOT NULL DEFAULT true
    );

    CREATE TABLE IF NOT EXISTS orders (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      total_cents INTEGER NOT NULL,
      stripe_payment_intent_id TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      menu_item_id UUID NOT NULL REFERENCES menu_items(id),
      quantity INTEGER NOT NULL,
      unit_price_cents INTEGER NOT NULL
    );
  `);

  const { rows } = await pool.query("SELECT id FROM tenants WHERE slug = 'demo-diner' LIMIT 1");
  if (rows.length === 0) {
    const tenant = await pool.query(
      "INSERT INTO tenants (slug, name, theme_color) VALUES ($1,$2,$3) RETURNING id",
      ["demo-diner", "Demo Diner", "#dc2626"]
    );
    const tenantId = tenant.rows[0].id;
    await pool.query(
      `INSERT INTO menu_items (tenant_id, name, description, price_cents, image_url) VALUES
      ($1, 'Classic Burger', 'Beef patty, lettuce, tomato, brioche bun', 1299, 'https://images.unsplash.com/photo-1568901346375-23c9450c58cd'),
      ($1, 'Truffle Fries', 'Crispy fries with truffle oil and parmesan', 699, 'https://images.unsplash.com/photo-1573080496219-bb080dd4f877'),
      ($1, 'Lemonade', 'Fresh squeezed lemonade', 399, 'https://images.unsplash.com/photo-1621263764928-df1444c5e859')`,
      [tenantId]
    );
  }
}
