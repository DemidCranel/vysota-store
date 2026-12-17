// Optional browser test. Run from project root with playwright-core and Chrome installed.
const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')
const url = 'https://demidcranel.github.io/vysota-store/'
const live = process.argv.includes('--live')
;(async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const p = await browser.newPage({ viewport: { width: 360, height: 720 }, reducedMotion: 'reduce' })
    p.setDefaultTimeout(9000)
    if (!live)
      await p.route(url + '**', (r) =>
        r.fulfill({
          path: 'public/' + (r.request().url().slice(url.length).split(/[?#]/)[0] || 'index.html'),
        }),
      )
    let mode = 'once',
      gets = 0,
      saved,
      postCount = 0
    const original = {
      product: 1,
      id: 12041,
      body: 'Тестовый текст',
      author: 'Тест',
      created: Date.now(),
      rating: 4,
    }

    await p.route('**.chatgpt.site/**', async (route) => {
      const r = route.request()
      const send = (data) =>
        route.fulfill({
          json: data,
          headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' },
        })
      if (mode === 'offline') return route.abort()
      if (r.method() === 'POST') {
        const data = r.postDataJSON()
        if (saved) assert.equal(saved.token, data.token)
        saved = { ...data, id: 12044, created: Date.now() }
        postCount++
        if (postCount === 1) return route.abort()
        return send(saved)
      }
      if (!r.url().includes('product')) return send([])
      gets++
      if (mode === 'once' && gets === 1)
        return route.fulfill({
          status: 502,
          body: '<html/>',
          headers: { 'access-control-allow-origin': '*' },
        })
      return send({ items: saved ? [saved, original] : [original], more: false })
    })
    const open = async () => {
      await p.goto(url)
      await p.locator('.open[data-do="product:1"]').click()
    }
    await open()
    await p.waitForSelector('.reviews li:has-text("Тестовый текст")')
    assert.ok(gets >= 2)
    console.log('Recovered automatically after first response was HTML')
    mode = 'offline'
    await p.reload()
    await p.locator('.open[data-do="product:1"]').click()
    await p.waitForSelector('.reviews li:has-text("Тестовый текст")')
    await p.waitForSelector('.more-reviews:visible')
    assert.ok(!(await p.locator('.reviews').innerText()).includes('Не удалось связаться'))
    await p.click('.write-review')
    await p.locator('.review-stars input[value="4"]').check()
    await p.fill('textarea', 'Отправка после восстановления связи')
    await p.click('.review-form .pill')
    await p.waitForSelector('.pending-review:visible')
    await p.reload()
    await p.locator('.open[data-do="product:1"]').click()
    await p.waitForSelector('.pending-review:visible')
    console.log('Cached list and pending review survive reload')

    mode = 'online'
    await p.evaluate(() => window.dispatchEvent(new Event('online')))
    await p.waitForSelector('.reviews li:has-text("Отправка после восстановления связи")')
    await p.waitForSelector('.remove-review')
    assert.equal(await p.locator('.pending-review:visible').count(), 0)
    assert.equal(postCount, 2)
    console.log('Automatic sync, retry with same key and removal available')
  } finally {
    await browser.close()
  }
})().catch((e) => {
  console.log(e.message)
  process.exitCode = 1
})
