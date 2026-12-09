// Admin API routes for Hubbooster. Every route requires a logged-in admin.
import { siteAdmin } from './site.js';
import { contentAdmin, unreadCount } from './content.js';
import { payAdmin } from './pay.js';
import { adminAiChat } from './ai.js';
const POSTS = ['ai', 'create-free-order', 'service-save', 'order-status', 'site-save', 'site-publish', 'site-restore', 'tm-save', 'tm-delete', 'msg-update', 'msg-delete', 'pay-rates-save'];
const ROUTES = ['ai', 'create-free-order', 'stats', 'customers', 'services', 'all-orders', 'site-get', 'tm-list', 'msg-list', 'pay-list', 'pay-rates-get', ...POSTS];
const ORDER_STATUS = ['pending', 'processing', 'completed', 'cancelled'];
const PAY_STATUS = ['unpaid', 'paid', 'refunded', 'admin_free'];

export async function adminRoutes(request, env, user, path, method, json) {
  const name = path.replace('/api/admin/', '');
  if (!path.startsWith('/api/admin/') || !ROUTES.includes(name)) return null;

  if (!user) return json({ error: 'Please log in first.' }, 401);
  if (user.role !== 'admin') return json({ error: 'Admin access only.' }, 403);

  if (name === 'ai') return adminAiChat(request, env, json);
  const isPost = POSTS.includes(name);
  if (isPost !== (method === 'POST')) return json({ error: 'Method not allowed.' }, 405);

  if (name.startsWith('site-')) return siteAdmin(name, request, env, json);
  if (name.startsWith('tm-') || name.startsWith('msg-')) return contentAdmin(name, request, env, json);
  if (name.startsWith('pay-')) return payAdmin(name, request, env, json);

  const db = env.DB;

  if (name === 'stats') {
    const users = await db.prepare("SELECT COUNT(*) AS c FROM users WHERE role != 'guest'").first();
    const o = await db.prepare(
      "SELECT COUNT(*) AS c, SUM(CASE WHEN payment_status='paid' THEN total ELSE 0 END) AS revenue, " +
      "SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pending FROM orders"
    ).first();
    return json({ users: users.c, orders: o.c, revenue: o.revenue || 0, pending: o.pending || 0, unread: await unreadCount(db) });
  }

  if (name === 'customers') {
    const r = await db.prepare(
      'SELECT u.id, u.name, u.email, u.role, u.created_at, COUNT(o.id) AS orders ' +
      "FROM users u LEFT JOIN orders o ON o.user_id = u.id WHERE u.role != 'guest' GROUP BY u.id ORDER BY u.id DESC LIMIT 200"
    ).all();
    return json({ customers: r.results });
  }

  if (name === 'services') {
    const r = await db.prepare('SELECT * FROM services ORDER BY id').all();
    return json({ services: r.results });
  }

  if (name === 'all-orders') {
    const r = await db.prepare(
      'SELECT o.id, COALESCE(NULLIF(g.name, \'\'), u.name) AS customer, COALESCE(g.email, u.email) AS email, g.phone AS phone, ' +
      '(g.order_id IS NOT NULL) AS guest, s.name AS service, o.link, o.quantity, o.total, ' +
      'o.status, o.payment_status, o.created_at FROM orders o ' +
      'JOIN users u ON u.id = o.user_id JOIN services s ON s.id = o.service_id ' +
      'LEFT JOIN guest_contacts g ON g.order_id = o.id ' +
      'ORDER BY o.id DESC LIMIT 200'
    ).all();
    return json({ orders: r.results });
  }

  const b = await request.json().catch(() => ({}));

  if (name === 'create-free-order') {
    const customerId = Number(b.customer_id);
    const serviceId = Number(b.service_id);
    const quantity = Number(b.quantity);
    const link = String(b.link || '').trim().slice(0, 2000);

    if (!Number.isSafeInteger(customerId) || customerId < 1)
      return json({ error: 'Select a valid customer.' }, 400);
    if (!Number.isSafeInteger(serviceId) || serviceId < 1)
      return json({ error: 'Select a valid service.' }, 400);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000000)
      return json({ error: 'Enter a valid quantity.' }, 400);
    if (!link)
      return json({ error: 'Enter the customer link.' }, 400);

    let parsedLink;
    try { parsedLink = new URL(link); }
    catch { return json({ error: 'Enter a valid HTTP or HTTPS link.' }, 400); }
    if (!['http:', 'https:'].includes(parsedLink.protocol))
      return json({ error: 'Only HTTP and HTTPS links are allowed.' }, 400);

    const customer = await db.prepare(
      "SELECT id FROM users WHERE id=? AND role='customer'"
    ).bind(customerId).first();
    if (!customer) return json({ error: 'Customer not found.' }, 404);

    const service = await db.prepare(
      'SELECT id, price FROM services WHERE id=? AND active=1'
    ).bind(serviceId).first();
    if (!service) return json({ error: 'Active service not found.' }, 404);

    const total = Number((service.price * quantity / 1000).toFixed(2));
    const result = await db.prepare(
      "INSERT INTO orders(user_id, service_id, link, quantity, total, status, payment_status) VALUES(?,?,?,?,?,'pending','admin_free')"
    ).bind(customerId, serviceId, link, quantity, total).run();

    return json({
      ok: true,
      order_id: result.meta.last_row_id,
      total,
      payment_status: 'admin_free'
    }, 201);
  }

  if (name === 'order-status') {
    const id = Number(b.id);
    if (!id) return json({ error: 'Missing order id.' }, 400);
    if (b.status !== undefined) {
      if (!ORDER_STATUS.includes(b.status)) return json({ error: 'Invalid order status.' }, 400);
      await db.prepare('UPDATE orders SET status=? WHERE id=?').bind(b.status, id).run();
    }
    if (b.payment_status !== undefined) {
      if (!PAY_STATUS.includes(b.payment_status)) return json({ error: 'Invalid payment status.' }, 400);
      await db.prepare('UPDATE orders SET payment_status=? WHERE id=?').bind(b.payment_status, id).run();
    }
    if (b.total !== undefined) {
      const t = Number(b.total);
      if (!Number.isFinite(t) || t < 0) return json({ error: 'Enter a valid total.' }, 400);
      await db.prepare('UPDATE orders SET total=? WHERE id=?').bind(t, id).run();
    }
    return json({ ok: true });
  }

  // service-save: create when no id, otherwise update
  const svcName = String(b.name || '').trim().slice(0, 120);
  const platform = String(b.platform || '').trim().slice(0, 60);
  const description = String(b.description || '').trim().slice(0, 500);
  const price = Number(b.price);
  const active = b.active ? 1 : 0;
  if (!svcName || !platform) return json({ error: 'Name and platform are required.' }, 400);
  if (!Number.isFinite(price) || price < 0) return json({ error: 'Enter a valid price.' }, 400);

  if (b.id) {
    await db.prepare('UPDATE services SET name=?, platform=?, description=?, price=?, active=? WHERE id=?')
      .bind(svcName, platform, description, price, active, Number(b.id)).run();
  } else {
    await db.prepare('INSERT INTO services(name, platform, description, price, active) VALUES (?,?,?,?,?)')
      .bind(svcName, platform, description, price, active).run();
  }
  return json({ ok: true });
}
