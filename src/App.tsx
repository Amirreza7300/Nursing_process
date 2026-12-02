import { useState, useRef, useEffect } from 'react';
import Markdown from 'react-markdown';
import { 
  Stethoscope, Activity, FileText, Loader2, AlertCircle, Sparkles, Trash2, 
  CheckCircle2, ArrowRight, ArrowLeft, ClipboardList, Copy, Check, Upload, 
  X, Image as ImageIcon, File as FileIcon, Printer, Bot, Share2, ExternalLink, 
  HelpCircle, RefreshCw
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

declare global {
  interface Window {
    Telegram?: {
      WebApp?: {
        ready: () => void;
        expand: () => void;
        close: () => void;
        initDataUnsafe?: {
          user?: {
            id: number;
            first_name: string;
            last_name?: string;
            username?: string;
          };
        };
        themeParams?: Record<string, string>;
        sendData: (data: string) => void;
        openTelegramLink: (url: string) => void;
      };
    };
  }
}

export default function App() {
  const [rawInput, setRawInput] = useState('');
  const [structuredAssessment, setStructuredAssessment] = useState('');
  const [nursingProcess, setNursingProcess] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [copied, setCopied] = useState<boolean>(false);
  const [files, setFiles] = useState<File[]>([]);

  // Nursing Report Tab States
  const [activeTab, setActiveTab] = useState<'nanda' | 'report'>('nanda');
  const [selectedWard, setSelectedWard] = useState<string>('internal');
  const [reportInput, setReportInput] = useState('');
  const [reportResult, setReportResult] = useState('');
  const [reportLoading, setReportLoading] = useState(false);

  // Telegram States
  const [isTelegramWebApp, setIsTelegramWebApp] = useState(false);
  const [tgUser, setTgUser] = useState<{ id?: number; first_name?: string; username?: string } | null>(null);
  const [showTelegramModal, setShowTelegramModal] = useState(false);
  const [botStatus, setBotStatus] = useState<{ active: boolean; botInfo?: { username: string; first_name: string }; error?: string } | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);

  const fetchBotStatus = async () => {
    setCheckingStatus(true);
    try {
      const res = await fetch('/api/telegram/status');
      const data = await res.json();
      setBotStatus(data);
    } catch {
      setBotStatus({ active: false, error: 'خطا در ارتباط با سرور.' });
    } finally {
      setCheckingStatus(false);
    }
  };

  useEffect(() => {
    // Check if running inside Telegram Web App
    if (window.Telegram?.WebApp) {
      const tg = window.Telegram.WebApp;
      tg.ready();
      tg.expand();
      setIsTelegramWebApp(true);
      if (tg.initDataUnsafe?.user) {
        setTgUser(tg.initDataUnsafe.user);
      }
    }

    fetchBotStatus();
  }, []);

  const handleCopy = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      const newFiles = Array.from(e.target.files);
      setFiles(prev => [...prev, ...newFiles]);
    }
  };

  const removeFile = (index: number) => {
    setFiles(prev => prev.filter((_, i) => i !== index));
  };

  const fileToGenerativePart = async (file: File) => {
    return new Promise<{ inlineData: { data: string; mimeType: string } }>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const base64Data = (reader.result as string).split(',')[1];
        resolve({
          inlineData: {
            data: base64Data,
            mimeType: file.type
          }
        });
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  };

  const handlePrint = () => {
    window.print();
  };

  const handleDownloadDocx = async (title: string, content: string) => {
    try {
      const res = await fetch('/api/export/docx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, content }),
      });
      if (res.ok) {
        const blob = await res.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'Nursing_Record_NANDA.docx';
        document.body.appendChild(a);
        a.click();
        a.remove();
      } else {
        alert('خطایی در دانلود فایل Word رخ داد.');
      }
    } catch {
      alert('خطایی در ارتباط با سرور رخ داد.');
    }
  };

  const handleDownloadPdf = async (title: string, content: string) => {
    try {
      const res = await fetch('/api/export/pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, content }),
      });
      if (res.ok) {
        const blob = await res.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'Nursing_Record_NANDA.pdf';
        document.body.appendChild(a);
        a.click();
        a.remove();
      } else {
        alert('خطایی در دانلود فایل PDF رخ داد.');
      }
    } catch {
      alert('خطایی در ارتباط با سرور رخ داد.');
    }
  };

  const handleShareToTelegram = (title: string, textContent: string) => {
    const summaryText = `🩺 *${title}*\n\n${textContent.substring(0, 300)}...\n\n📌 تولید شده توسط دستیار هوشمند پرستاری ناندا`;
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(window.location.href)}&text=${encodeURIComponent(summaryText)}`;
    
    if (window.Telegram?.WebApp?.openTelegramLink) {
      window.Telegram.WebApp.openTelegramLink(shareUrl);
    } else {
      window.open(shareUrl, '_blank');
    }
  };

  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [step]);

  const generateStructuredAssessment = async () => {
    if (!rawInput.trim() && files.length === 0) {
      setError('لطفاً شرح حال اولیه بیمار را وارد کنید یا فایلی آپلود کنید.');
      return;
    }

    setLoading(true);
    setError('');

    try {
      const parts: any[] = [];
      if (rawInput.trim()) {
        parts.push({ text: rawInput });
      }
      
      for (const file of files) {
        try {
          const part = await fileToGenerativePart(file);
          parts.push(part);
        } catch (e) {
          console.error("Error reading file", e);
        }
      }

      if (parts.length === 0) {
        setError('لطفاً شرح حال بیمار را وارد کنید یا فایلی آپلود کنید.');
        setLoading(false);
        return;
      }

      const res = await fetch('/api/assess', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawInput, parts }),
      });

      const data = await res.json();

      if (res.ok && data.text) {
        setStructuredAssessment(data.text);
        setStep(2);
      } else {
        setError(data.error || 'خطایی در دریافت پاسخ رخ داد. لطفاً دوباره تلاش کنید.');
      }
    } catch (err: any) {
      console.error(err);
      setError(err.message || 'خطایی در ارتباط با سرور رخ داد.');
    } finally {
      setLoading(false);
    }
  };

  const generateNursingProcess = async () => {
    setLoading(true);
    setError('');

    try {
      const res = await fetch('/api/nursing-process', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ structuredAssessment }),
      });

      const data = await res.json();

      if (res.ok && data.text) {
        setNursingProcess(data.text);
        setStep(3);
      } else {
        setError(data.error || 'خطایی در دریافت پاسخ رخ داد. لطفاً دوباره تلاش کنید.');
      }
    } catch (err: any) {
      console.error(err);
      setError(err.message || 'خطایی در ارتباط با سرور رخ داد.');
    } finally {
      setLoading(false);
    }
  };

  const handleReset = () => {
    setRawInput('');
    setStructuredAssessment('');
    setNursingProcess('');
    setError('');
    setFiles([]);
    setStep(1);
    setReportInput('');
    setReportResult('');
  };

  const WARDS_DATA = [
    { key: 'internal', name: 'بخش داخلی', icon: '🏥', desc: 'گوارش، ریه، غدد، عفونی، دیابت' },
    { key: 'ccu', name: 'بخش CCU و قلب', icon: '🫀', desc: 'سندرم‌های کرونری حاد، نارسایی قلبی، آریتمی' },
    { key: 'icu', name: 'مراقبت‌های ویژه ICU', icon: '🫁', desc: 'پروتکل ۹ گانه، ونتیلاتور، سدیشن، GCS، لاین‌ها' },
    { key: 'psychiatry', name: 'بخش روان‌پزشکی', icon: '🧠', desc: 'خلق، رفتار، هذیان، توهم، بلع داروها' },
    { key: 'surgery', name: 'بخش جراحی عمومی', icon: '🔪', desc: 'مراقبت‌های پس از عمل، محل جراحی، درن، درد' },
    { key: 'pediatrics', name: 'اطفال و نوزادان', icon: '👶', desc: 'کودکان، دیسترس تنفسی، میکروست، ایمنی' },
    { key: 'emergency', name: 'بخش اورژانس', icon: '🚑', desc: 'تریاژ، پایدارسازی، مداخلات فوری' },
    { key: 'dialysis', name: 'بخش دیالیز', icon: '🩸', desc: 'دسترسی عروقی، پایش فشار، UF، وزن خشک' },
    { key: 'general', name: 'سایر بخش‌ها / عمومی', icon: '🩺', desc: 'روایت شیفت استاندارد حقوقی و بالینی' },
  ];

  const generateNursingReport = async () => {
    if (!reportInput.trim() && files.length === 0) {
      setError('لطفاً اطلاعات شیفت، علائم حیاتی یا اقدامات انجام‌شده را وارد کنید.');
      return;
    }
    setReportLoading(true);
    setError('');

    try {
      const parts: any[] = [];
      for (const file of files) {
        try {
          const part = await fileToGenerativePart(file);
          parts.push(part);
        } catch (e) {
          console.error("Error reading file", e);
        }
      }

      const res = await fetch('/api/nursing-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          wardKey: selectedWard,
          shiftData: reportInput,
          parts: parts.length > 0 ? parts : undefined,
        }),
      });

      const data = await res.json();
      if (res.ok && data.report) {
        setReportResult(data.report);
      } else {
        setError(data.error || 'خطایی در نگارش گزارش پرستاری رخ داد.');
      }
    } catch (err: any) {
      setError(err.message || 'خطا در ارتباط با سرور.');
    } finally {
      setReportLoading(false);
    }
  };

  return (
    <div className="min-h-screen text-slate-900 font-sans p-4 md:p-8 selection:bg-teal-600 selection:text-white pb-24">
      <div className="max-w-5xl mx-auto space-y-6">
        
        {/* Telegram WebApp Banner if inside Telegram */}
        {isTelegramWebApp && (
          <div className="bg-sky-500/10 border border-sky-500/30 text-sky-800 px-4 py-2.5 rounded-2xl flex items-center justify-between text-sm font-medium no-print backdrop-blur-md">
            <div className="flex items-center gap-2">
              <Bot size={20} className="text-sky-600 shrink-0" />
              <span>
                {tgUser ? `خوش آمدید، ${tgUser.first_name} 👋 (اجرا شده در مینی‌اپ تلگرام)` : 'اجرا شده در محیط مینی‌اپ تلگرام (TWA)'}
              </span>
            </div>
            <span className="bg-sky-600 text-white text-xs px-2.5 py-1 rounded-full font-bold">
              Telegram WebApp
            </span>
          </div>
        )}

        {/* Header */}
        <motion.header 
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-white/80 backdrop-blur-xl rounded-3xl shadow-xl shadow-slate-200/50 border border-white p-6 md:p-8 flex flex-col sm:flex-row items-center gap-6 text-center sm:text-right no-print"
        >
          <div className="bg-gradient-to-br from-teal-400 to-emerald-600 p-4 rounded-2xl text-white shrink-0 shadow-lg shadow-teal-500/30">
            <Stethoscope size={40} />
          </div>
          <div className="flex-1">
            <div className="flex flex-wrap items-center justify-center sm:justify-start gap-3">
              <h1 className="text-2xl sm:text-3xl font-extrabold bg-clip-text text-transparent bg-gradient-to-r from-teal-700 to-emerald-600">
                دستیار هوشمند فرآیند پرستاری ناندا
              </h1>
            </div>
            <p className="text-slate-500 mt-2 text-base sm:text-lg">
              تبدیل شرح حال خام به پرونده استاندارد و تدوین خودکار فرآیند پرستاری جامع
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2 shrink-0">
            {step > 1 && activeTab === 'nanda' && (
              <button 
                onClick={handleReset}
                className="flex items-center gap-2 px-3.5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-2xl transition-colors font-medium text-sm"
              >
                <Trash2 size={18} />
                <span>شروع مجدد</span>
              </button>
            )}
            {activeTab === 'report' && (reportInput || reportResult) && (
              <button 
                onClick={() => { setReportInput(''); setReportResult(''); }}
                className="flex items-center gap-2 px-3.5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-2xl transition-colors font-medium text-sm"
              >
                <Trash2 size={18} />
                <span>گزارش جدید</span>
              </button>
            )}
          </div>
        </motion.header>

        {/* Module Switcher Tabs */}
        <div className="flex bg-slate-200/70 p-1.5 rounded-2xl max-w-lg mx-auto no-print backdrop-blur-md shadow-inner">
          <button
            onClick={() => setActiveTab('nanda')}
            className={`flex-1 py-2.5 px-4 rounded-xl font-bold text-sm md:text-base flex items-center justify-center gap-2 transition-all ${
              activeTab === 'nanda'
                ? 'bg-white text-teal-700 shadow-md shadow-slate-300'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Stethoscope size={18} />
            <span>فرآیند ناندا (NANDA)</span>
          </button>
          <button
            onClick={() => setActiveTab('report')}
            className={`flex-1 py-2.5 px-4 rounded-xl font-bold text-sm md:text-base flex items-center justify-center gap-2 transition-all ${
              activeTab === 'report'
                ? 'bg-white text-teal-700 shadow-md shadow-slate-300'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileText size={18} />
            <span>نگارش گزارش پرستاری شیفت</span>
          </button>
        </div>

        {/* Stepper (Only for NANDA) */}
        {activeTab === 'nanda' && (
          <div className="flex items-center justify-center gap-2 md:gap-4 mb-6 no-print">
            {[
              { num: 1, label: 'ورود اطلاعات', icon: FileText },
              { num: 2, label: 'تکمیل شرح حال', icon: ClipboardList },
              { num: 3, label: 'فرآیند پرستاری', icon: Activity }
            ].map((s, idx) => (
              <div key={s.num} className="flex items-center">
                <div className={`flex items-center gap-2 px-4 py-2 rounded-full font-bold transition-all ${step >= s.num ? 'bg-teal-600 text-white shadow-md shadow-teal-500/30' : 'bg-slate-200 text-slate-400'}`}>
                  <s.icon size={18} />
                  <span className="hidden sm:inline">{s.label}</span>
                </div>
                {idx < 2 && (
                  <div className={`w-8 md:w-16 h-1 mx-2 rounded-full ${step > s.num ? 'bg-teal-500' : 'bg-slate-200'}`}></div>
                )}
              </div>
            ))}
          </div>
        )}

        <AnimatePresence mode="wait">
          {error && (
            <motion.div 
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="p-4 bg-red-50 text-red-600 rounded-2xl flex items-center gap-3 text-sm font-medium border border-red-100 shadow-sm"
            >
              <AlertCircle size={20} className="shrink-0" />
              <span>{error}</span>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Main Content Area */}
        <div className="bg-white/90 backdrop-blur-xl rounded-3xl shadow-xl shadow-slate-200/50 border border-white overflow-hidden flex flex-col h-[calc(100vh-22rem)] min-h-[500px] print-content">
          
          <div ref={scrollRef} className="flex-1 overflow-y-auto p-6 md:p-8 custom-scrollbar print-content">
            <AnimatePresence mode="wait">
              
              {/* Nursing Shift Report Tab */}
              {activeTab === 'report' && (
                <motion.div
                  key="report-tab"
                  initial={{ opacity: 0, y: 15 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -15 }}
                  className="h-full flex flex-col space-y-5"
                >
                  {!reportResult ? (
                    <>
                      <div>
                        <label className="block text-base font-bold text-slate-800 mb-2">
                          🏥 انتخاب بخش بیمارستان جهت نگارش گزارش:
                        </label>
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-3 gap-2.5">
                          {WARDS_DATA.map((w) => (
                            <button
                              key={w.key}
                              type="button"
                              onClick={() => setSelectedWard(w.key)}
                              className={`p-3 rounded-2xl border text-right transition-all flex flex-col gap-1 cursor-pointer ${
                                selectedWard === w.key
                                  ? 'bg-gradient-to-br from-teal-50 to-emerald-50 border-teal-500 shadow-md shadow-teal-500/10 ring-2 ring-teal-500/20'
                                  : 'bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              <div className="flex items-center gap-2">
                                <span className="text-xl">{w.icon}</span>
                                <span className={`font-bold text-sm ${selectedWard === w.key ? 'text-teal-900' : 'text-slate-800'}`}>
                                  {w.name}
                                </span>
                              </div>
                              <span className="text-xs text-slate-500 truncate">{w.desc}</span>
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="p-4 bg-teal-50/70 border border-teal-200/60 rounded-2xl text-xs md:text-sm text-teal-900 flex items-start gap-3">
                        <Sparkles size={20} className="text-teal-600 shrink-0 mt-0.5" />
                        <div>
                          <p className="font-bold mb-1">
                            استانداردهای بالینی و حقوقی در {WARDS_DATA.find(w => w.key === selectedWard)?.name}:
                          </p>
                          <p className="text-teal-800 leading-relaxed">
                            اطلاعات مربوط به علائم حیاتی، هوشیاری، دارودرمانی، مراقبت‌ها، درن، پانسمان یا آزمایشات شیفت را به صورت خلاصه یا موردی بنویسید؛ هوش مصنوعی آن را در قالب گزارش رسمی، حقوقی و مستند تدوین خواهد کرد.
                          </p>
                        </div>
                      </div>

                      <div className="flex-1 flex flex-col">
                        <label className="block text-base font-bold text-slate-800 mb-2">
                          📋 وضعیت، علائم حیاتی و اقدامات شیفت بیمار:
                        </label>
                        <textarea
                          className="flex-1 w-full resize-none rounded-2xl border-2 border-slate-100 bg-slate-50/50 p-5 focus:ring-0 focus:border-teal-500 outline-none transition-all text-slate-700 leading-relaxed text-base custom-scrollbar shadow-inner min-h-[170px]"
                          placeholder="مثال: شیفت عصر - آقای ۵۸ ساله بستری با آنژین ناپایدار. هوشیار، پوزیشن نیمه‌نشسته. ریتم سینوسی با ریت ۷۸ در مانیتور. فشارخون ۱۳۵/۸۵. درد قفسه سینه ندارد. سرم دکستروز سالین ۵۰۰ سی‌سی با میکروست در حال انفوزیون. داروهای کاردکس شامل آسپرین، پلاویکس و آتورواستاتین در ساعت ۱۸ با آب تجویز شد. جذب و دفع نرمال. سمع ریه پاک و در پایان شیفت علائم حیاتی پایدار تحویل همکار شب شد..."
                          value={reportInput}
                          onChange={(e) => setReportInput(e.target.value)}
                        />
                      </div>

                      <div>
                        <input
                          type="file"
                          id="report-file-upload"
                          multiple
                          className="hidden"
                          onChange={handleFileChange}
                          accept="image/*,application/pdf"
                        />
                        <label
                          htmlFor="report-file-upload"
                          className="flex items-center justify-center gap-2 w-full py-3.5 border-2 border-dashed border-slate-300 rounded-2xl text-slate-500 hover:bg-slate-50 hover:border-teal-400 hover:text-teal-600 transition-colors cursor-pointer"
                        >
                          <Upload size={20} />
                          <span className="text-sm md:text-base font-medium">پیوست عکس کاردکس، نوار قلب، آزمایش یا یادداشت‌های شیفت</span>
                        </label>

                        {files.length > 0 && (
                          <div className="flex flex-wrap gap-2 mt-2">
                            {files.map((file, idx) => (
                              <div key={idx} className="flex items-center gap-2 bg-teal-50 text-teal-800 border border-teal-200 px-3 py-1.5 rounded-xl text-xs font-medium">
                                <span className="truncate max-w-[180px]">{file.name}</span>
                                <button type="button" onClick={() => removeFile(idx)} className="text-slate-400 hover:text-red-500">
                                  <X size={14} />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </>
                  ) : (
                    /* Render Generated Report */
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3 p-4 bg-teal-50/70 border border-teal-200 rounded-2xl no-print">
                        <div className="flex items-center gap-2">
                          <CheckCircle2 size={22} className="text-teal-600" />
                          <span className="font-bold text-teal-900 text-sm md:text-base">
                            گزارش رسمی پرستاری شیفت ({WARDS_DATA.find(w => w.key === selectedWard)?.name})
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            onClick={() => handleCopy(reportResult)}
                            className="flex items-center gap-1.5 px-3 py-1.5 bg-white text-slate-700 hover:bg-slate-100 border border-slate-200 rounded-xl text-xs md:text-sm font-medium transition-colors cursor-pointer"
                          >
                            {copied ? <Check size={16} className="text-teal-600" /> : <Copy size={16} />}
                            <span>{copied ? 'کپی شد' : 'کپی متن'}</span>
                          </button>
                          <button
                            onClick={() => handleDownloadDocx('گزارش پرستاری شیفت', reportResult)}
                            className="flex items-center gap-1.5 px-3 py-1.5 bg-white text-teal-700 hover:bg-teal-50 border border-teal-200 rounded-xl text-xs md:text-sm font-medium transition-colors cursor-pointer"
                          >
                            <FileText size={16} />
                            <span>فایل Word</span>
                          </button>
                          <button
                            onClick={() => handleDownloadPdf('گزارش پرستاری شیفت', reportResult)}
                            className="flex items-center gap-1.5 px-3 py-1.5 bg-white text-teal-700 hover:bg-teal-50 border border-teal-200 rounded-xl text-xs md:text-sm font-medium transition-colors cursor-pointer"
                          >
                            <Printer size={16} />
                            <span>فایل PDF</span>
                          </button>
                        </div>
                      </div>

                      <div className="p-6 bg-slate-50/70 border border-slate-200/80 rounded-2xl text-slate-800 leading-relaxed markdown-body text-right" dir="rtl">
                        <Markdown>{reportResult}</Markdown>
                      </div>
                    </div>
                  )}
                </motion.div>
              )}

              {/* Step 1: Raw Input */}
              {activeTab === 'nanda' && step === 1 && (
                <motion.div 
                  key="step1"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  className="h-full flex flex-col"
                >
                  <div className="mb-4">
                    <h2 className="text-xl font-bold text-slate-800">اطلاعات اولیه بیمار را وارد کنید</h2>
                    <p className="text-slate-500 mt-1">هر اطلاعاتی که از بیمار دارید (حتی ناقص) وارد کنید. هوش مصنوعی آن را تحلیل، مرتب و تکمیل خواهد کرد.</p>
                  </div>
                  <textarea
                    className="flex-1 w-full resize-none rounded-2xl border-2 border-slate-100 bg-slate-50/50 p-5 focus:ring-0 focus:border-teal-500 outline-none transition-all text-slate-700 leading-relaxed text-lg custom-scrollbar shadow-inner min-h-[200px]"
                    placeholder="مثال: یه آقای ۶۵ ساله اومده با تنگی نفس و درد قفسه سینه. میگه دیابت و فشار خون هم داره. تنفسش تنده (۲۸ تا). فشارش ۱۶۰ روی ۹۰. اکسیژنش ۸۸ درصده. خیلی استرس داره و عرق سرد کرده..."
                    value={rawInput}
                    onChange={(e) => setRawInput(e.target.value)}
                  />
                  
                  <div className="mt-4">
                    <input
                      type="file"
                      id="file-upload"
                      multiple
                      className="hidden"
                      onChange={handleFileChange}
                      accept="image/*,application/pdf"
                    />
                    <label
                      htmlFor="file-upload"
                      className="flex items-center justify-center gap-2 w-full py-4 border-2 border-dashed border-slate-300 rounded-2xl text-slate-500 hover:bg-slate-50 hover:border-teal-400 hover:text-teal-600 transition-colors cursor-pointer"
                    >
                      <Upload size={24} />
                      <span className="text-lg font-medium">افزودن عکس یا فایل (آزمایش، پرونده و ...)</span>
                    </label>
                    
                    {files.length > 0 && (
                      <div className="mt-4 flex flex-wrap gap-3">
                        {files.map((file, idx) => (
                          <div key={idx} className="flex items-center gap-2 bg-white border border-slate-200 px-3 py-2 rounded-xl shadow-sm">
                            {file.type.startsWith('image/') ? <ImageIcon size={18} className="text-teal-500" /> : <FileIcon size={18} className="text-blue-500" />}
                            <span className="text-sm text-slate-700 max-w-[150px] truncate" dir="ltr">{file.name}</span>
                            <button onClick={() => removeFile(idx)} className="text-slate-400 hover:text-red-500 transition-colors mr-2">
                              <X size={18} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </motion.div>
              )}

              {/* Step 2: Structured Assessment */}
              {activeTab === 'nanda' && step === 2 && (
                <motion.div 
                  key="step2"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  className="h-full"
                >
                  <div className="mb-6 pb-4 border-b border-slate-100 flex justify-between items-start no-print">
                    <div>
                      <h2 className="text-2xl font-bold text-slate-800">شرح حال ساختاریافته و تکمیل شده</h2>
                      <p className="text-slate-500 mt-1">اطلاعات شما تحلیل و بر اساس استانداردهای پرستاری مرتب و تکمیل شد.</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        onClick={() => handleDownloadDocx('شرح حال ساختاریافته پرستاری', structuredAssessment)}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded-lg transition-colors text-sm font-medium border border-emerald-200"
                        title="دانلود فایل Word (ورد)"
                      >
                        <FileText size={16} />
                        <span className="hidden sm:inline">فایل Word 📝</span>
                      </button>
                      <button
                        onClick={() => handleDownloadPdf('شرح حال ساختاریافته پرستاری', structuredAssessment)}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg transition-colors text-sm font-medium border border-slate-200"
                        title="دانلود فایل PDF"
                      >
                        <Printer size={16} />
                        <span className="hidden sm:inline">فایل PDF 📄</span>
                      </button>
                      <button
                        onClick={() => handleShareToTelegram('شرح حال پرستاری جامع', structuredAssessment)}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-sky-50 hover:bg-sky-100 text-sky-700 rounded-lg transition-colors text-sm font-medium border border-sky-200"
                        title="اشتراک در تلگرام"
                      >
                        <Share2 size={16} />
                        <span className="hidden sm:inline">تلگرام</span>
                      </button>
                      <button
                        onClick={() => handleCopy(structuredAssessment)}
                        className="flex items-center gap-2 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-lg transition-colors text-sm font-medium"
                      >
                        {copied ? <Check size={16} className="text-emerald-600" /> : <Copy size={16} />}
                        <span className="hidden sm:inline">{copied ? 'کپی شد' : 'کپی متن'}</span>
                      </button>
                    </div>
                  </div>
                  <div className="markdown-body text-right" dir="rtl">
                    <Markdown>{structuredAssessment}</Markdown>
                  </div>
                </motion.div>
              )}

              {/* Step 3: Nursing Process */}
              {activeTab === 'nanda' && step === 3 && (
                <motion.div 
                  key="step3"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  className="h-full"
                >
                  <div className="mb-6 pb-4 border-b border-slate-100 flex justify-between items-start no-print">
                    <div className="flex items-center gap-3">
                      <div className="bg-emerald-100 p-2 rounded-lg text-emerald-600">
                        <CheckCircle2 size={28} />
                      </div>
                      <div>
                        <h2 className="text-2xl font-bold text-slate-800">فرآیند پرستاری ناندا (Care Plan)</h2>
                        <p className="text-slate-500 mt-1">طرح مراقبتی جامع بر اساس شرح حال بیمار تدوین شد.</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        onClick={() => handleDownloadDocx('فرآیند پرستاری ناندا (NANDA)', nursingProcess)}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded-lg transition-colors text-sm font-medium border border-emerald-200"
                        title="دانلود فایل Word (ورد)"
                      >
                        <FileText size={16} />
                        <span className="hidden sm:inline">فایل Word 📝</span>
                      </button>
                      <button
                        onClick={() => handleDownloadPdf('فرآیند پرستاری ناندا (NANDA)', nursingProcess)}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg transition-colors text-sm font-medium border border-slate-200"
                        title="دانلود فایل PDF"
                      >
                        <Printer size={16} />
                        <span className="hidden sm:inline">فایل PDF 📄</span>
                      </button>
                      <button
                        onClick={() => handleShareToTelegram('فرآیند پرستاری ناندا (NANDA)', nursingProcess)}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-sky-50 hover:bg-sky-100 text-sky-700 rounded-lg transition-colors text-sm font-medium border border-sky-200"
                        title="اشتراک در تلگرام"
                      >
                        <Share2 size={16} />
                        <span className="hidden sm:inline">تلگرام</span>
                      </button>
                      <button
                        onClick={() => handleCopy(nursingProcess)}
                        className="flex items-center gap-2 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-lg transition-colors text-sm font-medium"
                      >
                        {copied ? <Check size={16} className="text-emerald-600" /> : <Copy size={16} />}
                        <span className="hidden sm:inline">{copied ? 'کپی شد' : 'کپی متن'}</span>
                      </button>
                    </div>
                  </div>
                  <div className="markdown-body text-right" dir="rtl">
                    <Markdown>{nursingProcess}</Markdown>
                  </div>
                </motion.div>
              )}

            </AnimatePresence>
          </div>

          {/* Footer Actions */}
          <div className="p-6 bg-slate-50 border-t border-slate-100 flex justify-between items-center no-print">
            {activeTab === 'report' ? (
              reportResult ? (
                <button
                  onClick={() => { setReportResult(''); setReportInput(''); }}
                  className="mr-auto bg-slate-800 hover:bg-slate-900 text-white font-bold py-3 px-8 rounded-xl transition-all shadow-lg shadow-slate-500/30 flex items-center gap-2 text-lg cursor-pointer"
                >
                  <RefreshCw size={20} />
                  <span>نگارش گزارش جدید</span>
                </button>
              ) : (
                <button
                  onClick={generateNursingReport}
                  disabled={reportLoading || (!reportInput.trim() && files.length === 0)}
                  className="mr-auto bg-gradient-to-r from-teal-500 to-emerald-500 hover:from-teal-600 hover:to-emerald-600 disabled:from-slate-300 disabled:to-slate-300 disabled:shadow-none disabled:cursor-not-allowed text-white font-bold py-3 px-8 rounded-xl transition-all shadow-lg shadow-teal-500/30 flex items-center gap-2 text-lg cursor-pointer"
                >
                  {reportLoading ? (
                    <>
                      <Loader2 size={20} className="animate-spin" />
                      <span>در حال تنظیم و نگارش گزارش...</span>
                    </>
                  ) : (
                    <>
                      <Sparkles size={20} />
                      <span>نگارش گزارش پرستاری شیفت</span>
                    </>
                  )}
                </button>
              )
            ) : (
              <>
                {step === 1 && (
                  <button
                    onClick={generateStructuredAssessment}
                    disabled={loading || (!rawInput.trim() && files.length === 0)}
                    className="mr-auto bg-gradient-to-r from-teal-500 to-emerald-500 hover:from-teal-600 hover:to-emerald-600 disabled:from-slate-300 disabled:to-slate-300 disabled:shadow-none disabled:cursor-not-allowed text-white font-bold py-3 px-8 rounded-xl transition-all shadow-lg shadow-teal-500/30 flex items-center gap-2 text-lg cursor-pointer"
                  >
                    {loading ? (
                      <>
                        <Loader2 size={20} className="animate-spin" />
                        <span>در حال تحلیل...</span>
                      </>
                    ) : (
                      <>
                        <span>تنظیم و تکمیل شرح حال</span>
                        <ArrowLeft size={20} />
                      </>
                    )}
                  </button>
                )}

                {step === 2 && (
                  <>
                    <button
                      onClick={() => setStep(1)}
                      disabled={loading}
                      className="text-slate-500 hover:text-slate-700 font-medium py-3 px-6 rounded-xl transition-colors flex items-center gap-2 cursor-pointer"
                    >
                      <ArrowRight size={20} />
                      <span>ویرایش اطلاعات اولیه</span>
                    </button>
                    <button
                      onClick={generateNursingProcess}
                      disabled={loading}
                      className="bg-gradient-to-r from-teal-500 to-emerald-500 hover:from-teal-600 hover:to-emerald-600 disabled:from-slate-300 disabled:to-slate-300 disabled:shadow-none disabled:cursor-not-allowed text-white font-bold py-3 px-8 rounded-xl transition-all shadow-lg shadow-teal-500/30 flex items-center gap-2 text-lg cursor-pointer"
                    >
                      {loading ? (
                        <>
                          <Loader2 size={20} className="animate-spin" />
                          <span>در حال تدوین فرآیند...</span>
                        </>
                      ) : (
                        <>
                          <Sparkles size={20} />
                          <span>بله، فرآیند پرستاری را تدوین کن</span>
                        </>
                      )}
                    </button>
                  </>
                )}

                {step === 3 && (
                  <button
                    onClick={handleReset}
                    className="mr-auto bg-slate-800 hover:bg-slate-900 text-white font-bold py-3 px-8 rounded-xl transition-all shadow-lg shadow-slate-500/30 flex items-center gap-2 text-lg cursor-pointer"
                  >
                    <Activity size={20} />
                    <span>شروع بیمار جدید</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>

      </div>
    </div>
  );
}
