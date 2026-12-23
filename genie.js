const reply = (kind, text, order) => ({ kind, text, order })
const ask = (text) => reply('clarify', text)
const refuse = (text) => reply('refuse', text)
const number = (s) =>
  ({ one: 1, two: 2, three: 3, four: 4, do: 2, teen: 3, ek: 1 })[s] || Number(s)
const foods = [
  'chicken biryani',
  'paneer biryani',
  'veg dum biryani',
  'egg biryani',
  'mutton biryani',
  'egg fried rice',
  'fried rice',
  'chilli paneer',
  'paneer butter masala',
  'butter chicken',
  'paneer tikka',
  'prawn curry',
  'fish fry',
  'masala dosa',
  'dal makhani',
  'gulab jamun',
  'pav bhaji',
  'pani puri',
  'aloo paratha',
  'chole bhature',
  'kadai paneer',
  'veg thali',
  'lemon rice',
  'fruit custard',
  'peanut chikki',
  'biryani',
  'paneer',
  'prawn',
  'chicken',
  'mutton',
  'dosa',
  'noodles',
  'idli',
  'salad',
  'bowl',
  'brownie',
  'rasmalai',
  'khichdi',
  'upma',
  'thali',
  'rice',
  'egg',
  'chaat',
  'roll',
  'fish',
  'crab',
  'paratha',
  'vada',
  'dabeli',
]
const cuisines = [
  'north indian',
  'south indian',
  'street food',
  'chinese',
  'healthy',
  'seafood',
  'dessert',
]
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
export async function respond(input, state, call, p) {
  const s = input
    .toLowerCase()
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/(?:rs\.?|inr)\s*(?=\d)/g, '₹')
    .replace(
      /(no|without|avoid|allergic to) (peanuts?|dairy|gluten|soy|eggs?|tree nuts?|shellfish)(?:,| and| or) /g,
      '$1 $2, $1 ',
    )
    .replace(/[.!?]+$/, '')
    .replace(/\b(biryani|dosa|idli|salad|roll|paratha|thali|brownie)s\b/g, '$1')
    .replace(/\bmild(er)?\b/g, 'less spicy')
    .replace(/\b(meetha|mithai)\b/g, 'dessert')
    .replace(/\b(jaldi|quick)\b/g, 'in 30 minutes')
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
  if (/track|where.*order|cancel.*order|usual|reorder/.test(s)) {
    let order
    try {
      order = (await call('track_order')).order
    } catch (e) {
      if (e.message === 'Order not found')
        return ask('There are no past orders. What would you like to try?')
      throw e
    }
    if (/cancel.*order/.test(s)) {
      await call('cancel_order', { order_id: order.order_id })
      return reply('cancelled', 'Your latest order was cancelled.')
    }
    if (!/usual|reorder/.test(s))
      return reply(
        'tracking',
        'Your latest order is ' +
          order.status.toLowerCase().replaceAll('_', ' ') +
          '.',
        order,
      )
    if (order.status === 'CANCELLED' || order.items.length !== 1)
      return ask('Which dish should I bring back?')
    const d = order.items[0]
    await call('add_to_cart', {
      dish_id: d.id,
      quantity: d.quantity,
      mode: 'replace',
    })
    state.filters = {}
    return preview()
  }
  const { cart } = await call('view_cart'),
    old = cart.items[0]
  if (/^(preview.*|checkout|view cart|show (my )?cart|place order)$/.test(s))
    return old ? preview() : ask('Your cart is empty. What sounds good?')
  if (/^(clear cart|remove it|empty cart)$/.test(s)) {
    for (const d of cart.items)
      await call('add_to_cart', { dish_id: d.id, quantity: 0, mode: 'set' })
    state.filters = {}
    return reply('cleared', 'Your cart is empty.')
  }
  const pendingQuantity = state.pendingQuantity
  delete state.pendingQuantity
  const newBudget = s.match(/^(?:budget |up to |under )?₹?(\d+)(?: rupees)?$/)
  if (
    pendingQuantity &&
    newBudget &&
    cart.items.length === 1 &&
    old.id === pendingQuantity.id
  ) {
    const limit = Number(newBudget[1])
    if (old.price * pendingQuantity.quantity > limit)
      return ask(
        'That still exceeds the limit. Would you like something cheaper?',
      )
    state.filters.max_price = limit
    await call('add_to_cart', {
      dish_id: old.id,
      mode: 'set',
      quantity: pendingQuantity.quantity,
    })
    return preview()
  }
  const edit = s.match(
    /^(?:make (?:that|it)|change (?:it )?to|quantity|kar do) (one|two|three|four|\d+|do|teen|ek)$/,
  )
  if (edit) {
    if (cart.items.length !== 1)
      return ask('Which dish should I change the quantity of?')
    const quantity = number(edit[1])
    if (!quantity) return ask('Would you like to clear the cart?')
    if (quantity * old.price > state.filters?.max_price) {
      state.pendingQuantity = { id: old.id, quantity }
      return ask('That exceeds your requested limit. What budget should I use?')
    }
    await call('add_to_cart', { dish_id: old.id, mode: 'set', quantity })
    return preview()
  }
  const swap =
    /swap|instead|something else|replace/.test(s) ||
    (!!old && /less spicy/.test(s))
  if (swap && cart.items.length !== 1)
    return ask('Which dish would you like to replace?')
  const target = swap ? s.split(/ for | with /).at(-1) : s
  const f = {
    ...(swap || /^add /.test(s) ? state.filters : {}),
    ...constraints(s),
  }
  if ((swap || /^add /.test(s)) && state.filters?.exclude_allergens)
    f.exclude_allergens = [
      ...new Set([
        ...state.filters.exclude_allergens,
        ...(f.exclude_allergens || []),
      ]),
    ]
  if (swap) {
    delete f.query
    delete f.cuisine
    delete f.min_spice
    if (/less spicy|milder/.test(s)) {
      if (!old.spice_level)
        return refuse('This is already at the lowest spice level.')
      f.max_spice = old.spice_level - 1
    }
  }
  const qty = number(
    s.match(/\bfor (two|three|four|\d+)\b/)?.[1] ??
      s.match(
        /^(?:(?:order|get me|add|i want) )?(\d+|two|three|four|do|teen)\s+(?!min|rupees|rs|ke )/,
      )?.[1] ??
      (swap ? old.quantity : 1),
  )
  const restaurant = s.match(/\bfrom ([a-z &']+ \d+)\b/)?.[1]
  if (/\bfrom /.test(s) && !restaurant)
    return ask('What is the full restaurant name, including its number?')
  const food = foods.find((x) =>
    new RegExp('\\b' + x + '\\b').test(
      target.replace(/(?:no|without|allergic to) eggs?|egg[- ]free/g, ''),
    ),
  )
  const cuisine = cuisines.find((x) => target.includes(x))
  if (food) f.query = food
  if (cuisine) f.cuisine = cuisine
  if (restaurant) f.query = restaurant
  if (
    !food &&
    !restaurant &&
    !cuisine &&
    !swap &&
    !/spicy|mild|teekha|tikha|lunch|dinner|breakfast|food|meal|jain|vegetarian|recommend|surprise|kuch|hungry|under|dessert/.test(
      s,
    )
  )
    return ask('What are you in the mood for, something spicy, light or sweet?')
  if (/pizza|burger|sushi|pasta|tacos/.test(s))
    return refuse(
      'I couldn’t find that dish. Would you like another suggestion?',
    )
  if (
    (/prawn|crab/.test(food) && p.allergens.includes('shellfish')) ||
    (/egg/.test(food) && p.allergens.includes('egg')) ||
    (/peanut/.test(food) && p.allergens.includes('peanut'))
  )
    return refuse(
      'That conflicts with your allergies. Would you like a safer alternative?',
    )
  const filters = { ...f }
  if (f.max_price !== undefined)
    filters.max_price = Math.floor(f.max_price / qty)
  const { restaurants } = await call('search_restaurants', filters)
  let options = restaurants
    .flatMap((r) => r.matches)
    .filter(
      (d) =>
        (!swap || d.id !== old.id) &&
        (!restaurant || !food || d.name.toLowerCase().includes(food)),
    )
  const score = (d) =>
    d.rating +
    (d.price * qty <= p.budget ? 5 : 0) +
    (/light/.test(s) && /salad|idli|upma|sprouts/i.test(d.name) ? 3 : 0)
  options.sort((a, b) => score(b) - score(a) || a.price - b.price)
  if (!options.length) {
    const alternatives = { ...filters }
    delete alternatives.query
    delete alternatives.cuisine
    const alternative = (
      await call('search_restaurants', alternatives)
    ).restaurants
      .flatMap((r) => r.matches)
      .filter((d) => !swap || d.id !== old.id)
      .sort((a, b) => a.price - b.price)[0]
    const reason =
      'No open kitchen matches ' +
      (restaurant || food || cuisine || 'all those constraints') +
      ' in ' +
      p.city +
      '. '
    if (!alternative || old)
      return refuse(reason + 'Would you like to try another dish?')
    state.suggestion = {
      args: { dish_id: alternative.id, quantity: qty, mode: 'replace' },
      filters: { ...f, query: undefined, cuisine: undefined },
    }
    return refuse(
      reason +
        'Would you like to preview ' +
        qty +
        ' × ' +
        alternative.name +
        ' for ₹' +
        qty * alternative.price +
        ' instead?',
    )
  }
  const d = options[0]
  if (
    cart.items.length &&
    !swap &&
    !/^(order|replace)/.test(s) &&
    !/^add /.test(s)
  )
    return ask(
      'Should I replace your cart with ' +
        d.name +
        '? Say “order ' +
        d.name +
        '” to switch.',
    )
  const mode = /^add /.test(s) ? 'add' : 'replace'
  if (mode === 'add' && cart.total + qty * d.price > f.max_price)
    return ask('That would exceed your limit. What should I remove?')
  await call('add_to_cart', { dish_id: d.id, quantity: qty, mode })
  state.filters = f
  return preview()
}
