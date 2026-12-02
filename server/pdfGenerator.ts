import PDFDocument from 'pdfkit';
import path from 'path';
import fs from 'fs';
import reshaper from 'arabic-persian-reshaper';
import bidiFactory from 'bidi-js';

const bidi = bidiFactory();

const vazirFontPath = path.join(process.cwd(), 'server', 'fonts', 'Vazirmatn.ttf');
const bNazaninFontPath = path.join(process.cwd(), 'server', 'fonts', 'BNazanin.ttf');
const candidateFonts = [
  vazirFontPath,
  '/usr/share/fonts/truetype/kacst/KacstFarsi.ttf',
  '/usr/share/fonts/truetype/kacst/KacstNaskh.ttf',
  bNazaninFontPath,
  '/usr/share/fonts/truetype/freefont/FreeSans.ttf',
];

/**
 * Formats a single Persian/Arabic string for PDFKit's LTR rendering engine.
 * Connected Arabic glyphs are generated, and RTL tokens are reordered so that
 * when PDFKit draws characters LTR with `align: 'right'`, the reading order is 100% natural Persian RTL.
 */
export function formatRtlLine(text: string): string {
  if (!text) return '';

  // 1. Strip Markdown syntax, emojis, bullets, and non-printable unicode characters
  let clean = text
    .replace(/\*\*/g, '')
    .replace(/\*/g, '')
    .replace(/`/g, '')
    .replace(/#/g, '')
    .replace(/•/g, '')
    .replace(/[«»“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/[\u{1F300}-\u{1F9FF}]|[\u{1F600}-\u{1F64F}]|[\u{1F680}-\u{1F6FF}]|[\u{2600}-\u{26FF}]|[\u{2700}-\u{27BF}]/gu, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();

  if (!clean) return '';

  // 2. Reshape Arabic/Persian letters to Presentation Forms (keeps connected letters inside each word)
  const reshaped = reshaper.ArabicShaper.convertArabic(clean);

  // 3. Tokenize into LTR blocks vs Persian/Arabic words vs spaces/symbols
  const regex = /([a-zA-Z0-9%/\-.:()+=[\]{}]+(?:\s+[a-zA-Z0-9%/\-.:()+=[\]{}]+)*|[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]+|\s+|[^\s\a-zA-Z0-9])/g;

  const chunks = reshaped.match(regex) || [reshaped];

  // 4. Swap standalone brackets/parentheses when reversing token array
  const processed = chunks.map((chunk) => {
    const hasPersian = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(chunk);
    if (!hasPersian) {
      if (chunk === '(') return ')';
      if (chunk === ')') return '(';
      if (chunk === '[') return ']';
      if (chunk === ']') return '[';
      if (chunk === '{') return '}';
      if (chunk === '}') return '{';
    }
    return chunk;
  });

  return processed.reverse().join('');
}

/**
 * Line-by-line wrapping for RTL Persian text in PDFKit.
 * Fits words into lines before drawing to ensure line breaks match page margins.
 */
function wrapRtlText(doc: typeof PDFDocument.prototype, rawLine: string, maxWidth: number): string[] {
  const clean = rawLine.replace(/^[-*•]\s*/, '');
  const words = clean.split(/\s+/);
  const resultLines: string[] = [];
  let currentWords: string[] = [];

  for (const word of words) {
    const testLine = [...currentWords, word].join(' ');
    const formattedTest = formatRtlLine(testLine);
    if (doc.widthOfString(formattedTest) > maxWidth && currentWords.length > 0) {
      resultLines.push(formatRtlLine(currentWords.join(' ')));
      currentWords = [word];
    } else {
      currentWords.push(word);
    }
  }

  if (currentWords.length > 0) {
    resultLines.push(formatRtlLine(currentWords.join(' ')));
  }

  return resultLines;
}

export async function generatePdfBuffer(title: string, markdownText: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: 'A4',
        margin: 40,
        info: {
          Title: title,
          Author: 'دستیار هوشمند فرآیند پرستاری ناندا',
        },
      });

      const buffers: Buffer[] = [];
      doc.on('data', (chunk) => buffers.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(buffers)));
      doc.on('error', (err) => reject(err));

      // Font selection: iterate over candidates until one successfully loads
      let fontRegistered = false;
      for (const fontPath of candidateFonts) {
        if (fs.existsSync(fontPath)) {
          try {
            doc.registerFont('PersianFont', fontPath);
            doc.font('PersianFont');
            fontRegistered = true;
            break;
          } catch {
            // try next candidate
          }
        }
      }

      if (!fontRegistered) {
        doc.font('Helvetica');
      }

      const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;

      // Header Banner (Teal)
      doc.rect(40, 40, pageWidth, 55).fill('#0f766e');

      doc.fillColor('#ffffff')
         .fontSize(15)
         .text(formatRtlLine(title), 50, 48, {
           width: pageWidth - 20,
           align: 'center',
         });

      doc.fontSize(9)
         .text(formatRtlLine('دستیار هوشمند فرآیند پرستاری ناندا (NANDA Care Plan)'), 50, 72, {
           width: pageWidth - 20,
           align: 'center',
         });

      doc.y = 110;

      const lines = markdownText.split('\n');

      for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i].trim();
        if (!rawLine) {
          doc.moveDown(0.2);
          continue;
        }

        // Horizontal Rule
        if (rawLine === '---' || rawLine === '***') {
          doc.moveDown(0.3);
          doc.moveTo(40, doc.y).lineTo(40 + pageWidth, doc.y).strokeColor('#cbd5e1').stroke();
          doc.moveDown(0.3);
          continue;
        }

        // Page boundary check
        if (doc.y > doc.page.height - 70) {
          doc.addPage();
          doc.y = 45;
          doc.font('PersianFont');
        }

        // Skip raw markdown table delimiter lines like |---|---|
        if (/^\|?\s*:?-+:?\s*\|/.test(rawLine) || rawLine.replace(/[\s|:-]/g, '') === '') {
          continue;
        }

        // Section Headers (#, ##, ###, numbered headings "۱. ...", or bold titles "**...**")
        const isMarkdownHeader = rawLine.startsWith('# ') || rawLine.startsWith('## ') || rawLine.startsWith('### ') || rawLine.startsWith('#### ');
        const isNumberedHeader = /^[۰-۹1-9]{1,3}\.\s*[\u0600-\u06FF]/.test(rawLine) && rawLine.length < 95;
        const isBoldHeader = /^\*\*[^*]+\*\*:?$/.test(rawLine);

        if (isMarkdownHeader || isNumberedHeader || isBoldHeader) {
          const headingText = rawLine.replace(/^#+\s*/, '').replace(/\*\*/g, '');
          doc.moveDown(0.4);

          // Page boundary check before header
          if (doc.y > doc.page.height - 80) {
            doc.addPage();
            doc.y = 45;
            doc.font('PersianFont');
          }

          const headerY = doc.y;
          // Elegant rounded header card with medical teal fill
          doc.roundedRect(40, headerY, pageWidth, 26, 4).fill('#0f766e');

          doc.fillColor('#ffffff')
             .fontSize(11.5)
             .text(formatRtlLine(headingText), 45, headerY + 6, {
               width: pageWidth - 15,
               align: 'right',
             });

          doc.y = headerY + 32;
          doc.fillColor('#334155');
          continue;
        }

        // Bullet point item (- , * , •)
        const isBullet = rawLine.startsWith('- ') || rawLine.startsWith('* ') || rawLine.startsWith('• ');

        // Wrap & format text line-by-line
        const lineMaxW = pageWidth - (isBullet ? 15 : 0);
        const wrappedLines = wrapRtlText(doc, rawLine, lineMaxW);

        doc.fillColor('#334155').fontSize(10.5);

        for (let idx = 0; idx < wrappedLines.length; idx++) {
          const formattedText = wrappedLines[idx];
          if (isBullet && idx === 0) {
            doc.text(`${formattedText} -`, 40, doc.y, {
              width: pageWidth,
              align: 'right',
              lineGap: 2,
            });
          } else {
            doc.text(formattedText, 40, doc.y, {
              width: pageWidth,
              align: 'right',
              lineGap: 2,
            });
          }
        }

        doc.moveDown(0.15);
      }

      // Footer
      const range = doc.bufferedPageRange();
      for (let p = range.start; p < range.start + range.count; p++) {
        doc.switchToPage(p);
        doc.fontSize(8)
           .fillColor('#64748b')
           .text(
             formatRtlLine(`صفحه ${p + 1} از ${range.count} | پرونده و فرآیند پرستاری ناندا (RTL)`),
             40,
             doc.page.height - 30,
             { width: pageWidth, align: 'center' }
           );
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}
