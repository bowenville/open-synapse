# Open Synapse

```
   ___  _   ___ ___ ___ ___ ___    _   ___ _  _
  | _ \/_\ | _ \ __| _ \ _ ) _ \  /_\ |_ _| \| |
  |  _/ _ \|  _/ _||   / _ \   / / _ \ | || .` |
  |_|/_/ \_\_| |___|_|_\___/_|_\/_/ \_\___|_|\_|
    ___  ___ ___ _  _   _____   ___  _   _   ___  ___ ___ 
   / _ \| _ \ __| \| | / __\ \ / / \| | /_\ | _ \/ __| __|
  | (_) |  _/ _|| .` | \__ \\ V /| .` |/ _ \|  _/\__ \ _| 
   \___/|_| |___|_|\_| |___/ |_| |_|\_/_/ \_\_|  |___/___|
```

A self-hosted AI assistant server that **remembers**. Point it at any model you run (or rent), and every
user gets a private, long-term memory that carries across conversations and can be **corrected**.

- **Bring your own model.** Any OpenAI-compatible endpoint: Ollama, llama.cpp, vLLM, LM Studio, OpenRouter, OpenAI.
- **Long-term memory per user.** Conversations are embedded and recalled when relevant, ranked by similarity and recency.
- **Corrections that stick.** Tell it a remembered fact is wrong, and the old memories that state it stop being
  recalled. They're kept as history, not deleted.
- **Tools:** web search (Brave or SearXNG), image generation (ComfyUI, OpenRouter image models or an OpenAI-style images API),
  document upload (PDF/text becomes searchable memory), and text files the assistant saves for you.
- **Photos:** ask about a photo ("what plant is this?") with any model that takes images, and edit photos
  ("make the sky a sunset") through the same image providers.
- **Optional extras:** translation, and speech (read replies aloud) through any OpenAI-compatible speech server
  such as Kokoro-FastAPI.
- **No extra services by default.** SQLite for data *and* vectors, plus an in-process embedding model. Postgres and
  Qdrant are drop-in options when you outgrow it.
- **Use it anywhere:** a terminal chat (`synapse chat`), a small web app, and a plain JSON/SSE API for your own clients.

Open Synapse comes from the makers of **PaperBrain**. It is a smaller, separate server written for self-hosting, not the
code that runs the hosted PaperBrain service. Use it from the terminal or the built-in web app, or point the
PaperBrain iPhone app at your own server (this [needs HTTPS](#using-it-from-your-phone)):

[**Download PaperBrain on the App Store**](https://apps.apple.com/us/app/paperbrain-ai/id6771600487)

This is version 0.1, an early release. See [What isn't included yet](#what-isnt-included-yet).

## Requirements

- **A computer to run it on:** Linux (x64 or arm64) or macOS. On Windows, use Docker.
- **A chat model.** Open Synapse does not include one. Run it yourself ([Ollama](https://ollama.com), llama.cpp,
  LM Studio, vLLM) or use a hosted one (OpenRouter, OpenAI, Together, Groq, any OpenAI-compatible API). It should
  support tool calling, or web search, images and saving files from chat won't work.
- **Node 22.13 or newer.** The one-line installer downloads its own copy if yours is missing or older. Docker needs no Node.
- **Disk space:** about 1.5 GB, or 2.5 GB with Docker.
- **Internet access for the install,** and once more on first use to download the embedding model (~140 MB).
- **For the iPhone app:** an HTTPS address for your server. [Tailscale](https://tailscale.com) is the simplest way.

## Quick start

### One line (Linux and macOS)

```bash
curl -fsSL https://raw.githubusercontent.com/bowenville/open-synapse/main/install.sh | sh
```

That's all. The installer:

1. uses your Node if it's 22.13+, otherwise downloads its own copy into `~/.open-synapse/node` (no sudo,
   your system is left alone),
2. installs Open Synapse into `~/.open-synapse/app` and puts the `synapse` command in `~/.local/bin`,
3. runs `synapse setup` (9 short sections: model, photos, images, speech, search, storage, name, your login, phone access),
4. offers to run it in the background and start it at boot.

Then just: `synapse chat` (terminal) or open http://localhost:8080 (web app). Run the same line again to update;
your config and data are kept. It needs only `curl` and `tar`.

Want plain `synapse chat` on this machine to talk to a server elsewhere (another box, or a PaperBrain backend)?
`synapse login home http://that-box:8080 --default`. See [Talking to another server](#talking-to-another-server).

### Other ways to install

#### With Node yourself

**Prerequisites:** git, curl and **Node 22.13 or newer**. Check with `node --version`.
On a fresh Ubuntu/Debian: `sudo apt-get update && sudo apt-get install -y git curl`.
Many Linux distributions ship an older Node (Ubuntu 24.04's `apt install nodejs` gives 18, which won't work).
Get a current one from [nodejs.org](https://nodejs.org) or with nvm:

```bash
curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
. ~/.nvm/nvm.sh          # or open a new terminal (scripts and ssh one-liners need this line)
nvm install 22
```

```bash
git clone https://github.com/bowenville/open-synapse.git && cd open-synapse
npm install
npm link                 # puts `synapse` on your PATH (with a system-wide Node you may need: sudo npm link)
synapse setup            # 9 short sections: model, photos, images, speech, search, storage, name, your login, phone access
synapse doctor           # checks every connection with a real request
synapse chat             # talk to it in the terminal
synapse serve            # web app + API on http://localhost:8080
```

`setup` writes everything to **`~/.open-synapse/`** (set `SYNAPSE_HOME` to use another folder):

```
~/.open-synapse/
  config.yaml     every setting, commented. Edit it any time.
  .env            secrets: JWT_SECRET, API keys (mode 600)
  data/           database, generated images, embedding model cache
```

The first `doctor`, `chat` or `serve` downloads the embedding model (~140 MB, once).
Forgot a password? `synapse passwd you@example.com`.

#### With Docker

```bash
git clone https://github.com/bowenville/open-synapse.git && cd open-synapse
mkdir -p synapse-home                         # your config and data live here, owned by you
docker compose run --rm synapse setup         # 9 short sections (builds the image the first time)
docker compose up -d                          # web app + API on http://localhost:8080
docker compose exec synapse synapse doctor    # check everything
docker compose exec synapse synapse chat      # talk to it in the terminal
```

- **Port 8080 already in use?** Put `SYNAPSE_PORT=8093` in a file named `.env` next to `docker-compose.yml`
  (so every later `docker compose` command uses it), then `docker compose up -d` and open http://localhost:8093.
  Inside the container it is still port 8080; don't use setup's `--port` in Docker.
- **Your model server is on this machine?** Inside the container `localhost` is the container itself. Use
  `http://host.docker.internal:11434/v1` (Ollama) or the machine's LAN address. Setup suggests this for you.
- **Files** are written as your user (UID 1000 by default; if yours differs: `UID=$(id -u) GID=$(id -g) docker compose ...`).
- **Stop / update / remove:** `docker compose down` · `git pull && docker compose up -d --build` ·
  `docker compose down --rmi local && rm -rf synapse-home` (deletes all your data).
- Images made in the terminal are saved under `./synapse-home/data/images/<account id>/`.
- Setup without questions works too: `docker compose run --rm synapse setup --yes --base-url ... --email ... --password ...`
- Forgot a password? `docker compose exec synapse synapse passwd you@example.com`.

### Setup without questions

Every setup question has a flag, and `--yes` asks nothing (good for scripts and servers). `synapse setup --help` lists them:

```bash
synapse setup --yes --base-url http://localhost:11434/v1 --model qwen3:8b \
  --images comfyui --comfyui-url http://localhost:8188 \
  --email me@example.com --password 'a-long-password'
```

After changing the config (setup again, or editing `config.yaml`), restart the server: `synapse service restart`,
or stop and start `synapse serve` (Docker: `docker compose restart`).

With `--yes` an existing config is kept unless you add `--force` (the old `config.yaml` and `.env` are kept as `.bak`).
If you pass `--email`/`--password` for an account that already exists, its password is not changed: use `synapse passwd`.

### Changing settings later

`synapse configure <part>` asks the setup questions for just that part and changes only those lines of
`config.yaml` (your comments and hand edits stay; the old file is kept as `config.yaml.bak`). If the
background service is installed it is restarted, so the change is live.

```bash
synapse configure model      # switch provider or model (also checks the new model can read photos)
synapse configure photos     # pick a model on the same server that reads images
synapse configure images     # image provider, model, ComfyUI photo-edit workflow
synapse configure voice      # speech server and default voice
synapse configure search     # web search
synapse configure signups    # let others create accounts, or not
synapse configure name       # what the assistant is called
```

## The terminal

```
synapse chat                        interactive chat, streaming, with memory and tools
synapse chat -q "what do you know about me?"     one question, one answer (good for scripts)
synapse chat --user other@example.com            use a different account
```

The terminal uses the account you created in setup, so it shares one memory with the web app and your phone.

Inside `synapse chat`:

| Command | |
|---|---|
| `/new` | new conversation (long-term memory stays) |
| `/memories [n]` | latest memories, with ids |
| `/search <text>` | search memory |
| `/remember <fact>` | save a fact |
| `/correct <wrong> => <right>` | fix a remembered fact |
| `/forget <id>` | delete one memory |
| `/image <prompt>` | generate an image (prints where it was saved; can take a minute or two on a home GPU) |
| `/exit` | quit |

**End-to-end test** against a running server: `synapse smoke` (add `--image`, and `--app` for the iPhone app's API).
It makes a throwaway account, checks memory, recall across conversations and correction, and always deletes it.
In Docker: `docker compose exec synapse synapse smoke`.

### Talking to another server

The same terminal chat can connect to any other Open Synapse, or a PaperBrain backend, over the network:

```bash
synapse login home http://192.168.1.20:8080      # sign in once (email + password); token saved in ~/.open-synapse/remotes.json
synapse chat --server home                       # chat there: that server's memory, tools and images
synapse chat --server home -q "what's on my list today?"
synapse servers                                  # list saved servers;  synapse logout home  to forget one
```

Images made on the other server are downloaded to `~/.open-synapse/downloads/<name>/`.

**Background service:** `synapse service install` runs the server at boot (systemd user service on Linux,
launchd on macOS); `synapse service status | logs | restart | uninstall`.

Other commands: `synapse doctor --image` (also makes a test image), `synapse reindex`, `synapse config`
(shows the active settings with secrets hidden).

## Configuration

`config.yaml` explains every setting inline; [`config.example.yaml`](config.example.yaml) is a full copy. In short:

| Section | What it sets |
|---|---|
| `inference` | the chat model: `baseUrl` (ends in `/v1`), `model`, key in `LLM_API_KEY` |
| `embeddings` | `local` (in-process, default) or `endpoint` (your server's `/v1/embeddings`) |
| `database` | `sqlite:data/synapse.db` (default) or `postgres://...` |
| `memory` | `store: sqlite` (default) or `qdrant`; `topK`, `minScore`, `halfLifeDays` |
| `images` | `none`, `comfyui` (your ComfyUI + a workflow), `openrouter` (e.g. `google/gemini-2.5-flash-image`), or `openai`; `editWorkflow` for ComfyUI photo edits |
| `vision` | reading photos: `enabled: auto` asks your model server; `model` names a separate vision model |
| `voice` | speech: `ttsUrl` of an OpenAI-compatible `/v1/audio/speech` server (off when empty) |
| `search` | `none`, `brave` (key in `BRAVE_API_KEY`) or `searxng` |
| `assistant` | `name`, `systemPrompt`, `historyTurns` |
| `server`, `auth` | port, CORS, open/closed registration |

Any value can be `"env:NAME"` to read it from the environment. Overrides: `PORT`, `DATABASE_URL`,
`LLM_BASE_URL`, `LLM_MODEL`, `COMFYUI_URL`, `TTS_URL`, `SYNAPSE_HOME`, `SYNAPSE_CONFIG`.

### Image workflows (ComfyUI)

In ComfyUI, build a workflow, enable dev mode, **Save (API Format)**, and put these placeholders in the node
inputs: `{{prompt}}` `{{negative}}` `{{seed}}` `{{width}}` `{{height}}` `{{checkpoint}}`.
Save it next to your config and point `images.workflow` at it. The bundled `workflows/sdxl-basic.json` works
with any SDXL checkpoint. Flux, Qwen-Image or anything else ComfyUI runs only needs a different workflow file.

For **photo editing** with ComfyUI, save a second workflow that loads the photo with a `LoadImage` node whose
`image` input is `{{image}}`, and uses `{{prompt}}` for the instruction; set `images.editWorkflow` to it.
OpenRouter and OpenAI image models edit with no extra setup.

### Changing the embedding model or the memory store

The `memories` table is the source of truth, and vectors can always be rebuilt from it: `synapse reindex`.

## Using it from your phone

Open Synapse works on its own (terminal, web app, API). For the full experience on iPhone, install
[PaperBrain from the App Store](https://apps.apple.com/us/app/paperbrain-ai/id6771600487) and point it at your server:

1. **Give the server an HTTPS address.** Install [Tailscale](https://tailscale.com/download) on the server and the phone,
   signed in to the same Tailscale account. On the server run `tailscale serve --bg 8080` (on Linux, put `sudo` in front).
   The first time, it may give you a link to turn on HTTPS for your account. `tailscale serve status` shows the address:
   `https://<machine>.<tailnet>.ts.net`. Only devices on your Tailscale network can open it.
2. **Check it from the phone.** With Tailscale on, open that address in Safari. You should see the Open Synapse sign-in page.
3. **Sign in to the app once with a regular PaperBrain account.** App version 2.1 only shows the server setting after you
   sign in, so a new user has to create a free account first. You don't need a paid plan.
4. **Switch servers.** On the Chat tab, tap the **...** button, then **Settings**. Under **Backend**, set **Connection** to
   **Self-Hosted** and paste the address into **Server URL**.
5. **Sign in to your own server.** The app should go back to its sign-in screen. If it doesn't, scroll down in Settings and
   tap **Sign Out**. The small address at the bottom of the sign-in screen should now be yours. Use the email and password
   you made in `synapse setup`, not your PaperBrain account.

What works through the app: sign-in with email, streaming chat, long-term memory (including
"clear memory"), photos (ask about one, or edit it), image generation and the gallery, file upload with a
summary, saved files, translation, the journal, usage, and delivery of replies that arrive while the app is
closed. With `voice.ttsUrl` set, the app can also read replies aloud and speak translations.

What doesn't work through the app: books, agents, shopping, the meeting recorder and phone notifications. The app still
shows some of their buttons, and those will fail on an Open Synapse server. The app's **Server Config** screen can't change
this server's settings yet; use `synapse configure` on the server.

`node scripts/app-compat.mjs http://localhost:8080` replays the app's launch and chat sequence as a check.

## What isn't included yet

- **A chat model.** Bring your own (see [Requirements](#requirements)).
- **Meeting recorder, shopping, agents and books.** These are part of the hosted PaperBrain service only.
- **Phone notifications.** Replies that finish while the app is closed are delivered the next time you open it.
- **Changing server settings from the iPhone app.** Use `synapse configure` or edit `config.yaml`.
- **Speech to text.** Reading replies aloud works with a speech server you supply.
- **A Windows installer.** Use Docker there.

## How memory works

1. After each reply, the exchange is stored as text and embedded.
2. On each new message, the closest memories are found, ranked by `similarity / (1 + age / halfLifeDays)`, and
   given to the model in time order, labeled with their dates.
3. The model can also call `search_memory`, `remember_fact` and `correct_memory`.
4. **Correction:** the model reads the candidate memories and picks the ones that *assert* the wrong fact (not
   ones that merely mention the topic or quote the correction). Those get `superseded_at`, are never recalled
   again, and a correction memory is added. Users can view and delete their memories in the web app or with the API.

Replies that only report a tool failure are not stored. Recalled later, they teach the model that its tools are broken.

## API

All endpoints take and return JSON, and need `Authorization: Bearer <token>` except register/login/health.

| Method | Path | |
|---|---|---|
| POST | `/api/auth/register` | `{ email, password, name? }` → `{ token, user }` |
| POST | `/api/auth/login` | `{ email, password }` → `{ token, user }` |
| POST | `/api/auth/logout-all` | invalidates every token for the user |
| GET / DELETE | `/api/me` | current user / delete account and all data |
| POST | `/api/chat` | `{ message, conversationId? }` → `{ reply, conversationId, images }` |
| POST | `/api/chat/stream` | same body, Server-Sent Events: `token`, `status`, `image`, `done`, `error` |
| GET | `/api/conversations` | list; `/api/conversations/:id/messages`; DELETE `/api/conversations/:id` |
| GET | `/api/memories` | `?limit&offset&all=1`; `/api/memories/search?q=` |
| POST | `/api/memories` | `{ text }` add a fact; `/api/memories/correct` `{ wrong, right }` |
| DELETE | `/api/memories/:id` | forget one memory |
| POST | `/api/images` | `{ prompt, width?, height? }` → `{ id, url }`; GET `/api/images/:id` (or `?token=`) |
| POST | `/api/documents` | raw file body, header `X-Filename`; GET lists uploads |
| GET | `/api/health` | which database, memory store, image and search providers are active |

## Security

Safe by default: it listens on this machine only, sign-ups close after your first account, the web app loads nothing
external, and your folder is private to you. Reach it from your phone with Tailscale. Read [SECURITY.md](SECURITY.md)
before exposing it to a network or the internet.

## License

[GNU Affero General Public License, version 3](LICENSE) (`AGPL-3.0-only`).
You can use, modify and self-host it freely. If you run a modified version as a service for other people, you must make your changes available to them under the same license.
