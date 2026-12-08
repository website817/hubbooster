// Testimonials (admin managed, public read) and contact messages (public send, admin inbox).
const str = (v, n) => String(v ?? '').trim().slice(0, n);

let ready = false;
async function init(db) {
  if (ready) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS testimonials (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, text TEXT NOT NULL, visible INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP)'),
    db.prepare('CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL, message TEXT NOT NULL, is_read INTEGER NOT NULL DEFAULT 0, ip TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP)')
  ]);
  ready = true;
}

export async function unreadCount(db) {
  await init(db);
  const r = await db.prepare('SELECT COUNT(*) AS c FROM messages WHERE is_read = 0').first();
  return r.c;
}

export async function publicTestimonials(env) {
  await init(env.DB);
  const r = await env.DB.prepare('SELECT name, text FROM testimonials WHERE visible = 1 ORDER BY id DESC LIMIT 12').all();
  return new Response(JSON.stringify(r.results), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=20' }
  });
}

export async function submitContact(request, env, json) {
  await init(env.DB);
  const b = await request.json().catch(() => ({}));
  if (str(b.website, 50)) return json({ success: true }, 201); // spam trap
  const name = str(b.name, 80), phone = str(b.phone, 25), message = str(b.message, 1000);
  if (name.length < 2) return json({ error: 'Enter your name.' }, 400);
  if (!/^\+?[0-9 ]{9,15}$/.test(phone)) return json({ error: 'Enter a valid phone number.' }, 400);
  if (message.length < 5) return json({ error: 'Write a short message.' }, 400);
  const ip = request.headers.get('CF-Connecting-IP') || '';
  const recent = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM messages WHERE ip = ? AND created_at > datetime('now', '-1 hour')"
  ).bind(ip).first();
  if (recent.c >= 5) return json({ error: 'Too many messages from this connection. Try again later.' }, 429);
  await env.DB.prepare('INSERT INTO messages(name, phone, message, ip) VALUES(?,?,?,?)').bind(name, phone, message, ip).run();
  return json({ success: true }, 201);
}

// Admin only (the caller has already checked the role).
export async function contentAdmin(name, request, env, json) {
  const db = env.DB;
  await init(db);

  if (name === 'tm-list') {
    const r = await db.prepare('SELECT id, name, text, visible, created_at FROM testimonials ORDER BY id DESC').all();
    return json({ items: r.results });
  }
  if (name === 'msg-list') {
    const r = await db.prepare('SELECT id, name, phone, message, is_read, created_at FROM messages ORDER BY id DESC LIMIT 200').all();
    return json({ items: r.results });
  }

  const b = await request.json().catch(() => ({}));
  const id = Number(b.id);

  if (name === 'tm-save') {
    const n = str(b.name, 80), t = str(b.text, 500), v = b.visible ? 1 : 0;
    if (!n || t.length < 5) return json({ error: 'Enter a name and the testimonial text.' }, 400);
    if (id) await db.prepare('UPDATE testimonials SET name=?, text=?, visible=? WHERE id=?').bind(n, t, v, id).run();
    else await db.prepare('INSERT INTO testimonials(name, text, visible) VALUES(?,?,?)').bind(n, t, v).run();
    return json({ ok: true });
  }
  if (!id) return json({ error: 'Missing id.' }, 400);
  if (name === 'tm-delete') { await db.prepare('DELETE FROM testimonials WHERE id=?').bind(id).run(); return json({ ok: true }); }
  if (name === 'msg-update') { await db.prepare('UPDATE messages SET is_read=? WHERE id=?').bind(b.read ? 1 : 0, id).run(); return json({ ok: true }); }
  if (name === 'msg-delete') { await db.prepare('DELETE FROM messages WHERE id=?').bind(id).run(); return json({ ok: true }); }
  return json({ error: 'Unknown action.' }, 404);
}
