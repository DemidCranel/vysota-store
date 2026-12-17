const hosted = location.hostname.endsWith('.github.io')
const root = hosted ? 'https://vysota-reviews-dc.mythic-cloud-8385.chatgpt.site' : '/api'
const tokenKey = (id) => 'vysota.review.' + id
const star =
  '<svg viewBox="0 0 24 24" class="star" aria-hidden="true"><path d="M12 2 15 8.4 22 9.35 16.9 14.3 18.2 21.5 12 18 5.8 21.5 7.1 14.3 2 9.35 9 8.4Z"/></svg>'
const plural = new Intl.PluralRules('ru')
const dateFormat = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
})
const cacheKey = (id) => 'vysota.reviews.cache.' + id
const pendingKey = (id) => 'vysota.reviews.pending.' + id
function read(key) {
  try {
    return JSON.parse(localStorage.getItem(key))
  } catch {
    return null
  }
}
function store(key, value) {
  try {
    if (value == null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}
function cached(key) {
  const data = read(key)
  return data && Date.now() - data.time < 86400000 ? data.value : null
}
function remember(key, value) {
  store(key, { time: Date.now(), value })
}
function ratings(rows) {
  return new Map(
    (Array.isArray(rows) ? rows : [])
      .filter(
        (row) => Number.isInteger(row?.count) && row.count > 0 && Number.isFinite(row.average),
      )
      .map((row) => [row.product, row]),
  )
}
const summaryKey = cacheKey('ratings')
let summaries = ratings(cached(summaryKey))
let revision = 0

class Unavailable extends Error {}
async function attempt(path, data) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), data ? 10000 : 4500)
  const options = {
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'strict-origin',
    signal: controller.signal,
  }
  if (data)
    Object.assign(options, {
      method: 'POST',
      body: JSON.stringify(data),
      headers: { 'Content-Type': hosted ? 'text/plain' : 'application/json' },
    })
  try {
    const response = await fetch(root + path, options)
    const result = await response.json()
    if (response.status >= 500 || response.status === 408) throw new Unavailable()
    if (!response.ok) throw Error(result.error || 'Не удалось обработать отзыв')
    const valid =
      path === '/remove'
        ? result?.removed === true
        : data
          ? Number.isSafeInteger(result?.id)
          : path === '/reviews'
            ? Array.isArray(result)
            : Array.isArray(result?.items)
    if (!valid) throw new Unavailable()
    return result
  } catch (e) {
    if (
      e instanceof SyntaxError ||
      e instanceof TypeError ||
      e.name === 'AbortError' ||
      e instanceof Unavailable
    )
      throw new Unavailable('Связь прервалась. Повторите попытку.')
    throw e
  } finally {
    clearTimeout(timeout)
  }
}
async function request(path, data) {
  try {
    return await attempt(path, data)
  } catch (e) {
    if (!(e instanceof Unavailable) || path === '/remove' || !navigator.onLine) throw e
    await new Promise((resolve) => setTimeout(resolve, 500))
    return attempt(path, data)
  }
}

// Each retry uses the same random deletion key. The server returns the original row
// when the first write succeeded but its response was lost.
const sending = new Set()
const reconnected = new Set()
function finishSending(id) {
  sending.delete(id)
  // The connection can come back while the previous attempt is still timing out.
  if (reconnected.delete(id)) queueMicrotask(() => sync(id))
}
async function publish(data) {
  const saved = await request('/reviews', data)
  try {
    localStorage.setItem(tokenKey(saved.id), data.token)
  } catch {}
  const key = cacheKey(data.product)
  const items = cached(key)?.items || []
  remember(key, { items: [saved, ...items.filter((item) => item.id !== saved.id)].slice(0, 10) })
  return saved
}
async function sync(id) {
  const key = pendingKey(id)
  const data = read(key)
  if (!data || data.error || sending.has(id)) return
  sending.add(id)
  let success = false
  try {
    await publish(data)
    if (read(key)?.token === data.token) store(key, null)
    success = true
  } catch (e) {
    if (!(e instanceof Unavailable) && read(key)?.token === data.token)
      store(key, { ...data, error: e.message })
  } finally {
    finishSending(id)
  }
  document
    .querySelector('.reviews')
    ?.dispatchEvent(new CustomEvent('sync-review', { detail: { id, success } }))
  if (success) refreshRatings()
}
function resume() {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('vysota.reviews.pending.')) sync(Number(key.split('.').pop()))
  }
}
function wake() {
  if (document.hidden) return
  resume()
  document.querySelector('dialog[open] .reviews')?.dispatchEvent(new Event('reload-reviews'))
  refreshRatings()
}
window.addEventListener('online', () => {
  for (const id of sending) reconnected.add(id)
  wake()
})
window.addEventListener('focus', wake)
document.addEventListener('visibilitychange', wake)
window.addEventListener('storage', (event) => {
  if (event.key?.startsWith('vysota.reviews.pending.'))
    document
      .querySelector('dialog[open] .reviews')
      ?.dispatchEvent(new CustomEvent('pending-change', { detail: event.key }))
})
setInterval(() => {
  if (document.hidden) return
  resume()
  refreshRatings()
}, 60000)
resume()
function label(id) {
  const info = summaries.get(id)
  if (!info) return ''
  const word = { one: 'отзыв', few: 'отзыва', many: 'отзывов' }[plural.select(info.count)]
  const score = info.average.toLocaleString('ru-RU', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })
  return star + score + ' · ' + info.count + ' ' + word
}
export function badge(id) {
  return `<span class="rating-badge" data-rating="${id}">${label(id)}</span>`
}
export async function refreshRatings() {
  const current = ++revision
  try {
    const rows = await request('/reviews')
    if (current !== revision) return
    remember(summaryKey, rows)
    summaries = ratings(rows)
    document.querySelectorAll('[data-rating]').forEach((el) => {
      el.innerHTML = label(+el.dataset.rating) || (el.tagName === 'BUTTON' ? star + 'Отзывы' : '')
    })
  } catch {
    // Каталог и корзина доступны даже при временном сбое сервиса отзывов.
  }
}
export function reviewLink(id) {
  return `<button type="button" class="review-link" data-rating="${id}">${label(id) || star + 'Отзывы'}</button>`
}

function entry(item, remove) {
  const li = document.createElement('li')
  li.dataset.id = String(item.id)
  li.innerHTML = `<div class="row"><strong></strong><time></time></div>
  <div class="static-stars" role="img"></div><p></p>`
  li.querySelector('strong').textContent = item.author
  li.querySelector('time').textContent = dateFormat.format(item.created)
  const stars = li.querySelector('.static-stars')
  stars.setAttribute('aria-label', item.rating + ' из 5')
  stars.innerHTML = [1, 2, 3, 4, 5]
    .map((n) => (n <= item.rating ? star : '<span>' + star + '</span>'))
    .join('')
  li.querySelector('p').textContent = item.body
  if (localStorage.getItem(tokenKey(item.id))) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'remove-review'
    button.textContent = 'Удалить отзыв'
    button.onclick = () => remove(item.id, button)
    li.append(button)
  }
  return li
}

export function mountReviews(dialog, id) {
  const box = document.createElement('section')
  box.className = 'reviews'
  box.innerHTML = `<div class="row">
    <h3>Отзывы</h3>
    <button type="button" class="text-link write-review" aria-expanded="false">Оставить отзыв</button>
  </div>
  <form class="review-form" method="dialog" hidden>
    <fieldset class="review-stars"><legend>Ваша оценка</legend>
    ${[1, 2, 3, 4, 5].map((n) => `<label><input type="radio" name="rating" value="${n}" required aria-label="${n} из 5">${star}</label>`).join('')}
    </fieldset>
    <label>Имя <small>· необязательно</small><input name="author" maxlength="40" placeholder="Гость" autocomplete="off"></label>
    <label>Отзыв<textarea name="body" rows="4" required maxlength="1500" placeholder="Что понравилось? Что стоит учесть при выборе?"></textarea></label>
    <small>${hosted ? 'Отзыв увидят другие посетители. ' : ''}Не указывайте контактные данные.</small>
    <div role="alert" class="error"></div>
    <button class="pill" type="submit">Отправить отзыв</button>
  </form>
  <div class="pending-review" role="status" hidden>
    <strong>Ожидает отправки</strong><p></p><small></small>
    <div class="row"><button type="button">Отменить отправку</button></div>
  </div>
  <div class="review-message" role="status"></div>
  <ul></ul>
  <button type="button" class="more-reviews" hidden>Показать ещё</button>`
  dialog.append(box)
  const write = box.querySelector('.write-review')
  const form = box.querySelector('form')
  const list = box.querySelector('ul')
  const more = box.querySelector('.more-reviews')
  const message = box.querySelector('.review-message')
  const alert = form.querySelector('.error')
  const pending = box.querySelector('.pending-review')
  const cancel = pending.querySelector('button')
  function showPending() {
    const data = read(pendingKey(id))
    pending.hidden = !data
    write.hidden = !!data
    if (!data) return
    pending.querySelector('strong').textContent = data.error
      ? 'Отзыв не отправлен'
      : 'Ожидает отправки'
    pending.querySelector('p').textContent = data.body
    pending.querySelector('small').textContent =
      data.error ||
      'Сохранено в этом браузере. Отправим, когда связь восстановится и магазин будет открыт.'
    cancel.disabled = sending.has(id)
    cancel.textContent = data.error ? 'Изменить отзыв' : 'Отменить отправку'
  }
  cancel.onclick = () => {
    if (sending.has(id)) return
    const data = read(pendingKey(id))
    store(pendingKey(id), null)
    showPending()
    if (data) {
      form.elements.body.value = data.body
      form.elements.author.value = data.author
      form.elements.rating.value = String(data.rating)
      toggle(true)
    }
  }
  box.addEventListener('sync-review', (e) => {
    if (e.detail.id !== id) return
    showPending()
    if (e.detail.success) load('Спасибо за отзыв!')
  })
  box.addEventListener('reload-reviews', () => load())
  box.addEventListener('pending-change', (event) => {
    if (event.detail === pendingKey(id)) {
      showPending()
      if (pending.hidden) load()
    }
  })
  let timer,
    loading = false,
    loadNumber = 0,
    pages = 1
  dialog.addEventListener(
    'close',
    () => {
      if (!active()) clearTimeout(timer)
    },
    {
      once: true,
    },
  )
  showPending()
  function scroll() {
    box.scrollIntoView({
      block: 'start',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    })
  }
  function toggle(open) {
    write.setAttribute('aria-expanded', String(open))
    write.textContent = open ? 'Отмена' : 'Оставить отзыв'
    form.hidden = !open
    if (open) {
      alert.textContent = ''
      form.querySelector('input').focus({ preventScroll: true })
      scroll()
    }
  }
  write.onclick = () => toggle(form.hidden)
  form.oninput = () => {
    alert.textContent = ''
  }
  dialog.querySelector('.review-link').onclick = () => {
    if (!list.children.length && pending.hidden) toggle(true)
    else scroll()
  }
  // Reviews are immutable. Reuse their nodes so background checks leave focus
  // and text selection alone, even when another visitor posts a new review.
  function render(items) {
    const existing = new Map(Array.from(list.children, (li) => [li.dataset.id, li]))
    const ids = new Set(items.map((item) => String(item.id)))
    for (const [key, li] of existing) if (!ids.has(key)) li.remove()
    items.forEach((item, index) => {
      const key = String(item.id)
      const li = existing.get(key)
      if (
        li &&
        !!li.querySelector('.remove-review') !== !!localStorage.getItem(tokenKey(item.id))
      ) {
        li.replaceWith(entry(item, remove))
      } else if (!li) list.insertBefore(entry(item, remove), list.children[index] || null)
    })
  }
  const active = () => box.isConnected && dialog.open
  more.onclick = () => {
    pages++
    load('', true)
  }
  async function load(notice = '', expand = false) {
    if (!active() || (!notice && !expand && (loading || document.hidden))) return
    clearTimeout(timer)
    loading = true
    const seq = ++loadNumber
    const current = () => seq === loadNumber && active()
    let delay = 15000
    if (notice) message.textContent = notice
    if (expand) more.disabled = true
    try {
      const path = '/reviews?product=' + id
      const first = await request(path)
      if (!current()) return
      const items = [...first.items]
      let last = first
      let loaded = 1
      while (loaded < pages && last.more && last.items.length) {
        last = await request(path + '&before=' + items.at(-1).id)
        if (!current()) return
        items.push(...last.items)
        loaded++
      }
      pages = loaded
      const changed =
        items.length !== list.children.length ||
        items.some((item, i) => String(item.id) !== list.children[i].dataset.id)
      remember(cacheKey(id), first)
      render(items)
      const count = summaries.get(id)?.count || 0
      if (changed || (last.more ? count <= items.length : count !== items.length)) refreshRatings()
      if (!pending.hidden) sync(id)
      message.textContent =
        notice ||
        (list.children.length || !pending.hidden
          ? ''
          : 'Пока нет отзывов. Поделитесь первым впечатлением.')
      more.hidden = !last.more
    } catch (e) {
      if (!current()) return
      delay = 4000
      if (expand) more.hidden = true
      if (!notice)
        message.textContent =
          e instanceof Unavailable
            ? list.children.length || !pending.hidden
              ? ''
              : 'Поделитесь впечатлениями о товаре.'
            : e.message
    } finally {
      if (current()) {
        loading = false
        more.disabled = false
        timer = setTimeout(() => load(), delay)
      }
    }
  }
  async function remove(reviewId, button) {
    if (!confirm('Удалить ваш отзыв?')) return
    button.disabled = true
    try {
      await request('/remove', { id: reviewId, token: localStorage.getItem(tokenKey(reviewId)) })
      localStorage.removeItem(tokenKey(reviewId))
      store(cacheKey(id), null)
      button.closest('li').remove()
      refreshRatings()
      await load('Отзыв удалён.')
    } catch (e) {
      button.disabled = false
      message.textContent = e.message
    }
    scroll()
  }
  form.onsubmit = async (event) => {
    event.preventDefault()
    event.stopPropagation()
    const data = Object.fromEntries(new FormData(form))
    if (!data.body.trim()) {
      alert.textContent = 'Напишите текст отзыва'
      return
    }
    const submit = form.querySelector('[type=submit]')
    submit.disabled = write.disabled = true
    alert.textContent = ''
    const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('')
    const payload = {
      product: id,
      author: data.author.trim(),
      body: data.body.trim(),
      rating: Number(data.rating),
      token,
    }
    const key = pendingKey(id)
    if (read(key) || sending.has(id)) {
      alert.textContent = 'Для этого товара уже есть отзыв в очереди.'
      submit.disabled = write.disabled = false
      return
    }
    sending.add(id)
    const queued = store(key, payload)
    let confirmed = false
    submit.textContent = 'Отправляем…'
    try {
      const saved = await publish(payload)
      confirmed = true
      if (queued) store(key, null)
      let notice = 'Спасибо за отзыв!'
      if (!localStorage.getItem(tokenKey(saved.id)))
        notice += ' Не удалось сохранить ключ удаления.'
      refreshRatings()
      form.reset()
      toggle(false)
      if (box.isConnected) {
        await load(notice)
        scroll()
      }
    } catch (e) {
      if (e instanceof Unavailable && queued) {
        form.reset()
        toggle(false)
        scroll()
      } else {
        if (queued) store(key, null)
        alert.textContent = e.message
      }
    } finally {
      finishSending(id)
      submit.textContent = 'Отправить отзыв'
      showPending()
      submit.disabled = write.disabled = false
      if (!box.isConnected)
        document
          .querySelector('.reviews')
          ?.dispatchEvent(new CustomEvent('sync-review', { detail: { id, success: confirmed } }))
    }
  }
  const saved = cached(cacheKey(id))
  if (saved?.items.length) render(saved.items)
  else message.textContent = 'Загрузка отзывов…'
  load()
}
