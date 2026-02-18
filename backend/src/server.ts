import express from "express";
import cors from "cors";
import bcrypt from "bcryptjs";
import Stripe from "stripe";
import dotenv from "dotenv";
import { z } from "zod";
import { pool, runMigrations } from "./db";
import { requireAuth, requireAdmin, signToken, AuthenticatedRequest } from "./auth";

dotenv.config();
const app = express();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || "sk_test_placeholder", { apiVersion: "2024-06-20" });

app.use(cors());
app.use(express.json());

const tenantSchema = z.object({ tenantSlug: z.string().min(1) });

async function getTenantBySlug(tenantSlug: string) {
  const { rows } = await pool.query("SELECT * FROM tenants WHERE slug = $1", [tenantSlug]);
  return rows[0];
}

app.get("/health", (_, res) => res.json({ ok: true }));

app.get("/api/tenant/:tenantSlug/config", async (req, res) => {
  const { tenantSlug } = tenantSchema.parse(req.params);
  const tenant = await getTenantBySlug(tenantSlug);
  if (!tenant) return res.status(404).json({ error: "Tenant not found" });
  return res.json({
    slug: tenant.slug,
    name: tenant.name,
    themeColor: tenant.theme_color,
    publishableKey: process.env.STRIPE_PUBLISHABLE_KEY || "pk_test_placeholder"
  });
});

app.get("/api/tenant/:tenantSlug/menu", async (req, res) => {
  const { tenantSlug } = tenantSchema.parse(req.params);
  const tenant = await getTenantBySlug(tenantSlug);
  if (!tenant) return res.status(404).json({ error: "Tenant not found" });
  const items = await pool.query(
    "SELECT id, name, description, price_cents, image_url FROM menu_items WHERE tenant_id = $1 AND is_active = true ORDER BY name",
    [tenant.id]
  );
  return res.json(items.rows);
});

app.post("/api/auth/register", async (req, res) => {
  const schema = z.object({ tenantSlug: z.string(), email: z.string().email(), password: z.string().min(8) });
  const body = schema.parse(req.body);
  const tenant = await getTenantBySlug(body.tenantSlug);
  if (!tenant) return res.status(404).json({ error: "Tenant not found" });
  const hash = await bcrypt.hash(body.password, 10);
  try {
    const created = await pool.query(
      "INSERT INTO users (tenant_id, email, password_hash, role) VALUES ($1,$2,$3,'customer') RETURNING id, role",
      [tenant.id, body.email.toLowerCase(), hash]
    );
    const token = signToken({ userId: created.rows[0].id, tenantId: tenant.id, role: created.rows[0].role });
    return res.json({ token });
  } catch {
    return res.status(409).json({ error: "User already exists" });
  }
});

app.post("/api/auth/login", async (req, res) => {
  const schema = z.object({ tenantSlug: z.string(), email: z.string().email(), password: z.string() });
  const body = schema.parse(req.body);
  const tenant = await getTenantBySlug(body.tenantSlug);
  if (!tenant) return res.status(404).json({ error: "Tenant not found" });
  const users = await pool.query("SELECT * FROM users WHERE tenant_id = $1 AND email = $2", [tenant.id, body.email.toLowerCase()]);
  const user = users.rows[0];
  if (!user || !(await bcrypt.compare(body.password, user.password_hash))) {
    return res.status(401).json({ error: "Invalid credentials" });
  }
  const token = signToken({ userId: user.id, tenantId: tenant.id, role: user.role });
  return res.json({ token, role: user.role });
});

app.get("/api/admin/:tenantSlug/analytics", requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
  const { tenantSlug } = tenantSchema.parse(req.params);
  const tenant = await getTenantBySlug(tenantSlug);
  if (!tenant) return res.status(404).json({ error: "Tenant not found" });
  if (req.auth?.tenantId !== tenant.id) return res.status(403).json({ error: "Tenant mismatch" });

  const [revenue, orderCount, topItems] = await Promise.all([
    pool.query("SELECT COALESCE(SUM(total_cents),0) AS revenue FROM orders WHERE tenant_id=$1 AND status='paid'", [tenant.id]),
    pool.query("SELECT COUNT(*)::int AS orders FROM orders WHERE tenant_id=$1", [tenant.id]),
    pool.query(
      `SELECT mi.name, SUM(oi.quantity)::int AS sold
       FROM order_items oi
       JOIN orders o ON oi.order_id = o.id
       JOIN menu_items mi ON oi.menu_item_id = mi.id
       WHERE o.tenant_id = $1
       GROUP BY mi.name
       ORDER BY sold DESC
       LIMIT 5`,
      [tenant.id]
    )
  ]);

  return res.json({
    revenueCents: Number(revenue.rows[0].revenue),
    orderCount: orderCount.rows[0].orders,
    topItems: topItems.rows
  });
});

app.post("/api/checkout/:tenantSlug/create-payment-intent", requireAuth, async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    items: z.array(z.object({ menuItemId: z.string().uuid(), quantity: z.number().int().positive() })),
    saveCard: z.boolean().default(false)
  });
  const { tenantSlug } = tenantSchema.parse(req.params);
  const body = schema.parse(req.body);
  const tenant = await getTenantBySlug(tenantSlug);
  if (!tenant || req.auth?.tenantId !== tenant.id) return res.status(403).json({ error: "Unauthorized tenant" });

  const ids = body.items.map((i) => i.menuItemId);
  const menu = await pool.query("SELECT id, price_cents FROM menu_items WHERE tenant_id = $1 AND id = ANY($2::uuid[])", [tenant.id, ids]);
  const priceMap = new Map(menu.rows.map((m) => [m.id, m.price_cents as number]));
  const total = body.items.reduce((sum, item) => sum + (priceMap.get(item.menuItemId) || 0) * item.quantity, 0);

  if (total <= 0) return res.status(400).json({ error: "Invalid cart" });

  const userRes = await pool.query("SELECT stripe_customer_id, email FROM users WHERE id = $1", [req.auth?.userId]);
  const user = userRes.rows[0];
  let customerId = user.stripe_customer_id as string | null;

  if (body.saveCard && !customerId) {
    const customer = await stripe.customers.create({ email: user.email, metadata: { tenant: tenant.slug } });
    customerId = customer.id;
    await pool.query("UPDATE users SET stripe_customer_id=$1 WHERE id=$2", [customerId, req.auth?.userId]);
  }

  const paymentIntent = await stripe.paymentIntents.create({
    amount: total,
    currency: "usd",
    automatic_payment_methods: { enabled: true },
    customer: customerId ?? undefined,
    setup_future_usage: body.saveCard ? "off_session" : undefined,
    metadata: { tenantId: tenant.id, userId: req.auth!.userId }
  });

  const order = await pool.query(
    "INSERT INTO orders (tenant_id, user_id, status, total_cents, stripe_payment_intent_id) VALUES ($1,$2,'pending',$3,$4) RETURNING id",
    [tenant.id, req.auth?.userId, total, paymentIntent.id]
  );

  for (const item of body.items) {
    const unit = priceMap.get(item.menuItemId);
    if (!unit) continue;
    await pool.query(
      "INSERT INTO order_items (order_id, menu_item_id, quantity, unit_price_cents) VALUES ($1,$2,$3,$4)",
      [order.rows[0].id, item.menuItemId, item.quantity, unit]
    );
  }

  return res.json({ clientSecret: paymentIntent.client_secret });
});

app.post("/api/checkout/webhook", express.raw({ type: "application/json" }), async (req, res) => {
  const sig = req.headers["stripe-signature"] as string;
  const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!endpointSecret) return res.status(400).send("No webhook secret configured");

  try {
    const event = stripe.webhooks.constructEvent(req.body, sig, endpointSecret);
    if (event.type === "payment_intent.succeeded") {
      const intent = event.data.object as Stripe.PaymentIntent;
      await pool.query("UPDATE orders SET status='paid' WHERE stripe_payment_intent_id=$1", [intent.id]);
    }
    return res.json({ received: true });
  } catch (err) {
    return res.status(400).send(`Webhook Error: ${(err as Error).message}`);
  }
});

const PORT = process.env.PORT || 4000;
runMigrations().then(() => {
  app.listen(PORT, () => {
    console.log(`Backend running on http://localhost:${PORT}`);
  });
});
