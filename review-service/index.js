const origin = 'https://demidcranel.github.io'
const headers = {
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
}
const json = (data, status = 200) => Response.json(data, { status, headers })
const validId = (id) => Number.isInteger(id) && id >= 1 && id <= 9

async function handle(request, db) {
  const url = new URL(request.url)
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (request.method === 'GET' && url.pathname === '/')
    return Response.redirect(origin + '/vysota-store/', 302)
  if (url.pathname !== '/reviews' && url.pathname !== '/remove')
    return json({ error: 'Нет такой страницы' }, 404)
  if (request.method === 'GET') {
    const product = Number(url.searchParams.get('product'))
    if (!url.searchParams.has('product')) {
      const result = await db
        .prepare(
          'SELECT product, COUNT(*) AS count, AVG(rating) AS average FROM reviews GROUP BY product',
        )
        .all()
      return json(result.results)
    }
    if (!validId(product)) return json({ error: 'Проверьте товар' }, 400)
    const before = Number(url.searchParams.get('before')) || Number.MAX_SAFE_INTEGER
    const result = await db
      .prepare(
        'SELECT id, product, author, rating, body, created FROM reviews WHERE product=? AND id<? ORDER BY id DESC LIMIT 11',
      )
      .bind(product, before)
      .all()
    return json({ items: result.results.slice(0, 10), more: result.results.length > 10 })
  }
  if (request.method !== 'POST' || request.headers.get('Origin') !== origin)
    return json({ error: 'Запрос отклонён' }, 403)
  if (Number(request.headers.get('Content-Length')) > 10000)
    return json({ error: 'Слишком длинный отзыв' }, 413)
  const data = await request.json().catch(() => null)
  if (!data || typeof data.token !== 'string' || !/^[a-f0-9]{64}$/.test(data.token))
    return json({ error: 'Проверьте данные' }, 400)
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data.token))
  const owner = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
  if (url.pathname === '/remove') {
    if (!Number.isSafeInteger(data.id)) return json({ error: 'Проверьте номер' }, 400)
    const result = await db
      .prepare('DELETE FROM reviews WHERE id=? AND owner=?')
      .bind(data.id, owner)
      .run()
    return result.meta.changes
      ? json({ removed: true })
      : json({ error: 'Можно удалить только свой отзыв' }, 403)
  }
  const { product, rating } = data
  const author =
    typeof data.author === 'string' ? data.author.trim().replace(/\s+/g, ' ') || 'Гость' : 'Гость'
  const body = typeof data.body === 'string' ? data.body.trim() : ''
  if (
    !validId(product) ||
    !Number.isInteger(rating) ||
    rating < 1 ||
    rating > 5 ||
    !body ||
    body.length > 1500 ||
    author.length > 40
  )
    return json({ error: 'Укажите оценку от 1 до 5 и текст отзыва до 1500 символов.' }, 400)
  const created = Date.now()
  const result = await db
    .prepare(
      `INSERT INTO reviews(product,author,rating,body,created,owner)
    SELECT ?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM reviews WHERE owner=?)
    AND NOT EXISTS(SELECT 1 FROM reviews WHERE product=? AND body=? AND created>?)
    AND (SELECT COUNT(*) FROM reviews WHERE product=? AND created>?) < 30`,
    )
    .bind(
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
    .run()
  if (!result.meta.changes) {
    const existing = await db
      .prepare('SELECT id,product,author,rating,body,created FROM reviews WHERE owner=?')
      .bind(owner)
      .first()
    if (!existing) return json({ error: 'Повторная отправка. Попробуйте через минуту.' }, 429)
    if (
      existing.product !== product ||
      existing.author !== author ||
      existing.rating !== rating ||
      existing.body !== body
    )
      return json({ error: 'Ключ отзыва уже использован' }, 409)
    return json(existing)
  }
  return json({ id: result.meta.last_row_id, product, author, rating, body, created }, 201)
}
export default {
  async fetch(request, env) {
    try {
      return await handle(request, env.DB)
    } catch {
      return json({ error: 'Отзывы временно недоступны' }, 503)
    }
  },
}
