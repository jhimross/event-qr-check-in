import test from 'node:test';
import assert from 'node:assert/strict';
import { compose, validEmail } from './mail.js';

test('fills in and escapes the message', () => {
  const a = { name: 'Ana <b> Cruz', email: 'a@x.co', company: '', title: '', token: 'T', extra: { Table: '7' } };
  const m = compose({ subject: 'Hi {{First Name}}\r\nBcc: x', body: '{{name}} at {{table}}{{nope}}' }, a, 'A & B', 'cid:q');
  assert.equal(m.subject, 'Hi Ana Bcc: x');
  assert.ok(m.html.includes('Ana &lt;b&gt; Cruz at 7</p>') && m.html.includes('A &amp; B') && !m.html.includes('<b>'));
});

test('accepts one plain address only', () => {
  assert.ok(validEmail('ana.cruz+x@mail.example.com'));
  for (const bad of ['', 'ana', 'a@b', 'a@x.co, b@x.co', 'Ana <a@x.co>']) assert.equal(validEmail(bad), false);
});
