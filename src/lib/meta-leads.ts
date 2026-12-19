import { supabaseAdmin } from '@/lib/automations/admin-client';
import { runAutomationsForTrigger } from '@/lib/automations/engine';
import { decrypt } from '@/lib/whatsapp/encryption';

export const version = process.env.META_LEADS_VERSION || 'v25.0';
export const appId = process.env.META_LEADS_APP_ID;
export const secret = process.env.META_LEADS_APP_SECRET;
export const verifyToken = process.env.META_LEADS_VERIFY_TOKEN;
export const origin = process.env.NEXT_PUBLIC_SITE_URL;
export const configured = Boolean(appId && secret && verifyToken && origin);
export class SyncError extends Error {}

export async function graph<T>(
  path: string,
  token: string,
  params: Record<string, string>,
  method = 'GET'
): Promise<T> {
  const url = new URL('https://graph.facebook.com/' + version + '/' + path);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, {
    method,
    headers: token ? { Authorization: 'Bearer ' + token } : {},
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok)
    throw new SyncError(
      'Meta request failed (' +
        response.status +
        '). Check Page access and reconnect if needed.'
    );
  return response.json();
}

export async function list<T>(path: string, token: string, fields: string) {
  const items: T[] = [];
  let after = '';
  for (let i = 0; i < 50; i++) {
    const result = await graph<{
      data: T[];
      paging?: { next?: string; cursors?: { after: string } };
    }>(path, token, { fields, limit: '100', ...(after ? { after } : {}) });
    items.push(...result.data);
    if (!result.paging?.next) return items;
    after = result.paging.cursors?.after || '';
    if (!after) break;
  }
  throw new SyncError('Could not load the full list from Meta. Try again.');
}

export type Receipt = {
  account_id: string;
  page_id: string;
  form_id: string;
  lead_id: string;
  attempts: number;
};
type Lead = {
  id: string;
  form_id: string;
  created_time: string;
  field_data: { name: string; values: string[] }[];
  campaign_name?: string;
  ad_name?: string;
};
export async function processLead(row: Receipt) {
  const db = supabaseAdmin();
  const key = { account_id: row.account_id, lead_id: row.lead_id };
  const attempt = row.attempts + 1;
  const { data: claimed } = await db
    .from('meta_leads')
    .update({
      attempts: attempt,
      retry_at: new Date(Date.now() + 120000).toISOString(),
    })
    .match({ ...key, attempts: row.attempts })
    .is('submission', null)
    .lte('retry_at', new Date().toISOString())
    .select('lead_id')
    .maybeSingle()
    .throwOnError();
  if (!claimed) return;
  try {
    const { data: form } = await db
      .from('meta_forms')
      .select('enabled,meta_pages!inner(token)')
      .match({
        account_id: row.account_id,
        page_id: row.page_id,
        form_id: row.form_id,
      })
      .maybeSingle()
      .throwOnError();
    if (!form?.enabled) throw new SyncError('Enable the form before retrying.');
    const page = form.meta_pages as unknown as { token: string };
    const lead = await graph<Lead>(row.lead_id, decrypt(page.token), {
      fields:
        'id,form_id,created_time,field_data,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name',
    });
    if (lead.id !== row.lead_id || lead.form_id !== row.form_id)
      throw new SyncError('Lead does not belong to this form.');
    const { field_data, ...attribution } = lead;
    const answers = Object.fromEntries(
      field_data
        .map((field) => [field.name, field.values.join(', ').trim()])
        .filter(([, value]) => value)
    );
    const { data: contactId, error } = await db.rpc('import_meta_lead', {
      workspace: row.account_id,
      lead: row.lead_id,
      payload: { ...attribution, answers },
    });
    if (error?.message === 'invalid_lead_phone')
      throw new SyncError('Check the phone mapping and international number.');
    if (error) throw error;
    if (contactId)
      await runAutomationsForTrigger({
        accountId: row.account_id,
        contactId,
        triggerType: 'meta_lead_submitted',
        context: {
          source: { id: 'lead-' + lead.id, lead_id: lead.id, time: Math.floor(Date.parse(lead.created_time) / 1000) },
          vars: { ...attribution, page_id: row.page_id },
        },
      });
  } catch (error) {
    await db
      .from('meta_leads')
      .update({
        error:
          error instanceof SyncError
            ? error.message
            : 'Import failed. Check the connection and retry.',
        retry_at:
          attempt >= 6
            ? null
            : new Date(Date.now() + 60000 * 2 ** attempt).toISOString(),
      })
      .match({ ...key, attempts: attempt })
      .is('submission', null)
      .throwOnError();
  }
}

export async function drainLeads() {
  const { data } = await supabaseAdmin()
    .from('meta_leads')
    .select('account_id,page_id,form_id,lead_id,attempts')
    .lte('retry_at', new Date().toISOString())
    .order('retry_at')
    .limit(10)
    .throwOnError();
  await Promise.all(data.map(processLead));
}
