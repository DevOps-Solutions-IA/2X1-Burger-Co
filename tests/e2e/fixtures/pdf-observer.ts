import { inflateSync } from 'node:zlib';
import { expect, type Page } from '@playwright/test';

type PdfObservation = { url: string; blob: Blob };
type ObservedWindow = Window & { __e2eReceiptPdf?: PdfObservation | null };

// These receipts use PDFKit's built-in Helvetica fonts and hex-encoded content streams.
export function extractPdfKitContent(pdf: Buffer) {
  const drawing = [...pdf.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].flatMap(match => {
    try { return [inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1')]; }
    catch { return []; }
  }).filter(stream => stream.includes('BT')).join('');
  const text = [...drawing.matchAll(/<([0-9a-f]+)>/gi)].map(part => Buffer.from(part[1]!, 'hex').toString('latin1')).join('');
  expect(text, 'The actual PDF must contain readable PDFKit receipt text.').not.toBe('');
  return { drawing, text };
}

// Observe native browser output, never replace a response, PDF or window operation.
// Headless Chromium can render PDFs without exposing their body/navigation through CDP.
export async function observeNativePdfBlobs(page: Page) {
  await page.addInitScript(() => {
    const nativeCreate = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob | MediaSource) => {
      const url = nativeCreate(blob);
      if (blob instanceof Blob && blob.type.startsWith('application/pdf')) {
        (window as ObservedWindow).__e2eReceiptPdf = { url, blob };
      }
      return url;
    };
  });
}

export async function clearObservedPdf(page: Page) {
  await page.evaluate(() => { (window as ObservedWindow).__e2eReceiptPdf = null; });
}

export async function readActualOpenedPdf(page: Page): Promise<Buffer> {
  await expect.poll(() => page.evaluate(() => (window as ObservedWindow).__e2eReceiptPdf?.url ?? ''))
    .toMatch(/^blob:/);
  const result = await page.evaluate(async () => {
    const observed = (window as ObservedWindow).__e2eReceiptPdf;
    if (!observed) throw new Error('No native PDF blob observed.');
    return { url: observed.url, bytes: Array.from(new Uint8Array(await observed.blob.arrayBuffer())) };
  });
  expect(new URL(result.url).origin).toBe(new URL(page.url()).origin);
  const bytes = Buffer.from(result.bytes);
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  return bytes;
}
