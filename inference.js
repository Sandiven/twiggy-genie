import { getLlama, LlamaCompletion } from 'node-llama-cpp'
import { resolve } from 'node:path'

let runtime,
  tail = Promise.resolve(),
  waiting = 0
async function load() {
  const llama = await getLlama({
    gpu: false,
    build: 'never',
    ramPadding: 64 * 1024 ** 2,
  })
  const model = await llama.loadModel({
    modelPath: resolve('genie.gguf'),
    gpuLayers: 0,
    useMmap: true,
  })
  const ctx = await model.createContext({
    contextSize: 1024,
    batchSize: 16,
    threads: Math.min(4, llama.cpuMathCores),
    sequences: 1,
  })
  const sequence = ctx.getSequence()
  return {
    llama,
    model,
    sequence,
    completion: new LlamaCompletion({ contextSequence: sequence }),
  }
}
export async function generate({ system, user, grammar }, usage) {
  if (waiting >= 5) throw Error('Genie is busy. Please try again shortly.')
  waiting++
  const previous = tail
  let release
  tail = new Promise((r) => {
    release = r
  })
  try {
    await previous
    runtime ??= load().catch((e) => {
      runtime = null
      throw e
    })
    const { llama, model, completion, sequence } = await runtime
    // Only the template can emit special chat tokens.
    const prompt =
      '<|im_start|>system\n' +
      system +
      '<|im_end|>\n<|im_start|>user\n' +
      user.replaceAll('<', '‹') +
      '<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n'
    const tokens = model.tokenize(prompt, true)
    if (tokens.length > 940) throw Error('Please shorten your request.')
    const rule = await llama.createGrammar({ grammar })
    const result = await completion.generateCompletion(tokens, {
      grammar: rule,
      maxTokens: 72,
      temperature: 0,
      repeatPenalty: false,
      signal: AbortSignal.timeout(45000),
    })
    usage.requests++
    usage.input += tokens.length
    usage.output += model.tokenize(result).length
    return result
  } finally {
    waiting--
    release()
  }
}
