// Pesapal API 3.0 payments. One Pesapal merchant account (key + secret) per country.
// Secrets are read from Worker secrets: PESAPAL_ENV, PESAPAL_<KE|UG|TZ|MW>_KEY / _SECRET.
const COUNTRIES = {
  KE: { name: 'Kenya', currency: 'KES' },
  UG: { name: 'Uganda', currency: 'UGX' },
  TZ: { name: 'Tanzania', currency: 'TZS' },
  MW: { name: 'Malawi', currency: 'MWK' },
  RW: { name: 'Rwanda', currency: 'RWF' },
  ZM: { name: 'Zambia', currency: 'ZMW' },
  ZW: { name: 'Zimbabwe', currency: 'USD' }
};
const mode = env => (env.PESAPAL_ENV === 'live' ? 'live' : 'sandbox');
const base = env => (mode(env) === 'live' ? 'https://pay.pesapal.com/v3' : 'https://cybqa.pesapal.com/pesapalv3');
const hasKeys = (env, cc) => !!(env['PESAPAL_' + cc + '_KEY'] && env['PESAPAL_' + cc + '_SECRET']);

let ready = false;
async function init(db) {
  if (ready) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS payments (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, country TEXT NOT NULL, currency TEXT NOT NULL, amount REAL NOT NULL, merchant_ref TEXT UNIQUE, tracking_id TEXT, status TEXT NOT NULL DEFAULT \'pending\', method TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)'),
    db.prepare('CREATE TABLE IF NOT EXISTS pay_config (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  ]);
  ready = true;
}

async function getRate(db, cc) {
  if (cc === 'KE') return 1;
  const r = await db.prepare('SELECT value FROM pay_config WHERE key = ?').bind('rate:' + cc).first();
  const n = r ? Number(r.value) : 0;
  return n > 0 ? n : 0;
}

const tokens = new Map();
async function getToken(env, cc) {
  const k = mode(env) + cc, c = tokens.get(k);
  if (c && c.exp > Date.now()) return c.token;
  const r = await fetch(base(env) + '/api/Auth/RequestToken', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ consumer_key: env['PESAPAL_' + cc + '_KEY'], consumer_secret: env['PESAPAL_' + cc + '_SECRET'] })
  });
  const d = await r.json().catch(() => ({}));
  if (!d.token) throw new Error('Pesapal login failed for ' + cc + ': ' + ((d.error && d.error.message) || d.message || r.status));
  tokens.set(k, { token: d.token, exp: Date.now() + 4 * 60 * 1000 });
  return d.token;
}

async function api(env, cc, path, method, body) {
  const token = await getToken(env, cc);
  const r = await fetch(base(env) + path, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: body ? JSON.stringify(body) : undefined
  });
  return r.json().catch(() => ({}));
}

async function getIpn(env, cc, origin) {
  const key = `ipn:${mode(env)}:${cc}:${origin}`;
  const row = await env.DB.prepare('SELECT value FROM pay_config WHERE key = ?').bind(key).first();
  if (row) return row.value;
  const d = await api(env, cc, '/api/URLSetup/RegisterIPN', 'POST', { url: origin + '/api/public/pay-ipn', ipn_notification_type: 'GET' });
  if (!d.ipn_id) throw new Error('IPN registration failed: ' + JSON.stringify(d.error || d.message || d));
  await env.DB.prepare('INSERT OR REPLACE INTO pay_config(key, value) VALUES(?, ?)').bind(key, d.ipn_id).run();
  return d.ipn_id;
}

// Never trust the browser or the IPN query: ask Pesapal for the real status.
async function verify(env, tracking) {
  const db = env.DB;
  const p = await db.prepare('SELECT * FROM payments WHERE tracking_id = ?').bind(tracking).first();
  if (!p) return null;
  if (p.status === 'completed') return p;
  const d = await api(env, p.country, '/api/Transactions/GetTransactionStatus?orderTrackingId=' + encodeURIComponent(tracking), 'GET');
  const s = String(d.payment_status_description || '').toLowerCase();
  let status = p.status;
  if (s === 'completed') status = (String(d.currency) === p.currency && Number(d.amount) >= p.amount - 0.01) ? 'completed' : 'mismatch';
  else if (s === 'failed' || s === 'invalid') status = 'failed';
  else if (s === 'reversed') status = 'reversed';
  if (status !== p.status) {
    const ops = [db.prepare('UPDATE payments SET status = ?, method = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(status, String(d.payment_method || ''), p.id)];
    if (status === 'completed') ops.push(db.prepare("UPDATE orders SET payment_status = 'paid' WHERE id = ?").bind(p.order_id));
    if (status === 'reversed') ops.push(db.prepare("UPDATE orders SET payment_status = 'refunded' WHERE id = ?").bind(p.order_id));
    await db.batch(ops);
  }
  return { ...p, status };
}

export async function publicPay(request, env, path, method, json) {
  const db = env.DB;
  await init(db);
  const url = new URL(request.url), origin = url.origin;

  if (path === '/api/public/pay-countries') {
    const out = [];
    for (const [code, c] of Object.entries(COUNTRIES)) {
      const rate = await getRate(db, code);
      if (hasKeys(env, code) && rate) out.push({ code, name: c.name, currency: c.currency, rate });
    }
    return json(out);
  }

  if (path === '/api/public/pay-ipn') {
    const t = url.searchParams.get('OrderTrackingId') || '';
    if (t) { try { await verify(env, t); } catch (e) { console.error('ipn verify', e.message); } }
    return json({ orderNotificationType: 'IPNCHANGE', orderTrackingId: t, orderMerchantReference: url.searchParams.get('OrderMerchantReference') || '', status: 200 });
  }

  if (method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  const b = await request.json().catch(() => ({}));

  if (path === '/api/public/pay-check') {
    try {
      const p = await verify(env, String(b.tracking || ''));
      if (!p) return json({ error: 'Payment not found.' }, 404);
      return json({ status: p.status, order_id: p.order_id });
    } catch (e) { console.error('check', e.message); return json({ error: 'Could not check the payment right now.' }, 502); }
  }

  if (path === '/api/public/pay-start') {
    const orderId = Number(b.orderId), cc = String(b.country || '').toUpperCase();
    const phone = String(b.phone || '').replace(/[\s+]/g, '');
    if (!orderId || !COUNTRIES[cc]) return json({ error: 'Choose your country first.' }, 400);
    const rate = await getRate(db, cc);
    if (!hasKeys(env, cc) || !rate) return json({ error: 'Online payment is not available for that country yet.' }, 400);
    const o = await db.prepare(
      "SELECT o.id, o.total, o.payment_status, s.name AS service FROM orders o JOIN services s ON s.id = o.service_id " +
      "JOIN guest_contacts g ON g.order_id = o.id WHERE o.id = ? AND replace(replace(g.phone, ' ', ''), '+', '') = ?"
    ).bind(orderId, phone).first();
    if (!o) return json({ error: 'Order not found.' }, 404);
    if (o.payment_status === 'paid') return json({ error: 'This order is already paid.' }, 400);
    const cur = COUNTRIES[cc].currency, raw = o.total * rate;
    const amount = cur === 'KES' ? Number(raw.toFixed(2)) : Math.round(raw);
    if (!(amount > 0)) return json({ error: 'This order has no amount to pay.' }, 400);
    const ref = `HB${orderId}-${Date.now().toString(36)}`;
    try {
      const ipn = await getIpn(env, cc, origin);
      const d = await api(env, cc, '/api/Transactions/SubmitOrderRequest', 'POST', {
        id: ref, currency: cur, amount, description: `Order #${orderId} ${o.service}`.slice(0, 90),
        callback_url: origin + '/', redirect_mode: 'PARENT_WINDOW', notification_id: ipn,
        billing_address: { phone_number: phone, country_code: cc, first_name: 'Customer' }
      });
      if (!d.redirect_url || !d.order_tracking_id) throw new Error(JSON.stringify(d.error || d.message || d));
      await db.prepare('INSERT INTO payments(order_id, country, currency, amount, merchant_ref, tracking_id) VALUES(?,?,?,?,?,?)')
        .bind(orderId, cc, cur, amount, ref, d.order_tracking_id).run();
      return json({ redirect_url: d.redirect_url });
    } catch (e) {
      console.error('pesapal start', e.message);
      return json({ error: 'Could not start the payment. Please try again or contact us.' }, 502);
    }
  }
  return json({ error: 'Not found.' }, 404);
}

// Admin only (the caller has already checked the role). Never returns keys or secrets.
export async function payAdmin(name, request, env, json) {
  const db = env.DB;
  await init(db);

  if (name === 'pay-list') {
    const r = await db.prepare(
      'SELECT id, order_id, country, currency, amount, status, method, merchant_ref, created_at FROM payments ORDER BY id DESC LIMIT 200'
    ).all();
    return json({ items: r.results });
  }

  if (name === 'pay-rates-get') {
    const countries = [];
    for (const [code, c] of Object.entries(COUNTRIES)) {
      countries.push({ code, name: c.name, currency: c.currency, rate: await getRate(db, code), keys: hasKeys(env, code) });
    }
    return json({ mode: mode(env), countries });
  }

  const b = await request.json().catch(() => ({}));
  if (name === 'pay-rates-save') {
    const rates = b.rates && typeof b.rates === 'object' ? b.rates : {};
    for (const cc of ['UG', 'TZ', 'MW', 'RW', 'ZM', 'ZW']) {
      const v = Number(rates[cc]);
      if (Number.isFinite(v) && v > 0 && v <= 10000000) {
        await db.prepare('INSERT OR REPLACE INTO pay_config(key, value) VALUES(?, ?)').bind('rate:' + cc, String(v)).run();
      }
    }
    return json({ ok: true });
  }
  return json({ error: 'Unknown action.' }, 404);
}
