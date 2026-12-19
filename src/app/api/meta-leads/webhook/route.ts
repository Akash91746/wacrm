import { createHmac } from 'node:crypto';
import { after } from 'next/server';
import { verifyTokenMatches } from '@/lib/whatsapp/webhook-signature';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import {
  secret,
  verifyToken,
  processLead,
  type Receipt,
} from '@/lib/meta-leads';

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  if (
    !verifyToken ||
    query.get('hub.mode') !== 'subscribe' ||
    !verifyTokenMatches(verifyToken, query.get('hub.verify_token') || '')
  )
    return new Response(null, { status: 403 });
  return new Response(query.get('hub.challenge'));
}
export async function POST(request: Request) {
  if (!secret) return new Response(null, { status: 503 });
  const raw = await request.text();
  const signature =
    'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
  if (
    !verifyTokenMatches(
      signature,
      request.headers.get('x-hub-signature-256') || ''
    )
  )
    return new Response(null, { status: 403 });
  // Meta may encode large identifiers as unquoted JSON numbers.
  const payload = JSON.parse(
    raw,
    (key, value, context?: { source?: string }) => {
      if (typeof value === 'number' && (key === 'id' || key.endsWith('_id')))
        return context?.source ?? String(value);
      return value;
    }
  );
  const db = supabaseAdmin();
  const jobs: Receipt[] = [];
  if (payload.object === 'page')
    for (const entry of payload.entry) {
      for (const change of entry.changes) {
        if (change.field !== 'leadgen') continue;
        const { page_id, form_id, leadgen_id } = change.value;
        if (
          String(entry.id) !== String(page_id) ||
          ![page_id, form_id, leadgen_id].every((id) =>
            /^\d+$/.test(String(id))
          )
        )
          continue;
        const { data } = await db
          .from('meta_forms')
          .select('account_id,page_id,form_id')
          .match({ page_id, form_id, enabled: true })
          .maybeSingle()
          .throwOnError();
        if (!data) continue;
        const receipt = { ...data, lead_id: String(leadgen_id), attempts: 0 };
        const { error } = await db.from('meta_leads').insert(receipt);
        if (error?.code === '23505') continue;
        if (error) throw error;
        jobs.push(receipt);
      }
    }
  after(async () => {
    for (const job of jobs) await processLead(job);
  });
  return new Response('OK');
}
