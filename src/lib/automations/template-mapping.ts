import type { MessageTemplate } from '@/types'
import { extractTemplateVariables } from '@/lib/whatsapp/template-validators'
import type { SendTimeParams } from '@/lib/whatsapp/template-send-builder'

export interface TemplateMapping {
  source: string
  value?: string
  fallback?: string
}

export type TemplateMappings = Record<string, TemplateMapping>

export const contactFields = ['name', 'phone', 'email', 'company'] as const
export const dealFields = ['title', 'value', 'currency', 'status', 'pipeline', 'stage'] as const

export function templateParameters(template: MessageTemplate) {
  const fields = extractTemplateVariables(template.body_text).map(key => ({
    key: 'body:' + key, label: '{{' + key + '}}',
  }))
  if (template.header_type === 'text') {
    for (const key of extractTemplateVariables(template.header_content ?? '')) {
      fields.push({ key: 'header', label: 'Header {{' + key + '}}' })
    }
  } else if (template.header_type && !template.header_media_url) {
    fields.push({ key: 'media', label: 'Header media URL' })
  }
  template.buttons?.forEach((button, index) => {
    if (button.type === 'URL' && extractTemplateVariables(button.url).length) {
      fields.push({ key: 'button:' + index, label: button.text + ' (URL)' })
    }
    if (button.type === 'COPY_CODE') {
      fields.push({ key: 'button:' + index, label: button.text || 'Copy code' })
    }
  })
  return fields
}

export function validMapping(mapping: unknown): mapping is TemplateMapping {
  if (!mapping || typeof mapping !== 'object') return false
  const { source, value, fallback } = mapping as TemplateMapping
  if (typeof source !== 'string' || (fallback !== undefined && typeof fallback !== 'string')) return false
  if (source === 'static' || source === 'form' || source === 'variable') return typeof value === 'string' && !!value.trim()
  if (source.startsWith('custom:')) return /^custom:[0-9a-f-]{36}$/i.test(source)
  return contactFields.some(field => source === 'contact:' + field) ||
    dealFields.some(field => source === 'deal:' + field) || source === 'message'
}

export function mappingIssues(template: MessageTemplate, mappings: TemplateMappings): string[] {
  return templateParameters(template)
    .filter(field => !validMapping(mappings?.[field.key]))
    .map(field => field.label)
}

export async function resolveTemplateMappings(
  template: MessageTemplate,
  mappings: TemplateMappings,
  read: (mapping: TemplateMapping) => Promise<unknown>,
): Promise<SendTimeParams> {
  const params: SendTimeParams = { body: [], buttonParams: {} }
  for (const field of templateParameters(template)) {
    const mapping = mappings?.[field.key]
    if (!validMapping(mapping)) throw new Error('Missing template mapping for ' + field.label)
    const raw = mapping.source === 'static' ? mapping.value : await read(mapping)
    const value = (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean')
      ? String(raw).trim() || mapping.fallback?.trim() : mapping.fallback?.trim()
    if (!value) throw new Error('Missing template value for ' + field.label)
    if (field.key.startsWith('body:')) params.body!.push(value)
    else if (field.key === 'header') params.headerText = value
    else if (field.key === 'media') {
      let url: URL
      try { url = new URL(value) } catch { throw new Error('Invalid header media URL') }
      if (url.protocol !== 'https:') throw new Error('Invalid header media URL')
      params.headerMediaUrl = value
    } else params.buttonParams![Number(field.key.slice(7))] = value
  }
  return params
}
