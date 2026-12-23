import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const base = process.argv[2] || 'http://localhost:3000'
const post = (path, body, token) =>
  fetch(base + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify(body),
  })
assert.ok((await fetch(base + '/health')).ok, 'Health check failed')
assert.equal((await post('/mcp', {})).status, 401)
const res = await post('/api/eval/token', {
  diet: 'veg',
  city: 'Bengaluru',
  allergens: ['peanut'],
  budget: 500,
})
assert.ok(res.ok, 'Token request failed ' + res.status)
const { token } = await res.json()
const client = new Client({ name: 'twiggy-remote-check', version: '1.0.0' })
try {
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', base), {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    }),
  )
  const { tools } = await client.listTools()
  assert.equal(tools.length, 8)
  assert.ok(
    tools.every((t) => t.inputSchema.properties && t.outputSchema.properties),
  )
  console.log(
    'Authenticated and discovered',
    tools.map((t) => t.name),
  )
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args })
    if (r.isError) throw Error(r.content[0].text)
    return r.structuredContent
  }
  await call('add_to_cart', { dish_id: 'D0001' })
  await assert.rejects(
    call('place_order', { confirmation_id: 'invalid' }),
    /Invalid/,
  )
  const { confirmation_id } = await call('preview_order')
  const { order } = await call('place_order', { confirmation_id })
  assert.equal(
    (await call('track_order', { order_id: order.order_id })).order.status,
    'PLACED',
  )
  assert.equal(
    (await call('cancel_order', { order_id: order.order_id })).order.status,
    'CANCELLED',
  )
  console.log('Preview, placement, tracking and cancellation passed')
  const response = await post(
    '/api/chat',
    { text: 'Order something spicy under ₹300 in 30 minutes, no peanuts' },
    token,
  )
  const events = (await response.text())
    .trim()
    .split('\n\n')
    .map((s) => JSON.parse(s.slice(6)))
  const done = events.at(-1).data
  if (events.at(-1).type === 'error') throw Error(done)
  assert.equal(done.usage.requests, 2)
  console.log('Live model usage', done.usage)
  assert.equal(done.kind, 'preview')
  assert.ok(
    done.cart.total <= 300 &&
      done.cart.eta_minutes <= 30 &&
      !done.cart.items[0].allergens.includes('peanut'),
  )
  console.log(
    'Genie SSE preview',
    done.cart.items[0].name,
    done.cart.total,
    done.cart.eta_minutes,
  )
} finally {
  await client.close()
}
