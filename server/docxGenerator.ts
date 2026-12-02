import { 
  Document, 
  Packer, 
  Paragraph, 
  TextRun, 
  HeadingLevel, 
  AlignmentType, 
  BorderStyle,
  Table,
  TableRow,
  TableCell,
  WidthType
} from 'docx';

/**
 * Converts a Markdown string into a styled Microsoft Word (.docx) document.
 * Configured with native Right-To-Left (RTL) directional settings for Persian text.
 */
export async function generateDocxBuffer(title: string, markdownText: string): Promise<Buffer> {
  const children: (Paragraph | Table)[] = [];

  // Header Title Box / Banner
  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      bidirectional: true,
      spacing: { before: 200, after: 100 },
      children: [
        new TextRun({
          text: title,
          bold: true,
          size: 32, // 16pt
          color: '0F766E',
          font: 'B Nazanin',
        }),
      ],
    })
  );

  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      bidirectional: true,
      spacing: { after: 300 },
      children: [
        new TextRun({
          text: 'پرونده رسمی و فرآیند پرستاری ناندا (NANDA Care Plan)',
          size: 20, // 10pt
          color: '64748B',
          font: 'B Nazanin',
        }),
      ],
    })
  );

  const lines = markdownText.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i].trim();
    if (!rawLine) continue;

    // Horizontal Rule
    if (rawLine === '---' || rawLine === '***') {
      children.push(
        new Paragraph({
          border: {
            bottom: { color: 'CBD5E1', space: 1, style: BorderStyle.SINGLE, size: 6 },
          },
          spacing: { before: 100, after: 100 },
        })
      );
      continue;
    }

    // Section Headings (#, ##, ###)
    if (rawLine.startsWith('# ') || rawLine.startsWith('## ') || rawLine.startsWith('### ')) {
      const headingText = rawLine.replace(/^#+\s*/, '').replace(/\*\*/g, '');
      children.push(
        new Paragraph({
          alignment: AlignmentType.RIGHT,
          bidirectional: true,
          heading: rawLine.startsWith('# ') ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2,
          spacing: { before: 280, after: 120 },
          children: [
            new TextRun({
              text: headingText,
              bold: true,
              size: 26, // 13pt
              color: '0F766E',
              font: 'B Nazanin',
            }),
          ],
        })
      );
      continue;
    }

    // Bullet points or list items
    const isBullet = rawLine.startsWith('- ') || rawLine.startsWith('* ') || rawLine.startsWith('• ');
    const cleanLine = isBullet ? rawLine.replace(/^[-*•]\s*/, '') : rawLine;

    // Parse bold segments (**bold**)
    const textRuns: TextRun[] = [];
    const parts = cleanLine.split(/(\*\*.*?\*\*)/g);

    for (const part of parts) {
      if (!part) continue;
      if (part.startsWith('**') && part.endsWith('**')) {
        const boldText = part.slice(2, -2);
        textRuns.push(
          new TextRun({
            text: boldText,
            bold: true,
            color: '0F172A',
            size: 22, // 11pt
            font: 'B Nazanin',
          })
        );
      } else {
        textRuns.push(
          new TextRun({
            text: part,
            color: '334155',
            size: 22, // 11pt
            font: 'B Nazanin',
          })
        );
      }
    }

    if (isBullet) {
      children.push(
        new Paragraph({
          alignment: AlignmentType.RIGHT,
          bidirectional: true,
          bullet: { level: 0 },
          spacing: { before: 60, after: 60 },
          children: textRuns,
        })
      );
    } else {
      children.push(
        new Paragraph({
          alignment: AlignmentType.RIGHT,
          bidirectional: true,
          spacing: { before: 60, after: 60 },
          children: textRuns,
        })
      );
    }
  }

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            margin: {
              top: 1000,
              bottom: 1000,
              left: 1000,
              right: 1000,
            },
          },
        },
        children,
      },
    ],
  });

  return await Packer.toBuffer(doc);
}
