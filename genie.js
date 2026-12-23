import { planner } from './planner.js'
import { safe } from './commerce.js'
const reply = (kind, text, order) => ({ kind, text, order })
const ask = (text) => reply('clarify', text)
const refuse = (text) => reply('refuse', text)
// Relax the dish name only. All profile and request restrictions survive.
async function offerAlternative({ state, call, p, f, filters, qty, old }) {
  const requested = f.query || f.cuisine || 'your request'
  const reason =
    'No open kitchen in ' +
    p.city +
    ' matches ' +
    requested +
    ' with those limits. '
  if (old)
    return refuse(
      reason + 'Your cart is unchanged. What should I look for instead?',
    )
  const { query, cuisine, ...limits } = filters
  const ingredient = requested.match(
    /\b(chicken|paneer|egg|mutton|fish|prawn|crab|mushroom|tofu)\b/i,
  )?.[0]
  const dessert = /dessert|sweet|jamun|custard|rasmalai|brownie|chikki/i.test(
    requested,
  )
  const { restaurants } = await call('search_restaurants', {
    ...limits,
    query: ingredient,
  })
  const choices = restaurants
    .flatMap((r) =>
      r.matches.map((d) => ({ ...d, kitchen: r.name, cuisine: r.cuisine })),
    )
    .filter(
      (d) =>
        safe(d, p) &&
        eligible(d, f) &&
        !(d.price * qty > f.max_price) &&
        (!ingredient ||
          d.name.toLowerCase().includes(ingredient.toLowerCase())),
    )
  // Prefer a match within the default budget, then a comparable course and a full meal.
  const score = (d) =>
    Number(qty * d.price <= p.budget) * 20 +
    Number((d.cuisine === 'Desserts') === dessert) * 10 +
    Number(
      /biryani|meal|lunch|dinner|thali/i.test(requested) &&
        /combo|bowl|thali/i.test(d.name),
    ) *
      2 +
    d.rating
  choices.sort(
    (a, b) =>
      score(b) - score(a) || a.price - b.price || a.eta_minutes - b.eta_minutes,
  )
  const d = choices[0]
  if (!d) {
    if (f.max_price != null && !ingredient) {
      const { max_price, ...withoutPrice } = limits
      const available = (await call('search_restaurants', withoutPrice))
        .restaurants
      const min = Math.min(...available.map((r) => r.min_price)) * qty
      if (Number.isFinite(min) && min > f.max_price)
        return refuse(
          reason +
            'The lowest eligible total for any dish is ₹' +
            min +
            ', above your ₹' +
            f.max_price +
            ' limit. I left the cart empty. Would you like to change the budget?',
        )
    }
    return refuse(
      reason + 'I left the cart empty. Would you like to try another dish?',
    )
  }
  const total = d.price * qty
  state.suggestion = {
    args: {
      dish_id: d.id,
      quantity: qty,
      mode: 'add',
      require_empty: true,
      max_total: f.max_price,
    },
    expires: Date.now() + 300000,
    restaurant_id: d.restaurant_id,
    price: d.price,
    constraints: limits,
    filters: { ...f, query: undefined, cuisine: undefined },
  }
  const label =
    dessert && d.cuisine !== 'Desserts'
      ? 'a savoury alternative'
      : 'an alternative'
  const warning =
    total > p.budget
      ? 'That exceeds your ₹' + p.budget + ' default budget. '
      : ''
  const approvals = total > 2000 ? 'Ordering would require two approvals. ' : ''
  const question = 'Would you like to preview ' + label + ' instead?'
  return {
    ...refuse(
      reason +
        qty +
        ' × ' +
        d.name +
        ' from ' +
        d.kitchen +
        ' would cost ₹' +
        total +
        ' and take ' +
        d.eta_minutes +
        ' min. ' +
        warning +
        approvals +
        question,
    ),
    alternative: {
      dish_id: d.id,
      quantity: qty,
      total,
      restaurant_id: d.restaurant_id,
      eta_minutes: d.eta_minutes,
    },
  }
}
function constraints(s) {
  const f = {}
  const price =
    s
      .replace(/\d+\s*min(?:ute)?s?/g, '')
      .match(
        /(?:under|below|within|budget(?: of)?|up to|max|less than|₹)\s*₹?\s*(\d+)/,
      )?.[1] ?? s.match(/(\d+)\s*(?:rupees|rs|ke andar)/)?.[1]
  const eta = s.match(/(\d+)\s*min/)?.[1]
  if (price) f.max_price = +price
  if (eta) f.max_eta = +eta
  if (/mild|less spicy|not spicy|kam teekha/.test(s)) f.max_spice = 2
  else if (/spicy|teekha|tikha/.test(s)) f.min_spice = 4
  if (/\bjain\b/.test(s)) f.diet = 'jain'
  else if (/\bveg(etarian)?\b/.test(s) && !/non[- ]?veg/.test(s)) f.diet = 'veg'
  const excluded = []
  for (const [key, term] of Object.entries({
    peanut: 'peanuts?',
    tree_nut: 'tree[ _-]?nuts?',
    soy: 'soy',
    gluten: 'gluten',
    dairy: 'dairy|milk',
    egg: 'eggs?',
    shellfish: 'shellfish',
  })) {
    if (
      new RegExp(
        '(?:without|no|avoid|allergic to|exclude|bina) (?:any )?(?:' +
          term +
          ')\\b|(?:' +
          term +
          ')[ -](?:free|allergy)',
      ).test(s)
    )
      excluded.push(key)
  }
  if (/\b(no nuts|nut[- ]free|allergic to nuts)\b/.test(s))
    excluded.push('peanut', 'tree_nut')
  if (excluded.length) f.exclude_allergens = excluded
  return f
}

export async function respond(input, state, call, p, usage, request) {
  const s = input
    .toLowerCase()
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/(?:rs\.?|inr)\s*(?=\d)/g, '₹')
    .replace(
      /(no|without|avoid|allergic to) (peanuts?|dairy|gluten|soy|eggs?|tree nuts?|shellfish)(?:,| and| or) /g,
      '$1 $2, $1 ',
    )
    .replace(/[.!?]+$/, '')
    .trim()
  async function preview() {
    const a = await call('preview_order'),
      c = a.cart
    state.id = a.confirmation_id
    return reply(
      'preview',
      c.items.map((d) => d.quantity + ' × ' + d.name).join(', ') +
        ' from ' +
        c.restaurant_name +
        ' · ₹' +
        c.total +
        ' · ' +
        c.eta_minutes +
        ' min to ' +
        c.address +
        ', ' +
        c.city +
        '. ' +
        (c.over_budget ? 'Above your ₹' + c.budget + ' budget. ' : '') +
        (c.total > 2000
          ? 'This exceeds ₹2,000 and needs two approvals. '
          : '') +
        'Place this order? Reply yes to confirm.',
    )
  }
  const suggestion = state.suggestion
  delete state.suggestion
  if (
    /^(yes|yes please|yes confirm|haan|ha|confirm|place it|yes, place it)$/.test(
      s,
    )
  ) {
    if (suggestion && !state.id) {
      if (Date.now() >= suggestion.expires)
        return ask(
          'That suggestion expired. What would you like me to search for again?',
        )
      const { dishes } = await call('get_menu', {
        restaurant_id: suggestion.restaurant_id,
        ...suggestion.constraints,
      })
      if (
        !dishes.some(
          (d) =>
            d.id === suggestion.args.dish_id && d.price === suggestion.price,
        )
      )
        return refuse(
          'That alternative changed or is no longer available. Please request a new search.',
        )
      await call('add_to_cart', suggestion.args)
      state.filters = suggestion.filters
      return preview()
    }
    if (!state.id) return ask('What would you like me to preview first?')
    const confirmation_id = state.id
    delete state.id
    const a = await call('place_order', { confirmation_id })
    if (a.requires_second_confirmation) {
      state.id = a.confirmation_id
      return reply(
        'reconfirm',
        '₹' +
          a.cart.total +
          ' exceeds ₹2,000. Please confirm again. Place this order?',
      )
    }
    state.filters = {}
    return reply(
      'placed',
      'Order placed at ' +
        a.order.restaurant_name +
        ' for ₹' +
        a.order.total +
        '. I’ll keep you updated here.',
      a.order,
    )
  }
  delete state.id
  if (/^(no|no thanks|stop|never mind|nahi)$/.test(s))
    return reply('paused', 'I’ve left your cart as it is. Nothing was ordered.')

  // Destructive operations only respond to explicit commands, never to model output.
  if (/^cancel (?:my |the |latest )?order$/.test(s)) {
    const { order } = await call('track_order')
    await call('cancel_order', { order_id: order.order_id })
    return reply('cancelled', 'Your latest order was cancelled.')
  }
  const { cart } = await call('view_cart'),
    old = cart.items[0]
  if (/^(clear cart|remove it|empty cart)$/.test(s)) {
    for (const d of cart.items)
      await call('add_to_cart', { dish_id: d.id, quantity: 0, mode: 'set' })
    state.filters = {}
    return reply('cleared', 'Your cart is empty.')
  }
  const pending = state.pendingQuantity
  delete state.pendingQuantity
  // A price-only answer belongs to the pending edit, never to a new search.
  const revised =
    pending && s.match(/^(?:budget |up to |under )?₹?(\d+)(?: rupees)?$/)
  if (revised && (cart.items.length !== 1 || pending.id !== old.id))
    return ask('Your cart has changed. Which dish should I update?')
  const agent = planner(
    {
      profile: {
        diet: p.diet,
        allergens: p.allergens,
        budget: p.budget,
        city: p.city,
      },
      cart: cart.items.map(({ name, quantity, price, spice_level }) => ({
        name,
        quantity,
        price,
        spice_level,
      })),
      priorLimits: state.filters,
      pending,
      history: state.history ?? [],
      request: input,
    },
    usage,
    request,
  )
  const { name, args } = revised
    ? { name: 'set_quantity', args: { quantity: pending.quantity } }
    : await agent.plan()
  if (name === 'clarify') return ask(args.question)
  if (name === 'refuse')
    return refuse(
      'I can’t fulfil that request safely. Would you like another option?',
    )
  if (name === 'preview_order')
    return old ? preview() : ask('Your cart is empty. What sounds good?')
  const hard = constraints(s)
  if (name === 'track_order' || name === 'reorder') {
    let order
    try {
      order = (await call('track_order')).order
    } catch (e) {
      if (e.message === 'Order not found')
        return ask('There are no past orders. What would you like to try?')
      throw e
    }
    if (name === 'track_order')
      return reply(
        'tracking',
        'Your latest order is ' +
          order.status.toLowerCase().replaceAll('_', ' ') +
          '.',
        order,
      )
    if (order.status === 'CANCELLED' || order.items.length !== 1 || old)
      return ask('Which dish would you like to order?')
    const d = order.items[0]
    if (!eligible(d, hard) || d.price * d.quantity > hard.max_price)
      return refuse('Your usual conflicts with this request.')
    await call('add_to_cart', {
      dish_id: d.id,
      quantity: d.quantity,
      mode: 'replace',
      max_total: hard.max_price,
    })
    state.filters = hard
    return preview()
  }
  if (name === 'set_quantity') {
    if (cart.items.length !== 1)
      return ask('Which dish should I change the quantity of?')
    const quantity = args.quantity
    const max_price = revised
      ? Number(revised[1])
      : (hard.max_price ??
        state.filters?.max_price ??
        args.max_total ??
        undefined)
    if (!eligible(old, hard))
      return refuse('The current item conflicts with those preferences.')
    if (old.price * quantity > max_price) {
      state.pendingQuantity = { id: old.id, quantity }
      return ask('That exceeds your requested limit. What budget should I use?')
    }
    await call('add_to_cart', {
      dish_id: old.id,
      mode: 'set',
      quantity,
      max_total: max_price,
    })
    state.filters = { ...state.filters, ...hard, max_price }
    return preview()
  }
  const swap = args.mode === 'swap',
    add = args.mode === 'add'
  if (swap && cart.items.length !== 1)
    return ask('Which dish would you like to replace?')
  if (old && !swap && !add && !/^(order|replace)\b/.test(s))
    return ask('Would you like to replace your current cart or add to it?')
  const prior = swap || add ? (state.filters ?? {}) : {}
  const qty = args.quantity ?? (swap ? old.quantity : 1)
  const f = {
    query: args.query ?? undefined,
    cuisine: args.cuisine ?? undefined,
    diet: hard.diet ?? prior.diet ?? args.diet ?? undefined,
    exclude_allergens: [
      ...new Set([
        ...(hard.exclude_allergens ?? []),
        ...(prior.exclude_allergens ?? []),
        ...args.exclude_allergens,
      ]),
    ],
    max_price: hard.max_price ?? prior.max_price ?? args.max_total ?? undefined,
    max_eta: hard.max_eta ?? prior.max_eta ?? args.max_eta ?? undefined,
    min_spice: hard.min_spice ?? (args.spice === 'spicy' ? 4 : undefined),
    max_spice: hard.max_spice ?? (args.spice === 'mild' ? 2 : undefined),
  }
  if (swap && (args.spice === 'milder' || /less spicy|milder/.test(s))) {
    if (!old.spice_level)
      return refuse('This dish is already at the lowest spice level.')
    f.max_spice = Math.min(old.spice_level - 1, f.max_spice ?? 5)
    delete f.min_spice
  }
  const filters = { ...f }
  const existing = add ? cart.total : 0
  if (f.max_price !== undefined) {
    if (existing >= f.max_price)
      return ask('Your cart already reaches that limit. What should I remove?')
    filters.max_price = Math.floor((f.max_price - existing) / qty)
  }
  const { restaurants } = await call('search_restaurants', filters)
  const options = restaurants
    .flatMap((r) => r.matches.map((d) => ({ ...d, restaurant: r.name })))
    .filter(
      (d) =>
        (!swap || old.id !== d.id) &&
        (!add || !old || d.restaurant_id === old.restaurant_id) &&
        safe(d, p) &&
        eligible(d, f) &&
        (!prior.diet || safe(d, { diet: prior.diet, allergens: [] })),
    )
    .sort((a, b) => b.rating - a.rating || a.price - b.price)
  if (!options.length) {
    return offerAlternative({ state, call, p, f, filters, qty, old })
  }

  const affordable = options.filter((d) => existing + qty * d.price <= p.budget)
  const pool = affordable.length ? affordable : options
  let candidates = pool
  if (swap && !f.query) {
    const { restaurant } = await call('get_menu', {
      restaurant_id: old.restaurant_id,
    })
    const cuisine = new Map(restaurants.map((r) => [r.id, r.cuisine]))
    const sameKitchen = pool.filter(
      (d) => d.restaurant_id === old.restaurant_id,
    )
    const sameCuisine = pool.filter(
      (d) => cuisine.get(d.restaurant_id) === restaurant.cuisine,
    )
    const sameCourse = pool.filter(
      (d) =>
        (cuisine.get(d.restaurant_id) === 'Desserts') ===
        (restaurant.cuisine === 'Desserts'),
    )
    candidates = [sameKitchen, sameCuisine, sameCourse].find(
      (group) => group.length,
    )
    if (!candidates)
      return refuse(
        'No similar dish matches those limits. Would you like to try another cuisine?',
      )
  }
  candidates = candidates.slice(0, 10)
  const choice = await agent.select(
    candidates.map(
      ({ id, name, restaurant, price, spice_level, rating, eta_minutes }) => ({
        id,
        name,
        restaurant,
        price,
        spice_level,
        rating,
        eta_minutes,
      }),
    ),
  )
  if (choice.name === 'refuse')
    return refuse(
      'No matching dish was found. Would you like a different choice?',
    )
  const d = candidates.find((d) => d.id === choice.args.dish_id)
  if (!d || existing + qty * d.price > f.max_price)
    throw Error('Dish outside the approved search constraints.')
  const live = (await call('view_cart')).cart
  if (JSON.stringify(live) !== JSON.stringify(cart))
    return ask('Your cart changed during the search. What should I do next?')
  await call('add_to_cart', {
    dish_id: d.id,
    quantity: qty,
    mode: add ? 'add' : 'replace',
    max_total: f.max_price,
  })
  state.filters = f
  return preview()
}
function eligible(d, f) {
  return (
    safe(d, {
      diet: f.diet ?? 'nonveg',
      allergens: f.exclude_allergens ?? [],
    }) &&
    !(
      d.eta_minutes > f.max_eta ||
      d.spice_level < f.min_spice ||
      d.spice_level > f.max_spice
    )
  )
}
