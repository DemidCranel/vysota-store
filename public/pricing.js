// Старый каталог хранит точные цены, без отдельного процента скидки.
export function withPricing(product, stored) {
  const price = stored.price
  const original = stored.oldPrice ?? product.oldPrice
  const oldPrice = original > price ? original : 0
  const discount =
    stored.discount ??
    (oldPrice ? Math.min(99, Math.max(1, Math.round((100 * (oldPrice - price)) / oldPrice))) : 0)
  return { ...product, ...stored, price, oldPrice, discount }
}

export function salePrice(current, base, discount) {
  if (
    !Number.isInteger(base) ||
    base < 1 ||
    base > 999999 ||
    !Number.isInteger(discount) ||
    discount < 0 ||
    discount > 99
  )
    return null
  // Сохранение остатка не должно менять старую акционную цену из-за округления.
  if (base === (current.oldPrice || current.price) && discount === current.discount) return current.price
  const price = Math.round((base * (100 - discount)) / 100)
  return price < 1 || (discount > 0 && price === base) ? null : price
}

export function goodsUpdate(current, { price: base, stock, discount = 0 }) {
  const price = salePrice(current, base, discount)
  if (price === null || !Number.isInteger(stock) || stock < 0 || stock > 9999) return null
  return { price, oldPrice: discount ? base : 0, discount, stock }
}
