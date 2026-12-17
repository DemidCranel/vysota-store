import catalog from './products.js'

// GitHub Pages represents one local classroom demo per browser.
const key = 'vysota.demo.v1'
const statuses = ['Новый', 'В сборке', 'Готов к выдаче', 'Выдан', 'Отменён']
function load() {
  return (
    JSON.parse(localStorage.getItem(key)) ?? {
      active: null,
      profiles: [
        { id: 1, name: 'Покупатель', email: 'visitor@example.test', role: 'customer' },
        { id: 2, name: 'Администратор', email: 'admin@example.test', role: 'admin' },
      ],
      goods: catalog.map(({ price }) => ({ price, stock: 20 })),
      orders: [],
    }
  )
}

export const profiles = () => load().profiles

export function request(action, data) {
  const state = load()
  const save = () => localStorage.setItem(key, JSON.stringify(state))
  const products = () => catalog.map((p, i) => ({ ...p, ...state.goods[i] }))
  const user = state.profiles.find((p) => p.id === state.active) ?? null
  if (action === 'shop') return { products: products(), statuses, user }
  if (action === 'logout') {
    state.active = null
    save()
    return
  }
  if (action === 'register' || action === 'login') {
    let profile = state.profiles.find((p) => p.id === Number(data.id))
    if (action === 'register') {
      const name = data.name.trim()
      if (!name || name.length > 30) throw Error('Введите псевдоним')
      if (state.profiles.some((p) => p.name.toLowerCase() === name.toLowerCase()))
        throw Error('Этот профиль уже существует. Выберите его при входе.')
      const id = state.profiles.length + 1
      profile = { id, name, email: 'visitor' + id + '@example.test', role: 'customer' }
      state.profiles.push(profile)
    }
    if (!profile) throw Error('Выберите профиль')
    state.active = profile.id
    save()
    return profile
  }
  if (!user) throw Error('Войдите в профиль')
  if (action === 'admin/orders') {
    if (user.role !== 'admin') throw Error('Выберите профиль администратора')
    return state.orders
  }
  if (action === 'orders') {
    if (!data) return state.orders.filter((o) => user.role === 'admin' || o.user === user.id)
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
      return { id, name: product.name, size, price, qty }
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
  if (user.role !== 'admin') throw Error('Выберите профиль администратора')
  const { id, price, stock, status } = data
  if (action === 'goods') {
    if (
      !state.goods[id - 1] ||
      !Number.isInteger(price) ||
      price < 1 ||
      price > 999999 ||
      !Number.isInteger(stock) ||
      stock < 0 ||
      stock > 9999
    )
      throw Error('Проверьте цену и остаток')
    state.goods[id - 1] = { price, stock }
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
