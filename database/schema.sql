CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 name TEXT NOT NULL,
 email TEXT NOT NULL UNIQUE,
 password_hash TEXT NOT NULL,
 salt TEXT NOT NULL,
 role TEXT NOT NULL DEFAULT 'customer',
 created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
 token_hash TEXT PRIMARY KEY,
 user_id INTEGER NOT NULL,
 expires_at TEXT NOT NULL,
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS services (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 name TEXT NOT NULL,
 platform TEXT NOT NULL,
 description TEXT,
 price REAL NOT NULL DEFAULT 0,
 active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS orders (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL,
 service_id INTEGER NOT NULL,
 link TEXT NOT NULL,
 quantity INTEGER NOT NULL,
 total REAL NOT NULL,
 status TEXT DEFAULT 'pending',
 payment_status TEXT DEFAULT 'unpaid',
 created_at TEXT DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(user_id) REFERENCES users(id),
 FOREIGN KEY(service_id) REFERENCES services(id)
);

INSERT OR IGNORE INTO services(id,name,platform,description,price) VALUES
(1,'Instagram Promotion','Instagram','Ethical Instagram content promotion.',100),
(2,'YouTube Promotion','YouTube','YouTube video and channel promotion.',150),
(3,'TikTok Promotion','TikTok','TikTok content marketing.',100),
(4,'Facebook Promotion','Facebook','Facebook page and content promotion.',100),
(5,'X Promotion','X','X brand awareness campaigns.',100);

INSERT OR IGNORE INTO services(id,name,platform,description,price) VALUES
(6,'LinkedIn Page Promotion','LinkedIn','Professional content promotion for business pages.',150),
(7,'Instagram Reels Promotion','Instagram','Short-form video promotion to relevant audiences.',120),
(8,'YouTube Channel Optimization','YouTube','Titles, thumbnails and SEO guidance for your channel.',200),
(9,'TikTok Ad Campaign Setup','TikTok','Campaign setup and targeting for your TikTok ads.',150),
(10,'Facebook Ads Management','Facebook','Ad campaign setup and monitoring.',200),
(11,'WhatsApp Business Promotion','WhatsApp','Business profile and broadcast campaign support.',100),
(12,'Google Business Profile Setup','Google','Profile setup and local search optimization.',150),
(13,'Content Calendar Planning','All','Monthly post planning for your brand.',250),
(14,'Social Media Analytics Report','All','Monthly performance report with recommendations.',300);

UPDATE users SET role='admin' WHERE lower(email)=lower('ezraruto2003@gmail.com');

CREATE TABLE IF NOT EXISTS guest_contacts (
 order_id INTEGER PRIMARY KEY,
 name TEXT NOT NULL,
 email TEXT NOT NULL,
 phone TEXT NOT NULL,
 ip TEXT,
 created_at TEXT DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(order_id) REFERENCES orders(id) ON DELETE CASCADE
);
