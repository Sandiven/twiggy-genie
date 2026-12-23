import { createHash } from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  renameSync,
} from 'node:fs'
import { pipeline } from 'node:stream/promises'
const file = 'genie.gguf'
const url =
  'https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/50968a4468ef4233ed78cd7c3de230dd1d61a56b/Qwen3-0.6B-Q4_K_M.gguf'
const digest =
  'ac2d97712095a558e31573f62f466a3f9d93990898b0ec79d7c974c1780d524a'
async function check(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  if (hash.digest('hex') !== digest)
    throw Error('Unexpected Qwen model checksum')
}
if (existsSync(file)) await check(file)
else {
  const response = await fetch(url, { signal: AbortSignal.timeout(900000) })
  if (!response.ok) throw Error('Model download failed: ' + response.status)
  await pipeline(response.body, createWriteStream(file + '.part'))
  await check(file + '.part')
  renameSync(file + '.part', file)
}
console.log('Verified Qwen3 0.6B Q4_K_M')
