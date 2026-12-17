import catalog from './products.js'
import { goodsUpdate, withPricing } from './pricing.js'

export const ordersStorageKey = 'vysota.demo.v1'
const key = ordersStorageKey
const sessionKey = 'vysota.session.v2'
const statuses = ['Новый', 'В сборке', 'Готов к выдаче', 'Выдан', 'Отменён']
const admin = {
  id: 2,
  name: 'Администратор',
  email: 'admin@vysota.local',
  role: 'admin',
  salt: 'f23bf627b95366a5ae88a19a902890da',
  hash: 'a98d5dcc54ccd7555107eea1a8d4aa94e565e452a4a211fd527e2463693d4b6f',
}
function load() {
  const state = JSON.parse(localStorage.getItem(key)) ?? {
    profiles: [admin],
    goods: catalog.map(({ price }) => ({ price, stock: 20 })),
    orders: [],
  }
  // Keep orders and stock from the old profile picker, but never trust its login state.
  if ('active' in state) {
    const previous = state.profiles.find((p) => p.id === state.active && p.role === 'customer')
    if (previous) state.previous = previous.id
    delete state.active
    state.profiles = [admin, ...state.profiles.filter((p) => p.role === 'customer')]
    localStorage.setItem(key, JSON.stringify(state))
  }
  return state
}

const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
async function derive(password, salt) {
  const encoder = new TextEncoder()
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ])
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: encoder.encode(salt),
      iterations: 600000,
      hash: 'SHA-256',
    },
    material,
    256,
  )
  return hex(new Uint8Array(bits))
}
const identity = ({ id, name, email, role }) => ({ id, name, email, role })
function withTopic(order) {
  const name = 'vysota.orders.topic.' + order.user
  let topic = localStorage.getItem(name)
  if (!topic) {
    topic = 'orders:' + crypto.randomUUID()
    localStorage.setItem(name, topic)
  }
  return { ...order, topic }
}
export function previousName() {
  const state = load()
  return state.profiles.find((p) => p.id === state.previous)?.name
}

async function authenticate(action, data) {
  const email = data.email.trim().toLowerCase()
  if (email.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw Error('Проверьте адрес почты')
  if (data.password.length < 8 || data.password.length > 128)
    throw Error('Пароль должен содержать от 8 до 128 символов')
  let profile
  if (action === 'register') {
    const name = data.name.trim()
    if (!name || name.length > 60) throw Error('Введите имя')
    const salt = hex(crypto.getRandomValues(new Uint8Array(16)))
    const hash = await derive(data.password, salt)
    const state = load()
    if (state.profiles.some((p) => p.hash && p.email === email))
      throw Error('Эта почта уже зарегистрирована')
    const previous =
      data.transfer &&
      state.profiles.find((p) => p.id === state.previous && !p.hash && p.role === 'customer')
    const id = previous ? previous.id : Math.max(...state.profiles.map((p) => p.id)) + 1
    profile = { id, name, email, role: 'customer', salt, hash }
    if (previous) state.profiles = state.profiles.filter((p) => p.id !== id)
    delete state.previous
    state.profiles.push(profile)
    localStorage.setItem(key, JSON.stringify(state))
  } else {
    profile = load().profiles.find((p) => p.hash && p.email === email)
    const hash = await derive(data.password, profile?.salt ?? admin.salt)
    if (!profile || profile.hash !== hash) throw Error('Неверная почта или пароль')
  }
  sessionStorage.setItem(sessionKey, String(profile.id))
  return identity(profile)
}

export function request(action, data) {
  if (action === 'register' || action === 'login') return authenticate(action, data)
  const state = load()
  const save = () => localStorage.setItem(key, JSON.stringify(state))
  const products = () =>
    catalog.map((p, i) => withPricing(p, state.goods[i] ?? { price: p.price, stock: 20 }))
  const profile = state.profiles.find(
    (p) => p.hash && p.id === Number(sessionStorage.getItem(sessionKey)),
  )
  const user = profile ? identity(profile) : null
  if (action === 'shop') return { products: products(), statuses, user }
  if (action === 'logout') {
    sessionStorage.removeItem(sessionKey)
    return
  }
  if (!user) throw Error('Войдите в аккаунт')
  if (action === 'order-statuses') {
    return state.orders
      .filter((o) => o.user === user.id)
      .map(({ id, user, status }) => ({ id, user, status }))
  }
  if (action === 'admin/orders') {
    if (user.role !== 'admin') throw Error('Нужны права администратора')
    return state.orders.map(withTopic)
  }
  if (action === 'orders') {
    if (!data)
      return state.orders.filter((o) => user.role === 'admin' || o.user === user.id).map(withTopic)
    if (!data.items.length) throw Error('Корзина пуста')
    let total = 0
    const items = data.items.map(({ id, size, price, qty }) => {
      const product = catalog[id - 1]
      const goods = state.goods[id - 1]
      if (!product?.sizes.includes(size) || !Number.isInteger(qty) || qty < 1 || qty > goods.stock)
        throw Error('Проверьте размер и доступное количество товара')
      if (price !== goods.price) throw Error('Цена изменилась. Обновите страницу.')
      goods.stock -= qty
      total += qty * price
      const offer = withPricing(product, goods)
      return {
        id,
        name: product.name,
        size,
        price,
        qty,
        basePrice: offer.oldPrice || price,
        discount: offer.discount,
      }
    })
    const id = state.orders.length + 1
    state.orders.unshift({
      id,
      user: user.id,
      name: user.name,
      email: user.email,
      date: Date.now(),
      status: statuses[0],
      total,
      items,
    })
    save()
    return { id, products: products() }
  }
  if (user.role !== 'admin') throw Error('Нужны права администратора')
  const { id, status } = data
  if (action === 'goods') {
    const current = products().find((p) => p.id === id)
    const update = current && goodsUpdate(current, data)
    if (!update) throw Error('Проверьте цену, скидку и остаток')
    state.goods[id - 1] = update
  } else if (action === 'status') {
    const order = state.orders.find((o) => o.id === id)
    if (!order || statuses.slice(-2).includes(order.status) || !statuses.includes(status))
      throw Error('Нельзя изменить статус заказа')
    if (status === 'Отменён') {
      for (const item of order.items) state.goods[item.id - 1].stock += item.qty
    }
    order.status = status
  } else throw Error('Неизвестное действие')
  save()
  return products()
}
