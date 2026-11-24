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

const { Input } = load('../src/components/ui/input.tsx');
const config = load('../tailwind.config.ts').default;

function loginInputs(role) {
  const source = ts.createSourceFile('page.tsx', readFileSync(
    new URL(`../src/app/${role}/login/page.tsx`, import.meta.url), 'utf8',
  ), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const inputs = [];
  function visit(node) {
    if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(source) === 'Input') {
      const props = {};
      for (const attribute of node.attributes.properties) {
        if (ts.isJsxAttribute(attribute) && attribute.initializer && ts.isStringLiteral(attribute.initializer)) {
          props[attribute.name.getText(source)] = attribute.initializer.text;
        }
      }
      inputs.push(React.createElement(Input, { ...props, key: props['data-testid'] }));
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.equal(inputs.length, 2, `${role}: name and access code must be covered`);
  return renderToStaticMarkup(React.createElement('div', { className: 'text-stone-50' }, inputs));
}

for (const role of ['waiter', 'delivery']) {
  test(`${role} login keeps white inputs readable when empty, typed, focused and autofilled`, async () => {
    const markup = loginInputs(role);
    const css = await postcss([tailwind({ ...config, content: [{ raw: markup, extension: 'html' }] })])
      .process(readFileSync(new URL('../src/app/globals.css', import.meta.url), 'utf8'), { from: undefined });
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ reducedMotion: 'reduce' });
      await page.setContent(`<style>${css.css} input { transition: none !important; }</style>${markup}`);
      const session = await page.context().newCDPSession(page);
      await session.send('DOM.enable');
      await session.send('CSS.enable');
      const { root } = await session.send('DOM.getDocument');
      for (const field of ['name', 'code']) {
        const selector = `[data-testid="${role}-login-${field}"]`;
        const input = page.locator(selector);
        const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector });
        for (const state of ['empty', 'focused', 'typed', 'autofilled']) {
          if (state === 'focused') await input.focus();
          if (state === 'typed') {
            await input.fill('Prueba123');
            await input.blur();
          }
          // Force the browser pseudo-state, not an invented autofill class or CSS rule.
          if (state === 'autofilled') {
            await session.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['autofill'] });
            assert.equal(await input.evaluate(element => element.matches(':autofill')), true);
          }
          const colors = await input.evaluate(element => {
            const style = getComputedStyle(element);
            return { text: style.color, fill: style.webkitTextFillColor, caret: style.caretColor,
              background: style.backgroundColor, placeholder: getComputedStyle(element, '::placeholder').color };
          });
          const label = `${role}/${field}/${state}`;
          assert.equal(colors.fill, 'rgb(11, 11, 11)', `${label}: visible glyphs must be ink`);
          assert.equal(colors.caret, 'rgb(11, 11, 11)', `${label}: caret must be ink`);
          assert.equal(colors.placeholder, 'rgb(120, 113, 108)', `${label}: retain stone placeholder`);
          if (state !== 'autofilled') {
            assert.equal(colors.text, 'rgb(11, 11, 11)', `${label}: text must be ink`);
            assert.equal(colors.background, 'rgb(255, 255, 255)', `${label}: white input background`);
          }
        }
      }
    } finally {
      await browser.close();
    }
  });
}
