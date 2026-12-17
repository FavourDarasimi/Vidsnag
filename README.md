# Vidsnag

A fast, secure media downloader that gives you both a polished web interface and a powerful command-line tool. Download videos and audio from your favorite sites in the format and quality you want.

## Overview

Vidsnag helps developers and power users download online videos and audio without jumping between scattered tools. It combines a clean web dashboard with a no-nonsense terminal command, so you can grab content from your browser or your shell. Whether you need a quick MP3 or a high-quality MP4, it handles the heavy lifting and keeps you informed with real-time progress.

## Installation

1. Clone the repository:

```bash
git clone https://github.com/FavourDarasimi/Vidsnag.git
cd Vidsnag
```

2. Install dependencies:

```bash
npm install
```

3. Build the project:

```bash
npm run build
```

4. Make sure `yt-dlp` and `ffmpeg` are installed on your system, since Vidsnag uses them under the hood for media extraction and conversion.

## Usage

### Web UI

Start the development server:

```bash
npm run dev
```

Then open `http://localhost:3000` in your browser. Paste a video URL, click "Fetch Info", choose your format and quality, and download.

### CLI

Download a video with the best quality:

```bash
vidsnag "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
```

Download audio only:

```bash
vidsnag "https://www.youtube.com/watch?v=dQw4w9WgXcQ" --format mp3
```

Specify a specific quality:

```bash
vidsnag "https://www.youtube.com/watch?v=dQw4w9WgXcQ" --quality 720p
```

Inspect video metadata without downloading:

```bash
vidsnag info "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
```

Launch the web interface from the terminal:

```bash
vidsnag serve
```

### Private Telegram bot with Vercel and Pxxl

The web UI can stay on Vercel while a Pxxl service runs `yt-dlp`, `ffmpeg`, the Telegram bot, and the download API. The browser streams progress directly from Pxxl, avoiding Vercel's serverless function duration limit.

#### 1. Create the required accounts and credentials

- Create a Telegram bot with [BotFather](https://t.me/BotFather) and keep its bot token private.
- Get your numeric Telegram user ID; the bot only responds to that ID in private chats.
- Create a **private** Cloudflare R2 bucket and a scoped S3 access key with list, read, write, and delete permissions.
- Generate a shared backend secret, for example with `openssl rand -base64 32`. Set the same value in Vercel and Pxxl.

#### 2. Deploy the backend to Pxxl

Deploy this repository as a Docker project using [Dockerfile.backend](./Dockerfile.backend). If Pxxl's Git deploy only detects a file named `Dockerfile`, select or upload the contents of `Dockerfile.backend` in the project's Dockerfile source settings. Configure port `3000`, health-check path `/health`, and exactly one service instance; Telegram long polling and the in-memory download queue are single-instance.

Set these Pxxl service variables:

| Variable | Value |
|---|---|
| `TELEGRAM_BOT_TOKEN` | Token from BotFather |
| `TELEGRAM_OWNER_ID` | Your numeric Telegram user ID |
| `BACKEND_AUTH_SECRET` | The generated shared secret |
| `WEB_ORIGIN` | Exact public Vercel origin, e.g. `https://your-site.vercel.app` |
| `R2_ACCOUNT_ID` | Cloudflare account ID |
| `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | R2 S3 access key pair |
| `R2_BUCKET` | Private bucket name |
| `R2_RETENTION_HOURS` | `3` |
| `FILE_RETENTION_HOURS` | `3` |
| `MAX_CONCURRENT` | `1` |

Wait for the Pxxl service to deploy and copy its HTTPS URL.

#### 3. Configure the Vercel website

Set these Vercel environment variables and redeploy:

| Variable | Value |
|---|---|
| `WEBSITE_USERNAME` | Optional; defaults to `vidsnag` |
| `WEBSITE_PASSWORD` | A strong, unique password for the website and its API |
| `WEB_ORIGIN` | Exact Vercel origin, matching the Pxxl value |
| `NEXT_PUBLIC_BACKEND_URL` | Pxxl service HTTPS URL (used by the browser for live downloads) |
| `PXXL_API_URL` | Same Pxxl URL (used by Vercel API routes) |
| `BACKEND_AUTH_SECRET` | Same shared secret configured on Pxxl |

The site uses HTTP Basic Authentication, so the browser prompts for the username and password. Missing `WEBSITE_PASSWORD` blocks production requests rather than leaving the site public.

#### How downloads are delivered

- Choose MP4, WebM, or MP3 and a quality after the bot shows media details.
- Progress is shown by updating one Telegram message. The backend runs one download at a time and queues others.
- Files within Telegram's upload limit are sent directly. Larger files go to a private R2 object and get a signed link that expires after three hours; the backend also deletes expired R2 objects periodically.
- R2's free allowance is limited (currently 10 GB-month storage and request quotas); excess usage may be billed. Pxxl Free is also constrained to 0.5 vCPU, 0.5 GB RAM, and 50 GiB monthly outbound bandwidth. Upgrade if those limits cause failed processing or are exceeded.
- Telegram long polling requires the Pxxl service to stay running. Confirm the Free plan's idle/always-on behavior with Pxxl before relying on 24/7 availability; when the service is stopped, the bot and periodic R2 cleanup pause. Signed links still expire on schedule, and expired objects are cleaned up after the service restarts.

Never commit bot tokens, passwords, R2 keys, or the shared backend secret. The variable names are listed in [.env.example](./.env.example).

## Features

- **Dual interface**: Use the sleek web dashboard or the fast CLI, both backed by the same core engine.
- **Real-time progress**: Watch downloads progress live with Server-Sent Events in the browser.
- **Flexible formats**: Download as MP4, WebM, or MP3.
- **Quality control**: Choose from best available or specific resolutions like 1080p, 720p, and 480p.
- **Concurrency management**: Limits simultaneous downloads to prevent system overload.
- **Rate limiting**: Protects API routes from abuse.
- **Automatic cleanup**: Removes old downloads based on a configurable retention window.
- **Secure file serving**: Path traversal protection keeps downloaded files safely isolated.

## Technologies Used

| Technology | Description | Link |
|---|---|---|
| TypeScript | Typed JavaScript for safer, maintainable code | [https://www.typescriptlang.org/](https://www.typescriptlang.org/) |
| Next.js | React framework for web UI and API routes | [https://nextjs.org/](https://nextjs.org/) |
| React | UI library for building the interface | [https://react.dev/](https://react.dev/) |
| Tailwind CSS | Utility-first CSS framework | [https://tailwindcss.com/](https://tailwindcss.com/) |
| Zod | Schema validation for inputs | [https://zod.dev/](https://zod.dev/) |
| Commander.js | CLI argument parsing | [https://github.com/tj/commander.js](https://github.com/tj/commander.js) |
| yt-dlp | Media extraction and downloading | [https://github.com/yt-dlp/yt-dlp](https://github.com/yt-dlp/yt-dlp) |
| ffmpeg | Audio/video processing and conversion | [https://ffmpeg.org/](https://ffmpeg.org/) |

## Author

- X (Twitter): [https://x.com/code_with_dara](https://x.com/code_with_dara)

## Badges

[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Next.js](https://img.shields.io/badge/Next.js-000000?style=for-the-badge&logo=next.js&logoColor=white)](https://nextjs.org/)
[![React](https://img.shields.io/badge/React-20232A?style=for-the-badge&logo=react&logoColor=61DAFB)](https://react.dev/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-06B6D4?style=for-the-badge&logo=tailwind-css&logoColor=white)](https://tailwindcss.com/)
[![Node.js](https://img.shields.io/badge/Node.js-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org/)
[![yt-dlp](https://img.shields.io/badge/yt--dlp-FF0000?style=for-the-badge&logo=youtube&logoColor=white)](https://github.com/yt-dlp/yt-dlp)

[![Readme was generated by Dokugen](https://img.shields.io/badge/Readme%20was%20generated%20by-Dokugen-brightgreen)](https://dokugen.samueltuoyo.com)