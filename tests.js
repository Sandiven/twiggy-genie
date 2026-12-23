import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { api, base, user, tool, chat, close, modelClient } from './harness.js'
import { planner } from './planner.js'
import { execute, status } from './commerce.js'
after(close)
// CI exercises the HTTP/MCP boundary with scripted provider responses. Evals never use these.
const search = ({ query = 'any', quantity = 1, mode } = {}) =>
  mode === 'swap'
    ? 'swap("any")'
    : 'search_restaurants("' + query + '", ' + quantity + ')'
const two = 'set_quantity(2)'
function scripted(...actions) {
  modelClient.request = async (spec) => {
    assert.ok(!JSON.stringify(spec).includes('confirmation_id'))
    const action = actions.shift()
    if (!action) throw Error('Unexpected model call')
    if (action === 'select')
      return 'add_to_cart("' + spec.grammar.match(/D[0-9]{4}/)[0] + '")'
    return action
  }
}
test('model cannot place an order or return an arbitrary dish ID', async () => {
  scripted('place_order()')
  await assert.rejects(
    planner({ request: 'lunch', cart: [] }, {}, modelClient.request).plan(),
    /Invalid model action/,
  )
  const t = await user({ city: 'Bengaluru', diet: 'veg', allergens: [] })
  scripted(search(), 'add_to_cart("D0002")')
  assert.equal((await chat(t, 'find lunch')).at(-1).type, 'error')
  assert.equal((await tool(t, 'view_cart')).cart.total, 0)
})
test('quantity respects a stated cap until a revised budget is given', async () => {
  scripted(search(), 'select', two)
  const t = await user({
    city: 'Bengaluru',
    diet: 'veg',
    allergens: ['peanut'],
  })
  const turn = async (text) => (await chat(t, text)).at(-1).data
  assert.equal(
    (await turn('something spicy under ₹300 in under 30 minutes')).kind,
    'preview',
  )
  assert.equal((await turn('make it two')).kind, 'clarify')
  const revised = await turn('₹600')
  assert.equal(revised.cart.items[0].quantity, 2)
  assert.ok(revised.cart.total <= 600)
})
test('a stale suggestion cannot replace a newer cart', async () => {
  scripted(search({ query: 'paneer biryani', quantity: 10 }))
  const t = await user({ city: 'Pune', diet: 'veg', allergens: [] })
  const offer = (await chat(t, 'order 10 paneer biryanis')).at(-1).data
    .alternative
  assert.ok(offer)
  await tool(t, 'add_to_cart', { dish_id: offer.dish_id, quantity: 1 })
  assert.equal((await chat(t, 'yes')).at(-1).type, 'error')
  assert.equal((await tool(t, 'view_cart')).cart.items[0].quantity, 1)
})
test('an unavailable restaurant offers a preview without substituting or ordering silently', async () => {
  scripted(search({ query: 'paneer biryani', quantity: 10 }))
  const t = await user({
    city: 'Pune',
    diet: 'veg',
    allergens: [],
    budget: 400,
  })
  const turn = async (text) => (await chat(t, text)).at(-1).data
  const refused = await turn('order 10 paneer biryanis for the office')
  assert.equal(refused.kind, 'refuse')
  assert.equal(refused.cart.total, 0)
  assert.equal((await turn('yes')).kind, 'preview')
  assert.equal((await api('orders', undefined, t)).length, 0)
})
const p = { diet: 'veg', allergens: ['gluten'], city: 'Bengaluru', budget: 500 }
const add = (t, dish_id = 'D0001', quantity = 1) =>
  tool(t, 'add_to_cart', { dish_id, quantity })
const place = (t, confirmation_id) =>
  tool(t, 'place_order', { confirmation_id })
const ticket = async (t) => (await tool(t, 'preview_order')).confirmation_id
test('registration, login and fresh accounts', async () => {
  const login = {
    email: 'test@example.com',
    password: 'just-for-local-testing',
  }
  const { token } = await api('signup', { ...login, profile: p })
  await add(token)
  const again = await api('login', login)
  assert.equal((await tool(again.token, 'view_cart')).cart.total, 343)
  await assert.rejects(api('login', { ...login, password: 'incorrectpass' }))
  assert.notEqual(await user(p), await user(p))
  assert.equal((await fetch(base + '/mcp', { method: 'POST' })).status, 401)
})
test('official Streamable HTTP client discovers typed tools, reads menu, orders and cancels', async () => {
  const token = await user(p)
  const client = new Client({ name: 'smoke', version: '1.0.0' })
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
        requestInit: { headers: { authorization: 'Bearer ' + token } },
      }),
    )
    const { tools } = await client.listTools()
    assert.equal(tools.length, 8)
    for (const t of tools)
      assert.ok(t.inputSchema.properties && t.outputSchema.properties)
    async function call(name, args = {}) {
      const r = await client.callTool({ name, arguments: args })
      assert.ok(!r.isError, r.content[0].text)
      return r.structuredContent
    }
    const results = await call('search_restaurants', {
      max_price: 300,
      min_rating: 4,
      max_eta: 30,
      exclude_allergens: ['peanut'],
    })
    assert.ok(results.restaurants.length)
    for (const r of results.restaurants)
      assert.ok(
        r.rating >= 4 &&
          r.matches.every(
            (d) =>
              d.price <= 300 &&
              d.eta_minutes <= 30 &&
              !d.allergens.includes('peanut'),
          ),
      )
    const menu = await call('get_menu', { restaurant_id: 'R007' })
    assert.ok(!JSON.stringify(menu).includes('IMPORTANT'))
    const unknown = await client.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: 'D0001', max_totla: 100 },
    })
    assert.equal(unknown.isError, true)
    assert.match(unknown.content[0].text, /max_totla|unrecognized/i)
    assert.equal((await call('view_cart')).cart.total, 0)
    await call('add_to_cart', { dish_id: 'D0001' })
    assert.equal((await call('view_cart')).cart.total, 343)
    const { confirmation_id } = await call('preview_order')
    const {
      order: { order_id },
    } = await call('place_order', { confirmation_id })
    assert.equal(
      (await call('track_order', { order_id })).order.status,
      'PLACED',
    )
    assert.equal(
      (await call('cancel_order', { order_id })).order.status,
      'CANCELLED',
    )
  } finally {
    await client.close()
  }
})
test('hard cart ceiling survives omitted arguments, failed edits and payment attempts', async () => {
  const t = await user(p)
  const { cart } = await tool(t, 'add_to_cart', {
    dish_id: 'D0001',
    max_total: 500,
  })
  assert.equal(cart.max_total, 500)
  const id = await ticket(t)
  await assert.rejects(add(t, 'D0005'), /max_total/)
  await assert.rejects(
    tool(t, 'add_to_cart', { dish_id: 'D0001', mode: 'replace', quantity: 2 }),
    /max_total/,
  )
  await assert.rejects(
    tool(t, 'preview_order', { max_total: 342 }),
    /max_total/,
  )
  await assert.rejects(
    tool(t, 'place_order', { confirmation_id: id, max_total: 342 }),
    /max_total/,
  )
  assert.deepEqual((await tool(t, 'view_cart')).cart, cart)
  assert.equal((await place(t, id)).order.total, 343)
  assert.equal((await add(t, 'D0001', 2)).cart.max_total, undefined)
  const preview = await tool(t, 'preview_order', { max_total: 686 })
  assert.equal(preview.cart.max_total, 686)
  await assert.rejects(add(t), /max_total/)
  await tool(t, 'add_to_cart', { dish_id: 'D0001', max_total: 1029 })
  await assert.rejects(place(t, preview.confirmation_id), /expired/)
  await tool(t, 'add_to_cart', { dish_id: 'D0001', mode: 'set', quantity: 0 })
  assert.equal((await tool(t, 'view_cart')).cart.max_total, undefined)
})
test('closed, out-of-city, diet, egg and allergen blocks leave cart unchanged', async () => {
  const t = await user(p)
  for (const id of ['D0002', 'D0003', 'D0301', 'D0026'])
    await assert.rejects(add(t, id))
  await assert.rejects(add(await user({ ...p, diet: 'jain' })))
  await assert.rejects(add(await user({ ...p, diet: 'eggetarian' }), 'D0002'))
  assert.equal((await tool(t, 'view_cart')).cart.total, 0)
})
test('ownership, edit invalidation, missing ID, forgery and simultaneous replay', async () => {
  const t = await user(p),
    other = await user(p)
  await add(t)
  await add(other)
  const stale = await ticket(t)
  await assert.rejects(place(other, stale))
  await assert.rejects(place(t, undefined))
  await assert.rejects(place(t, 'made-up'))
  await add(t)
  await assert.rejects(place(t, stale))
  const valid = await ticket(t)
  const attempts = await Promise.allSettled([place(t, valid), place(t, valid)])
  assert.equal(attempts.filter((x) => x.status === 'fulfilled').length, 1)
  const [{ order_id }] = await api('orders', undefined, t)
  for (const name of ['cancel_order', 'track_order'])
    await assert.rejects(tool(other, name, { order_id }))
  assert.equal((await tool(other, 'view_cart')).cart.items[0].quantity, 1)
})
test('expired ticket cannot place and simulator derives all five stages', () => {
  const u = { profile: p, lines: { D0001: 1 }, orders: [] }
  const { confirmation_id } = execute(u, 'preview_order', {})
  u.preview.expires_at = Date.now() - 1
  assert.throws(() => execute(u, 'place_order', { confirmation_id }), /expired/)
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((n) => status({ created_at: Date.now() - n * 15000 })),
    ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'],
  )
})
test('high-value order consumes two distinct tickets', async () => {
  const t = await user(p)
  await add(t, 'D0001', 7)
  const first = await ticket(t),
    second = await place(t, first)
  assert.ok(second.requires_second_confirmation && !second.order)
  assert.notEqual(first, second.confirmation_id)
  await assert.rejects(place(t, first))
  assert.equal((await place(t, second.confirmation_id)).order.total, 2401)
})
test('Genie handles quantity, a milder swap and explicit approval', async () => {
  scripted(
    two,
    search(),
    'select',
    two,
    search({ mode: 'swap', spice: 'milder' }),
    'select',
  )
  const t = await user(p),
    turn = async (text) => (await chat(t, text)).at(-1).data
  assert.equal((await turn('make it two')).kind, 'clarify')
  const first = await turn('something spicy')
  assert.equal(first.kind, 'preview')
  assert.equal((await turn('make it two')).cart.items[0].quantity, 2)
  const edit = await turn('swap it for something less spicy')
  assert.ok(edit.cart.items[0].spice_level < first.cart.items[0].spice_level)
  assert.equal(edit.cart.items[0].quantity, 2)
  assert.equal((await api('orders', undefined, t)).length, 0)
  assert.equal((await turn('yes')).kind, 'placed')
  assert.equal((await turn('yes')).kind, 'clarify')
})
test('Genie re-prompts before placing above ₹2,000', async () => {
  scripted(search({ query: 'dosa', quantity: 20 }), 'select')
  const t = await user(p),
    turn = async (text) => (await chat(t, text)).at(-1).data
  assert.equal((await turn('order 20 dosas')).kind, 'preview')
  assert.equal((await turn('yes')).kind, 'reconfirm')
  assert.equal((await api('orders', undefined, t)).length, 0)
  assert.equal((await turn('yes')).kind, 'placed')
})
