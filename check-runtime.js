import { generate } from './inference.js'
import assert from 'node:assert/strict'

const output = await generate({
  system: 'Call one function.',
  user: 'I want a dosa.',
  grammar: 'root ::= "search()" | "clarify()"',
}, { requests: 0, input: 0, output: 0 })
assert.match(output, /^(search|clarify)\(\)$/)
console.log('Qwen CPU generation passed', Math.round(process.memoryUsage().rss / 1048576), 'MiB RSS')

