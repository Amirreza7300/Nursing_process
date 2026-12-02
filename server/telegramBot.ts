import { GoogleGenAI } from '@google/genai';
import { generatePdfBuffer } from './pdfGenerator.js';
import { generateDocxBuffer } from './docxGenerator.js';
import { generateContentWithFallback } from './geminiHelper.js';
import { getNandaGuidelinePrompt } from './nandaDatabase.js';
import {
  getWardsInlineKeyboard,
  getWardInstructionsText,
  getNursingReportSystemInstruction,
  WARDS_LIST
} from './nursingReportHelper.js';

interface TelegramUserSession {
  state?:
    | 'idle'
    | 'waiting_for_nanda_input'
    | 'nanda_assessed'
    | 'nanda_generated'
    | 'waiting_for_report_ward'
    | 'waiting_for_report_input'
    | 'report_ready_to_confirm'
    | 'waiting_for_report_append'
    | 'waiting_for_report_edit';
  lastRawInput?: string;
  lastRawInputParts?: any[];
  lastStructuredAssessment?: string;
  lastNursingProcess?: string;
  selectedWard?: string;
  lastNursingReport?: string;
  reportParts?: any[];
  reportDescriptions?: string[];
}

const userSessions = new Map<number, TelegramUserSession>();

// Normalizes Persian/Arabic characters, removes emojis, zero-width chars, spaces, and punctuation for bulletproof matching
function normalizeText(str: string): string {
  if (!str) return '';
  return str
    .replace(/[\u200B-\u200D\uFEFF]/g, '') // zero-width
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[\u064B-\u065F]/g, '') // Arabic diacritics
    .replace(/[^\u0600-\u06FFa-zA-Z0-9]/g, '') // strip emoji, spaces, punctuation
    .toLowerCase()
    .trim();
}

export interface TelegramBotStatus {
  active: boolean;
  botInfo?: {
    id: number;
    username: string;
    first_name: string;
  };
  mode?: 'webhook' | 'polling';
  webhookUrl?: string;
  error?: string;
}

let botStatus: TelegramBotStatus = { active: false };
let isPolling = false;
let globalPollingOffset = 0;

// Set of chatIds currently executing long-running AI operations (prevents duplicate execution)
const activeChatOperations = new Set<number>();

// Deduplication sets to prevent duplicate message and callback processing
const processedUpdateIds = new Set<number>();
function isUpdateAlreadyProcessed(updateId?: number): boolean {
  if (typeof updateId !== 'number') return false;
  if (processedUpdateIds.has(updateId)) return true;
  processedUpdateIds.add(updateId);
  if (processedUpdateIds.size > 10000) {
    const firstKey = processedUpdateIds.values().next().value;
    if (firstKey !== undefined) processedUpdateIds.delete(firstKey);
  }
  return false;
}

const processedMessageIds = new Set<string>();
function isMessageAlreadyProcessed(chatId: number, messageId?: number): boolean {
  if (!messageId) return false;
  const key = `${chatId}:${messageId}`;
  if (processedMessageIds.has(key)) return true;
  processedMessageIds.add(key);
  if (processedMessageIds.size > 10000) {
    const firstKey = processedMessageIds.values().next().value;
    if (firstKey !== undefined) processedMessageIds.delete(firstKey);
  }
  return false;
}

const processedCallbackIds = new Set<string>();
function isCallbackAlreadyProcessed(queryId?: string): boolean {
  if (!queryId) return false;
  if (processedCallbackIds.has(queryId)) return true;
  processedCallbackIds.add(queryId);
  if (processedCallbackIds.size > 10000) {
    const firstKey = processedCallbackIds.values().next().value;
    if (firstKey !== undefined) processedCallbackIds.delete(firstKey);
  }
  return false;
}

export function getTelegramBotStatus(): TelegramBotStatus {
  return botStatus;
}

export function initTelegramBot(getAIClient: () => GoogleGenAI, appUrl?: string) {
  const token = process.env.TELEGRAM_BOT_TOKEN;

  if (!token) {
    botStatus = {
      active: false,
      error: 'کلید TELEGRAM_BOT_TOKEN در تنظیمات پروژه (Env) تعریف نشده است.',
    };
    console.log('Telegram Bot: Token not found in process.env.TELEGRAM_BOT_TOKEN');
    return;
  }

  const TELEGRAM_API_BASE = `https://api.telegram.org/bot${token}`;

  async function tgApi(method: string, body?: any, timeoutMs: number = 35000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${TELEGRAM_API_BASE}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      return await res.json();
    } catch (err: any) {
      clearTimeout(timeoutId);
      if (err.name === 'AbortError') {
        return { ok: false, error: 'TIMEOUT' };
      }
      console.error(`Telegram API Error (${method}):`, err.message || err);
      return { ok: false, error: err };
    }
  }

  const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

  async function checkBot() {
    const res = await tgApi('getMe');
    if (res.ok && res.result) {
      botStatus = {
        active: true,
        botInfo: {
          id: res.result.id,
          username: res.result.username,
          first_name: res.result.first_name,
        },
      };
      console.log(`✅ ربات تلگرام با موفقیت متصل شد: @${res.result.username}`);

      const cleanAppUrl = appUrl ? appUrl.trim().replace(/\/+$/, '') : '';
      const isExternalHttpsWebhook =
        Boolean(cleanAppUrl) &&
        cleanAppUrl.startsWith('https://') &&
        !cleanAppUrl.includes('aistudio') &&
        !cleanAppUrl.includes('googleusercontent') &&
        !cleanAppUrl.includes('localhost') &&
        !cleanAppUrl.includes('127.0.0.1') &&
        !cleanAppUrl.includes('ais-dev-') &&
        !cleanAppUrl.includes('ais-pre-');

      if (isExternalHttpsWebhook) {
        const webhookUrl = `${cleanAppUrl}/api/telegram/webhook`;
        const webhookParams: any = {
          url: webhookUrl,
          allowed_updates: ['message', 'callback_query'],
        };
        const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
        if (webhookSecret) {
          webhookParams.secret_token = webhookSecret;
        }

        const whRes = await tgApi('setWebhook', webhookParams);
        if (whRes && whRes.ok) {
          botStatus.mode = 'webhook';
          botStatus.webhookUrl = webhookUrl;
          console.log(`🌐 ربات تلگرام در حالت Webhook فعال شد: ${webhookUrl}`);
          return;
        }
        console.warn('⚠️ خطا در ثبت Webhook، بازگشت به Long Polling:', whRes?.description || whRes?.error);
      }

      // Note: Google AI Studio preview & dev domains require a browser cookie check (__cookie_check.html)
      // which returns 302 to external webhooks like Telegram. Therefore, Long Polling is used on local/preview!
      console.log('🔄 تنظیم وضعیت ربات به Long Polling جهت دریافت تضمینی تمامی پیام‌ها و کلیک‌ها بدون فایروال...');
      await tgApi('deleteWebhook', { drop_pending_updates: false });
      botStatus.mode = 'polling';
      if (!isPolling) {
        startLongPolling();
      }
    } else {
      botStatus = {
        active: false,
        error: res.description || 'امکان اتصال به ربات تلگرام وجود ندارد. توکن را بررسی کنید.',
      };
      console.error('❌ خطای اعتبارسنجی ربات تلگرام:', res.description);
    }
  }

  async function sendChatAction(chatId: number, action: string = 'typing') {
    await tgApi('sendChatAction', { chat_id: chatId, action });
  }

  // 1. Clean Main Reply Keyboard (Primary Menu - ONLY 2 Keys as requested)
  function getMainReplyKeyboard(webAppUrl?: string) {
    const keyboard: any[][] = [
      [{ text: '📋 فرآیند پرستاری ناندا' }, { text: '📝 گزارش پرستاری' }],
    ];
    if (webAppUrl) {
      keyboard.push([{ text: '🌐 وب‌اپ پرستاری', web_app: { url: webAppUrl } }]);
    }
    return {
      keyboard,
      resize_keyboard: true,
      persistent: true,
    };
  }

  // 2. Section Completed Reply Keyboard (Placed beside completed section, NOT on home page)
  function getSectionCompletedReplyKeyboard() {
    return {
      keyboard: [
        [{ text: '🔄 بیمار جدید' }, { text: '🏠 منوی اصلی' }],
      ],
      resize_keyboard: true,
      persistent: true,
    };
  }

  // 3. Simple Cancel / Return to Main Menu Reply Keyboard
  function getCancelReplyKeyboard() {
    return {
      keyboard: [
        [{ text: '🏠 بازگشت به منوی اصلی' }],
      ],
      resize_keyboard: true,
      persistent: true,
    };
  }

  // 4. NANDA Sub-menu Inline Keyboard
  function getNandaSubmenuInlineKeyboard() {
    return {
      inline_keyboard: [
        [
          { text: '✍️ ارسال شرح حال (متن، ویس یا عکس)', callback_data: 'nanda_prompt_input' },
        ],
        [
          { text: '💡 راهنمای ۱۹ محور بالینی ناندا', callback_data: 'nanda_guidelines_info' },
        ],
        [
          { text: '🏠 بازگشت به منوی اصلی', callback_data: 'cancel_all' },
        ],
      ],
    };
  }

  // 5. NANDA Assessment Confirmation Reply Keyboard
  function getNandaAssessmentReplyKeyboard() {
    return {
      keyboard: [
        [{ text: 'تایید شرح حال و تدوین فرآیند ناندا ✅' }],
        [{ text: '🏠 بازگشت به منوی اصلی' }],
      ],
      resize_keyboard: true,
      persistent: true,
    };
  }

  // 6. Ward Shift Report Input Reply Keyboard
  function getWardShiftReportReplyKeyboard() {
    return {
      keyboard: [
        [{ text: '🔄 تغییر بخش بیمارستانی' }],
        [{ text: '🏠 بازگشت به منوی اصلی' }],
      ],
      resize_keyboard: true,
      persistent: true,
    };
  }

  // 7. Shift Report Confirmation Reply Keyboard (3 action keys with formal clinical wording)
  function getReportConfirmationReplyKeyboard() {
    return {
      keyboard: [
        [{ text: '✅ تایید نهایی و تدوین گزارش' }],
        [{ text: '➕ افزودن جزئیات به متن' }, { text: '✏️ ویرایش متن' }],
        [{ text: '🔄 تغییر بخش بیمارستانی' }, { text: '🏠 بازگشت به منوی اصلی' }],
      ],
      resize_keyboard: true,
      persistent: true,
    };
  }

  // 8. Shift Report Confirmation Inline Keyboard (Formal Clinical Options)
  function getReportConfirmationInlineKeyboard() {
    return {
      inline_keyboard: [
        [
          { text: '✅ تایید نهایی و تدوین گزارش', callback_data: 'report_confirm_generate' },
        ],
        [
          { text: '➕ افزودن جزئیات به متن', callback_data: 'report_add_details' },
          { text: '✏️ ویرایش متن', callback_data: 'report_edit_text' },
        ],
        [
          { text: '🔄 تغییر بخش بیمارستانی', callback_data: 'show_wards_menu' },
          { text: '🏠 منوی اصلی', callback_data: 'cancel_all' },
        ],
      ],
    };
  }

  // 9. Shift Report Append Reply Keyboard
  function getReportAppendReplyKeyboard() {
    return {
      keyboard: [
        [{ text: '🔙 انصراف از افزودن و بازگشت' }],
        [{ text: '🏠 بازگشت به منوی اصلی' }],
      ],
      resize_keyboard: true,
      persistent: true,
    };
  }

  // 10. Shift Report Edit Reply Keyboard
  function getReportEditReplyKeyboard() {
    return {
      keyboard: [
        [{ text: '🔙 انصراف از ویرایش و بازگشت' }],
        [{ text: '🏠 بازگشت به منوی اصلی' }],
      ],
      resize_keyboard: true,
      persistent: true,
    };
  }

  // Detect greetings, compliments, and non-clinical messages
  function isGreetingOrChitChat(text: string): boolean {
    if (!text) return false;
    const clean = text.trim().toLowerCase();

    const greetingPatterns = [
      /^(سلام|درود|درود بر شما|سلام علیکم|سلام خسته نباشید|خسته نباشید|صبح بخیر|عصر بخیر|شب بخیر|وقت بخیر|روز بخیر)[\s!.]*$/i,
      /^(چطوری|خوبی|چه خبر|حالت چطوره|احوال شما|شما کی هستی|کی هستی|ربات|سلام ربات|الو|سلام وقتتون بخیر)[\s!؟?.]*$/i,
      /^(hi|hello|hey|good morning|good evening|how are you)[\s!.]*$/i,
      /^(تست|test|check)[\s!.]*$/i,
    ];

    for (const pattern of greetingPatterns) {
      if (pattern.test(clean)) return true;
    }

    // If message is very short (under 8 chars) and contains no digits or punctuation, treat as chat
    if (clean.length < 8 && !/\d/.test(clean)) {
      return true;
    }

    return false;
  }

  // Helper to split text into chunks while preserving paragraph boundaries
  function splitTextIntoChunks(text: string, maxLength: number = 4000): string[] {
    const chunks: string[] = [];
    let currentText = text;

    while (currentText.length > 0) {
      if (currentText.length <= maxLength) {
        chunks.push(currentText);
        break;
      }

      let cutIndex = currentText.lastIndexOf('\n', maxLength);
      if (cutIndex === -1 || cutIndex < maxLength / 2) {
        cutIndex = maxLength;
      }

      chunks.push(currentText.substring(0, cutIndex));
      currentText = currentText.substring(cutIndex).trimStart();
    }

    // If text was split into multiple chunks, clearly annotate parts so user knows it's a multi-part long document
    if (chunks.length > 1) {
      return chunks.map((chunk, idx) => {
        const header = `📑 <b>[بخش ${idx + 1} از ${chunks.length}]</b>\n\n`;
        return header + chunk;
      });
    }

    return chunks;
  }

  // Reliable sequential message sender that sends ALL chunks in order using HTML parse mode
  async function sendMessage(chatId: number, text: string, replyMarkup?: any) {
    const chunks = splitTextIntoChunks(text, 4000);

    for (let i = 0; i < chunks.length; i++) {
      const isLast = i === chunks.length - 1;
      const currentMarkup = isLast ? replyMarkup : undefined;
      const chunkText = chunks[i];

      // Try sending with HTML formatting
      let res = await tgApi('sendMessage', {
        chat_id: chatId,
        text: chunkText,
        parse_mode: 'HTML',
        reply_markup: currentMarkup,
      });

      // Only retry if Telegram explicitly returned an HTML entity parse error (never on timeout to avoid duplicates)
      if (!res.ok && res.description && (res.description.includes("can't parse entities") || res.description.toLowerCase().includes('parse'))) {
        console.warn(`Telegram HTML parse error in chunk ${i + 1}/${chunks.length}, retrying as plain text:`, res.description);
        const plainText = chunkText.replace(/<[^>]*>/g, '');
        res = await tgApi('sendMessage', {
          chat_id: chatId,
          text: plainText,
          reply_markup: currentMarkup,
        });
      }

      if (!isLast) {
        await delay(400);
      }
    }
  }

  // Seamless in-place message updater: transforms status message into the final report with action keys attached!
  async function editOrSendMessage(
    chatId: number,
    statusMessageId: number | null,
    text: string,
    replyMarkup?: any
  ) {
    if (statusMessageId && text.length <= 4000) {
      const editRes = await tgApi('editMessageText', {
        chat_id: chatId,
        message_id: statusMessageId,
        text,
        parse_mode: 'HTML',
        reply_markup: replyMarkup,
      });
      if (editRes && editRes.ok) {
        return editRes;
      }
      // If edit failed with HTML parse error, try plain text
      if (editRes && !editRes.ok && editRes.description && editRes.description.toLowerCase().includes('parse')) {
        const plainText = text.replace(/<[^>]*>/g, '');
        const plainEditRes = await tgApi('editMessageText', {
          chat_id: chatId,
          message_id: statusMessageId,
          text: plainText,
          reply_markup: replyMarkup,
        });
        if (plainEditRes && plainEditRes.ok) {
          return plainEditRes;
        }
      }
    }

    // If edit was not possible or failed (e.g. text exceeded 4000 chars), delete status message first to ensure no leftover duplicate bubble
    if (statusMessageId) {
      await tgApi('deleteMessage', { chat_id: chatId, message_id: statusMessageId }).catch(() => {});
    }
    return await sendMessage(chatId, text, replyMarkup);
  }

  async function sendDocument(chatId: number, fileBuffer: Buffer, filename: string, mimeType: string = 'application/pdf', caption?: string) {
    try {
      await sendChatAction(chatId, 'upload_document');
      const formData = new FormData();
      formData.append('chat_id', chatId.toString());
      const blob = new Blob([fileBuffer], { type: mimeType });
      formData.append('document', blob, filename);
      if (caption) {
        formData.append('caption', caption);
      }

      const res = await fetch(`${TELEGRAM_API_BASE}/sendDocument`, {
        method: 'POST',
        body: formData,
      });
      return await res.json();
    } catch (err) {
      console.error('Error sending Telegram document:', err);
      return { ok: false, error: err };
    }
  }

  async function downloadTelegramFileAsPart(fileId: string, defaultMimeType?: string) {
    try {
      const fileRes = await tgApi('getFile', { file_id: fileId });
      if (!fileRes.ok || !fileRes.result?.file_path) return null;

      const fileUrl = `https://api.telegram.org/file/bot${token}/${fileRes.result.file_path}`;
      const imgRes = await fetch(fileUrl);
      const arrayBuffer = await imgRes.arrayBuffer();
      const base64Data = Buffer.from(arrayBuffer).toString('base64');

      let mimeType = defaultMimeType || 'application/octet-stream';
      const fp = fileRes.result.file_path.toLowerCase();
      if (fp.endsWith('.png')) mimeType = 'image/png';
      else if (fp.endsWith('.jpg') || fp.endsWith('.jpeg')) mimeType = 'image/jpeg';
      else if (fp.endsWith('.oga') || fp.endsWith('.ogg')) mimeType = 'audio/ogg';
      else if (fp.endsWith('.mp3')) mimeType = 'audio/mp3';
      else if (fp.endsWith('.m4a')) mimeType = 'audio/m4a';
      else if (fp.endsWith('.wav')) mimeType = 'audio/wav';
      else if (fp.endsWith('.aac')) mimeType = 'audio/aac';

      return {
        inlineData: {
          data: base64Data,
          mimeType,
        },
      };
    } catch (err) {
      console.error('Error downloading telegram file:', err);
      return null;
    }
  }

  function escapeHtml(text: string): string {
    if (!text) return '';
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function describeContentPart(text?: string, voice?: any, audio?: any, photos?: any[], caption?: string): string {
    if (voice) {
      return '🎙️ پیام صوتی (ویس)';
    }
    if (audio) {
      return `🎵 فایل صوتی${audio.file_name ? ` (${audio.file_name})` : ''}`;
    }
    if (photos && Array.isArray(photos) && photos.length > 0) {
      return `📷 تصویر مدرک بالینی${caption ? ` (توضیح: ${escapeHtml(caption.trim())})` : ''}`;
    }
    if (text && text.trim()) {
      const trimmed = text.trim();
      const preview = trimmed.length > 280 ? trimmed.substring(0, 280) + '...' : trimmed;
      return `📝 متن:\n«<i>${escapeHtml(preview)}</i>»`;
    }
    return '📎 محتوای بالینی';
  }

  async function sendReportConfirmationPrompt(chatId: number, session: TelegramUserSession, webAppUrl: string, bannerNotice?: string) {
    const wardKey = session.selectedWard || 'general';
    const ward = WARDS_LIST[wardKey] || WARDS_LIST.general;

    let text = bannerNotice ? `${bannerNotice}\n\n` : '';
    text += `🏥 <b>بخش بیمارستانی:</b> ${ward.icon} ${ward.name}\n\n`;
    text += `📋 <b>اطلاعات ثبت‌شده جهت تدوین گزارش شیفت:</b>\n`;

    if (session.reportDescriptions && session.reportDescriptions.length > 0) {
      session.reportDescriptions.forEach((desc, idx) => {
        text += `\n${idx + 1}️⃣ ${desc}`;
      });
    } else if (session.lastRawInput) {
      text += `\n${escapeHtml(session.lastRawInput)}`;
    }

    text += `\n\nهمکار گرامی، اطلاعات شیفت شما دریافت شد. لطفاً یکی از گزینه‌های زیر را انتخاب فرمایید:\n\n` +
      `۱️⃣ <b>تایید نهایی و تدوین گزارش:</b> تایید نهایی و تنظیم تخصصی گزارش بالینی با هوش مصنوعی\n` +
      `۲️⃣ <b>افزودن جزئیات به متن:</b> ارسال ویس یا متن تکمیلی در صورتی که پیام قبلی ناقص بوده است\n` +
      `۳️⃣ <b>ویرایش متن:</b> ارسال ویس یا متن جدید و جایگزینی کامل اطلاعات قبلی`;

    // Exactly one single message is sent to Telegram with action buttons attached
    await sendMessage(chatId, text, getReportConfirmationInlineKeyboard());
  }

  function formatTelegramHtml(text: string): string {
    if (!text) return '';

    // 1. Escape HTML special characters so medical text doesn't break Telegram HTML parser
    let clean = text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    // 2. Convert markdown headers (# Title, ## Section) into bold section headers with 📌 icon
    clean = clean.replace(/^#{1,6}\s*(.*)$/gm, '📌 <b>$1</b>');

    // 3. Convert **bold** and __bold__ to Telegram <b>bold</b>
    clean = clean.replace(/\*\*(.*?)\*\*/g, '<b>$1</b>');
    clean = clean.replace(/__(.*?)__/g, '<b>$1</b>');

    // 4. Automatically bold numbered section headers (e.g., "۱. مشخصات فردی بیمار:") if not already bolded
    clean = clean.replace(/^([۰-۹1-9]{1,2}\.\s*[^:\n]+:?)/gm, (match) => {
      if (match.includes('<b>')) return match;
      return `📌 <b>${match}</b>`;
    });

    // 5. Convert bullet points (- item, * item) to neat bullet (• item)
    clean = clean.replace(/^[\-\*]\s+/gm, '• ');

    // 6. Automatically bold key-value labels at start of bullet lines e.g. "• قد: ۱۶۵ سانتیمتر" -> "• <b>قد:</b> ۱۶۵ سانتیمتر"
    clean = clean.replace(/^•\s*([^:\n]{2,35}:)/gm, (match, label) => {
      if (label.includes('<b>')) return match;
      return `• <b>${label}</b>`;
    });

    // Bold standard clinical report subheaders if not already bolded
    clean = clean.replace(/^(اقدامات دارویی:|تحویل شیفت:)/gm, (match) => {
      return `<b>${match}</b>`;
    });

    // 7. Remove excessive blank line spaces (keep max 2 newlines)
    clean = clean.replace(/\n{3,}/g, '\n\n')
      .trim();

    return clean;
  }

  async function generateNandaProcess(chatId: number, session: TelegramUserSession, webAppUrl: string) {
    if (!session || !session.lastStructuredAssessment) {
      await sendMessage(chatId, '⚠️ ابتدا باید شرح حال اولیه بیمار را ارسال کنید.', getMainReplyKeyboard(webAppUrl));
      return;
    }

    // Atomic concurrency lock: Drop duplicate simultaneous generation attempts
    if (activeChatOperations.has(chatId)) {
      console.log(`Telegram: Chat ${chatId} already has active AI generation. Skipping duplicate NANDA call.`);
      return;
    }
    activeChatOperations.add(chatId);

    // If process already generated for this exact assessment, offer download directly without duplicate AI run
    if (session.lastNursingProcess) {
      activeChatOperations.delete(chatId);
      const alreadyDoneKeyboard = {
        inline_keyboard: [
          [
            { text: '📝 دریافت فایل Word ناندا 📄', callback_data: 'download_nanda_docx' },
            { text: '📑 دریافت فایل PDF ناندا 📄', callback_data: 'download_nanda_pdf' },
          ],
          [
            { text: '🔄 پرونده بیمار جدید', callback_data: 'new_patient_nanda' },
            { text: '🏠 بازگشت به منوی اصلی', callback_data: 'cancel_all' },
          ],
        ],
      };
      await sendMessage(
        chatId,
        '⚠️ <b>فرآیند پرستاری ناندا برای این بیمار قبلاً به طور کامل تدوین شده است.</b>\n\nمی‌توانید فایل‌های پرونده را دانلود فرمایید یا برای بیمار جدید اقدام کنید:',
        alreadyDoneKeyboard
      );
      return;
    }

    await sendChatAction(chatId, 'typing');
    const statusRes = await tgApi('sendMessage', {
      chat_id: chatId,
      text: '⏳ <b>در حال تدوین فرآیند پرستاری جامع ناندا (NANDA) شامل تشخیص‌ها، اهداف NOC و مداخلات NIC...</b>',
      parse_mode: 'HTML',
    });
    const statusMessageId = statusRes?.ok && statusRes?.result?.message_id ? statusRes.result.message_id : null;

    try {
      const ai = getAIClient();
      const systemInstruction = `شما یک استاد و متخصص پرستاری بالینی هستید که با استانداردهای ناندا (NANDA-I)، پیامدهای پرستاری (NOC) و مداخلات پرستاری (NIC) تسلط کامل دارید.
کاربر یک شرح حال پرستاری کامل و ساختاریافته به شما می‌دهد. شما باید بر اساس این شرح حال، یک فرآیند پرستاری (Nursing Process) کامل، جامع و کاربردی ارائه دهید.

${getNandaGuidelinePrompt()}

ساختار پاسخ شما باید شامل موارد زیر باشد:
۱. **تشخیص‌های پرستاری ناندا (NANDA Diagnoses):** حداقل ۵ تا ۷ تشخیص اصلی به ترتیب اولویت (عناوین موکداً از دیتابیس رسمی ناندا بالا انتخاب شده و حتماً با فرمت کامل PES: مشکل Problem + علت Etiology + علائم Signs/Symptoms نوشته شوند).
۲. **اهداف و پیامدها (NOC):** اهداف کوتاه‌مدت و بلندمدت قابل اندازه‌گیری برای هر تشخیص.
۳. **مداخلات پرستاری (NIC):** مداخلات دقیق، علمی، عملی و اولویت‌بندی شده همراه با ذکر دلیل علمی (Rationale) برای هر مداخله (با استفاده کامل از خلاقیت و دانش بالینی خود).
۴. **ارزشیابی (Evaluation):** معیارهای ارزیابی موفقیت مداخلات.

نکته مهم: برای بخش‌های اصلی و عناوین از **متن بولد** استفاده کنید. از آوردن علامت هشتگ (#) خودداری نموده و متنی کاملاً منظم و خوانا بدون فاصله زیاد بین خطوط ارائه دهید.
پاسخ باید کاملاً به زبان فارسی، علمی، دقیق و با لحن حرفه‌ای باشد.`;

      const response = await generateContentWithFallback(ai, {
        contents: session.lastStructuredAssessment,
        config: {
          systemInstruction,
          temperature: 0.4,
        },
      });

      if (response.text) {
        session.lastNursingProcess = response.text;
        session.state = 'nanda_generated';
        userSessions.set(chatId, session);

        const cleanResponseText = formatTelegramHtml(response.text);

        const followUpKeyboard = {
          inline_keyboard: [
            [
              { text: '📝 دریافت فایل Word ناندا 📄', callback_data: 'download_nanda_docx' },
              { text: '📑 دریافت فایل PDF ناندا 📄', callback_data: 'download_nanda_pdf' },
            ],
            [
              { text: '🔄 پرونده بیمار جدید (ناندا)', callback_data: 'new_patient_nanda' },
              { text: '🏠 بازگشت به منوی اصلی', callback_data: 'cancel_all' },
            ],
          ],
        };

        // Smoothly update the status message in-place to the final result (EXACTLY ONE message delivered!)
        await editOrSendMessage(chatId, statusMessageId, cleanResponseText, followUpKeyboard);
      } else {
        await editOrSendMessage(chatId, statusMessageId, '❌ پاسخی دریافت نشد. لطفاً مجدداً تلاش کنید.', getMainReplyKeyboard(webAppUrl));
      }
    } catch (err: any) {
      console.error('Telegram NANDA error:', err);
      const retryKeyboard = {
        inline_keyboard: [
          [{ text: '🔄 تلاش مجدد برای تدوین فرآیند ناندا', callback_data: 'generate_nanda' }],
          [{ text: '❌ انصراف و شروع مجدد', callback_data: 'new_patient_nanda' }],
        ],
      };
      await editOrSendMessage(
        chatId,
        statusMessageId,
        `⚠️ <b>وضعیت سرور هوش مصنوعی:</b>\n\n${err.message || 'خطای موقتی در ارتباط با سرور.'}\n\n💡 <i>شرح حال بیمار ذخیره است. جهت تلاش مجدد، دکمه زیر را لمس فرمایید:</i>`,
        retryKeyboard
      );
    } finally {
      activeChatOperations.delete(chatId);
    }
  }

  async function generateNursingShiftReport(chatId: number, session: TelegramUserSession, userContentParts: any[], webAppUrl: string) {
    // Atomic concurrency lock: Drop duplicate simultaneous generation attempts
    if (activeChatOperations.has(chatId)) {
      console.log(`Telegram: Chat ${chatId} already has active AI generation. Skipping duplicate report call.`);
      return;
    }
    activeChatOperations.add(chatId);

    const wardKey = session.selectedWard || 'general';
    const ward = WARDS_LIST[wardKey] || WARDS_LIST.general;

    await sendChatAction(chatId, 'typing');
    const statusRes = await tgApi('sendMessage', {
      chat_id: chatId,
      text: `⏳ <b>در حال تدوین گزارش پرستاری تخصصی برای ${ward.icon} ${ward.name}...</b>`,
      parse_mode: 'HTML',
    });
    const statusMessageId = statusRes?.ok && statusRes?.result?.message_id ? statusRes.result.message_id : null;

    try {
      const ai = getAIClient();
      const systemInstruction = getNursingReportSystemInstruction(wardKey);

      // Consolidate multiple parts (voices, texts, images) smoothly
      const allParts: any[] = [...userContentParts];
      if (allParts.length > 1) {
        allParts.push({
          text: 'نکته بالینی: ورودی‌های فوق شامل چندین پیام (پیام صوتی، متن یا تصویر مدارک) است که توسط همکار پرستار ارسال شده است. لطفاً کلیه اطلاعات را با یکدیگر تلفیق نموده و یک گزارش بالینی یکپارچه، منسجم و استاندارد تدوین فرمایید.'
        });
      }

      const response = await generateContentWithFallback(ai, {
        contents: allParts.length === 1 && typeof allParts[0] === 'string' ? allParts[0] : { parts: allParts },
        config: {
          systemInstruction,
          temperature: 0.4,
        },
      });

      if (response.text) {
        session.lastNursingReport = response.text;
        session.reportParts = undefined;
        session.reportDescriptions = undefined;
        session.state = 'idle';
        userSessions.set(chatId, session);

        const cleanReportText = formatTelegramHtml(response.text);

        const followUpKeyboard = {
          inline_keyboard: [
            [
              { text: '📝 دریافت فایل Word گزارش 📄', callback_data: 'download_report_docx' },
              { text: '📑 دریافت فایل PDF گزارش 📄', callback_data: 'download_report_pdf' },
            ],
            [
              { text: '🔄 گزارش بیمار جدید', callback_data: 'new_patient_report' },
              { text: '🏥 تغییر بخش بیمارستانی', callback_data: 'show_wards_menu' },
            ],
            [
              { text: '🏠 بازگشت به منوی اصلی', callback_data: 'cancel_all' },
            ],
          ],
        };

        // Smoothly update the status message in-place to the final report with download keys (EXACTLY ONE message delivered!)
        await editOrSendMessage(chatId, statusMessageId, cleanReportText, followUpKeyboard);
      } else {
        await editOrSendMessage(chatId, statusMessageId, '❌ پاسخی از هوش مصنوعی دریافت نشد. لطفاً مجدداً تلاش کنید.', getMainReplyKeyboard(webAppUrl));
      }
    } catch (err: any) {
      console.error('Telegram Nursing Report error:', err);
      // Keep session state intact so user does not lose voice/text data
      session.state = 'report_ready_to_confirm';
      userSessions.set(chatId, session);

      const retryKeyboard = {
        inline_keyboard: [
          [
            { text: '🔄 تلاش مجدد برای تدوین گزارش', callback_data: 'report_confirm_generate' }
          ],
          [
            { text: '✏️ ویرایش متن یا ویس', callback_data: 'report_edit_text' },
            { text: '❌ انصراف', callback_data: 'cancel_all' }
          ]
        ]
      };

      await editOrSendMessage(
        chatId,
        statusMessageId,
        `⚠️ <b>وضعیت سرور هوش مصنوعی:</b>\n\n${err.message || 'خطای موقتی در ارتباط با سرور.'}\n\n💡 <i>کلیه اطلاعات و ویس‌های ارسالی شما کاملاً ذخیره است. جهت تلاش مجدد، دکمه زیر را لمس فرمایید:</i>`,
        retryKeyboard
      );
    } finally {
      activeChatOperations.delete(chatId);
    }
  }

  async function assessPatientHistory(chatId: number, parts: any[], rawText: string, webAppUrl: string) {
    // Atomic concurrency lock: Drop duplicate simultaneous assessment attempts
    if (activeChatOperations.has(chatId)) {
      console.log(`Telegram: Chat ${chatId} already has active AI assessment. Skipping duplicate assess call.`);
      return;
    }
    activeChatOperations.add(chatId);

    await sendChatAction(chatId, 'typing');
    const statusRes = await tgApi('sendMessage', {
      chat_id: chatId,
      text: '⏳ <b>در حال تحلیل شرح حال و تنظیم پرونده ساختاریافته پرستاری...</b>',
      parse_mode: 'HTML',
    });
    const statusMessageId = statusRes?.ok && statusRes?.result?.message_id ? statusRes.result.message_id : null;

    try {
      const ai = getAIClient();
      const systemInstruction = `شما یک پرستار بالینی متخصص و با تجربه هستید. کاربر اطلاعات خام و پراکنده‌ای از شرح حال یک بیمار را به شما می‌دهد.
وظیفه شما این است که این اطلاعات را به خوبی تحلیل کرده و یک شرح حال پرستاری بسیار جامع، کامل، با جزئیات و مرتب شده بر اساس پارامترهای زیر تهیه کنید.
**نکته بسیار مهم:** اگر اطلاعات کاربر در برخی قسمت‌ها ناقص بود، با توجه به وضعیت بیمار، تشخیص اولیه و شکایت اصلی، خودتان آیتم‌های خالی را با اطلاعات منطقی، علمی و واقع‌بینانه پر کنید تا یک شرح حال کاملاً جامع و بی‌نقص شکل بگیرد.

پارامترهای الزامی برای شرح حال:
1. مشخصات فردی بیمار (اسم، سن، محل تولد، شغل، وضعیت تاهل، تعداد فرزندان، وزن، قد، BMI، نوع بیمه)
2. شکایت اصلی (CC) و تشخیص اولیه
3. تاریخچه فعلی بیمار (PI)
4. تاریخچه بیماری‌های گذشته (PMH)
5. سابقه اجتماعی (Social History - SH)
6. سابقه حساسیت (Allergy History - AH) و مصرف دخانیات
7. سابقه دارویی (Drug History - DH) شامل داروهای قبلی، داروهای فعلی و آزمایشات نوشته شده توسط پزشک
8. سابقه بیماری‌های خانوادگی (Family History - FMH)
9. وضعیت تغذیه و متابولیک (تغییرات وزن، رژیم غذایی، اشتها، مشکلات بلع)
10. الگوی دفع (ادراری، وضعیت دفع مدفوع)
11. الگوی فعالیت و ورزش (توانایی انجام فعالیت‌های روزمره)
12. الگوی خواب و استراحت
13. الگوی شناخت و درک (وضعیت ذهنی، وضعیت حواس)
14. نیازهای آموزشی (Education Needs)
15. پارامترهای آزمایشگاهی غیرنرمال
16. علائم حیاتی اولیه (Spo2, RR, BP, PR, T)
17. عوامل خطر و اقدامات پیشگیرانه
18. خطرات پرستاری (سطح خودمراقبتی، نمره سقوط از تخت طبق معیار مورس، نمره خطر زخم بستر طبق معیار برادن، خطر عفونت، خطر اختلال در ایمنی، خطر تروما)
19. معاینه فیزیکی سیستم‌های بدن (با توجه به مشکل اصلی بیمار، معاینات لازم مانند عصبی، تنفسی، گوارشی، قلبی عروقی را با جزئیات بنویسید)

پاسخ را با فرمت منظم ارائه دهید. برای تمام عناوین اصلی، شماره‌ها، زیرعنوان‌ها و کلیدهای اصلی از **متن بولد** استفاده کنید (مثلاً **۱. مشخصات فردی بیمار:**) و از علامت هشتگ (#) برای عنوان‌ها استفاده نکنید.`;

      const response = await generateContentWithFallback(ai, {
        contents: parts.length === 1 && typeof parts[0] === 'string' ? parts[0] : { parts },
        config: {
          systemInstruction,
          temperature: 0.5,
        },
      });

      if (response.text) {
        userSessions.set(chatId, {
          state: 'nanda_assessed',
          lastRawInput: rawText,
          lastStructuredAssessment: response.text,
        });

        const cleanAssessmentText = formatTelegramHtml(response.text);

        const confirmKeyboard = {
          inline_keyboard: [
            [
              { text: '✅ تایید شرح حال و تدوین فرآیند ناندا', callback_data: 'generate_nanda' }
            ],
            [
              { text: '🔄 بیمار جدید', callback_data: 'new_patient_nanda' },
              { text: '🏠 بازگشت به منوی اصلی', callback_data: 'cancel_all' }
            ]
          ]
        };

        // Smoothly update the status message in-place into the assessment (EXACTLY ONE message delivered!)
        await editOrSendMessage(chatId, statusMessageId, cleanAssessmentText, confirmKeyboard);
      } else {
        await editOrSendMessage(chatId, statusMessageId, '❌ متأسفانه پاسخی از هوش مصنوعی دریافت نشد. لطفاً دوباره تلاش کنید.', getMainReplyKeyboard(webAppUrl));
      }
    } catch (err: any) {
      console.error('Telegram assess error:', err);
      const retryKeyboard = {
        inline_keyboard: [
          [{ text: '🔄 تلاش مجدد برای تحلیل شرح حال', callback_data: 'direct_start_nanda' }],
          [{ text: '❌ انصراف', callback_data: 'cancel_all' }],
        ],
      };
      await editOrSendMessage(chatId, statusMessageId, `⚠️ <b>وضعیت سرور هوش مصنوعی:</b>\n\n${err.message || 'خطای نامشخص'}\n\n💡 <i>جهت تلاش مجدد دکمه زیر را لمس فرمایید:</i>`, retryKeyboard);
    } finally {
      activeChatOperations.delete(chatId);
    }
  }

  const getPublicWebAppUrl = (fallbackUrl?: string): string => {
    let url = process.env.APP_URL || fallbackUrl || '';
    if (url.includes('ais-dev-')) {
      url = url.replace('ais-dev-', 'ais-pre-');
    }
    return url;
  };

  async function handleMessage(message: any) {
    const chatId = message.chat.id;

    // Deduplication check: Drop duplicate delivery of the exact same message
    if (message.message_id && isMessageAlreadyProcessed(chatId, message.message_id)) {
      console.log(`Telegram: Ignoring duplicate message ${message.message_id} in chat ${chatId}`);
      return;
    }

    // Concurrency check: If chat is already processing an AI generation, notify and safely drop duplicate triggers
    if (activeChatOperations.has(chatId)) {
      console.log(`Telegram: Chat ${chatId} busy generating, ignoring concurrent message`);
      return;
    }
    const text = message.text;
    const photos = message.photo;
    const voice = message.voice;
    const audio = message.audio;
    const document = message.document;
    const caption = message.caption;

    const webAppUrl = getPublicWebAppUrl(appUrl);

    // 1. Text commands / button clicks handling
    if (text) {
      const cleanText = text.trim();
      const norm = normalizeText(cleanText);

      // 1. Home / Start / Main menu command handling (ONLY 2 keys on primary screen)
      const isHomeReq =
        cleanText === '/start' ||
        cleanText === '/help' ||
        cleanText === '/menu' ||
        cleanText === '🏠 بازگشت به منوی اصلی' ||
        cleanText === '🏠 منوی اصلی' ||
        cleanText === 'منوی اصلی' ||
        cleanText === 'منو' ||
        cleanText === '❌ انصراف و بازگشت به منوی اصلی' ||
        cleanText === '❌ انصراف' ||
        cleanText === '/cancel' ||
        norm === 'منویاصلی' ||
        norm === 'بازگشتبهمنویاصلی' ||
        norm === 'بازگشتبهمنو' ||
        norm === 'انصرافوبازگشتبهمنویاصلی' ||
        norm === 'انصراف' ||
        norm === 'شروع' ||
        norm === 'start';

      if (isHomeReq) {
        userSessions.delete(chatId);
        const welcomeText = `🩺 <b>به دستیار هوشمند فرآیند پرستاری ناندا (NANDA) و گزارش بالینی خوش آمدید!</b>

همکار گرامی، لطفاً برای شروع یکی از دو بخش زیر را انتخاب فرمایید (امکان ارسال <b>متن، پیام صوتی (ویس) یا تصویر مدارک</b> در تمامی مراحل فراهم است):

۱️⃣ <b>📋 فرآیند پرستاری ناندا:</b>
تحلیل جامع شرح حال در ۱۹ محور بالینی، تدوین ۵ تا ۷ تشخیص رسمی ناندا، اهداف NOC و مداخلات NIC با دلیل علمی.

۲️⃣ <b>📝 گزارش پرستاری:</b>
نگارش تخصصی و مستند گزارش بالینی شیفت بر اساس استانداردهای حقوقی و دستورالعمل‌های اختصاصی هر بخش (ICU، CCU، داخلی، جراحی، اورژانس و...).`;

        await sendMessage(chatId, welcomeText, getMainReplyKeyboard(webAppUrl));
        return;
      }

      // 2. New Patient handling (placed beside completed section, NOT on home page)
      const isNewPatientReq =
        cleanText === '🔄 بیمار جدید' ||
        cleanText === 'بیمار جدید' ||
        norm === 'بیمارجدید' ||
        cleanText === '/new';

      if (isNewPatientReq) {
        const currentSession = userSessions.get(chatId);

        // If user was in nursing report flow
        if (currentSession?.lastNursingReport || currentSession?.selectedWard) {
          userSessions.set(chatId, { state: 'waiting_for_report_ward' });
          const promptMsg = `🏥 <b>نگارش گزارش برای بیمار جدید</b>\n\nهمکار گرامی، لطفاً بخش بیمارستانی مورد نظر خود را انتخاب فرمایید:`;
          await sendMessage(chatId, promptMsg, getWardsInlineKeyboard());
          return;
        }

        // If user was in NANDA flow
        if (currentSession?.lastNursingProcess || currentSession?.lastStructuredAssessment) {
          userSessions.set(chatId, { state: 'waiting_for_nanda_input' });
          const promptMsg = `🔄 <b>پرونده بیمار جدید (فرآیند پرستاری ناندا)</b>\n\nهمکار گرامی، لطفاً شرح حال و اطلاعات بالینی بیمار جدید را ارسال فرمایید (متن، پیام صوتی یا عکس مدارک):`;
          await sendMessage(chatId, promptMsg, getCancelReplyKeyboard());
          return;
        }

        // Fallback: reset to main menu
        userSessions.delete(chatId);
        await sendMessage(
          chatId,
          '🔄 <b>آماده برای ثبت پرونده یا گزارش جدید!</b>\nلطفاً یکی از دو گزینه زیر را انتخاب فرمایید:',
          getMainReplyKeyboard(webAppUrl)
        );
        return;
      }

      // Cancel / Back buttons handling for append/edit states
      const isBackReq =
        cleanText === '🔙 انصراف از افزودن و بازگشت' ||
        cleanText === '🔙 انصراف از ویرایش و بازگشت' ||
        cleanText === '🔙 بازگشت' ||
        norm === 'انصرافازافزودنوبازگشت' ||
        norm === 'انصرافازویرایشوبازگشت' ||
        norm === 'بازگشت';

      if (isBackReq) {
        const session = userSessions.get(chatId);
        if (session && (session.state === 'waiting_for_report_append' || session.state === 'waiting_for_report_edit')) {
          session.state = 'report_ready_to_confirm';
          userSessions.set(chatId, session);
          await sendReportConfirmationPrompt(chatId, session, webAppUrl, 'ℹ️ <b>عملیات لغو شد و اطلاعات قبلی حفظ گردید.</b>');
          return;
        }
      }

      // Button 1: "تایید نهایی و تدوین گزارش" (Official clinical wording + backward compatible with informal tone)
      const isReportConfirmReq =
        cleanText === '✅ تایید نهایی و تدوین گزارش' ||
        cleanText === 'تایید نهایی و تدوین گزارش' ||
        cleanText === 'تایید نهایی و تنظیم گزارش' ||
        cleanText === 'تایید نهایی' ||
        cleanText === '✅ تایید و بفرستش برا جمنای' ||
        cleanText === 'تایید و بفرستش برا جمنای' ||
        cleanText === 'تایید و ارسال به جمنای' ||
        cleanText.includes('تایید نهایی') ||
        cleanText.includes('تایید و بفرستش') ||
        cleanText.includes('تایید و ارسال به جمنای') ||
        norm === 'تاییدنهاییوتدوینگزارش' ||
        norm === 'تاییدنهاییوتنظیمگزارش' ||
        norm === 'تاییدنهایی' ||
        norm === 'تاییدوبفرستشبراجمنای' ||
        norm === 'تاییدوبفرستشبهجمنای' ||
        norm === 'تاییدوارسالبهجمنای' ||
        norm === 'تاییدوارسال' ||
        (norm === 'تایید' && userSessions.get(chatId)?.state === 'report_ready_to_confirm');

      if (isReportConfirmReq) {
        const session = userSessions.get(chatId);
        if (session && session.reportParts && session.reportParts.length > 0) {
          await generateNursingShiftReport(chatId, session, session.reportParts, webAppUrl);
          return;
        } else {
          await sendMessage(chatId, '⚠️ اطلاعاتی برای تدوین گزارش یافت نشد. لطفاً ابتدا شرح یا ویس شیفت را ارسال فرمایید.', getMainReplyKeyboard(webAppUrl));
          return;
        }
      }

      // Button 2: "افزودن جزئیات به متن"
      const isReportAppendReq =
        cleanText === '➕ افزودن جزئیات به متن' ||
        cleanText === 'افزودن جزئیات به متن' ||
        cleanText === 'افزودن جزییات به متن' ||
        cleanText.includes('افزودن جزئیات') ||
        cleanText.includes('افزودن جزییات') ||
        norm === 'افزودنجزییاتبهمتن' ||
        norm === 'افزودنجزئیاتبهمتن' ||
        norm === 'افزودنجزییات' ||
        norm === 'افزودنجزئیات';

      if (isReportAppendReq) {
        const session = userSessions.get(chatId) || {};
        session.state = 'waiting_for_report_append';
        userSessions.set(chatId, session);

        const appendPrompt = `➕ <b>افزودن جزئیات به گزارش پرستاری:</b>\n\n` +
          `همکار گرامی، لطفاً توضیحات تکمیلی، علائم جدید، آزمایشات یا اطلاعات بیمار را به صورت <b>متن یا پیام صوتی (ویس)</b> ارسال فرمایید تا به گزارش فعلی اضافه گردد.\n\n` +
          `<i>(در صورت انصراف، دکمه <b>«🔙 انصراف از افزودن و بازگشت»</b> را لمس فرمایید)</i>`;
        await sendMessage(chatId, appendPrompt, getReportAppendReplyKeyboard());
        return;
      }

      // Button 3: "ویرایش متن"
      const isReportEditReq =
        cleanText === '✏️ ویرایش متن' ||
        cleanText === 'ویرایش متن' ||
        cleanText === 'ویرایش' ||
        norm === 'ویرایشتن' ||
        norm === 'ویرایش' ||
        norm === 'اصلاحمتن';

      if (isReportEditReq) {
        const session = userSessions.get(chatId) || {};
        session.state = 'waiting_for_report_edit';
        userSessions.set(chatId, session);

        const editPrompt = `✏️ <b>ویرایش و جایگزینی کامل متن گزارش:</b>\n\n` +
          `همکار گرامی، لطفاً متن یا پیام صوتی (ویس) جدید خود را ارسال فرمایید.\n\n` +
          `⚠️ <i>توجه: اطلاعات جدید به طور کامل <b>جایگزین اطلاعات قبلی</b> خواهد شد.</i>\n\n` +
          `<i>(در صورت انصراف، دکمه <b>«🔙 انصراف از ویرایش و بازگشت»</b> را لمس فرمایید)</i>`;
        await sendMessage(chatId, editPrompt, getReportEditReplyKeyboard());
        return;
      }

      // Start NANDA flow (Section 1)
      const isNandaReq =
        cleanText === '📋 فرآیند پرستاری ناندا' ||
        cleanText === '📋 شروع فرآیند پرستاری ناندا' ||
        cleanText === 'فرآیند پرستاری ناندا' ||
        cleanText === 'فرآیند ناندا' ||
        norm === 'فرایندپرستاریناندا' ||
        norm === 'شروعفرایندپرستاریناندا' ||
        norm === 'فرایندناندا' ||
        norm === 'ناندا' ||
        cleanText === '/nanda';

      if (isNandaReq) {
        const session = userSessions.get(chatId) || {};
        session.state = 'waiting_for_nanda_input';
        userSessions.set(chatId, session);

        const promptMsg = `📋 <b>بخش تخصصی فرآیند پرستاری ناندا (NANDA)</b>

همکار گرامی، به سامانه هوشمند تدوین علمی فرآیند ناندا خوش آمدید.
در این بخش، اطلاعات بیمار را ارسال فرمایید تا موارد زیر تدوین گردد:
۱. تحلیل و ساختاردهی شرح حال در ۱۹ محور بالینی
۲. تعیین ۵ تا ۷ تشخیص رسمی ناندا با فاکتورهای مربوطه (r/t) و شواهد (aeb)
۳. اهداف پیامد پرستاری (NOC) همراه با معیارهای قابل سنجش
۴. مداخلات جامع پرستاری (NIC) با دلایل علمی و فیزیولوژیک

✍️ <b>لطفاً شرح حال و اطلاعات بالینی بیمار را ارسال فرمایید:</b>
<i>(امکان ارسال به صورت متن، پیام صوتی (ویس) یا تصویر مدارک و آزمایشات بیمار)</i>`;

        await sendMessage(chatId, promptMsg, getNandaSubmenuInlineKeyboard());
        return;
      }

      // Start Shift Report flow (Section 2)
      const isReportReq =
        cleanText === '📝 گزارش پرستاری' ||
        cleanText === '📝 نگارش گزارش پرستاری شیفت' ||
        cleanText === 'گزارش پرستاری' ||
        cleanText === 'گزارش پرستاری شیفت' ||
        cleanText === 'نگارش گزارش پرستاری' ||
        norm === 'گزارشپرستاری' ||
        norm === 'نگارشگزارشپرستاری' ||
        norm === 'گزارشپرستاریشیفت' ||
        norm === 'نگارشگزارشپرستاریشیفت' ||
        cleanText === '/report';

      if (isReportReq) {
        const session = userSessions.get(chatId) || {};
        session.state = 'waiting_for_report_ward';
        userSessions.set(chatId, session);

        const promptMsg = `🏥 <b>انتخاب بخش بیمارستان جهت نگارش گزارش پرستاری:</b>

همکار گرامی، لطفاً بخشی که بیمار در آن بستری است را انتخاب فرمایید تا راهنماها و استانداردهای اختصاصی همان بخش در نگارش گزارش لحاظ گردد:`;

        await sendMessage(chatId, promptMsg, getWardsInlineKeyboard());
        return;
      }

      // Change Ward
      if (cleanText === '🔄 تغییر بخش بیمارستانی' || norm === 'تغییربخشبیمارستانی' || norm === 'تغییربخش') {
        const session = userSessions.get(chatId) || {};
        session.state = 'waiting_for_report_ward';
        userSessions.set(chatId, session);

        const promptMsg = `🏥 <b>انتخاب بخش بیمارستان جهت نگارش گزارش پرستاری:</b>

لطفاً بخش مورد نظر را انتخاب فرمایید:`;
        await sendMessage(chatId, promptMsg, getWardsInlineKeyboard());
        return;
      }

      // Confirm NANDA button
      if (cleanText.includes('تایید شرح حال') || norm === 'تاییدشرححالوتدوینفرایندناندا' || norm === 'تاییدشرححال' || norm === 'تدوینفرایندناندا') {
        const session = userSessions.get(chatId);
        if (session && session.lastStructuredAssessment) {
          await generateNandaProcess(chatId, session, webAppUrl);
          return;
        } else {
          await sendMessage(chatId, '⚠️ ابتدا باید شرح حال اولیه بیمار را ارسال کنید تا تحلیل شود.', getMainReplyKeyboard(webAppUrl));
          return;
        }
      }

      // Export files request
      if (norm.includes('ارسالفایلپرونده') || norm.includes('دریافتفایلپرونده') || cleanText === '/file' || cleanText === '/export') {
        const session = userSessions.get(chatId);
        if (!session || (!session.lastStructuredAssessment && !session.lastNursingProcess)) {
          await sendMessage(chatId, '⚠️ ابتدا باید شرح حال بیمار را ارسال کنید تا فایل خروجی آماده شود.', getMainReplyKeyboard(webAppUrl));
          return;
        }

        const fullContent = `# شرح حال اولیه بیمار\n${session.lastStructuredAssessment || ''}\n\n# فرآیند پرستاری ناندا (NANDA)\n${session.lastNursingProcess || ''}`;

        await sendChatAction(chatId, 'upload_document');
        await sendMessage(chatId, '📁 <b>در حال آماده‌سازی و ارسال فایل‌های پرونده (Word و PDF)...</b>');

        try {
          const docxBuf = await generateDocxBuffer('پرونده و فرآیند پرستاری ناندا', fullContent);
          await sendDocument(
            chatId,
            docxBuf,
            'Full_Nursing_Record_NANDA.docx',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            '📝 فایل Microsoft Word پرونده بیمار (راست‌چین کامل)'
          );
        } catch (err: any) {
          console.error('Error generating DOCX:', err);
          await sendMessage(chatId, '❌ خطایی در تولید فایل Word رخ داد.');
        }

        try {
          const pdfBuf = await generatePdfBuffer('پرونده و فرآیند پرستاری ناندا', fullContent);
          await sendDocument(
            chatId,
            pdfBuf,
            'Full_Nursing_Record_NANDA.pdf',
            'application/pdf',
            '📄 فایل PDF پرونده بیمار (راست‌چین و خوانا)'
          );
        } catch (err: any) {
          console.error('Error generating PDF:', err);
          await sendMessage(chatId, '❌ خطایی در تولید فایل PDF رخ داد.');
        }
        return;
      }
    }

    // 2. Extract content parts (Text, Photos, Voice message, or Audio file)
    let parts: any[] = [];
    let rawText = text || caption || '';

    if (voice) {
      await sendChatAction(chatId, 'record_voice');
      const voicePart = await downloadTelegramFileAsPart(voice.file_id, 'audio/ogg');
      if (voicePart) {
        parts.push(voicePart);
        if (!rawText) rawText = '🎙️ پیام صوتی (Voice Message)';
      }
      if (caption && caption.trim()) {
        parts.push({ text: caption });
      }
    } else if (audio) {
      await sendChatAction(chatId, 'upload_document');
      const audioPart = await downloadTelegramFileAsPart(audio.file_id, audio.mime_type || 'audio/mp3');
      if (audioPart) {
        parts.push(audioPart);
        if (!rawText) rawText = '🎵 فایل صوتی (Audio)';
      }
      if (caption && caption.trim()) {
        parts.push({ text: caption });
      }
    } else if (photos && Array.isArray(photos) && photos.length > 0) {
      const largestPhoto = photos[photos.length - 1];
      await sendChatAction(chatId, 'upload_photo');
      const filePart = await downloadTelegramFileAsPart(largestPhoto.file_id, 'image/jpeg');
      if (filePart) {
        parts.push(filePart);
      }
      if (caption && caption.trim()) {
        parts.push({ text: caption });
      }
    } else if (text && text.trim()) {
      parts.push({ text: text });
    }

    if (parts.length === 0) {
      await sendMessage(chatId, '⚠️ لطفاً متن، پیام صوتی (ویس) یا تصویر مدارک بیمار را ارسال فرمایید.', getMainReplyKeyboard(webAppUrl));
      return;
    }

    const currentSession = userSessions.get(chatId) || {};

    // 3. Greeting & Chit-Chat Interception (Do NOT generate clinical report for casual greetings!)
    if (text && isGreetingOrChitChat(text)) {
      if (currentSession.state === 'waiting_for_nanda_input') {
        await sendMessage(
          chatId,
          'همکار گرامی سلام! خداقوت و خسته نباشید 🌹\n\nلطفاً شرح حال و اطلاعات بالینی بیمار (مانند سن، تشخیص، شکایت اصلی و علائم حیاتی) را به صورت کامل ارسال فرمایید تا فرآیند پرستاری ناندا بر اساس آن تدوین شود.\n\n<i>(برای انصراف و بازگشت به منوی اصلی، دکمه <b>«❌ انصراف»</b> را لمس کنید)</i>',
          getCancelReplyKeyboard()
        );
        return;
      }

      if (currentSession.state === 'waiting_for_report_input') {
        await sendMessage(
          chatId,
          'همکار گرامی سلام! خداقوت و خسته نباشید 🌹\n\nلطفاً اطلاعات و علائم شیفت بیمار را به صورت <b>متن یا پیام صوتی (ویس)</b> ارسال فرمایید تا گزارش تخصصی بخش تدوین گردد.\n\n<i>(برای تغییر بخش یا انصراف، دکمه‌های زیر را لمس فرمایید)</i>',
          getWardShiftReportReplyKeyboard()
        );
        return;
      }

      if (currentSession.state === 'waiting_for_report_append') {
        await sendMessage(
          chatId,
          'همکار گرامی سلام! خداقوت 🌹\n\nلطفاً توضیحات تکمیلی یا پیام صوتی (ویس) خود را ارسال فرمایید تا به گزارش فعلی اضافه گردد.\n\n<i>(یا دکمه «🔙 انصراف از افزودن و بازگشت» را لمس کنید)</i>',
          getReportAppendReplyKeyboard()
        );
        return;
      }

      if (currentSession.state === 'waiting_for_report_edit') {
        await sendMessage(
          chatId,
          'همکار گرامی سلام! خداقوت 🌹\n\nلطفاً متن یا پیام صوتی (ویس) جدید را ارسال فرمایید تا جایگزین اطلاعات قبلی گردد.\n\n<i>(یا دکمه «🔙 انصراف از ویرایش و بازگشت» را لمس کنید)</i>',
          getReportEditReplyKeyboard()
        );
        return;
      }

      if (currentSession.state === 'report_ready_to_confirm') {
        await sendMessage(
          chatId,
          'سلام همکار محترم 🌹\n\nاطلاعات شیفت بیمار دریافت شده است. لطفاً یکی از گزینه‌ها را انتخاب فرمایید:\n• تایید نهایی و تدوین گزارش\n• افزودن جزئیات به متن\n• ویرایش متن',
          getReportConfirmationReplyKeyboard()
        );
        return;
      }

      // Idle or unselected state
      await sendMessage(
        chatId,
        'سلام همکار محترم، وقت بخیر و خسته نباشید 🌹\n\nلطفاً برای شروع یکی از دو بخش زیر را انتخاب فرمایید:',
        getMainReplyKeyboard(webAppUrl)
      );
      return;
    }

    // 4. State-Driven Clinical Input Routing
    if (currentSession.state === 'waiting_for_nanda_input') {
      await assessPatientHistory(chatId, parts, rawText, webAppUrl);
      return;
    }

    // Nursing Report initial input received: Show 3 options (Confirm, Add Details, Edit)
    if (currentSession.state === 'waiting_for_report_input') {
      currentSession.reportParts = [...parts];
      const desc = describeContentPart(text, voice, audio, photos, caption);
      currentSession.reportDescriptions = [desc];
      currentSession.state = 'report_ready_to_confirm';
      userSessions.set(chatId, currentSession);

      await sendReportConfirmationPrompt(chatId, currentSession, webAppUrl);
      return;
    }

    // Nursing Report: Add details (Append)
    if (currentSession.state === 'waiting_for_report_append') {
      if (!currentSession.reportParts) currentSession.reportParts = [];
      if (!currentSession.reportDescriptions) currentSession.reportDescriptions = [];

      currentSession.reportParts.push(...parts);
      const desc = describeContentPart(text, voice, audio, photos, caption);
      currentSession.reportDescriptions.push(`➕ تکمیلی: ${desc}`);
      currentSession.state = 'report_ready_to_confirm';
      userSessions.set(chatId, currentSession);

      await sendReportConfirmationPrompt(chatId, currentSession, webAppUrl, '✅ <b>جزئیات تکمیلی با موفقیت به گزارش اضافه شد.</b>');
      return;
    }

    // Nursing Report: Edit / Replace
    if (currentSession.state === 'waiting_for_report_edit') {
      currentSession.reportParts = [...parts];
      const desc = describeContentPart(text, voice, audio, photos, caption);
      currentSession.reportDescriptions = [`✏️ ویرایش‌شده: ${desc}`];
      currentSession.state = 'report_ready_to_confirm';
      userSessions.set(chatId, currentSession);

      await sendReportConfirmationPrompt(chatId, currentSession, webAppUrl, '✅ <b>اطلاعات قبلی با اطلاعات جدید با موفقیت جایگزین شد.</b>');
      return;
    }

    // Nursing Report: User sent input directly while on the 3-button confirmation screen
    if (currentSession.state === 'report_ready_to_confirm') {
      if (!currentSession.reportParts) currentSession.reportParts = [];
      if (!currentSession.reportDescriptions) currentSession.reportDescriptions = [];

      currentSession.reportParts.push(...parts);
      const desc = describeContentPart(text, voice, audio, photos, caption);
      currentSession.reportDescriptions.push(`➕ تکمیلی: ${desc}`);
      userSessions.set(chatId, currentSession);

      await sendReportConfirmationPrompt(chatId, currentSession, webAppUrl, '✅ <b>اطلاعات جدید به گزارش ضمیمه شد.</b>');
      return;
    }

    // 5. User sent clinical data while in idle (No auto-routing to report flow)
    // Guide user cleanly to choose whether they want NANDA Process or Nursing Shift Report
    currentSession.lastRawInputParts = parts;
    currentSession.lastRawInput = rawText;
    userSessions.set(chatId, currentSession);

    const selectModeKeyboard = {
      inline_keyboard: [
        [
          { text: '📋 فرآیند پرستاری ناندا', callback_data: 'direct_start_nanda' },
          { text: '📝 گزارش پرستاری شیفت', callback_data: 'direct_start_report' }
        ],
        [
          { text: '🏠 بازگشت به منوی اصلی', callback_data: 'cancel_all' }
        ]
      ]
    };

    await sendMessage(
      chatId,
      '📋 <b>پیام و اطلاعات بالینی شما دریافت شد.</b>\n\nهمکار گرامی، لطفاً مشخص فرمایید این اطلاعات جهت تدوین کدام خدمت بالینی است:\n\n• برای تحلیل شرح حال و تدوین تشخیص‌ها، دکمه <b>«📋 فرآیند پرستاری ناندا»</b> را لمس فرمایید.\n• برای ثبت گزارش شیفت، دکمه <b>«📝 گزارش پرستاری شیفت»</b> را لمس کنید تا بخش بیمارستانی را تعیین نمایید.',
      selectModeKeyboard
    );
  }

  async function handleCallbackQuery(query: any) {
    // Deduplication check: Ignore repeated callback button clicks
    if (query.id && isCallbackAlreadyProcessed(query.id)) {
      console.log(`Telegram: Ignoring duplicate callback query ${query.id}`);
      return;
    }

    const chatId = query.message?.chat?.id;
    const data = query.data;

    if (!chatId) return;

    // Concurrency lock check: If chat is already running an AI generation, acknowledge button tap and do not duplicate
    if (activeChatOperations.has(chatId)) {
      await tgApi('answerCallbackQuery', {
        callback_query_id: query.id,
        text: '⏳ در حال حاضر درخواست شما در حال تدوین توسط هوش مصنوعی است. لطفاً چند لحظه شکیبا باشید...',
        show_alert: false,
      });
      return;
    }

    await tgApi('answerCallbackQuery', { callback_query_id: query.id });

    const webAppUrl = getPublicWebAppUrl(appUrl);

    if (data === 'new_patient' || data === 'cancel_all' || data === 'ward_cancel') {
      userSessions.delete(chatId);
      await sendMessage(
        chatId,
        '🔄 <b>به منوی اصلی بازگشتید.</b>\nلطفاً یکی از دو بخش زیر را انتخاب فرمایید:',
        getMainReplyKeyboard(webAppUrl)
      );
      return;
    }

    if (data === 'new_patient_nanda') {
      const newSession: TelegramUserSession = { state: 'waiting_for_nanda_input' };
      userSessions.set(chatId, newSession);
      const promptMsg = `🔄 <b>پرونده بیمار جدید (فرآیند پرستاری ناندا)</b>\n\nهمکار گرامی، لطفاً شرح حال و اطلاعات بالینی بیمار جدید را ارسال فرمایید (متن، پیام صوتی یا عکس مدارک):`;
      await sendMessage(chatId, promptMsg, getCancelReplyKeyboard());
      return;
    }

    if (data === 'new_patient_report') {
      const newSession: TelegramUserSession = { state: 'waiting_for_report_ward' };
      userSessions.set(chatId, newSession);
      const promptMsg = `🏥 <b>نگارش گزارش برای بیمار جدید</b>\n\nهمکار گرامی، لطفاً بخش بیمارستانی مورد نظر خود را انتخاب فرمایید:`;
      await sendMessage(chatId, promptMsg, getWardsInlineKeyboard());
      return;
    }

    if (data === 'nanda_prompt_input') {
      const session = userSessions.get(chatId) || {};
      session.state = 'waiting_for_nanda_input';
      userSessions.set(chatId, session);
      await sendMessage(
        chatId,
        '✍️ <b>لطفاً شرح حال و اطلاعات بالینی بیمار را ارسال فرمایید:</b>\n\nامکان ارسال به صورت متن، پیام صوتی (ویس) یا تصویر مدارک و آزمایشات فراهم است.',
        getCancelReplyKeyboard()
      );
      return;
    }

    if (data === 'nanda_guidelines_info') {
      const guidelinesMsg = `💡 <b>راهنمای ۱۹ محور جامع بالینی فرآیند پرستاری ناندا:</b>

۱. مشخصات فردی (سن، جنس، وزن، قد، BMI، بیمه)
۲. شکایت اصلی (CC) و تشخیص پزشکی اولیه
۳. تاریخچه بیماری فعلی (PI) و سیر بستری
۴. سوابق بیماری‌های گذشته (PMH)
۵. سوابق اجتماعی و مصرف دخانیات (SH)
۶. سابقه حساسیت دارویی و غذایی (AH)
۷. سابقه دارویی (DH) با دوز و زمان مصرف
۸. سوابق بیماری‌های خانوادگی (FMH)
۹. وضعیت تغذیه و متابولیک (اشتها، بلع، رژیم)
۱۰. الگوی دفع (ادراری، وضعیت مدفوع و I&O)
۱۱. الگوی فعالیت و ورزش (استقلال در ADL)
۱۲. الگوی خواب و استراحت
۱۳. الگوی شناخت و درک (وضعیت هوشیاری و حواس)
۱۴. نیازهای آموزشی بیمار و همراه
۱۵. پارامترهای آزمایشگاهی غیرنرمال
۱۶. علائم حیاتی پایه (BP, PR, RR, SpO2, T)
۱۷. خطرات بالینی (سقوط مورس، زخم بستر برادن)
۱۸. عوامل خطر و اقدامات پیشگیرانه ایمنی
۱۹. معاینه فیزیکی سیستم‌های بدن (عصبی، قلبی، تنفسی)

<i>جهت شروع، اطلاعات بیمار را به صورت متن یا ویس ارسال فرمایید.</i>`;

      const guideBackKeyboard = {
        inline_keyboard: [
          [{ text: '✍️ ارسال شرح حال بیمار', callback_data: 'nanda_prompt_input' }],
          [{ text: '🏠 بازگشت به منوی اصلی', callback_data: 'cancel_all' }],
        ],
      };
      await sendMessage(chatId, guidelinesMsg, guideBackKeyboard);
      return;
    }

    if (data === 'direct_start_nanda') {
      const session = userSessions.get(chatId);
      if (session && session.lastRawInputParts) {
        await assessPatientHistory(chatId, session.lastRawInputParts, session.lastRawInput || '', webAppUrl);
      } else {
        const newSession = userSessions.get(chatId) || {};
        newSession.state = 'waiting_for_nanda_input';
        userSessions.set(chatId, newSession);
        await sendMessage(chatId, '📋 لطفاً شرح حال بیمار را ارسال فرمایید (متن، ویس یا عکس):', getCancelReplyKeyboard());
      }
      return;
    }

    if (data === 'direct_start_report' || data === 'show_wards_menu' || data === 'new_report') {
      const session = userSessions.get(chatId) || {};
      session.state = 'waiting_for_report_ward';
      userSessions.set(chatId, session);

      const promptMsg = `🏥 <b>انتخاب بخش بیمارستان جهت نگارش گزارش پرستاری:</b>\n\nلطفاً بخش مورد نظر خود را انتخاب فرمایید:`;
      await sendMessage(chatId, promptMsg, getWardsInlineKeyboard());
      return;
    }

    if (data === 'generate_nanda') {
      const session = userSessions.get(chatId);
      if (session && session.lastStructuredAssessment) {
        await generateNandaProcess(chatId, session, webAppUrl);
      } else {
        await sendMessage(chatId, '⚠️ ابتدا باید شرح حال بیمار ثبت شود.', getMainReplyKeyboard(webAppUrl));
      }
      return;
    }

    // Ward Selection
    if (typeof data === 'string' && data.startsWith('ward_select_')) {
      const wardKey = data.replace('ward_select_', '');
      const session = userSessions.get(chatId) || {};
      session.selectedWard = wardKey;

      // If user had existing report parts (e.g. changing ward from confirmation screen)
      if (session.reportParts && session.reportParts.length > 0) {
        userSessions.set(chatId, session);
        await sendReportConfirmationPrompt(chatId, session, webAppUrl, `🏥 <b>بخش بیمارستانی به ${(WARDS_LIST[wardKey] || WARDS_LIST.general).name} تغییر یافت.</b>`);
        return;
      }

      // If user had sent voice/text/photo before choosing ward
      if (session.lastRawInputParts && session.lastRawInputParts.length > 0) {
        const partsToProcess = session.lastRawInputParts;
        session.lastRawInputParts = undefined;
        session.reportParts = partsToProcess;
        session.reportDescriptions = [session.lastRawInput || '📎 ورودی اولیه بالینی'];
        session.lastRawInput = undefined;
        session.state = 'report_ready_to_confirm';
        userSessions.set(chatId, session);

        await sendReportConfirmationPrompt(chatId, session, webAppUrl);
        return;
      }

      session.lastRawInputParts = undefined;
      session.lastRawInput = undefined;

      session.state = 'waiting_for_report_input';
      userSessions.set(chatId, session);

      const guideText = getWardInstructionsText(wardKey);
      const changeWardKeyboard = {
        inline_keyboard: [
          [
            { text: '🔄 تغییر بخش بیمارستانی', callback_data: 'show_wards_menu' },
            { text: '❌ انصراف', callback_data: 'cancel_all' }
          ]
        ]
      };
      await sendMessage(chatId, guideText, changeWardKeyboard);
      return;
    }

    // Shift report: Confirm and generate
    if (data === 'report_confirm_generate') {
      const session = userSessions.get(chatId);
      if (session && session.reportParts && session.reportParts.length > 0) {
        await generateNursingShiftReport(chatId, session, session.reportParts, webAppUrl);
      } else {
        await sendMessage(chatId, '⚠️ اطلاعاتی برای تدوین گزارش یافت نشد.', getMainReplyKeyboard(webAppUrl));
      }
      return;
    }

    // Shift report: Add details
    if (data === 'report_add_details') {
      const session = userSessions.get(chatId) || {};
      session.state = 'waiting_for_report_append';
      userSessions.set(chatId, session);

      const appendPrompt = `➕ <b>افزودن جزئیات به گزارش پرستاری:</b>\n\n` +
        `همکار گرامی، لطفاً توضیحات تکمیلی، علائم جدید، آزمایشات یا اطلاعات بیمار را به صورت <b>متن یا پیام صوتی (ویس)</b> ارسال فرمایید تا به گزارش فعلی اضافه گردد.\n\n` +
        `<i>(در صورت انصراف، دکمه <b>«🔙 انصراف از افزودن و بازگشت»</b> را لمس فرمایید)</i>`;
      await sendMessage(chatId, appendPrompt, getReportAppendReplyKeyboard());
      return;
    }

    // Shift report: Edit text (replace)
    if (data === 'report_edit_text') {
      const session = userSessions.get(chatId) || {};
      session.state = 'waiting_for_report_edit';
      userSessions.set(chatId, session);

      const editPrompt = `✏️ <b>ویرایش و جایگزینی کامل متن گزارش:</b>\n\n` +
        `همکار گرامی، لطفاً متن یا پیام صوتی (ویس) جدید خود را ارسال فرمایید.\n\n` +
        `⚠️ <i>توجه: اطلاعات جدید به طور کامل <b>جایگزین اطلاعات قبلی</b> خواهد شد.</i>\n\n` +
        `<i>(در صورت انصراف، دکمه <b>«🔙 انصراف از ویرایش و بازگشت»</b> را لمس فرمایید)</i>`;
      await sendMessage(chatId, editPrompt, getReportEditReplyKeyboard());
      return;
    }

    // Shift report download Word
    if (data === 'download_report_docx') {
      const session = userSessions.get(chatId);
      if (!session || !session.lastNursingReport) {
        await sendMessage(chatId, '⚠️ گزارشی برای دانلود یافت نشد. لطفاً ابتدا اطلاعات شیفت را ارسال کنید.');
        return;
      }
      await sendChatAction(chatId, 'upload_document');
      try {
        const docxBuf = await generateDocxBuffer('گزارش پرستاری شیفت', session.lastNursingReport);
        await sendDocument(
          chatId,
          docxBuf,
          'Nursing_Shift_Report.docx',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          '📝 فایل Microsoft Word گزارش پرستاری شیفت (راست‌چین و استاندارد)'
        );
      } catch (err) {
        console.error('Error generating shift report docx:', err);
        await sendMessage(chatId, '❌ خطا در ارسال فایل Word گزارش.');
      }
      return;
    }

    // Shift report download PDF
    if (data === 'download_report_pdf') {
      const session = userSessions.get(chatId);
      if (!session || !session.lastNursingReport) {
        await sendMessage(chatId, '⚠️ گزارشی برای دانلود یافت نشد. لطفاً ابتدا اطلاعات شیفت را ارسال کنید.');
        return;
      }
      await sendChatAction(chatId, 'upload_document');
      try {
        const pdfBuf = await generatePdfBuffer('گزارش پرستاری شیفت', session.lastNursingReport);
        await sendDocument(
          chatId,
          pdfBuf,
          'Nursing_Shift_Report.pdf',
          'application/pdf',
          '📄 فایل PDF گزارش پرستاری شیفت (راست‌چین)'
        );
      } catch (err) {
        console.error('Error generating shift report pdf:', err);
        await sendMessage(chatId, '❌ خطا در ارسال فایل PDF گزارش.');
      }
      return;
    }

    // NANDA download Word
    if (data === 'download_nanda_docx') {
      const session = userSessions.get(chatId);
      if (!session || (!session.lastStructuredAssessment && !session.lastNursingProcess)) {
        await sendMessage(chatId, '⚠️ اطلاعاتی برای پرونده یافت نشد.');
        return;
      }
      await sendChatAction(chatId, 'upload_document');
      try {
        const fullContent = `# شرح حال اولیه بیمار\n${session.lastStructuredAssessment || ''}\n\n# فرآیند پرستاری ناندا (NANDA)\n${session.lastNursingProcess || ''}`;
        const docxBuf = await generateDocxBuffer('پرونده و فرآیند پرستاری ناندا', fullContent);
        await sendDocument(
          chatId,
          docxBuf,
          'Nursing_Care_Plan_NANDA.docx',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          '📝 فایل Microsoft Word پرونده و فرآیند ناندا'
        );
      } catch (err) {
        console.error('Error generating NANDA docx:', err);
        await sendMessage(chatId, '❌ خطا در ارسال فایل Word پرونده.');
      }
      return;
    }

    // NANDA download PDF
    if (data === 'download_nanda_pdf') {
      const session = userSessions.get(chatId);
      if (!session || (!session.lastStructuredAssessment && !session.lastNursingProcess)) {
        await sendMessage(chatId, '⚠️ اطلاعاتی برای پرونده یافت نشد.');
        return;
      }
      await sendChatAction(chatId, 'upload_document');
      try {
        const fullContent = `# شرح حال اولیه بیمار\n${session.lastStructuredAssessment || ''}\n\n# فرآیند پرستاری ناندا (NANDA)\n${session.lastNursingProcess || ''}`;
        const pdfBuf = await generatePdfBuffer('پرونده و فرآیند پرستاری ناندا', fullContent);
        await sendDocument(
          chatId,
          pdfBuf,
          'Nursing_Care_Plan_NANDA.pdf',
          'application/pdf',
          '📄 فایل PDF پرونده و فرآیند ناندا'
        );
      } catch (err) {
        console.error('Error generating NANDA pdf:', err);
        await sendMessage(chatId, '❌ خطا در ارسال فایل PDF پرونده.');
      }
      return;
    }
  }

  async function startLongPolling() {
    if (isPolling) return;
    isPolling = true;

    console.log('🔄 Telegram Bot long-polling started with persistent offset:', globalPollingOffset);

    while (isPolling) {
      try {
        const res = await tgApi('getUpdates', {
          offset: globalPollingOffset,
          timeout: 25,
          allowed_updates: ['message', 'callback_query'],
        }, 40000);

        if (res && res.ok && Array.isArray(res.result)) {
          for (const update of res.result) {
            globalPollingOffset = Math.max(globalPollingOffset, update.update_id + 1);
            if (isUpdateAlreadyProcessed(update.update_id)) {
              continue;
            }
            if (update.message) {
              console.log(`📩 دریافت پیام در تلگرام از چت ${update.message.chat.id}: "${update.message.text || 'مدیا'}"`);
              await handleMessage(update.message);
            } else if (update.callback_query) {
              console.log(`🔘 کلیک دکمه شیشه‌ای از چت ${update.callback_query.message?.chat?.id}: "${update.callback_query.data}"`);
              await handleCallbackQuery(update.callback_query);
            }
          }
        } else if (res && !res.ok) {
          if (res.error !== 'TIMEOUT') {
            console.warn('Telegram getUpdates returned non-ok:', res.description || res.error);
            await delay(3000);
          }
        }
      } catch (err: any) {
        console.error('Telegram polling cycle error:', err.message || err);
        await delay(3000);
      }
    }
  }

  async function processWebhookUpdate(update: any) {
    if (update.update_id && isUpdateAlreadyProcessed(update.update_id)) {
      return;
    }
    if (update.message) {
      await handleMessage(update.message);
    } else if (update.callback_query) {
      await handleCallbackQuery(update.callback_query);
    }
  }

  checkBot();

  return {
    processWebhookUpdate,
    getStatus: () => botStatus,
  };
}
