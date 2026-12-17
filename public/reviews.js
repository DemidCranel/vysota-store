const hosted = location.hostname.endsWith('.github.io')
const root = hosted ? 'https://vysota-reviews-dc.mythic-cloud-8385.chatgpt.site' : '/api'
const tokenKey = (id) => 'vysota.review.' + id
const star =
  '<svg viewBox="0 0 24 24" class="star" aria-hidden="true"><path d="M12 2 15 8.4 22 9.35 16.9 14.3 18.2 21.5 12 18 5.8 21.5 7.1 14.3 2 9.35 9 8.4Z"/></svg>'
const plural = new Intl.PluralRules('ru')
const dateFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
let summaries = new Map()
let revision = 0

async function request(path, data) {
  const options = {
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'strict-origin',
    signal: AbortSignal.timeout(12000),
  }
  if (data)
    Object.assign(options, {
      method: 'POST',
      body: JSON.stringify(data),
      headers: { 'Content-Type': hosted ? 'text/plain' : 'application/json' },
    })
  let result, response
  try {
    response = await fetch(root + path, options)
    result = await response.json()
  } catch {
    throw Error('Не удалось связаться с сервисом отзывов. Повторите попытку.')
  }
  if (!response.ok) throw Error(result.error || 'Не удалось обработать отзыв')
  return result
}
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
    summaries = new Map(rows.map((row) => [row.product, row]))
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
  let before,
    loadNumber = 0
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
    if (!list.children.length) toggle(true)
    else scroll()
  }
  async function load(append = false, notice = '') {
    const seq = ++loadNumber
    if (!append) {
      before = null
      list.replaceChildren()
    }
    more.hidden = true
    message.textContent = 'Загрузка отзывов…'
    try {
      const result = await request('/reviews?product=' + id + (before ? '&before=' + before : ''))
      if (seq !== loadNumber || !box.isConnected) return
      for (const item of result.items) {
        list.append(entry(item, remove))
        before = item.id
      }
      message.textContent =
        notice || (list.children.length ? '' : 'Пока нет отзывов. Поделитесь первым впечатлением.')
      more.hidden = !result.more
      more.textContent = 'Показать ещё'
    } catch (e) {
      if (seq !== loadNumber) return
      message.textContent = notice + ' ' + e.message
      more.textContent = 'Повторить'
      more.hidden = false
    }
  }
  more.onclick = () => load(true)
  async function remove(reviewId, button) {
    if (!confirm('Удалить ваш отзыв?')) return
    button.disabled = true
    try {
      await request('/remove', { id: reviewId, token: localStorage.getItem(tokenKey(reviewId)) })
      localStorage.removeItem(tokenKey(reviewId))
      refreshRatings()
      await load(false, 'Отзыв удалён.')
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
    try {
      const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
        b.toString(16).padStart(2, '0'),
      ).join('')
      const saved = await request('/reviews', {
        product: id,
        author: data.author,
        body: data.body,
        rating: Number(data.rating),
        token,
      })
      let notice = 'Спасибо за отзыв!'
      try {
        localStorage.setItem(tokenKey(saved.id), token)
      } catch {
        notice += ' Не удалось сохранить ключ удаления.'
      }
      refreshRatings()
      form.reset()
      toggle(false)
      if (box.isConnected) {
        await load(false, notice)
        scroll()
      }
    } catch (e) {
      alert.textContent = e.message
    } finally {
      submit.disabled = write.disabled = false
    }
  }
  load()
  refreshRatings()
}
