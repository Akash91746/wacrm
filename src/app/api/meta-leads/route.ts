import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { encrypt, decrypt } from '@/lib/whatsapp/encryption';
import {
  appId,
  secret,
  configured,
  version,
  origin,
  list,
  graph,
  SyncError,
  processLead,
} from '@/lib/meta-leads';

const callback = origin + '/api/meta-leads';
type Page = { id: string; name: string; access_token: string };
type Form = {
  id: string;
  name: string;
  questions?: { key: string; label: string; type: string }[];
};
const scope =
  'pages_show_list,pages_read_engagement,pages_manage_metadata,leads_retrieval,pages_manage_ads,ads_management';
function fail(message: string, status = 400) {
  return Response.json({ error: message }, { status });
}

async function session() {
  const { accountId, userId } = await requireRole('admin');
  const jar = await cookies();
  function save(value: { nonce?: string; token?: string }) {
    jar.set(
      'meta_leads',
      encrypt(
        JSON.stringify({
          ...value,
          accountId,
          userId,
          expires: Date.now() + 600000,
        })
      ),
      {
        httpOnly: true,
        path: '/api/meta-leads',
        sameSite: 'lax',
        secure: origin?.startsWith('https:'),
        maxAge: 600,
      }
    );
  }
  const cookie = jar.get('meta_leads')?.value;
  let current: { nonce?: string; token?: string } = {};
  if (cookie) {
    try {
      const data = JSON.parse(decrypt(cookie));
      if (
        data.accountId === accountId &&
        data.userId === userId &&
        data.expires > Date.now()
      )
        current = data;
    } catch {
      /* Expired connection, start again. */
    }
  }
  return {
    accountId,
    save,
    ...current,
    clear: () =>
      jar.set('meta_leads', '', { path: '/api/meta-leads', maxAge: 0 }),
  };
}
function discover(token: string) {
  return list<Page>('me/accounts', token, 'id,name,access_token');
}
async function loadForms(page: Page, account_id: string) {
  const forms = await list<Form>(
    page.id + '/leadgen_forms',
    page.access_token,
    'id,name,questions'
  );
  if (forms.length)
    await supabaseAdmin()
      .from('meta_forms')
      .upsert(
        forms.map((form) => ({
          account_id,
          page_id: page.id,
          form_id: form.id,
          name: form.name,
          questions: form.questions ?? [],
        })),
        { onConflict: 'account_id,page_id,form_id', defaultToNull: false }
      )
      .throwOnError();
}
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  try {
    if (params.get('view') === 'forms') {
      const { accountId } = await requireRole('agent');
      const { data } = await supabaseAdmin()
        .from('meta_forms')
        .select('form_id,name,questions,meta_pages(name)')
        .eq('account_id', accountId)
        .eq('enabled', true)
        .throwOnError();
      return Response.json(data);
    }
    const { accountId, nonce, token, save, clear } = await session();
    if (params.has('state') || params.has('code') || params.has('error')) {
      if (!configured || !nonce || params.get('state') !== nonce)
        return fail('Connection expired. Please connect again.');
      clear();
      const code = params.get('code');
      if (code) {
        try {
          const access = await graph<{ access_token: string }>(
            'oauth/access_token',
            '',
            {
              client_id: appId!,
              client_secret: secret!,
              redirect_uri: callback,
              code,
            }
          );
          const extended = await graph<{ access_token: string }>(
            'oauth/access_token',
            '',
            {
              client_id: appId!,
              client_secret: secret!,
              grant_type: 'fb_exchange_token',
              fb_exchange_token: access.access_token,
            }
          );
          save({ token: extended.access_token });
          return NextResponse.redirect(origin + '/settings?tab=integrations');
        } catch {
          /* Show a recoverable message without exposing OAuth details. */
        }
      }
      return NextResponse.redirect(
        origin + '/settings?tab=integrations&meta=failed'
      );
    }
    const db = supabaseAdmin();
    const [pages, fields, history] = await Promise.all([
      db
        .from('meta_pages')
        .select(
          'page_id,name,meta_forms(form_id,name,questions,mapping,enabled)'
        )
        .eq('account_id', accountId)
        .order('name')
        .throwOnError(),
      db
        .from('custom_fields')
        .select('id,field_name')
        .eq('account_id', accountId)
        .eq('field_type', 'text')
        .throwOnError(),
      db
        .from('meta_leads')
        .select(
          'lead_id,page_id,form_id,received_at,error,submission,contact_id'
        )
        .eq('account_id', accountId)
        .order('received_at', { ascending: false })
        .limit(30)
        .throwOnError(),
    ]);
    let available: { id: string; name: string }[] | null = null;
    let discoveryError = false;
    if (token)
      try {
        available = (await discover(token)).map(({ id, name }) => ({
          id,
          name,
        }));
      } catch {
        discoveryError = true;
      }
    return Response.json(
      {
        configured,
        pages: pages.data,
        fields: fields.data,
        history: history.data,
        available,
        discoveryError,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(request: Request) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json')
    return fail('Expected JSON');
  try {
    const { accountId, save, token, clear } = await session();
    const db = supabaseAdmin();
    const { action, pageId, formId, mapping, enabled, leadId } =
      await request.json();
    if (action === 'close') {
      clear();
      return Response.json({});
    }
    if (action === 'login') {
      if (!configured) return fail('Set up Meta Lead Ads first.');
      const state = crypto.randomUUID();
      save({ nonce: state });
      const query = new URLSearchParams({
        state,
        client_id: appId!,
        redirect_uri: callback,
        scope,
        response_type: 'code',
      });
      return Response.json({
        url: 'https://www.facebook.com/' + version + '/dialog/oauth?' + query,
      });
    }
    if (action === 'retry') {
      const { data } = await db
        .from('meta_leads')
        .update({
          retry_at: new Date().toISOString(),
          error: null,
          attempts: 0,
        })
        .match({ account_id: accountId, lead_id: leadId })
        .not('error', 'is', null)
        .is('submission', null)
        .select()
        .maybeSingle()
        .throwOnError();
      if (!data) return fail('Refresh sync history and try again.');
      await processLead(data);
      return Response.json({});
    }
    if (typeof pageId !== 'string' || !/^\d+$/.test(pageId))
      return fail('Choose a Page.');
    const key = { account_id: accountId, page_id: pageId };
    if (action === 'connect') {
      if (!token) return fail('Connect with Facebook again.');
      const page = (await discover(token)).find((item) => item.id === pageId);
      if (!page?.access_token) return fail('Check your Page permissions.');
      const { data: owned } = await db
        .from('meta_pages')
        .select('page_id')
        .match(key)
        .maybeSingle()
        .throwOnError();
      await graph(
        pageId + '/subscribed_apps',
        page.access_token,
        { subscribed_fields: 'leadgen' },
        'POST'
      );
      const values = { name: page.name, token: encrypt(page.access_token) };
      const { error } = owned
        ? await db.from('meta_pages').update(values).match(key)
        : await db.from('meta_pages').insert({ ...key, ...values });
      if (error)
        return fail('Page unavailable. Check whether it is already connected.');
      await loadForms(page, accountId);
    } else if (action === 'refresh') {
      const { data } = await db
        .from('meta_pages')
        .select('name,token')
        .match(key)
        .single()
        .throwOnError();
      const access_token = decrypt(data.token);

      await loadForms({ id: pageId, name: data.name, access_token }, accountId);
    } else if (action === 'disconnect') {
      await db.from('meta_pages').delete().match(key).throwOnError();
      clear();
    } else if (action === 'save') {
      const formKey = { ...key, form_id: formId };
      const { data: form } = await db
        .from('meta_forms')
        .select('questions')
        .match(formKey)
        .single()
        .throwOnError();
      const { data: custom } = await db
        .from('custom_fields')
        .select('id')
        .eq('account_id', accountId)
        .eq('field_type', 'text')
        .throwOnError();
      const targets = new Set([
        'name',
        'email',
        'company',
        'phone',
        ...custom.map((field) => field.id),
      ]);
      const questions = new Set(
        form.questions.map((q: { key: string }) => q.key)
      );
      if (
        typeof enabled !== 'boolean' ||
        !mapping ||
        typeof mapping !== 'object' ||
        Array.isArray(mapping)
      )
        return fail('Invalid mapping.');
      const values = Object.values(mapping);
      if (
        Object.keys(mapping).some((key) => !questions.has(key)) ||
        values.some((value) => !targets.has(value)) ||
        new Set(values).size !== values.length
      )
        return fail('Map each CRM field only once.');
      if (enabled && !values.includes('phone'))
        return fail('Map a phone number to enable sync.');
      await db
        .from('meta_forms')
        .update({ mapping, enabled })
        .match(formKey)
        .select('form_id')
        .single()
        .throwOnError();
    } else return fail('Unknown action.');
    return Response.json({});
  } catch (error) {
    if (error instanceof SyncError) return fail(error.message, 502);
    if (error instanceof TypeError || error instanceof DOMException)
      return fail('Connection failed. Please retry.', 502);
    return toErrorResponse(error);
  }
}
