import { describe, expect, it } from 'vitest'
import { resolveTemplateMappings, mappingIssues } from './template-mapping'
import { buildSendComponents } from '@/lib/whatsapp/template-send-builder'
import type { MessageTemplate } from '@/types'

const template = {
  body_text: 'Hello {{name}}, requirement {{requirement}}',
  header_type: 'text',
  header_content: '{{1}}',
  buttons: [{ type: 'URL', text: 'Open', url: 'https://example.com/{{1}}' }],
} as MessageTemplate

describe('automation template mappings', () => {
  it('maps named parameters, header and button in Meta component order', async () => {
    const params = await resolveTemplateMappings(template, {
      'body:name': { source: 'contact:name' },
      'body:requirement': { source: 'form', value: 'requirement', fallback: 'Unknown' },
      header: { source: 'static', value: 'New lead' },
      'button:0': { source: 'variable', value: 'id' },
    }, async field => field.source === 'contact:name' ? 'Alice' : field.source === 'variable' ? 0 : undefined)
    expect(buildSendComponents(template, params)).toEqual([
      { type: 'header', parameters: [{ type: 'text', text: 'New lead' }] },
      { type: 'body', parameters: [
        { type: 'text', parameter_name: 'name', text: 'Alice' },
        { type: 'text', parameter_name: 'requirement', text: 'Unknown' },
      ] },
      { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: '0' }] },
    ])
  })

  it('rejects absent mappings and values instead of using approval samples', async () => {
    expect(mappingIssues(template, {})).toHaveLength(4)
    await expect(resolveTemplateMappings(template, {
      'body:name': { source: 'contact:name' },
    }, async () => undefined)).rejects.toThrow('Missing template value')
    await expect(resolveTemplateMappings(template, {}, async () => undefined)).rejects.toThrow('Missing template mapping')
  })
})
