import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import raw from './data/twiggy_genie_v1/restaurants.json' with { type: 'json' }
import dishes from './data/twiggy_genie_v1/dishes.json' with { type: 'json' }

export const centers = {
  Bengaluru: [12.9716, 77.5946],
  Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209],
  Hyderabad: [17.385, 78.4867],
  Pune: [18.5204, 73.8567],
  Chennai: [13.0827, 80.2707],
}
const restaurants = raw.map(({ description, ...r }) => r)
const byId = new Map(dishes.map((d) => [d.id, d]))
const menus = new Map(
  restaurants.map((r) => [
    r.id,
    dishes.filter((d) => d.restaurant_id === r.id),
  ]),
)
const diet = z.enum(['veg', 'jain', 'eggetarian', 'nonveg'])
const allergen = z.enum([
  'peanut',
  'tree_nut',
  'dairy',
  'soy',
  'shellfish',
  'egg',
  'gluten',
])
const allergies = z
  .array(
    z
      .string()
      .transform((s) =>
        s.trim().toLowerCase().replace(/[- ]/g, '_').replace(/s$/, ''),
      )
      .pipe(allergen),
  )
  .max(20)
export const profile = z
  .object({
    diet,
    city: z.enum(Object.keys(centers)),
    allergens: allergies.default([]),
    budget: z.number().int().positive().default(500),
    address: z.string().trim().min(1).max(200).default('City centre'),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
  })
  .refine(
    (p) => (p.lat == null) === (p.lng == null),
    'Provide both coordinates',
  )
export function safe(d, p) {
  return (
    (p.diet === 'nonveg' ||
      (p.diet === 'eggetarian' && d.veg_type !== 'nonveg') ||
      (d.veg_type === 'veg' && (p.diet !== 'jain' || d.jain_friendly))) &&
    !p.allergens.some(
      (a) => d.allergens.includes(a) || (a === 'egg' && d.veg_type === 'egg'),
    )
  )
}
function travel(r, p) {
  const [lat, lng] = centers[p.city],
    a = p.lat ?? lat,
    b = p.lng ?? lng,
    rad = Math.PI / 180
  const h =
    Math.sin(((r.lat - a) * rad) / 2) ** 2 +
    Math.cos(a * rad) *
      Math.cos(r.lat * rad) *
      Math.sin(((r.lng - b) * rad) / 2) ** 2
  return Math.ceil((12742 * Math.asin(Math.sqrt(Math.min(1, h))) * 60) / 25)
}
function check(ok, msg) {
  if (!ok) throw Error(msg)
}
const num = z.number(),
  str = z.string(),
  bool = z.boolean(),
  id = str.min(1).max(100)
const dish = z.object({
  id: str,
  name: str,
  restaurant_id: str,
  price: num,
  veg_type: str,
  jain_friendly: bool,
  allergens: z.array(str),
  rating: num,
  prep_minutes: num,
  spice_level: num,
  eta_minutes: num,
})
const restaurant = z.object({
  id: str,
  name: str,
  city: str,
  cuisine: str,
  rating: num,
  is_open: bool,
  price_band: num,
  open_hours: str,
  lat: num,
  lng: num,
  travel_minutes: num,
})
const cart = z.object({
  items: z.array(dish.extend({ quantity: num })),
  total: num,
  eta_minutes: num,
  budget: num,
  over_budget: bool,
  max_total: num.optional(),
  restaurant_name: str,
  address: str,
  city: str,
})
const states = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
]
const order = cart.extend({
  order_id: str,
  status: z.enum([...states, 'CANCELLED']),
  created_at: num,
})
const filters = {
  query: id.optional(),
  cuisine: id.optional(),
  veg: bool.optional(),
  diet: diet.optional(),
  exclude_allergens: allergies.optional(),
  max_price: num.nonnegative().optional(),
  min_rating: num.min(0).max(5).optional(),
  max_eta: num.nonnegative().optional(),
  min_spice: num.optional(),
  max_spice: num.optional(),
}
const confirm = {
  confirmation_id: str,
  expires_at: num,
  requires_second_confirmation: bool,
}
const cap = num
  .int()
  .nonnegative()
  .optional()
  .describe(
    'Hard INR limit for the entire cart. Persists through edits until explicitly revised, emptied or ordered. Separate from the profile budget.',
  )
export const specs = {
  search_restaurants: [
    'Search open restaurants in your city. query matches restaurant, cuisine or dish. max_price in INR per dish, max_eta in minutes, min_rating for restaurants. Matches always respect profile.',
    { ...filters, include_closed: bool.optional() },
    {
      restaurants: z.array(
        restaurant.extend({
          min_price: num,
          eta_minutes: num,
          matches: z.array(dish),
        }),
      ),
    },
  ],
  get_menu: [
    'Show compatible menu items, including live price and ETA.',
    { restaurant_id: id, ...filters },
    { restaurant, dishes: z.array(dish) },
  ],
  add_to_cart: [
    'Add quantity (default 1), set absolute quantity with mode=set (0 removes), or atomically replace the cart with mode=replace. Edits invalidate previews.',
    {
      dish_id: id,
      max_total: cap,
      quantity: num.int().min(0).max(99).optional(),
      mode: z.enum(['add', 'set', 'replace']).optional(),
      require_empty: bool
        .optional()
        .describe('Reject if the cart is no longer empty.'),
    },
    { cart },
  ],
  view_cart: ['View current cart and budget.', {}, { cart }],
  preview_order: [
    'Show this summary to the user and obtain explicit consent before placing. Valid for 5 minutes.',
    { max_total: cap },
    { cart, ...confirm },
  ],
  place_order: [
    'Requires consent for the current preview. Above ₹2,000 first call returns a NEW id. Ask again before submitting it.',
    {
      confirmation_id: id,
      max_total: cap.describe(
        'Optional additional INR ceiling. Cannot override the existing cart limit.',
      ),
    },
    {
      order: order.optional(),
      cart: cart.optional(),
      confirmation_id: str.optional(),
      expires_at: num.optional(),
      requires_second_confirmation: bool,
    },
  ],
  track_order: [
    'Track by ID, or latest if omitted.',
    { order_id: id.optional() },
    { order },
  ],
  cancel_order: ['Cancel before dispatch.', { order_id: id }, { order }],
}
export function status(o) {
  return o.status === 'CANCELLED'
    ? o.status
    : states[
        Math.min(
          4,
          Math.max(0, Math.floor((Date.now() - o.created_at) / 15000)),
        )
      ]
}
export function execute(u, name, args) {
  const spec = Object.hasOwn(specs, name) && specs[name]
  check(spec, 'Unknown tool')
  const f = z.strictObject(spec[1]).parse(args),
    p = u.profile
  const local = restaurants.filter((r) => r.city === p.city)
  function find(id) {
    const r = local.find((r) => r.id === id)
    check(r, 'Restaurant unavailable in your city')
    return r
  }
  function menu(r) {
    const t = travel(r, p),
      q = f.query?.toLowerCase()
    const list = menus
      .get(r.id)
      .filter(
        (d) =>
          safe(d, p) &&
          safe(d, {
            diet: f.diet ?? 'nonveg',
            allergens: f.exclude_allergens ?? [],
          }) &&
          (!f.veg || d.veg_type === 'veg') &&
          (!q ||
            [r.name, r.cuisine, d.name].some((x) =>
              x.toLowerCase().includes(q),
            )) &&
          (!f.cuisine ||
            r.cuisine.toLowerCase().includes(f.cuisine.toLowerCase())) &&
          r.rating >= (f.min_rating ?? 0) &&
          d.price <= (f.max_price ?? Infinity) &&
          d.prep_minutes + t <= (f.max_eta ?? Infinity) &&
          d.spice_level >= (f.min_spice ?? 0) &&
          d.spice_level <= (f.max_spice ?? 5),
      )
      .map((d) => ({ ...d, eta_minutes: t + d.prep_minutes }))
      .sort((a, b) => b.rating - a.rating || a.price - b.price)
    return { restaurant: { ...r, travel_minutes: t }, dishes: list }
  }
  if (name === 'get_menu') return menu(find(f.restaurant_id))
  if (name === 'search_restaurants')
    return {
      restaurants: local
        .filter((r) => r.is_open || f.include_closed)
        .map(menu)
        .filter((m) => m.dishes.length)
        .map(({ restaurant: r, dishes: l }) => ({
          ...r,
          min_price: Math.min(...l.map((d) => d.price)),
          eta_minutes: Math.min(...l.map((d) => d.eta_minutes)),
          matches: l.slice(0, 3),
        }))
        .sort((a, b) => b.rating - a.rating),
    }
  if (name === 'track_order' || name === 'cancel_order') {
    const o = f.order_id
      ? u.orders.find((x) => x.order_id === f.order_id)
      : u.orders[0]
    check(o, 'Order not found')
    if (name === 'cancel_order') {
      check(
        states.slice(0, 3).includes(status(o)),
        'Order can no longer be cancelled',
      )
      o.status = 'CANCELLED'
    }
    return { order: { ...o, status: status(o) } }
  }
  if (name === 'add_to_cart') {
    if (f.require_empty)
      check(
        !Object.keys(u.lines).length,
        'Your cart changed. Review it before adding a substitute.',
      )
    const d = byId.get(f.dish_id)
    check(d, 'Unknown dish')
    const n = f.quantity ?? 1
    if (f.mode === 'replace') u.lines = {}
    if (!n) {
      check(f.mode === 'set' && u.lines[d.id], 'Use set with an existing item')
      delete u.lines[d.id]
    } else {
      check(find(d.restaurant_id).is_open, 'Restaurant is closed')
      check(safe(d, p), 'Diet or allergy conflict')
      check(
        Object.keys(u.lines).every(
          (k) => byId.get(k).restaurant_id === d.restaurant_id,
        ),
        'One restaurant per cart',
      )
      u.lines[d.id] = (f.mode === 'set' ? 0 : (u.lines[d.id] ?? 0)) + n
      check(u.lines[d.id] <= 99, 'Quantity exceeds 99')
    }
    u.preview = null
  }
  const items = Object.entries(u.lines).map(([k, quantity]) => {
    const d = byId.get(k),
      r = find(d.restaurant_id)
    check(safe(d, p), 'Diet or allergy conflict')
    check(r.is_open || name === 'view_cart', 'Restaurant is closed')
    return { ...d, quantity, eta_minutes: d.prep_minutes + travel(r, p) }
  })
  const total = items.reduce((s, d) => s + d.price * d.quantity, 0)
  // The caller commits the private user copy only after execution and output
  // validation succeed. A rejected edit leaves both cart and preview intact.
  if (!items.length) delete u.max_total
  else if (name !== 'place_order' && f.max_total !== undefined)
    u.max_total = f.max_total
  if (name !== 'view_cart') {
    const ceiling = Math.min(u.max_total ?? Infinity, f.max_total ?? Infinity)
    check(
      total <= ceiling,
      'Cart total ₹' + total + ' exceeds max_total limit ₹' + ceiling,
    )
  }
  const summary = {
    items,
    total,
    eta_minutes: Math.max(0, ...items.map((d) => d.eta_minutes)),
    budget: p.budget,
    over_budget: total > p.budget,
    ...(u.max_total === undefined ? {} : { max_total: u.max_total }),
    restaurant_name: items.length ? find(items[0].restaurant_id).name : '',
    address: p.address,
    city: p.city,
  }
  if (['view_cart', 'add_to_cart'].includes(name)) return { cart: summary }
  check(items.length, 'Cart is empty')
  function issue(second) {
    u.preview = {
      confirmation_id: randomUUID(),
      expires_at: Date.now() + 300000,
      second,
      snapshot: JSON.stringify(summary),
    }
    return {
      cart: summary,
      confirmation_id: u.preview.confirmation_id,
      expires_at: u.preview.expires_at,
      requires_second_confirmation: total > 2000,
    }
  }
  if (name === 'preview_order') return issue(false)
  const ticket = u.preview
  check(
    ticket &&
      ticket.confirmation_id === f.confirmation_id &&
      ticket.expires_at > Date.now() &&
      ticket.snapshot === JSON.stringify(summary),
    'Invalid or expired confirmation. Preview again.',
  )
  if (total > 2000 && !ticket.second) return issue(true)
  const placed = {
    ...summary,
    order_id: randomUUID(),
    created_at: Date.now(),
    status: 'PLACED',
  }
  u.orders.unshift(placed)
  u.lines = {}
  delete u.max_total
  u.preview = null
  return { order: placed, requires_second_confirmation: false }
}
