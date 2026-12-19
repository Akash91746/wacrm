import { createHash } from 'node:crypto';
import { supabaseAdmin } from './admin-client';
import { decrypt } from '@/lib/whatsapp/encryption';

export type Outcome = {
  id: string;
  time: number;
  lead_id?: string;
  deal_id?: string;
  value?: number;
  currency?: string;
  pipeline_id?: string;
  stage_id?: string;
  status?: string;
};
export type Conversion = {
  event_name: string;
  mode: 'test' | 'live';
  money: 'none' | 'fixed' | 'deal';
  amount?: number;
  currency?: string;
};
type Destination = { account_id: string; dataset: string; test_code?: string };
export function buildConversion(
  config: Conversion,
  source: Outcome,
  dest: Destination
) {
  if (!source.lead_id || !/^\d+$/.test(source.lead_id))
    throw Error('No attributed Instant Form lead');
  if (
    !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(config.event_name) ||
    !config.event_name
  )
    throw Error('Invalid event name');
  if (
    !['live', 'test'].includes(config.mode) ||
    !['none', 'deal', 'fixed'].includes(config.money)
  )
    throw Error('Choose an event mode and value source');
  if (config.mode === 'test' && !dest.test_code)
    throw Error('Configure a Meta test event code');
  const age = Math.floor(Date.now() / 1000) - source.time;
  if (!Number.isSafeInteger(source.time) || age < 0 || age > 604800)
    throw Error('Outcome outside the seven-day delivery window');
  const custom_data: Record<string, unknown> = {
    event_source: 'crm',
    lead_event_source: 'WACRM',
  };
  if (config.money !== 'none') {
    const value = config.money === 'deal' ? source.value : config.amount;
    const currency =
      config.money === 'deal' ? source.currency : config.currency;
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < 0 ||
      value > 9999999999.99 ||
      !currency ||
      !/^[A-Z]{3}$/.test(currency)
    )
      throw Error('A valid amount and currency are required');
    Object.assign(custom_data, { value, currency });
  } else if (config.event_name === 'Purchase')
    throw Error('Purchase requires a value and currency');
  const id = createHash('sha256')
    .update(
      JSON.stringify([
        dest.account_id,
        dest.dataset,
        source.id,
        source.lead_id,
        config.event_name,
        config.mode,
      ])
    )
    .digest('hex');
  return {
    data: [
      {
        event_id: id,
        event_name: config.event_name,
        event_time: source.time,
        action_source: 'system_generated',
        user_data: { lead_id: source.lead_id },
        custom_data,
      },
    ],
    ...(config.mode === 'test' ? { test_event_code: dest.test_code } : {}),
  };
}

export async function queueConversion(
  account_id: string,
  contact_id: string | null,
  source: Outcome | undefined,
  config: Conversion
) {
  if (!contact_id || !source?.lead_id)
    throw Error('This event has no Instant Form attribution');
  const db = supabaseAdmin();
  const { data: receipt } = await db
    .from('meta_leads')
    .select('lead_id')
    .match({ account_id, contact_id, lead_id: source.lead_id })
    .not('submission', 'is', null)
    .maybeSingle()
    .throwOnError();
  if (!receipt) throw Error('Lead attribution unavailable');
  const { data: dest } = await db
    .from('meta_destinations')
    .select('account_id,dataset,test_code')
    .match({ account_id, enabled: true })
    .maybeSingle()
    .throwOnError();
  if (!dest) throw Error('Configure Meta Conversions API in Integrations');
  const payload = buildConversion(config, source, dest);
  const id = payload.data[0].event_id;
  await db
    .from('meta_deliveries')
    .upsert(
      {
        account_id,
        id,
        payload,
        dataset: dest.dataset,
        event_name: config.event_name,
      },
      { onConflict: 'id', ignoreDuplicates: true }
    )
    .throwOnError();
  return [config.mode, config.event_name, 'delivery', id].join(' ');
}

export async function deliverConversions(accountId?: string) {
  const db = supabaseAdmin();
  const now = new Date().toISOString();
  const query = db
    .from('meta_deliveries')
    .select('*')
    .lte('due', now)
    .order('due')
    .limit(10);
  if (accountId) query.eq('account_id', accountId);
  const { data: rows } = await query.throwOnError();
  await Promise.all(
    rows.map(async (row) => {
      const attempts = row.attempts + 1;
      const key = { id: row.id, account_id: row.account_id };
      const { data: claimed } = await db
        .from('meta_deliveries')
        .update({ attempts, due: new Date(Date.now() + 120000).toISOString() })
        .match({ ...key, attempts: row.attempts })
        .lte('due', now)
        .select('id')
        .maybeSingle()
        .throwOnError();
      if (!claimed) return;
      const { data: dest } = await db
        .from('meta_destinations')
        .select('token')
        .match({
          account_id: row.account_id,
          dataset: row.dataset,
          enabled: true,
        })
        .maybeSingle()
        .throwOnError();
      let state = 'failed',
        detail = 'Destination changed or disabled';
      let transient = false;
      if (dest) {
        if (
          Date.now() - row.payload.data[0].event_time * 1000 > 604800000 ||
          Date.now() - Date.parse(row.created_at) > 86400000
        )
          detail = 'Delivery window expired';
        else
          try {
            const version = process.env.META_LEADS_VERSION || 'v25.0';
            const response = await fetch(
              'https://graph.facebook.com/' +
                version +
                '/' +
                row.dataset +
                '/events',
              {
                method: 'POST',
                redirect: 'error',
                signal: AbortSignal.timeout(10000),
                headers: {
                  Authorization: 'Bearer ' + decrypt(dest.token),
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify(row.payload),
              }
            );
            const result = await response.json().catch(() => null);
            if (response.ok && result?.events_received === 1) {
              state = 'accepted';
              detail = 'Accepted by Meta';
            } else {
              detail =
                'Meta HTTP ' +
                response.status +
                (typeof result?.error?.code === 'number'
                  ? ' · code ' + result.error.code
                  : '');
              transient =
                response.status === 429 ||
                response.status >= 500 ||
                result?.error?.is_transient === true;
            }
          } catch {
            detail = 'Connection or credential error';
            transient = true;
          }
      }
      const due =
        transient && attempts < 5
          ? new Date(Date.now() + 60000 * 2 ** attempts).toISOString()
          : null;
      await db
        .from('meta_deliveries')
        .update({ state: due ? 'retrying' : state, detail, due })
        .match({ ...key, attempts })
        .throwOnError();
    })
  );
}
