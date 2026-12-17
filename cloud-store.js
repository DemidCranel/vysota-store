import catalog from './products.js'
import { projectUrl, publishableKey } from './supabase-config.js?v=2'
import { createClient } from './assets/supabase.js'

const statuses = ['Новый', 'В сборке', 'Готов к выдаче', 'Выдан', 'Отменён']
const localKey = 'vysota.demo.v1'
const unavailable = 'Нет связи с базой заказов. Проверьте подключение и обновите страницу.'
let supabase, user, products

function result({ data, error }) {
  if (!error) return data
  const authErrors = {
    invalid_credentials: 'Неверная почта или пароль',
    email_not_confirmed: 'Подтвердите почту по ссылке в письме и войдите снова.',
    user_already_exists: 'Эта почта уже зарегистрирована',
    over_email_send_rate_limit: 'Слишком много писем. Попробуйте позже.',
    over_request_rate_limit: 'Слишком много запросов. Попробуйте позже.',
    email_address_invalid: 'Введите действующий адрес почты.',
    weak_password: 'Выберите более сложный пароль.',
  }
  throw Error(authErrors[error.code] || (error.code === 'P0001' ? error.message : unavailable))
}

function mapCatalog(rows) {
  return catalog.map((product) => {
    const row = rows.find((r) => r.id === product.id)
    if (!row) throw Error(unavailable)
    return {
      ...product,
      price: row.price,
      oldPrice: row.old_price,
      discount: row.discount,
      stock: row.stock,
    }
  })
}

async function readCatalog() {
  const response = await supabase
    .from('vysota_catalog')
    .select('*')
    .abortSignal(AbortSignal.timeout(8000))
  products = mapCatalog(result(response))
  return products
}

async function profile(account) {
  const admin = result(await supabase.rpc('vysota_is_admin'))
  return {
    id: account.id,
    email: account.email,
    name: String(account.user_metadata?.name || (admin ? 'Администратор' : 'Покупатель')).slice(
      0,
      60,
    ),
    role: admin ? 'admin' : 'customer',
  }
}

export async function connect() {
  supabase = createClient(projectUrl, publishableKey, {
    auth: { storage: sessionStorage, storageKey: 'vysota.auth.v1', detectSessionInUrl: true },
  })
  const response = await supabase
    .from('vysota_catalog')
    .select('*')
    .abortSignal(AbortSignal.timeout(8000))
  if (!response.error) {
    products = mapCatalog(response.data)
    const { session } = result(await supabase.auth.getSession())
    if (session) user = await profile(session.user)
  }
  return { cloud: true, request, watch, previousOrders, unavailable: products ? null : unavailable }
}

async function authenticate(action, data) {
  const email = data.email.trim().toLowerCase()
  const credentials = { email, password: data.password }
  if (action === 'register' && !data.name.trim()) throw Error('Введите имя')
  const response =
    action === 'register'
      ? await supabase.auth.signUp({
          ...credentials,
          options: {
            data: { name: data.name.trim() },
            emailRedirectTo: location.origin + location.pathname,
          },
        })
      : await supabase.auth.signInWithPassword(credentials)
  const session = result(response).session
  if (!session) return { confirmEmail: true }
  user = await profile(session.user)
  return user
}

async function readOrders(onlyStatuses) {
  const orders = []
  // Page by id so inserts during a CSV export cannot shift page boundaries.
  for (;;) {
    let query = supabase
      .from('vysota_orders')
      .select(onlyStatuses ? 'id,buyer,status' : '*')
      .order('id', { ascending: false })
      .limit(250)
    if (user.role !== 'admin' || onlyStatuses) query = query.eq('buyer', user.id)
    if (orders.length) query = query.lt('id', orders.at(-1).id)
    const rows = result(await query)
    for (const row of rows) orders.push({ ...row, user: row.buyer, date: row.created_ms })
    if (rows.length < 250) return orders
  }
}

function previousOrders(orders) {
  if (!user || user.role === 'admin') return []
  try {
    const state = JSON.parse(localStorage.getItem(localKey))
    const owner = state?.profiles.find(
      (p) => p.role === 'customer' && p.email?.toLowerCase() === user.email.toLowerCase(),
    )
    if (!owner) return []
    const imported = new Set(orders.filter((o) => o.legacy_id).map((o) => o.legacy_id + ':' + o.date))
    return state.orders.filter((o) => o.user === owner.id && !imported.has(o.id + ':' + o.date))
  } catch {
    return []
  }
}

async function place(items) {
  const key = 'vysota.checkout.' + user.id
  const signature = JSON.stringify(items)
  let attempt = JSON.parse(sessionStorage.getItem(key))
  if (attempt?.signature !== signature) {
    attempt = { signature, nonce: crypto.randomUUID() }
    sessionStorage.setItem(key, JSON.stringify(attempt))
  }
  const id = result(await supabase.rpc('vysota_place', { lines: items, nonce: attempt.nonce }))
  sessionStorage.removeItem(key)
  // A catalog refresh failure must not turn a committed checkout into a retry.
  return { id, products: await readCatalog().catch(() => products) }
}

async function request(action, data) {
  if (action === 'shop')
    return { products: products || catalog.map((p) => ({ ...p, stock: 0 })), statuses, user }
  if (!products) throw Error(unavailable)
  if (action === 'register' || action === 'login') return authenticate(action, data)
  if (action === 'logout') {
    result(await supabase.auth.signOut({ scope: 'local' }))
    user = null
    return
  }
  if (!user) throw Error('Войдите в аккаунт')
  if (action === 'order-statuses') return readOrders(true)
  if (action === 'orders') return data ? place(data.items) : readOrders(false)
  if (action === 'import') {
    const prior = previousOrders(await readOrders(false))
    for (const { id, date, status, items } of prior) {
      result(
        await supabase.rpc('vysota_place', {
          lines: items,
          nonce: null,
          legacy: { id, date, status },
        }),
      )
    }
    return prior.length
  }
  if (user.role !== 'admin') throw Error('Нужны права администратора')
  if (action === 'admin/orders') return readOrders(false)
  if (action === 'status')
    result(await supabase.rpc('vysota_status', { order_id: data.id, new_status: data.status }))
  else if (action === 'goods')
    result(
      await supabase.rpc('vysota_goods', {
        product_id: data.id,
        base: data.price,
        percent_off: data.discount,
        available: data.stock,
      }),
    )
  else throw Error('Неизвестное действие')
  return readCatalog().catch(() => products)
}

function watch(refresh) {
  const admin = user.role === 'admin'
  const filter = { schema: 'public', table: 'vysota_orders', event: '*' }
  if (!admin) filter.filter = 'buyer=eq.' + user.id
  let closed = false
  const update = () => {
    if (!closed) refresh()
  }
  const visible = () => {
    if (!document.hidden) update()
  }
  const channel = supabase
    .channel('orders:' + crypto.randomUUID())
    .on('postgres_changes', filter, update)
    .subscribe((state) => {
      if (state === 'SUBSCRIBED') update()
    })
  const timer = setInterval(visible, 30000)
  window.addEventListener('online', update)
  document.addEventListener('visibilitychange', visible)
  return () => {
    closed = true
    clearInterval(timer)
    window.removeEventListener('online', update)
    document.removeEventListener('visibilitychange', visible)
    void supabase.removeChannel(channel).catch(() => {})
  }
}
