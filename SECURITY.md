# Security

Open Synapse holds personal things: your conversations, what it remembers about you, your journal, your images.
This page is how to run it safely and what it does to protect you.

## The safe setup (what you get by default)

- **It only listens on this machine** (`server.host: 127.0.0.1`). Nothing else on your network can reach it.
- **Reach it from your phone with Tailscale**: `tailscale serve --bg 8080` gives a private HTTPS address that only
  your own devices can open. No ports are opened on your router, and traffic is encrypted end to end.
- **Sign-ups are closed.** The first account (the one `synapse setup` creates) can always be made; after that nobody
  else can register unless you set `auth.allowRegistration: true`.
- **Your files are private.** `~/.open-synapse` and its `data/` folder are readable by your user only; `.env`
  (secrets) and `remotes.json` (saved sign-ins) are mode 600.

## If you expose it more widely

- **Your whole network** (`server.host: 0.0.0.0`, or setup option 3): anyone on that network can reach the sign-in
  page, and traffic is plain HTTP, so passwords and messages cross the network unencrypted. Only do this on a
  network you trust. Prefer Tailscale.
- **The internet** (Cloudflare Tunnel, a reverse proxy): always use HTTPS, keep sign-ups closed, use a long
  password. Rate limits slow down password guessing, but a strong password is what actually stops it.
- **Docker** publishes the port on `127.0.0.1` only. Changing the compose file to publish on all interfaces has the
  same consequences as `0.0.0.0` above.

## What it does to protect you

| Area | Protection |
|---|---|
| Passwords | bcrypt (cost 12); 8 to 72 bytes; never stored or logged in plain text |
| Sign-in | JWT (HS256 only) with a 32+ character secret; `synapse passwd` and "log out everywhere" revoke every existing token |
| Guessing | 10 failed sign-ins per account per 15 minutes (and 50 per address); sign-in takes the same time whether or not an account exists |
| Isolation | every query is scoped to the signed-in user; images, memories, journal, chats and pending replies can't be read across accounts |
| Web app | strict Content-Security-Policy (no inline or external scripts, no external images), no framing, `nosniff`, no referrer; it only loads your own images, fetched with your token in a header, never in a URL |
| Requests | 1 MB limit on everything except signed-in document uploads (`files.maxUploadMb`, default 20 MB) |
| Untrusted content | web search results are passed to the model marked as untrusted data; memory can only be changed when your own message asks for it, so a web page can't plant or erase "facts" about you |
| Installer | installs into your home folder without sudo; Node is checksum-verified against nodejs.org |

## Things to know

- **The model sees what you tell it.** If your inference endpoint is a hosted service (OpenRouter, OpenAI...), your
  messages and recalled memories go to that service. For full privacy, run the model yourself.
- **Images and search** go to the services you configure (your ComfyUI, OpenRouter, Brave...).
- **Backups:** everything is in `~/.open-synapse` (or your Postgres). Back it up; treat the backup as private.
- **Logs** (`~/.open-synapse/logs/`) record tool calls and errors, which can include parts of messages. They are
  private to your user like the rest of the folder.

## Reporting a vulnerability

Please report security problems privately (GitHub Security Advisories on this repository) rather than in a
public issue. Include what you found and how to reproduce it.
