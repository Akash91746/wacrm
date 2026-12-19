import { replyWindowRemaining } from '@/lib/whatsapp/reply-window';
import type { ConditionStepConfig } from '@/types';
import type { AutomationContext } from './engine';
import { supabaseAdmin } from './admin-client';

type Reply = {
  content_text?: string | null;
  content_type?: string;
  interactive_reply_id?: string | null;
};

export function matchesReply(
  cfg: ConditionStepConfig,
  reply: Reply | null
): boolean {
  if (cfg.operator === 'missing') return !reply;
  if (!reply) return false;
  if (cfg.operator === 'exists') return true;
  const value = String(cfg.value ?? '').trim();
  if (!value) return false;
  if (cfg.operator === 'choice') return reply.interactive_reply_id === value;
  if (cfg.operator === 'type') return reply.content_type === value;
  const text = reply.content_text?.trim().normalize().toLowerCase();
  if (!text) return false;
  const needle = value.normalize().toLowerCase();
  switch (cfg.operator) {
    case 'contains':
      return text.includes(needle);
    case 'equals':
      return text === needle;
    case 'starts_with':
      return text.startsWith(needle);
    case 'excludes':
      return !text.includes(needle);
    default:
      throw Error('Unknown reply comparison');
  }
}

// Cache each source per node so grouped rules evaluate the same response.
export function replyEvaluator(
  accountId: string,
  contactId: string | null | undefined,
  context: AutomationContext
) {
  async function lastMessage(senders: string[]) {
    if (!contactId) throw Error('A contact is required to check replies');
    const { data } = await supabaseAdmin()
      .from('messages')
      .select(
        'content_text,content_type,interactive_reply_id,created_at,conversations!inner(account_id,contact_id)'
      )
      .eq('conversations.account_id', accountId)
      .eq('conversations.contact_id', contactId)
      .in('sender_type', senders)
      .in('status', ['sent', 'delivered', 'read'])
      .not('created_at', 'is', null)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(1)
      .maybeSingle()
      .throwOnError();
    return data;
  }
  async function readWindow() {
    if (!contactId) throw Error('A contact is required to check the WhatsApp window');
    const { data, error } = await supabaseAdmin()
      .from('conversations')
      .select('last_inbound_at')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .order('last_inbound_at', { ascending: false, nullsFirst: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    const lastInbound = data?.last_inbound_at ?? null;
    return {
      neverMessaged: lastInbound === null,
      remaining: replyWindowRemaining(lastInbound, Date.now()),
    };
  }
  async function workflowReply() {
    if (!contactId) throw Error('A contact is required to check replies');
    if (!context.workflow_sent_ids?.length) return null;
    const { data } = await supabaseAdmin()
      .rpc('automation_workflow_reply', {
        workspace: accountId,
        person: contactId,
        sent_ids: context.workflow_sent_ids,
      })
      .maybeSingle()
      .throwOnError();
    return data as (Reply & { has_reply: boolean }) | null;
  }
  let windowState: ReturnType<typeof readWindow> | undefined;
  let workflow: ReturnType<typeof workflowReply> | undefined;
  let inbound: ReturnType<typeof lastMessage> | undefined;
  let outbound: ReturnType<typeof lastMessage> | undefined;
  return async (cfg: ConditionStepConfig) => {
    if (cfg.subject === 'whatsapp_window') {
      const { remaining, neverMessaged } = await (windowState ??= readWindow());
      switch (cfg.operand) {
        case 'windowOpen': return remaining > 0;
        case 'windowClosed': return remaining === 0;
        case 'neverMessaged': return neverMessaged;
        case 'windowExpiring': return remaining > 0 && remaining <= Number(cfg.value) * 3_600_000;
        default: throw Error('Unknown WhatsApp reply window check');
      }
    }
    if (cfg.scope === 'workflow') {
      const result = await (workflow ??= workflowReply());
      // Without a successful send there is no unanswered message either.
      return !!result && matchesReply(cfg, result.has_reply ? result : null);
    }
    if (cfg.scope === 'captured') {
      return matchesReply(
        cfg,
        context.captured_reply
          ? {
              content_text: context.message_text,
              content_type: context.captured_reply,
              interactive_reply_id: context.interactive_reply_id,
            }
          : null
      );
    }
    if (cfg.scope === 'latest')
      return matchesReply(cfg, await (inbound ??= lastMessage(['customer'])));
    if (cfg.scope !== 'after_send') throw Error('Unknown reply scope');
    const sent = await (outbound ??= lastMessage(['agent', 'bot']));
    // Neither "replied" nor "unanswered" applies before the first successful send.
    if (!sent) return false;
    const received = await (inbound ??= lastMessage(['customer']));
    return matchesReply(
      cfg,
      received && Date.parse(received.created_at) > Date.parse(sent.created_at)
        ? received
        : null
    );
  };
}
