import { replyEvaluator } from './reply-condition';
import { expect, it, vi } from 'vitest';
import { supabaseAdmin } from './admin-client';
import { drainDealJobs } from './engine';
import { deliverConversions } from './conversions';
import { encrypt } from '@/lib/whatsapp/encryption';
it.runIf(process.env.TEST_LOCAL_CONVERSIONS === '1')(
  'runs isolated pipeline and retry through local Postgres',
  async () => {
    expect(process.env.NEXT_PUBLIC_SUPABASE_URL).toBe('http://127.0.0.1:54321');
    const original = global.fetch;
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (String(url).startsWith('http://127.0.0.1:54321/'))
        return original(url, init);
      if (!String(url).endsWith('/777/events'))
        throw Error('unexpected endpoint');
      requests.push(String(init.body));
      return requests.length === 1
        ? Response.json({}, { status: 503 })
        : Response.json({ events_received: 1 });
    });
    const db = supabaseAdmin();
    const {
      data: { user },
    } = await db.auth.admin.createUser({
      email: crypto.randomUUID() + '@example.com',
      email_confirm: true,
    });
    const user_id = user!.id;
    const { data: account } = await db
      .from('accounts')
      .select('id')
      .eq('owner_user_id', user_id)
      .single()
      .throwOnError();
    const account_id = account.id;
    try {
      const pipeline_id = crypto.randomUUID(),
        contact_id = crypto.randomUUID(),
        automation_id = crypto.randomUUID();
      const stage_id = crypto.randomUUID(),
        next = crypto.randomUUID();
      await db
        .from('pipelines')
        .insert({ account_id, user_id, id: pipeline_id, name: 'test' })
        .throwOnError();
      await db
        .from('pipeline_stages')
        .insert(
          [stage_id, next].map((id, position) => ({
            pipeline_id,
            id,
            position,
            name: 'Stage ' + position,
          }))
        )
        .throwOnError();
      await db
        .from('contacts')
        .insert({ account_id, user_id, id: contact_id, phone: '+12025550198' })
        .throwOnError();
      const conversation_id = crypto.randomUUID();
      await db
        .from('conversations')
        .insert({ id: conversation_id, account_id, user_id, contact_id })
        .throwOnError();
      const message = async (
        sender_type: string,
        second: number,
        status = 'delivered',
        reply_to_message_id: string | null = null,
        content_text = ' Pricing '
      ) => {
        const { data } = await db
          .from('messages')
          .insert({
            conversation_id,
            sender_type,
            status,
            content_text,
            reply_to_message_id,
            message_id: 'm' + second,
            created_at: new Date(1700000000000 + second * 1000).toISOString(),
          })
          .select('id')
          .single()
          .throwOnError();
        return data.id;
      };
      const check = () => replyEvaluator(account_id, contact_id, {});
      const unanswered = {
        subject: 'reply',
        scope: 'after_send',
        operator: 'missing',
      } as const;
      await message('customer', 1);
      expect(await check()(unanswered)).toBe(false);
      const originalSend = await message('bot', 2);
      expect(await check()(unanswered)).toBe(true);
      await message('customer', 3);
      await message('agent', 4, 'failed');
      expect(await check()(unanswered)).toBe(false);
      expect(
        await replyEvaluator(
          crypto.randomUUID(),
          contact_id,
          {}
        )({
          subject: 'reply',
          scope: 'latest',
          operator: 'exists',
        })
      ).toBe(false);
      const workflow = (ids: string[], account = account_id) =>
        replyEvaluator(account, contact_id, { workflow_sent_ids: ids });
      const replied = {
        subject: 'reply',
        scope: 'workflow',
        operator: 'exists',
      } as const;
      const silent = { ...replied, operator: 'missing' } as const;
      const other = await message('bot', 5);
      await message('bot', 6);
      await message('bot', 7, 'failed');
      expect(await workflow([])(silent)).toBe(false);
      expect(await workflow(['m7'])(silent)).toBe(false);
      expect(await workflow(['m2'], crypto.randomUUID())(replied)).toBe(false);
      expect(await workflow(['m2', 'm6'])(replied)).toBe(true);
      expect(await workflow(['m6'])(silent)).toBe(true);
      await message('customer', 8, 'delivered', other, 'Unrelated');
      expect(await workflow(['m6'])(silent)).toBe(true);
      expect(
        await workflow(['m2', 'm6'])({
          ...replied,
          operator: 'equals',
          value: 'Pricing',
        })
      ).toBe(true);
      await message('customer', 9, 'delivered', originalSend, 'Interested');
      expect(
        await workflow(['m2', 'm6'])({
          ...replied,
          operator: 'equals',
          value: 'Interested',
        })
      ).toBe(true);
      expect(await workflow(['m6'])(silent)).toBe(true);
      await message('customer', 10);
      await db
        .from('meta_leads')
        .insert({
          account_id,
          contact_id,
          lead_id: '9007199254740993',
          form_id: '1',
          page_id: '2',
          submission: {},
          retry_at: null,
        })
        .throwOnError();
      await db
        .from('meta_destinations')
        .insert({
          account_id,
          dataset: '777',
          test_code: 'TEST1',
          token: encrypt('test'),
        })
        .throwOnError();
      await db
        .from('automations')
        .insert({
          account_id,
          user_id,
          id: automation_id,
          name: 'test',
          is_active: true,
          trigger_type: 'deal_stage_changed',
          trigger_config: {
            pipeline_id,
            stage_id: next,
            previous_stage_id: stage_id,
          },
        })
        .throwOnError();
      const parent = crypto.randomUUID();
      await db
        .from('automation_steps')
        .insert({
          id: parent,
          automation_id,
          position: 0,
          step_type: 'condition',
          step_config: {
            subject: 'group',
            match: 'all',
            rules: [
              {
                subject: 'deal',
                pipeline_id,
                status: 'open',
                comparison: 'gt',
                value: 5,
              },
              {
                subject: 'deal',
                current_deals: true,
                pipeline_id,
                stage_id,
                comparison: 'gt',
                value: 5,
                negate: true,
              },
              {
                subject: 'reply',
                scope: 'after_send',
                operator: 'equals',
                value: 'pricing',
              },
            ],
          },
        })
        .throwOnError();
      await db
        .from('automation_steps')
        .insert(
          [0, 1].map((position) => ({
            parent_step_id: parent,
            branch: 'yes',
            automation_id,
            position,
            step_type: 'send_meta_conversion',
            step_config: {
              event_name: 'Purchase',
              money: 'deal',
              mode: 'test',
            },
          }))
        )
        .throwOnError();
      const { data: id } = await db
        .rpc('automation_write_deal', {
          workspace: account_id,
          actor: user_id,
          person: contact_id,
          target: null,
          changes: { pipeline_id, stage_id, title: 'Deal', value: 123 },
          source_lead: '9007199254740993',
          chain: [],
        })
        .throwOnError();
      await db
        .from('deals')
        .update({ stage_id: next })
        .eq('id', id)
        .throwOnError();
      // The high value and original stage belong to separate deals.
      await db
        .from('deals')
        .insert({
          account_id,
          user_id,
          contact_id,
          pipeline_id,
          stage_id,
          title: 'Second',
          value: 1,
        })
        .throwOnError();
      await Promise.all([drainDealJobs(account_id), drainDealJobs(account_id)]);
      await deliverConversions(account_id);
      expect(requests.length).toBe(1);
      await db
        .from('meta_deliveries')
        .update({ due: new Date().toISOString() })
        .eq('account_id', account_id)
        .throwOnError();
      await Promise.all([
        deliverConversions(account_id),
        deliverConversions(account_id),
      ]);
      expect(requests.length).toBe(2);
      expect(requests[0]).toBe(requests[1]);
      expect(JSON.parse(requests[0])).toMatchObject({
        test_event_code: 'TEST1',
        data: [
          {
            custom_data: { value: 123 },
            user_data: { lead_id: '9007199254740993' },
          },
        ],
      });
      expect(
        (
          await db
            .from('meta_deliveries')
            .select('state')
            .eq('account_id', account_id)
            .single()
        ).data?.state
      ).toBe('accepted');
    } finally {
      await db.from('accounts').delete().eq('id', account_id).throwOnError();
      const deleted = await db.auth.admin.deleteUser(user_id);
      expect(deleted.error).toBeNull();
      vi.unstubAllGlobals();
    }
  }
);
