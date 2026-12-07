// Public routes (no login): place an order as a guest, and track it.
const GUEST_EMAIL = 'guest@hubbooster.invalid';
const clean = (v, n) => String(v ?? '').trim().slice(0, n);

export async function guestRoutes(request, env, path, method, json) {
  if (method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  const db = env.DB;
  const b = await request.json().catch(() => ({}));

  if (path === '/api/track') {
    const id = Number(b.id);
    const email = clean(b.email, 120).toLowerCase();
    if (!id || !email) return json({ error: 'Enter your order number and email.' }, 400);
    const o = await db.prepare(
      'SELECT o.id, s.name AS service, o.quantity, o.total, o.status, o.payment_status, o.created_at ' +
      'FROM orders o JOIN services s ON s.id = o.service_id JOIN guest_contacts g ON g.order_id = o.id ' +
      'WHERE o.id = ? AND lower(g.email) = ?'
    ).bind(id, email).first();
    if (!o) return json({ error: 'No order found. Check the number and email.' }, 404);
    return json(o);
  }

  // /api/guest-order
  if (clean(b.website, 50)) return json({ success: true, order_id: 0, total: 0 }, 201); // spam trap

  const serviceId = Number(b.serviceId);
  const quantity = Number(b.quantity);
  const link = clean(b.link, 500);
  const name = clean(b.name, 80);
  const email = clean(b.email, 120).toLowerCase();
  const phone = clean(b.phone, 25);

  if (!Number.isInteger(serviceId) || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000000)
    return json({ error: 'Choose a service and enter a valid quantity.' }, 400);
  let url = null;
  try { url = new URL(link); } catch (e) {}
  if (!url || !/^https?:$/.test(url.protocol)) return json({ error: 'Enter a valid link starting with https://' }, 400);
  if (name.length < 2) return json({ error: 'Enter your name.' }, 400);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: 'Enter a valid email address.' }, 400);
  if (!/^\+?[0-9 ]{9,15}$/.test(phone)) return json({ error: 'Enter a valid phone number.' }, 400);

  const ip = request.headers.get('CF-Connecting-IP') || '';
  const recent = await db.prepare(
    "SELECT COUNT(*) AS c FROM guest_contacts WHERE ip = ? AND created_at > datetime('now', '-1 hour')"
  ).bind(ip).first();
  if (recent.c >= 5) return json({ error: 'Too many orders from this connection. Try again in an hour.' }, 429);

  const service = await db.prepare('SELECT * FROM services WHERE id = ? AND active = 1').bind(serviceId).first();
  if (!service) return json({ error: 'That service is not available.' }, 404);

  await db.prepare(
    "INSERT OR IGNORE INTO users(name, email, password_hash, salt, role) VALUES('Guest customer', ?, '!', '!', 'guest')"
  ).bind(GUEST_EMAIL).run();
  const guest = await db.prepare('SELECT id FROM users WHERE email = ?').bind(GUEST_EMAIL).first();

  const total = Number((service.price * quantity / 1000).toFixed(2));
  const order = await db.prepare(
    'INSERT INTO orders(user_id, service_id, link, quantity, total) VALUES(?,?,?,?,?)'
  ).bind(guest.id, serviceId, link, quantity, total).run();
  const orderId = order.meta.last_row_id;

  await db.prepare('INSERT INTO guest_contacts(order_id, name, email, phone, ip) VALUES(?,?,?,?,?)')
    .bind(orderId, name, email, phone, ip).run();

  return json({ success: true, order_id: orderId, total }, 201);
}
