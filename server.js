import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { mkdirSync } from 'node:fs'
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import products from './public/products.js'
import { goodsUpdate, withPricing } from './public/pricing.js'
import { projectUrl } from './public/supabase-config.js'

const realtimeOrigins = /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(projectUrl)
  ? ' ' + projectUrl + ' ' + projectUrl.replace('https:', 'wss:')
  : ''

mkdirSync('data', { recursive: true })
const db = new DatabaseSync(process.env.DB_PATH || 'data/shop.db')
const sql = (query) => db.prepare(query)
db.exec(`
 CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE, name TEXT, hash TEXT, role TEXT DEFAULT 'customer');
 CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user INTEGER, expires INTEGER);
 CREATE TABLE IF NOT EXISTS goods(id INTEGER PRIMARY KEY, price INTEGER, stock INTEGER);
 CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY, user INTEGER, date INTEGER, items TEXT, total INTEGER, status TEXT);
 CREATE TABLE IF NOT EXISTS order_topics(user INTEGER PRIMARY KEY, topic TEXT NOT NULL UNIQUE);
 CREATE TABLE IF NOT EXISTS reviews(id INTEGER PRIMARY KEY AUTOINCREMENT, product INTEGER NOT NULL,
   author TEXT NOT NULL, rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
   body TEXT NOT NULL, created INTEGER NOT NULL, owner TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS reviews_product_id ON reviews(product,id DESC);
`)
const random = () => randomBytes(32).toString('hex')
const derive = promisify(scrypt)
async function encrypt(password, salt = random()) {
  return salt + ':' + (await derive(password, salt, 64)).toString('hex')
}
if (!sql('SELECT id FROM users WHERE role=?').get('admin')) {
  sql('INSERT INTO users(email,name,hash,role) VALUES(?,?,?,?)').run(
    'admin@vysota.local',
    'Администратор',
    await encrypt(process.env.ADMIN_PASSWORD || 'Summit-2026'),
    'admin',
  )
}
const columns = sql('PRAGMA table_info(goods)').all()
for (const column of ['oldPrice', 'discount']) {
  if (!columns.some((c) => c.name === column)) db.exec(`ALTER TABLE goods ADD COLUMN ${column} INTEGER`)
}
for (const p of products)
  sql('INSERT OR IGNORE INTO goods(id,price,stock) VALUES(?,?,?)').run(p.id, p.price, 20)
const catalog = () =>
  products.map((p) => withPricing(p, sql('SELECT * FROM goods WHERE id=?').get(p.id)))
const statuses = ['Новый', 'В сборке', 'Готов к выдаче', 'Выдан', 'Отменён']
function orderTopic(id) {
  const existing = sql('SELECT topic FROM order_topics WHERE user=?').get(id)
  if (existing) return existing.topic
  const topic = 'orders:' + random()
  sql('INSERT INTO order_topics VALUES(?,?)').run(id, topic)
  return topic
}
// Keep local installations live even when Supabase or the internet is unavailable.
const streams = new Set()
function openStream(res, user, token) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
  const stream = { res, id: user.id, token }
  streams.add(stream)
  res.on('close', () => streams.delete(stream))
  res.write('data: ready\n\n')
}
function signalStreams(id) {
  for (const stream of streams) {
    if (id && stream.id !== id) continue
    const session = sql('SELECT user FROM sessions WHERE token=? AND expires>?').get(
      stream.token, Date.now(),
    )
    if (session?.user !== stream.id) stream.res.end()
    else stream.res.write(id ? 'data: changed\n\n' : ': heartbeat\n\n')
  }
}
setInterval(signalStreams, 25000).unref()
function requireThat(ok, message, code = 400) {
  if (!ok) throw Object.assign(new Error(message), { code })
}
function transaction(fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}
function placeOrder(user, items) {
  requireThat(Array.isArray(items) && items.length && items.length <= 80, 'Проверьте корзину')
  const goods = catalog()
  let total = 0
  const lines = items.map((item) => {
    const p = goods.find((p) => p.id === item?.id)
    requireThat(
      p && p.sizes.includes(item.size) && Number.isInteger(item.qty) && item.qty > 0,
      'Проверьте состав заказа',
    )
    requireThat(p.price === item.price, 'Цена изменилась. Обновите страницу и проверьте заказ.', 409)
    requireThat(
      sql('UPDATE goods SET stock=stock-? WHERE id=? AND stock>=?').run(item.qty, p.id, item.qty)
        .changes,
      p.name + ' — недостаточно товара. Обновите страницу.',
      409,
    )
    total += p.price * item.qty
    return {
      id: p.id,
      name: p.name,
      size: item.size,
      qty: item.qty,
      price: p.price,
      basePrice: p.oldPrice || p.price,
      discount: p.discount,
    }
  })
  const id = sql('INSERT INTO orders(user,date,items,total,status) VALUES(?,?,?,?,?)').run(
    user.id,
    Date.now(),
    JSON.stringify(lines),
    total,
    statuses[0],
  ).lastInsertRowid
  return { id, products: catalog() }
}
function readReviews(params) {
  if (!params.has('product')) {
    return sql(
      'SELECT product, COUNT(*) AS count, AVG(rating) AS average FROM reviews GROUP BY product',
    ).all()
  }
  const product = Number(params.get('product'))
  requireThat(
    products.some((p) => p.id === product),
    'Товар не найден',
    404,
  )
  const before = Number(params.get('before')) || Number.MAX_SAFE_INTEGER
  const rows = sql(
    'SELECT id,product,author,rating,body,created FROM reviews WHERE product=? AND id<? ORDER BY id DESC LIMIT 11',
  ).all(product, before)
  return { items: rows.slice(0, 10), more: rows.length > 10 }
}
function changeReview(path, data) {
  requireThat(typeof data.token === 'string' && /^[a-f0-9]{64}$/.test(data.token), 'Проверьте данные')
  const owner = createHash('sha256').update(data.token).digest('hex')
  if (path === '/api/remove') {
    requireThat(Number.isSafeInteger(data.id), 'Проверьте номер')
    requireThat(
      sql('DELETE FROM reviews WHERE id=? AND owner=?').run(data.id, owner).changes,
      'Можно удалить только свой отзыв',
      403,
    )
    return { removed: true }
  }
  const { product, rating } = data
  const author =
    typeof data.author === 'string' ? data.author.trim().replace(/\s+/g, ' ') || 'Гость' : 'Гость'
  const body = typeof data.body === 'string' ? data.body.trim() : ''
  requireThat(
    products.some((p) => p.id === product) &&
      Number.isInteger(rating) &&
      rating >= 1 &&
      rating <= 5 &&
      body &&
      body.length <= 1500 &&
      author.length <= 40,
    'Укажите оценку от 1 до 5 и текст отзыва до 1500 символов.',
  )
  const created = Date.now()
  const result = sql(`INSERT INTO reviews(product,author,rating,body,created,owner)
    SELECT ?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM reviews WHERE owner=?)
    AND NOT EXISTS(SELECT 1 FROM reviews WHERE product=? AND body=? AND created>?)
    AND (SELECT COUNT(*) FROM reviews WHERE product=? AND created>?) < 30`).run(
    product,
    author,
    rating,
    body,
    created,
    owner,
    owner,
    product,
    body,
    created - 60000,
    product,
    created - 60000,
  )
  if (!result.changes) {
    const existing = sql('SELECT id,product,author,rating,body,created FROM reviews WHERE owner=?').get(
      owner,
    )
    requireThat(existing, 'Повторная отправка. Попробуйте через минуту.', 429)
    requireThat(
      existing.product === product &&
        existing.author === author &&
        existing.rating === rating &&
        existing.body === body,
      'Ключ отзыва уже использован',
      409,
    )
    return existing
  }
  return { id: result.lastInsertRowid, product, author, rating, body, created }
}
async function api(req, res) {
  const token = req.headers.cookie?.match(/(?:^|; *)vysota=([a-f0-9]{64})/)?.[1] || ''
  const user =
    sql(
      'SELECT id,email,name,role FROM users JOIN sessions ON users.id=sessions.user WHERE token=? AND expires>?',
    ).get(token, Date.now()) || null
  const admin = user?.role === 'admin'
  const path = req.url
  if (req.method === 'GET') {
    if (path === '/api/shop') return { user, products: catalog(), statuses }
    if (path.split('?')[0] === '/api/reviews')
      return readReviews(new URL(path, 'http://localhost').searchParams)
    requireThat(user, 'Войдите в аккаунт', 401)
    if (path === '/api/order-events') return openStream(res, user, token)
    if (path === '/api/order-statuses')
      return sql('SELECT id, user, status FROM orders WHERE user=?').all(user.id)
    if (path === '/api/admin/orders') requireThat(admin, 'Нужны права администратора', 403)
    if (path === '/api/orders' || path === '/api/admin/orders') {
      const query = 'SELECT orders.*,email,name FROM orders JOIN users ON user=users.id '
      return sql(query + (admin ? '' : 'WHERE user=? ') + 'ORDER BY orders.id DESC')
        .all(...(admin ? [] : [user.id]))
        .map((o) => ({ ...o, topic: orderTopic(o.user), items: JSON.parse(o.items) }))
    }
    requireThat(false, 'Не найдено', 404)
  }
  requireThat(
    req.method === 'POST' &&
      req.headers['content-type'] === 'application/json' &&
      (!req.headers.origin || new URL(req.headers.origin).host === req.headers.host),
    'Запрос отклонён',
    403,
  )
  let body = ''
  req.setEncoding('utf8')
  for await (const chunk of req) {
    body += chunk
    requireThat(body.length <= 24000, 'Слишком большой запрос')
  }
  let data
  try {
    data = JSON.parse(body)
  } catch {}
  requireThat(data && typeof data === 'object', 'Неверный запрос')
  if (path === '/api/reviews' || path === '/api/remove') return changeReview(path, data)
  const cookie = (value, age) =>
    res.setHeader(
      'Set-Cookie',
      'vysota=' + value + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + age,
    )
  if (path === '/api/logout') {
    sql('DELETE FROM sessions WHERE token=?').run(token)
    cookie('', 0)
    return {}
  }
  if (path === '/api/login' || path === '/api/register') {
    const email = String(data.email || '')
        .trim()
        .toLowerCase(),
      password = data.password
    requireThat(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 120, 'Проверьте адрес почты')
    requireThat(
      typeof password === 'string' && password.length >= 8 && password.length <= 128,
      'Пароль должен содержать от 8 до 128 символов',
    )
    if (path === '/api/register') {
      const name = String(data.name || '').trim()
      requireThat(name.length > 0 && name.length <= 60, 'Введите имя')
      requireThat(
        sql('INSERT OR IGNORE INTO users(email,name,hash) VALUES(?,?,?)').run(
          email,
          name,
          await encrypt(password),
        ).changes,
        'Эта почта уже зарегистрирована',
        409,
      )
    } else {
      const account = sql('SELECT hash FROM users WHERE email=?').get(email)
      const hash = await encrypt(password, account?.hash.split(':')[0])
      requireThat(
        account && timingSafeEqual(Buffer.from(account.hash), Buffer.from(hash)),
        'Неверная почта или пароль',
        400,
      )
    }
    const profile = sql('SELECT id,email,name,role FROM users WHERE email=?').get(email)
    const key = random()
    sql('DELETE FROM sessions WHERE token=? OR expires<=?').run(token, Date.now())
    sql('INSERT INTO sessions VALUES(?,?,?)').run(key, profile.id, Date.now() + 604800000)
    cookie(key, 604800)
    return profile
  }
  requireThat(user, 'Войдите в аккаунт', 401)
  if (path === '/api/orders') return transaction(() => placeOrder(user, data.items))
  requireThat(admin, 'Доступ только для администратора', 403)
  const { id, status } = data
  requireThat(Number.isInteger(id), 'Укажите номер')
  if (path === '/api/goods') {
    const current = catalog().find((p) => p.id === id)
    requireThat(current, 'Товар не найден', 404)
    const update = goodsUpdate(current, data)
    requireThat(update, 'Проверьте цену, скидку и остаток')
    sql('UPDATE goods SET price=?, oldPrice=?, discount=?, stock=? WHERE id=?').run(
      update.price,
      update.oldPrice,
      update.discount,
      update.stock,
      id,
    )
    return catalog()
  }
  if (path === '/api/status') {
    const buyer = transaction(() => {
      const order = sql('SELECT * FROM orders WHERE id=?').get(id)
      requireThat(
        order && statuses.includes(status) && !statuses.slice(-2).includes(order.status),
        'Нельзя изменить статус заказа',
      )
      if (status === 'Отменён')
        for (const line of JSON.parse(order.items))
          sql('UPDATE goods SET stock=stock+? WHERE id=?').run(line.qty, line.id)
      sql('UPDATE orders SET status=? WHERE id=?').run(status, id)
      return order.user
    })
    signalStreams(buyer)
    return catalog()
  }
  requireThat(false, 'Не найдено', 404)
}
const types = {
  html: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  svg: 'image/svg+xml',
  woff2: 'font/woff2',
  webp: 'image/webp',
  txt: 'text/plain',
}
const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader(
    'Content-Security-Policy',
    `default-src 'self'; connect-src 'self'${realtimeOrigins}; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'`,
  )
  try {
    if (req.url.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      const result = await api(req, res)
      if (!res.headersSent) res.end(JSON.stringify(result))
    } else {
      const file = req.url === '/' ? '/index.html' : req.url.split('?')[0]
      requireThat(/^\/(assets\/)?[a-z0-9-]+\.[a-z0-9]+$/.test(file), 'Не найдено', 404)
      const content = await readFile(new URL('./public' + file, import.meta.url))
      res.setHeader('Content-Type', types[file.split('.').pop()] || 'application/octet-stream')
      res.end(content)
    }
  } catch (e) {
    const code = Number.isInteger(e.code) ? e.code : e.code === 'ENOENT' ? 404 : 500
    if (code === 500) console.error(e)
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(
      JSON.stringify({
        error: code === 500 ? 'Ошибка сервера' : code === 404 ? 'Не найдено' : e.message,
      }),
    )
  }
})
const autoOpen = process.argv.includes('--open') && process.platform === 'win32'
let port = Number(process.env.PORT ?? 4178)
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && autoOpen && port !== 0) {
    port = 0
    server.listen(port, '127.0.0.1')
    return
  }
  throw err
})
server.once('listening', () => {
  const url = 'http://127.0.0.1:' + server.address().port
  console.log(url)
  if (autoOpen && !process.env.VYSOTA_NO_BROWSER) {
    const browser = spawn('explorer.exe', [url], { stdio: 'ignore', windowsHide: true })
    browser.on('error', () => console.log('Open in browser: ' + url))
    browser.unref()
  }
})
server.listen(port, '127.0.0.1')
