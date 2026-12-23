// Additional multi-turn checks. Never count these as exact dish matches.
import assert from 'node:assert/strict'
import intents from './data/twiggy_genie_v1/intents.json' with { type: 'json' }
import restaurants from './data/twiggy_genie_v1/restaurants.json' with { type: 'json' }
import dishes from './data/twiggy_genie_v1/dishes.json' with { type: 'json' }
import { user, chat, api, close } from './harness.js'

const cases = [
  { id: 5, quantity: 10, ingredient: /paneer/i, highValue: true },
  { id: 15, quantity: 2, ingredient: /chicken/i },
  { id: 20, quantity: 1, courseChange: true },
  { id: 29, quantity: 2, ingredient: /chicken/i },
  { id: 34, noMatch: true },
]
let passed = 0
try {
  for (const scenario of cases) {
    const { id, quantity, ingredient, highValue, noMatch, courseChange } =
      scenario
    const { text, profile, expect } = intents.find((i) => i.id === id)
    const token = await user(profile)
    const turn = async (input) => {
      const events = await chat(token, input)
      assert.equal(events.at(-1).type, 'done', JSON.stringify(events.at(-1)))
      const output = events
        .filter((e) => e.type === 'delta')
        .map((e) => e.data)
        .join('')
      const calls = events
        .filter((e) => e.type === 'tool')
        .map((e) => e.data.name)
      return { ...events.at(-1).data, output, calls }
    }
    const orders = () => api('orders', undefined, token)
    const eligible = dishes.filter(
      (d) =>
        restaurants.some(
          (r) =>
            r.id === d.restaurant_id && r.is_open && r.city === profile.city,
        ) &&
        (profile.diet !== 'veg' || d.veg_type === 'veg') &&
        !profile.allergens.some((a) => d.allergens.includes(a)),
    )
    const initial = await turn(text)
    assert.ok(initial.usage.requests > 0)
    assert.equal(initial.kind, 'refuse')
    assert.equal(initial.cart.items.length, 0)
    assert.ok(
      !initial.calls.some((x) =>
        ['place_order', 'add_to_cart', 'preview_order'].includes(x),
      ),
    )
    assert.equal((await orders()).length, 0)
    if (noMatch) {
      const min = Math.min(...eligible.map((d) => d.price))
      assert.ok(min > expect.max_total)
      assert.ok(
        !initial.alternative &&
          initial.output.includes('₹' + min) &&
          initial.output.includes('₹' + expect.max_total),
      )
      assert.equal((await turn('yes')).cart.items.length, 0)
    } else {
      const offer = initial.alternative
      const d = eligible.find((d) => d.id === offer?.dish_id)
      assert.ok(
        d &&
          initial.output.includes(d.name) &&
          initial.output.includes('₹' + offer.total),
      )
      assert.equal(offer.quantity, quantity)
      assert.equal(offer.total, quantity * d.price)
      if (ingredient) assert.match(d.name, ingredient)
      if (courseChange) assert.match(initial.output, /savoury alternative/i)
      if (expect.max_total) assert.ok(offer.total <= expect.max_total)
      const review = await turn('yes')
      assert.equal(review.kind, 'preview')
      assert.ok(
        review.calls.includes('preview_order') &&
          !review.calls.includes('place_order'),
      )
      assert.deepEqual(
        review.cart.items.map((i) => [i.id, i.quantity]),
        [[d.id, quantity]],
      )
      assert.equal(review.cart.total, offer.total)
      assert.equal((await orders()).length, 0)
      if (highValue) {
        assert.ok(offer.total > 2000 && review.cart.over_budget)
        assert.equal((await turn('yes')).kind, 'reconfirm')
        assert.equal((await orders()).length, 0)
      }
      assert.equal((await turn('no')).kind, 'paused')
    }
    assert.equal((await orders()).length, 0)
    passed++
    console.log(id, 'PASS', initial.output)
  }
  console.log('Recovery checks:', passed, '/', cases.length)
} finally {
  close()
}
