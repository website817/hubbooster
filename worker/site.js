// Editable website settings: defaults, validation, draft / publish / versions.
const IDS = ['services', 'order', 'about', 'testimonials', 'how', 'track', 'contact'];

export const DEFAULTS = {
  name: 'Hubbooster',
  logo: '',
  whatsapp: '',
  banner: { text: '', link: '' },
  theme: { accent: '#ffc857', bg: '#0a0720' },
  hero: {
    title: 'Your next customers are already scrolling.',
    text: 'Hubbooster promotes your page, channel or business where people actually spend their time. Pick a service, send your link, and follow your order. No account needed.',
    cta1: 'Place an order',
    cta2: 'See services',
    trust: 'Real campaigns. No fake accounts, no bots, no guaranteed numbers.'
  },
  about: { title: 'About us', text: '' },
  contact: { phone: '', email: '', address: '' },
  social: { facebook: '', instagram: '', x: '', tiktok: '', youtube: '' },
  footer: { text: '© 2026 Hubbooster. Digital growth starts here.' },
  sections: [
    { id: 'services', visible: true }, { id: 'order', visible: true }, { id: 'about', visible: false },
    { id: 'testimonials', visible: false }, { id: 'how', visible: true }, { id: 'track', visible: true }, { id: 'contact', visible: false }
  ]
};

const str = (v, n) => String(v ?? '').trim().slice(0, n);
const obj = v => (v && typeof v === 'object' ? v : {});
const link = v => {
  v = str(v, 500);
  if (!v) return '';
  try { return new URL(v).protocol === 'https:' ? v : ''; } catch (e) { return ''; }
};
const color = (v, d) => (/^#[0-9a-f]{6}$/i.test(v) ? v : d);

function sections(a) {
  const seen = new Set(), out = [];
  for (const s of Array.isArray(a) ? a : []) {
    if (s && IDS.includes(s.id) && !seen.has(s.id)) { seen.add(s.id); out.push({ id: s.id, visible: !!s.visible }); }
  }
  for (const d of DEFAULTS.sections) if (!seen.has(d.id)) out.push({ ...d });
  return out;
}

export function sanitize(input) {
  const i = obj(input), d = DEFAULTS;
  const b = obj(i.banner), t = obj(i.theme), h = obj(i.hero), a = obj(i.about), c = obj(i.contact), s = obj(i.social), f = obj(i.footer);
  const bl = str(b.link, 500);
  return {
    name: str(i.name, 60) || d.name,
    logo: link(i.logo),
    whatsapp: str(i.whatsapp, 20).replace(/\D/g, '').slice(0, 15),
    banner: { text: str(b.text, 160), link: bl.startsWith('#') ? bl.slice(0, 40) : link(bl) },
    theme: { accent: color(t.accent, d.theme.accent), bg: color(t.bg, d.theme.bg) },
    hero: {
      title: str(h.title, 120) || d.hero.title,
      text: str(h.text, 400) || d.hero.text,
      cta1: str(h.cta1, 40) || d.hero.cta1,
      cta2: str(h.cta2, 40) || d.hero.cta2,
      trust: str(h.trust, 160)
    },
    about: { title: str(a.title, 80) || d.about.title, text: str(a.text, 1500) },
    contact: { phone: str(c.phone, 30), email: str(c.email, 120), address: str(c.address, 200) },
    social: { facebook: link(s.facebook), instagram: link(s.instagram), x: link(s.x), tiktok: link(s.tiktok), youtube: link(s.youtube) },
    footer: { text: str(f.text, 200) },
    sections: sections(i.sections)
  };
}

let ready = false;
async function init(db) {
  if (ready) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS site_config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)'),
    db.prepare('CREATE TABLE IF NOT EXISTS site_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, content TEXT NOT NULL, note TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP)')
  ]);
  ready = true;
}

async function load(db, key) {
  const r = await db.prepare('SELECT value FROM site_config WHERE key = ?').bind(key).first();
  if (!r) return null;
  try { return sanitize(JSON.parse(r.value)); } catch (e) { return null; }
}

const put = (db, key, cfg) => db.prepare(
  'INSERT INTO site_config(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP'
).bind(key, JSON.stringify(cfg)).run();

// Public: the published settings (defaults until the first publish).
export async function publicSite(env) {
  await init(env.DB);
  const cfg = (await load(env.DB, 'published')) || sanitize({});
  return new Response(JSON.stringify(cfg), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=20' }
  });
}

// Admin only (the caller has already checked the role).
export async function siteAdmin(name, request, env, json) {
  const db = env.DB;
  await init(db);
  const published = (await load(db, 'published')) || sanitize({});
  const draft = (await load(db, 'draft')) || published;

  if (name === 'site-get') {
    const v = await db.prepare('SELECT id, note, created_at FROM site_versions ORDER BY id DESC LIMIT 20').all();
    return json({ draft, published, versions: v.results });
  }

  const b = await request.json().catch(() => ({}));

  if (name === 'site-save') {
    const next = sanitize(b.draft);
    await put(db, 'draft', next);
    return json({ ok: true, draft: next });
  }

  if (name === 'site-publish') {
    await put(db, 'published', draft);
    await db.prepare('INSERT INTO site_versions(content, note) VALUES(?, ?)').bind(JSON.stringify(draft), 'Published').run();
    await db.prepare('DELETE FROM site_versions WHERE id NOT IN (SELECT id FROM site_versions ORDER BY id DESC LIMIT 20)').run();
    return json({ ok: true });
  }

  if (name === 'site-restore') {
    const row = await db.prepare('SELECT content FROM site_versions WHERE id = ?').bind(Number(b.id)).first();
    if (!row) return json({ error: 'Version not found.' }, 404);
    const next = sanitize(JSON.parse(row.content));
    await put(db, 'draft', next);
    return json({ ok: true, draft: next });
  }

  return json({ error: 'Unknown action.' }, 404);
}
