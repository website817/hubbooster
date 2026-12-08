import {guestRoutes} from './guest.js';
import {adminRoutes} from './admin.js';
const json = (data, status=200) =>
 new Response(JSON.stringify(data), {
  status,
  headers:{'Content-Type':'application/json','Cache-Control':'no-store'}
 });

const encoder = new TextEncoder();

async function hash(value) {
 const digest = await crypto.subtle.digest('SHA-256',encoder.encode(value));
 return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,'0')).join('');
}

function randomToken() {
 const bytes = crypto.getRandomValues(new Uint8Array(32));
 return [...bytes].map(x=>x.toString(16).padStart(2,'0')).join('');
}

async function passwordHash(password,salt) {
 const key = await crypto.subtle.importKey(
  'raw',encoder.encode(password),'PBKDF2',false,['deriveBits']
 );
 const bits = await crypto.subtle.deriveBits({
  name:'PBKDF2',salt:encoder.encode(salt),iterations:100000,hash:'SHA-256'
 },key,256);
 return [...new Uint8Array(bits)].map(x=>x.toString(16).padStart(2,'0')).join('');
}

function cookie(token) {
 return `hb_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800`;
}

async function currentUser(request,env) {
 const token=request.headers.get('Cookie')?.match(/(?:^|;\s*)hb_session=([^;]+)/)?.[1];
 if(!token) return null;
 const result=await env.DB.prepare(`
 SELECT users.id,users.name,users.email,users.role
 FROM sessions JOIN users ON users.id=sessions.user_id
 WHERE sessions.token_hash=? AND sessions.expires_at > datetime('now')
 `).bind(await hash(token)).first();
 return result || null;
}

async function handle(request,env) {
 const url=new URL(request.url);
 const path=url.pathname;
 const method=request.method;

  if(path.startsWith('/api/admin/')){const r=await adminRoutes(request,env,await currentUser(request,env),path,request.method,json);if(r)return r;}
  if(path==='/api/guest-order'||path==='/api/track'||path.startsWith('/api/public/')){const r=await guestRoutes(request,env,path,request.method,json);if(r)return r;}
 if(path==='/api/health') return json({status:'ok',app:'Hubbooster API'});

 if(path==='/api/register' && method==='POST') {
  const body=await request.json();
  const name=String(body.name||'').trim();
  const email=String(body.email||'').trim().toLowerCase();
  const password=String(body.password||'');

  if(name.length<2 || name.length>80) return json({error:'Enter a valid name.'},400);
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({error:'Enter a valid email.'},400);
  if(password.length<10 || password.length>128) return json({error:'Password must be 10–128 characters.'},400);

  const salt=randomToken();
  const pass=await passwordHash(password,salt);

  try {
   const result=await env.DB.prepare(
    'INSERT INTO users(name,email,password_hash,salt) VALUES(?,?,?,?)'
   ).bind(name,email,pass,salt).run();

   const token=randomToken();
   await env.DB.prepare(
    "INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,datetime('now','+7 days'))"
   ).bind(await hash(token),result.meta.last_row_id).run();

   return new Response(JSON.stringify({success:true}),{
    headers:{'Content-Type':'application/json','Set-Cookie':cookie(token)}
   });
  } catch(e) {
   return json({error:'This email may already be registered.'},409);
  }
 }

 if(path==='/api/login' && method==='POST') {
  const body=await request.json();
  const email=String(body.email||'').trim().toLowerCase();
  const password=String(body.password||'');
  const user=await env.DB.prepare('SELECT * FROM users WHERE email=?').bind(email).first();

  if(!user || await passwordHash(password,user.salt)!==user.password_hash)
   return json({error:'Incorrect email or password.'},401);

  const token=randomToken();
  await env.DB.prepare(
   "INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,datetime('now','+7 days'))"
  ).bind(await hash(token),user.id).run();

  return new Response(JSON.stringify({success:true}),{
   headers:{'Content-Type':'application/json','Set-Cookie':cookie(token)}
  });
 }

 if(path==='/api/logout' && method==='POST') {
  const token=request.headers.get('Cookie')?.match(/(?:^|;\s*)hb_session=([^;]+)/)?.[1];
  if(token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await hash(token)).run();
  return new Response(JSON.stringify({success:true}),{
   headers:{'Content-Type':'application/json','Set-Cookie':'hb_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0'}
  });
 }

 if(path==='/api/me') {
  const user=await currentUser(request,env);
  return json({user});
 }

 if(path==='/api/services') {
  const result=await env.DB.prepare(
   'SELECT id,name,platform,description,price FROM services WHERE active=1 ORDER BY id'
  ).all();
  return json(result.results);
 }

 if(path==='/api/orders' && method==='POST') {
  const user=await currentUser(request,env);
  if(!user) return json({error:'Please log in.'},401);

  const body=await request.json();
  const serviceId=Number(body.service_id);
  const quantity=Number(body.quantity);
  const link=String(body.link||'').trim();

  if(!Number.isInteger(serviceId) || !Number.isInteger(quantity) ||
     quantity<1 || quantity>100000 || !/^https?:\/\/\S+$/i.test(link))
   return json({error:'Check your service, quantity and valid URL.'},400);

  const service=await env.DB.prepare(
   'SELECT * FROM services WHERE id=? AND active=1'
  ).bind(serviceId).first();

  if(!service) return json({error:'Service unavailable.'},404);

  const total=Number((service.price*quantity/1000).toFixed(2));
  const result=await env.DB.prepare(
   'INSERT INTO orders(user_id,service_id,link,quantity,total) VALUES(?,?,?,?,?)'
  ).bind(user.id,serviceId,link,quantity,total).run();

  return json({success:true,order_id:result.meta.last_row_id,total,payment_status:'unpaid'},201);
 }

 if(path==='/api/orders' && method==='GET') {
  const user=await currentUser(request,env);
  if(!user) return json({error:'Please log in.'},401);

  const result=await env.DB.prepare(`
   SELECT orders.*,services.name AS service_name
   FROM orders JOIN services ON services.id=orders.service_id
   WHERE orders.user_id=? ORDER BY orders.id DESC
  `).bind(user.id).all();

  return json(result.results);
 }

 if(path==='/api/admin/orders') {
  const user=await currentUser(request,env);
  if(!user || user.role!=='admin') return json({error:'Administrator access required.'},403);

  const result=await env.DB.prepare(`
   SELECT orders.*,users.name,users.email,services.name AS service_name
   FROM orders JOIN users ON users.id=orders.user_id
   JOIN services ON services.id=orders.service_id
   ORDER BY orders.id DESC
  `).all();

  return json(result.results);
 }

 if(path==='/api/admin/orders/update' && method==='POST') {
  const user=await currentUser(request,env);
  if(!user || user.role!=='admin') return json({error:'Administrator access required.'},403);

  const body=await request.json();
  const statuses=['pending','processing','completed','cancelled','failed'];
  if(!statuses.includes(body.status)) return json({error:'Invalid status.'},400);

  await env.DB.prepare('UPDATE orders SET status=? WHERE id=?')
   .bind(body.status,Number(body.order_id)).run();

  return json({success:true});
 }

 return json({error:'Not found.'},404);
}

export default {
 async fetch(request,env) {
  try {
   const response=await handle(request,env);
   const headers=new Headers(response.headers);
   headers.set('X-Content-Type-Options','nosniff');
   headers.set('Referrer-Policy','strict-origin-when-cross-origin');
   headers.set('X-Frame-Options','DENY');
   return new Response(response.body,{status:response.status,headers});
  } catch(error) {
   console.error(error);
   return json({error:'Server error.'},500);
  }
 }
};
