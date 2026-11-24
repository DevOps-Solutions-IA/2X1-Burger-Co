import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import test from 'node:test';
import { readPdfKitContent } from './pdfkit-content';

const content = 'BT\n<36382e303030202d382e3030302036302e303030> Tj\nET\n';
const compressed = deflateSync(content);
function document(bytes: Buffer = compressed, length: number | string = bytes.length, reference = '', newline = '\n') {
  return Buffer.concat([
    Buffer.from(`%PDF-1.3\n1 0 obj\n<< /Length ${length} /Filter /FlateDecode >>\nstream\n`),
    bytes, Buffer.from(`${newline}endstream\nendobj\n${reference}\n%%EOF`),
  ]);
}

test('reads exact compressed length including a final CR byte', () => {
  let bytes: Buffer | undefined;
  for (let index = 0; index < 2048; index++) {
    const candidate = deflateSync(`${content}%${index}`);
    if (candidate.at(-1) === 13) { bytes = candidate; break; }
  }
  assert.ok(bytes, 'deterministic fixture must reproduce trailing CR');
  assert.equal(readPdfKitContent(document(bytes)).text, '68.000 -8.000 60.000');
});
test('resolves exact indirect object number and generation', () => {
  assert.equal(readPdfKitContent(document(compressed, '7 2 R', `7 2 obj\n${compressed.length}\nendobj`)).text, '68.000 -8.000 60.000');
});
test('supports CRLF stream terminator without consuming compressed content', () => {
  assert.equal(readPdfKitContent(document(compressed, compressed.length, '', '\r\n')).text, '68.000 -8.000 60.000');
});
test('rejects missing indirect length', () => {
  assert.throws(() => readPdfKitContent(document(compressed, '7 2 R')), /LENGTH_REFERENCE_INVALID/);
});
test('rejects mismatching generation and duplicate indirect references', () => {
  assert.throws(() => readPdfKitContent(document(compressed, '7 2 R', `7 0 obj\n${compressed.length}\nendobj`)), /LENGTH_REFERENCE_INVALID/);
  const reference = `7 2 obj\n${compressed.length}\nendobj\n`;
  assert.throws(() => readPdfKitContent(document(compressed, '7 2 R', reference.repeat(2))), /LENGTH_REFERENCE_INVALID/);
});
test('rejects truncated, oversized and ambiguous lengths', () => {
  for (const length of [compressed.length - 1, compressed.length + 1, Number.MAX_SAFE_INTEGER, '1 /Length 2']) {
    assert.throws(() => readPdfKitContent(document(compressed, length)), /LENGTH_INVALID/);
  }
});
test('does not silently discard corrupt Flate content', () => {
  assert.throws(() => readPdfKitContent(document(Buffer.from('not-compressed'))));
});
test('combines multiple pages without losing financial assertions', () => {
  assert.equal(readPdfKitContent(Buffer.concat([document(), document()])).text, '68.000 -8.000 60.000'.repeat(2));
});
