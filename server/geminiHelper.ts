import { GoogleGenAI } from '@google/genai';

export const FALLBACK_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
];

export interface GenerateParams {
  contents: any;
  config?: {
    systemInstruction?: string;
    temperature?: number;
  };
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export function getAllApiKeys(): string[] {
  const keys: string[] = [];
  if (process.env.GEMINI_API_KEYS) {
    const list = process.env.GEMINI_API_KEYS.split(',').map(k => k.trim()).filter(Boolean);
    for (const k of list) {
      if (!keys.includes(k)) keys.push(k);
    }
  }
  if (process.env.GEMINI_API_KEY) {
    const list = process.env.GEMINI_API_KEY.split(',').map(k => k.trim()).filter(Boolean);
    for (const k of list) {
      if (!keys.includes(k)) keys.push(k);
    }
  }
  return keys;
}

let keyCursor = 0;
const clientCache = new Map<string, GoogleGenAI>();

function getClientForKey(apiKey: string): GoogleGenAI {
  let client = clientCache.get(apiKey);
  if (!client) {
    client = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    clientCache.set(apiKey, client);
  }
  return client;
}

function formatGeminiErrorMessage(err: any): string {
  const rawMsg = err?.message || String(err);

  if (rawMsg.includes('503') || rawMsg.includes('high demand') || rawMsg.includes('UNAVAILABLE')) {
    return 'سرورهای هوش مصنوعی گوگل در این لحظه با ترافیک موقتی بالا (High Demand) مواجه شدند. اطلاعات و ویس‌های شما کاملاً ذخیره شده است؛ لطفاً ۱ دقیقه دیگر مجدداً دکمه «تلاش مجدد» را لمس فرمایید.';
  }

  if (rawMsg.includes('429') || rawMsg.includes('quota') || rawMsg.includes('RESOURCE_EXHAUSTED')) {
    return 'سقف درخواست‌های لحظه‌ای هوش مصنوعی (Quota Exceeded) موقتاً پر شده است. لطفاً حدود ۱ دقیقه دیگر مجدداً تلاش کنید.';
  }

  if (rawMsg.includes('SAFETY') || rawMsg.includes('BLOCKED')) {
    return 'محتوای بالینی ارسالی توسط فیلترهای استاندارد هوش مصنوعی بلاک شد. لطفاً شرح حال را با کلمات بالینی مجدداً ارسال نمایید.';
  }

  try {
    const jsonMatch = rawMsg.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed.error?.message) {
        if (parsed.error.code === 503 || parsed.error.status === 'UNAVAILABLE') {
          return 'سرورهای هوش مصنوعی گوگل در این لحظه با ترافیک موقتی بالا (High Demand) مواجه شدند. لطفاً لحظاتی بعد دکمه تلاش مجدد را بزنید.';
        }
        return parsed.error.message;
      }
    }
  } catch {}

  return rawMsg;
}

export async function generateContentWithFallback(defaultAi: GoogleGenAI, params: GenerateParams) {
  const allKeys = getAllApiKeys();
  const clientsToTry: GoogleGenAI[] = [];

  if (allKeys.length > 0) {
    // Round-robin key selection
    for (let i = 0; i < allKeys.length; i++) {
      const idx = (keyCursor + i) % allKeys.length;
      clientsToTry.push(getClientForKey(allKeys[idx]));
    }
    keyCursor = (keyCursor + 1) % allKeys.length;
  } else {
    clientsToTry.push(defaultAi);
  }

  let lastError: any = null;

  // Try each model with intelligent retry & backoff
  for (let modelIndex = 0; modelIndex < FALLBACK_MODELS.length; modelIndex++) {
    const model = FALLBACK_MODELS[modelIndex];

    // For each model, try available keys if multi-key is configured
    for (let clientIndex = 0; clientIndex < clientsToTry.length; clientIndex++) {
      const aiClient = clientsToTry[clientIndex];

      try {
        const response = await aiClient.models.generateContent({
          model,
          contents: params.contents,
          config: params.config,
        });

        if (response && response.text) {
          if (modelIndex > 0 || clientIndex > 0) {
            console.log(`[Gemini Resilient] Succeeded using model "${model}" (client ${clientIndex + 1}/${clientsToTry.length})`);
          }
          return response;
        }
      } catch (err: any) {
        lastError = err;
        const errMsg = err?.message || String(err);
        const isUnavailableOrRateLimited =
          errMsg.includes('503') ||
          errMsg.includes('high demand') ||
          errMsg.includes('UNAVAILABLE') ||
          errMsg.includes('429') ||
          errMsg.includes('RESOURCE_EXHAUSTED');

        console.warn(`[Gemini Resilient] Model "${model}" (client ${clientIndex + 1}) failed: ${errMsg.substring(0, 160)}`);

        if (isUnavailableOrRateLimited) {
          // If we have another client/key for the same model, brief pause and try it
          if (clientIndex < clientsToTry.length - 1) {
            await sleep(600);
            continue;
          }

          // If moving to next model due to 503/429, quickly switch to next model cluster
          if (modelIndex < FALLBACK_MODELS.length - 1) {
            const backoffDelay = 250;
            console.log(`[Gemini Resilient] Model "${model}" unavailable. Quickly falling back (${backoffDelay}ms) to next model...`);
            await sleep(backoffDelay);
          }
        }
      }
    }
  }

  // All models and keys exhausted: throw a clean, human-readable Persian error
  const friendlyMessage = formatGeminiErrorMessage(lastError);
  const errorToThrow = new Error(friendlyMessage);
  (errorToThrow as any).originalError = lastError;
  throw errorToThrow;
}

