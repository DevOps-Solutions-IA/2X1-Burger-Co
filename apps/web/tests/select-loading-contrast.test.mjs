import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const require = createRequire(new URL('../package.json', import.meta.url));
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { chromium } = require('@playwright/test');
const postcss = require('postcss');
const tailwind = require('tailwindcss');

function load(relativePath) {
  const exports = {};
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  new Function('require', 'exports', compiled)(name => {
    if (name === '@/lib/utils') return load('../src/lib/utils.ts');
    return require(name);
  }, exports);
  return exports;
}

const { Select } = load('../src/components/ui/select.tsx');
const config = load('../tailwind.config.ts').default;

test('native select remains readable, disabled and preserves its selected value while loading', async () => {
  const markup = renderToStaticMarkup(React.createElement('div', {className: 'text-stone-50'},
    React.createElement(Select, { disabled: true, defaultValue: 'group-2', 'aria-label': 'Grupo de mesas' },
      React.createElement('option', {value: 'group-1'}, 'Grupo 1'),
      React.createElement('option', {value: 'group-2'}, 'Grupo 2'))));
  const css = await postcss([tailwind({ ...config, content: [{ raw: markup, extension: 'html' }] })])
    .process(readFileSync(new URL('../src/app/globals.css', import.meta.url), 'utf8'), { from: undefined });
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({reducedMotion:'reduce'});
    await page.setContent(`<style>${css.css}</style>${markup}`);
    const select = page.getByRole('combobox', { name: 'Grupo de mesas' });
    assert.equal(await select.isDisabled(), true);
    assert.equal(await select.inputValue(), 'group-2');
    const style = await select.evaluate(e => {
      const c = getComputedStyle(e);
      return { color:c.color, background:c.backgroundColor, opacity:c.opacity, disabled:e.disabled, value:e.value };
    });
    assert.equal(style.color, 'rgb(11, 11, 11)');
    assert.equal(style.background, 'rgb(245, 245, 244)');
    assert.equal(style.opacity, '1');
    assert.equal(style.disabled, true);
    assert.equal(style.value, 'group-2');
    await select.evaluate(e => { e.disabled = false; });
    await select.selectOption('group-1');
    assert.equal(await select.inputValue(), 'group-1');
    assert.equal(await select.isEnabled(), true);
  } finally { await browser.close(); }
});
