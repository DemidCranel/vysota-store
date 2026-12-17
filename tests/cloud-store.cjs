// Browser + PostgreSQL integration. Auth, PostgREST transport and sockets stay local.
const { chromium } = require('playwright-core')
const { setup } = require('./supabase.cjs')
const assert = require('node:assert/strict')
const base = 'https://demidcranel.github.io/vysota-store/'
const uuid = (n) => '00000000-0000-4000-8000-00000000000' + n
const live = process.argv.includes('--live')
const errors = []
const sockets = new Set()
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
function change(row, event) {
  for (const sub of sockets) {
    if (sub.filter.filter && sub.filter.filter !== 'buyer=eq.' + row.buyer) continue
    if (sub.filter.event !== '*' && sub.filter.event !== event) continue
    sub.socket.send(
      JSON.stringify([
        sub.join,
        null,
        sub.topic,
        'postgres_changes',
        {
          ids: [1],
          data: {
            schema: 'public',
            table: 'vysota_orders',
            type: event,
            columns: [],
            record: row,
            old_record: {},
          },
        },
      ]),
    )
  }
}
async function main() {
  const db = await setup()
  const browser = await chromium.launch({ channel: 'chrome' })
  const origin = (await import('../public/supabase-config.js')).projectUrl
  async function open(n) {
    const ctx = await browser.newContext({ reducedMotion: 'reduce' })
    if (!live)
      await ctx.route(base + '**', (r) =>
        r.fulfill({
          path: 'public/' + (r.request().url().slice(base.length).split(/[?#]/)[0] || 'index.html'),
        }),
      )
    await ctx.routeWebSocket(origin.replace('https:', 'wss:') + '/**', (socket) => {
      socket.onMessage((msg) => {
        const [join, ref, topic, event, body] = JSON.parse(msg)
        let response = {}
        if (event === 'phx_join') {
          const filter = body.config.postgres_changes[0]
          response = { postgres_changes: [{ ...filter, id: 1 }] }
          sockets.add({ socket, join, topic, filter })
        }
        if (event === 'phx_leave') for (const s of sockets) if (s.topic === topic) sockets.delete(s)
        socket.send(JSON.stringify([join, ref, topic, 'phx_reply', { status: 'ok', response }]))
      })
    })
    const account = {
      id: uuid(n),
      email: n + '@example.org',
      user_metadata: { name: 'Турист' },
      role: 'authenticated',
      aud: 'authenticated',
    }
    await ctx.route(origin + '/**', async (r) => {
      const req = r.request(),
        url = new URL(req.url()),
        path = url.pathname
      const send = (v, status = 200) =>
        r.fulfill({ json: v, status, headers: { 'access-control-allow-origin': '*' } })
      const data = req.postDataJSON() || {}
      if (path === '/auth/v1/signup') return send(account)
      if (path === '/auth/v1/token')
        return send({
          user: account,
          access_token: [
            b64({ alg: 'HS256' }),
            b64({ sub: uuid(n), role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 }),
            'abcd',
          ].join('.'),
          refresh_token: 'test',
          token_type: 'bearer',
          expires_in: 3600,
        })
      if (path === '/auth/v1/user') return send(account)
      if (path === '/auth/v1/logout') return r.fulfill({ status: 204 })
      try {
        let notify
        const output = await db.transaction(async (tx) => {
          const logged = req.headers().authorization?.includes('.')
          await tx.exec(
            logged
              ? `set local role authenticated;set local test.uid='${uuid(n)}'`
              : 'set local role anon',
          )
          const query = async (sql, args = []) => (await tx.query(sql, args)).rows
          if (path === '/rest/v1/vysota_catalog') return query('select * from vysota_catalog')
          if (path === '/rest/v1/vysota_orders')
            return query('select * from vysota_orders order by id desc')
          if (path === '/rest/v1/rpc/vysota_is_admin')
            return (await query('select vysota_is_admin() as flag'))[0].flag
          if (path === '/rest/v1/rpc/vysota_place') {
            const id = (
              await query('select vysota_place($1,$2,$3) as id', [
                JSON.stringify(data.lines),
                data.nonce,
                data.legacy ? JSON.stringify(data.legacy) : null,
              ])
            )[0].id
            notify = [(await query('select * from vysota_orders where id=$1', [id]))[0], 'INSERT']
            return id
          }
          if (path === '/rest/v1/rpc/vysota_status') {
            await query('select vysota_status($1,$2)', [data.order_id, data.new_status])
            notify = [
              (await query('select * from vysota_orders where id=$1', [data.order_id]))[0],
              'UPDATE',
            ]
            return null
          }
          throw Error(path)
        })
        if (notify) change(...notify)
        return send(output)
      } catch (e) {
        errors.push(e.message)
        return send({ message: e.message, code: e.code }, 400)
      }
    })
    const page = await ctx.newPage()
    page.on('pageerror', (err) => errors.push(err.message))
    page.setDefaultTimeout(7000)
    await page.goto(base)
    await page.waitForSelector('.hero')
    await page.click('.profile')
    if (n === 1) {
      await page.evaluate(() => {
        localStorage.setItem(
          'vysota.demo.v1',
          JSON.stringify({
            profiles: [{ role: 'customer', email: '1@example.org', id: 9 }],
            orders: [
              {
                id: 37,
                date: 1755123456789,
                user: 9,
                status: 'Выдан',
                items: [{ id: 1, size: '', price: 8100, qty: 1 }],
              },
            ],
          }),
        )
      })
      await page.click('[data-do=register]')
      await page.fill('[name=name]', 'Турист')
      await page.fill('[name=email]', account.email)
      await page.fill('[name=password]', 'test-only')
      await page.fill('[name=confirmation]', 'test-only')
      await page.click('dialog .pill')
      await page.waitForSelector('dialog p:has-text("Проверьте почту")')
    }
    await page.fill('[name=email]', account.email)
    await page.fill('[name=password]', 'test-only')
    await page.click('dialog .pill')
    await page.waitForSelector('#panel')
    return page
  }
  try {
    const admin = await open(3)
    await admin.waitForSelector('[data-do=export]')
    const buyer = await open(1)
    await buyer.click('[data-do=import]')
    await buyer.waitForSelector('.order:has-text("прежний № 37")')
    await buyer.reload()
    await buyer.waitForSelector('.order')
    assert.equal(await buyer.locator('[data-do=import]').count(), 0)
    await buyer.click('a.back')
    await buyer.click('[data-do="quick:1"]')
    await buyer.click('[data-form=checkout] .pill')
    await buyer.click('[data-form=order] .pill')
    await buyer.waitForSelector('.order [data-status]:has-text("Новый")')
    const status = await buyer.locator('[data-status]').first().elementHandle()
    const second = await open(2)
    await second.waitForSelector('#panel .empty')
    await admin.selectOption('.order select', 'В сборке')
    await buyer.waitForSelector('.order [data-status]:has-text("В сборке")')
    assert.equal(await status.textContent(), 'В сборке')
    const device = await open(1)
    await device.waitForSelector('.order [data-status]:has-text("В сборке")')
    assert.equal(await device.locator('.order').count(), 2)
    assert.equal(await second.locator('.order').count(), 0)
    assert.deepEqual(errors, [])
    console.log(
      'OK: registration, import, checkout, admin, Realtime, privacy, sign-in from another browser',
    )
  } finally {
    if (errors.length) console.log(errors)
    await browser.close()
    await db.close()
  }
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
