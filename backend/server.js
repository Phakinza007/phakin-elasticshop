require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const Database = require('better-sqlite3');
const path = require('path');

const app = express();
const SECRET = process.env.JWT_SECRET || 'elasticshop_secret';
app.use(cors());
app.use(express.json());

const db = new Database(path.join(__dirname, 'elasticshop.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
  CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL, wallet_balance REAL DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
  CREATE TABLE IF NOT EXISTS categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, slug TEXT UNIQUE NOT NULL, icon TEXT);
  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT, category_id INTEGER REFERENCES categories(id),
    name TEXT NOT NULL, description TEXT, price REAL NOT NULL, original_price REAL,
    platform TEXT, genre TEXT, stock INTEGER DEFAULT -1,
    is_featured INTEGER DEFAULT 0, release_date TEXT, created_at TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS wishlist (user_id INTEGER, product_id INTEGER, added_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (user_id, product_id));
  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER REFERENCES users(id),
    total REAL NOT NULL, payment_method TEXT DEFAULT 'wallet',
    status TEXT DEFAULT 'completed', created_at TEXT DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER REFERENCES orders(id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES products(id), name TEXT NOT NULL, price REAL NOT NULL
  );
`);

// Seed
if (!db.prepare("SELECT id FROM categories LIMIT 1").get()) {
  const hash = bcrypt.hashSync('demo1234', 10);
  db.prepare("INSERT OR IGNORE INTO users (username, email, password, wallet_balance) VALUES (?, ?, ?, ?)").run('DemoGamer', 'demo@elasticshop.io', hash, 500);

  const cats = [['Games', 'games', '🎮'], ['DLC & Expansions', 'dlc', '🎁'], ['In-Game Currency', 'currency', '💎'], ['Gift Cards', 'gift-cards', '🎫']];
  cats.forEach(([name, slug, icon]) => db.prepare("INSERT OR IGNORE INTO categories (name, slug, icon) VALUES (?, ?, ?)").run(name, slug, icon));

  const catIds = {};
  db.prepare("SELECT * FROM categories").all().forEach(c => { catIds[c.slug] = c.id; });

  const p = db.prepare("INSERT INTO products (category_id, name, description, price, original_price, platform, genre, is_featured, release_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  p.run(catIds['games'], 'Cyberpunk 2077', 'Open-world RPG set in Night City', 29.99, 59.99, 'PC', 'RPG', 1, '2020-12-10');
  p.run(catIds['games'], 'Elden Ring', 'FromSoftware action RPG masterpiece', 49.99, 59.99, 'PC', 'Action RPG', 1, '2022-02-25');
  p.run(catIds['games'], 'Baldur\'s Gate 3', 'Epic fantasy RPG from Larian Studios', 59.99, null, 'PC', 'RPG', 1, '2023-08-03');
  p.run(catIds['games'], 'Hades II', 'Roguelike dungeon crawler sequel', 24.99, null, 'PC', 'Roguelike', 0, '2024-05-06');
  p.run(catIds['dlc'], 'Phantom Liberty — Cyberpunk DLC', 'Major expansion set in Dogtown', 29.99, null, 'PC', null, 1, '2023-09-26');
  p.run(catIds['currency'], 'Valorant Points 1,000 VP', 'In-game currency for skins & agents', 9.99, null, 'PC', null, 0, null);
  p.run(catIds['currency'], 'Steam Wallet $20', 'Add funds to your Steam account', 20, null, 'PC', null, 0, null);
  p.run(catIds['gift-cards'], 'PlayStation Store $50', 'PSN gift card for PS4/PS5', 50, null, 'PlayStation', null, 0, null);
}

const authMiddleware = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token provided' });
  try { req.user = jwt.verify(token, SECRET); next(); }
  catch { res.status(401).json({ error: 'Invalid token' }); }
};

// AUTH
app.post('/api/auth/register', (req, res) => {
  const { username, email, password } = req.body;
  if (!username || !email || !password) return res.status(400).json({ error: 'All fields required' });
  try {
    const r = db.prepare("INSERT INTO users (username, email, password) VALUES (?, ?, ?)").run(username, email, bcrypt.hashSync(password, 10));
    const token = jwt.sign({ id: r.lastInsertRowid, username, email }, SECRET, { expiresIn: '7d' });
    res.status(201).json({ token });
  } catch { res.status(409).json({ error: 'Username or email already in use' }); }
});

app.post('/api/auth/login', (req, res) => {
  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(req.body.email);
  if (!user || !bcrypt.compareSync(req.body.password, user.password)) return res.status(401).json({ error: 'Invalid credentials' });
  const token = jwt.sign({ id: user.id, username: user.username, email: user.email }, SECRET, { expiresIn: '7d' });
  res.json({ token, user: { id: user.id, username: user.username, email: user.email, wallet_balance: user.wallet_balance } });
});

// PRODUCTS
app.get('/api/products', (req, res) => {
  const { search, category, platform, featured, page = 1, limit = 12 } = req.query;
  let where = 'WHERE 1=1';
  const params = [];
  if (search)   { where += ' AND (p.name LIKE ? OR p.description LIKE ?)'; params.push(`%${search}%`, `%${search}%`); }
  if (category) { where += ' AND c.slug = ?'; params.push(category); }
  if (platform) { where += ' AND p.platform = ?'; params.push(platform); }
  if (featured === 'true') where += ' AND p.is_featured = 1';
  const offset = (parseInt(page) - 1) * parseInt(limit);
  const products = db.prepare(`SELECT p.*, c.name as category_name, c.slug as category_slug FROM products p LEFT JOIN categories c ON c.id = p.category_id ${where} ORDER BY p.is_featured DESC, p.created_at DESC LIMIT ? OFFSET ?`).all(...params, parseInt(limit), offset);
  const total = db.prepare(`SELECT COUNT(*) as c FROM products p LEFT JOIN categories c ON c.id = p.category_id ${where}`).get(...params).c;
  res.json({ products, total });
});

app.get('/api/products/:id', (req, res) => {
  const p = db.prepare('SELECT p.*, c.name as category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Product not found' });
  res.json(p);
});

app.get('/api/categories', (req, res) => res.json(db.prepare('SELECT c.*, COUNT(p.id) as product_count FROM categories c LEFT JOIN products p ON p.category_id = c.id GROUP BY c.id').all()));

// WISHLIST
app.get('/api/wishlist', authMiddleware, (req, res) => {
  const items = db.prepare('SELECT p.*, c.name as category_name FROM wishlist w JOIN products p ON p.id = w.product_id LEFT JOIN categories c ON c.id = p.category_id WHERE w.user_id = ?').all(req.user.id);
  res.json(items);
});
app.post('/api/wishlist/:id', authMiddleware, (req, res) => {
  try { db.prepare('INSERT INTO wishlist (user_id, product_id) VALUES (?, ?)').run(req.user.id, req.params.id); res.json({ message: 'Added to wishlist' }); }
  catch { res.status(409).json({ error: 'Already in wishlist' }); }
});
app.delete('/api/wishlist/:id', authMiddleware, (req, res) => {
  db.prepare('DELETE FROM wishlist WHERE user_id = ? AND product_id = ?').run(req.user.id, req.params.id);
  res.json({ message: 'Removed from wishlist' });
});

// ORDERS — instant delivery (digital products)
app.post('/api/orders', authMiddleware, (req, res) => {
  const { items } = req.body;
  if (!items?.length) return res.status(400).json({ error: 'items are required' });

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  let total = 0;
  const enriched = items.map(item => {
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(item.product_id);
    if (!product) throw new Error(`Product ${item.product_id} not found`);
    total += product.price;
    return { product_id: product.id, name: product.name, price: product.price };
  });

  if (user.wallet_balance < total) return res.status(402).json({ error: 'Insufficient wallet balance' });

  db.prepare('UPDATE users SET wallet_balance = wallet_balance - ? WHERE id = ?').run(total, req.user.id);
  const orderId = db.prepare('INSERT INTO orders (user_id, total) VALUES (?, ?)').run(req.user.id, total).lastInsertRowid;
  enriched.forEach(i => db.prepare('INSERT INTO order_items (order_id, product_id, name, price) VALUES (?, ?, ?, ?)').run(orderId, i.product_id, i.name, i.price));

  res.status(201).json({ id: orderId, total, message: 'Purchase successful! Check your email for delivery.' });
});

app.get('/api/orders', authMiddleware, (req, res) => {
  const orders = db.prepare('SELECT o.*, GROUP_CONCAT(oi.name) as item_names FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE o.user_id = ? GROUP BY o.id ORDER BY o.created_at DESC').all(req.user.id);
  res.json(orders);
});

app.get('/api/health', (_, res) => res.json({ status: 'ok', project: 'Elasticshop Gaming' }));

const PORT = process.env.PORT || 3006;
app.listen(PORT, () => console.log(`Elasticshop API running on http://localhost:${PORT}`));
