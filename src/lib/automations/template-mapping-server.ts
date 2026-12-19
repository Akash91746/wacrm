import type { SupabaseClient } from '@supabase/supabase-js'
import type { AutomationContext } from './engine'
import type { SendTemplateStepConfig, MessageTemplate } from '@/types'
import { resolveTemplateMappings, mappingIssues } from './template-mapping'
import { parseInternationalPhone } from '@/lib/whatsapp/phone-utils'

export async function approvedTemplate(db: SupabaseClient, accountId: string, config: SendTemplateStepConfig) {
  const { data, error } = await db.from('message_templates').select('*')
    .eq('account_id', accountId).eq('name', config.template_name)
    .eq('language', config.language || 'en_US').eq('status', 'APPROVED').maybeSingle()
  if (error || !data) throw new Error('Select an approved WhatsApp template.')
  return data as MessageTemplate
}

export async function mappedTemplateParams(
  db: SupabaseClient, accountId: string, contactId: string,
  context: AutomationContext, template: MessageTemplate, config: SendTemplateStepConfig,
) {
  const { data: contact } = await db.from('contacts').select('id,name,phone,email,company')
    .eq('account_id', accountId).eq('id', contactId).maybeSingle().throwOnError()
  if (!contact) throw new Error('Contact is unavailable.')
  return resolveTemplateMappings(template, config.mappings ?? {}, async mapping => {
    const [kind, key] = mapping.source.split(':')
    if (kind === 'contact') return contact[key as keyof typeof contact]
    if (kind === 'message') return context.message_text
    if (kind === 'variable') return Object.hasOwn(context.vars ?? {}, mapping.value!) ? context.vars?.[mapping.value!] : undefined
    if (kind === 'custom') {
      const { data: field } = await db.from('custom_fields').select('id')
        .eq('account_id', accountId).eq('id', key).maybeSingle().throwOnError()
      if (!field) return undefined
      const { data } = await db.from('contact_custom_values').select('value')
        .eq('contact_id', contactId).eq('custom_field_id', key).maybeSingle().throwOnError()
      return data?.value
    }
    if (kind === 'form' && context.source?.lead_id) {
      const { data } = await db.from('meta_leads').select('submission,form_id')
        .eq('account_id', accountId).eq('contact_id', contactId)
        .eq('lead_id', context.source.lead_id).maybeSingle().throwOnError()
      const answers = data?.submission?.answers
      const separator = mapping.value!.indexOf(':')
      if (separator !== -1 && mapping.value!.slice(0, separator) !== data?.form_id) return undefined
      const field = separator === -1 ? mapping.value! : mapping.value!.slice(separator + 1)
      return answers && Object.hasOwn(answers, field) ? answers[field] : undefined
    }
    if (kind === 'deal' && (context.template_deal_id || context.source?.deal_id)) {
      const { data } = await db.from('deals').select('title,value,currency,status,pipeline_id,stage_id')
        .eq('account_id', accountId).eq('contact_id', contactId)
        .eq('id', context.template_deal_id || context.source?.deal_id).maybeSingle().throwOnError()
      if (!data) return undefined
      if (key === 'pipeline' || key === 'stage') {
        const { data: pipeline } = await db.from('pipelines').select('name')
          .eq('account_id', accountId).eq('id', data.pipeline_id).maybeSingle().throwOnError()
        if (key === 'pipeline' || !pipeline) return pipeline?.name
        const { data: stage } = await db.from('pipeline_stages').select('name')
          .eq('pipeline_id', data.pipeline_id).eq('id', data.stage_id).maybeSingle().throwOnError()
        return stage?.name
      }
      return data[key as keyof typeof data]
    }
    return undefined
  })
}

interface TemplateStep {
  step_type: string
  step_config: Record<string, unknown>
  branches?: { yes?: TemplateStep[]; no?: TemplateStep[] }
}

export async function validateMappedTemplates(db: SupabaseClient, accountId: string, steps: TemplateStep[], prefix = '') {
  const issues: { path: string; message: string }[] = []
  for (const [index, step] of steps.entries()) {
    const path = prefix + 'steps[' + index + ']'
    const config = step.step_config as unknown as SendTemplateStepConfig
    if (step.step_type === 'send_template' && (config.mappings !== undefined || config.recipient_mode === 'internal')) {
      try {
        const template = await approvedTemplate(db, accountId, config)
        const missing = mappingIssues(template, config.mappings ?? {})
        if (missing.length) issues.push({ path, message: 'Map template values: ' + missing.join(', ') })
        if (config.recipient_mode === 'internal' && !parseInternationalPhone(config.recipient_phone)) {
          issues.push({ path, message: 'Enter an international recipient phone number.' })
        }
      } catch {
        issues.push({ path, message: 'Select an approved WhatsApp template.' })
      }
    }
    for (const branch of ['yes', 'no'] as const) {
      if (step.branches?.[branch]) issues.push(...await validateMappedTemplates(db, accountId, step.branches[branch]!, path + '.' + branch + '.'))
    }
  }
  return issues
}
