import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST } from './route';
import { signupSession } from '@/lib/whatsapp/embedded-signup';
import { parseSignupEvent } from '@/lib/whatsapp/signup-client';

const session = vi.hoisted(() => ({ value: '', accountId: 'acme' }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: () => ({ value: session.value }),
    set: (_name: string, value: string) => {
      session.value = value;
    },
  }),
}));
vi.mock('@/lib/auth/account', () => ({
  requireRole: async (role: string) => {
    expect(role).toBe('admin');
    return { accountId: session.accountId, userId: 'admin' };
  },
  UnauthorizedError: class extends Error {},
  ForbiddenError: class extends Error {},
}));
const graph = vi.fn();
beforeEach(() => {
  session.accountId = 'acme';
  session.value = '';
  vi.stubEnv('META_APP_ID', '123');
  vi.stubEnv('META_APP_SECRET', 'test-secret');
  vi.stubEnv('META_SIGNUP_CONFIG_ID', '456');
  vi.stubEnv('META_SIGNUP_VERIFY_TOKEN', 'verify');
  vi.stubEnv('META_SIGNUP_COEXISTENCE', 'true');
  vi.stubEnv('ENCRYPTION_KEY', 'ab'.repeat(32));
  vi.stubGlobal('fetch', graph.mockReset());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
const submit = (body: object) =>
  POST(
    new Request('https://example.org/api/whatsapp/signup', {
      method: 'POST',
      headers: { 'x-wa-signup': '1' },
      body: JSON.stringify(body),
    })
  );
async function begin() {
  const setup = await (await submit({ action: 'begin' })).json();
  expect(setup).not.toHaveProperty('secret');
  return {
    action: 'authorize',
    code: 'single-use',
    state: setup.state,
    waba_id: '88',
    phone_number_id: '99',
  };
}
const phone = {
  id: '99',
  status: 'CONNECTED',
  platform_type: 'CLOUD_API',
  display_phone_number: '+1 555',
};
function respond(phones: object[], app_id = '123') {
  graph
    .mockResolvedValueOnce(Response.json({ access_token: 'private-access' }))
    .mockResolvedValueOnce(
      Response.json({
        data: {
          app_id,
          is_valid: true,
          scopes: [
            'whatsapp_business_management',
            'whatsapp_business_messaging',
          ],
        },
      })
    )
    .mockResolvedValueOnce(Response.json({ data: phones }));
}

it.each(['PENDING', 'CONNECTED'])(
  'binds a %s number to the workspace and keeps the token private',
  async (status) => {
    const payload = await begin();
    respond([{ ...phone, status }]);
    const response = await submit(payload);
    const data = await response.json();
    expect(data).toEqual({
      display: '+1 555',
      state: expect.any(String),
      needsPin: status === 'PENDING',
    });
    expect(session.value).not.toContain('private-access');
    expect(
      (await signupSession('acme', 'admin')).read(data.state)?.credentials
        ?.access_token
    ).toBe('private-access');
    expect((await signupSession('other', 'admin')).read(data.state)).toBeNull();
    expect((await submit(payload)).status).toBe(403);
  }
);
it('refuses account switches and expired authorization before exchanging a code', async () => {
  vi.useFakeTimers();
  const payload = await begin();
  session.accountId = 'other';
  expect((await submit(payload)).status).toBe(403);
  session.accountId = 'acme';
  vi.advanceTimersByTime(601000);
  expect((await submit(payload)).status).toBe(403);
  expect(graph).not.toHaveBeenCalled();
});
it('rejects a grant from another app and an unrelated phone', async () => {
  respond([], 'invalid');
  expect((await submit(await begin())).status).toBe(400);
  graph.mockReset();
  respond([{ ...phone, id: '100' }]);
  expect((await submit(await begin())).status).toBe(400);
});
it('requires one eligible Business app number when Meta omits the phone ID', async () => {
  const biz = { ...phone, is_on_biz_app: true };
  for (const phones of [[biz], [biz, { ...biz, id: '22' }]]) {
    respond(phones);
    const result = await submit({
      ...(await begin()),
      phone_number_id: undefined,
      signup_event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
    });
    expect(result.status).toBe(phones.length === 1 ? 200 : 400);
  }
});
it('ignores spoofed popup messages and accepts cancellation from Meta', () => {
  const event = { type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL' };
  expect(parseSignupEvent('https://evil.example', event)).toBeNull();
  expect(
    parseSignupEvent('https://www.facebook.com', JSON.stringify(event))
  ).toEqual({ event: 'CANCEL' });
});
