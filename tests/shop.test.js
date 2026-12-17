import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { orderCsv } from '../public/order-export.js'
import { previousName, request } from '../public/demo.js'

test('Профиль покупателя на GitHub Pages, перенос старых данных и повторный вход', async (t) => {
  function storage() {
    const values = new Map()
    return {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: (key) => values.delete(key),
    }
  }
  const local = storage()
  for (const [name, value] of [
    ['localStorage', local],
    ['sessionStorage', storage()],
  ]) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else delete globalThis[name]
    })
  }
  const key = 'vysota.demo.v1'
  local.setItem(
    key,
    JSON.stringify({
      active: 3,
      profiles: [{ id: 3, name: 'Турист', role: 'customer' }],
      orders: [{ id: 7, user: 3 }],
      goods: [],
    }),
  )
  assert.equal(request('shop').user, null)
  assert.equal(previousName(), 'Турист')
  const form = {
    name: 'Анна',
    email: 'Anna@example.org',
    password: 'unique-test-password',
    transfer: true,
    role: 'admin',
  }
  const buyer = await request('register', form)
  assert.equal(buyer.role, 'customer')
  assert.equal(buyer.email, 'anna@example.org')
  assert.equal(buyer.hash, undefined)
  assert.equal(previousName(), undefined)
  assert.equal(local.getItem(key).includes(form.password), false)
  assert.equal(request('orders')[0].id, 7)
  assert.throws(() => request('admin/orders'))
  request('logout')
  assert.equal(request('shop').user, null)
  await assert.rejects(request('login', { ...form, password: 'wrong-password' }))
  await assert.rejects(request('register', { ...form, email: buyer.email }))
  const other = await request('register', { ...form, email: 'other@example.org' })
  assert.notEqual(other.id, buyer.id)
  assert.deepEqual(request('orders'), [])
  request('logout')
  assert.deepEqual(await request('login', form), buyer)
  assert.equal(request('orders')[0].id, 7)
})

test('Регистрация, роли, заказы и остатки', async (t) => {
  const server = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, DB_PATH: ':memory:', PORT: 0, ADMIN_PASSWORD: 'test-pass' },
  })
  t.after(() => server.kill())
  server.stderr.pipe(process.stderr)
  const url = String((await once(server.stdout, 'data'))[0]).trim()
  function client() {
    let cookie = ''
    return async (path, data, status = 200) => {
      const res = await fetch(url + '/api/' + path, {
        method: data ? 'POST' : 'GET',
        body: JSON.stringify(data),
        headers: { cookie, 'Content-Type': 'application/json' },
      })
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0]
      const value = await res.json()
      assert.equal(res.status, status, JSON.stringify(value))
      return value
    }
  }
  const buyer = client(),
    other = client(),
    admin = client()
  await t.test('Отзывы гостей доступны другим посетителям и разделены по товарам', async () => {
    const review = { product: 1, rating: 5, author: ' ', body: 'Удобные лямки', token: 'a'.repeat(64) }
    await buyer('reviews', { ...review, rating: 6 }, 400)
    await buyer('reviews', { ...review, product: 999 }, 400)
    await buyer('reviews', { ...review, body: '   ' }, 400)
    const first = await buyer('reviews', review, 200)
    // A retry after the response was lost must return the same review, including its ID.
    assert.deepEqual(await buyer('reviews', review), first)
    await buyer('reviews', { ...review, token: 'c'.repeat(64) }, 429)
    await buyer('reviews', { ...review, body: 'Другой текст' }, 409)
    await other('reviews', {
      ...review,
      rating: 2,
      author: 'Ира',
      body: 'Тяжёлый',
      token: 'b'.repeat(64),
    })
    assert.deepEqual(await buyer('reviews'), [{ product: 1, count: 2, average: 3.5 }])
    const { items } = await other('reviews?product=1')
    assert.equal(items[0].author, 'Ира')
    assert.equal(items[1].author, 'Гость')
    assert.equal(items[1].owner, undefined)
    assert.equal(items[1].token, undefined)
    assert.equal((await other('reviews?product=2')).items.length, 0)
    await other('remove', { id: first.id, token: 'b'.repeat(64) }, 403)
    await buyer('remove', { id: first.id, token: review.token })
    assert.deepEqual(await other('reviews'), [{ product: 1, count: 1, average: 2 }])
  })
  const form = { email: 'test@example.org', name: 'Анна', password: 'test-pass', role: 'admin' }
  await buyer('orders', undefined, 401)
  await buyer('order-events', undefined, 401)
  await buyer('order-statuses', undefined, 401)
  await buyer('admin/orders', undefined, 401)
  assert.equal((await buyer('register', form)).role, 'customer')
  await other('register', form, 409)
  await other('login', { ...form, password: 'bad-password' }, 400)
  await other('register', { ...form, email: 'other@example.org' })
  await admin('login', { email: 'admin@vysota.local', password: 'test-pass' })
  const update = { id: 1, price: 1000, stock: 3 }
  await buyer('goods', update, 403)
  await buyer('admin/orders', undefined, 403)
  await admin('goods', update)
  const stock = async () => (await buyer('shop')).products[0].stock
  const line = { id: 1, price: 1000, size: '', qty: 2 }
  await buyer('orders', { items: [{ ...line, price: 1 }] }, 409)
  await buyer('orders', { items: [{ ...line, qty: -1 }] }, 400)
  await buyer('orders', { items: [line, line] }, 409)
  assert.equal(await stock(), 3)
  const { id } = await buyer('orders', { items: [line] })
  assert.equal(await stock(), 1)
  assert.equal((await buyer('orders'))[0].total, 2000)
  assert.equal((await other('orders')).length, 0)
  assert.equal((await admin('orders'))[0].email, form.email)
  assert.equal((await admin('admin/orders'))[0].total, 2000)
  await buyer('status', { id, status: 'Выдан' }, 403)
  await admin('status', { id, status: 'В сборке' })
  assert.equal((await buyer('orders'))[0].status, 'В сборке')
  const owner = (await buyer('shop')).user.id
  assert.deepEqual(await buyer('order-statuses'), [{id, user: owner, status: 'В сборке'}])
  assert.deepEqual(await other('order-statuses'), [])
  await admin('status', { id, status: 'Отменён' })
  await admin('status', { id, status: 'Отменён' }, 400)
  assert.equal(await stock(), 3)
  for (const discount of [100, -1, 1.5]) {
    await admin('goods', { ...update, discount }, 400)
  }
  const original = (await admin('shop')).products[1]
  const stable = await admin('goods', {
    id: 2,
    price: original.oldPrice,
    discount: original.discount,
    stock: 9,
  })
  assert.equal(stable[1].price, original.price)
  const sale = await admin('goods', { ...update, discount: 25 })
  assert.equal(sale[0].price, 750)
  assert.equal(sale[0].oldPrice, 1000)
  await buyer('orders', { items: [line] }, 409)
  await buyer('orders', { items: [{ ...line, price: 750 }] })
  const normal = await admin('goods', { ...update, stock: 1, discount: 0 })
  assert.equal(normal[0].price, 1000)
  assert.equal(normal[0].oldPrice, 0)
  const orders = await buyer('orders')
  assert.equal(orders[0].total, 1500)
  assert.equal(orders[0].items[0].discount, 25)
  assert.match(orderCsv(orders, normal), /;1000;25;500\r\n/)
  await buyer('logout', {})
  await buyer('orders', undefined, 401)
})

test('CSV содержит только активные заказы, цену на момент покупки и один итог на заказ', () => {
  const product = { id: 3, name: 'Ботинки', category: 'Обувь', price: 2000 }
  const item = { id: 3, size: '41', name: 'Ботинки', qty: 2, price: 500 }
  const orders = ['Новый', 'В сборке', 'Готов к выдаче', 'Выдан', 'Отменён'].map((status, i) => ({
    id: i + 1,
    user: 5,
    name: 'Анна',
    email: 'test@example.org',
    status,
    date: Date.UTC(2026, 0, 1, 22, 5, 7),
    items: [item],
    total: 1000,
  }))
  orders[0].items.push({ ...item, size: '42', qty: 1 })
  orders[0].total = 1500
  const csv = orderCsv(orders, [product])
  assert.equal(csv.charCodeAt(0), 0xfeff)
  const [header, ...rows] = csv
    .trim()
    .split('\r\n')
    .map((line) => line.split(';'))
  assert.equal(header.length, 23)
  assert.ok(rows.every((row) => row.length === header.length))
  assert.deepEqual(
    rows.map((row) => row[0]),
    ['1', '1', '2', '3'],
  )
  assert.equal(rows[0][1], '"02.01.2026 01:05:07"')
  assert.equal(rows[0][8], '"VYS-0003-41"')
  assert.deepEqual(rows[0].slice(12, 16), ['2', '500', '1000', '1500'])
  assert.deepEqual(rows[1].slice(12, 16), ['1', '500', '500', '""'])
  assert.equal(orderCsv([], []).trim().split('\r\n').length, 1)
})

test('CSV экранирует разделители и формулы в данных получателя', () => {
  const order = {
    date: 0,
    status: 'Новый',
    name: '=1+1;"Тест"\nИван',
    email: '+a@example.org',
    items: [{ id: 1, price: 10, qty: 1 }],
    total: 10,
  }
  const csv = orderCsv([order], [])
  assert.ok(csv.includes(`"'=1+1;""Тест"" Иван";"'+a@example.org"`))
  assert.equal(csv.trim().split('\n').length, 2)
})
