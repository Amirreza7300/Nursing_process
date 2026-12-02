import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';
import { initTelegramBot, getTelegramBotStatus } from './server/telegramBot.js';
import { generatePdfBuffer } from './server/pdfGenerator.js';
import { generateDocxBuffer } from './server/docxGenerator.js';
import { generateContentWithFallback } from './server/geminiHelper.js';
import { getNandaGuidelinePrompt } from './server/nandaDatabase.js';
import { WARDS_LIST, getNursingReportSystemInstruction } from './server/nursingReportHelper.js';

dotenv.config();

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '20mb' }));

  let aiClient: GoogleGenAI | null = null;
  const getAIClient = (): GoogleGenAI => {
    if (!aiClient) {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        throw new Error('کلید API پیدا نشد. لطفاً کلید GEMINI_API_KEY را تنظیم کنید.');
      }
      aiClient = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });
    }
    return aiClient;
  };

  // Initialize Telegram Bot Service (Automatic Webhook on Render / Polling on Local & AI Studio Preview)
  const externalAppUrl = process.env.APP_URL || process.env.RENDER_EXTERNAL_URL;
  const telegramBotService = initTelegramBot(getAIClient, externalAppUrl);

  // Health check endpoint (keeps Render free web service awake via UptimeRobot/cron and supports Render health checks)
  app.get('/health', (req, res) => {
    res.status(200).json({
      status: 'ok',
      bot: getTelegramBotStatus(),
      timestamp: new Date().toISOString(),
    });
  });

  // Telegram status endpoint
  app.get('/api/telegram/status', (req, res) => {
    res.json(getTelegramBotStatus());
  });

  // Telegram webhook endpoint
  app.post('/api/telegram/webhook', async (req, res) => {
    const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
    if (webhookSecret) {
      const headerSecret = req.headers['x-telegram-bot-api-secret-token'];
      if (headerSecret !== webhookSecret) {
        console.warn('⚠️ رد درخواست وبهوک: توکن امنیتی Secret تطابق ندارد.');
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
    }

    if (telegramBotService) {
      try {
        await telegramBotService.processWebhookUpdate(req.body);
      } catch (err) {
        console.error('Error processing Telegram webhook update:', err);
      }
    }
    res.sendStatus(200);
  });

  // API Route 1: Generate Structured Assessment
  app.post('/api/assess', async (req, res) => {
    try {
      const ai = getAIClient();
      const { rawInput, parts } = req.body;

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

در انتهای پاسخ خود، این جمله را اضافه کنید:
"**آیا مایل هستید بر اساس این شرح حال جامع، فرآیند پرستاری ناندا (شامل تشخیص‌ها، اهداف و مداخلات) را برای شما تدوین کنم؟**"

پاسخ را با فرمت Markdown و با لحن کاملاً حرفه‌ای و پزشکی ارائه دهید.`;

      let contentsPayload: any = rawInput;
      if (parts && Array.isArray(parts) && parts.length > 0) {
        contentsPayload = { parts };
      }

      const response = await generateContentWithFallback(ai, {
        contents: contentsPayload,
        config: {
          systemInstruction,
          temperature: 0.5,
        },
      });

      if (response.text) {
        res.json({ text: response.text });
      } else {
        res.status(500).json({ error: 'پاسخی از مدل هوش مصنوعی دریافت نشد.' });
      }
    } catch (error: any) {
      console.error('Error in /api/assess:', error);
      res.status(500).json({ error: error.message || 'خطایی در سرور رخ داد.' });
    }
  });

  // API Route 2: Generate Nursing Process
  app.post('/api/nursing-process', async (req, res) => {
    try {
      const ai = getAIClient();
      const { structuredAssessment } = req.body;

      const systemInstruction = `شما یک استاد و متخصص پرستاری بالینی هستید که با استانداردهای ناندا (NANDA-I)، پیامدهای پرستاری (NOC) و مداخلات پرستاری (NIC) تسلط کامل دارید.
کاربر یک شرح حال پرستاری کامل و ساختاریافته به شما می‌دهد. شما باید بر اساس این شرح حال، یک فرآیند پرستاری (Nursing Process) کامل، جامع و کاربردی ارائه دهید.

${getNandaGuidelinePrompt()}

ساختار پاسخ شما باید شامل موارد زیر باشد (از فرمت Markdown استفاده کنید):
۱. **تشخیص‌های پرستاری ناندا (NANDA Diagnoses):** حداقل ۵ تا ۷ تشخیص اصلی به ترتیب اولویت (عناوین موکداً از دیتابیس رسمی ناندا بالا انتخاب شده و حتماً با فرمت کامل PES: مشکل Problem + علت Etiology + علائم Signs/Symptoms نوشته شوند).
۲. **اهداف و پیامدها (NOC):** اهداف کوتاه‌مدت و بلندمدت قابل اندازه‌گیری برای هر تشخیص.
۳. **مداخلات پرستاری (NIC):** مداخلات دقیق، علمی، عملی و اولویت‌بندی شده همراه با ذکر دلیل علمی (Rationale) برای هر مداخله (با استفاده کامل از خلاقیت و دانش بالینی خود).
۴. **ارزشیابی (Evaluation):** معیارهای ارزیابی موفقیت مداخلات.

پاسخ باید کاملاً به زبان فارسی، علمی، دقیق و با لحن حرفه‌ای باشد.`;

      const response = await generateContentWithFallback(ai, {
        contents: structuredAssessment,
        config: {
          systemInstruction,
          temperature: 0.4,
        },
      });

      if (response.text) {
        res.json({ text: response.text });
      } else {
        res.status(500).json({ error: 'پاسخی از مدل هوش مصنوعی دریافت نشد.' });
      }
    } catch (error: any) {
      console.error('Error in /api/nursing-process:', error);
      res.status(500).json({ error: error.message || 'خطایی در سرور رخ داد.' });
    }
  });

  // API Route 3: Download Word (.docx) Document
  app.post('/api/export/docx', async (req, res) => {
    try {
      const { title = 'پرونده و فرآیند پرستاری ناندا', content = '' } = req.body;
      const buffer = await generateDocxBuffer(title, content);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      res.setHeader('Content-Disposition', 'attachment; filename="Full_Nursing_Record_NANDA.docx"');
      res.send(buffer);
    } catch (error: any) {
      console.error('Error in /api/export/docx:', error);
      res.status(500).json({ error: 'خطا در تولید فایل Word' });
    }
  });

  // API Route 4: Download PDF (.pdf) Document
  app.post('/api/export/pdf', async (req, res) => {
    try {
      const { title = 'پرونده و فرآیند پرستاری ناندا', content = '' } = req.body;
      const buffer = await generatePdfBuffer(title, content);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="Full_Nursing_Record_NANDA.pdf"');
      res.send(buffer);
    } catch (error: any) {
      console.error('Error in /api/export/pdf:', error);
      res.status(500).json({ error: 'خطا در تولید فایل PDF' });
    }
  });

  // API Route 5: Get Wards list for Nursing Shift Reports
  app.get('/api/wards', (req, res) => {
    res.json(Object.values(WARDS_LIST));
  });

  // API Route 6: Generate Nursing Shift Report
  app.post('/api/nursing-report', async (req, res) => {
    try {
      const { wardKey = 'general', shiftData = '', parts } = req.body;
      if (!shiftData && (!parts || parts.length === 0)) {
        return res.status(400).json({ error: 'اطلاعات شیفت و اقدامات بیمار ارسال نشده است.' });
      }

      const client = getAIClient();
      const systemInstruction = getNursingReportSystemInstruction(wardKey);

      let contents: any = shiftData;
      if (parts && Array.isArray(parts) && parts.length > 0) {
        contents = { parts: shiftData ? [...parts, { text: shiftData }] : parts };
      }

      const response = await generateContentWithFallback(client, {
        contents,
        config: {
          systemInstruction,
          temperature: 0.4,
        },
      });

      if (response.text) {
        res.json({ report: response.text });
      } else {
        res.status(500).json({ error: 'پاسخی از مدل هوش مصنوعی دریافت نشد.' });
      }
    } catch (error: any) {
      console.error('Error in /api/nursing-report:', error);
      res.status(500).json({ error: error.message || 'خطا در نگارش گزارش پرستاری.' });
    }
  });

  // Vite middleware for dev or static serving for prod
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
