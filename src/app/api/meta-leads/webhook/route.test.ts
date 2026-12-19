import { createHmac } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  insert: vi.fn(),
  processLead: vi.fn(),
  lookup: vi.fn(),
}));
vi.mock('next/server', () => ({ after: (run: () => Promise<void>) => run() }));
vi.mock('@/lib/meta-leads', () => ({
  secret: 'fixture',
  verifyToken: 'verify',
  processLead: mocks.processLead,
}));
vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({
    from: () => ({
      insert: mocks.insert,
      select: () => ({ match: mocks.lookup }),
    }),
  }),
}));
import { POST, GET } from './route';

afterEach(() => {
  vi.clearAllMocks();
});
function delivery(signature?: string) {
  const value = { page_id: '17', form_id: '24', leadgen_id: '32' };
  const change = { field: 'leadgen', value };
  const body = JSON.stringify({
    object: 'page',
    entry: [{ id: '17', changes: [change, change] }],
  });
  return new Request('https://example.com/api/meta-leads/webhook', {
    method: 'POST',
    body,
    headers: {
      'x-hub-signature-256':
        signature ??
        'sha256=' + createHmac('sha256', 'fixture').update(body).digest('hex'),
    },
  });
}
it('verifies the Page subscription challenge', async () => {
  const request = new Request(
    'https://example.com/?hub.mode=subscribe&hub.verify_token=verify&hub.challenge=45'
  );
  expect(await GET(request).text()).toBe('45');
});
it('rejects invalid signatures before looking up a workspace', async () => {
  expect((await POST(delivery('bad'))).status).toBe(403);
  expect(mocks.lookup).not.toHaveBeenCalled();
});
it('dispatches only the first receipt of a repeated lead in a batch', async () => {
  const form = { account_id: 'workspace', page_id: '17', form_id: '24' };
  mocks.lookup.mockReturnValue({
    maybeSingle: () => ({ throwOnError: async () => ({ data: form }) }),
  });
  mocks.insert
    .mockResolvedValueOnce({ error: null })
    .mockResolvedValueOnce({ error: { code: '23505' } });
  expect((await POST(delivery())).status).toBe(200);
  expect(mocks.lookup).toHaveBeenCalledWith({
    page_id: '17',
    form_id: '24',
    enabled: true,
  });
  expect(mocks.processLead).toHaveBeenCalledExactlyOnceWith({
    ...form,
    lead_id: '32',
    attempts: 0,
  });
});
