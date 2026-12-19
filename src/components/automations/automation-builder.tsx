"use client"

import { contactFields as templateContactFields, dealFields as templateDealFields, templateParameters, type TemplateMapping, type TemplateMappings } from "@/lib/automations/template-mapping"

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react"
import { MAX_RULES, contactFields, windowChecks, replyScopes, replyOperators, replyTypes, needsReplyValue } from "@/lib/automations/condition-options"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import {
  ArrowLeft,
  ChevronDown,
  Plus,
  Trash2,
  GripVertical,
  MessageSquare,
  FileText,
  Tag,
  TagIcon,
  UserCheck,
  PencilLine,
  Briefcase,
  Hourglass,
  GitBranch,
  Webhook,
  CircleSlash,
  Zap,
  Loader2,
  ArrowDown,
  ArrowUp,
  MousePointerClick,
  List,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Switch } from "@/components/ui/switch"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type {
  AccountMember,
  AutomationStepType,
  AutomationTriggerType,
  CustomField,
  InteractiveMessagePayload,
  KeywordMatchTriggerConfig,
  MessageTemplate,
  Tag as TagRecord,
} from "@/types"
import {
  InteractiveBuilder,
  blankButtonsPayload,
  blankListPayload,
} from "@/components/interactive/interactive-builder"
import { interactivePayloadPreviewText } from "@/lib/whatsapp/interactive"
import { createClient } from "@/lib/supabase/client"
import {
  childPath,
  insertAt,
  mapAtPath,
  moveAt,
  removeAt,
  type ParentScope,
  type StepPath,
} from "@/lib/automations/builder-tree"
import { cn } from "@/lib/utils"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import type { WaitWindow } from "@/types"
import {
  LEGACY_CONDITION_TIMEZONE,
  browserTimeZone,
  editConditionConfig,
  listTimeZones,
  validWaitWindow,
} from "@/lib/automations/time-of-day"

// ------------------------------------------------------------
// Types (builder-local — mirror the flattened rows we POST)
// ------------------------------------------------------------

export interface BuilderStep {
  /** Client id; the API assigns real UUIDs server-side. */
  cid: string
  id?: string
  step_type: AutomationStepType
  step_config: Record<string, unknown>
  branches?: { yes: BuilderStep[]; no: BuilderStep[] }
}

export interface BuilderInitial {
  id?: string
  name: string
  description: string
  trigger_type: AutomationTriggerType
  trigger_config: Record<string, unknown>
  is_active: boolean
  steps: BuilderStep[]
}

// ------------------------------------------------------------
// Step metadata — one source of truth for icon + label + border color
// ------------------------------------------------------------

interface StepMeta {
  label: string
  icon: typeof Zap
  /** Left-border accent color per spec. */
  border: string
}

type AddableStep = AutomationStepType | "send_notification"

const STEP_META: Record<AddableStep, StepMeta> = {
  send_message: { label: "send_message", icon: MessageSquare, border: "border-l-primary" },
  send_buttons: { label: "send_buttons", icon: MousePointerClick, border: "border-l-primary" },
  send_list: { label: "send_list", icon: List, border: "border-l-primary" },
  send_notification: { label: "send_notification", icon: MessageSquare, border: "border-l-primary" },
  send_template: { label: "send_template", icon: FileText, border: "border-l-primary" },
  add_tag: { label: "add_tag", icon: Tag, border: "border-l-primary" },
  remove_tag: { label: "remove_tag", icon: TagIcon, border: "border-l-primary" },
  assign_conversation: { label: "assign_conversation", icon: UserCheck, border: "border-l-primary" },
  update_contact_field: { label: "update_contact_field", icon: PencilLine, border: "border-l-primary" },
  send_meta_conversion: { label: "send_meta_conversion", icon: Webhook, border: "border-l-primary" },
  update_deal: { label: "update_deal", icon: PencilLine, border: "border-l-primary" },
  create_deal: { label: "create_deal", icon: Briefcase, border: "border-l-primary" },
  wait: { label: "wait", icon: Hourglass, border: "border-l-border" },
  condition: { label: "condition", icon: GitBranch, border: "border-l-amber-500" },
  send_webhook: { label: "send_webhook", icon: Webhook, border: "border-l-primary" },
  close_conversation: { label: "close_conversation", icon: CircleSlash, border: "border-l-primary" },
}

const ADDABLE_STEPS: AddableStep[] = [
  "send_message",
  "send_buttons",
  "send_list",
  "send_template",
  "send_notification",
  "add_tag",
  "remove_tag",
  "assign_conversation",
  "update_contact_field",
  "create_deal",
  "update_deal",
  "send_meta_conversion",
  "wait",
  "condition",
  "send_webhook",
  "close_conversation",
]

const TRIGGER_OPTIONS: { value: AutomationTriggerType }[] = [
  { value: "new_message_received" },
  { value: "first_inbound_message" },
  { value: "keyword_match" },
  { value: "interactive_reply" },
  { value: "meta_lead_submitted" },
  { value: "deal_created" },
  { value: "deal_stage_changed" },
  { value: "deal_won" },
  { value: "deal_lost" },
  { value: "new_contact_created" },
  { value: "conversation_assigned" },
  { value: "tag_added" },
  { value: "time_based" },
]

function cid(): string {
  return (
    "c_" +
    (typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2) + Date.now().toString(36))
  )
}

function newStepId(): string | undefined {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : undefined
}

// The send_buttons / send_list step_config IS an InteractiveMessagePayload,
// but step_config is typed generically as Record<string, unknown>. These two
// helpers hold the single unavoidable structural cast in one place so a
// payload-shape change has one seam to update instead of four scattered
// `as unknown as` sites.
function toStepConfig(p: InteractiveMessagePayload): Record<string, unknown> {
  return p as unknown as Record<string, unknown>
}
function asInteractive(cfg: Record<string, unknown>): InteractiveMessagePayload {
  return cfg as unknown as InteractiveMessagePayload
}

function blankConfig(type: AddableStep): Record<string, unknown> {
  switch (type) {
    case "send_message":
      return { text: "" }
    case "send_buttons":
      return toStepConfig(blankButtonsPayload())
    case "send_list":
      return toStepConfig(blankListPayload())
    case "send_notification":
      return { template_name: "", language: "en_US", recipient_mode: "internal", recipient_phone: "", mappings: {} }
    case "send_template":
      return { template_name: "", language: "en_US", mappings: {} }
    case "add_tag":
    case "remove_tag":
      return { tag_id: "" }
    case "assign_conversation":
      return { mode: "round_robin" }
    case "update_contact_field":
      return { field: "name", value: "" }
    case "send_meta_conversion":
      return { event_name: "QualifiedLead", mode: "test", money: "none" }
    case "update_deal":
      return { pipeline_id: "", stage_id: "" }
    case "create_deal":
      return { pipeline_id: "", stage_id: "" }
    case "wait":
      return { amount: 1, unit: "hours" }
    case "condition":
      return { subject: "tag_presence", operand: "", value: "" }
    case "send_webhook":
      return { url: "", headers: {}, body_template: "" }
    case "close_conversation":
      return {}
    default:
      return {}
  }
}

// ------------------------------------------------------------
// Account resources (tags, members, approved templates, pipelines)
//
// Loaded once at the builder root and shared via context so the
// tag / agent / template pickers below can offer existing resources
// by name instead of asking the user to paste raw UUIDs. Every picker
// falls back to a raw input when its list is empty (fresh account or
// an older deployment), so an automation is always authorable.
// ------------------------------------------------------------

interface AutomationResources {
  tags: TagRecord[]
  members: AccountMember[]
  templates: MessageTemplate[]
  customFields: CustomField[]
  pipelines: PipelineOption[]
  stages: PipelineStageOption[]
  metaForms: {form_id: string; name: string; questions: {key: string; label: string}[]}[]
}

interface PipelineOption {
  id: string
  name: string
}

interface PipelineStageOption {
  id: string
  name: string
  pipeline_id: string
  position: number
}

const ResourcesContext = createContext<AutomationResources>({
  tags: [],
  members: [],
  templates: [],
  customFields: [],
  pipelines: [],
  stages: [],
  metaForms: [],
})

function useResources(): AutomationResources {
  return useContext(ResourcesContext)
}

function ResourcesProvider({ children }: { children: ReactNode }) {
  const [tags, setTags] = useState<TagRecord[]>([])
  const [members, setMembers] = useState<AccountMember[]>([])
  const [templates, setTemplates] = useState<MessageTemplate[]>([])
  const [customFields, setCustomFields] = useState<CustomField[]>([])
  const [pipelines, setPipelines] = useState<PipelineOption[]>([])
  const [stages, setStages] = useState<PipelineStageOption[]>([])
  const [metaForms, setMetaForms] = useState<AutomationResources["metaForms"]>([])

  useEffect(() => {
    let cancelled = false
    const supabase = createClient()

    // Tags, templates and custom fields come straight from the DB — RLS
    // scopes them to the caller's account. Only APPROVED templates can
    // actually be sent (anything else 400s at send time), matching the
    // broadcast picker.
    void (async () => {
      const [tagsRes, templatesRes, customFieldsRes, pipelinesRes, stagesRes] =
        await Promise.all([
          supabase.from("tags").select("*").order("name"),
          supabase
            .from("message_templates")
            .select("*")
            .eq("status", "APPROVED")
            .order("name"),
          supabase.from("custom_fields").select("*").order("field_name"),
          supabase.from("pipelines").select("id, name").order("name"),
          supabase
            .from("pipeline_stages")
            .select("id, name, pipeline_id, position")
            .order("position"),
        ])
      if (cancelled) return
      setTags((tagsRes.data as TagRecord[] | null) ?? [])
      setTemplates((templatesRes.data as MessageTemplate[] | null) ?? [])
      setCustomFields((customFieldsRes.data as CustomField[] | null) ?? [])
      setPipelines((pipelinesRes.data as PipelineOption[] | null) ?? [])
      setStages((stagesRes.data as PipelineStageOption[] | null) ?? [])
    })()

    void fetch("/api/meta-leads?view=forms", { cache: "no-store" })
      .then(response => response.ok ? response.json() : [])
      .then(forms => { if (!cancelled && Array.isArray(forms)) setMetaForms(forms) })
      .catch(() => {})

    // Members go through the API so we inherit its email-visibility
    // rules (agents/viewers don't see emails). Unreachable on older
    // deployments → pickers fall back to a raw agent-id input.
    void (async () => {
      try {
        const res = await fetch("/api/account/members", { cache: "no-store" })
        if (!res.ok) return
        const json = (await res.json()) as { members?: AccountMember[] }
        if (!cancelled) setMembers(json.members ?? [])
      } catch {
        // Members endpoint absent — caller falls back to raw input.
      }
    })()

    return () => {
      cancelled = true
    }
  }, [])

  return (
    <ResourcesContext.Provider
      value={{ tags, members, templates, customFields, pipelines, stages, metaForms }}
    >
      {children}
    </ResourcesContext.Provider>
  )
}

const SELECT_CLASS =
  "w-full rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground focus:border-primary focus:outline-none"

/** Tag dropdown by name + color, storing the tag's id. Falls back to a
 *  raw id input when no tags exist yet. */
function TagSelect({
  value,
  onChange,
  t,
}: {
  value: string
  onChange: (v: string) => void
  t: ReturnType<typeof useTranslations>
}) {
  const { tags } = useResources()
  if (tags.length === 0) {
    return (
      <Input
        placeholder={t("tags.placeholder")}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="bg-muted text-foreground"
      />
    )
  }
  const selected = tags.find((t) => t.id === value)
  return (
    <div className="flex items-center gap-2">
      <span
        className="h-3 w-3 shrink-0 rounded-full border border-border"
        style={{ backgroundColor: selected?.color ?? "transparent" }}
        aria-hidden
      />
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={SELECT_CLASS}
      >
        <option value="">{t("tags.select")}</option>
        {tags.map((tg) => (
          <option key={tg.id} value={tg.id}>
            {tg.name}
          </option>
        ))}
        {/* Preserve a saved tag that's since been deleted so editing an
            existing automation doesn't silently drop it. */}
        {value && !selected && (
          <option value={value}>{t("tags.unknown", { id: value })}</option>
        )}
      </select>
    </div>
  )
}

/** Contact-field dropdown for "Update Contact Field": built-in columns plus
 *  any account custom fields (stored as `custom:<id>`). A saved custom field
 *  that's since been deleted is preserved as a labelled option so editing an
 *  existing automation doesn't silently drop it. */
function ContactFieldSelect({
  value,
  onChange,
  t,
}: {
  value: string
  onChange: (v: string) => void
  t: ReturnType<typeof useTranslations>
}) {
  const { customFields } = useResources()
  const customValue = value.startsWith("custom:") ? value : ""
  const knownCustom =
    customValue && customFields.some((f) => `custom:${f.id}` === customValue)
  return (
    <select
      value={value || "name"}
      onChange={(e) => onChange(e.target.value)}
      className={SELECT_CLASS}
    >
      <option value="name">{t("fields.name")}</option>
      <option value="email">{t("fields.email")}</option>
      <option value="company">{t("fields.company")}</option>
      {customFields.length > 0 && (
        <optgroup label={t("fields.customFields")}>
          {customFields.map((f) => (
            <option key={f.id} value={`custom:${f.id}`}>
              {f.field_name}
            </option>
          ))}
        </optgroup>
      )}
      {customValue && !knownCustom && (
        <option value={customValue}>{t("fields.unknown", { id: customValue })}</option>
      )}
    </select>
  )
}

/** Agent dropdown by name, storing the member's user_id. Falls back to
 *  a raw id input when the member list is unavailable. */
function AgentSelect({
  value,
  onChange,
  t,
}: {
  value: string
  onChange: (v: string) => void
  t: ReturnType<typeof useTranslations>
}) {
  const { members } = useResources()
  if (members.length === 0) {
    return (
      <Input
        placeholder={t("agents.placeholder")}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="bg-muted text-foreground"
      />
    )
  }
  const selected = members.find((m) => m.user_id === value)
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={SELECT_CLASS}
    >
      <option value="">{t("agents.select")}</option>
      {members.map((m) => (
        <option key={m.user_id} value={m.user_id}>
          {m.full_name || m.email || m.user_id}
        </option>
      ))}
      {value && !selected && (
        <option value={value}>{t("agents.unknown", { id: value })}</option>
      )}
    </select>
  )
}

/** Pipeline + stage picker for Create Deal. The automation stores ids because
 *  the engine writes directly to deals, but authors should choose by name. */
function DealPipelineFields({
  pipelineId,
  stageId,
  onChange,
  t,
}: {
  pipelineId: string
  stageId: string
  onChange: (patch: { pipeline_id: string; stage_id: string }) => void
  t: ReturnType<typeof useTranslations>
}) {
  const { pipelines, stages } = useResources()

  if (pipelines.length === 0) {
    return (
      <>
        <FieldBlock label={t("pipelines.pipelineIdLabel")}>
          <Input
            value={pipelineId}
            onChange={(e) =>
              onChange({ pipeline_id: e.target.value, stage_id: stageId })
            }
            className="bg-muted text-foreground"
          />
        </FieldBlock>
        <FieldBlock label={t("pipelines.stageIdLabel")}>
          <Input
            value={stageId}
            onChange={(e) =>
              onChange({ pipeline_id: pipelineId, stage_id: e.target.value })
            }
            className="bg-muted text-foreground"
          />
        </FieldBlock>
      </>
    )
  }

  const selectedPipeline = pipelines.find((p) => p.id === pipelineId)
  const stageOptions = stages.filter((s) => s.pipeline_id === pipelineId)
  const selectedStage = stageOptions.find((s) => s.id === stageId)

  return (
    <>
      <FieldBlock label={t("pipelines.pipelineLabel")}>
        <select
          value={pipelineId}
          onChange={(e) => {
            const nextPipelineId = e.target.value
            const firstStage = stages.find(
              (s) => s.pipeline_id === nextPipelineId
            )
            onChange({
              pipeline_id: nextPipelineId,
              stage_id: firstStage?.id ?? "",
            })
          }}
          className={SELECT_CLASS}
        >
          <option value="">{t("pipelines.selectPipeline")}</option>
          {pipelines.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          {pipelineId && !selectedPipeline && (
            <option value={pipelineId}>{t("pipelines.unknownPipeline", { id: pipelineId })}</option>
          )}
        </select>
      </FieldBlock>
      <FieldBlock label={t("pipelines.stageLabel")}>
        <select
          value={stageId}
          onChange={(e) =>
            onChange({ pipeline_id: pipelineId, stage_id: e.target.value })
          }
          className={SELECT_CLASS}
          disabled={!pipelineId || stageOptions.length === 0}
        >
          <option value="">
            {pipelineId ? t("pipelines.selectStage") : t("pipelines.selectPipelineFirst")}
          </option>
          {stageOptions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
          {stageId && pipelineId && !selectedStage && (
            <option value={stageId}>{t("pipelines.unknownStage", { id: stageId })}</option>
          )}
        </select>
      </FieldBlock>
    </>
  )
}

/** Template dropdown showing approved templates by name + language,
 *  storing both template_name and language. Falls back to manual name +
 *  language inputs when no approved templates are synced yet. */
function SendTemplateFields({
  templateName,
  language,
  config,
  onChange,
  t,
}: {
  config: Record<string, unknown>
  templateName: string
  language: string
  onChange: (patch: Record<string, unknown>) => void
  t: ReturnType<typeof useTranslations>
}) {
  const { templates, customFields, metaForms } = useResources()
  const selected = templates.find(item => item.name === templateName && (item.language ?? "en_US") === language)
  const mappings = (config.mappings ?? {}) as TemplateMappings
  const legacy = (config.variables ?? {}) as Record<string, string>
  const getMapping = (key: string): TemplateMapping => mappings[key] ?? (legacy[key.slice(5)] !== undefined && key.startsWith("body:") ? {source: "static", value: legacy[key.slice(5)]} : {source: ""})
  const updateMapping = (key: string, mapping: TemplateMapping) => {
    const next = Object.fromEntries((selected ? templateParameters(selected) : []).map(field => [field.key, getMapping(field.key)]))
    onChange({ mappings: { ...next, [key]: mapping } })
  }

  if (templates.length === 0) {
    return (
      <>
        <FieldBlock label={t("templates.templateNameLabel")}>
          <Input
            value={templateName}
            onChange={(e) =>
              onChange({ template_name: e.target.value, language })
            }
            className="bg-muted text-foreground"
          />
        </FieldBlock>
        <FieldBlock label={t("templates.languageLabel")}>
          <Input
            value={language}
            onChange={(e) =>
              onChange({ template_name: templateName, language: e.target.value })
            }
            className="bg-muted text-foreground"
          />
        </FieldBlock>
      </>
    )
  }

  // Encode name + language in the option value so two templates that
  // share a name across languages stay distinct.
  const toValue = (name: string, lang: string) => `${name}::${lang}`
  const current = templateName ? toValue(templateName, language) : ""
  const hasMatch = templates.some(
    (t) => toValue(t.name, t.language ?? "en_US") === current,
  )

  return (
    <>
    <FieldBlock label={t("templates.templateLabel")}>
      <select
        value={current}
        onChange={(e) => {
          const [name, lang] = e.target.value.split("::")
          onChange({ template_name: name ?? "", language: lang ?? "", mappings: {}, variables: {} })
        }}
        className={SELECT_CLASS}
      >
        <option value="">{t("templates.select")}</option>
        {templates.map((tmpl) => {
          const lang = tmpl.language ?? "en_US"
          return (
            <option key={tmpl.id} value={toValue(tmpl.name, lang)}>
              {tmpl.name} ({lang})
            </option>
          )
        })}
        {current && !hasMatch && (
          <option value={current}>
            {t("templates.unknown", { name: templateName, lang: language || t("templates.unknownLang") })}
          </option>
        )}
      </select>
    </FieldBlock>
    {selected && <>
      <div className="mb-3 whitespace-pre-wrap break-words rounded-md border bg-muted/50 p-3 text-xs">{selected.body_text}</div>
      {templateParameters(selected).map(field => {
        const mapping = getMapping(field.key)
        return <fieldset key={field.key} className="mb-3 min-w-0 space-y-2 rounded-md border p-2">
          <legend className="px-1 text-xs font-medium">{field.label}</legend>
          <select aria-label={field.label + " " + t("templates.source")} className={SELECT_CLASS} value={mapping.source}
            onChange={e => updateMapping(field.key, { source: e.target.value, fallback: mapping.fallback })}>
            <option value="">{t("templates.source")}</option>
            <option value="static">{t("templates.static")}</option>
            {templateContactFields.map(key => <option key={key} value={"contact:" + key}>{t("templates.contact")} · {t("templates.fields." + key)}</option>)}
            {customFields.map(key => <option key={key.id} value={"custom:" + key.id}>{t("templates.custom")} · {key.field_name}</option>)}
            <option value="form">{t("templates.form")}</option>
            {templateDealFields.map(key => <option key={key} value={"deal:" + key}>{t("templates.deal")} · {t("templates.fields." + key)}</option>)}
            <option value="variable">{t("templates.variable")}</option>
            <option value="message">{t("templates.message")}</option>
          </select>
          {mapping.source === "form" && metaForms.length > 0 && <select aria-label={t("templates.formKey")} className={SELECT_CLASS} value={mapping.value ?? ""}
            onChange={e => updateMapping(field.key, {...mapping, value: e.target.value})}>
            <option value="">{t("templates.formKey")}</option>
            {mapping.value && !metaForms.some(form => form.questions?.some(q => form.form_id + ":" + q.key === mapping.value)) && <option value={mapping.value}>{mapping.value}</option>}
            {metaForms.map(form => <optgroup key={form.form_id} label={form.name}>{form.questions?.map(q => <option key={q.key} value={form.form_id + ":" + q.key}>{q.label || q.key}</option>)}</optgroup>)}
          </select>}
          {(["static", "variable"].includes(mapping.source) || (mapping.source === "form" && metaForms.length === 0)) && <Input
            aria-label={field.label + " " + t("templates.value")}
            placeholder={t("templates." + (mapping.source === "form" ? "formKey" : mapping.source === "variable" ? "variableKey" : "value"))}
            value={mapping.value ?? ""} onChange={e => updateMapping(field.key, {...mapping, value: e.target.value})} />}
          {mapping.source && mapping.source !== "static" && <Input aria-label={field.label + " " + t("templates.fallback")} placeholder={t("templates.fallback")}
            value={mapping.fallback ?? ""} onChange={e => updateMapping(field.key, {...mapping, fallback: e.target.value})} />}
        </fieldset>
      })}
    </>}
    </>
  )
}

// ------------------------------------------------------------
// Main builder component
// ------------------------------------------------------------

export function AutomationBuilder({ initial }: { initial: BuilderInitial }) {
  const router = useRouter()
  const t = useTranslations("Automations.builder")
  const isEditing = !!initial.id
  const [state, setState] = useState<BuilderInitial>(initial)
  const [saving, setSaving] = useState(false)
  const [expandedId, setExpandedId] = useState<string | null>(null)

  function patchTop<K extends keyof BuilderInitial>(key: K, value: BuilderInitial[K]) {
    setState((s) => ({ ...s, [key]: value }))
  }

  // --- Step tree mutations (immutable) ---

  function updateStep(path: StepPath, updater: (s: BuilderStep) => BuilderStep) {
    setState((s) => ({ ...s, steps: mapAtPath(s.steps, path, updater) }))
  }

  function addStepAt(parent: ParentScope, index: number, type: AddableStep) {
    const node: BuilderStep = {
      cid: cid(),
      id: newStepId(),
      step_type: type === "send_notification" ? "send_template" : type,
      step_config: blankConfig(type),
      branches: type === "condition" ? { yes: [], no: [] } : undefined,
    }
    setState((s) => ({ ...s, steps: insertAt(s.steps, parent, index, node) }))
    setExpandedId(node.cid)
  }

  function deleteStepAt(path: StepPath) {
    setState((s) => ({ ...s, steps: removeAt(s.steps, path) }))
  }

  function moveStepAt(path: StepPath, direction: -1 | 1) {
    setState((s) => ({ ...s, steps: moveAt(s.steps, path, direction) }))
  }

  async function save() {
    setSaving(true)
    try {
      const payload = {
        name: state.name || t("untitled"),
        description: state.description || null,
        trigger_type: state.trigger_type,
        trigger_config: state.trigger_config,
        is_active: state.is_active,
        steps: toApiSteps(state.steps),
      }

      const res = isEditing
        ? await fetch(`/api/automations/${initial.id}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload),
          })
        : await fetch(`/api/automations`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload),
          })

      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        // If the server blocked activation with validation issues,
        // surface the first concrete problem so the user can fix it
        // without opening DevTools for the full array.
        const firstIssue: { path?: string; message?: string } | undefined =
          body?.issues?.[0]
        if (firstIssue?.message) {
          toast.error(firstIssue.message, {
            description: firstIssue.path ? t("toasts.issueAt", { path: firstIssue.path }) : undefined,
          })
        } else {
          toast.error(body?.error ?? t("toasts.saveFailed"))
        }
        return
      }
      toast.success(isEditing ? t("toasts.saved") : t("toasts.created"))
      if (!isEditing && body?.automation?.id) {
        router.replace(`/automations/${body.automation.id}/edit`)
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 flex flex-col bg-background">
      {/* Top bar. At sub-sm widths the "Active" label is hidden and the
          switch moves to the right of the save button, so the name input
          gets maximum width. */}
      <header className="flex flex-shrink-0 items-center gap-2 border-b border-border bg-card/80 px-3 py-3 sm:gap-3 sm:px-4">
        <button
          type="button"
          onClick={() => router.push("/automations")}
          className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          aria-label={t("backToAutomations")}
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <input
          value={state.name}
          onChange={(e) => patchTop("name", e.target.value)}
          placeholder={t("untitled")}
          className="min-w-0 flex-1 rounded-md bg-transparent px-2 py-1 text-sm font-semibold text-foreground placeholder:text-muted-foreground focus:bg-muted focus:outline-none sm:text-base"
        />
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="hidden sm:inline">{t("active")}</span>
          <Switch
            checked={state.is_active}
            onCheckedChange={(v) => patchTop("is_active", !!v)}
            aria-label={t("activeAria")}
          />
        </div>
        <Button
          onClick={save}
          disabled={saving}
          className="bg-primary text-primary-foreground hover:bg-primary/90"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {isEditing ? t("save") : t("saveDraft")}
        </Button>
      </header>

      {/* Canvas */}
      <div className="relative flex-1 overflow-y-auto">
        <div className="absolute inset-0 bg-[radial-gradient(circle,var(--border)_1px,transparent_1px)] [background-size:20px_20px] pointer-events-none" />
        <div className="relative mx-auto flex max-w-2xl flex-col items-center gap-0 px-4 py-10">
          <ResourcesProvider>
            <TriggerCard
              type={state.trigger_type}
              config={state.trigger_config}
              onTypeChange={(trigger_type) => setState(prev => ({ ...prev, trigger_type, trigger_config: {} }))}
              onConfigChange={(c) => patchTop("trigger_config", c)}
              t={t}
            />
            <StepList
              steps={state.steps}
              basePath={[]}
              scope={{ kind: "root" }}
              expandedId={expandedId}
              setExpandedId={setExpandedId}
              updateStep={updateStep}
              addStepAt={addStepAt}
              deleteStepAt={deleteStepAt}
              moveStepAt={moveStepAt}
            />
          </ResourcesProvider>
        </div>
      </div>
    </div>
  )
}

// ------------------------------------------------------------
// Trigger card
// ------------------------------------------------------------

function DealFilters({ cfg, set, kind }: {
  cfg: Record<string, unknown>
  set: (patch: Record<string, unknown>) => void
  kind: string
}) {
  const t = useTranslations("Automations.builder")
  const { pipelines, stages } = useResources()
  const options = stages.filter(stage => stage.pipeline_id === cfg.pipeline_id)
  const updating = kind === "update_deal"
  const condition = kind === "condition"
  const [optionsOpen, setOptionsOpen] = useState(() => !!cfg.status || typeof cfg.value === "number")
  const stagePicker = (key: string, label: string) => (
    <FieldBlock label={label}>
      <select className={SELECT_CLASS} aria-label={label} value={String(cfg[key] ?? "")} disabled={!cfg.pipeline_id}
        onChange={e => set({ [key]: e.target.value })}>
        <option value="">{updating ? t("config.moveDeal.keepStage") : "Any stage"}</option>
        {!!cfg[key] && !options.some(stage => stage.id === cfg[key]) && <option disabled value={String(cfg[key])}>{t("pipelines.unknownStage", { id: String(cfg[key]) })}</option>}
        {options.map(stage => <option key={stage.id} value={stage.id}>{stage.name}</option>)}
      </select>
    </FieldBlock>
  )
  const dealFields = (condition || updating) && <>
      <FieldBlock label={t("config.moveDeal.status")}>
        <select className={SELECT_CLASS} aria-label={t("config.moveDeal.status")} value={String(cfg.status ?? "")} onChange={e => set({status:e.target.value})}>
          <option value="">{updating ? t("config.moveDeal.keepStatus") : "Any status"}</option>
          <option value="open">{t("config.moveDeal.open")}</option><option value="won">{t("config.moveDeal.won")}</option><option value="lost">{t("config.moveDeal.lost")}</option>
        </select>
      </FieldBlock>
      {condition && <FieldBlock label="Deal value">
        <select className={SELECT_CLASS} aria-label="Deal value" value={String(cfg.comparison ?? "")} onChange={e => set({comparison:e.target.value})}>
          <option value="">Any amount</option><option value="gt">Greater than</option><option value="lt">Less than</option>
        </select>
      </FieldBlock>}
      {(updating || !!cfg.comparison) && <FieldBlock label={updating ? t("config.moveDeal.value") : "Amount"}>
        <Input aria-label={updating ? t("config.moveDeal.value") : "Amount"}
          placeholder={updating ? t("config.moveDeal.keepValue") : undefined} type="number" min="0" step="0.01" value={String(cfg.value ?? "")}
          onChange={e => set({value:e.target.value === "" ? "" : Number(e.target.value)})}/>
      </FieldBlock>}
  </>
  return <>
    {condition && <FieldBlock label="Match">
      <select className={SELECT_CLASS} aria-label="Match" value={cfg.negate ? "no" : "yes"} onChange={e => set({negate: e.target.value === "no"})}>
        <option value="yes">Has a matching deal</option>
        <option value="no">Has no matching deal</option>
      </select>
    </FieldBlock>}
    <FieldBlock label={t("pipelines.pipelineLabel")}>
      <select className={SELECT_CLASS} aria-label={t("pipelines.pipelineLabel")} value={String(cfg.pipeline_id ?? "")}
        onChange={e => set({pipeline_id:e.target.value, stage_id:"", previous_stage_id:""})}>
        <option value="">{updating ? t("pipelines.selectPipeline") : "Any pipeline"}</option>
        {!!cfg.pipeline_id && !pipelines.some(p => p.id === cfg.pipeline_id) && <option disabled value={String(cfg.pipeline_id)}>{t("pipelines.unknownPipeline", { id: String(cfg.pipeline_id) })}</option>}
        {pipelines.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </FieldBlock>
    {kind === "deal_stage_changed" && stagePicker("previous_stage_id", "From stage")}
    {stagePicker("stage_id", updating ? t("config.moveDeal.moveTo") : kind === "deal_stage_changed" ? "To stage" : "Stage")}
    {updating && <>
      <details className="group/options mb-2 border-t border-border" open={optionsOpen}
        onToggle={event => setOptionsOpen(event.currentTarget.open)}>
        <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
          {t("config.moveDeal.options")}
          <ChevronDown aria-hidden className="size-4 text-muted-foreground group-open/options:rotate-180" />
        </summary>
        {dealFields}
      </details>
      <p className="text-xs text-muted-foreground">{t("config.moveDeal.hint")}</p>
    </>}
    {condition && <>
      {dealFields}
      <p className="text-xs text-muted-foreground">All filters in this rule must match the same deal.</p>
    </>}
  </>
}

function LeadFormPicker({ value, change }: { value: string; change: (id: string) => void }) {
  const [forms, setForms] = useState<{form_id: string; name: string; meta_pages: {name: string}}[]>([])
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    fetch("/api/meta-leads?view=forms")
      .then(response => response.ok ? response.json() : Promise.reject())
      .then(setForms)
      .catch(() => setFailed(true))
  }, [])
  return (
    <label className="block text-xs text-muted-foreground">
      Instant Form
      <select className="mt-1 min-h-10 w-full rounded-md border bg-muted px-2 text-sm text-foreground"
        value={value} onChange={event => change(event.target.value)}>
        <option value="">All enabled forms</option>
        {value && !forms.some(form => form.form_id === value) && <option value={value}>Form {value}</option>}
        {forms.map(form => <option key={form.form_id} value={form.form_id}>{form.meta_pages.name} · {form.name}</option>)}
      </select>
      {failed && <span role="alert">Could not load forms.</span>}
    </label>
  )
}

function TriggerCard({
  type,
  config,
  onTypeChange,
  onConfigChange,
  t,
}: {
  type: AutomationTriggerType
  config: Record<string, unknown>
  onTypeChange: (t: AutomationTriggerType) => void
  onConfigChange: (c: Record<string, unknown>) => void
  t: ReturnType<typeof useTranslations>
}) {
  const [open, setOpen] = useState(false)
  return (
    // Card width: full on mobile, fixed 320px on sm+. The canvas wrapper
    // (max-w-2xl + px-4) keeps this tidy on tablet/desktop.
    <div className="z-10 w-full max-w-[320px] sm:w-80">
      <div className="rounded-lg border border-border border-l-4 border-l-blue-500 bg-card shadow-lg">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex w-full items-center gap-3 px-4 py-3 text-left"
        >
          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-blue-500/10 text-blue-400">
            <Zap className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[11px] uppercase tracking-wide text-blue-300">{t("trigger")}</div>
            <div className="truncate text-sm font-medium text-foreground">
              {t(`triggers.${type}.label`)}
            </div>
          </div>
          <ChevronDown
            className={cn("h-4 w-4 text-muted-foreground transition-transform", open && "rotate-180")}
          />
        </button>
        {open && (
          <div className="space-y-3 border-t border-border px-4 py-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-muted-foreground">
                {t("triggerType")}
              </label>
              <select
                value={type}
                onChange={(e) => onTypeChange(e.target.value as AutomationTriggerType)}
                className="w-full rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground focus:border-primary focus:outline-none"
              >
                {TRIGGER_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {t(`triggers.${o.value}.label`)}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {t(`triggers.${type}.hint`)}
              </p>
            </div>
            {type === "keyword_match" && (
              <KeywordMatchConfig
                config={config as unknown as KeywordMatchTriggerConfig}
                onChange={onConfigChange}
                t={t}
              />
            )}
            {type === "interactive_reply" && (
              <InteractiveReplyConfig config={config} onChange={onConfigChange} t={t} />
            )}
            {type.startsWith("deal_") && (
              <DealFilters cfg={config} set={patch => onConfigChange({...config,...patch})} kind={type} />
            )}
            {type === "meta_lead_submitted" && (
              <LeadFormPicker value={String(config.form_id ?? "")} change={form_id => onConfigChange({ form_id })} />
            )}
            {type === "tag_added" && (
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  {t("config.tagLabel")}
                </label>
                <TagSelect
                  value={(config.tag_id as string) ?? ""}
                  onChange={(v) => onConfigChange({ ...config, tag_id: v })}
                  t={t}
                />
              </div>
            )}
            {type === "time_based" && (
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  {t("schedule")}
                </label>
                <Input
                  placeholder={t("schedulePlaceholder")}
                  value={(config.schedule as string) ?? ""}
                  onChange={(e) =>
                    onConfigChange({ ...config, schedule: e.target.value })
                  }
                  className="bg-muted text-foreground"
                />
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {t("scheduleHint")}
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function KeywordMatchConfig({
  config,
  onChange,
  t,
}: {
  config: KeywordMatchTriggerConfig
  onChange: (c: Record<string, unknown>) => void
  t: ReturnType<typeof useTranslations>
}) {
  const keywords = config?.keywords ?? []
  // Keep a local draft string so the comma and trailing space aren't
  // stripped on every keystroke (which made multi-word, comma-separated
  // entry like "SEO, search engine optimization" impossible to type).
  // We only parse into the keywords array on blur, then re-display the
  // cleaned, rejoined form. Seeded once on mount; this component remounts
  // when the trigger type changes, so the seed stays in sync.
  const [draft, setDraft] = useState(keywords.join(", "))

  // Persist the default the <select> displays. The dropdown falls back to
  // "contains" for display, but leaving it untouched would otherwise omit
  // match_type from the saved config — and activation validation then
  // rejected it (trigger.match_type). Seed once on mount; the component
  // remounts when the trigger type changes, matching the keywords draft.
  useEffect(() => {
    if (config?.match_type == null) {
      onChange({ ...config, match_type: "contains" })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function commit() {
    const parsed = draft
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
    setDraft(parsed.join(", "))
    onChange({ ...config, keywords: parsed })
  }

  return (
    <div className="space-y-2">
      <div>
        <label className="mb-1 block text-xs font-medium text-muted-foreground">
          {t("keywords")}
        </label>
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault()
              commit()
            }
          }}
          placeholder={t("keywordsHint")}
          className="bg-muted text-foreground"
        />
      </div>
      <div>
        <label className="mb-1 block text-xs font-medium text-muted-foreground">
          {t("config.matchType")}
        </label>
        <select
          value={config?.match_type ?? "contains"}
          onChange={(e) =>
            onChange({
              ...config,
              match_type: e.target.value as "exact" | "contains" | "word",
            })
          }
          className="w-full rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground focus:outline-none"
        >
          <option value="contains">{t("config.matchContains")}</option>
          <option value="word">{t("config.matchWord")}</option>
          <option value="exact">{t("config.matchExact")}</option>
        </select>
        {/* Only worth explaining for `word` — "contains" and "exact" read
            for themselves, and this is the one that changes which messages
            fire an automation in a way that isn't obvious. */}
        {config?.match_type === "word" && (
          <p className="mt-1 text-xs text-muted-foreground">
            {t("config.matchWordHint")}
          </p>
        )}
      </div>
    </div>
  )
}

function InteractiveReplyConfig({
  config,
  onChange,
  t,
}: {
  config: Record<string, unknown>
  onChange: (c: Record<string, unknown>) => void
  t: ReturnType<typeof useTranslations>
}) {
  const ids = (config?.reply_ids as string[] | undefined) ?? []
  // Same local-draft-then-commit pattern as KeywordMatchConfig so
  // commas + spaces survive keystrokes.
  const [draft, setDraft] = useState(ids.join(", "))

  function commit() {
    const parsed = draft
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
    setDraft(parsed.join(", "))
    onChange({ ...config, reply_ids: parsed })
  }

  return (
    <div>
      <label className="mb-1 block text-xs font-medium text-muted-foreground">
        {t("replyIds")}
      </label>
      <Input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault()
            commit()
          }
        }}
        placeholder={t("replyIdsHint")}
        className="bg-muted font-mono text-foreground"
      />
      <p className="mt-1 text-[11px] text-muted-foreground">{t("replyIdsHelp")}</p>
    </div>
  )
}

// ------------------------------------------------------------
// Step list + card + connectors
// ------------------------------------------------------------

interface StepListProps {
  steps: BuilderStep[]
  /**
   * Path of the step that owns this list — `[]` for the root canvas,
   * the condition's own path for a branch column. Combined with
   * `scope` by `childPath` to address each child.
   */
  basePath: StepPath
  /** Which bucket this list reads and writes. */
  scope: ParentScope
  expandedId: string | null
  setExpandedId: (id: string | null) => void
  updateStep: (path: StepPath, updater: (s: BuilderStep) => BuilderStep) => void
  addStepAt: (parent: ParentScope, index: number, type: AddableStep) => void
  deleteStepAt: (path: StepPath) => void
  moveStepAt: (path: StepPath, direction: -1 | 1) => void
}

function StepList(props: StepListProps) {
  const { steps, basePath, scope, ...rest } = props

  return (
    <div className="flex w-full flex-col items-center">
      <AddButton onPick={(t) => props.addStepAt(scope, 0, t)} />
      {steps.map((step, idx) => (
        <StepRenderer
          key={step.cid}
          step={step}
          index={idx}
          total={steps.length}
          basePath={basePath}
          scope={scope}
          {...rest}
        />
      ))}
    </div>
  )
}

function StepRenderer({
  step,
  index,
  total,
  scope,
  basePath,
  ...props
}: {
  step: BuilderStep
  index: number
  total: number
  scope: ParentScope
  basePath: StepPath
} & Omit<StepListProps, "steps" | "basePath" | "scope">) {
  const t = useTranslations("Automations.builder")
  const resources = useResources()
  const path = childPath(basePath, scope, index)
  const meta = STEP_META[step.step_type === "send_template" && step.step_config.recipient_mode === "internal" ? "send_notification" : step.step_type]
  const Icon = meta.icon
  const expanded = props.expandedId === step.cid
  const isCondition = step.step_type === "condition"
  const nested = basePath.length > 0
  // Card widths on mobile fill the full canvas column (max-w-2xl px-4
  // still keeps them reasonable). On sm+ fixed widths come back so the
  // flow visual stays recognisable — but only at the top level: a
  // branch column is a fraction of its condition's width, so a 320px
  // card inside one overflowed its own column and dragged the editor's
  // controls out of reach (issue #474). Nested cards fill the column
  // they were given instead.
  //
  // A condition is wider than a plain step because it has to hold two
  // branch columns side by side; 600px (the canvas is max-w-2xl, i.e.
  // 640px of content) leaves each branch ~294px — near enough to the
  // 320px a step gets at the top level for the same editors to fit.
  const width = nested
    ? "w-full"
    : isCondition
      ? "w-full max-w-[600px] sm:w-[600px]"
      : "w-full max-w-[320px] sm:w-80"

  return (
    <>
      <div className={cn("z-10 flex min-w-0 flex-col", width)}>
        <div
          className={cn(
            "rounded-lg border border-border border-l-4 bg-card shadow-lg",
            meta.border,
          )}
        >
          <button
            type="button"
            onClick={() => props.setExpandedId(expanded ? null : step.cid)}
            className="flex w-full items-center gap-3 px-4 py-3 text-left"
          >
            <GripVertical className="h-4 w-4 flex-shrink-0 text-muted-foreground" aria-hidden />
            <div className="flex h-8 w-8 items-center justify-center rounded-md bg-muted text-muted-foreground">
              <Icon className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[11px] uppercase tracking-wide text-muted-foreground">
                {isCondition ? t("kindCondition") : step.step_type === "wait" ? t("kindWait") : t("kindAction")}
              </div>
              <div className="truncate text-sm font-medium text-foreground">{t(`steps.${meta.label}`)}</div>
              <div className="truncate text-[11px] text-muted-foreground">{previewFor(step, t, resources)}</div>
            </div>
            <ChevronDown
              className={cn("h-4 w-4 text-muted-foreground transition-transform", expanded && "rotate-180")}
            />
          </button>
          {expanded && (
            <div className="border-t border-border px-4 py-3">
              <StepEditor
                step={step}
                onChange={(next) => props.updateStep(path, () => next)}
              />
              <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-3">
                <div className="flex gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={index === 0}
                    aria-label={t("moveUp")}
                    onClick={() => props.moveStepAt(path, -1)}
                  >
                    <ArrowUp className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={index === total - 1}
                    aria-label={t("moveDown")}
                    onClick={() => props.moveStepAt(path, 1)}
                  >
                    <ArrowDown className="h-4 w-4" />
                  </Button>
                </div>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => props.deleteStepAt(path)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {t("delete")}
                </Button>
              </div>
            </div>
          )}
        </div>

        {isCondition && (
          <ConditionBranches step={step} path={path} {...props} />
        )}
      </div>

      {/* A condition branches into Yes/No (rendered above by
          ConditionBranches), so it has no linear "continue" path — adding
          the trailing connector here would produce a spurious third output. */}
      {!isCondition && (
        <AddButton onPick={(t) => props.addStepAt(scope, index + 1, t)} />
      )}
    </>
  )
}

function ConditionBranches({
  step,
  path,
  ...props
}: {
  step: BuilderStep
  /** The condition's OWN path. Children hang off it, one marker each. */
  path: StepPath
} & Omit<StepListProps, "steps" | "basePath" | "scope">) {
  const t = useTranslations("Automations.builder")
  const yes = step.branches?.yes ?? []
  const no = step.branches?.no ?? []
  return (
    // Stack Yes/No vertically until THIS CARD is wide enough for two
    // columns. A viewport breakpoint can't tell: a condition nested in
    // a branch is a fraction of the screen, and `sm:grid-cols-2` split
    // it anyway, leaving two columns too narrow to render a step in.
    <div className="@container mt-3 w-full">
      <div className="grid grid-cols-1 gap-3 @sm:grid-cols-2">
        <BranchColumn label={t("branches.yes")} color="text-primary">
          <StepList
            {...props}
            steps={yes}
            basePath={path}
            scope={{ kind: "branch", parentCid: step.cid, branch: "yes" }}
          />
        </BranchColumn>
        <BranchColumn label={t("branches.no")} color="text-rose-400">
          <StepList
            {...props}
            steps={no}
            basePath={path}
            scope={{ kind: "branch", parentCid: step.cid, branch: "no" }}
          />
        </BranchColumn>
      </div>
    </div>
  )
}

function BranchColumn({
  label,
  color,
  children,
}: {
  label: string
  color: string
  children: React.ReactNode
}) {
  return (
    <div className="flex min-w-0 flex-col items-center">
      <div className={cn("mb-2 text-[11px] font-semibold uppercase", color)}>{label}</div>
      {children}
    </div>
  )
}

function AddButton({ onPick }: { onPick: (t: AddableStep) => void }) {
  const t = useTranslations("Automations.builder")
  return (
    <div className="relative flex flex-col items-center">
      <div className="h-4 w-[2px] bg-border" aria-hidden />
      <DropdownMenu>
        <DropdownMenuTrigger
          className="flex h-8 w-8 items-center justify-center rounded-full border-2 border-dashed border-border bg-background text-muted-foreground transition-colors hover:border-primary hover:bg-primary/10 hover:text-primary data-[popup-open]:border-primary data-[popup-open]:bg-primary/20 data-[popup-open]:text-primary"
          aria-label={t("addStep")}
        >
          <Plus className="h-4 w-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="max-h-80 min-w-56 overflow-y-auto border-border bg-popover"
        >
          {ADDABLE_STEPS.map((tp) => {
            const Icon = STEP_META[tp].icon
            return (
              <DropdownMenuItem key={tp} onClick={() => onPick(tp)}>
                <Icon className="h-4 w-4" />
                {t(`steps.${STEP_META[tp].label}`)}
              </DropdownMenuItem>
            )
          })}
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="h-4 w-[2px] bg-border" aria-hidden />
    </div>
  )
}

// ------------------------------------------------------------
// Per-step config editor
// ------------------------------------------------------------

type Rule = Record<string, unknown>
const newReplyRule = () => ({ subject: "reply", scope: "workflow", operator: "exists" })

function TimeZoneField({ timezone, onChange }: { timezone: string; onChange: (zone: string) => void }) {
  const t = useTranslations("Automations.builder")
  return (
    <FieldBlock label={t("config.timezoneLabel")}>
      <Select value={timezone} onValueChange={(v) => v && onChange(v)}>
        <SelectTrigger aria-label={t("config.timezoneLabel")} className="w-full bg-muted text-foreground">
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="max-h-72">
          {listTimeZones(timezone).map((zone) => (
            <SelectItem key={zone} value={zone}>
              {zone}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FieldBlock>
  )
}

function ConditionEditor({
  step,
  onChange,
}: {
  step: BuilderStep
  onChange: (s: BuilderStep) => void
}) {
  const t = useTranslations("Automations.builder")
  const cfg = step.step_config
  const rules = cfg.subject === "group" && Array.isArray(cfg.rules) ? cfg.rules.map(rule => (rule ?? {}) as Rule) : [cfg]
  const match = cfg.match === "any" ? "any" : "all"
  const update = (next: Rule[], mode = match) => onChange({
    ...step, step_config: next.length === 1 ? next[0] : {subject: "group", match: mode, rules: next},
  })
  return <div className="space-y-3">
    {rules.length > 1 && <select className={SELECT_CLASS} aria-label={t("config.matchType")}
      value={match} onChange={e => update(rules, e.target.value)}>
      <option value="all">{t("config.conditions.all")}</option>
      <option value="any">{t("config.conditions.any")}</option>
    </select>}
    {rules.map((rule, index) => (
      <fieldset key={index} className={rules.length > 1 ? "min-w-0 rounded-lg border p-3" : "min-w-0"}>
        {rules.length > 1 && <legend className="px-1 text-xs font-medium">
          {t("config.conditions.rule", {number: index + 1})}
          <Button type="button" size="icon-sm" variant="ghost" className="ml-1 text-muted-foreground hover:text-destructive"
            aria-label={t("config.conditions.remove") + " " + (index + 1)}
            onClick={() => update(rules.filter((_, i) => i !== index))}><Trash2 className="size-4" /></Button>
        </legend>}
        <ConditionRule cfg={rule} change={next => update(rules.map((r, i) => i === index ? next : r))} />
      </fieldset>
    ))}
    {rules.length < MAX_RULES && <Button type="button" size="sm" variant="outline"
      onClick={() => update([...rules, newReplyRule()])}><Plus />{t("config.conditions.add")}</Button>}
  </div>
}

function ConditionRule({cfg, change}: {cfg: Rule; change: (next: Rule) => void}) {
  const t = useTranslations("Automations.builder")
  const label = (key: string) => t(`config.conditions.${key}`)
  const set = (patch: Rule) => change(editConditionConfig(cfg, patch, browserTimeZone()))
  function picker(title: string, key: string, options: readonly string[]) {
    return <FieldBlock label={title}>
      <select className={SELECT_CLASS} aria-label={title} value={String(cfg[key] ?? "")}
        onChange={e => set({[key]: e.target.value, ...(key === "operator" ? {value: ""} : {})})}>
        {!options.includes(String(cfg[key])) && <option value={String(cfg[key] ?? "")} disabled>{String(cfg[key] || "—")}</option>}
        {options.map(item => <option value={item} key={item}>{label(item)}</option>)}
      </select>
    </FieldBlock>
  }
  const subject = (cfg.subject as string) ?? "tag_presence"
  const timezone = (cfg.timezone as string | undefined) ?? LEGACY_CONDITION_TIMEZONE

  return (
    <>
      <FieldBlock label={t("config.subjectLabel")}>
        <select
          value={subject}
          aria-label={t("config.subjectLabel")}
          onChange={e => {
            const subject = e.target.value
            if (subject === "reply") change(newReplyRule())
            else if (subject === "whatsapp_window") change({ subject, operand: "windowOpen" })
            else change({ subject })
          }}
          className="w-full rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground"
        >
          <option value="deal">{label("deal")}</option>
          <option value="reply">{label("reply")}</option>
          <option value="whatsapp_window">{label("whatsappWindow")}</option>
          <option value="tag_presence">{t("config.subjects.tag_presence")}</option>
          <option value="contact_field">{t("config.subjects.contact_field")}</option>
          <option value="message_content">{t("config.subjects.message_content")}</option>
          <option value="time_of_day">{t("config.subjects.time_of_day")}</option>
        </select>
      </FieldBlock>
      {subject === "deal" && <>
        <FieldBlock label={label("dealSource")}>
          <select className={SELECT_CLASS} aria-label={label("dealSource")} value={cfg.current_deals ? "current" : "event"}
            onChange={e => set({current_deals: e.target.value === "current"})}>
            <option value="event">{label("event")}</option>
            <option value="current">{label("current")}</option>
          </select>
        </FieldBlock>
        <DealFilters kind="condition" cfg={cfg} set={set} />
      </>}
      {subject === "whatsapp_window" && <>
        {picker(t("config.matchType"), "operand", windowChecks)}
        {cfg.operand === "windowExpiring" && (
          <FieldBlock label={label("windowHours")}>
            <Input type="number" min={1} max={24} step={1} aria-label={label("windowHours")}
              value={String(cfg.value ?? "")}
              onChange={e => set({ value: e.target.value === "" ? "" : Number(e.target.value) })} />
          </FieldBlock>
        )}
        <p className="mb-2 text-xs text-muted-foreground">{label("windowHint")}</p>
      </>}
      {subject === "reply" && <>
        {cfg.scope !== "workflow" && picker(label("source"), "scope", replyScopes)}
        <p className="mb-3 text-xs text-muted-foreground">{label(cfg.scope === "workflow" ? (cfg.operator === "missing" ? "noReplyHint" : "workflowHint") : cfg.scope === "after_send" ? "timing" : cfg.scope === "latest" ? "historyHint" : "captureHint")}</p>
        {picker(t("config.matchType"), "operator", replyOperators)}
        {cfg.operator === "type" ? picker(label("type"), "value", replyTypes) : needsReplyValue(cfg.operator) &&
          <FieldBlock label={t("config.valueLabel")}>
            <Input aria-label={t("config.valueLabel")} value={String(cfg.value ?? "")} onChange={e => set({value: e.target.value})} />
          </FieldBlock>}
      </>}
      {subject === "tag_presence" && <TagSelect t={t} value={String(cfg.operand ?? "")} onChange={operand => set({operand})} />}
      {subject === "contact_field" && picker(t("config.subjects.contact_field"), "operand", contactFields)}
      {subject === "message_content" && <p className="mb-2 text-xs text-muted-foreground">{label("messageHint")}</p>}
      {subject === "time_of_day" && <FieldBlock label={t("config.operandLabel")}>
        <Input placeholder={t("config.placeholderTime")} value={String(cfg.operand ?? "")}
          onChange={e => set({operand: e.target.value})} className="bg-muted text-foreground" />
      </FieldBlock>}
      {subject === "time_of_day" && (
        <TimeZoneField timezone={timezone} onChange={timezone => set({ timezone })} />
      )}
      {(subject === "contact_field" || subject === "message_content") && (
        <FieldBlock label={t("config.valueLabel")}>
          <Input
            value={(cfg.value as string) ?? ""}
            onChange={(e) => set({ value: e.target.value })}
            className="bg-muted text-foreground"
          />
        </FieldBlock>
      )}
    </>
  )
}


function StepEditor({
  step,
  onChange,
}: {
  step: BuilderStep
  onChange: (s: BuilderStep) => void
}) {
  const t = useTranslations("Automations.builder")
  const validation = useTranslations("Validation.automations")
  const cfg = step.step_config
  const set = (patch: Record<string, unknown>) =>
    onChange({ ...step, step_config: { ...cfg, ...patch } })

  switch (step.step_type) {
    case "send_message":
      return (
        <FieldBlock label={t("config.messageText")}>
          <Textarea
            value={(cfg.text as string) ?? ""}
            onChange={(e) => set({ text: e.target.value })}
            placeholder={t("config.placeholderMessageText")}
            className="min-h-24 bg-muted text-foreground"
          />
        </FieldBlock>
      )
    case "send_buttons":
    case "send_list":
      // The whole step_config IS the interactive payload; the shared
      // builder edits it in place (and enforces Meta's limits + preview).
      // `wait_for_reply` rides on the step_config beside the payload. The
      // composer rebuilds the payload from scratch when switching between
      // buttons and list, so re-attach it on every change.
      return (
        <>
          <InteractiveBuilder
            value={asInteractive(cfg)}
            onChange={(payload) =>
              onChange({
                ...step,
                step_config: {
                  ...toStepConfig(payload),
                  ...(cfg.wait_for_reply ? { wait_for_reply: true } : {}),
                },
              })
            }
          />
          <label className="flex items-start gap-2 text-xs text-foreground">
            <input
              type="checkbox"
              checked={cfg.wait_for_reply === true}
              onChange={(e) => set({ wait_for_reply: e.target.checked })}
              className="mt-0.5 h-3.5 w-3.5 accent-primary"
            />
            <span>
              {t("config.waitForReply")}
              <span className="block text-muted-foreground">
                {t("config.waitForReplyHint")}
              </span>
            </span>
          </label>
        </>
      )
    case "send_template":
      return (
        <>
        {cfg.recipient_mode === "internal" && <FieldBlock label={t("templates.recipient")}>
          <Input type="tel" value={String(cfg.recipient_phone ?? "")} placeholder="+919876543210"
            onChange={e => set({ recipient_phone: e.target.value })} />
          <p className="mt-1 text-xs text-muted-foreground">{t("templates.recipientHint")}</p>
        </FieldBlock>}
        <SendTemplateFields
          config={cfg}
          templateName={(cfg.template_name as string) ?? ""}
          language={(cfg.language as string) ?? ""}
          onChange={(patch) => set(patch)}
          t={t}
        />
        </>
      )
    case "add_tag":
    case "remove_tag":
      return (
        <FieldBlock label={t("config.tagLabel")}>
          <TagSelect
            value={(cfg.tag_id as string) ?? ""}
            onChange={(v) => set({ tag_id: v })}
            t={t}
          />
        </FieldBlock>
      )
    case "assign_conversation":
      return (
        <>
          <FieldBlock label={t("config.modeLabel")}>
            <select
              value={(cfg.mode as string) ?? "round_robin"}
              onChange={(e) => set({ mode: e.target.value })}
              className="w-full rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground"
            >
              <option value="round_robin">{t("config.modes.round_robin")}</option>
              <option value="specific">{t("config.modes.specific")}</option>
            </select>
          </FieldBlock>
          {cfg.mode === "specific" && (
            <FieldBlock label={t("config.agentLabel")}>
              <AgentSelect
                value={(cfg.agent_id as string) ?? ""}
                onChange={(v) => set({ agent_id: v })}
                t={t}
              />
            </FieldBlock>
          )}
        </>
      )
    case "update_contact_field":
      return (
        <>
          <FieldBlock label={t("config.fieldLabel")}>
            <ContactFieldSelect
              value={(cfg.field as string) ?? "name"}
              onChange={(v) => set({ field: v })}
              t={t}
            />
          </FieldBlock>
          <FieldBlock label={t("config.valueLabel")}>
            <Input
              value={(cfg.value as string) ?? ""}
              onChange={(e) => set({ value: e.target.value })}
              placeholder={t.raw("config.placeholderValue")}
              className="bg-muted text-foreground"
            />
          </FieldBlock>
        </>
      )
    case "update_deal":
      return <DealFilters kind="update_deal" cfg={cfg} set={set} />
    case "send_meta_conversion":
      return <>
        <FieldBlock label="Event name">
          <Input value={String(cfg.event_name ?? "")} onChange={e => set({event_name:e.target.value})}/>
        </FieldBlock>
        <FieldBlock label="Delivery">
          <select className={SELECT_CLASS} value={String(cfg.mode ?? "test")} onChange={e => set({mode:e.target.value})}>
            <option value="test">Test event</option><option value="live">Live event</option>
          </select>
        </FieldBlock>
        <FieldBlock label="Value">
          <select className={SELECT_CLASS} value={String(cfg.money ?? "none")} onChange={e => set({money:e.target.value})}>
            <option value="none">No value</option><option value="deal">Triggering deal value</option><option value="fixed">Fixed amount</option>
          </select>
        </FieldBlock>
        {cfg.money === "fixed" && <>
          <FieldBlock label="Amount"><Input type="number" min="0" step="0.01" value={String(cfg.amount ?? "")} onChange={e => set({amount:e.target.value === "" ? "" : Number(e.target.value)})}/></FieldBlock>
          <FieldBlock label="Currency"><Input placeholder="INR" maxLength={3} value={String(cfg.currency ?? "")} onChange={e => set({currency:e.target.value.toUpperCase()})}/></FieldBlock>
        </>}
        <p className="text-xs text-muted-foreground">Requires an attributed Instant Form lead and a dataset in Settings → Integrations.</p>
      </>
    case "create_deal":
      return (
        <>
          <DealPipelineFields
            pipelineId={(cfg.pipeline_id as string) ?? ""}
            stageId={(cfg.stage_id as string) ?? ""}
            onChange={(patch) => set(patch)}
            t={t}
          />
          <FieldBlock label={t("config.dealTitleOptional")}>
            <Input
              aria-label={t("config.dealTitleOptional")}
              placeholder={t("config.dealTitleDefault")}
              value={(cfg.title as string) ?? ""}
              onChange={(e) => set({ title: e.target.value })}
              className="bg-muted text-foreground"
            />
          </FieldBlock>
          <FieldBlock label={t("config.dealValueOptional")}>
            <Input
              type="number"
              min={0}
              step="0.01"
              aria-label={t("config.dealValueOptional")}
              placeholder="0"
              value={(cfg.value as number) ?? ""}
              onChange={(e) => set({ value: e.target.value === "" ? undefined : Number(e.target.value) })}
              className="bg-muted text-foreground"
            />
          </FieldBlock>
        </>
      )
    case "wait": {
      const window = cfg.window as WaitWindow | undefined
      return (
        <div className="grid grid-cols-2 gap-2">
          <FieldBlock label={t("config.amountLabel")}>
            <Input
              type="number"
              min={1}
              value={(cfg.amount as number) ?? 1}
              onChange={(e) => set({ amount: Math.max(1, Number(e.target.value)) })}
              className="bg-muted text-foreground"
            />
          </FieldBlock>
          <FieldBlock label={t("config.unitLabel")}>
            <select
              value={(cfg.unit as string) ?? "hours"}
              onChange={(e) => set({ unit: e.target.value })}
              className="w-full rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground"
            >
              <option value="minutes">{t("config.units.minutes")}</option>
              <option value="hours">{t("config.units.hours")}</option>
              <option value="days">{t("config.units.days")}</option>
            </select>
          </FieldBlock>
          <label className="col-span-2 flex items-center gap-2 text-xs">
            <Switch
              aria-label={t("config.waitWindow")}
              checked={!!window}
              onCheckedChange={enabled => set({
                window: enabled ? { start: "09:00", end: "19:00", timezone: browserTimeZone() } : undefined,
              })}
            />
            {t("config.waitWindow")}
          </label>
          {window && (
            <>
              <FieldBlock label={t("config.waitFrom")}>
                <Input type="time" aria-label={t("config.waitFrom")} value={window.start}
                  onChange={e => set({ window: { ...window, start: e.target.value } })} />
              </FieldBlock>
              <FieldBlock label={t("config.waitUntil")}>
                <Input type="time" aria-label={t("config.waitUntil")} value={window.end}
                  onChange={e => set({ window: { ...window, end: e.target.value } })} />
              </FieldBlock>
              <div className="col-span-2">
                <TimeZoneField timezone={window.timezone}
                  onChange={timezone => set({ window: { ...window, timezone } })} />
                {!validWaitWindow(window) && (
                  <p role="alert" className="mt-1 text-xs text-destructive">
                    {validation("waitWindowInvalid")}
                  </p>
                )}
              </div>
            </>
          )}
        </div>
      )
    }
    case "condition":
      return <ConditionEditor step={step} onChange={onChange} />
    case "send_webhook":
      return (
        <>
          <FieldBlock label={t("config.urlLabel")}>
            <Input
              value={(cfg.url as string) ?? ""}
              onChange={(e) => set({ url: e.target.value })}
              className="bg-muted text-foreground"
            />
          </FieldBlock>
          <FieldBlock label={t("config.bodyTemplateLabel")}>
            <Textarea
              value={(cfg.body_template as string) ?? ""}
              onChange={(e) => set({ body_template: e.target.value })}
              className="min-h-20 bg-muted font-mono text-xs text-foreground"
            />
          </FieldBlock>
        </>
      )
    case "close_conversation":
      return (
        <p className="text-xs text-muted-foreground">
          {t("config.closeConversationHint", { defaultValue: "Sets the conversation status to \"closed\". No configuration needed." })}
        </p>
      )
    default:
      return null
  }
}

function FieldBlock({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <div className="mb-2 last:mb-0">
      <label className="mb-1 block text-xs font-medium text-muted-foreground">{label}</label>
      {children}
    </div>
  )
}

function previewFor(
  step: BuilderStep,
  t: ReturnType<typeof useTranslations>,
  resources: AutomationResources,
): string {
  switch (step.step_type) {
    case "send_message":
      return (step.step_config.text as string) || t("preview.noText")
    case "send_buttons":
    case "send_list": {
      const preview =
        interactivePayloadPreviewText(asInteractive(step.step_config)) || t("preview.noBody")
      return step.step_config.wait_for_reply
        ? t("preview.withWaitForReply", { preview })
        : preview
    }
    case "send_template":
      return (step.step_config.template_name as string) || t("preview.pickTemplate")
    case "wait": {
      const unit = (step.step_config.unit as string | undefined) ?? ""
      const unitLabel =
        unit === "minutes" || unit === "hours" || unit === "days"
          ? t(`preview.units.${unit}`)
          : unit
      const delay = t("preview.wait", {
        amount: String(step.step_config.amount ?? "?"),
        unit: unitLabel,
      })
      const window = step.step_config.window as WaitWindow | undefined
      return window ? `${delay} · ${window.start}–${window.end} ${window.timezone}` : delay
    }
    case "condition": {
      const cfg = step.step_config
      const describe = (rule: Rule) => {
        if (!rule) return "?"
        if (rule.subject === "deal") {
          const pipeline = resources.pipelines.find(p => p.id === rule.pipeline_id)
          const stage = resources.stages.find(s => s.id === rule.stage_id)
          return [rule.negate ? "No matching deal" : t("config.conditions.deal"), pipeline?.name, stage?.name, rule.status].filter(Boolean).join(" · ")
        }
        if (rule.subject === "whatsapp_window" && windowChecks.some(check => check === rule.operand)) {
          const status = rule.operand === "windowExpiring"
            ? t("config.conditions.windowSummary", { hours: String(rule.value || "?") })
            : t(`config.conditions.${rule.operand}`)
          return `WhatsApp · ${status}`
        }
        if (rule.subject === "reply" && replyOperators.some(op => op === rule.operator)) {
          return [rule.scope === "workflow" ? t("config.conditions.workflow") : t("config.conditions.reply"), t(`config.conditions.${rule.operator}`), rule.value].filter(Boolean).join(" · ")
        }
        const subject = String(rule.subject)
        return ["tag_presence", "contact_field", "message_content", "time_of_day"].includes(subject)
          ? t(`config.subjects.${subject}`) : subject
      }
      const label = cfg.subject === "group" && Array.isArray(cfg.rules)
        ? cfg.rules.map(describe).join(cfg.match === "any" ? " OR " : " AND ") : describe(cfg)
      return t("preview.when", { subject: label })
    }
    case "update_deal": {
      const cfg = step.step_config
      const pipeline = resources.pipelines.find(p => p.id === cfg.pipeline_id)
      const stage = resources.stages.find(s => s.pipeline_id === cfg.pipeline_id && s.id === cfg.stage_id)
      const status = ["open", "won", "lost"].includes(String(cfg.status)) ? t(`config.moveDeal.${cfg.status}`) : ""
      return [[pipeline?.name, stage?.name].filter(Boolean).join(" → "), status,
        typeof cfg.value === "number" ? String(cfg.value) : ""].filter(Boolean).join(" · ")
    }
    case "send_meta_conversion":
      return String(step.step_config.event_name) + " · " + String(step.step_config.mode)
    case "send_webhook":
      return (step.step_config.url as string) || t("preview.noUrl")
    default:
      return ""
  }
}

// ------------------------------------------------------------
// Serialize builder tree → API payload (flattened shape)
// ------------------------------------------------------------

interface ApiStep {
  id?: string
  step_type: string
  step_config: Record<string, unknown>
  branches?: { yes?: ApiStep[]; no?: ApiStep[] }
}

export function toApiSteps(steps: BuilderStep[]): ApiStep[] {
  return steps.map((s) => ({
    ...(s.id ? { id: s.id } : {}),
    step_type: s.step_type,
    step_config: s.step_config,
    branches: s.branches
      ? { yes: toApiSteps(s.branches.yes), no: toApiSteps(s.branches.no) }
      : undefined,
  }))
}

/**
 * Convert server-returned step tree (from loadStepsTree) into the
 * builder-local shape with client ids.
 */
export interface ServerStepNode {
  id: string
  step_type: string
  step_config: Record<string, unknown>
  branches: { yes: ServerStepNode[]; no: ServerStepNode[] }
}

export function fromServerSteps(nodes: ServerStepNode[]): BuilderStep[] {
  return nodes.map((n) => ({
    cid: cid(),
    id: n.id,
    step_type: n.step_type as AutomationStepType,
    step_config: n.step_config ?? {},
    branches:
      n.step_type === "condition"
        ? {
            yes: fromServerSteps(n.branches?.yes ?? []),
            no: fromServerSteps(n.branches?.no ?? []),
          }
        : undefined,
  }))
}
