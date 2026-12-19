import { MAX_RULES, windowChecks, readableContactFields, replyOperators, replyScopes, replyTypes, needsReplyValue } from './condition-options'
import type { AutomationTriggerType } from '@/types'
import { validateInteractivePayload } from '@/lib/whatsapp/interactive'
import { getT } from '@/lib/i18n/translate'
import { isValidTimeZone, validWaitWindow } from './time-of-day'

const t = getT('Validation.automations')

// ------------------------------------------------------------
// Pre-flight config validation for automations about to be activated.
//
// Activating a broken automation (e.g. an add_tag step with tag_id="")
// used to succeed silently — every trigger then produced a failed log
// row with a cryptic "add_tag needs contact + tag_id" message, and
// users often didn't notice until reviewing logs. This module lets
// the API refuse activation with a useful 400 response instead.
//
// The rules here mirror the runtime checks in engine.ts's runStep;
// they're the same invariants, enforced one step earlier so failures
// surface at save time.
// ------------------------------------------------------------

export interface ValidationIssue {
  /** Dot-path for the UI to highlight; stable enough to build a table. */
  path: string
  message: string
}

interface StepLike {
  step_type: string
  step_config: Record<string, unknown>
  branches?: { yes?: StepLike[]; no?: StepLike[] }
}

export function validateStepsForActivation(steps: StepLike[]): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  if (!Array.isArray(steps) || steps.length === 0) {
    issues.push({
      path: 'steps',
      message: t('needsStep'),
    })
    return issues
  }
  walk(steps, '', issues)
  return issues
}

function walk(steps: StepLike[], prefix: string, issues: ValidationIssue[]): void {
  steps.forEach((s, i) => {
    const path = `${prefix}steps[${i}]`
    validateOne(s, path, issues)
    if (s.step_type === 'condition' && s.branches) {
      if (s.branches.yes) walk(s.branches.yes, `${path}.yes.`, issues)
      if (s.branches.no) walk(s.branches.no, `${path}.no.`, issues)
    }
  })
}

function validateOne(step: StepLike, path: string, issues: ValidationIssue[]): void {
  const c = step.step_config ?? {}
  switch (step.step_type) {
    case 'send_message':
      if (!nonEmpty(c.text)) {
        issues.push({ path: `${path}.text`, message: t('messageTextRequired') })
      }
      break
    case 'send_buttons':
    case 'send_list': {
      // The whole step_config IS the interactive payload; validate it
      // against Meta's limits (same check the engine runs before send).
      const result = validateInteractivePayload(c)
      if (!result.ok) {
        issues.push({ path: `${path}.interactive`, message: result.error })
      }
      break
    }
    case 'send_template':
      if (!nonEmpty(c.template_name)) {
        issues.push({ path: `${path}.template_name`, message: t('templateNameRequired') })
      }
      break
    case 'add_tag':
    case 'remove_tag':
      if (!nonEmpty(c.tag_id)) {
        issues.push({ path: `${path}.tag_id`, message: t('tagRequired') })
      }
      break
    case 'assign_conversation':
      if (c.mode === 'specific' && !nonEmpty(c.agent_id)) {
        issues.push({
          path: `${path}.agent_id`,
          message: t('agentRequired'),
        })
      }
      break
    case 'update_contact_field':
      if (!nonEmpty(c.field)) {
        issues.push({ path: `${path}.field`, message: t('fieldNameRequired') })
      }
      if (c.value === undefined || c.value === null || c.value === '') {
        issues.push({ path: `${path}.value`, message: t('fieldValueRequired') })
      }
      break
    case 'send_meta_conversion':
      if (!nonEmpty(c.event_name) || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(String(c.event_name)) ||
          !['test', 'live'].includes(String(c.mode)) || !['none', 'deal', 'fixed'].includes(String(c.money))) {
        issues.push({ path, message: 'Choose a valid Meta event, delivery mode and value source.' })
      }
      if (c.event_name === 'Purchase' && c.money === 'none') {
        issues.push({ path, message: 'Purchase requires an amount and currency.' })
      }
      if (c.money === 'fixed' && (typeof c.amount !== 'number' || !Number.isFinite(c.amount) ||
          c.amount < 0 || c.amount > 9999999999.99 || !/^[A-Z]{3}$/.test(String(c.currency)))) {
        issues.push({ path, message: 'Enter a non-negative amount and three-letter currency.' })
      }
      break
    case 'update_deal':
      if (!nonEmpty(c.pipeline_id) || (!c.stage_id && !c.status && typeof c.value !== 'number') ||
          (c.status && !['open', 'won', 'lost'].includes(String(c.status))) ||
          (typeof c.value === 'number' && (c.value < 0 || !Number.isFinite(c.value)))) {
        issues.push({ path, message: 'Select a pipeline and change the stage, status or amount.' })
      }
      break
    case 'create_deal':
      if (!nonEmpty(c.pipeline_id)) {
        issues.push({ path: `${path}.pipeline_id`, message: t('pipelineRequired') })
      }
      if (!nonEmpty(c.stage_id)) {
        issues.push({ path: `${path}.stage_id`, message: t('stageRequired') })
      }
      if (c.title !== undefined && c.title !== null && typeof c.title !== 'string') {
        issues.push({ path: `${path}.title`, message: t('dealTitleInvalid') })
      }
      if (c.value !== undefined && c.value !== null &&
          (typeof c.value !== 'number' || !Number.isFinite(c.value) || c.value < 0)) {
        issues.push({ path: `${path}.value`, message: t('dealValueInvalid') })
      }
      break
    case 'wait':
      if (c.window !== undefined && !validWaitWindow(c.window)) {
        issues.push({ path: `${path}.window`, message: t('waitWindowInvalid') })
      }
      if (typeof c.amount !== 'number' || !Number.isFinite(c.amount) || c.amount <= 0) {
        issues.push({ path: `${path}.amount`, message: t('waitAmountInvalid') })
      }
      if (!['minutes', 'hours', 'days'].includes(String(c.unit))) {
        issues.push({
          path: `${path}.unit`,
          message: t('waitUnitInvalid'),
        })
      }
      break
    case 'condition':
      if (c.subject === 'group') {
        if ((c.match !== 'all' && c.match !== 'any') || !Array.isArray(c.rules) ||
            !c.rules.length || c.rules.length > MAX_RULES) {
          issues.push({ path, message: 'Invalid condition group.' })
          break
        }
        c.rules.forEach((rule, index) => {
          const rulePath = `${path}.rules[${index}]`
          if (!rule || typeof rule !== 'object' || Array.isArray(rule) || rule.subject === 'group') {
            issues.push({ path: rulePath, message: 'Expected a single condition.' })
          } else {
            validateOne({ step_type: 'condition', step_config: rule }, rulePath, issues)
          }
        })
        break
      }
      if (c.subject === 'whatsapp_window') {
        if (!windowChecks.some(check => check === c.operand)) {
          issues.push({ path: `${path}.operand`, message: t('conditionOperandRequired') })
        } else if (c.operand === 'windowExpiring' &&
            (typeof c.value !== 'number' || !Number.isInteger(c.value) || c.value < 1 || c.value > 24)) {
          issues.push({ path: `${path}.value`, message: t('windowHoursInvalid') })
        }
        break
      }
      if (c.subject === 'reply') {
        if (!replyScopes.some(scope => scope === c.scope) || !replyOperators.some(op => op === c.operator)) {
          issues.push({ path, message: 'Select a reply source and comparison.' })
        } else if (needsReplyValue(c.operator) && (!nonEmpty(c.value) ||
            (c.operator === 'type' && !replyTypes.some(type => type === c.value)))) {
          issues.push({ path: `${path}.value`, message: t('conditionValueRequired') })
        }
        break
      }
      if (c.subject === 'deal' && (
          (c.status && !['open', 'won', 'lost'].some(status => status === c.status)) ||
          (c.stage_id && !nonEmpty(c.pipeline_id)) ||
          ['pipeline_id','stage_id','status','comparison'].some(k => c[k] !== undefined && typeof c[k] !== 'string') ||
          ['current_deals','negate'].some(k => c[k] !== undefined && typeof c[k] !== 'boolean'))) {
        issues.push({ path, message: 'Check the pipeline, stage and status.' })
      }
      if (c.subject === 'contact_field' && nonEmpty(c.operand) && !readableContactFields.some(field => field === c.operand)) {
        issues.push({ path: `${path}.operand`, message: t('conditionOperandRequired') })
      }
      if (!['deal','tag_presence','message_content','contact_field','time_of_day'].some(subject => subject === c.subject)) {
        issues.push({ path: `${path}.subject`, message: t('conditionSubjectRequired') })
      }
      if (c.subject === 'deal' && c.comparison &&
          (!['gt','lt'].includes(String(c.comparison)) || typeof c.value !== 'number' || !Number.isFinite(c.value))) {
        issues.push({ path, message: 'Enter a deal value to compare.' })
      }
      if (c.subject !== 'deal' && c.subject !== 'message_content' && !nonEmpty(c.operand)) {
        issues.push({ path: `${path}.operand`, message: t('conditionOperandRequired') })
      }
      if (
        (c.subject === 'message_content' || c.subject === 'contact_field') &&
        !nonEmpty(c.value)
      ) {
        issues.push({ path: `${path}.value`, message: t('conditionValueRequired') })
      }
      if (c.subject === 'time_of_day' && c.timezone !== undefined && !isValidTimeZone(c.timezone)) {
        issues.push({ path: `${path}.timezone`, message: t('conditionTimezoneInvalid') })
      }
      break
    case 'send_webhook':
      if (!nonEmpty(c.url)) {
        issues.push({ path: `${path}.url`, message: t('webhookUrlRequired') })
        break
      }
      try {
        const u = new URL(String(c.url))
        if (u.protocol !== 'http:' && u.protocol !== 'https:') {
          issues.push({
            path: `${path}.url`,
            message: t('webhookUrlScheme'),
          })
        }
      } catch {
        issues.push({ path: `${path}.url`, message: t('webhookUrlInvalid') })
      }
      break
    case 'close_conversation':
      // No config required.
      break
    default:
      issues.push({ path, message: t('unknownStepType', { type: step.step_type }) })
  }
}

export function validateTriggerForActivation(
  triggerType: AutomationTriggerType | string,
  triggerConfig: unknown,
): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const cfg = (triggerConfig ?? {}) as Record<string, unknown>

  if (triggerType === 'keyword_match') {
    const k = cfg.keywords
    if (!Array.isArray(k) || k.length === 0) {
      issues.push({ path: 'trigger.keywords', message: t('keywordRequired') })
    } else if (k.some((v) => typeof v !== 'string' || v.trim() === '')) {
      issues.push({ path: 'trigger.keywords', message: t('keywordsEmpty') })
    }
    // A missing match_type defaults to "contains" at runtime (see
    // automations/engine.ts and flows/engine.ts, which both read
    // `match_type ?? "contains"`), so only an explicit, unrecognised
    // value is invalid here. This keeps activation validation in step
    // with the engine and with the builder's "Contains" default — an
    // automation that shows the default in the UI must not be rejected.
    if (
      cfg.match_type != null &&
      cfg.match_type !== 'exact' &&
      cfg.match_type !== 'contains' &&
      cfg.match_type !== 'word'
    ) {
      issues.push({
        path: 'trigger.match_type',
        message: t('matchTypeInvalid'),
      })
    }
  } else if (triggerType === 'time_based') {
    if (!nonEmpty(cfg.schedule)) {
      issues.push({ path: 'trigger.schedule', message: t('scheduleRequired') })
    }
  } else if (triggerType === 'tag_added') {
    if (!nonEmpty(cfg.tag_id)) {
      issues.push({ path: 'trigger.tag_id', message: t('tagRequired') })
    }
  } else if (triggerType === 'interactive_reply') {
    const ids = cfg.reply_ids
    if (!Array.isArray(ids) || ids.length === 0) {
      issues.push({
        path: 'trigger.reply_ids',
        message: t('replyIdRequired'),
      })
    } else if (ids.some((v) => typeof v !== 'string' || v.trim() === '')) {
      issues.push({
        path: 'trigger.reply_ids',
        message: t('replyIdsEmpty'),
      })
    }
  }

  return issues
}

function nonEmpty(v: unknown): boolean {
  return typeof v === 'string' && v.trim().length > 0
}
