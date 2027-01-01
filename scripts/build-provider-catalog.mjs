// Builds src/main/providers/catalog.json from the open models.dev provider registry
// plus Netty Code's curated additions. Run with: node scripts/build-provider-catalog.mjs
import { writeFile, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

const output = resolve(import.meta.dirname, '../src/main/providers/catalog.json')

const CURATED = [
  { id: 'tokenrouter', name: 'TokenRouter', protocol: 'openai-compatible', baseUrl: 'https://api.tokenrouter.com/v1', defaultModel: 'deepseek/deepseek-v4.1-flash-1214-free', models: ['deepseek/deepseek-v4.1-flash-1214-free', 'deepseek/deepseek-v4.1-flash-1214'], docUrl: 'https://www.tokenrouter.com/', envVars: ['TOKENROUTER_API_KEY'], category: 'routers', recommended: true, requiresConfiguration: false, source: 'curated' },
  { id: 'dlnew', name: 'dl.new', protocol: 'openai-compatible', baseUrl: 'https://api.dl.new/v1', defaultModel: 'deepseek/deepseek-v4.1-flash-1214', models: ['deepseek/deepseek-v4.1-flash-1214'], docUrl: 'https://dl.new', envVars: ['DL_API_KEY'], category: 'routers', recommended: true, requiresConfiguration: false, contextWindow: 1000000, supportsImages: true, supportsParallelToolCalls: true, source: 'curated', note: 'Free tier: 10M tokens/week (95.5% caching applied, resets Mon 00:00 UTC) · DeepSeek V4.1 Flash 1214' },
  { id: 'kilo', name: 'Kilo Gateway', protocol: 'openai-compatible', baseUrl: 'https://ai-gateway.kilo.ai/api/v1', defaultModel: 'kilo-auto/free', models: ['kilo-auto/free', 'kilo-auto/efficient', 'kilo-auto/balanced', 'kilo-auto/frontier', 'kilo-auto/small', 'deepseek/deepseek-v4.1-flash-1214'], docUrl: 'https://kilo.ai', envVars: ['KILO_API_KEY'], category: 'routers', recommended: true, requiresConfiguration: false, keyless: true, source: 'curated', note: 'Keyless free tier via kilo-auto/free (no API key needed).' },
  { id: 'apinex', name: 'APInex', protocol: 'openai-compatible', baseUrl: 'https://api.apinex.ai/v1', defaultModel: 'deepseek/deepseek-v4.1-flash-1214', models: ['deepseek/deepseek-v4.1-flash-1214'], envVars: ['APINEX_API_KEY'], category: 'free-relays', recommended: false, requiresConfiguration: false, source: 'curated', note: 'Free OpenAI-compatible relay. Key is read from APINEX_API_KEY (read-only env fallback) or the OS keychain; confirm the Base URL in Settings if your account uses another endpoint.' },
  { id: 'freeinference', name: 'FreeInference', protocol: 'openai-compatible', baseUrl: 'https://freeinference.ai/v1', defaultModel: 'deepseek/deepseek-v4.1-flash-1214', models: ['deepseek/deepseek-v4.1-flash-1214'], envVars: ['FREEINFERENCE_API_KEY'], category: 'free-relays', recommended: false, requiresConfiguration: false, source: 'curated', note: 'Free OpenAI-compatible relay. Confirm the Base URL / key from your dashboard before use.' },
  { id: 'openrouter', name: 'OpenRouter', protocol: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'deepseek/deepseek-v4.1-flash-1214:free', models: ['deepseek/deepseek-v4.1-flash-1214:free'], docUrl: 'https://openrouter.ai/docs', envVars: ['OPENROUTER_API_KEY'], category: 'routers', recommended: true, requiresConfiguration: false, source: 'curated' },
  { id: 'anthropic', name: 'Anthropic', protocol: 'anthropic-messages', baseUrl: 'https://api.anthropic.com/v1', defaultModel: 'claude-sonnet-4-5', models: [], docUrl: 'https://docs.anthropic.com', envVars: ['ANTHROPIC_API_KEY'], category: 'labs', recommended: true, requiresConfiguration: false, source: 'curated' },
  { id: 'openai', name: 'OpenAI', protocol: 'openai-compatible', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4.1-mini', models: [], docUrl: 'https://platform.openai.com/docs', envVars: ['OPENAI_API_KEY'], category: 'labs', recommended: true, requiresConfiguration: false, source: 'curated' },
  { id: 'google', name: 'Google AI Studio (Gemini)', protocol: 'google-gemini', baseUrl: 'https://generativelanguage.googleapis.com', defaultModel: 'gemini-2.5-flash', models: [], docUrl: 'https://ai.google.dev/gemini-api/docs', envVars: ['GOOGLE_GENERATIVE_AI_API_KEY', 'GEMINI_API_KEY'], category: 'labs', recommended: true, requiresConfiguration: false, source: 'curated' },
  { id: 'deepseek', name: 'DeepSeek', protocol: 'openai-compatible', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-chat', models: ['deepseek-chat', 'deepseek-reasoner'], docUrl: 'https://api-docs.deepseek.com', envVars: ['DEEPSEEK_API_KEY'], category: 'labs', recommended: true, requiresConfiguration: false, source: 'curated' },
  { id: 'mistral', name: 'Mistral AI', protocol: 'openai-compatible', baseUrl: 'https://api.mistral.ai/v1', defaultModel: 'mistral-small-latest', models: [], category: 'labs', recommended: true, requiresConfiguration: false, source: 'curated' },
  { id: 'xai', name: 'xAI (Grok)', protocol: 'openai-compatible', baseUrl: 'https://api.x.ai/v1', defaultModel: 'grok-4', models: ['grok-4', 'grok-3-mini'], category: 'labs', recommended: true, requiresConfiguration: false, source: 'curated' },
  { id: 'groq', name: 'Groq', protocol: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1', defaultModel: 'llama-3.3-70b-versatile', models: [], category: 'fast-inference', recommended: true, requiresConfiguration: false, source: 'curated' },
  { id: 'cerebras', name: 'Cerebras', protocol: 'openai-compatible', baseUrl: 'https://api.cerebras.ai/v1', defaultModel: 'gpt-oss-120b', models: [], category: 'fast-inference', recommended: true, requiresConfiguration: false, source: 'curated' },
  { id: 'together', name: 'Together AI', protocol: 'openai-compatible', baseUrl: 'https://api.together.xyz/v1', defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', models: [], category: 'fast-inference', recommended: true, requiresConfiguration: false, source: 'curated' },
  { id: 'fireworks', name: 'Fireworks AI', protocol: 'openai-compatible', baseUrl: 'https://api.fireworks.ai/inference/v1', defaultModel: 'accounts/fireworks/models/llama-v3p3-70b-instruct', models: [], category: 'fast-inference', recommended: true, requiresConfiguration: false, source: 'curated' },
  { id: 'deepinfra', name: 'DeepInfra', protocol: 'openai-compatible', baseUrl: 'https://api.deepinfra.com/v1/openai', defaultModel: 'meta-llama/Llama-3.3-70B-Instruct', models: [], category: 'fast-inference', recommended: false, requiresConfiguration: false, source: 'curated' },
  { id: 'cohere', name: 'Cohere', protocol: 'custom', baseUrl: 'https://api.cohere.com', defaultModel: 'command-a-03-2025', models: [], category: 'labs', recommended: true, requiresConfiguration: true, source: 'curated', note: 'Cohere uses a native chat schema (not OpenAI-compatible).' },
  { id: 'perplexity', name: 'Perplexity', protocol: 'openai-compatible', baseUrl: 'https://api.perplexity.ai', defaultModel: 'sonar', models: ['sonar', 'sonar-pro'], category: 'fast-inference', recommended: false, requiresConfiguration: false, source: 'curated' },
  { id: 'nvidia', name: 'NVIDIA NIM', protocol: 'openai-compatible', baseUrl: 'https://integrate.api.nvidia.com/v1', defaultModel: 'meta/llama-3.3-70b-instruct', models: [], category: 'cloud', recommended: false, requiresConfiguration: false, source: 'curated' },
  { id: 'azure-openai', name: 'Azure OpenAI', protocol: 'azure-openai', baseUrl: '', defaultModel: '', models: [], category: 'cloud', recommended: true, requiresConfiguration: true, source: 'curated', note: 'Set your Azure resource endpoint (https://<resource>.openai.azure.com) and deployment name.' },
  { id: 'amazon-bedrock', name: 'AWS Bedrock', protocol: 'aws-bedrock', baseUrl: '', defaultModel: '', models: [], category: 'cloud', recommended: false, requiresConfiguration: true, source: 'curated', note: 'Requires AWS SigV4 credentials (Local Adapter interface — not bundled in this build).' },
  { id: 'google-vertex', name: 'Google Vertex AI', protocol: 'google-vertex', baseUrl: '', defaultModel: '', models: [], category: 'cloud', recommended: false, requiresConfiguration: true, source: 'curated', note: 'Requires GCP service-account access tokens (Local Adapter interface — not bundled in this build).' },
  { id: 'cloudflare-workers-ai', name: 'Cloudflare Workers AI', protocol: 'openai-compatible', baseUrl: 'https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/ai/v1', defaultModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', models: [], category: 'cloud', recommended: false, requiresConfiguration: true, source: 'curated', note: 'Replace ${CLOUDFLARE_ACCOUNT_ID} in the Base URL with your account id.' },
  { id: 'huggingface', name: 'Hugging Face Inference Providers', protocol: 'openai-compatible', baseUrl: 'https://router.huggingface.co/v1', defaultModel: 'meta-llama/Llama-3.3-70B-Instruct', models: [], category: 'fast-inference', recommended: false, requiresConfiguration: false, source: 'curated' },
  { id: 'siliconflow', name: 'SiliconFlow', protocol: 'openai-compatible', baseUrl: 'https://api.siliconflow.cn/v1', defaultModel: 'deepseek-ai/DeepSeek-V3', models: [], category: 'fast-inference', recommended: false, requiresConfiguration: false, source: 'curated' },
  { id: 'modelscope', name: 'ModelScope', protocol: 'openai-compatible', baseUrl: 'https://api-inference.modelscope.cn/v1', defaultModel: 'Qwen/Qwen3-235B-A22B', models: [], category: 'fast-inference', recommended: false, requiresConfiguration: false, source: 'curated' },
  { id: 'novita', name: 'Novita AI', protocol: 'openai-compatible', baseUrl: 'https://api.novita.ai/v3/openai', defaultModel: 'deepseek/deepseek-v3', models: [], category: 'fast-inference', recommended: false, requiresConfiguration: false, source: 'curated' },
  { id: 'sambanova', name: 'SambaNova', protocol: 'openai-compatible', baseUrl: 'https://api.sambanova.ai/v1', defaultModel: 'Meta-Llama-3.3-70B-Instruct', models: [], category: 'fast-inference', recommended: false, requiresConfiguration: false, source: 'curated' },
  { id: 'nebius', name: 'Nebius AI Studio', protocol: 'openai-compatible', baseUrl: 'https://api.studio.nebius.ai/v1', defaultModel: 'deepseek-ai/DeepSeek-V3', models: [], category: 'fast-inference', recommended: false, requiresConfiguration: false, source: 'curated' },
  { id: 'chutes', name: 'Chutes', protocol: 'openai-compatible', baseUrl: 'https://llm.chutes.ai/v1', defaultModel: 'deepseek-ai/DeepSeek-V3-0324', models: [], category: 'fast-inference', recommended: false, requiresConfiguration: false, source: 'curated' },
  { id: 'ollama', name: 'Ollama', protocol: 'openai-compatible', baseUrl: 'http://localhost:11434/v1', defaultModel: 'llama3.2', models: [], category: 'local', recommended: true, requiresConfiguration: false, local: true, source: 'curated' },
  { id: 'lmstudio', name: 'LM Studio', protocol: 'openai-compatible', baseUrl: 'http://localhost:1234/v1', defaultModel: 'local-model', models: [], category: 'local', recommended: true, requiresConfiguration: false, local: true, source: 'curated' },
  { id: 'vllm', name: 'vLLM', protocol: 'openai-compatible', baseUrl: 'http://localhost:8000/v1', defaultModel: '', models: [], category: 'local', recommended: false, requiresConfiguration: false, local: true, source: 'curated' },
  { id: 'llamacpp', name: 'llama.cpp server', protocol: 'openai-compatible', baseUrl: 'http://localhost:8080/v1', defaultModel: '', models: [], category: 'local', recommended: false, requiresConfiguration: false, local: true, source: 'curated' },
  { id: 'localai', name: 'LocalAI', protocol: 'openai-compatible', baseUrl: 'http://localhost:8080/v1', defaultModel: '', models: [], category: 'local', recommended: false, requiresConfiguration: false, local: true, source: 'curated' },
  { id: 'jan', name: 'Jan', protocol: 'openai-compatible', baseUrl: 'http://localhost:1337/v1', defaultModel: '', models: [], category: 'local', recommended: false, requiresConfiguration: false, local: true, source: 'curated' },
  { id: 'freepi', name: 'Freepi (community relay)', protocol: 'openai-compatible', baseUrl: '', defaultModel: '', models: [], category: 'free-relays', recommended: false, requiresConfiguration: true, source: 'curated', note: 'Community relay — confirm the endpoint and key from your own dashboard before use.' },
  { id: '100mseek', name: '100M Seek (community relay)', protocol: 'openai-compatible', baseUrl: '', defaultModel: '', models: [], category: 'free-relays', recommended: false, requiresConfiguration: true, source: 'curated', note: 'Community relay — confirm the endpoint and key from your own dashboard before use.' }
]

const OPENAI_COMPAT_IDS = new Set(['openrouter', 'openai', 'deepseek', 'mistral', 'xai', 'groq', 'cerebras', 'together', 'fireworks', 'deepinfra', 'perplexity', 'nvidia', 'huggingface', 'siliconflow', 'modelscope', 'novita', 'sambanova', 'nebius', 'chutes'])
const ANTHROPIC_IDS = new Set(['anthropic'])
const GEMINI_IDS = new Set(['google'])

function inferProtocol(provider) {
  const id = provider.id
  const npm = String(provider.npm || '')
  if (ANTHROPIC_IDS.has(id)) return 'anthropic-messages'
  if (GEMINI_IDS.has(id)) return 'google-gemini'
  if (id === 'azure' || id === 'azure-openai') return 'azure-openai'
  if (id === 'amazon-bedrock' || id === 'bedrock') return 'aws-bedrock'
  if (id === 'google-vertex' || id === 'vertex') return 'google-vertex'
  if (npm.includes('anthropic')) return 'anthropic-messages'
  if (npm.includes('google-vertex')) return 'google-vertex'
  if (npm.includes('@ai-sdk/google')) return 'google-gemini'
  if (npm.includes('azure')) return 'azure-openai'
  if (npm.includes('bedrock')) return 'aws-bedrock'
  if (npm.includes('openai-compatible') || npm === '@ai-sdk/openai' || npm.includes('openai')) return 'openai-compatible'
  return 'custom'
}

const ROUTER_HINTS = ['router', 'openrouter', 'gateway', 'requesty', 'unify', 'portkey', 'helicone', 'litellm', 'aigateway', 'ai-gateway', 'merge', 'pydantic', 'cloudflare-gateway', 'vercel', 'ai-router', 'llm-router']
const FAST_HINTS = ['groq', 'cerebras', 'together', 'fireworks', 'deepinfra', 'novita', 'sambanova', 'nebius', 'chutes', 'hyperbolic', 'baseten', 'replicate', 'fal', 'siliconflow', 'perplexity', 'friendli', 'kluster', 'inference', 'targon', 'atlascloud', 'io-net', 'morph', 'upstage']
const CLOUD_HINTS = ['azure', 'bedrock', 'vertex', 'cloudflare', 'watsonx', 'alibaba', 'baidu', 'huawei', 'volcengine', 'dashscope', 'tencent', 'oracle', 'ibm', 'snowflake', 'databricks', 'nvidia', 'huggingface', 'modelscope', 'scaleway', 'ovh', 'cloud']
const LOCAL_HINTS = ['ollama', 'lmstudio', 'lm-studio', 'llama', 'vllm', 'localai', 'local', 'jan', 'llamafile', 'mlx', 'docker', 'text-generation-webui', 'oobabooga', 'sglang', 'kobold']
const RELAY_HINTS = ['relay', 'free', 'proxy', 'mirror', 'chatanywhere', 'gpt4free', 'pollinations']
const LAB_HINTS = ['openai', 'anthropic', 'google', 'deepseek', 'mistral', 'xai', 'cohere', 'meta', 'moonshot', 'zhipu', 'z-ai', 'minimax', 'qwen', 'alibaba', 'baidu', 'bytedance', 'tencent', 'upstage', 'ai21', 'reka', 'liquid', 'inflection', 'nous', 'stepfun', '01-ai', 'yi', 'kimi', 'cortecs', 'amazon', 'nvidia', 'microsoft', 'apple', 'ibm']

function categorize(id, name, isLocalUrl = false) {
  const key = (id + ' ' + name).toLowerCase()
  // Only genuinely local runtimes (localhost/127.0.0.1 base URL) belong in the Local tab.
  if (isLocalUrl) return 'local'
  if (ROUTER_HINTS.some((h) => key.includes(h))) return 'routers'
  if (FAST_HINTS.some((h) => key.includes(h))) return 'fast-inference'
  if (CLOUD_HINTS.some((h) => key.includes(h))) return 'cloud'
  if (RELAY_HINTS.some((h) => key.includes(h))) return 'free-relays'
  if (LAB_HINTS.some((h) => key.includes(h))) return 'labs'
  return 'cloud'
}

function pickModels(models) {
  if (!models || typeof models !== 'object') return []
  const entries = Object.entries(models)
  const chat = entries.filter(([, m]) => {
    const id = String(m?.id || '').toLowerCase()
    if (/(embed|whisper|tts|speech|audio|image|dall|moderation|rerank|ocr|transcri|realtime)/.test(id)) return false
    return m?.tool_call !== false
  })
  const pool = chat.length ? chat : entries
  return pool
    .slice(0, 12)
    .map(([key, m]) => String(m?.id || key))
    .filter(Boolean)
}

function pickDefaultModel(models, ids) {
  const list = pickModels(models)
  const preferred = list.find((id) => /(sonnet|opus|gpt-5|gpt-4\.1|gpt-4o|deepseek|gemini-2\.5|gemini-2\.0|llama-3\.3|llama-4|qwen3|mistral-large|grok|command-a|kimi|glm)/i.test(id))
  return preferred || ids[0] || ''
}

async function main() {
  const response = await fetch('https://models.dev/api.json')
  if (!response.ok) throw new Error(`models.dev returned ${response.status}`)
  const data = await response.json()
  const catalog = new Map()
  for (const curated of CURATED) catalog.set(curated.id, curated)

  let added = 0
  for (const [rawId, provider] of Object.entries(data)) {
    const id = String(rawId).toLowerCase()
    if (catalog.has(id)) {
      // Keep curated entry but fill missing example models from the registry.
      const entry = catalog.get(id)
      const models = pickModels(provider.models)
      if (models.length && !entry.models?.length) {
        entry.models = models
        if (!entry.defaultModel) entry.defaultModel = pickDefaultModel(provider.models, models)
      }
      continue
    }
    const name = typeof provider.name === 'string' && provider.name.trim() ? provider.name : id
    const api = typeof provider.api === 'string' && provider.api.trim() ? provider.api.trim() : ''
    const protocol = inferProtocol(provider)
    const models = pickModels(provider.models)
    const needsTemplate = api.includes('${')
    const unsupported = protocol === 'custom' || protocol === 'aws-bedrock' || protocol === 'google-vertex' || !api
    const requiresConfiguration = needsTemplate || unsupported
    const entry = {
      id,
      name,
      protocol: unsupported && protocol === 'custom' ? 'custom' : protocol,
      baseUrl: api,
      defaultModel: pickDefaultModel(provider.models, models),
      models,
      docUrl: typeof provider.doc === 'string' ? provider.doc : undefined,
      envVars: Array.isArray(provider.env) ? provider.env.filter((v) => typeof v === 'string').slice(0, 4) : [],
      category: categorize(id, name, /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])/i.test(api)),
      recommended: false,
      requiresConfiguration,
      ...(categorize(id, name, /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])/i.test(api)) === 'local' ? { local: true } : {}),
      source: 'models.dev',
      ...(unsupported && protocol === 'custom' ? { note: 'Native non-OpenAI schema — use a compatible base URL/relay or a custom endpoint if it exposes an OpenAI-compatible API.' } : {}),
      ...(protocol === 'aws-bedrock' || protocol === 'google-vertex' ? { note: 'Requires cloud credentials — Local Adapter interface.' } : {})
    }
    if (entry.baseUrl && !/^https?:\/\//.test(entry.baseUrl)) {
      entry.note = entry.note || 'Set the Base URL from your provider dashboard (template placeholder in registry).'
      entry.baseUrl = ''
      entry.requiresConfiguration = true
    } else if (!entry.baseUrl) {
      entry.requiresConfiguration = true
    }
    catalog.set(id, entry)
    added += 1
  }

  // Drop entries with no usable base URL unless they are explicitly marked requiresConfiguration.
  const list = [...catalog.values()].sort((a, b) => {
    if (a.recommended !== b.recommended) return a.recommended ? -1 : 1
    if ((a.id === 'tokenrouter')) return -1
    if ((b.id === 'tokenrouter')) return 1
    return a.name.localeCompare(b.name)
  })
  const stats = {
    total: list.length,
    curated: list.filter((p) => p.source === 'curated').length,
    modelsDev: list.filter((p) => p.source === 'models.dev').length,
    requiresConfiguration: list.filter((p) => p.requiresConfiguration).length,
    verified: list.filter((p) => !p.requiresConfiguration).length,
    byProtocol: list.reduce((acc, p) => { acc[p.protocol] = (acc[p.protocol] || 0) + 1; return acc }, {}),
    byCategory: list.reduce((acc, p) => { acc[p.category] = (acc[p.category] || 0) + 1; return acc }, {})
  }
  await mkdir(resolve(output, '..'), { recursive: true })
  await writeFile(output, JSON.stringify({ version: 1, generatedFrom: 'models.dev/api.json + curated', stats, providers: list }, null, 0) + '\n')
  console.log(JSON.stringify(stats, null, 1))
  console.log(`wrote ${list.length} providers (${(JSON.stringify(list).length / 1024).toFixed(0)} KB) to ${output}`)
  console.log('added from models.dev:', added)
}
main().catch((error) => { console.error(error); process.exit(1) })