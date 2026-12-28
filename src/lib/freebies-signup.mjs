import { buildFreebiesEmails } from './freebies-email.mjs';
import { withUnsubscribe } from './freebies-unsubscribe.mjs';

// Resend allows 2 requests per second.
const SEND_INTERVAL_MS = 600;
const MAX_RETRIES = 3;
// Leaves the welcome email, sent last, enough of the route's 60s maxDuration.
const FOLLOW_UP_BUDGET_MS = 25000;

function timeoutError() {
  return Object.assign(new Error('Timed out'), { name: 'TimeoutError' });
}

function withTimeout(promise, ms) {
  if (ms === Infinity) return promise;
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(timeoutError()), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function createFreebiesHandler({ insert, sendEmail, warn = console.warn, now = () => new Date(), unsubscribeSecret = () => process.env.FREEBIES_UNSUBSCRIBE_SECRET, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), clock = Date.now, followUpBudgetMs = FOLLOW_UP_BUDGET_MS }) {
  let nextSendAt = 0;

  async function pacedSend(message, deadline) {
    for (let attempt = 0; ; attempt++) {
      const current = clock();
      const sendAt = Math.max(current, nextSendAt);
      if (sendAt >= deadline) throw timeoutError();
      nextSendAt = sendAt + SEND_INTERVAL_MS;
      if (sendAt > current) await sleep(sendAt - current);
      const result = await withTimeout(sendEmail(message), deadline - clock());
      const retryable = result?.error?.statusCode === 429 && !result.error.name?.endsWith('_quota_exceeded');
      if (!retryable || attempt === MAX_RETRIES) return result;
      const retryDelay = Math.min(Number(result.headers?.['retry-after']) || 2 ** attempt, 5) * 1000;
      if (clock() + retryDelay >= deadline) return result;
      await sleep(retryDelay);
    }
  }

  return async function POST(request) {
    let input;
    try {
      input = await request.json();
    } catch {
      return Response.json({ success: false, error: 'Please submit valid JSON.' }, { status: 400 });
    }
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    const fullName = typeof input?.fullName === 'string' ? input.fullName.trim() : '';
    if (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || /[\r\n]/.test(input.email)) {
      return Response.json({ success: false, error: 'Please enter a valid email address' }, { status: 400 });
    }
    if (fullName.length < 2 || fullName.length > 255 || /[\r\n]/.test(fullName)) {
      return Response.json({ success: false, error: 'Please enter your full name' }, { status: 400 });
    }

    const signupAt = now();
    let error;
    try {
      ({ error } = await insert({ full_name: fullName, email, source: 'website_freebies_modal' }));
    } catch {
      warn('Freebies signup: database request failed.');
      return Response.json({ success: false, error: 'Something went wrong. Please try again.' }, { status: 500 });
    }
    const duplicate = error?.code === '23505';
    if (duplicate) {
      return Response.json({ success: false, error: 'This email is already subscribed to our freebies!' });
    }
    if (error && !duplicate) {
      warn('Freebies signup: database insert failed.');
      return Response.json({
        success: false,
        error: error.code === '42501'
          ? 'Database configuration issue. Please try again or contact support.'
          : 'Unable to subscribe. Please try again.',
      }, { status: 500 });
    }

    const messages = buildFreebiesEmails(fullName, email, signupAt);
    const secret = unsubscribeSecret();
    if (!secret) warn('Freebies email: unsubscribe secret missing; unsubscribe links omitted.');
    const scheduledIds = [];
    const followUpDeadline = clock() + followUpBudgetMs;
    // With a secret, the welcome email goes last: its unsubscribe link needs the follow-ups' ids.
    for (const message of secret ? messages.reverse() : messages) {
      const failed = ({ name, statusCode } = {}) => warn('Freebies email: delivery or scheduling failed.', { subject: message.subject, name, statusCode });
      try {
        const result = await pacedSend(withUnsubscribe(message, scheduledIds, secret), message.scheduledAt ? followUpDeadline : Infinity);
        if (result?.error) failed(result.error);
        else if (message.scheduledAt && result?.data?.id) scheduledIds.push(result.data.id);
      } catch (error) {
        failed(error);
      }
    }
    return Response.json({ success: true });
  };
}
