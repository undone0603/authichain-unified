import { describe, it, expect, vi, afterEach } from 'vitest';
import worker, { sendViaResend, isRecipientAllowed } from './index';

const env = { RESEND_API_KEY: 'test-not-a-key', QRON_OUTREACH_AUTH_TOKEN: 't' };

afterEach(() => vi.restoreAllMocks());

describe('DPP routes retired', () => {
  for (const route of ['/send-dpp-next', '/send-dpp-all']) {
    it(`${route} returns 410 without fetch`, async () => {
      const f = vi.spyOn(globalThis, 'fetch');
      const res = await worker.fetch(new Request(`https://x.test${route}?key=t`), env);
      expect(res.status).toBe(410);
      expect(f).not.toHaveBeenCalled();
    });
  }
});

describe('sendViaResend fail-closed guard', () => {
  for (const to of ['axel.dumas@hermes.com', 'bernard.arnault@lvmh.com', 'digital@bulgari.com',
    'a@b.fr', 'a@b.co.uk', 'a@b.ch', 'a@b.no', 'unknown@example.com']) {
    it(`refuses ${to} with no Resend call`, async () => {
      const f = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
      const ok = await sendViaResend({ to, name: 'x', subject: 's', body: 'b' }, env);
      expect(ok).toBe(false);
      expect(f).not.toHaveBeenCalled();
    });
  }
  it('blocked domain stays blocked even if allowlisted', () => {
    expect(isRecipientAllowed('x@hermes.com', { OUTREACH_ALLOWLIST: 'x@hermes.com' })).toBe(false);
  });
  it('allows internal and env-allowlisted US recipients', () => {
    expect(isRecipientAllowed('authichain@gmail.com', {})).toBe(true);
    expect(isRecipientAllowed('ok@us.com', { OUTREACH_ALLOWLIST: 'ok@us.com' })).toBe(true);
  });
});
