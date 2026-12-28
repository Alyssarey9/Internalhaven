import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildFreebiesEmails, sendFreebiesEmail } from '../src/lib/freebies-email.mjs';
import { createFreebiesHandler } from '../src/lib/freebies-signup.mjs';
import { verifyUnsubscribeToken } from '../src/lib/freebies-unsubscribe.mjs';

const signup = { fullName: ' Devin Test ', email: ' DEVIN@example.com ' };
const signupAt = new Date('2026-11-21T12:00:00.000Z');
const request = (input) => new Request('http://localhost/api/freebies', {
  method: 'POST', body: JSON.stringify(input),
});

function setup({ insertError = null, insertThrows = false, sendError = false, sendThrows = false } = {}) {
  const inserted = [], sent = [], warnings = [];
  const handler = createFreebiesHandler({
    unsubscribeSecret: () => 'test-secret',
    sleep: async () => {},
    now: () => signupAt,
    insert: async (data) => {
      inserted.push(data);
      if (insertThrows) throw new Error('Private database details');
      return { error: insertError };
    },
    sendEmail: async (message) => {
      sent.push(message);
      if (sendThrows) throw new Error('Private provider details');
      return { error: sendError ? { message: 'Private provider details' } : null };
    },
    warn: (message) => warnings.push(message),
  });
  return { handler, inserted, sent, warnings };
}

test('normalizes signup, inserts fixed fields and sends only to submitted address', async () => {
  const { handler, inserted, sent } = setup();
  const response = await handler(request({ ...signup, to: 'other@example.com', subject: 'Ignore me' }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true });
  assert.deepEqual(inserted, [{ full_name: 'Devin Test', email: 'devin@example.com', source: 'website_freebies_modal' }]);
  assert.deepEqual(sent[0].to, ['devin@example.com']);
  assert.notEqual(sent[0].subject, 'Ignore me');
  assert.equal(sent.length, 3);
  assert.equal(sent[2].scheduledAt, undefined);
  assert.equal(sent[1].scheduledAt, '2026-11-28T12:00:00.000Z');
  assert.equal(sent[0].scheduledAt, '2026-12-05T12:00:00.000Z');
});

test('rejects empty, malformed, oversized and invalid input before any side effects', async () => {
  for (const input of [null, {}, { ...signup, email: 'bad' }, { ...signup, email: 1 },
    { ...signup, fullName: '' }, { ...signup, fullName: 'a' },
    { ...signup, fullName: 'x'.repeat(256) }, { ...signup, email: `${'a'.repeat(256)}@a.com` },
    { ...signup, email: 'a@b.com\r\n' }, { ...signup, fullName: 'Devin\nTest' }]) {
    const { handler, inserted, sent } = setup();
    assert.equal((await handler(request(input))).status, 400);
    assert.equal(inserted.length + sent.length, 0);
  }
  const { handler } = setup();
  assert.equal((await handler(new Request('http://localhost', { method: 'POST', body: '{' }))).status, 400);
});

test('duplicate sends nothing and keeps the existing user-facing error', async () => {
  const { handler, sent } = setup({ insertError: { code: '23505' } });
  assert.deepEqual(await (await handler(request(signup))).json(), {
    success: false, error: 'This email is already subscribed to our freebies!',
  });
  assert.equal(sent.length, 0);
});

test('database errors do not send email or log private details', async () => {
  for (const options of [{ insertError: { code: '42501' } }, { insertError: { code: 'other' } }, { insertThrows: true }]) {
    const { handler, sent, warnings } = setup(options);
    assert.equal((await handler(request(signup))).status, 500);
    assert.equal(sent.length, 0);
    assert.equal(warnings.length, 1);
    assert.doesNotMatch(warnings[0], /Devin|example.com|Private/);
  }
});

test('Resend errors and exceptions do not fail a successful signup', async () => {
  for (const options of [{ sendError: true }, { sendThrows: true }]) {
    const { handler, warnings, sent } = setup(options);
    assert.deepEqual(await (await handler(request(signup))).json(), { success: true });
    assert.equal(sent.length, 3);
    assert.deepEqual(warnings, Array(3).fill('Freebies email: delivery or scheduling failed.'));
  }
});

test('with an unsubscribe secret, Resend failures are logged by email, status and type without private details', async (t) => {
  const original = process.env.RESEND_API_KEY;
  process.env.RESEND_API_KEY = 're_test';
  t.after(() => {
    if (original === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = original;
  });
  const payloads = [], warnings = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    payloads.push(JSON.parse(options.body));
    return Response.json({ statusCode: 429, name: 'daily_quota_exceeded', message: 'Private devin@example.com' }, { status: 429 });
  });
  const handler = createFreebiesHandler({
    insert: async () => ({ error: null }), sendEmail: sendFreebiesEmail,
    unsubscribeSecret: () => 'x'.repeat(32), warn: (...args) => warnings.push(args), sleep: async () => {},
  });
  assert.deepEqual(await (await handler(request(signup))).json(), { success: true });
  assert.ok(payloads.every(({ headers }) => headers['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click'));
  assert.deepEqual(warnings, payloads.map(({ subject }) => [
    'Freebies email: delivery or scheduling failed.', { subject, name: 'daily_quota_exceeded', statusCode: 429 },
  ]));
  assert.equal(warnings.length, 3);
  assert.doesNotMatch(JSON.stringify(warnings), /Private|devin@|Devin/);
});

function fakeTime() {
  let time = 1000;
  const waits = [];
  return { waits, clock: () => time, sleep: async (ms) => { waits.push(ms); time += ms; } };
}

const rateLimited = (headers) => ({ error: { name: 'rate_limit_exceeded', statusCode: 429 }, headers });
const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];

test('sends are paced under 2 per second, including across signups', async () => {
  const { clock, sleep } = fakeTime();
  const startedAt = [];
  const handler = createFreebiesHandler({
    insert: async () => ({ error: null }), unsubscribeSecret: () => 'test-secret', clock, sleep,
    sendEmail: async () => { startedAt.push(clock()); return {}; },
  });
  await Promise.all([handler(request(signup)), handler(request(signup))]);
  assert.equal(startedAt.length, 6);
  startedAt.sort((a, b) => a - b);
  for (let index = 1; index < startedAt.length; index++) assert.ok(startedAt[index] - startedAt[index - 1] > 500);
});

test('a 429 on the welcome email is retried until it sends, keeping both follow-up ids in its unsubscribe link', async () => {
  const { clock, sleep, waits } = fakeTime();
  const sent = [], warnings = [];
  const responses = [{ data: { id: ids[0] } }, { data: { id: ids[1] } }, rateLimited({ 'retry-after': '2' }), rateLimited(), {}];
  const handler = createFreebiesHandler({
    insert: async () => ({ error: null }), unsubscribeSecret: () => 'test-secret', clock, sleep,
    sendEmail: async (message) => { sent.push(message); return responses[sent.length - 1]; },
    warn: (...args) => warnings.push(args),
  });
  await handler(request(signup));
  assert.equal(sent.length, 5);
  assert.deepEqual(sent.slice(3), [sent[2], sent[2]]);
  assert.equal(sent[2].scheduledAt, undefined);
  const url = new URL(sent[4].headers['List-Unsubscribe'].slice(1, -1));
  assert.deepEqual(verifyUnsubscribeToken(url.searchParams.get('t'), 'test-secret'), ids);
  assert.deepEqual(waits, [600, 600, 2000, 2000]);
  assert.deepEqual(warnings, []);
});

test('exhausted quota 429s are not retried or waited on', async () => {
  for (const name of ['daily_quota_exceeded', 'monthly_quota_exceeded']) {
    const { clock, sleep, waits } = fakeTime();
    let attempts = 0;
    const handler = createFreebiesHandler({
      insert: async () => ({ error: null }), unsubscribeSecret: () => 'test-secret', clock, sleep, warn: () => {},
      sendEmail: async () => { attempts++; return { error: { name, statusCode: 429 }, headers: { 'retry-after': '3600' } }; },
    });
    assert.deepEqual(await (await handler(request(signup))).json(), { success: true });
    assert.equal(attempts, 3);
    assert.deepEqual(waits, [600, 600]);
  }
});

test('other errors are not retried', async () => {
  let attempts = 0;
  const handler = createFreebiesHandler({
    insert: async () => ({ error: null }), unsubscribeSecret: () => 'test-secret', sleep: async () => {}, warn: () => {},
    sendEmail: async () => { attempts++; return { error: { name: 'validation_error', statusCode: 422 } }; },
  });
  await handler(request(signup));
  assert.equal(attempts, 3);
});

test('without a secret the welcome email is sent first', async () => {
  const sent = [];
  const handler = createFreebiesHandler({
    insert: async () => ({ error: null }), unsubscribeSecret: () => undefined, sleep: async () => {}, warn: () => {},
    sendEmail: async (message) => { sent.push(message); },
  });
  await handler(request(signup));
  assert.equal(sent[0].scheduledAt, undefined);
  assert.equal(sent.length, 3);
});

test('missing Resend key logs only a static warning and signup succeeds', async (t) => {
  const original = process.env.RESEND_API_KEY;
  delete process.env.RESEND_API_KEY;
  t.after(() => {
    if (original === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = original;
  });
  const warnings = [];
  t.mock.method(console, 'warn', (message) => warnings.push(message));
  const handler = createFreebiesHandler({ insert: async () => ({ error: null }), sendEmail: sendFreebiesEmail, unsubscribeSecret: () => 'test-secret', sleep: async () => {} });
  assert.deepEqual(await (await handler(request(signup))).json(), { success: true });
  assert.deepEqual(warnings, Array(3).fill('Freebies email: RESEND_API_KEY missing; delivery skipped.'));
});

test('templates escape HTML names, attach the fixed PDFs and include CTA, privacy and mailing address', () => {
  const mailingAddress = 'Internal Haven, 25109 Macapa Drive, Punta Gorda, FL 33983';
  const messages = buildFreebiesEmails('<Devin&\"\'> Test', 'devin@example.com', signupAt);
  assert.equal(messages.length, 3);
  assert.deepEqual(messages[0].attachments.map(({ filename }) => filename), ['Intro to Life Coaching Workbook.pdf']);
  assert.deepEqual(messages[1].attachments.map(({ filename }) => filename), [
    'How to Be Your Own Bestie!.pdf', 'Tips to Cultivate a Growth Mindset.pdf', 'Emotion Self-Regulation Technique.pdf',
  ]);
  assert.equal(messages[2].attachments, undefined);
  for (const message of messages) {
    assert.ok(message.html.includes('&lt;Devin&amp;&quot;&#39;&gt;'));
    for (const attachment of message.attachments || []) {
      assert.equal(decodeURIComponent(new URL(attachment.path).pathname), `/tools/${attachment.filename}`);
    }
    assert.match(message.text, /https:\/\/calendly.com\/alyssarey9\/60min/);
    assert.match(message.html, /Book a free 45-minute clarity call<\/a>/);
    assert.match(message.text, /https:\/\/www.internalhaven.com\/privacy/);
    assert.match(message.text, /If you're in crisis, call or text 988/);
    assert.ok(message.text.includes(`\n${mailingAddress}\nPrivacy Policy:`));
    assert.ok(message.html.includes(`>${mailingAddress}<br><a href="https://www.internalhaven.com/privacy"`));
  }
  for (const message of messages) {
    assert.match(message.text, /\n\n[^\n]+\n\nWith warmth,\nAlyssa Rey\nCertified Life Coach\nInternal Haven\n\n/);
    assert.ok(message.html.includes('<p>With warmth,<br>Alyssa Rey<br>Certified Life Coach<br>Internal Haven</p>'));
    assert.ok(message.html.indexOf('With warmth,') > message.html.indexOf('clarity call</a>'));
  }
  assert.match(buildFreebiesEmails('', 'devin@example.com')[0].text, /^Hi friend,/);
  for (const message of messages.slice(0, 2)) assert.match(message.text, /These are coaching tools/);
  assert.doesNotMatch(messages[2].text, /These are coaching tools/);
});

test('hung follow-up requests time out and the welcome email still sends', { timeout: 5000 }, async () => {
  const sent = [], warnings = [];
  const handler = createFreebiesHandler({
    insert: async () => ({ error: null }), unsubscribeSecret: () => 'test-secret', sleep: async () => {},
    followUpBudgetMs: 700, warn: (...args) => warnings.push(args),
    sendEmail: (message) => { sent.push(message); return message.scheduledAt ? new Promise(() => {}) : Promise.resolve({ data: { id: 'welcome' } }); },
  });
  assert.deepEqual(await (await handler(request(signup))).json(), { success: true });
  assert.equal(sent.at(-1).scheduledAt, undefined);
  assert.equal(warnings[0][1].name, 'TimeoutError');
});

test('follow-up retries stop at the time budget so the welcome email still sends', async () => {
  const { clock, sleep } = fakeTime();
  const sent = [];
  const handler = createFreebiesHandler({
    insert: async () => ({ error: null }), unsubscribeSecret: () => 'test-secret', clock, sleep, warn: () => {},
    followUpBudgetMs: 3000,
    sendEmail: async (message) => {
      sent.push(message);
      return message.scheduledAt ? { error: { name: 'rate_limit_exceeded', statusCode: 429 }, headers: { 'retry-after': '5' } } : { data: { id: 'welcome' } };
    },
  });
  await handler(request(signup));
  assert.equal(sent.length, 3);
  assert.equal(sent[2].scheduledAt, undefined);
});
