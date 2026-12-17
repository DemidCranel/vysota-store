import { projectUrl, publishableKey } from './supabase-config.js?v=2'

const configured =
  /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(projectUrl) &&
  publishableKey.startsWith('sb_publishable_')
const eventName = 'status-changed'
let client
function getClient() {
  client ??= import('./assets/supabase.js').then(({ createClient }) =>
    createClient(projectUrl, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    }),
  )
  return client
}

// The message is only a hint. Never send order details or accept a status from Broadcast.
export async function announceStatus(topic) {
  if (!configured || !topic) return
  try {
    const supabase = await getClient()
    const channel = supabase.channel(topic)
    try {
      await channel.httpSend(eventName, {}, { timeout: 3000 })
    } finally {
      await supabase.removeChannel(channel)
    }
  } catch {
    // The saved order is still available through storage events or the server stream.
  }
}

export function watchOrders(topic, storageKey, refresh) {
  const controller = new AbortController()
  const { signal } = controller
  let fallback,
    channel,
    supabase,
    subscribed = false,
    stream
  function update() {
    clearTimeout(fallback)
    if (!signal.aborted) refresh()
  }
  function onLocalChange() {
    clearTimeout(fallback)
    if (subscribed) fallback = setTimeout(update, 1200)
    else update()
  }
  if (storageKey) {
    window.addEventListener(
      'storage',
      (e) => {
        if (e.key === storageKey) onLocalChange()
      },
      { signal },
    )
  } else {
    stream = new EventSource('/api/order-events')
    stream.onmessage = onLocalChange
  }
  window.addEventListener('online', update, { signal })
  window.addEventListener('pageshow', update, { signal })
  document.addEventListener(
    'visibilitychange',
    () => {
      if (!document.hidden) update()
    },
    { signal },
  )
  if (configured && topic) {
    getClient()
      .then((instance) => {
        if (signal.aborted) return
        supabase = instance
        channel = supabase.channel(topic)
        channel.on('broadcast', { event: eventName }, update).subscribe((state) => {
          subscribed = state === 'SUBSCRIBED'
          if (subscribed) update()
        })
      })
      .catch(() => {
        subscribed = false
      })
  }
  // Close the gap between the first orders request and the storage listener.
  if (storageKey) update()
  return () => {
    controller.abort()
    stream?.close()
    clearTimeout(fallback)
    if (channel) void supabase.removeChannel(channel).catch(() => {})
  }
}
