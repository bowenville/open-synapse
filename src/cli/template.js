// The config.yaml that `synapse setup` writes. Every setting is listed and explained, so the file
// doubles as the documentation. Secrets are never written here; they go to .env.
const q = (v) => (v === null || v === undefined ? 'null' : JSON.stringify(v));

export function configYaml(v) {
  return `# Open Synapse configuration
# Written by \`synapse setup\`. Edit freely; run \`synapse doctor\` to check it.
# Values like "env:NAME" are read from the environment or from .env in this folder.

# ── Model (chat) ────────────────────────────────────────────────────────────
# Any OpenAI-compatible endpoint. The URL must end in /v1.
#   Ollama      http://localhost:11434/v1
#   llama.cpp   http://localhost:8080/v1
#   LM Studio   http://localhost:1234/v1
#   OpenRouter  https://openrouter.ai/api/v1   (needs LLM_API_KEY in .env)
inference:
  baseUrl: ${q(v.baseUrl)}
  model: ${q(v.model)}
  apiKey: env:LLM_API_KEY
  temperature: 0.7
  maxToolRounds: 4          # tool calls (search, images, memory) allowed per reply
  timeoutMs: 180000
  contextWindow: null       # tokens; leave null to detect it (Ollama, OpenRouter)

# ── Embeddings (memory search) ──────────────────────────────────────────────
# local:    runs in-process, nothing else needed (downloads ~140 MB once)
# endpoint: use your model server's /v1/embeddings, e.g. Ollama with nomic-embed-text
#           (set baseUrl and model). Changing this later? Run \`synapse reindex\`.
embeddings:
  mode: local
  model: nomic-ai/nomic-embed-text-v1.5

# ── Database ────────────────────────────────────────────────────────────────
#   sqlite:data/synapse.db                     default, a single file in this folder
#   postgres://user:pass@host:5432/synapse     or "env:DATABASE_URL"
database:
  url: ${q(v.database)}

# ── Memory ──────────────────────────────────────────────────────────────────
# store: sqlite (vectors in the database, fine for personal use) or qdrant (+ qdrantUrl)
memory:
  store: ${q(v.memoryStore)}
  qdrantUrl: ${q(v.qdrantUrl)}
  topK: 8                   # memories given to the model per message
  minScore: 0.45            # similarity cut-off (0-1)
  halfLifeDays: 90          # a memory this old counts half as much as a new one

# ── Images ──────────────────────────────────────────────────────────────────
# provider: none | comfyui | openrouter | openai
# comfyui:    url = your ComfyUI; workflow is a "Save (API Format)" file using the placeholders
#             {{prompt}} {{negative}} {{seed}} {{width}} {{height}} {{checkpoint}}
# openrouter: model = an image model, e.g. google/gemini-2.5-flash-image; key in IMAGES_API_KEY
#             (can be the same OpenRouter key as LLM_API_KEY)
# openai:     url = an OpenAI-compatible /v1 base, model e.g. gpt-image-1, key in IMAGES_API_KEY
images:
  provider: ${q(v.imageProvider)}
  url: ${q(v.imageUrl)}
  model: ${q(v.imageModel)}
  apiKey: env:IMAGES_API_KEY
  workflow: workflows/sdxl-basic.json
  checkpoint: ${q(v.checkpoint)}
  width: 1024
  height: 1024
  # Photo editing. openrouter/openai: same model. comfyui: an edit workflow (API format) using
  # {{image}} (the photo) and {{prompt}} (the instruction). null = off.
  editWorkflow: ${q(v.editWorkflow ?? null)}

# ── Photos (reading them) ───────────────────────────────────────────────────
# Needs a model that takes images. auto asks your model server; set model to use a separate
# vision model on the same server when the chat model can't see.
vision:
  enabled: ${q(v.visionEnabled ?? 'auto')}             # auto | true | false
  model: ${q(v.visionModel ?? null)}

# ── Speech (read replies aloud, spoken translations) ────────────────────────
# Any OpenAI-compatible /v1/audio/speech server, e.g. Kokoro-FastAPI on port 8880. null = off.
voice:
  ttsUrl: ${q(v.ttsUrl ?? null)}
  model: kokoro
  defaultVoice: ${q(v.defaultVoice || 'af_heart')}

# ── Web search ──────────────────────────────────────────────────────────────
# provider: none | brave (key in BRAVE_API_KEY) | searxng (+ searxngUrl)
search:
  provider: ${q(v.searchProvider)}
  searxngUrl: ${q(v.searxngUrl)}

# ── Assistant ───────────────────────────────────────────────────────────────
assistant:
  name: ${q(v.name)}
  historyTurns: 12          # recent turns of the current chat sent with each message
  systemPrompt: >-
    You are a helpful personal assistant with long-term memory. Use what you
    remember about the user when it is relevant, and say so plainly when you
    do not know something.

# ── Web app / API server (\`synapse serve\`) ──────────────────────────────────
server:
  port: ${v.port}
  host: ${q(v.host || '127.0.0.1')}        # 127.0.0.1 = this machine only (works with Tailscale serve); 0.0.0.0 = your whole network
  corsOrigins: []           # e.g. ["https://my-app.example.com"] for a separate front end

# ── Terminal chat (\`synapse chat\`) ──────────────────────────────────────────
# The account the terminal uses, so it shares memory with the web app. Override with --user.
cli:
  user: ${q(v.cliUser)}

auth:
  allowRegistration: false  # the first account can always be made; set true to let others sign up
  tokenTtlDays: 30
`;
}
