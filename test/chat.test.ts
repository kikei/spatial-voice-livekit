import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CHAT_MAX_LENGTH,
  chatDurationMs,
  normalizeChat,
  splitLinks,
} from '../src/chat.ts';

test('文は前後の空白を除き、制御文字を空白に替え、書字方向の制御文字を除く', () => {
  assert.equal(normalizeChat('  乾杯!  '), '乾杯!');
  assert.equal(normalizeChat('1行目\n2行目'), '1行目 2行目');
  assert.equal(normalizeChat('abc‮def'), 'abcdef');
});

test('目に見える文字を含まない文は送らず、出さない', () => {
  assert.equal(normalizeChat(''), undefined);
  assert.equal(normalizeChat('   \n\t'), undefined);
  assert.equal(normalizeChat('​ㅤ⠀'), undefined);
});

test('文は上限の文字の数までに切る。絵文字も 1 文字と数える', () => {
  const long = 'あ'.repeat(CHAT_MAX_LENGTH + 50);
  assert.equal(normalizeChat(long), 'あ'.repeat(CHAT_MAX_LENGTH));
  const emoji = '🍺'.repeat(CHAT_MAX_LENGTH + 1);
  assert.equal([...(normalizeChat(emoji) ?? '')].length, CHAT_MAX_LENGTH);
  // 非常に長い文も、上限までに切る。
  assert.equal(normalizeChat('x'.repeat(1_000_000))?.length, CHAT_MAX_LENGTH);
});

test('HTML の形の文も、そのままの文字として残す', () => {
  const text = '<img src=x onerror=alert(1)>';
  assert.equal(normalizeChat(text), text);
  assert.deepEqual(splitLinks(text), [{ text }]);
});

test('出しておく時間は、長い文ほど長く、上限で打ち切る', () => {
  assert.ok(chatDurationMs('はい') >= 7000);
  const thirty = 'あ'.repeat(30);
  assert.equal(chatDurationMs(thirty), 10000);
  assert.ok(chatDurationMs('あ'.repeat(60)) > chatDurationMs(thirty));
  assert.equal(chatDurationMs('あ'.repeat(CHAT_MAX_LENGTH)), 20000);
});

test('http と https の URL だけをリンクにする', () => {
  assert.deepEqual(splitLinks('見て https://example.com/a?b=1 です'), [
    { text: '見て ' },
    { text: 'https://example.com/a?b=1', href: 'https://example.com/a?b=1' },
    { text: ' です' },
  ]);
  assert.deepEqual(splitLinks('http://example.com'), [
    { text: 'http://example.com', href: 'http://example.com/' },
  ]);
  for (const text of [
    'javascript:alert(1)',
    'data:text/html,<b>x</b>',
    'ftp://example.com/file',
    'https://',
    'xhttps://example.com',
  ]) {
    assert.ok(
      splitLinks(text).every(part => part.href === undefined),
      text
    );
  }
});

test('URL の後に続く句読点や括弧は、リンクに含めない', () => {
  assert.deepEqual(splitLinks('ここ https://example.com/x。次'), [
    { text: 'ここ ' },
    { text: 'https://example.com/x', href: 'https://example.com/x' },
    { text: '。次' },
  ]);
  assert.deepEqual(splitLinks('(https://example.com/x).'), [
    { text: '(' },
    { text: 'https://example.com/x', href: 'https://example.com/x' },
    { text: ').' },
  ]);
  // 括弧を含む URL の閉じ括弧は残す。
  assert.deepEqual(splitLinks('https://ja.wikipedia.org/wiki/A_(B)'), [
    {
      text: 'https://ja.wikipedia.org/wiki/A_(B)',
      href: 'https://ja.wikipedia.org/wiki/A_(B)',
    },
  ]);
});

test('URL をいくつ含んでも、部分をつなぐと元の文になる', () => {
  const text = 'a https://a.example/ b http://b.example/c, c';
  const parts = splitLinks(text);
  assert.equal(parts.map(p => p.text).join(''), text);
  assert.equal(parts.filter(p => p.href).length, 2);
});
