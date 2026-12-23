import express from 'express'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, createHash, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { z } from 'zod'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { execute, profile, specs, status, centers } from './commerce.js'
import { respond } from './genie.js'
import { model } from './planner.js'

const db = new DatabaseSync(process.env.DB_PATH || 'twiggy.sqlite')
db.exec(
  'PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,email TEXT UNIQUE,salt TEXT,password BLOB,state TEXT NOT NULL); CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,uid INTEGER REFERENCES users(id),expires INTEGER)',
)
const read = (id) =>
  JSON.parse(db.prepare('SELECT state FROM users WHERE id=?').get(id).state)
const save = (id, u) =>
  db.prepare('UPDATE users SET state=? WHERE id=?').run(JSON.stringify(u), id)
const hash = (s) => createHash('sha256').update(s).digest('hex')
const random = () => randomBytes(32).toString('hex')
const credentials = z.object({
  email: z.string().trim().email().max(254).toLowerCase(),
  password: z.string().min(10).max(128),
})
const app = express()
app.disable('x-powered-by')
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy':
      "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
    'Cache-Control': 'no-store',
  })
  if (
    req.headers.origin &&
    ![
      process.env.PUBLIC_ORIGIN,
      'http://' + req.headers.host,
      'https://' + req.headers.host,
    ].includes(req.headers.origin)
  )
    return res.sendStatus(403)
  next()
})
app.use(express.static('public'), express.json({ limit: '32kb' }))
app.get('/health', (_, res) => res.json({ ok: true }))
app.get('/cities', (_, res) => res.json(centers))
function session(res, id) {
  const token = random()
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(
    hash(token),
    id,
    Date.now() + 86400000 * 7,
  )
  res.json({ token })
}
const attempts = new Map()
app.post(['/api/signup', '/api/login', '/api/eval/token'], async (req, res) => {
  const key =
    req.ip +
    ':' +
    (req.path === '/api/eval/token' ? 'eval' : 'auth') +
    ':' +
    Math.floor(Date.now() / 60000)
  if (!attempts.has(key) && attempts.size > 10000) attempts.clear()
  attempts.set(key, (attempts.get(key) || 0) + 1)
  if (attempts.get(key) > (req.path === '/api/eval/token' ? 120 : 15))
    return res.sendStatus(429)
  let email = null,
    salt = null,
    password = null
  if (req.path !== '/api/eval/token') {
    const c = credentials.parse(req.body)
    email = c.email
    const user = db.prepare('SELECT * FROM users WHERE email=?').get(email)
    salt = user?.salt || random()
    password = await promisify(scrypt)(c.password, salt, 64)
    if (req.path === '/api/login') {
      if (!user || !timingSafeEqual(password, user.password))
        return res.status(401).json({ error: 'Invalid credentials' })
      return session(res, user.id)
    }
    if (user) return res.status(409).json({ error: 'Email already registered' })
  }
  const state = {
    profile: profile.parse(req.body.profile ?? req.body),
    orders: [],
    lines: {},
    preview: null,
  }
  session(
    res,
    db
      .prepare('INSERT INTO users(email,salt,password,state) VALUES(?,?,?,?)')
      .run(email, salt, password, JSON.stringify(state)).lastInsertRowid,
  )
})
app.use((req, res, next) => {
  const token = /^Bearer ([a-f0-9]{64})$/i.exec(
    req.headers.authorization || '',
  )?.[1]
  const row =
    token &&
    db
      .prepare('SELECT uid FROM sessions WHERE hash=? AND expires>?')
      .get(hash(token), Date.now())
  if (!row)
    return res
      .status(401)
      .set('WWW-Authenticate', 'Bearer')
      .json({ error: 'Sign in required' })
  req.uid = row.uid
  req.token = token
  next()
})
const conversations = new Map(),
  busy = new Set()
// Keep the public demo's inference spend bounded even when users mint fresh tokens.
let windowStart = Date.now(),
  turns = 0
export const modelClient = { request: undefined }
app.post('/api/chat/reset', (req, res) => {
  conversations.delete(req.token)
  res.sendStatus(204)
})
app.post('/api/logout', (req, res) => {
  db.prepare('DELETE FROM sessions WHERE hash=?').run(hash(req.token))
  conversations.delete(req.token)
  res.sendStatus(204)
})
app.get('/api/profile', (req, res) => res.json(read(req.uid).profile))
app.put('/api/profile', (req, res) => {
  const u = read(req.uid)
  u.profile = profile.parse(req.body)
  u.lines = {}
  delete u.max_total
  u.preview = null
  save(req.uid, u)
  conversations.delete(req.token)
  res.json(u.profile)
})
app.get('/api/orders', (req, res) =>
  res.json(read(req.uid).orders.map((o) => ({ ...o, status: status(o) }))),
)
function run(uid, name, args) {
  const u = read(uid),
    out = execute(u, name, args)
  const value = z.object(specs[name][2]).parse(out)
  if (
    ['add_to_cart', 'place_order', 'preview_order', 'cancel_order'].includes(
      name,
    )
  )
    save(uid, u)
  return value
}
app.post('/api/tools/:tool', (req, res) =>
  res.json(run(req.uid, req.params.tool, req.body ?? {})),
)
const message = (e) =>
  e instanceof z.ZodError
    ? e.issues.map((i) => i.path.join('.') + ' ' + i.message).join(', ')
    : e.message
app.post('/mcp', async (req, res) => {
  const server = new McpServer({ name: 'twiggy', version: '1.0.0' })
  for (const [name, [description, inputSchema, outputSchema]] of Object.entries(
    specs,
  )) {
    server.registerTool(
      name,
      { description, inputSchema: z.strictObject(inputSchema), outputSchema },
      async (args) => {
        try {
          const result = run(req.uid, name, args)
          return {
            structuredContent: result,
            content: [{ type: 'text', text: JSON.stringify(result) }],
          }
        } catch (e) {
          return {
            isError: true,
            content: [{ type: 'text', text: message(e) }],
          }
        }
      },
    )
  }
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  res.on('close', () => server.close().catch(() => {}))
  await server.connect(transport)
  await transport.handleRequest(req, res, req.body)
})
app.all('/mcp', (_, res) => res.set('Allow', 'POST').sendStatus(405))
function stream(res) {
  res.set({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' })
  res.flushHeaders()
  return (type, data) =>
    res.write('data: ' + JSON.stringify({ type, data }) + '\n\n')
}
app.get('/api/events', (req, res) => {
  const send = stream(res)
  let previous = ''
  function tick() {
    const o = read(req.uid).orders[0]
    if (o && previous !== o.order_id + status(o)) {
      previous = o.order_id + status(o)
      send('order', { ...o, status: status(o) })
    }
  }
  tick()
  const timer = setInterval(tick, 1000)
  const stop = setTimeout(() => res.end(), 300000)
  res.on('close', () => {
    clearInterval(timer)
    clearTimeout(stop)
  })
})
app.post('/api/chat', async (req, res) => {
  const text = z.string().trim().min(1).max(600).parse(req.body.text)
  if (Date.now() - windowStart > 3600000) {
    turns = 0
    windowStart = Date.now()
  }
  if (++turns > 240)
    return res
      .status(429)
      .json({ error: 'The demo has reached its hourly chat limit.' })
  if (busy.has(req.uid))
    return res.status(409).json({ error: 'Wait for the current reply' })
  busy.add(req.uid)
  const send = stream(res),
    client = new Client({ name: 'genie', version: '1.0.0' })
  try {
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL('http://127.0.0.1:' + req.socket.localPort + '/mcp'),
        { requestInit: { headers: { authorization: 'Bearer ' + req.token } } },
      ),
    )
    const call = async (name, args = {}) => {
      send('tool', { name, args: name === 'place_order' ? {} : args })
      const r = await client.callTool({ name, arguments: args })
      if (r.isError) throw Error(r.content[0].text)
      return r.structuredContent
    }
    const current = read(req.uid).profile
    const cached = conversations.get(req.token)
    const state =
      cached?.profile === JSON.stringify(current)
        ? cached
        : { profile: JSON.stringify(current) }
    conversations.set(req.token, state)
    const usage = { model, requests: 0, input: 0, cached: 0, output: 0 }
    const result = await respond(
      text,
      state,
      call,
      current,
      usage,
      modelClient.request,
    )
    state.history = [
      ...(state.history ?? []),
      {
        request: text,
        outcome: result.kind,
        question: result.kind === 'clarify' ? result.text : undefined,
      },
    ].slice(-3)
    for (const chunk of result.text.match(/.{1,24}(?:\s|$)|\S+/gs) || []) {
      send('delta', chunk)
      if (!process.env.FAST_STREAM)
        await new Promise((resolve) => setTimeout(resolve, 24))
    }
    send('done', {
      kind: result.kind,
      alternative: result.alternative,
      usage,
      cart: run(req.uid, 'view_cart', {}).cart,
      order: result.order,
    })
  } catch (e) {
    send('error', message(e))
  } finally {
    busy.delete(req.uid)
    res.end()
    await client.close().catch(() => {})
  }
})
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err)
  res.status(400).json({ error: message(err) })
})
export const server = app.listen(
  Number(process.env.PORT ?? 3000),
  '0.0.0.0',
  () => console.log('Twiggy listening on ' + server.address().port),
)
