import { inflateSync } from 'node:zlib';

// Test-only reader for PDFKit's built-in fonts. Compressed bytes are delimited
// by /Length, never by a newline regex: the last compressed byte can be CR.
export function readPdfKitContent(pdf: Buffer) {
  const source = pdf.toString('latin1');
  const streams = /^(\d+)\s+(\d+)\s+obj[ \t]*\r?\n(<<(?:(?!\r?\nendobj)[\s\S])*?>>)[ \t]*\r?\nstream\r?\n/gm;
  const drawings: string[] = [];
  for (let match = streams.exec(source); match; match = streams.exec(source)) {
    const dictionary = match[3]!;
    const lengths = [...dictionary.matchAll(/\/Length\s+(\d+)(?:\s+(\d+)\s+R)?\b/g)];
    if (lengths.length !== 1) throw new Error('PDF_STREAM_LENGTH_INVALID');
    const declared = lengths[0]!;
    let length = Number(declared[1]);
    if (declared[2] !== undefined) {
      const references = [...source.matchAll(new RegExp(
        `^${declared[1]}[ \\t]+${declared[2]}[ \\t]+obj\\s+(\\d+)\\s+endobj\\b`, 'gm',
      ))];
      if (references.length !== 1) throw new Error('PDF_STREAM_LENGTH_REFERENCE_INVALID');
      length = Number(references[0]![1]);
    }
    const start = streams.lastIndex;
    const end = start + length;
    if (!Number.isSafeInteger(length) || length < 0 || end > pdf.length ||
        !/^\r?\nendstream\b/.test(source.slice(end))) {
      throw new Error('PDF_STREAM_LENGTH_INVALID');
    }
    streams.lastIndex = end + source.slice(end).match(/^\r?\nendstream\b/)![0].length;
    if (!/\/Filter\s*\/FlateDecode\b/.test(dictionary)) continue;
    // Corrupt compressed streams must fail, not disappear into an empty result.
    const drawing = inflateSync(pdf.subarray(start, end)).toString('latin1');
    if (drawing.includes('BT')) drawings.push(drawing);
  }
  const drawing = drawings.join('');
  const text = [...drawing.matchAll(/<([0-9a-f]+)>/gi)]
    .map(part => Buffer.from(part[1]!, 'hex').toString('latin1')).join('');
  return { drawing, text };
}
