import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const providers = readFileSync(new URL('../src/components/providers.tsx', import.meta.url), 'utf8');
const recipe = readFileSync(new URL('../src/app/(app)/recipes/page.tsx', import.meta.url), 'utf8');
const palette = readFileSync(new URL('../tailwind.config.ts', import.meta.url), 'utf8');
const sonner = readFileSync(new URL('../node_modules/sonner/dist/styles.css', import.meta.url), 'utf8');

function rgbFromHex(hex) {
  assert.match(hex, /^#[a-fA-F0-9]{6}$/);
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
}
function rgbFromHsl(value) {
  const match = value.match(/^hsl\((\d+),\s*(\d+)%,\s*(\d+)%\)$/);
  assert.ok(match, 'Unexpected Sonner CSS color value: ' + value);
  const h = Number(match[1]) / 360;
  const s = Number(match[2]) / 100;
  const l = Number(match[3]) / 100;
  if (!s) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue = t => {
    const x = ((t % 1) + 1) % 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [h + 1 / 3, h, h - 1 / 3].map(t => hue(t) * 255);
}
function luminance(rgb) {
  const [r, g, b] = rgb.map(v => {
    const n = v / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(rgb1, rgb2) {
  const a = luminance(rgb1), b = luminance(rgb2);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
test('the recipe stage marker is WCAG-AA readable on the brand background', () => {
  assert.match(recipe, /tracking-\[0\.22em\] text-brand-900">01 \/ Producto base/);
  const brand = palette.match(/brand:\s*\{([\s\S]*?)\}/)?.[1];
  assert.ok(brand, 'Brand palette unavailable');
  const read = name => {
    const match = brand.match(new RegExp('\\b' + name + ':\\s*\\x27(#[0-9A-Fa-f]{6})\\x27'));
    assert.ok(match, 'Tailwind color missing: ' + name);
    return rgbFromHex(match[1]);
  };
  assert.ok(contrast(read('900'), read('50')) >= 4.5);
  assert.ok(contrast(read('900'), rgbFromHex('#FFFFFF')) >= 4.5);
});
test('all rich-color success, information, warning and error toasts meet WCAG-AA', () => {
  assert.match(providers, /<Toaster\s+richColors/);
  const light = sonner.match(/\[data-sonner-toaster\]\[data-sonner-theme='light'\] \{([\s\S]*?)\}/)?.[1];
  assert.ok(light, 'Sonner CSS light theme not found');
  for (const type of ['success', 'info', 'warning', 'error']) {
    const expected = providers.match(new RegExp("'--" + type + "-text':\\s*'(#[0-9A-Fa-f]{6})'"))?.[1];
    assert.ok(expected, 'Custom high-contrast text missing for ' + type);
    const bg = light.match(new RegExp('--' + type + '-bg:\\s*(hsl\\([^;]+\\))'))?.[1];
    assert.ok(bg, 'Sonner background missing for ' + type);
    const ratio = contrast(rgbFromHex(expected), rgbFromHsl(bg));
    assert.ok(ratio >= 4.5, type + ' toast contrast only ' + ratio.toFixed(2) + ':1');
  }
});
