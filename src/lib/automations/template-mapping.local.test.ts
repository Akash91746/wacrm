import { expect, it, vi } from 'vitest'
import { supabaseAdmin } from './admin-client'
import { runAutomationsForTrigger } from './engine'
import { approvedTemplate, mappedTemplateParams, validateMappedTemplates } from './template-mapping-server'
import { encrypt } from '@/lib/whatsapp/encryption'

it.runIf(process.env.TEST_LOCAL_CONVERSIONS === '1')('sends internal notifications through an isolated local account with mocked Meta', async () => {
  expect(process.env.NEXT_PUBLIC_SUPABASE_URL).toBe('http://127.0.0.1:54321')
  const original = global.fetch
  const requests: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (String(url).startsWith('http://127.0.0.1:54321/')) return original(url, init)
    if (!String(url).endsWith('/987654321/messages')) throw Error('Unexpected external endpoint')
    requests.push(JSON.parse(String(init.body)))
    return Response.json({ messages: [{ id: 'mock-wa-' + requests.length }] })
  })
  const db = supabaseAdmin()
  const users: string[] = []
  const accounts: string[] = []
  async function workspace() {
    const { data: { user }, error } = await db.auth.admin.createUser({
      email: crypto.randomUUID() + '@example.com', email_confirm: true,
    })
    if (error || !user) throw error ?? Error('No user')
    users.push(user.id)
    const { data } = await db.from('accounts').select('id').eq('owner_user_id', user.id).single().throwOnError()
    accounts.push(data.id)
    return { account_id: data.id as string, user_id: user.id }
  }
  try {
    const owner = await workspace(), other = await workspace()
    const contactId = crypto.randomUUID(), otherContactId = crypto.randomUUID()
    await db.from('contacts').insert([
      { ...owner, id: contactId, phone: '+12025550198', name: 'Original lead' },
      { ...other, id: otherContactId, phone: '+12025550199', name: 'Other tenant' },
    ]).throwOnError()
    await db.from('whatsapp_config').insert({ ...owner, phone_number_id: '987654321', access_token: encrypt('mock-token'), status: 'connected' }).throwOnError()
    await db.from('message_templates').insert({
      ...owner, name: 'test_notification', status: 'APPROVED', language: 'en_US', body_text: 'Lead {{1}} chose {{2}}',
    }).throwOnError()
    const firstLead = crypto.randomUUID()
    await db.from('meta_leads').insert([
      { account_id: owner.account_id, lead_id: firstLead, page_id: 'page', form_id: 'form', contact_id: contactId, submission: { answers: { requirement: 'First answer' } } },
      { account_id: owner.account_id, lead_id: crypto.randomUUID(), page_id: 'page', form_id: 'form', contact_id: contactId, submission: { answers: { requirement: 'Second answer' } } },
      { account_id: other.account_id, lead_id: firstLead, page_id: 'other', form_id: 'form', contact_id: otherContactId, submission: { answers: { requirement: 'Other tenant answer' } } },
    ]).throwOnError()
    const source = { id: 'lead-' + firstLead, lead_id: firstLead, time: 123 }
    const config = {
      template_name: 'test_notification', language: 'en_US',
      mappings: { 'body:1': { source: 'contact:name' }, 'body:2': { source: 'form', value: 'form:requirement' } },
      recipient_mode: 'internal' as const, recipient_phone: '+12025550199',
    }
    const template = await approvedTemplate(db, owner.account_id, config)
    expect(await validateMappedTemplates(db, owner.account_id, [{ step_type: 'send_template', step_config: config }])).toEqual([])
    await expect(approvedTemplate(db, other.account_id, config)).rejects.toThrow('approved')
    await expect(mappedTemplateParams(db, owner.account_id, otherContactId, { source }, template, config)).rejects.toThrow('Contact')
    const pipelineId = crypto.randomUUID(), stageId = crypto.randomUUID()
    await db.from('pipelines').insert({ ...owner, id: pipelineId, name: 'Sales' }).throwOnError()
    await db.from('pipeline_stages').insert({ pipeline_id: pipelineId, id: stageId, name: 'Qualified', position: 0 }).throwOnError()
    await db.from('message_templates').insert({ ...owner, name: 'test_deal', status: 'APPROVED', language: 'en_US', body_text: 'Stage {{1}}' }).throwOnError()
    const automationId = crypto.randomUUID()
    await db.from('automations').insert({ ...owner, id: automationId, name: 'Test', trigger_type: 'meta_lead_submitted', is_active: true }).throwOnError()
    await db.from('automation_steps').insert([
      { automation_id: automationId, step_type: 'send_template', step_config: config, position: 0 },
      { automation_id: automationId, step_type: 'create_deal', step_config: { pipeline_id: pipelineId, stage_id: stageId }, position: 1 },
      { automation_id: automationId, step_type: 'send_template', step_config: { template_name: 'test_deal', language: 'en_US', mappings: { 'body:1': { source: 'deal:stage' } } }, position: 2 },
      { automation_id: automationId, step_type: 'wait', step_config: { amount: 1, unit: 'minutes' }, position: 3 },
    ]).throwOnError()
    await runAutomationsForTrigger({ accountId: owner.account_id, contactId, triggerType: 'meta_lead_submitted', context: { source } })
    const { data: deal } = await db.from('deals').select('title,value,pipeline_id,stage_id').eq('account_id', owner.account_id).eq('contact_id', contactId).single().throwOnError()
    expect(deal).toEqual({ title: 'Original lead', value: 0, pipeline_id: pipelineId, stage_id: stageId })
    expect(requests).toHaveLength(2)
    expect(requests[0]).toMatchObject({ to: '12025550199', template: { name: 'test_notification', components: [
      { type: 'body', parameters: [{ type: 'text', text: 'Original lead' }, { type: 'text', text: 'First answer' }] },
    ] } })
    expect(requests[1]).toMatchObject({ to: '12025550198', template: { name: 'test_deal', components: [{ type: 'body', parameters: [{ type: 'text', text: 'Qualified' }] }] } })
    const { data: recipient } = await db.from('contacts').select('id').eq('account_id', owner.account_id).eq('phone_normalized', '12025550199').single().throwOnError()
    expect(recipient.id).not.toBe(otherContactId)
    const { data: conv } = await db.from('conversations').select('id').eq('account_id', owner.account_id).eq('contact_id', recipient.id).single().throwOnError()
    const { data: message } = await db.from('messages').select('conversation_id,content_text').eq('message_id', 'mock-wa-1').single().throwOnError()
    expect(message).toEqual({ conversation_id: conv.id, content_text: 'Lead Original lead chose First answer' })
    const { data: pending } = await db.from('automation_pending_executions').select('contact_id,context').eq('automation_id', automationId).single().throwOnError()
    expect(pending.contact_id).toBe(contactId)
    expect(pending.context.workflow_sent_ids).toEqual(['mock-wa-2'])
    expect(pending.context.conversation_id).toBeUndefined()
    const { data: leadConversation } = await db.from('conversations').select('id').eq('account_id', owner.account_id).eq('contact_id', contactId).single().throwOnError()
    const { data: leadMessage } = await db.from('messages').select('conversation_id').eq('message_id', 'mock-wa-2').single().throwOnError()
    expect(leadMessage.conversation_id).toBe(leadConversation.id)
    // The optional-title action also handles unnamed contacts and existing custom titles.
    const unnamedId = crypto.randomUUID(), dealAutomationId = crypto.randomUUID()
    await db.from('contacts').insert({ ...owner, id: unnamedId, phone: '+12025550197' }).throwOnError()
    await db.from('automations').insert({ ...owner, id: dealAutomationId, name: 'Optional deal details', trigger_type: 'new_contact_created', is_active: true }).throwOnError()
    await db.from('automation_steps').insert([
      { automation_id: dealAutomationId, step_type: 'create_deal', step_config: { pipeline_id: pipelineId, stage_id: stageId, title: '  ' }, position: 0 },
      { automation_id: dealAutomationId, step_type: 'create_deal', step_config: { pipeline_id: pipelineId, stage_id: stageId, title: 'Consultation', value: 250 }, position: 1 },
    ]).throwOnError()
    await runAutomationsForTrigger({ accountId: owner.account_id, contactId: unnamedId, triggerType: 'new_contact_created', context: {} })
    const { data: unnamedDeals } = await db.from('deals').select('title,value').eq('account_id', owner.account_id).eq('contact_id', unnamedId).order('title').throwOnError()
    expect(unnamedDeals).toHaveLength(2)
    expect(unnamedDeals).toEqual(expect.arrayContaining([{ title: '+12025550197', value: 0 }, { title: 'Consultation', value: 250 }]))
    expect(requests).toHaveLength(2)

  } finally {
    for (const id of accounts) await db.from('accounts').delete().eq('id', id).throwOnError()
    for (const id of users) await db.auth.admin.deleteUser(id)
    vi.unstubAllGlobals()
  }
}, 20000)
