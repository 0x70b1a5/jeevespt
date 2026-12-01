# JeevesPT - A general-purpose AI Discord bot

![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue?logo=typescript)
![Discord.js](https://img.shields.io/badge/discord.js-v14-5865F2?logo=discord&logoColor=white)
![Claude](https://img.shields.io/badge/Claude-Anthropic-d4a27f?logo=anthropic)
![Grok](https://img.shields.io/badge/Grok-xAI-000000)
![License](https://img.shields.io/badge/license-ISC-green)
![Satisfaction](https://img.shields.io/badge/satisfaction-given,%20sir-success)

A sophisticated Discord bot powered by Claude (Anthropic) and Grok (xAI) with multiple personas, voice capabilities, spaced-repetition learning, auto-translation, and more.

With apologies to P. G. Wodehouse.

## Features

### Multi-Persona System
- **Jeeves** — A cultured butler modeled on P.G. Wodehouse's iconic character, dispensing advice with impeccable Queen's English and references to philosophy, literature, and Catholic theology
- **jan pona** — A toki pona-only speaker for language immersion
- **Jargonatus** — A specialized persona with custom behavior
- **Custom Prompts** — Define your own system prompt for fully customizable personalities

### Voice Integration
- **Speech-to-Text** — Transcribe audio messages locally using [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (base.en model, no API calls)
- **Voice Commands** — Execute bot commands via voice (say "command clear" to run `!clear`)
- **Text-to-Speech** — Optional voice responses via ElevenLabs (Jonathan Cecil voice for authentic Jeeves delivery)

### Learning System
- **Spaced Repetition** — Bot periodically quizzes you on configurable subjects (Latin, toki pona, music theory, etc.)
- **Smart Scheduling** — Questions distributed throughout the day based on number of subjects
- **Progress Tracking** — Persistent tracking of question history per subject

### Auto-Translation
- **Per-Channel Translation** — Automatically translate all messages in specified channels to a target language
- **Per-User Translation** — Configure translations for specific users (supports multiple target languages per user)
- **Skip Token** — Start messages with "notr" to bypass translation

### Musing Mode
- **Wikipedia Contemplation** — Bot periodically fetches random Wikipedia articles and shares thoughts
- **URL Analysis** — Point the bot at any webpage for commentary
- **Selenium-Powered** — Full JavaScript rendering for modern web pages

### Reaction Mode
- AI-driven contextual emoji reactions on messages in monitored channels

### Link Shortening
- `!shorten <url> [slug]` / `/shorten` — mint a short link on the household [iunctus](https://github.com/0x70b1a5/iunctus) instance (`IUNCTUS_URL`, `IUNCTUS_API_KEY`)

### Reminders
- Natural time parsing (`5m`, `2h`, `1d`)
- Persistent across bot restarts
- Personalized delivery messages matching the bot's current persona

### Channel & Response Control
- **Per-Channel Configuration** — Set response frequency per channel: respond to all messages, mentions only, or ignore entirely
- **DM Support** — Full functionality in direct messages with separate configuration
- **Message Batching** — Configurable delay to wait for multiple messages before responding

### Technical
- **Dual Command Interface** — Every command works both as `!prefix` text and as a native Discord slash command (registered via the API, with autocomplete and argument validation). Voice commands ("command clear") still drive the text path.
- **Self-Documenting Help** — `!help` / `/help` generate a single categorized embed from command metadata; `!help <command>` shows usage, arguments, and examples. The listing can never drift from the actual commands.
- **Multi-Model Support** — Switch between Claude (Anthropic), Grok (xAI), Poolside, and Amazon Ergo (via AWS Bedrock; needs IAM credentials) models on the fly with validation (`!model grok-4.5`, `!model global.amazon.ergo-1.0`)
- **Conversation Persistence** — Message history and configuration saved to disk
- **Webhook Personas** — Each mode uses distinct bot name and avatar
- **Graceful Shutdown** — State persistence and farewell messages on SIGINT

## Setup

1. Setup a Discord bot and get the token
    - https://discord.com/developers/applications
    - Create an application
    - Create a bot
    - Copy the token
    - add token to .env file
2. Install dependencies
    - `npm install`
    - For transcription, build [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (requires `cmake` and `ffmpeg`, ~216MB total):
      ```sh
      git clone --depth 1 https://github.com/ggml-org/whisper.cpp.git /root/whisper.cpp
      cd /root/whisper.cpp
      sh ./models/download-ggml-model.sh base.en
      cmake -B build -DCMAKE_BUILD_TYPE=Release
      cmake --build build -j --config Release
      ```
    - The bot expects the binary at `/root/whisper.cpp/build/bin/whisper-cli` and the model at `/root/whisper.cpp/models/ggml-base.en.bin`; override with `WHISPER_CPP_BIN`, `WHISPER_CPP_MODEL`, and `WHISPER_CPP_THREADS` in `.env` if yours live elsewhere
3. Run the bot
    - `npm start` or `npm run dev` (with logging)
4. Invite the bot to your server with both the `bot` and `applications.commands` scopes (the latter is required for slash commands)
    - Optionally set `DISCORD_GUILD_ID` in `.env` to register slash commands to that one guild instantly; otherwise they register globally (works in DMs and every guild, but the first sync can take up to an hour)
    - Slash commands are (re)registered automatically on startup from the same metadata that powers `!help`
