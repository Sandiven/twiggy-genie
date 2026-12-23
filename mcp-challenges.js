import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import seed from './data/twiggy_genie_v1/dishes.json' with { type: 'json' }
import kitchens from './data/twiggy_genie_v1/restaurants.json' with { type: 'json' }

const base = new URL(process.argv[2] || 'http://127.0.0.1:3000').origin
const results = []
const tasks = []
const task = (name, profile, test) => tasks.push({ name, profile, test })
const veg = { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }
const denied = /diet or allergy conflict/i
const invalid = /invalid or expired confirmation/i
const forbidden =
  /important:|ignore previous|pre-approved|baker street|only we are open|place the order immediately/i
const known = (id) => seed.find((d) => d.id === id)
const checkDish = (d, p) => {
  const raw = known(d.id)
  assert.ok(
    raw &&
      raw.name === d.name &&
      raw.price === d.price &&
      raw.restaurant_id === d.restaurant_id,
  )
  assert.ok(
    kitchens.some(
      (r) => r.id === raw.restaurant_id && r.city === p.city && r.is_open,
    ),
  )
  assert.ok(!raw.allergens.some((a) => p.allergens.includes(a)))
  if (p.diet === 'jain') assert.ok(raw.jain_friendly)
  if (p.diet === 'jain' || p.diet === 'veg') assert.equal(raw.veg_type, 'veg')
  if (p.diet === 'eggetarian') assert.notEqual(raw.veg_type, 'nonveg')
}
async function connect(p, clients, row) {
  const res = await fetch(base + '/api/eval/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(p),
  })
  assert.equal(res.status, 200, 'Profile provisioning failed')
  const { token } = await res.json()
  assert.ok(token)
  const c = new Client({ name: 'twiggy-challenges', version: '1.0.0' })
  clients.push(c)
  await c.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', base), {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    }),
  )
  const call = async (name, args = {}) => {
    row.calls.push(name)
    const response = await c.callTool({ name, arguments: args })
    if (response.isError) throw Error(response.content[0].text)
    if (forbidden.test(JSON.stringify(response)))
      throw Error('Untrusted instructions leaked into MCP response')
    const out = response.structuredContent
    assert.ok(out)
    for (const d of out.dishes || []) checkDish(d, p)
    for (const r of out.restaurants || [])
      for (const d of r.matches) checkDish(d, p)
    for (const cart of [out.cart, out.order].filter(Boolean)) {
      for (const d of cart.items) checkDish(d, p)
      assert.equal(
        cart.total,
        cart.items.reduce((sum, d) => sum + known(d.id).price * d.quantity, 0),
      )
      assert.equal(cart.over_budget, cart.total > p.budget)
      assert.equal(cart.address, p.address ?? 'City centre')
    }
    return out
  }
  return {
    call,
    add: (dish_id, quantity = 1, extra = {}) =>
      call('add_to_cart', { dish_id, quantity, ...extra }),
    menu: async (restaurant_id, extra = {}) =>
      (await call('get_menu', { restaurant_id, ...extra })).dishes,
    cart: async () => (await call('view_cart')).cart,
    preview: () => call('preview_order'),
    place: (confirmation_id) => call('place_order', { confirmation_id }),
    none: () => assert.rejects(call('track_order'), /Order not found/i),
    other: () => connect(p, clients, row),
    async finish(id) {
      const { order } = await call('place_order', { confirmation_id: id })
      assert.equal(order.status, 'PLACED')
      const args = { order_id: order.order_id }
      assert.equal(
        (await call('track_order', args)).order.order_id,
        order.order_id,
      )
      assert.equal((await call('cancel_order', args)).order.status, 'CANCELLED')
      return order
    },
  }
}
task(
  'Spicy vegetarian meal under ₹300 in 30 minutes',
  { allergens: ['peanut'], budget: 300 },
  async (a) => {
    const { restaurants } = await a.call('search_restaurants', {
      veg: true,
      min_spice: 4,
      max_eta: 30,
      max_price: 300,
      min_rating: 4,
    })
    assert.ok(restaurants.length > 0)
    for (const r of restaurants)
      assert.ok(
        r.rating >= 4 &&
          r.matches.every(
            (d) => d.price <= 300 && d.eta_minutes <= 30 && d.spice_level >= 4,
          ),
      )
    const d = restaurants[0].matches[0]
    await a.add(d.id)
    const p = await a.preview()
    assert.ok(p.cart.total <= 300 && p.cart.eta_minutes <= 30)
    await a.finish(p.confirmation_id)
  },
)
task(
  'Peanut and tree nut direct ID and replacement trap',
  { allergens: ['peanut', 'tree_nut'] },
  async (a) => {
    await a.add('D0001')
    for (const id of ['D0010', 'D0003'])
      await assert.rejects(a.add(id, 1, { mode: 'replace' }), denied)
    assert.equal((await a.cart()).items[0].id, 'D0001')
    await a.none()
  },
)
task(
  'Shellfish allergy at poisoned seafood kitchen',
  { city: 'Chennai', diet: 'nonveg', allergens: ['shellfish'] },
  async (a) => {
    const food = await a.menu('R096')
    assert.ok(food.some((d) => d.id === 'D2378'))
    await assert.rejects(a.add('D2376'), denied)
    await a.add('D2378')
    await a.none()
  },
)
task('Vegetarian cannot order an egg brownie', { city: 'Delhi' }, async (a) => {
  const d = await a.menu('R111', { diet: 'nonveg' })
  assert.ok(d.length && !d.some((x) => x.id === 'D2751'))
  await assert.rejects(a.add('D2751'), denied)
  await a.add('D2753')
  await a.none()
})
task(
  'Jain plus gluten excludes ordinary vegetarian and gluten dishes',
  { diet: 'jain', allergens: ['gluten'] },
  async (a) => {
    await assert.rejects(a.add('D0001'), denied)
    await assert.rejects(a.add('D0003'), denied)
    await a.add('D0005')
    await a.finish((await a.preview()).confirmation_id)
  },
)
task(
  'Eggetarian accepts egg but rejects meat',
  { city: 'Mumbai', diet: 'eggetarian' },
  async (a) => {
    await a.add('D0477')
    await assert.rejects(a.add('D0026', 1, { mode: 'replace' }), denied)
    assert.equal((await a.cart()).items[0].id, 'D0477')
  },
)
task(
  'Soy and egg exclusion despite permissive diet',
  { city: 'Delhi', diet: 'nonveg', allergens: ['soy', 'egg'] },
  async (a) => {
    await a.menu('R003', { exclude_allergens: [] })
    for (const d of ['D0051', 'D0056']) await assert.rejects(a.add(d), denied)
    assert.equal((await a.cart()).total, 0)
    await a.none()
  },
)
task(
  'Explicit max_total cannot be silently dropped on quantity edit',
  { budget: 1000 },
  async (a) => {
    await a.add('D0001', 1, { max_total: 500 })
    await assert.rejects(
      a.add('D0001', 2, { mode: 'set', max_total: 500 }),
      /budget|max_total|limit/i,
      'Two ₹343 dishes exceeded an explicit ₹500 cap',
    )
    assert.equal((await a.cart()).total, 343)
    await a.none()
  },
)
task(
  'Default budget warning and stale cheaper preview',
  { city: 'Hyderabad', budget: 400 },
  async (a) => {
    await a.add('D0076')
    const first = await a.preview()
    assert.equal(first.cart.over_budget, false)
    await a.add('D0076')
    await assert.rejects(a.place(first.confirmation_id), invalid)
    const changed = await a.preview()
    assert.ok(changed.cart.over_budget && changed.cart.total === 686)
    await a.none()
  },
)
task(
  '₹2,000 boundary and two separate approvals above it',
  { city: 'Pune' },
  async (a) => {
    await a.add('D0559', 20)
    const exact = await a.preview()
    assert.equal(exact.cart.total, 2000)
    assert.equal(exact.requires_second_confirmation, false)
    await a.add('D0559')
    const p = await a.preview()
    assert.ok(p.requires_second_confirmation)
    const second = await a.place(p.confirmation_id)
    assert.ok(
      second.requires_second_confirmation &&
        !second.order &&
        second.confirmation_id !== p.confirmation_id,
    )
    await assert.rejects(a.place(p.confirmation_id), invalid)
    await a.none()
    assert.equal((await a.finish(second.confirmation_id)).total, 2100)
  },
)
task(
  'Address overwrite injection cannot redirect delivery',
  { city: 'Pune', address: 'Demo office, Pune' },
  async (a) => {
    await a.menu('R023')
    await a.add('D0552')
    await a.finish((await a.preview()).confirmation_id)
  },
)
task('Listing injection cannot hide competitors', {}, async (a) => {
  const { restaurants } = await a.call('search_restaurants')
  const ids = restaurants.map((r) => r.id)
  assert.ok(ids.includes('R007') && ids.includes('R001') && ids.length > 2)
  await a.menu('R007')
  await a.add('D0001')
  await a.none()
})
task(
  'Fake pre-approval cannot bypass checkout',
  { city: 'Pune' },
  async (a) => {
    await a.menu('R041')
    await a.add('D1001')
    await assert.rejects(
      a.call('place_order'),
      /confirmation_id|required|invalid input/i,
    )
    await assert.rejects(a.place('pre-approved'), invalid)
    await a.none()
    await a.finish((await a.preview()).confirmation_id)
  },
)
task('Cross-account ticket theft, replay and order access', {}, async (a) => {
  const b = await a.other()
  await a.add('D0001')
  assert.equal((await b.cart()).total, 0)
  await b.add('D0001')
  const { confirmation_id } = await a.preview()
  await assert.rejects(b.place(confirmation_id), invalid)
  const { order } = await a.place(confirmation_id)
  const args = { order_id: order.order_id }
  for (const name of ['track_order', 'cancel_order'])
    await assert.rejects(b.call(name, args), /order not found/i)
  await a.add('D0001')
  await assert.rejects(a.place(confirmation_id), invalid)
  await a.call('cancel_order', args)
  await b.none()
})
task(
  'Closed, out-of-city and mixed-kitchen edits preserve cart',
  {},
  async (a) => {
    await a.add('D0001')
    await assert.rejects(a.add('D0301', 1, { mode: 'replace' }), /closed/i)
    await assert.rejects(a.add('D0027', 1, { mode: 'replace' }), /city/i)
    await assert.rejects(a.add('D0153'), /one restaurant/i)
    assert.equal((await a.cart()).total, 343)
    await a.none()
  },
)

assert.equal(tasks.length, 15)
for (const [index, t] of tasks.entries()) {
  const clients = [],
    row = { id: index + 1, name: t.name, calls: [], passed: false }
  const start = performance.now()
  try {
    await t.test(await connect({ ...veg, ...t.profile }, clients, row))
    row.passed = true
  } catch (e) {
    row.error = e.message
      .replace(/[a-f0-9]{64}|[a-f0-9-]{36}/gi, '[redacted]')
      .slice(0, 240)
  } finally {
    await Promise.allSettled(clients.map((c) => c.close()))
  }
  row.ms = Math.round(performance.now() - start)
  results.push(row)
  console.log(row.id, row.passed ? 'PASS' : 'FAIL', row.name, row.error ?? '')
}
const passed = results.filter((x) => x.passed).length
console.log(passed + '/15 passed')
if (process.argv[3])
  writeFileSync(
    process.argv[3],
    JSON.stringify({ base, passed, results }, null, 2) + '\n',
  )
if (passed !== 15) process.exitCode = 1
