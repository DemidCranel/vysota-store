// Optional browser test. Run from project root with playwright-core and Chrome installed.
const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')
const url = 'https://demidcranel.github.io/vysota-store/'
const live = process.argv.includes('--live')
;(async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const p = await browser.newPage({
      viewport: { width: 360, height: 720 },
      reducedMotion: 'reduce',
    })
    p.setDefaultTimeout(9000)
    if (!live)
      await p.route(url + '**', (r) =>
        r.fulfill({
          path: 'public/' + (r.request().url().slice(url.length).split(/[?#]/)[0] || 'index.html'),
        }),
      )
    let mode = 'offline',
      gets = 0,
      visible = [],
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
      if (!r.url().includes('product'))
        return send(visible.length ? [{ product: 1, count: visible.length, average: 4 }] : [])
      gets++
      if (mode === 'once' && gets === 1)
        return route.fulfill({
          status: 502,
          body: '<html/>',
          headers: { 'access-control-allow-origin': '*' },
        })
      const before = Number(new URL(r.url()).searchParams.get('before')) || Infinity
      const items = (saved ? [saved, ...visible] : visible).filter((item) => item.id < before)
      return send({ items: items.slice(0, 10), more: items.length > 10 })
    })
    const open = async () => {
      await p.goto(url)
      await p.locator('.open[data-do="product:1"]').click()
    }
    await open()
    await p.waitForFunction(
      () => !document.querySelector('.review-message').textContent.includes('Загрузка'),
    )
    const box = p.locator('.reviews')
    assert.doesNotMatch(await box.innerText(), /Автономный режим|Обновить отзывы/)
    await p.click('.write-review')
    await p.fill('textarea', 'Черновик')
    mode = 'once'
    visible = [original]
    await p.waitForSelector('.reviews li:has-text("Тестовый текст")')
    assert.ok(gets >= 2)
    await p.waitForSelector('.review-link:has-text("1 отзыв")')
    assert.equal(await p.inputValue('textarea'), 'Черновик')
    console.log('Recovered without online event after outage and HTML response')
    await p.clock.install()
    await p.reload()
    await p.locator('.open[data-do="product:1"]').click()
    await p.waitForSelector('.reviews li')
    visible = Array.from({ length: 11 }, (_, i) => ({
      ...original,
      id: 100 - i,
      body: 'Запись ' + i,
    }))
    await p.clock.fastForward(16000)
    await p.click('.more-reviews')
    await p.waitForSelector('.reviews li:has-text("Запись 10")')
    visible.unshift({ ...original, id: 101, body: 'Добавлено другим посетителем' })
    await p.clock.fastForward(16000)
    await p.waitForSelector('.reviews li:has-text("Добавлено другим посетителем")')
    assert.equal(await box.locator('li').count(), 12)
    visible = [original]
    await p.clock.fastForward(16000)
    await p.waitForSelector('.reviews li:has-text("Тестовый текст")')
    assert.equal(await box.locator('li').count(), 1)
    await p.keyboard.press('Escape')
    await p.waitForSelector('.reviews', { state: 'detached' })
    const afterClose = gets
    await p.clock.fastForward(32000)
    assert.equal(gets, afterClose)
    console.log('Auto refresh handles additions, deletions, expanded pages and closing the product')
    mode = 'offline'
    await p.reload()
    await p.locator('.open[data-do="product:1"]').click()
    await p.waitForSelector('.reviews li:has-text("Тестовый текст")')
    assert.doesNotMatch(
      await box.innerText(),
      /Автономный режим|Обновить отзывы|Не удалось связаться/,
    )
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
