import { activeOrders, downloadOrders, pickupPoint } from './order-export.js?v=4'
import { salePrice } from './pricing.js'
import { watchOrders, announceStatus } from './order-events.js?v=2'
import { badge as ratingBadge, reviewLink, mountReviews, refreshRatings } from './reviews.js?v=6'

const $ = (s) => document.querySelector(s)
const hosted = location.hostname.endsWith('.github.io')
let store
const main = $('main'),
  dialog = $('dialog')
const money = (n) => n.toLocaleString('ru-RU') + ' ₽'
const esc = (s) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const icon = (id, size = 22) =>
  `<svg width="${size}" height="${size}" aria-hidden="true"><use href="assets/icons.svg#${id}"/></svg>`
const btn = (action, id, label, cls = 'square') =>
  `<button class="${cls}" data-do="${action}" aria-label="${label}" title="${label}">${icon(id)}</button>`
const logo = `<a href="#home" class="logo" aria-label="Высота — главная"><svg viewBox="0 0 56 36" fill="currentColor"><path d="M0 33 22 2l21 31H33L22 16 10 33ZM39 8l17 25h-9L34.5 15Z"/></svg>ВЫСОТА</a>`
const link = (hash, text) =>
  `<a class="text-link" href="#${hash}">${text} ${icon('arrow-up-right', 19)}</a>`
const links = `<a href="#new">Новинки</a><a href="#sale">Скидки</a><button data-do="about">О магазине</button>`
const navigation = `<a href="#catalog">Каталог</a>${links}`
const catalogLink = `<a class="pill" href="#catalog">Перейти в каталог ${icon('arrow-right')}</a>`
let user,
  products,
  statuses,
  cart,
  favs,
  page,
  slide = 0,
  sort = 'default',
  pendingCheckout = false,
  timer
const product = (id) => products.find((p) => p.id === Number(id))
const admin = () => user?.role === 'admin'
const storageKey = () => 'vysota.' + (user?.id || 'guest')
function restore() {
  const saved = JSON.parse(localStorage.getItem(storageKey()) || '{}')
  cart = (saved.cart || []).filter((item) => product(item.id))
  favs = saved.favs || []
}
function save() {
  localStorage.setItem(storageKey(), JSON.stringify({ cart, favs }))
  header()
}
function notify(message) {
  if (dialog.open) {
    let alert = dialog.querySelector('.error')
    if (!alert) {
      alert = document.createElement('p')
      alert.className = 'error'
      alert.setAttribute('role', 'alert')
      dialog.prepend(alert)
    }
    alert.textContent = message
    alert.scrollIntoView({ block: 'nearest' })
    return
  }
  $('#notice').textContent = message
  $('#notice').classList.add('visible')
  clearTimeout(timer)
  timer = setTimeout(() => $('#notice').classList.remove('visible'), 2800)
}
async function api(name, data) {
  if (store) return store.request(name, data)
  const res = await fetch(
    '/api/' + name,
    data
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
      : {},
  )
  const value = await res.json()
  if (!res.ok) {
    if (res.status === 401) {
      user = null
      restore()
      dialog.close()
      go('home')
      auth()
    }
    throw Error(value.error)
  }
  return value
}
function header() {
  const count = cart.reduce((sum, item) => sum + item.qty, 0)
  const badge = count ? `<b class="badge">${count}</b>` : ''
  const profile = user ? 'Кабинет' : 'Войти'
  const categories = [...new Set(products.map((p) => p.category))]
  const menu = `<div class="categories"><a href="#catalog">Каталог ${icon('chevron-down', 15)}</a>
 <div>${categories.map((c) => `<a href="#catalog/${c}">${c}</a>`).join('')}</div></div>`
  $('.bar').innerHTML = `${logo}<nav>${menu}${links}</nav><div class="tools">
 ${btn('search', 'search', 'Поиск')}
 <a href="#favorites" class="square desktop" aria-label="Избранное">${icon('heart')}</a>
 <button class="square desktop" data-do="cart" aria-label="Корзина">${icon('shopping-bag')}${badge}</button>
 <button class="profile desktop" data-do="profile">${icon('user-round')}${profile}</button>
 ${btn('menu', 'menu', 'Меню', 'square mobile')}</div>`
  $('.dock').innerHTML =
    `<a href="#home">${icon('house')}Главная</a><a href="#catalog">${icon('grid-2x2')}Каталог</a><a href="#favorites">${icon('heart')}Избранное</a><button data-do="cart">${icon('shopping-bag')}${badge}Корзина</button><button data-do="profile">${icon('user-round')}${profile}</button>`
  $('.dock a[href="#' + page + '"]')?.classList.add('active')
  if (page === 'account') $('.dock button:last-child').classList.add('active')
  $('.foot').innerHTML = `${logo}<nav>${navigation}</nav><span>© Высота 2026</span>`
}
const slides = [
  ['peak', 'Выше гор.', 'Ближе к себе.', 'Снаряжение для туризма', 'Смотреть каталог', 'catalog', 1],
  [
    'camp',
    'Под небом.',
    'Среди звёзд.',
    'Палатки для кемпинга',
    'Выбрать палатку',
    'catalog/Палатки',
    2,
  ],
  ['trail', 'Дальше', 'с каждым шагом.', 'Треккинговая обувь', 'Выбрать обувь', 'catalog/Обувь', 3],
]
function showSlide(n) {
  slide = (n + slides.length) % slides.length
  const [image, a, b, kicker, cta, hash, id] = slides[slide]
  document
    .querySelectorAll('.scene img')
    .forEach((img, i) => img.classList.toggle('current', slide === i))
  $('.hero').dataset.image = image
  $('.copy').innerHTML = `<div class="kicker">${kicker}</div>
 <h1><span><i>${a}</i></span><span><i>${b}</i></span></h1>
 <a class="pill primary" href="#${hash}">${cta} ${icon('arrow-right', 21)}</a>`
  $('.spot').innerHTML =
    `<button data-do="product:${id}" aria-label="Открыть товар — ${product(id).name}">${icon('plus', 20)}<span>${product(id).name} · ${money(product(id).price)}</span></button>`
  $('.counter strong').textContent = '0' + (slide + 1)
  $('.line i').style.transform = 'translateX(' + slide * 100 + '%)'
}
function landing() {
  main.innerHTML = `<section class="hero" aria-label="Подборки снаряжения">
 <div class="scene">${slides.map(([name]) => `<img src="assets/${name}.webp" alt="">`).join('')}</div>
 <div class="wrap stage">
 <div class="copy" aria-live="polite"></div>
 <div class="controls"><div class="counter"><strong></strong><div class="line"><i></i></div>03</div>
 <div class="arrows">${btn('prev', 'arrow-left', 'Предыдущий слайд', 'circle') + btn('next', 'arrow-right', 'Следующий слайд', 'circle')}</div></div>
 </div><div class="spot"></div></section>
 <section class="wrap hits"><div class="row"><h2>Хиты продаж</h2>${link('catalog', 'Все товары')}</div>
 ${grid(products.slice(0, 4))}</section>`
  showSlide(slide)
  let start
  $('.hero').ontouchstart = (e) => {
    start = e.touches[0]
  }
  $('.hero').ontouchend = (e) => {
    const end = e.changedTouches[0],
      dx = end.clientX - start.clientX
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(end.clientY - start.clientY) * 1.5)
      showSlide(slide - Math.sign(dx))
  }
}
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
function parallax() {
  const scene = $('.scene')
  if (scene && !reduced.matches && scrollY < innerHeight * 1.5) {
    scene.style.transform = `translateY(${scrollY * 0.21}px)`
    $('.spot').style.translate = `0 ${scrollY * 0.21}px`
  }
}
addEventListener('scroll', parallax, { passive: true })
function heart(id) {
  const on = favs.includes(id)
  return `<button class="square heart" data-do="fav:${id}" aria-label="Избранное — ${product(id).name}" aria-pressed="${on}">${icon('heart', 21)}</button>`
}
const price = (p) =>
  `<strong>${money(p.price)}</strong> ${p.oldPrice > p.price ? `<del>${money(p.oldPrice)}</del>` : ''}`
function grid(goods) {
  if (!goods.length)
    return `<div class="empty">${page === 'favorites' ? 'Нажмите на сердце, чтобы сохранить товар.' : 'Товаров по вашему запросу нет.'}${catalogLink}</div>`
  return `<div class="grid">${goods
    .map((p, i) => {
      const sale = p.oldPrice > p.price
      const tag = !p.stock ? 'Нет в наличии' : sale ? '−' + p.discount + '%' : p.fresh ? 'Новинка' : ''
      return `<article style="--delay:${(i % 4) * 55}ms">
 <button class="open" data-do="product:${p.id}"><div class="photo">
 ${tag ? `<span class="tag ${sale && p.stock ? 'sale' : ''}">${tag}</span>` : ''}
 <img src="assets/${p.id}.webp" alt="">${ratingBadge(p.id)}</div>
 <h3>${p.name}</h3><div class="price">${price(p)}</div></button>
 ${heart(p.id)}
 ${p.stock ? btn('quick:' + p.id, 'plus', 'В корзину — ' + p.name, 'add circle') : ''}
 </article>`
    })
    .join('')}</div>`
}
function listing(arg) {
  const titles = {
    catalog: 'Каталог',
    new: 'Новинки',
    sale: 'Скидки',
    favorites: 'Избранное',
    search: 'Поиск',
  }
  let goods = products.filter((p) =>
    page === 'new'
      ? p.fresh
      : page === 'sale'
        ? p.oldPrice > p.price
        : page === 'favorites'
          ? favs.includes(p.id)
          : true,
  )
  const filters = [...new Set(goods.map((p) => p.category))]
  if (page === 'search') goods = search(arg)
  else if (arg) goods = goods.filter((p) => p.category === arg)
  if (sort !== 'default') goods.sort((a, b) => (a.price - b.price) * (sort === 'asc' ? 1 : -1))
  main.innerHTML = `<section class="wrap sub">
 <a href="#home" class="back">${icon('arrow-left', 17)} Главная</a>
 <div class="row"><h1>${titles[page]}</h1>
 <label class="sort">${icon('arrow-up-down', 16)}<select aria-label="Сортировка">
 <option value="default">По умолчанию</option><option value="asc">Сначала дешевле</option><option value="desc">Сначала дороже</option></select></label></div>
 ${
   page === 'search'
     ? `<button class="query" data-do="search">${icon('search', 18)}${esc(arg)}</button>`
     : filters.length
       ? `<div class="filters">${['', ...filters].map((f) => `<a class="${f === arg ? 'chosen' : ''}" href="#${page}${f ? '/' + f : ''}">${f || 'Все'}</a>`).join('')}</div>`
       : ''
 }
 ${grid(goods)}</section>`
  $('.sort select').value = sort
  $('.sort select').onchange = (e) => {
    sort = e.target.value
    listing(arg)
  }
}
function popup(title, body, cls = '') {
  dialog.className = cls
  dialog.innerHTML = `<div class="row"><h2 id="dialog-title">${title}</h2>${btn('close', 'x', 'Закрыть')}</div>${body}`
  if (!dialog.open) dialog.showModal()
  dialog.scrollTop = 0
  dialog.querySelector('input:not([type=radio])')?.focus()
}
function details(id) {
  const p = product(id)
  popup(
    p.name,
    `<div class="photo detail"><img src="assets/${p.id}.webp" alt="">${heart(p.id)}</div>
 <div class="price">${price(p)}${reviewLink(id)}</div><p>${p.description}</p>
 <form data-form="add"><input type="hidden" name="id" value="${p.id}">
 ${p.sizes[0] ? `<fieldset><legend>Размер</legend>${p.sizes.map((s) => `<label><input type="radio" name="size" value="${s}" required><span>${s}</span></label>`).join('')}</fieldset>` : ''}
 <button class="pill" ${p.stock ? '' : 'disabled'}>${p.stock ? 'Добавить в корзину' : 'Нет в наличии'} ${icon('shopping-bag')}</button>
 <div class="error" role="alert"></div></form>`,
  )
  mountReviews(dialog, p.id)
}
const search = (q) =>
  products.filter((p) =>
    (p.category + ' ' + p.name + ' ' + p.description).toLowerCase().includes(q.toLowerCase().trim()),
  )
function find() {
  popup(
    'Поиск',
    `<form data-form="search"><input type="search" required name="query" placeholder="Название товара или категория" aria-label="Запрос" maxlength="70"></form><div class="results"></div>`,
  )
  const field = dialog.querySelector('input')
  field.oninput = () =>
    ($('.results').innerHTML =
      search(field.value)
        .map(
          (p) =>
            `<button class="mini" data-do="product:${p.id}"><img src="assets/${p.id}.webp" alt="">${p.name}<small>${money(p.price)}</small></button>`,
        )
        .join('') || '<p>Ничего не найдено</p>')
  field.oninput()
}
function auth(register = false, checkout = false) {
  pendingCheckout = checkout
  popup(
    register ? 'Регистрация' : 'Вход',
    `${checkout && !register ? '<p>Войдите или создайте аккаунт для оформления заказа.</p>' : ''}
 <form method="dialog" data-form="${register ? 'register' : 'login'}">
 ${register ? '<label>Имя<input required name="name" maxlength="60" autocomplete="name"></label>' : ''}
 <label>Электронная почта<input type="email" name="email" required maxlength="120" autocomplete="email" placeholder="mail@example.ru"></label>
 <label>Пароль<input name="password" type="password" autocomplete="${register ? 'new' : 'current'}-password" minlength="8" maxlength="128" required placeholder="От 8 символов"></label>
 ${register ? '<label>Повторите пароль<input name="confirmation" type="password" autocomplete="new-password" minlength="8" maxlength="128" required></label>' : ''}
 ${store?.cloud ? register ? '<small>Для переноса прежних заказов укажите ту же почту. Подтвердите её по ссылке из письма. Используйте отдельный пароль.</small>' : '<small>Если вы регистрировались до переноса магазина, создайте аккаунт с прежней почтой. Старые заказы можно перенести в кабинете.</small>' : ''}
 <div class="error" role="alert"></div>
 <button class="pill">${register ? 'Зарегистрироваться' : 'Войти'}</button>
 </form>
 <button data-do="${register ? 'login' : 'register'}" class="switch">${register ? 'Уже есть аккаунт? Войти' : 'Создать аккаунт'}</button>`,
  )
}

function add(id, size = '') {
  const p = product(id)
  const amount = cart.reduce((n, item) => n + (item.id === id ? item.qty : 0), 0)
  if (amount >= p.stock) throw Error('Доступно всего ' + p.stock + ' шт.')
  const existing = cart.find((x) => x.id === id && x.size === size)
  if (existing) existing.qty++
  else cart.push({ id, size, qty: 1 })
  save()
}
const total = () => cart.reduce((sum, item) => sum + product(item.id).price * item.qty, 0)
const pickup = `Самовывоз из магазина по адресу ${pickupPoint}. Ежедневно с 10:00 до 20:00. Оплата при получении.`
function basket(checkout = false) {
  if (checkout && !user) return auth(false, true)
  const rows = cart
    .map(({ id, size, qty }, i) => {
      const p = product(id)
      return `<div class="mini"><img src="assets/${id}.webp" alt=""><div>${p.name} ${esc(size)}
 ${checkout ? `<p>${qty} шт.</p>` : `<div class="qty">${btn('minus:' + i, 'minus', 'Уменьшить')}${qty}${btn('plus:' + i, 'plus', 'Увеличить')}</div>`}</div>
 <small>${money(p.price * qty)}</small>${checkout ? '' : btn('delete:' + i, 'trash-2', 'Удалить')}</div>`
    })
    .join('')
  popup(
    checkout ? 'Оформление заказа' : 'Корзина',
    rows
      ? `${rows}
 <div class="row summary">Итого <strong>${money(total())}</strong></div>
 ${checkout ? `<p>${pickup}</p><p>Получатель — ${esc(user.name)}<br>${esc(user.email)}</p><p>Учебный заказ без списания денег.</p>` : ''}
 <form data-form="${checkout ? 'order' : 'checkout'}"><div class="error" role="alert"></div><button class="pill">${checkout ? 'Подтвердить заказ' : 'Оформить заказ'} ${icon('arrow-right')}</button></form>
 <button class="switch" data-do="${checkout ? 'cart' : 'close'}">${checkout ? 'Назад в корзину' : 'Продолжить покупки'}</button>`
      : `<div class="empty">В корзине пока ничего нет${catalogLink}</div>`,
  )
}
function exportBar(orders) {
  const active = activeOrders(orders)
  const sum = active.reduce((amount, order) => amount + order.total, 0)
  const count = active.length
    ? `Заказы в работе (${active.length}) · ${money(sum)}`
    : 'Нет заказов в работе'
  return `<div class="row export-bar">
    <div><h3>${count}</h3><p>Новые, в сборке и готовые к выдаче</p></div>
    <button class="pill" data-do="export" ${active.length ? '' : 'disabled'}>${icon('arrow-down', 19)}Скачать CSV</button>
  </div>`
}
let stopWatching
function leaveOrders() {
  stopWatching?.()
  stopWatching = null
}
function subscribeBuyer(panel, orders, reloadOrders) {
  const buyer = user.id
  let loading = false
  let again = false
  const active = () => panel.isConnected && user?.id === buyer && !admin()
  async function refresh() {
    if (!active()) return
    if (loading) {
      again = true
      return
    }
    loading = true
    try {
      const current = await api('order-statuses')
      if (!active()) return
      if (store?.cloud && (current.length !== orders.length || current.some((o, i) => o.id !== orders[i].id))) {
        await reloadOrders()
        return
      }
      for (const order of current) {
        if (order.user !== buyer || !statuses.includes(order.status)) continue
        const card = panel.querySelector('[data-order="' + Number(order.id) + '"]')
        if (!card) continue
        const badge = card.querySelector('[data-status]')
        if (badge.textContent === order.status) continue
        badge.textContent = order.status
        if (statuses.slice(-2).includes(order.status)) card.querySelector('.pickup')?.remove()
      }
      if (!store?.cloud && !panel.querySelector('.pickup')) leaveOrders()
    } catch (e) {
      if (active()) notify(e.message)
    } finally {
      loading = false
      if (again) {
        again = false
        void refresh()
      }
    }
  }
  stopWatching = store?.cloud ? store.watch(refresh) : watchOrders(orders[0].topic, store?.ordersStorageKey, refresh)
}
function dashboard(tab) {
  leaveOrders()
  if (!user) {
    main.innerHTML = `<div class="wrap empty"><button data-do="profile" class="pill">Войти в кабинет</button></div>`
    auth()
    return
  }
  main.innerHTML = `<section class="wrap sub">
 <a href="#home" class="back">${icon('arrow-left', 17)} Главная</a>
 <div class="row"><h1>${admin() ? 'Кабинет администратора' : 'Личный кабинет'}</h1>
 <button class="text-link" data-do="logout">Выйти ${icon('log-out', 18)}</button></div>
 <p>${esc(user.name)} · ${esc(user.email)}</p>
 ${admin() ? `<div class="filters"><a href="#account" class="${tab ? '' : 'chosen'}">Заказы</a><a href="#account/goods" class="${tab === 'goods' ? 'chosen' : ''}">Товары</a></div>` : '<h2>Мои заказы</h2>'}
 <div id="panel"></div></section>`
  const panel = $('#panel')
  if (admin() && tab === 'goods') {
    panel.innerHTML =
      '<p>Укажите скидку от 1 до 99%. Чтобы снять скидку, введите 0 и сохраните товар.</p>' +
      products
        .map(
          (p) => `<form class="edit" data-form="goods">
  <input name="id" value="${p.id}" type="hidden">
  <div class="mini"><img src="assets/${p.id}.webp" alt=""><div>${p.name}<output aria-live="polite">На витрине · ${money(p.price)}</output></div></div>
  <label>Базовая цена, ₽<input name="price" type="number" value="${p.oldPrice || p.price}" min="1" max="999999" required></label>
  <label>Скидка, %<input name="discount" type="number" value="${p.discount}" min="0" max="99" required></label>
  <label>Остаток, шт.<input name="stock" type="number" value="${p.stock}" min="0" max="9999" required></label>
  <button class="pill">Сохранить</button></form>`,
        )
        .join('')
    return
  }
  let revision = 0
  let signature
  async function showOrders() {
    const current = ++revision
    try {
      const orders = await api(admin() ? 'admin/orders' : 'orders')
      if (current !== revision) return
      if (!panel.isConnected || !user) return
      const next = orders.map(o=>o.id + ':' + o.status).join('|')
      if (signature === next) return
      signature = next
      const previous = store?.previousOrders?.(orders)?.length || 0
      const transfer = previous ? `<div class="row export-bar"><p>Заказы на этом устройстве (${previous}). Перенесите их, чтобы видеть на других устройствах.</p><button class="pill" data-do="import">Перенести заказы</button></div>` : ''
      const list =
        orders
          .map(
            (o) => `<section class="order" data-order="${Number(o.id)}">
  <div class="row"><h3>№ ${o.id} · ${new Date(o.date).toLocaleDateString('ru-RU')}</h3>
  ${admin() && !statuses.slice(-2).includes(o.status) ? `<select data-id="${Number(o.id)}" data-topic="${esc(o.topic)}" aria-label="Статус заказа № ${Number(o.id)}">${statuses.map((s) => `<option ${s === o.status ? 'selected' : ''}>${s}</option>`).join('')}</select>` : `<b data-status aria-live="polite">${esc(o.status)}</b>`}</div>
  ${o.legacy_id ? `<p>Перенесён из браузера · прежний № ${Number(o.legacy_id)}</p>` : ''}
  ${admin() ? `<p>${esc(o.name)} · ${esc(o.email)}</p>` : ''}
  ${o.items.map((i) => `<div class="mini"><img src="assets/${Number(i.id)}.webp" alt="">${esc(i.name)} ${esc(i.size)} × ${Number(i.qty)}<small>${money(i.qty * i.price)}</small></div>`).join('')}
  <strong>Итого ${money(o.total)}</strong>
  ${!admin() && !statuses.slice(-2).includes(o.status) ? `<p class="pickup">${pickup}</p>` : ''}</section>`,
          )
          .join('') || (transfer ? '' : `<div class="empty">Заказов пока нет${catalogLink}</div>`)
      panel.innerHTML = (admin() ? exportBar(orders) : transfer) + list
      if (!admin() && (store?.cloud || activeOrders(orders).length)) {
        leaveOrders()
        subscribeBuyer(panel, orders, showOrders)
      }
    } catch (e) {
      if (panel.isConnected) notify(e.message)
    }
  }
  if (admin() && store?.cloud) stopWatching = store.watch(showOrders)
  void showOrders()
}
function go(hash) {
  if (location.hash === '#' + hash) route()
  else location.hash = hash
}
function route() {
  leaveOrders()
  dialog.close()
  let arg
  try {
    ;[page, arg = ''] = decodeURIComponent(location.hash.slice(1)).split(/\/(.*)/s)
  } catch {
    page = 'home'
  }
  if (!['catalog', 'new', 'sale', 'favorites', 'search', 'account'].includes(page)) page = 'home'
  document.body.classList.toggle('home', page === 'home')
  header()
  if (page === 'home') landing()
  else if (page === 'account') dashboard(arg)
  else listing(arg)
  document.title =
    page === 'home' ? 'Высота — снаряжение для туризма' : $('main h1')?.textContent + ' — Высота'
  scrollTo(0, 0)
}
document.addEventListener('click', async (e) => {
  const a = e.target.closest('a')
  if (a) {
    dialog.close()
    if (a.hash === location.hash) route()
    return
  }
  const button = e.target.closest('[data-do]')
  if (!button) return
  const [action, value] = button.dataset.do.split(':'),
    id = Number(value)
  try {
    switch (action) {
      case 'import':
        if (!user || !store?.cloud) return
        button.disabled = true
        try {
          const count = await api('import')
          notify('Заказов перенесено — ' + count)
        } finally {
          if (button.isConnected) dashboard('')
        }
        break
      case 'export': {
        if (!admin()) return
        button.disabled = true
        try {
          const orders = await api('admin/orders')
          if (!button.isConnected || !admin()) return
          const count = activeOrders(orders).length
          if (!count) {
            dashboard('')
            notify('Нет заказов в работе')
            return
          }
          downloadOrders(orders, products)
          notify('CSV готов · заказов в работе — ' + count)
        } finally {
          button.disabled = false
        }
        break
      }
      case 'next':
        showSlide(slide + 1)
        break
      case 'prev':
        showSlide(slide - 1)
        break
      case 'product':
        details(id)
        break
      case 'search':
        find()
        break
      case 'close':
        dialog.close()
        break
      case 'profile':
        user ? go('account') : auth()
        break
      case 'register':
        auth(true, pendingCheckout)
        break
      case 'login':
        auth(false, pendingCheckout)
        break
      case 'menu':
        popup(
          'Меню',
          `<nav class="menu">${navigation}<button data-do="profile">${user ? 'Личный кабинет' : 'Вход и регистрация'}</button></nav>`,
        )
        break
      case 'about':
        popup(
          'О магазине',
          `<p>«Высота» — магазин снаряжения для походов и кемпинга. Здесь можно собрать комплект и для прогулки по лесу, и для многодневного маршрута.</p><h3>Как получить заказ</h3><p>${pickup}</p><p>Адрес указан для примера. Оплата и отправка заказов отключены.</p>${catalogLink}`,
        )
        break
      case 'cart':
        basket()
        break
      case 'quick':
        if (product(id).sizes[0]) details(id)
        else {
          add(id)
          basket()
        }
        break
      case 'plus':
        add(cart[id].id, cart[id].size)
        basket()
        break
      case 'minus':
      case 'delete':
        if (action === 'delete' || !--cart[id].qty) cart.splice(id, 1)
        save()
        basket()
        break
      case 'fav':
        favs = favs.includes(id) ? favs.filter((x) => x !== id) : [...favs, id]
        save()
        document
          .querySelectorAll('[data-do="fav:' + id + '"]')
          .forEach((b) => b.setAttribute('aria-pressed', favs.includes(id)))
        if (page === 'favorites') listing('')
        break
      case 'logout':
        await api('logout', {})
        leaveOrders()
        user = null
        restore()
        go('home')
        break
    }
  } catch (e) {
    notify(e.message)
  }
})
dialog.addEventListener('close', () => {
  if (!dialog.open) dialog.replaceChildren()
})
dialog.addEventListener('click', (e) => {
  const box = dialog.getBoundingClientRect()
  if (
    e.target === dialog &&
    (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)
  )
    dialog.close()
})
document.addEventListener('input', (e) => {
  const form = e.target.closest('.edit')
  if (!form) return
  const fields = form.elements
  const price = salePrice(
    product(fields.namedItem('id').value),
    fields.price.valueAsNumber,
    fields.discount.valueAsNumber,
  )
  fields.discount.setCustomValidity(
    price === null && fields.price.validity.valid
      ? 'Проверьте скидку. Итоговая цена должна измениться хотя бы на 1 ₽ и остаться положительной.'
      : '',
  )
  form.querySelector('output').textContent =
    price === null ? 'Проверьте цену и скидку' : 'На витрине · ' + money(price)
})
document.addEventListener('submit', async (e) => {
  e.preventDefault()
  const form = e.target,
    action = form.dataset.form,
    data = Object.fromEntries(new FormData(form)),
    error = form.querySelector('.error')
  if (e.submitter) e.submitter.disabled = true
  try {
    if (action === 'search') go('search/' + encodeURIComponent(data.query.trim()))
    if (action === 'add') {
      add(+data.id, data.size)
      basket()
    }
    if (action === 'checkout') basket(true)
    if (['login', 'register'].includes(action)) {
      if (action === 'register' && data.password !== data.confirmation) {
        form.elements.confirmation.focus()
        throw Error('Пароли не совпадают')
      }
      delete data.confirmation
      const guestKey = storageKey()
      const account = await api(action, data)
      if (account.confirmEmail) {
        auth(false, pendingCheckout)
        dialog.querySelector('[name=email]').value = data.email
        const note = document.createElement('p')
        note.setAttribute('role','status')
        note.textContent = 'Проверьте почту и подтвердите регистрацию по ссылке из письма. Затем вернитесь сюда и войдите.'
        dialog.querySelector('form').before(note)
        return
      }
      user = account
      const guest = { cart, favs }
      restore()
      favs = [...new Set([...favs, ...guest.favs])]
      for (const item of guest.cart) {
        const line = cart.find((l) => l.id === item.id && l.size === item.size)
        if (line) line.qty += item.qty
        else cart.push(item)
      }
      save()
      localStorage.removeItem(guestKey)
      dialog.close()
      if (pendingCheckout) {
        if (page === 'account') dashboard('')
        basket(true)
      } else go('account')
    }
    if (action === 'order') {
      const result = await api('orders', {
        items: cart.map((i) => ({ ...i, price: product(i.id).price })),
      })
      products = result.products
      cart = []
      save()
      dialog.close()
      go('account')
      notify('Заказ № ' + result.id + ' оформлен')
    }
    if (action === 'goods') {
      products = await api('goods', {
        id: +data.id,
        price: +data.price,
        discount: +data.discount,
        stock: +data.stock,
      })
      notify('Изменения сохранены')
    }
  } catch (e) {
    if (error) error.textContent = e.message
    else notify(e.message)
  } finally {
    if (e.submitter) e.submitter.disabled = false
  }
})
document.addEventListener('change', async (e) => {
  const select = e.target
  if (!select.matches('select[data-id]')) return
  if (select.value === 'Отменён' && !confirm('Отменить заказ и вернуть товары на склад?')) {
    dashboard('')
    return
  }
  try {
    select.disabled = true
    products = await api('status', { id: +select.dataset.id, status: select.value })
    if (!store?.cloud) void announceStatus(select.dataset.topic)
    notify('Статус изменён')
  } catch (e) {
    notify(e.message)
  }
  if (select.isConnected && admin()) dashboard('')
})
try {
  if (hosted) store = await (await import('./cloud-store.js?v=1')).connect()
  ;({ user, products, statuses } = await api('shop'))
  restore()
  route()
  if(store?.unavailable) notify(store.unavailable)
  refreshRatings()
  addEventListener('hashchange', route)
} catch (e) {
  main.innerHTML = '<div class="empty">Не удалось открыть магазин. Обновите страницу.</div>'
  console.error(e)
}
