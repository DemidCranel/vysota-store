const activeStatuses = new Set(['Новый', 'В сборке', 'Готов к выдаче'])
export const activeOrders = (orders) => orders.filter((order) => activeStatuses.has(order.status))

export const pickupPoint = 'Москва, ул. Лесная, 12'
const dateTime = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

function cell(value) {
  if (typeof value === 'number') return String(value)
  let text = String(value ?? '').replace(/[\r\n\t]+/g, ' ')
  // Не позволяем таблице интерпретировать введённый пользователем текст как формулу.
  if (/^\s*[=+@\-]/u.test(text)) text = "'" + text
  return '"' + text.replaceAll('"', '""') + '"'
}

export function orderCsv(orders, products) {
  const hasImports = activeOrders(orders).some(order => order.legacy_id)
  const categories = new Map(products.map((p) => [p.id, p.category]))
  const rows = [
    [
      'Номер заказа',
      'Дата и время заказа (МСК)',
      'Статус',
      'ID покупателя',
      'Получатель',
      'Электронная почта',
      'Позиция',
      'ID товара',
      'Артикул SKU',
      'Категория',
      'Товар',
      'Размер',
      'Количество, шт.',
      'Цена за единицу, ₽',
      'Сумма позиции, ₽',
      'Итого по заказу, ₽',
      'Валюта',
      'Способ получения',
      'Адрес выдачи',
      'Способ оплаты',
      'Цена без скидки, ₽',
      'Скидка, %',
      'Скидка по позиции, ₽',
      ...(hasImports ? ['Прежний номер заказа из браузера'] : []),
    ],
  ]
  for (const order of activeOrders(orders)) {
    order.items.forEach((item, index) => {
      const sku = 'VYS-' + String(item.id).padStart(4, '0') + (item.size ? '-' + item.size : '')
      // Сумма заказа заполняется один раз, чтобы её можно было суммировать по столбцу.
      rows.push([
        order.id,
        dateTime.format(order.date).replace(',', ''),
        order.status,
        order.user,
        order.name,
        order.email,
        index + 1,
        item.id,
        sku,
        categories.get(item.id),
        item.name,
        item.size,
        item.qty,
        item.price,
        item.qty * item.price,
        index === 0 ? order.total : '',
        'RUB',
        'Самовывоз',
        pickupPoint,
        'При получении',
        item.basePrice,
        item.discount,
        item.basePrice == null ? '' : (item.basePrice - item.price) * item.qty,
        ...(hasImports ? [order.legacy_id || ''] : []),
      ])
    })
  }
  return '\uFEFF' + rows.map((row) => row.map(cell).join(';')).join('\r\n') + '\r\n'
}

export function downloadOrders(orders, products) {
  const file = new Blob([orderCsv(orders, products)], { type: 'text/csv;charset=utf-8' })
  const link = document.createElement('a')
  const stamp = dateTime.format(Date.now()).replace(/, /, '_').replaceAll(':', '-')
  link.download = 'vysota-orders_' + stamp + '_MSK.csv'
  link.href = URL.createObjectURL(file)
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}
