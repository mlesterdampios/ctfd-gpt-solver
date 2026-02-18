# Modular Discord CTF Bot

This project combines your two scripts into a single modular bot:

- `/pull_challenges` → syncs CTFd challenges into Discord channels/threads
- `/gpt_solve` → solves the current challenge thread using OpenAI + Code Interpreter, using the downloaded files from `/pull_challenges`
- `/gpt_solve_followup <message>` → asks a follow-up question using the saved context from the last `/gpt_solve` run in that thread
- `/gpt_help` → shows all commands + usage

## Setup

1) Install deps

```bash
npm i
```

2) Create `.env`

```bash
cp .env.example .env
```

Fill in:

- `DISCORD_TOKEN`
- `DISCORD_GUILD_ID` (required)
- `DISCORD_CATEGORY_ID` (required; commands only work under this category)
- `OPENAI_API_KEY`
- `CTFD_BASE_URL` (example: `https://mvs2026.ctfd.io`)

For CTFd auth, pick one:

- `CTFD_API_TOKEN` (recommended if you have it)
- OR `CTFD_COOKIE` + `CTFD_CSRF_TOKEN` (matches your current approach)

3) Create config file

```bash
cp config/bot.config.example.json config/bot.config.json
```

Edit:

- `discord.guildId`
- `discord.parentCategoryId`
- `ctfd.baseUrl`

## Run

```bash
npm start
```

## Command scope

This bot **only responds** to commands when:

- The message is in the configured guild: `DISCORD_GUILD_ID`
- The message is in a channel or thread whose **parent category** is: `DISCORD_CATEGORY_ID`

If you run commands outside that guild/category, the bot will **silently ignore** them.

## Usage

- In a channel (or thread) under the configured Discord category: type `/pull_challenges`
  - Creates category text channels under the configured Discord category
  - Creates/updates challenge threads
  - Pins/updates the challenge marker message
  - Downloads challenge files to `./challenge_files/...`
  - Uploads files (<= 10MB) to the thread once per unique SHA256

- Inside a challenge thread: type `/gpt_solve [gpt-5.2|gpt-5.2-pro]`
  - Reads the pinned marker message
  - Finds the downloaded files from the state file
  - Uploads them to OpenAI Files and runs Code Interpreter
  - **Resets saved context** for this thread every time you run it

- Inside the same challenge thread (after `/gpt_solve`): type `/gpt_solve_followup <your question>`
  - Reuses the saved OpenAI context (via `previous_response_id` when available)
  - Also stores a compact local history in the state file as a fallback/audit trail
  - Uses the same model selected in `/gpt_solve` for all followups
  - Replies with a short “context updated” confirmation

- Anywhere: type `/gpt_help` to see all commands + arguments

## State

State is stored in `./state/bot-state.json` by default.

- `ctfd.challenges[challengeId]` tracks thread/channel/message IDs
- `ctfd.files[challengeId][filename]` tracks local path + hashes + upload history

GPT solve context:

- `gptsolve.threads[threadId]` stores per-thread context for `/gpt_solve` + `/gpt_solve_followup`
- `gptsolve.filesBySha256[sha256]` caches OpenAI file IDs by content hash to avoid re-uploading the same files

## Limits

- OpenAI file uploads are limited to **50MB per file** by default (`OPENAI_MAX_UPLOAD_BYTES`).

