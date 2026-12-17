import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'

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
  const form = { email: 'test@example.org', name: 'Анна', password: 'test-pass', role: 'admin' }
  await buyer('orders', undefined, 401)
  assert.equal((await buyer('register', form)).role, 'customer')
  await other('register', form, 409)
  await other('login', { ...form, password: 'bad-password' }, 400)
  await other('register', { ...form, email: 'other@example.org' })
  await admin('login', { email: 'admin@vysota.local', password: 'test-pass' })
  const update = { id: 1, price: 1000, stock: 3 }
  await buyer('goods', update, 403)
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
  await buyer('status', { id, status: 'Выдан' }, 403)
  await admin('status', { id, status: 'В сборке' })
  assert.equal((await buyer('orders'))[0].status, 'В сборке')
  await admin('status', { id, status: 'Отменён' })
  await admin('status', { id, status: 'Отменён' }, 400)
  assert.equal(await stock(), 3)
  await buyer('logout', {})
  await buyer('orders', undefined, 401)
})
