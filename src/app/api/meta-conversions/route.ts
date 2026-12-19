import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { encrypt } from '@/lib/whatsapp/encryption';

export async function GET() {
  try {
    const { accountId } = await requireRole('admin');
    const db = supabaseAdmin();
    const { data: destination } = await db
      .from('meta_destinations')
      .select('dataset,test_code,enabled')
      .eq('account_id', accountId)
      .maybeSingle()
      .throwOnError();
    const { data: events } = await db
      .from('meta_deliveries')
      .select(
        'id,dataset,event_name,state,detail,attempts,created_at,test:payload->>test_event_code'
      )
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(30)
      .throwOnError();
    return Response.json(
      {
        destination,
        events,
        cronConfigured: Boolean(process.env.AUTOMATION_CRON_SECRET),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}
export async function POST(request: Request) {
  try {
    const { accountId } = await requireRole('admin');
    if (!request.headers.get('content-type')?.startsWith('application/json'))
      return new Response(null, { status: 415 });
    const db = supabaseAdmin();
    const body = await request.json().catch(() => null);
    if (body?.retry) {
      const { data } = await db
        .from('meta_deliveries')
        .update({
          due: new Date().toISOString(),
          state: 'queued',
          detail: null,
        })
        .match({ account_id: accountId, state: 'failed', id: body.retry })
        .gt('created_at', new Date(Date.now() - 86400000).toISOString())
        .select('id')
        .maybeSingle()
        .throwOnError();
      return data
        ? Response.json({ ok: true })
        : Response.json(
            { error: 'Event unavailable or retry window expired.' },
            { status: 409 }
          );
    }
    if (
      !body ||
      typeof body.dataset !== 'string' ||
      !/^\d{1,32}$/.test(body.dataset) ||
      typeof body.token !== 'string' ||
      body.token.length > 4096 ||
      typeof body.enabled !== 'boolean' ||
      typeof body.test_code !== 'string' ||
      !/^[-\w]{0,128}$/.test(body.test_code)
    )
      return Response.json(
        { error: 'Check the dataset ID and test code.' },
        { status: 400 }
      );
    const settings = {
      dataset: body.dataset,
      test_code: body.test_code || null,
      enabled: body.enabled,
    };
    if (body.token.trim()) {
      await db
        .from('meta_destinations')
        .upsert({
          ...settings,
          account_id: accountId,
          token: encrypt(body.token.trim()),
        })
        .throwOnError();
    } else {
      const { data } = await db
        .from('meta_destinations')
        .update(settings)
        .match({ account_id: accountId, dataset: body.dataset })
        .select('dataset')
        .maybeSingle()
        .throwOnError();
      if (!data)
        return Response.json(
          { error: 'Enter a token for this dataset.' },
          { status: 400 }
        );
    }
    return Response.json({ ok: true });
  } catch (error) {
    return toErrorResponse(error);
  }
}
