import { stat, unlink } from 'node:fs/promises';
import { Bot, Context, InlineKeyboard, InputFile } from 'grammy';
import {
  downloadQueue,
  downloadVideo,
  getVideoInfo,
  urlSchema,
  type DownloadProgressEvent,
  type VideoFormatType,
  type VideoInfo,
} from '../core';
import { getDownloadDirectory, uploadForTemporaryDownload } from './r2';

interface PendingSelection {
  url: string;
  info: VideoInfo;
  format?: VideoFormatType;
  messageId: number;
}

const telegramUploadLimit = 50_000_000;
const pendingSelections = new Map<number, PendingSelection>();
const activeUsers = new Set<number>();

function getOwnerId(): number {
  const rawId = process.env.TELEGRAM_OWNER_ID;
  const ownerId = Number(rawId);
  if (!rawId || !Number.isSafeInteger(ownerId) || ownerId <= 0) {
    throw new Error('TELEGRAM_OWNER_ID must be set to your positive Telegram user ID.');
  }
  return ownerId;
}

function getTelegramBot(): Bot {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN must be configured.');
  }

  const ownerId = getOwnerId();
  const bot = new Bot(token);

  const getOwnerPrivateChatId = (ctx: Context): number | undefined =>
    ctx.from?.id === ownerId && ctx.chat?.type === 'private' ? ctx.chat.id : undefined;

  bot.command('start', async (ctx) => {
    if (getOwnerPrivateChatId(ctx) === undefined) return;
    await ctx.reply('Send me a video link to inspect it and choose a format and quality.');
  });

  bot.command('help', async (ctx) => {
    if (getOwnerPrivateChatId(ctx) === undefined) return;
    await ctx.reply('Send a video link. I’ll show its details, let you choose a format and quality, then report progress here.');
  });

  bot.on('message:text', async (ctx) => {
    const chatId = getOwnerPrivateChatId(ctx);
    if (chatId === undefined) return;

    const validation = urlSchema.safeParse(ctx.message.text.trim());
    if (!validation.success) {
      await ctx.reply('Send a valid HTTP or HTTPS video link to get started.');
      return;
    }

    const status = await ctx.reply('Fetching media information…');
    try {
      const info = await getVideoInfo(validation.data);
      pendingSelections.set(ownerId, {
        url: validation.data,
        info,
        messageId: status.message_id,
      });

      const keyboard = new InlineKeyboard()
        .text('MP4', 'format:mp4')
        .text('WebM', 'format:webm')
        .text('MP3', 'format:mp3');
      await ctx.api.editMessageText(
        chatId,
        status.message_id,
        `${info.title}\n${info.uploader} · ${info.durationString}\n\nChoose a format:`,
        { reply_markup: keyboard }
      );
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Could not retrieve media information.';
      await ctx.api.editMessageText(chatId, status.message_id, `Unable to fetch media information:\n${message}`);
    }
  });

  bot.callbackQuery(/^format:(mp4|webm|mp3)$/, async (ctx) => {
    const chatId = getOwnerPrivateChatId(ctx);
    if (chatId === undefined) {
      await ctx.answerCallbackQuery({ text: 'This bot is private.' });
      return;
    }
    await ctx.answerCallbackQuery();

    const selection = pendingSelections.get(ownerId);
    if (!selection || ctx.callbackQuery.message?.message_id !== selection.messageId) {
      await ctx.api.sendMessage(chatId, 'That selection expired. Send the link again.');
      return;
    }

    const format = ctx.match[1];
    selection.format = format;
    if (format === 'mp3') {
      await ctx.api.editMessageText(
        chatId,
        selection.messageId,
        `${selection.info.title}\n\nStarting MP3 download…`
      );
      pendingSelections.delete(ownerId);
      startDownload(bot, chatId, selection, 'best').catch((error: unknown) => {
        console.error('[telegram] Unhandled download failure:', error);
      });
      return;
    }

    const qualities = Array.from(
      new Set(['best', ...selection.info.availableQualities.filter((quality) => /^\d{1,4}p$/.test(quality))])
    );
    const keyboard = new InlineKeyboard();
    qualities.forEach((quality, index) => {
      keyboard.text(quality === 'best' ? 'Best' : quality, `quality:${quality}`);
      if ((index + 1) % 3 === 0) keyboard.row();
    });

    await ctx.api.editMessageText(
      chatId,
      selection.messageId,
      `${selection.info.title}\n\nChoose a quality for ${format.toUpperCase()}:`,
      { reply_markup: keyboard }
    );
  });

  bot.callbackQuery(/^quality:(best|\d{1,4}p)$/, async (ctx) => {
    const chatId = getOwnerPrivateChatId(ctx);
    if (chatId === undefined) {
      await ctx.answerCallbackQuery({ text: 'This bot is private.' });
      return;
    }
    await ctx.answerCallbackQuery();

    const selection = pendingSelections.get(ownerId);
    if (
      !selection ||
      !selection.format ||
      ctx.callbackQuery.message?.message_id !== selection.messageId
    ) {
      await ctx.api.sendMessage(chatId, 'That selection expired. Send the link again.');
      return;
    }
    if (activeUsers.has(ownerId)) {
      await ctx.api.editMessageText(chatId, selection.messageId, 'A download is already running. Please wait for it to finish.');
      pendingSelections.delete(ownerId);
      return;
    }

    const quality = ctx.match[1];
    pendingSelections.delete(ownerId);
    await ctx.api.editMessageText(
      chatId,
      selection.messageId,
      `${selection.info.title}\n\nPreparing ${selection.format.toUpperCase()} (${quality})…`
    );
    startDownload(bot, chatId, selection, quality).catch((error: unknown) => {
      console.error('[telegram] Unhandled download failure:', error);
    });
  });

  bot.catch((error) => {
    console.error('[telegram] Update handler failed:', error);
  });
  return bot;
}

function renderProgress(event: DownloadProgressEvent): string {
  if (event.status === 'starting') return 'Waiting for a download slot…';
  if (event.status === 'processing') return 'Processing and merging media…';
  return `Downloading: ${Math.floor(event.percent)}%${event.speed ? ` · ${event.speed}` : ''}${event.eta ? ` · ETA ${event.eta}` : ''}`;
}

async function startDownload(
  bot: Bot,
  chatId: number,
  selection: PendingSelection,
  quality: string
): Promise<void> {
  const ownerId = getOwnerId();
  if (activeUsers.has(ownerId)) {
    await bot.api.sendMessage(chatId, 'A download is already running. Please wait for it to finish.');
    return;
  }
  activeUsers.add(ownerId);

  let lastEditAt = 0;
  let lastProgressBucket = -1;
  let lastStatus = '';
  let editChain: Promise<void> = Promise.resolve();
  let downloadedFile: string | undefined;
  let progressMessageId: number | undefined;

  try {
    const progressMessage = await bot.api.sendMessage(chatId, 'Waiting for a download slot…');
    progressMessageId = progressMessage.message_id;

    if (downloadQueue.active >= downloadQueue.max) {
      await bot.api.editMessageText(
        chatId,
        progressMessage.message_id,
        `Queued behind ${downloadQueue.pending + 1} download(s)…`
      );
    }

    const releaseSlot = await downloadQueue.acquire();
    try {
      await bot.api.editMessageText(chatId, progressMessage.message_id, 'Connecting to the media server…');
      const result = await downloadVideo({
        url: selection.url,
        format: selection.format || 'mp4',
        quality,
        downloadId: crypto.randomUUID(),
        outputDir: getDownloadDirectory(),
        onProgress: (event) => {
          const progressBucket = Math.floor(event.percent / 5);
          const now = Date.now();
          if (
            event.status === lastStatus &&
            progressBucket === lastProgressBucket &&
            now - lastEditAt < 10_000
          ) {
            return;
          }

          lastStatus = event.status;
          lastProgressBucket = progressBucket;
          lastEditAt = now;
          editChain = editChain
            .then(async () => {
              await bot.api.editMessageText(chatId, progressMessage.message_id, renderProgress(event));
            })
            .catch((error: unknown) => {
              console.error('[telegram] Could not update download progress:', error);
            });
        },
      });
      downloadedFile = result.filePath;
      await editChain;
      await bot.api.editMessageText(chatId, progressMessage.message_id, 'Download finished. Sending the file…');

      const fileStats = await stat(result.filePath);
      if (fileStats.size <= telegramUploadLimit) {
        await bot.api.sendDocument(
          chatId,
          new InputFile(result.filePath, result.filename),
          { caption: `${result.filename} · ${(result.fileSize / (1024 * 1024)).toFixed(1)} MB` }
        );
        await bot.api.editMessageText(chatId, progressMessage.message_id, 'Download complete and sent to this chat.');
      } else {
        await bot.api.editMessageText(chatId, progressMessage.message_id, 'File is too large for a direct Telegram upload. Creating a private link…');
        const temporaryFile = await uploadForTemporaryDownload(result.filePath, result.filename, result.mimeType);
        const validForMinutes = Math.max(1, Math.round((temporaryFile.expiresAt * 1000 - Date.now()) / 60_000));
        await bot.api.sendMessage(
          chatId,
          `Your file is too large to upload directly to Telegram.\n\nDownload it here (valid for about ${validForMinutes} minutes):\n${temporaryFile.url}`
        );
        await bot.api.editMessageText(chatId, progressMessage.message_id, `Download complete. The private link is valid for about ${validForMinutes} minutes.`);
      }
    } finally {
      releaseSlot();
    }
  } catch (error: unknown) {
    const message = (error instanceof Error ? error.message : 'The download failed.').slice(0, 3000);
    if (progressMessageId !== undefined) {
      await bot.api.editMessageText(chatId, progressMessageId, `Download failed:\n${message}`);
    } else {
      await bot.api.sendMessage(chatId, `Download failed:\n${message}`);
    }
  } finally {
    activeUsers.delete(ownerId);
    if (downloadedFile) {
      await unlink(downloadedFile).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') {
          console.error('[telegram] Could not remove temporary download:', error);
        }
      });
    }
  }
}

export function startTelegramBot(onFatalError: (error: unknown) => void): () => void {
  const bot = getTelegramBot();
  void bot.start({
    onStart: (botInfo) => {
      console.log(`[telegram] Started polling as @${botInfo.username}.`);
    },
  }).catch((error: unknown) => {
    console.error('[telegram] Polling stopped unexpectedly:', error);
    onFatalError(error);
  });
  return () => bot.stop();
}

export function assertTelegramConfiguration(): void {
  getOwnerId();
  if (!process.env.TELEGRAM_BOT_TOKEN) {
    throw new Error('TELEGRAM_BOT_TOKEN must be configured.');
  }
}
