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

// Guardrail mocked to ALLOW (F2): with INTERNAL_API_SECRET set and guardrail calls answering
// {allowed:true}, the only thing that can stop a Resend call is isRecipientAllowed.
const allowEnv = { ...env, INTERNAL_API_SECRET: 's' };
function mockFetchAllowingGuardrail() {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
    const u = String(typeof input === 'string' ? input : input?.url ?? input);
    if (u.includes('/api/guardrail/')) {
      return new Response(JSON.stringify({ allowed: true, remaining: 9 }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: 'resend-id' }), { status: 200 });
  });
}
function resendCalls(f: ReturnType<typeof vi.spyOn>) {
  return f.mock.calls.filter((c: any[]) => String(c[0]).includes('api.resend.com')).length;
}

describe('sendViaResend fail-closed guard', () => {
  for (const to of ['axel.dumas@hermes.com', 'bernard.arnault@lvmh.com', 'digital@bulgari.com',
    'a@b.fr', 'a@b.co.uk', 'a@b.ch', 'a@b.no', 'unknown@example.com']) {
    it(`refuses ${to} with no Resend call (guardrail allows)`, async () => {
      const f = mockFetchAllowingGuardrail();
      const ok = await sendViaResend({ to, name: 'x', subject: 's', body: 'b' }, allowEnv);
      expect(ok).toBe(false);
      expect(resendCalls(f)).toBe(0);
    });
  }
  for (const to of ['X <a@hermes.com>', 'a@hermes.com.', 'a@b.fr.']) {
    it(`refuses allowlisted malformed ${JSON.stringify(to)} with no Resend call (guardrail allows)`, async () => {
      const f = mockFetchAllowingGuardrail();
      const ok = await sendViaResend({ to, name: 'x', subject: 's', body: 'b' }, { ...allowEnv, OUTREACH_ALLOWLIST: to });
      expect(ok).toBe(false);
      expect(resendCalls(f)).toBe(0);
    });
  }
  it('positive control: allowlisted US address reaches Resend with the same mocks', async () => {
    const f = mockFetchAllowingGuardrail();
    const ok = await sendViaResend({ to: 'ok@us.com', name: 'x', subject: 's', body: 'b' }, { ...allowEnv, OUTREACH_ALLOWLIST: 'ok@us.com' });
    expect(ok).toBe(true);
    expect(resendCalls(f)).toBe(1);
  });
  it('rejects display-name and trailing-dot forms even if allowlisted', () => {
    for (const a of ['X <a@hermes.com>', 'a@hermes.com.', 'a@b.fr.'])
      expect(isRecipientAllowed(a, { OUTREACH_ALLOWLIST: a })).toBe(false);
  });
  it('blocked domain stays blocked even if allowlisted', () => {
    expect(isRecipientAllowed('x@hermes.com', { OUTREACH_ALLOWLIST: 'x@hermes.com' })).toBe(false);
  });
  it('allows internal and env-allowlisted US recipients', () => {
    expect(isRecipientAllowed('authichain@gmail.com', {})).toBe(true);
    expect(isRecipientAllowed('ok@us.com', { OUTREACH_ALLOWLIST: 'ok@us.com' })).toBe(true);
  });
});
