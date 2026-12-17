// Optional integration test with playwright-core and Chrome, run from the project root.
const { chromium } = require('playwright-core')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const assert = require('node:assert/strict')
const pages = 'https://demidcranel.github.io/vysota-store/'

// Use the shipped Supabase SDK with a deterministic in-process Realtime transport.
// Block the storage event in this test so a missing broadcast cannot go unnoticed.
async function simulateRealtime(context) {
  const host = 'orders-test.supabase.co'
  const listeners = new Map()
  let sends = 0
  await context.addInitScript(() => {
    window.addEventListener('storage', (e) => e.stopImmediatePropagation(), true)
  })
  await context.route('**/supabase-config.js*', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `export const projectUrl='https://${host}',publishableKey='sb_publishable_example'`,
    }),
  )
  await context.routeWebSocket('wss://' + host + '/**', (socket) => {
    socket.onMessage((message) => {
      const [join, ref, topic, event] = JSON.parse(message)
      if (event === 'phx_join') listeners.set(topic, { socket, join })
      if (event === 'phx_leave') listeners.delete(topic)
      socket.send(JSON.stringify([join, ref, topic, 'phx_reply', { status: 'ok', response: {} }]))
    })
  })
  await context.route('https://' + host + '/**', async (route) => {
    const request = route.request()
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const path = decodeURIComponent(new URL(request.url()).pathname)
    const [, topic] = path.match(/broadcast\/(orders:[a-f0-9-]+)\/events\/status-changed$/) || []
    assert.ok(topic)
    assert.deepEqual(request.postDataJSON(), {})
    const listener = listeners.get('realtime:' + topic)
    assert.ok(listener)
    sends++
    listener.socket.send(
      JSON.stringify([
        listener.join,
        null,
        'realtime:' + topic,
        'broadcast',
        { type: 'broadcast', event: 'status-changed', payload: { status: 'Отменён' } },
      ]),
    )
    await route.fulfill({ status: 202, headers })
  })
  return { listeners, count: () => sends }
}

async function run(browser, mode) {
  const cloud = mode === 'server-cloud'
  const server =
    (mode === 'server' || mode === 'server-cloud') &&
    spawn(process.execPath, ['server.js'], {
      env: { ...process.env, DB_PATH: ':memory:', PORT: 0, ADMIN_PASSWORD: 'test-password' },
    })
  const url = server ? String((await once(server.stdout, 'data'))[0]).trim() : pages
  const context = await browser.newContext()
  const adminContext = server ? await browser.newContext() : context
  const otherContext = server ? await browser.newContext() : context
  const errors = []
  try {
    if (!server) {
      await context.route(pages + '**', (r) =>
        r.fulfill({
          path: 'public/' + (r.request().url().slice(pages.length).split(/[?#]/)[0] || 'index.html'),
        }),
      )
      // This suite tests the pre-migration storage adapter and Broadcast fallback.
      await context.route('**/cloud-store.js*', (r) =>
        r.fulfill({
          contentType: 'text/javascript',
          body: "export const connect=()=>import('./demo.js?v=4')",
        }),
      )
    }
    const realtime = mode === 'sdk' && (await simulateRealtime(context))
    let joined = 0,
      accepted = 0,
      received = 0
    if (cloud) {
      for (const ctx of new Set([context, otherContext])) {
        await ctx.addInitScript(() => {
          window.addEventListener('storage', (e) => e.stopImmediatePropagation(), true)
          window.EventSource = class {
            close() {}
          }
        })
      }
      adminContext.on('response', (response) => {
        if (!response.url().includes('/realtime/v1/api/broadcast/')) return
        console.log('Broadcast HTTP', response.status())
        if (response.status() === 202) accepted++
      })
    } else if (!realtime) {
      // Offline tests must exercise the local transports without contacting Supabase.
      for (const ctx of new Set([context, adminContext, otherContext])) {
        await ctx.route('**/supabase-config.js*', (r) =>
          r.fulfill({
            contentType: 'text/javascript',
            body: "export const projectUrl='',publishableKey=''",
          }),
        )
      }
    }
    async function open(ctx) {
      const page = await ctx.newPage()
      if (cloud)
        page.on('websocket', (ws) => {
          if (!ws.url().includes('/realtime/v1/websocket')) return
          ws.on('socketerror', () => console.log('Realtime connection error'))
          ws.on('framereceived', ({ payload }) => {
            const frame = payload.toString()
            if (frame.includes('phx_reply') && frame.includes('orders:') && frame.includes('"ok"')) {
              joined++
              console.log('Channel acknowledged')
            }
            if (frame.includes('status-changed')) received++
          })
        })
      page.setDefaultTimeout(7000)
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto(url)
      await page.waitForSelector('.hero')
      return page
    }
    const buyer = await open(context)
    const admin = await open(adminContext)
    const other = await open(otherContext)
    async function setup(page, email) {
      await page.evaluate(
        async ({ email, server }) => {
          async function api(path, data) {
            if (!server) return (await import('./demo.js?v=4')).request(path, data)
            const res = await fetch('/api/' + path, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(data),
            })
            if (!res.ok) throw Error(path + ' ' + res.status)
            return res.json()
          }
          if (email) {
            await api('register', { email, name: 'Проверка', password: 'test-password' })
            await api('orders', { items: [{ id: 1, size: '', qty: 1, price: 8490 }] })
          } else
            await api('login', {
              email: 'admin@vysota.local',
              password: server ? 'test-password' : 'Summit-2026',
            })
        },
        { email, server: !!server },
      )
      await page.goto(new URL('index.html#account', url).href)
      await page.waitForSelector('.order')
    }
    await setup(buyer, 'buyer@example.org')
    await setup(other, 'other@example.org')
    await setup(admin)
    const badge = buyer.locator('[data-status]')
    const original = await badge.elementHandle()
    assert.equal(await badge.innerText(), 'Новый')
    assert.equal(await other.locator('.order').count(), 1)
    const select = admin.locator('select[data-id="1"]')
    assert.notEqual(
      await select.getAttribute('data-topic'),
      await admin.locator('select[data-id="2"]').getAttribute('data-topic'),
    )
    if (realtime) await waitFor(() => realtime.listeners.size === 2)
    if (cloud) await waitFor(() => joined >= 2)
    for (const status of ['В сборке', 'Готов к выдаче', 'Выдан']) {
      await select.selectOption(status)
      await buyer.getByText(status, { exact: true }).waitFor()
      assert.equal(await original.innerText(), status)
      assert.equal(await other.locator('[data-status]').innerText(), 'Новый')
    }
    assert.equal(await buyer.locator('.pickup').count(), 0)
    if (cloud) {
      await waitFor(() => accepted === 3 && received === 3)
      console.log('3 broadcasts received via Supabase with storage events and SSE disabled')
    }
    assert.equal(await other.locator('.pickup').count(), 1)
    await other.click('[data-do="logout"]')
    await other.waitForSelector('.hero')
    await buyer.click('a.back')
    await buyer.waitForSelector('.hero')
    if (realtime) {
      await waitFor(() => realtime.listeners.size === 0)
      assert.equal(realtime.count(), 3)
    }
    assert.deepEqual(errors, [])
    console.log(mode, 'OK: 3 status changes, same DOM, isolation, pickup, cleanup')
  } finally {
    await context.close()
    if (server) {
      await otherContext.close()
      await adminContext.close()
      server.kill()
    }
  }
}
async function waitFor(condition) {
  for (let i = 0; i < 200 && !condition(); i++)
    await new Promise((resolve) => setTimeout(resolve, 50))
  assert.ok(condition())
}
;(async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    for (const mode of process.argv.includes('--cloud')
      ? ['server-cloud']
      : ['server', 'pages', 'sdk'])
      await run(browser, mode)
  } finally {
    await browser.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
