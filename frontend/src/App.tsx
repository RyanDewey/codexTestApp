import { useEffect, useMemo, useState } from 'react';
import { CardElement, Elements, useElements, useStripe } from '@stripe/react-stripe-js';
import { loadStripe } from '@stripe/stripe-js';
import { Navigate, Route, Routes, useParams } from 'react-router-dom';

type TenantConfig = { slug: string; name: string; themeColor: string; publishableKey: string };
type MenuItem = { id: string; name: string; description: string; price_cents: number; image_url: string | null };

type CartLine = MenuItem & { quantity: number };

const API = import.meta.env.VITE_API_URL || 'http://localhost:4000';

function TenantApp() {
  const { tenantSlug = 'demo-diner' } = useParams();
  const [tenant, setTenant] = useState<TenantConfig | null>(null);
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [token, setToken] = useState(localStorage.getItem('token') || '');
  const [role, setRole] = useState(localStorage.getItem('role') || 'customer');
  const [email, setEmail] = useState('owner@demo.com');
  const [password, setPassword] = useState('Password123!');
  const [analytics, setAnalytics] = useState<any>(null);

  useEffect(() => {
    Promise.all([
      fetch(`${API}/api/tenant/${tenantSlug}/config`).then(r => r.json()),
      fetch(`${API}/api/tenant/${tenantSlug}/menu`).then(r => r.json())
    ]).then(([config, items]) => {
      setTenant(config);
      setMenu(items);
    });
  }, [tenantSlug]);

  const stripePromise = useMemo(() => loadStripe(tenant?.publishableKey || 'pk_test_placeholder'), [tenant?.publishableKey]);

  const addToCart = (item: MenuItem) => {
    setCart(current => {
      const found = current.find(c => c.id === item.id);
      if (found) return current.map(c => c.id === item.id ? { ...c, quantity: c.quantity + 1 } : c);
      return [...current, { ...item, quantity: 1 }];
    });
  };

  const total = cart.reduce((sum, line) => sum + line.price_cents * line.quantity, 0);

  const handleAuth = async (mode: 'login' | 'register') => {
    const res = await fetch(`${API}/api/auth/${mode}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantSlug, email, password })
    });
    const data = await res.json();
    if (data.token) {
      setToken(data.token);
      localStorage.setItem('token', data.token);
      localStorage.setItem('role', data.role || 'customer');
      setRole(data.role || 'customer');
    } else {
      alert(data.error || 'Auth failed');
    }
  };

  const loadAnalytics = async () => {
    const res = await fetch(`${API}/api/admin/${tenantSlug}/analytics`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const data = await res.json();
    setAnalytics(data);
  };

  if (!tenant) return <p>Loading tenant...</p>;

  return (
    <div className="page" style={{ ['--theme' as string]: tenant.themeColor }}>
      <header>
        <h1>{tenant.name}</h1>
        <p>Multi-tenant ordering experience for {tenant.slug}</p>
      </header>

      {!token && (
        <section className="auth card">
          <h2>Sign in</h2>
          <input value={email} onChange={e => setEmail(e.target.value)} placeholder="email" />
          <input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="password" />
          <div className="row">
            <button onClick={() => handleAuth('login')}>Login</button>
            <button onClick={() => handleAuth('register')}>Register</button>
          </div>
        </section>
      )}

      <section className="menu-grid">
        {menu.map(item => (
          <article className="card" key={item.id}>
            {item.image_url && <img src={item.image_url} alt={item.name} />}
            <h3>{item.name}</h3>
            <p>{item.description}</p>
            <strong>${(item.price_cents / 100).toFixed(2)}</strong>
            <button onClick={() => addToCart(item)}>Add to cart</button>
          </article>
        ))}
      </section>

      <section className="card cart">
        <h2>Cart ({cart.length})</h2>
        {cart.map(c => <p key={c.id}>{c.name} × {c.quantity}</p>)}
        <h3>Total ${(total / 100).toFixed(2)}</h3>
        {token ? (
          <Elements stripe={stripePromise}>
            <CheckoutForm API={API} tenantSlug={tenantSlug} token={token} cart={cart} />
          </Elements>
        ) : <p>Login to checkout</p>}
      </section>

      {role === 'admin' && token && (
        <section className="card">
          <h2>Owner analytics dashboard</h2>
          <button onClick={loadAnalytics}>Refresh analytics</button>
          {analytics && (
            <div>
              <p>Total revenue: ${(analytics.revenueCents / 100).toFixed(2)}</p>
              <p>Order count: {analytics.orderCount}</p>
              <ul>{analytics.topItems?.map((x: any) => <li key={x.name}>{x.name}: {x.sold}</li>)}</ul>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function CheckoutForm({ API, tenantSlug, token, cart }: { API: string; tenantSlug: string; token: string; cart: CartLine[] }) {
  const stripe = useStripe();
  const elements = useElements();
  const [saveCard, setSaveCard] = useState(true);

  const pay = async () => {
    if (!stripe || !elements || cart.length === 0) return;
    const intent = await fetch(`${API}/api/checkout/${tenantSlug}/create-payment-intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ items: cart.map(c => ({ menuItemId: c.id, quantity: c.quantity })), saveCard })
    }).then(r => r.json());

    const card = elements.getElement(CardElement);
    if (!card) return;

    const result = await stripe.confirmCardPayment(intent.clientSecret, {
      payment_method: { card }
    });
    if (result.error) alert(result.error.message);
    else alert('Payment successful!');
  };

  return (
    <div>
      <CardElement />
      <label><input type="checkbox" checked={saveCard} onChange={e => setSaveCard(e.target.checked)} /> Save card for future orders</label>
      <button onClick={pay}>Checkout with Stripe</button>
    </div>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/t/:tenantSlug" element={<TenantApp />} />
      <Route path="*" element={<Navigate to="/t/demo-diner" />} />
    </Routes>
  );
}
