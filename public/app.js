const $ = (s) => document.querySelector(s),
  dialog = $('dialog'),
  modal = $('#modal'),
  messages = $('#messages')
let token = localStorage.twiggy,
  profile,
  controller,
  speaking = false,
  locked = false
const labels = {
  veg: 'Vegetarian',
  jain: 'Jain',
  eggetarian: 'Eggetarian',
  nonveg: 'Non-veg',
}
const node = (tag, text, cls, parent) => {
  const n = document.createElement(tag)
  n.textContent = text
  n.className = cls
  parent.append(n)
  return n
}
function button(parent, text, action, cls = '') {
  const b = node('button', text, cls, parent)
  b.type = 'button'
  b.onclick = action
  return b
}
async function api(path, body, method = body ? 'POST' : 'GET', signal) {
  const res = await fetch('/api/' + path, {
    method,
    headers: {
      authorization: 'Bearer ' + token,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
    signal,
  })
  if (!res.ok) {
    const err = await res
      .json()
      .catch(() => ({ error: 'Please try again later.' }))
    throw Error(err.error)
  }
  if (res.status === 204) return
  return res.headers.get('content-type').includes('event-stream')
    ? res
    : res.json()
}
async function events(res, on) {
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += value
    const parts = buffer.split('\n\n')
    buffer = parts.pop()
    parts.forEach((s) => on(JSON.parse(s.slice(6))))
  }
}
function scroll() {
  $('#scroll').scrollTop = $('#scroll').scrollHeight
}
function bubble(text, cls = '') {
  $('#welcome').hidden = true
  const b = node('div', text, 'bubble ' + cls, messages)
  scroll()
  return b
}
function reset() {
  messages.replaceChildren()
  $('#welcome').hidden = false
}
function render(c) {
  const count = c.items.reduce((s, d) => s + d.quantity, 0)
  $('#items').textContent = count + ' item' + (count === 1 ? '' : 's')
  $('#count').textContent = count || ''
  const parent = $('#contents')
  parent.replaceChildren()
  if (!count) {
    parent.append($('#empty').content.cloneNode(true))
    return
  }
  node('h3', c.restaurant_name, '', parent)
  for (const d of c.items) {
    node('strong', d.name, '', parent)
    node(
      'p',
      d.veg_type +
        ' · Spice ' +
        d.spice_level +
        '/5 · ' +
        (d.allergens.join(', ') || 'No listed allergens'),
      '',
      parent,
    )
    const line = node('div', '', 'line', parent)
    for (const delta of [-1, 0, 1]) {
      if (!delta) {
        node('span', d.quantity, '', line)
        continue
      }
      button(line, delta > 0 ? '+' : '−', async () => {
        if (locked) return
        try {
          const r = await api('tools/add_to_cart', {
            dish_id: d.id,
            mode: 'set',
            quantity: d.quantity + delta,
          })
          render(r.cart)
          $('.actions')?.remove()
          if (r.cart.items.length) send('Preview')
        } catch (e) {
          bubble(e.message)
        }
      })
    }
    node('strong', '₹' + d.quantity * d.price, '', line)
  }
  node('p', c.eta_minutes + ' min · ' + c.address + ', ' + c.city, '', parent)
  const total = node('div', '', 'line', parent)
  node('b', 'Total', '', total)
  node('strong', '₹' + c.total, '', total)
  if (c.max_total !== undefined)
    node('p', 'Cart limit ₹' + c.max_total, '', parent)
  if (c.over_budget)
    node('p', 'Above your ₹' + c.budget + ' default budget.', 'warn', parent)
  button(parent, 'Review order', () => send('Preview'), 'primary')
  button(parent, 'Clear cart', () => send('Clear cart'))
}
async function send(text) {
  if (locked || !text.trim()) return
  locked = true
  $('#send').disabled = true
  $('#prompt').value = ''
  $('aside').classList.remove('open')
  $('.actions')?.remove()
  bubble(text, 'user')
  const trace = node('details', '', 'trace', messages),
    summary = node('summary', 'Finding a match…', '', trace)
  let n = 0,
    out
  scroll()
  try {
    await events(await api('chat', { text }), ({ type, data }) => {
      if (type === 'tool') {
        summary.textContent =
          '✦  ' +
          ++n +
          ' tool call' +
          (n === 1 ? '' : 's') +
          ' · ' +
          data.name.replaceAll('_', ' ')
        node(
          'div',
          data.name +
            '  ' +
            Object.entries(data.args)
              .map(([k, v]) => k + ' = ' + v)
              .join(', '),
          '',
          trace,
        )
      }
      if (type === 'delta') {
        if (!out) out = bubble('')
        out.textContent += data
      }
      if (type === 'error') bubble(data)
      if (type === 'done') {
        render(data.cart)
        if (data.alternative) {
          const actions = node('div', '', 'actions', messages)
          button(actions, 'Preview alternative', () => send('yes'))
          button(actions, 'No thanks', () => send('no'))
        }
        if (['preview', 'reconfirm'].includes(data.kind)) {
          const actions = node('div', '', 'actions', messages)
          button(
            actions,
            data.kind === 'preview' ? 'Yes, place order' : 'Yes, confirm again',
            () => send('yes'),
          )
          button(actions, 'Not now', () => send('no'))
        }
        if (speaking && out) {
          const voice = new SpeechSynthesisUtterance(out.textContent)
          voice.lang = 'en-IN'
          speechSynthesis.speak(voice)
        }
      }
      scroll()
    })
  } catch (e) {
    bubble(e.message)
  } finally {
    if (!n) trace.remove()
    locked = false
    $('#send').disabled = false
    scroll()
  }
}
function show(html) {
  $('#error').textContent = ''
  modal.innerHTML = html
  dialog.showModal()
}
$('#close').onclick = () => dialog.close()
$('#composer').onsubmit = (e) => {
  e.preventDefault()
  send($('#prompt').value)
}
document
  .querySelectorAll('[data-prompt]')
  .forEach((b) => (b.onclick = () => send(b.dataset.prompt)))
$('#bag').onclick = () => $('aside').classList.add('open')
$('#hide').onclick = () => $('aside').classList.remove('open')
$('#reset').onclick = async () => {
  if (!locked) {
    await api('chat/reset', {})
    reset()
  }
}
$('#edit').onclick = $('#location').onclick = async () => {
  const cities = await (await fetch('/cities')).json()
  show(
    '<h2>Preferences</h2><form><label>City<select name="city"></select></label><label>Delivery address<input required name="address"></label><label>Diet<select name="diet"></select></label><label>Allergies, comma separated<input name="allergens"></label><small>Peanut, tree nut, dairy, soy, shellfish, egg, gluten</small><label>Default budget (₹)<input type="number" min="1" required name="budget"></label><details><summary>Delivery coordinates</summary><p>Defaults to city centre for travel estimates.</p><label>Latitude<input name="lat" type="number" step="any"></label><label>Longitude<input name="lng" type="number" step="any"></label></details><p>Saving clears the cart and pending approvals.</p><button class="primary">Save preferences</button></form>',
  )
  const f = $('dialog form')
  Object.keys(cities).forEach((c) => f.elements.city.add(new Option(c, c)))
  Object.entries(labels).forEach(([k, v]) =>
    f.elements.diet.add(new Option(v, k)),
  )
  for (const [k, v] of Object.entries(profile)) f.elements[k].value = v
  f.elements.city.onchange = () => {
    f.elements.lat.value = f.elements.lng.value = ''
    f.elements.address.value = 'City centre'
  }
  f.onsubmit = async (e) => {
    e.preventDefault()
    const p = Object.fromEntries(new FormData(f))
    p.budget = +p.budget
    p.allergens = p.allergens
      .split(',')
      .map((a) => a.trim())
      .filter(Boolean)
    for (const k of ['lat', 'lng'])
      if (p[k] === '') delete p[k]
      else p[k] = +p[k]
    try {
      await api('profile', p, 'PUT')
      dialog.close()
      reset()
      await init()
    } catch (e) {
      $('#error').textContent = e.message
    }
  }
}
function auth(signup = false) {
  show(
    '<h2>' +
      (signup ? 'Create account' : 'Sign in') +
      '</h2><form><label>Email<input type="email" name="email" required></label><label>Password<input type="password" name="password" minlength="10" required placeholder="At least 10 characters"></label><button class="primary">' +
      (signup ? 'Create account' : 'Sign in') +
      '</button></form>',
  )
  if (signup)
    node(
      'p',
      'Uses your current preferences. Cart and orders stay with the demo profile.',
      '',
      modal,
    )
  button(modal, signup ? 'Back to sign in' : 'Create an account', () =>
    auth(!signup),
  )
  $('dialog form').onsubmit = async (e) => {
    e.preventDefault()
    try {
      const a = await api(signup ? 'signup' : 'login', {
        ...Object.fromEntries(new FormData(e.target)),
        profile,
      })
      localStorage.twiggy = a.token
      localStorage.member = '1'
      window.location.reload()
    } catch (e) {
      $('#error').textContent = e.message
    }
  }
}
$('#account').onclick = () => {
  if (!localStorage.member) return auth()
  show('<h2>Your account</h2>')
  button(modal, 'Preferences', $('#edit').onclick)
  button(modal, 'Sign out', async () => {
    await api('logout', {})
    delete localStorage.twiggy
    delete localStorage.member
    window.location.reload()
  })
}
$('#history').onclick = async () => {
  show('<h2>My orders</h2>')
  const orders = await api('orders')
  if (!orders.length) node('p', 'No orders yet.', '', modal)
  for (const o of orders) {
    node('h3', o.restaurant_name + ' · ₹' + o.total, '', modal)
    node(
      'p',
      o.items.map((d) => d.quantity + ' × ' + d.name).join(', ') +
        ' · ' +
        o.status.replaceAll('_', ' '),
      '',
      modal,
    )
    if (['PLACED', 'ACCEPTED', 'PREPARING'].includes(o.status))
      button(modal, 'Cancel order', async () => {
        try {
          await api('tools/cancel_order', { order_id: o.order_id })
          dialog.close()
        } catch (e) {
          $('#error').textContent = e.message
        }
      })
  }
}
$('#sound').onclick = () => {
  speaking = !speaking
  $('#sound img').src = '/icons/volume-' + (speaking ? '2' : 'x') + '.svg'
  if (!speaking) speechSynthesis.cancel()
}
$('#mic').onclick = () => {
  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition
  if (!Speech)
    return bubble(
      'Speech recognition is unavailable here. Try typing your request.',
    )
  const mic = new Speech()
  mic.lang = 'en-IN'
  $('#mic').classList.add('active')
  mic.onresult = (e) => {
    $('#prompt').value = e.results[0][0].transcript
    $('#prompt').focus()
  }
  mic.onerror = () =>
    bubble('I couldn’t hear you. Check microphone access or type your request.')
  mic.onend = () => $('#mic').classList.remove('active')
  mic.start()
}
async function watch(signal) {
  let last
  while (!signal.aborted) {
    try {
      await events(
        await api('events', undefined, 'GET', signal),
        ({ data: o }) => {
          const key = o.order_id + o.status
          if (last !== undefined && key !== last && o.status !== 'PLACED')
            bubble(
              o.restaurant_name +
                ' · ' +
                o.status.replaceAll('_', ' ').toLowerCase(),
            )
          last = key
        },
      )
    } catch {
      if (signal.aborted) return
    }
    await new Promise((r) => setTimeout(r, 2000))
  }
}
async function init() {
  if (!token)
    token = localStorage.twiggy = (
      await api('eval/token', {
        city: 'Bengaluru',
        diet: 'veg',
        budget: 500,
        allergens: [],
      })
    ).token
  profile = await api('profile')
  const sharing = $('.ideas button:nth-child(2)')
  const biryani = ['Mumbai', 'Hyderabad', 'Chennai'].includes(profile.city)
  sharing.dataset.prompt = biryani
    ? 'Order biryani for two'
    : 'Order rice for two'
  sharing.querySelector('strong').textContent = biryani
    ? 'Biryani for two'
    : 'Rice for two'
  if (localStorage.member) $('#account span').textContent = 'Account'
  $('#city').textContent = profile.city
  $('#diet').textContent = labels[profile.diet]
  $('#budget').textContent = '₹' + profile.budget
  $('#allergies').textContent =
    profile.allergens.join(', ').replaceAll('_', ' ') || 'None set'
  render((await api('tools/view_cart', {})).cart)
  controller?.abort()
  controller = new AbortController()
  watch(controller.signal)
}
init().catch((e) => {
  if (e.message === 'Sign in required') {
    delete localStorage.twiggy
    delete localStorage.member
    window.location.reload()
  } else bubble(e.message)
})
