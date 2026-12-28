import { Resend } from 'resend';

export async function sendFreebiesEmail(message) {
  if (!process.env.RESEND_API_KEY) {
    console.warn('Freebies email: RESEND_API_KEY missing; delivery skipped.');
    return;
  }
  return new Resend(process.env.RESEND_API_KEY).emails.send(message);
}

const tools = [
  'How to Be Your Own Bestie!',
  'Tips to Cultivate a Growth Mindset',
  'Emotion Self-Regulation Technique',
];

const signOff = ['With warmth,', 'Alyssa Rey', 'Certified Life Coach', 'Internal Haven'];

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

export function buildFreebiesEmails(fullName, email, signupAt = new Date()) {
  const firstName = fullName.trim().split(/\s+/)[0] || 'friend';
  const bookingUrl = 'https://calendly.com/alyssarey9/60min';
  const privacyUrl = 'https://www.internalhaven.com/privacy';
  const mailingAddress = 'Internal Haven, 25109 Macapa Drive, Punta Gorda, FL 33983';
  const workbook = 'Intro to Life Coaching Workbook';
  const messages = [
    {
      subject: 'Welcome to Internal Haven — your workbook is here 💜',
      body: [
        "Welcome, and I'm so glad you're here. It's a lovely thing to set aside a little time for yourself.",
        "Your free Intro to Life Coaching Workbook is attached. There's no rush, so wander through it at your own pace and let it help you gently explore what matters most to you.",
        "In about a week, I'll send you three more tools to nurture self-love, growth and emotional well-being, followed by a little check-in the week after.",
      ],
      closing: 'Wishing you a gentle start, and I look forward to being alongside you.',
      files: [workbook],
      days: 0,
    },
    {
      subject: 'Three gentle tools for your growth 💜',
      body: [
        "It's lovely to be back in your inbox. I hope your week has been kind to you.",
        'As promised, I have three more tools to support you on your journey: How to Be Your Own Bestie!, Tips to Cultivate a Growth Mindset, and Emotion Self-Regulation Technique.',
        "They're attached for you to explore whenever it feels right. Perhaps begin with the one that speaks to you most. Small steps count, and you don't have to figure it all out alone.",
      ],
      closing: 'Be gentle with yourself, and enjoy exploring.',
      files: tools,
      days: 7,
    },
    {
      subject: 'How are you getting on with your tools?',
      body: [
        "I've been thinking of you and wanted to gently check in. How have you been getting on with your workbook and tools?",
        "If something has stirred up a question, or you're not quite sure where to start, simply hit reply. I'd love to hear from you and support you with your next small step, wherever you are right now.",
      ],
      closing: 'Thank you for letting me share a little of your journey. Take good care of yourself.',
      files: [],
      days: 14,
    },
  ];
  return messages.map(({ subject, body, closing, files, days }) => ({
    from: 'Alyssa at Internal Haven <alyssa@internalhaven.com>',
    replyTo: 'alyssa@internalhaven.com',
    to: [email],
    subject,
    text: `Hi ${firstName},\n\n${body.join('\n\n')}\n\nBook a free 45-minute clarity call: ${bookingUrl}\n\n${days < 14 ? "These are coaching tools. They aren't therapy or medical advice.\n\n" : ''}${closing}\n\n${signOff.join('\n')}\n\nIf you're in crisis, call or text 988 in the US, or contact your local emergency number.\n${mailingAddress}\nPrivacy Policy: ${privacyUrl}`,
    html: `<div style="background:#F5F0EA;color:#3C3342;padding:24px;font:16px/1.6 Georgia,serif"><div style="max-width:600px;margin:auto;background:white;border-radius:18px;overflow:hidden"><div style="background:#5D4B69;color:#F5F0EA;padding:20px 28px;font:24px Arial,sans-serif">Internal Haven</div><div style="padding:28px"><p>Hi ${escapeHtml(firstName)},</p>${body.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('')}<p><a href="${bookingUrl}" style="display:inline-block;padding:14px 22px;background:#5D4B69;color:#F5F0EA;border-radius:24px;text-decoration:none;font-weight:bold">Book a free 45-minute clarity call</a></p>${days < 14 ? "<p>These are coaching tools. They aren't therapy or medical advice.</p>" : ''}<p>${escapeHtml(closing)}</p><p>${signOff.map(escapeHtml).join('<br>')}</p><p style="font-size:14px">If you're in crisis, call or text 988 in the US, or contact your local emergency number.</p><p style="font-size:14px">${mailingAddress}<br><a href="${privacyUrl}">Privacy Policy</a></p></div></div></div>`,
    ...(days ? { scheduledAt: new Date(signupAt.getTime() + days * 86400000).toISOString() } : {}),
    ...(files.length ? { attachments: files.map((tool) => ({
      filename: `${tool}.pdf`,
      path: `https://www.internalhaven.com/tools/${encodeURIComponent(`${tool}.pdf`)}`,
    })) } : {}),
  }));
}
