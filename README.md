# Personal AI Workspace

A private assistant workspace with persistent conversations, user-approved memories, a text/Markdown knowledge base, and a small allowlisted tool set. Provider credentials stay on the API server. If a provider key is missing or rejected, chat returns an explicit error; the app does not substitute a fake response.

## First release scope

- Email/password accounts with Argon2 hashing, signed HTTP-only session cookies, CSRF checks, explicit CORS, per-process auth throttling, and an email-based password reset flow.
- Browser requests use the same-origin `/api` proxy by default; logout invalidates copied sessions, and account deletion requires password re-entry.
- Voice Assistant has its own page at `/voice` for dictation, spoken questions, and voice history. Conversations at `/` handles typed messages and document attachments.
- The Windows desktop build also has a separate background wake-phrase assistant for local file and document tasks. It uses Windows speech and a locally installed Ollama model; move, rename, and delete actions require spoken confirmation.
- User-scoped conversations and streaming text responses through NVIDIA hosted NIM Chat Completions.
- Memories are saved only when a user adds them; they can be reviewed, edited, and deleted.
- Text extraction for `.txt`, `.md`, `.pdf`, `.csv`, `.docx`, `.xlsx`, and `.pptx` uploads, with a 1 MiB default limit, chunk indexing, lexical search, and document source cards.
- Allowlisted calculator, time-zone, and document-search tools with schema validation, per-user enable controls, timeouts, and audit rows.
- Data export and account deletion.
- PostgreSQL schema migration, health endpoints, Docker Compose, strict TypeScript, and backend automated tests.

Semantic document search, web search, email/calendar integrations, background jobs, and mobile installation are not implemented or advertised as active.

## Architecture

See [docs/architecture.md](docs/architecture.md) for the component diagram, boundaries, scope, and assumptions. Security deployment steps are in [docs/security.md](docs/security.md). The current verification status is in [docs/verification.md](docs/verification.md).

## Requirements

- Docker Desktop with Docker Compose (recommended), or Python 3.11+, Node.js 20.9+, and PostgreSQL 17 for local development.
- Chat requires a configured provider and an available chat model. Voice and image generation require NVIDIA. Other account and document features work without the provider key.
- Windows PowerShell commands are shown below. Linux/macOS can use the equivalent shell commands.

## Quick start with Docker Compose

From the repository root in PowerShell:

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Edit `.env` and set a unique random `SECRET_KEY` (at least 32 characters). `POSTGRES_PASSWORD=assistant` is a local development default; production requires a random database password of at least 24 characters. Add credentials to server-only `NVIDIA_API_KEYS`, `OPENAI_API_KEYS`, `GOOGLE_API_KEYS`, `FREELLMAPI_API_KEYS`, `OMNIROUTE_API_KEYS`, or `ITERACOMPUTE_API_KEYS` (semicolon-separated pools; singular variables remain supported); do not put them in the web app environment. Keep `APP_ENV=development` for a local run.

For IteraCompute, set `ITERACOMPUTE_API_KEY` in the root `.env`. Test it with `uv run gust.py` (sends one chat request). After changing keys, restart the API or run `docker compose up -d --build api` and refresh the web app. Choose a chat model in Settings. The root `npm run dev` command starts only the web app.

To enable **Forgot password**, configure `SMTP_HOST`, `SMTP_USERNAME`, `SMTP_PASSWORD`, and `SMTP_FROM_EMAIL` in the root `.env`. The app sends through authenticated STARTTLS by default on port 587; use `SMTP_USE_SSL=true` and `SMTP_STARTTLS=false` for an implicit-TLS relay. Set `APP_PUBLIC_URL` to the exact app origin used in reset emails. Password reset stays unavailable until mail delivery is configured; the API returns a setup error without checking whether the entered email belongs to an account.

```powershell
docker compose up --build
```

Compose starts PostgreSQL, applies Alembic migrations, then starts FastAPI and Next.js. Open [http://localhost:3001](http://localhost:3001), create an account, and choose Settings & tools to inspect the models available to the configured API key. The API is available at [http://localhost:8000/docs](http://localhost:8000/docs). The browser uses a same-origin `/api` rewrite to the API container.

Stop the services and keep the database volume:

```powershell
docker compose down
```

`docker compose down -v` removes the PostgreSQL volume and permanently deletes its data.

## Local development without the web container

Start PostgreSQL separately and set `DATABASE_URL` in the root `.env`. For example, the Compose database can be used while the API and web app run on the host. If you changed `POSTGRES_PASSWORD`, update the password in `DATABASE_URL` to match:

```powershell
docker compose up -d db
Set-Location apps/api
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -e ".[dev]"
alembic upgrade head
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000 --limit-concurrency 40
```

In a second PowerShell window, create a frontend-only environment file. Do not copy the API `.env` file into the web app:

```powershell
Set-Location apps/web
@'
NEXT_PUBLIC_API_BASE_URL=/api
API_INTERNAL_URL=http://127.0.0.1:8000
'@ | Set-Content -Encoding utf8 .env.local
```

Then install and run the frontend:

```powershell
npm ci
npm run dev
```

The web app runs at [http://localhost:3001](http://localhost:3001) in development and production.

After installing the web dependencies, you can also run `npm run dev` from the repository root. This starts the web app only. Keep the API running separately on port 8000.

The root `.env` is read by the API. In local development, the browser calls the same-origin `/api` proxy, which forwards to `API_INTERNAL_URL`; this avoids direct browser-to-API CORS configuration. Do not put the NVIDIA key in `apps/web/.env.local`.

## Environment variables

| Variable | Purpose | Default |
| --- | --- | --- |
| `APP_ENV` | Runtime mode; production rejects the development secret and insecure cookies | `development` |
| `SECRET_KEY` | Signs session tokens; use a unique random value of 32+ characters | Development placeholder |
| `POSTGRES_PASSWORD` | Password used by the Compose PostgreSQL service and API connection; use a random hex value outside local development | `assistant` (development only) |
| `DATABASE_URL` | SQLAlchemy connection URL | Local PostgreSQL URL |
| `APP_PUBLIC_URL` | Trusted app origin used to build reset links; never derived from request headers | `http://localhost:3001` |
| `PASSWORD_RESET_TOKEN_TTL_MINUTES` | Lifetime of a password-reset link | `30` |
| `SMTP_HOST` / `SMTP_PORT` | Outbound mail relay | unset / `587` |
| `SMTP_USERNAME` / `SMTP_PASSWORD` | Authenticated SMTP credentials, stored only in the API environment | unset |
| `SMTP_FROM_EMAIL` | Sender address for password reset and password-change notices | unset |
| `SMTP_STARTTLS` / `SMTP_USE_SSL` | Select authenticated TLS mode; enable exactly one | `true` / `false` |
| `SMTP_TIMEOUT_SECONDS` | SMTP connection and delivery timeout | `10` |
| `NVIDIA_API_KEY(S)`, `OPENAI_API_KEY(S)`, `GOOGLE_API_KEY(S)`, `FREELLMAPI_API_KEY(S)`, `OMNIROUTE_API_KEY(S)`, `ITERACOMPUTE_API_KEY(S)` | Server-only keys; plural variables accept up to 10 semicolon-separated keys each. Models are listed by provider and account | unset |
| `FREELLMAPI_BASE_URL` | OpenAI-compatible FreeLLMAPI endpoint; defaults to local service | `http://127.0.0.1:31415/v1` |
| `OMNIROUTE_BASE_URL` | OpenAI-compatible OmniRoute gateway | `http://127.0.0.1:20128/v1` |
| `NVIDIA_BASE_URL` | NVIDIA API base URL | `https://integrate.api.nvidia.com/v1` |
| `NVIDIA_MODEL` | Default NVIDIA model ID; Settings & tools can choose another available model | `meta/muse-glimmer-30b` |
| `NVIDIA_ASR_URL` | NVIDIA hosted multilingual speech-to-text endpoint | NVIDIA Parakeet RNNT endpoint |
| `NVIDIA_TTS_BASE_URL` | NVIDIA hosted multilingual speech synthesis endpoint base | NVIDIA Magpie TTS endpoint |
| `API_CORS_ORIGINS` | Comma-separated explicit browser origins (a JSON string list is also accepted); wildcard origins are rejected | `http://localhost:3001,http://127.0.0.1:3001` |
| `API_ALLOWED_HOSTS` | Exact API Host header allowlist; no wildcard hosts | `localhost,127.0.0.1,api,testserver` |
| `AUTH_COOKIE_SECURE` | Set secure cookies; must be `true` in production (uses `__Host-` cookie names) | `false` |
| `AUTH_COOKIE_SAMESITE` | Cookie cross-site policy; production requires `strict` | `lax` |
| `MAX_UPLOAD_BYTES` | Maximum accepted upload size | `1048576` |
| `VOICE_MAX_UPLOAD_BYTES` | Maximum recorded WAV upload size | `2097152` |
| `MAX_CHAT_REQUESTS_PER_MINUTE` / `MAX_CHAT_REQUESTS_PER_DAY` | Per-account AI request caps | `10` / `100` |
| `MAX_TOOL_REQUESTS_PER_MINUTE` | Per-account tool request cap | `30` |
| `MAX_UPLOAD_REQUESTS_PER_HOUR` | Per-account document upload cap | `20` |
| `MAX_VOICE_REQUESTS_PER_MINUTE` | Per-account speech request cap | `20` |
| `MAX_DOCUMENT_COUNT` / `MAX_DOCUMENT_STORAGE_BYTES` | Per-account document count and stored text limit | `100` / `26214400` |
| `LLM_MAX_OUTPUT_TOKENS` | Maximum completion length sent to NVIDIA | `2048` |
| `DEFAULT_TIMEZONE` | Initial timezone for the time tool | `Asia/Kolkata` |
| `NEXT_PUBLIC_API_BASE_URL` | Browser API base URL (`/api` for Compose proxy) | `/api` |
| `API_INTERNAL_URL` | API destination used by the Next.js rewrite | `http://localhost:8000` |

Compose binds both published ports to loopback, isolates the database on a private network, and gives only the API outbound network access for NVIDIA calls. It trusts forwarded client addresses only from the web container's fixed internal IP. If that subnet conflicts with your Docker networks, change the addresses together in `docker-compose.yml`. For another deployment, set Uvicorn's `FORWARDED_ALLOW_IPS` to the exact trusted proxy address and keep the API inaccessible to untrusted clients. The in-process request quotas assume one API worker; use a shared rate-limit store for replicas.

## Migrations, tests, and builds

Run migrations after changing the schema:

```powershell
Set-Location apps/api
alembic upgrade head
```

Run backend tests and frontend checks:

```powershell
Set-Location apps/api
pytest
Set-Location ..\web
npm run typecheck
npm run lint
npm run build
```

The backend test suite uses an isolated in-memory SQLite database. Before release, also run migrations and tests against the same PostgreSQL major version used in deployment.

## Call Sessions

Open **Call Sessions** in the sidebar or visit `/call-sessions`. Choose **Create session**, enter a role or topic, and select **Interview**, **Regular**, or **Mock**. Choose **Start session** when you are ready. Mock sessions can generate practice questions and feedback.

Use **Microphone** for your voice or **Share tab** for a browser call. Select the call tab and enable audio in the browser's share dialog. Audio capture needs HTTPS or localhost and uses the configured speech service. **Get answer** uses your typed question or the latest captured speech. Use **Chat** for a follow-up. **Screenshot** captures a frame from a surface you select. **Attach screenshot** accepts an image from your device. Image answers require a vision-capable model.

**End session** moves the call to **Past sessions**. With **Save transcript** enabled, you can reopen and download the transcript. With it turned off, you can download the current transcript before leaving. The application stores session details for both modes. Audio and screenshot files are processed without being saved to the session database.

For an existing installation, run `python -m alembic upgrade head` from `apps/api` before opening Call Sessions.

## Document generation

Open **Quick Tools** in the conversation workspace. **PDF Generation**, **Word Generation**, and **Google Sheets** create documents through the signed-in account's selected AI model. Include the intended audience, required sections, all source facts, numbers, and constraints in the prompt.

Word output downloads as an editable `.docx`. PDF output opens the browser's print dialog, where you can choose **Save as PDF**. Spreadsheet output downloads as `.xlsx`, with formatted headers, filters, frozen top rows, and separate overview and assumptions sheets. To open it in Google Sheets, download the workbook, open Google Sheets, then choose **File → Import → Upload**. This local import needs no Google account connection in the app.

Generated previews and export files are not added to conversation history. Exported spreadsheet text is stored as text cells.

## Voice features

Open **Voice Assistant** in the sidebar or visit `/voice`. Choose **Dictation** to transcribe, edit, copy, or save your words. Choose **Conversation** to ask a spoken question. Follow-up questions use the last five answered voice turns. This browser keeps up to 50 voice history entries for your signed-in account. **Clear history** clears those entries and the voice draft.

**Start live listening** uses the browser’s speech recognizer. **Finish listening** processes what you said. **Record, then transcribe** captures up to 30 seconds, downloads a WAV copy, and sends the recording to the configured NVIDIA transcription service. Choose a language, voice, and playback speed under **Reply language and voice**. **Stop voice assistant** cancels the current activity. Leaving the voice page also releases the microphone and stops playback.

### Background desktop assistant

The Windows desktop build also includes a separate background assistant for file and document tasks. It uses the English (United States) Windows recognizer for the wake phrase and spoken replies, and a local Ollama model to understand requests. Its local file actions are limited to Documents, Desktop, and Downloads; move, rename, and delete require spoken confirmation.

Install Ollama and run `ollama pull qwen3:1.7b` to enable the background assistant. The web Voice Assistant uses the speech services described above. See [the desktop guide](apps/desktop/README.md) for setup and supported actions.

## API endpoints

All private routes require the session cookie. Mutating requests require the CSRF cookie value in `X-CSRF-Token`.

| Area | Endpoints |
| --- | --- |
| Operations | `GET /health/live`, `GET /health/ready` |
| Authentication | `POST /auth/register`, `POST /auth/login`, `GET /auth/me`, `POST /auth/logout`, `POST /auth/password-reset/request`, `POST /auth/password-reset/confirm` |
| Conversations | `GET/POST /conversations`, `GET /conversations/{id}/messages`, `POST /conversations/{id}/messages` (SSE), `PATCH/DELETE /conversations/{id}` |
| Memories | `GET/POST /memories`, `PATCH/DELETE /memories/{id}` |
| Knowledge | `GET/POST /documents`, `POST /documents/search`, `POST /documents/{id}/reindex`, `DELETE /documents/{id}` |
| Settings | `GET/PUT /settings`, `GET /settings/models` |
| Tools | `GET /tools`, `POST /tools/{name}` |
| Voice | `GET /voice/voices`, `POST /voice/transcribe`, `POST /voice/cleanup`, `POST /voice/reply`, `POST /voice/synthesize` |
| Account data | `GET /account/export`, `DELETE /account` |

FastAPI's OpenAPI page is available at `/docs` in development and is disabled in production.

## Backups

Do not store plain-text database dumps in the repository. For a manual encrypted backup, install GnuPG and use PowerShell 7.4 or later so the native pipeline preserves bytes. GPG prompts for a backup passphrase; keep it separately from the backup and test a restore before relying on it:

```powershell
docker compose exec -T db pg_dump -Fc -U assistant personal_assistant | gpg --symmetric --cipher-algo AES256 --output "$env:USERPROFILE\personal-assistant-backup.dump.gpg"
```

This is a manual example, not an automated off-site backup or a restore test. Production needs encrypted backups in a separate storage account, restricted access, retention, monitoring, and a scheduled restore exercise.

Restore into an empty or intentionally replaced database only after checking the target:

```powershell
Get-Content .\personal-assistant-backup.sql | docker compose exec -T db psql -U assistant -d personal_assistant
```

Schedule backups in production, store them separately from the database host, and rehearse restore. A backup contains private conversations, memories, and uploaded document text.

## Production checklist

Before public deployment, complete every item in [docs/security.md](docs/security.md): HTTPS, a strong secret, secure cookies, origin/proxy validation, shared rate limiting for multiple API workers, email verification and recovery, backups, dependency review, and restore testing. The included auth throttle is process-local and meant for a single-instance starter deployment. It is not a substitute for a shared edge or application rate limiter at scale.

## Dependency references

The API uses NVIDIA's Chat Completions endpoint through a compatible Python client library. Prompts and retrieved private context are sent to NVIDIA to generate answers; review NVIDIA's data handling before using sensitive information. The web app pins Next.js 16.3.8 and uses React 19. Rebuild `package-lock.json` and review dependency changes when upgrading.

