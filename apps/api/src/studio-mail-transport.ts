import { z } from 'zod';
import type { Env } from './env.ts';

export type StudioMessage = {
  id: string;
  kind: 'verify' | 'reset' | 'invite' | 'delivery';
  to: string;
  token?: string;
};

const address = z.email().max(254);
const identifier = z.uuid();
const receipt = z.object({ id: identifier });
const templates = {
  verify: {
    subject: 'Confirm your email',
    action: 'Confirm this email address and choose a new password to finish setting up your account.',
    expiry: '30 minutes',
  },
  reset: {
    subject: 'Reset your password',
    action: 'Choose a new password for your account. This signs you out on all devices.',
    expiry: '20 minutes',
  },
  invite: {
    subject: 'Your studio invitation',
    action: 'Open your invitation in a signed-out browser to set up your account.',
    expiry: '48 hours',
  },
} as const;

function content(name: string, origin: string, { kind, token }: StudioMessage) {
  if (kind === 'delivery' && token === undefined) {
    return {
      subject: `Your video is ready · ${name}`,
      text: `Your approved video is ready to download. Sign in to ${name} and open your orders.\n\n${origin}/orders`,
    };
  }
  if (kind === 'delivery' || !Object.hasOwn(templates, kind) || !token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new Error('Invalid studio email action.');
  }
  const template = templates[kind];
  return {
    subject: `${template.subject} · ${name}`,
    text: [
      name, template.action, `${origin}/#${kind}=${token}`,
      `This private link works once and expires in ${template.expiry}. Please do not forward it.`,
      'If you weren’t expecting this email, you can ignore it.',
    ].join('\n\n'),
  };
}

/** The outbox owns retries. Keep the same delivery key across ambiguous responses.
 * Use only the configured studio origin, never a request host or customer-supplied URL. */
export async function deliverStudioMessage(env: Env, message: StudioMessage): Promise<void> {
  const { STUDIO_PUBLIC_URL: origin, STUDIO_MAIL_FROM: from, STUDIO_MAIL_API_KEY: key, STUDIO_NAME: name } = env;
  const target = origin && URL.parse(origin);
  if (!target || target.protocol !== 'https:' || target.origin !== origin ||
    !key || !/^[A-Za-z0-9_.-]+$/.test(key) || !name.trim() || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(name) ||
    !address.safeParse(from).success || !address.safeParse(message.to).success || !identifier.safeParse(message.id).success) {
    throw new Error('Invalid studio email settings or recipient.');
  }
  const body = JSON.stringify({ from, to: [message.to], ...content(name, target.origin, message) });
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8_000),
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `studio-${message.id}`,
      },
      body,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error();
    }
    if (receipt.safeParse(await response.json()).success) return;
  } catch {
    // Provider errors and response text may include an address or a private link.
  }
  throw new Error('The studio email service did not confirm delivery.');
}
