import assert from 'node:assert/strict';
import test from 'node:test';
import { parse } from 'acorn';
import { formatJavaScript, formatCss } from '../tools/style/normalize.mjs';

test('JavaScript normalization preserves template text, regular expressions and comments', () => {
  const source = "const x={a:1,b:2}; const y=`a:${x.a}`; const r=/a:b/; // a:b\n";
  const result = formatJavaScript(source, { parse });
  assert.equal(result.content, "const x = { a: 1, b: 2 }; const y = `a:${x.a}`; const r = /a:b/; // a:b\n");
  assert.equal(formatJavaScript(result.content, { parse }).edits, 0);
});

test('JavaScript normalization expands a compact block without changing control flow', () => {
  const result = formatJavaScript('function f(){let x=1;return x+1;}\n', { parse });
  assert.match(result.content, /function f\(\) \{\n  let x = 1;\n  return x \+ 1;\n\}/);
  assert.equal(formatJavaScript(result.content, { parse }).edits, 0);
});

test('CSS normalization preserves declaration order, quoted values and selectors', () => {
  const source = '.a > .b { color:red; content:"a;b"; color:blue; }';
  const result = formatCss(source);
  assert.equal(result.content, '.a > .b {\n  color: red;\n  content: "a;b";\n  color: blue;\n}');
  assert.equal(formatCss(result.content).edits, 0);
});

test('CSS normalization leaves custom property token sequences and comments untouched', () => {
  for (const source of [':root { --x:1  2; color:red; }', '.a { /* keep */ color:red; }']) {
    assert.equal(formatCss(source).content, source);
  }
});
