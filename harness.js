import { once } from 'node:events'
process.env.PORT = '0'
process.env.DB_PATH = ':memory:'
const remote = process.env.EVAL_BASE_URL
export const { server, modelClient } = remote ? {} : await import('./server.js')
if (server && !server.listening) await once(server, 'listening')
export const base = remote || 'http://127.0.0.1:' + server.address().port
export async function api(path, body, token) {
  const res = await fetch(base + '/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + token,
    },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw Error(await res.text())
  return path === 'chat'
    ? (await res.text())
        .trim()
        .split('\n\n')
        .map((s) => JSON.parse(s.slice(6)))
    : res.json()
}
export const user = async (p) => (await api('eval/token', p)).token
export const chat = (token, text) => api('chat', { text }, token)
export const tool = (token, name, args = {}) =>
  api('tools/' + name, args, token)
export function close() {
  server?.close()
  server?.closeAllConnections()
}
