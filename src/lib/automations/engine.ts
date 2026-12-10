import type {
  Automation,
  AutomationLogStepResult,
  AutomationStep,
  AutomationTriggerType,
  ConditionStepConfig,
  KeywordMatchTriggerConfig,
  TagTriggerConfig,
  SendMessageStepConfig,
  SendTemplateStepConfig,
  SendWebhookStepConfig,
  TagStepConfig,
  UpdateContactFieldStepConfig,
  WaitStepConfig,
  CreateDealStepConfig,
  AssignConversationStepConfig,
} from '@/types'
import { createAdminClient } from '@/lib/supabase/admin'
import { engineSendText, engineSendTemplate } from './meta-send'

// ------------------------------------------------------------
// Public API
// ------------------------------------------------------------

export interface AutomationContext {
  message_text?: string
  conversation_id?: string
  vars?: Record<string, unknown>
  tag_id?: string
  agent_id?: string
  /**
   * Internal flag persisted with wait executions. When true, outbound
   * steps (send_message / send_template) are skipped because the AI
   * agent already replied to the triggering inbound message.
   */
  __suppress_outbound?: boolean
}

export interface DispatchInput {
  userId: string
  triggerType: AutomationTriggerType
  contactId?: string | null
  context?: AutomationContext
  /**
   * Skip outbound steps for this run. Used when the AI agent already
   * answered the inbound message, so an automation does not send a
   * second reply. Non-message steps (tags, deals, assignment, …) still
   * run.
   */
  suppressOutbound?: boolean
}

export async function runAutomationsForTrigger(input: DispatchInput): Promise<void> {
  try {
    const admin = createAdminClient()
    const { data: automations } = await admin.from('automations')
      .select('*')
      .match({ user_id: input.userId, trigger_type: input.triggerType, is_active: true })

    if (!automations || automations.length === 0) return

    for (const automation of automations as unknown as Automation[]) {
      if (!triggerMatches(automation, input.context)) continue
      try {
        await executeAutomation(automation, input)
      } catch (err) {
        console.error('[automations] execute failed:', automation.id, err)
      }
    }
  } catch (err) {
    console.error('[automations] dispatch failed:', err)
  }
}

export interface TagAddedDispatchInput {
  contactId: string
  tagId: string
  /** Caller-known owner of the contact; resolved from contacts when omitted. */
  userId?: string
}

export async function dispatchTagAdded(input: TagAddedDispatchInput): Promise<void> {
  try {
    const admin = createAdminClient()
    let userId = input.userId
    if (!userId) {
      const { data: contact } = await admin.from('contacts')
        .select('user_id')
        .eq('id', input.contactId)
        .maybeSingle()
      userId = contact?.user_id ?? null
    }
    if (!userId) return
    await runAutomationsForTrigger({
      userId,
      triggerType: 'tag_added',
      contactId: input.contactId,
      context: { tag_id: input.tagId },
    })
  } catch (err) {
    console.error('[automations] tag_added dispatch failed:', err)
  }
}

export interface ConversationAssignedDispatchInput {
  userId: string
  conversationId: string
  contactId?: string | null
  agentId: string
}

export async function dispatchConversationAssigned(input: ConversationAssignedDispatchInput): Promise<void> {
  try {
    await runAutomationsForTrigger({
      userId: input.userId,
      triggerType: 'conversation_assigned',
      contactId: input.contactId ?? null,
      context: {
        conversation_id: input.conversationId,
        agent_id: input.agentId,
      },
    })
  } catch (err) {
    console.error('[automations] conversation_assigned dispatch failed:', err)
  }
}

export async function resumePendingExecution(pending: {
  id: string
  automation_id: string
  user_id: string
  contact_id: string | null
  log_id: string | null
  parent_step_id: string | null
  branch: 'yes' | 'no' | null
  next_step_position: number
  context: AutomationContext
}): Promise<void> {
  const admin = createAdminClient()
  const { data: automation } = await admin.from('automations')
    .select('*')
    .eq('id', pending.automation_id)
    .single()

  if (!automation) {
    console.error('[automations] resume: missing automation', pending.automation_id)
    await markPending(pending.id, 'failed')
    return
  }

  try {
    await executeStepsFrom({
      automation: automation as unknown as Automation,
      contactId: pending.contact_id,
      context: pending.context ?? {},
      parentStepId: pending.parent_step_id,
      branch: pending.branch,
      startPosition: pending.next_step_position,
      logId: pending.log_id,
      triggerEvent: 'resumed_wait',
      suppressOutbound: pending.context?.__suppress_outbound === true,
    })
    await markPending(pending.id, 'done')
  } catch (err) {
    console.error('[automations] resume failed:', err)
    await markPending(pending.id, 'failed')
  }
}

// ------------------------------------------------------------
// Internal execution
// ------------------------------------------------------------

async function executeAutomation(automation: Automation, input: DispatchInput) {
  const admin = createAdminClient()
  const { data: log } = await admin.from('automation_logs').insert({
    automation_id: automation.id,
    user_id: automation.user_id,
    contact_id: input.contactId ?? null,
    trigger_event: input.triggerType,
    steps_executed: [],
    status: 'success',
  }).select().single()

  await executeStepsFrom({
    automation,
    contactId: input.contactId ?? null,
    context: input.context ?? {},
    parentStepId: null,
    branch: null,
    startPosition: 0,
    logId: log!.id,
    triggerEvent: input.triggerType,
    suppressOutbound: input.suppressOutbound,
  })

  // Atomic counter update
  await admin.rpc('increment_automation_execution_count', { p_automation_id: automation.id })
}

interface ExecuteArgs {
  automation: Automation
  contactId: string | null
  context: AutomationContext
  parentStepId: string | null
  branch: 'yes' | 'no' | null
  startPosition: number
  logId: string | null
  triggerEvent: string
  /** See DispatchInput.suppressOutbound. */
  suppressOutbound?: boolean
}

async function executeStepsFrom(args: ExecuteArgs): Promise<void> {
  const admin = createAdminClient()

  let query = admin.from('automation_steps')
    .select('*')
    .eq('automation_id', args.automation.id)
    .gte('position', args.startPosition)

  if (args.parentStepId === null) {
    query = query.is('parent_step_id', null)
  } else {
    query = query.eq('parent_step_id', args.parentStepId)
      .eq('branch', args.branch ?? 'yes')
  }

  const { data: steps } = await query.order('position', { ascending: true })

  if (!steps || steps.length === 0) {
    if (args.parentStepId === null && args.logId) {
      await finalizeLog(args.logId, 'success', null)
    }
    return
  }

  const results: AutomationLogStepResult[] = []
  let status: 'success' | 'partial' | 'failed' = 'success'
  let errorMessage: string | null = null

  for (const step of steps as unknown as AutomationStep[]) {
    if (step.step_type === 'wait') {
      const cfg = step.step_config as WaitStepConfig
      const ms = waitMs(cfg)
      await admin.from('automation_pending_executions').insert({
        automation_id: args.automation.id,
        user_id: args.automation.user_id,
        contact_id: args.contactId,
        log_id: args.logId,
        parent_step_id: args.parentStepId,
        branch: args.branch,
        next_step_position: step.position + 1,
        context: {
          ...args.context,
          __suppress_outbound: args.suppressOutbound ?? false,
        },
        run_at: new Date(Date.now() + ms).toISOString(),
        status: 'pending',
      }).select().single()
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'success',
        detail: `waiting ${cfg.amount} ${cfg.unit}`,
      })
      status = 'partial'
      await appendResults(args.logId, results, status, errorMessage)
      return
    }

    try {
      if (step.step_type === 'condition') {
        const cfg = step.step_config as ConditionStepConfig
        const taken = await evaluateCondition(cfg, args)
        results.push({
          step_id: step.id,
          step_type: 'condition',
          status: 'success',
          detail: `branch=${taken ? 'yes' : 'no'}`,
        })
        await executeStepsFrom({
          ...args,
          parentStepId: step.id,
          branch: taken ? 'yes' : 'no',
          startPosition: 0,
          logId: args.logId,
        })
        continue
      }

      const detail = await runStep(step, args)
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'success',
        detail,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      results.push({
        step_id: step.id,
        step_type: step.step_type,
        status: 'failed',
        detail: msg,
      })
      status = 'failed'
      errorMessage = msg
      break
    }
  }

  if (args.parentStepId === null) {
    await appendResults(args.logId, results, status, errorMessage)
  } else {
    await appendResults(args.logId, results, null, errorMessage)
  }
}

async function runStep(step: AutomationStep, args: ExecuteArgs): Promise<string> {
  const admin = createAdminClient()

  switch (step.step_type) {
    case 'send_message': {
      const cfg = step.step_config as SendMessageStepConfig
      if (args.suppressOutbound) {
        return 'skipped outbound (AI handled the reply)'
      }
      if (!args.contactId) throw new Error('send_message needs a contact')
      const text = interpolate(cfg.text, args)
      if (!text.trim()) throw new Error('send_message has empty text')
      const conversationId = await resolveConversationId(args)
      const { whatsapp_message_id } = await engineSendText({
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        text,
      })
      return `sent via Meta (${whatsapp_message_id})`
    }

    case 'send_template': {
      const cfg = step.step_config as SendTemplateStepConfig
      if (args.suppressOutbound) {
        return 'skipped outbound (AI handled the reply)'
      }
      if (!args.contactId) throw new Error('send_template needs a contact')
      if (!cfg.template_name) throw new Error('send_template needs template_name')
      const conversationId = await resolveConversationId(args)
      const params = cfg.variables
        ? Object.keys(cfg.variables)
            .sort((a, b) => {
              const na = Number(a)
              const nb = Number(b)
              const aNum = Number.isFinite(na)
              const bNum = Number.isFinite(nb)
              if (aNum && bNum) return na - nb
              if (aNum) return -1
              if (bNum) return 1
              return a.localeCompare(b)
            })
            .map((k) => String(cfg.variables![k]))
        : []
      const { whatsapp_message_id } = await engineSendTemplate({
        userId: args.automation.user_id,
        conversationId,
        contactId: args.contactId,
        templateName: cfg.template_name,
        language: cfg.language,
        params,
      })
      return `template sent via Meta (${whatsapp_message_id})`
    }

    case 'add_tag': {
      const cfg = step.step_config as TagStepConfig
      if (!args.contactId || !cfg.tag_id) throw new Error('add_tag needs contact + tag_id')
      await admin.from('contact_tags').upsert({
        contact_id: args.contactId,
        tag_id: cfg.tag_id,
      }, { onConflict: 'contact_id,tag_id', ignoreDuplicates: false }).select().single()
      return `tag ${cfg.tag_id} added`
    }

    case 'remove_tag': {
      const cfg = step.step_config as TagStepConfig
      if (!args.contactId || !cfg.tag_id) throw new Error('remove_tag needs contact + tag_id')
      await admin.from('contact_tags').delete().match({ contact_id: args.contactId, tag_id: cfg.tag_id })
      return `tag ${cfg.tag_id} removed`
    }

    case 'assign_conversation': {
      const cfg = step.step_config as AssignConversationStepConfig
      if (!args.contactId) throw new Error('assign_conversation needs a contact')
      let agentId = cfg.agent_id
      if (cfg.mode === 'round_robin') {
        const { data: profile } = await admin.from('profiles')
          .select('user_id')
          .eq('user_id', args.automation.user_id)
          .maybeSingle()
        agentId = profile?.user_id
      }
      if (!agentId) return 'no agent resolved'
      await admin.from('conversations').update({ assigned_agent_id: agentId })
        .match({ user_id: args.automation.user_id, contact_id: args.contactId })
      return `assigned to ${agentId}`
    }

    case 'update_contact_field': {
      const cfg = step.step_config as UpdateContactFieldStepConfig
      if (!args.contactId) throw new Error('update_contact_field needs a contact')
      const allowed = new Set(['name', 'email', 'company'])
      if (!allowed.has(cfg.field)) {
        return `field ${cfg.field} not writable from automations`
      }
      await admin.from('contacts').update({
        [cfg.field]: cfg.value,
        updated_at: new Date().toISOString(),
      }).eq('id', args.contactId)
      return `${cfg.field} updated`
    }

    case 'create_deal': {
      const cfg = step.step_config as CreateDealStepConfig
      if (!cfg.pipeline_id || !cfg.stage_id) throw new Error('create_deal needs pipeline + stage')
      await admin.from('deals').insert({
        user_id: args.automation.user_id,
        pipeline_id: cfg.pipeline_id,
        stage_id: cfg.stage_id,
        contact_id: args.contactId,
        title: interpolate(cfg.title, args),
        value: cfg.value ?? 0,
        status: 'open',
      }).select().single()
      return 'deal created'
    }

    case 'send_webhook': {
      const cfg = step.step_config as SendWebhookStepConfig
      if (!cfg.url) throw new Error('send_webhook needs url')
      const method = (cfg.method ?? 'POST').toUpperCase()
      const body = cfg.body_template ? interpolate(cfg.body_template, args) : JSON.stringify(args.context)
      const hasBody = method !== 'GET' && method !== 'HEAD'
      const res = await fetch(cfg.url, {
        method,
        headers: hasBody ? { 'content-type': 'application/json', ...(cfg.headers ?? {}) } : cfg.headers,
        ...(hasBody ? { body } : {}),
      })
      if (!res.ok) throw new Error(`webhook returned ${res.status}`)
      return `webhook ${res.status}`
    }

    case 'close_conversation': {
      if (!args.contactId) throw new Error('close_conversation needs a contact')
      await admin.from('conversations').update({ status: 'closed', updated_at: new Date().toISOString() })
        .match({ user_id: args.automation.user_id, contact_id: args.contactId })
      return 'conversation closed'
    }

    default:
      return `unknown step: ${step.step_type}`
  }
}

// ------------------------------------------------------------
// Helpers
// ------------------------------------------------------------

async function resolveConversationId(args: ExecuteArgs): Promise<string> {
  const admin = createAdminClient()
  const fromCtx = args.context.conversation_id
  if (fromCtx) return fromCtx
  if (!args.contactId) throw new Error('cannot resolve conversation: no contact')
  const { data: conv } = await admin.from('conversations')
    .select('id')
    .match({ user_id: args.automation.user_id, contact_id: args.contactId })
    .maybeSingle()
  if (conv) return conv.id
  const { data: created } = await admin.from('conversations')
    .insert({
      user_id: args.automation.user_id,
      contact_id: args.contactId,
      status: 'open',
    })
    .select('id')
    .single()
  if (!created) throw new Error('failed to create conversation for contact')
  return created.id
}

export function triggerMatches(automation: Automation, ctx: AutomationContext | undefined): boolean {
  if (automation.trigger_type === 'keyword_match') {
    const cfg = automation.trigger_config as KeywordMatchTriggerConfig
    if (!cfg?.keywords || cfg.keywords.length === 0) return false
    const text = (ctx?.message_text ?? '').toString()
    if (!text) return false
    const haystack = cfg.case_sensitive ? text : text.toLowerCase()
    return cfg.keywords.some((raw) => {
      const k = (cfg.case_sensitive ? raw : raw.toLowerCase()).replace(/^["']|["']$/g, "")
      return cfg.match_type === 'exact' ? haystack === k : haystack.includes(k)
    })
  }
  if (automation.trigger_type === 'tag_added') {
    const cfg = automation.trigger_config as TagTriggerConfig
    if (!cfg?.tag_id) return false
    return String(ctx?.tag_id ?? '') === String(cfg.tag_id)
  }
  return true
}

async function evaluateCondition(cfg: ConditionStepConfig, args: ExecuteArgs): Promise<boolean> {
  const admin = createAdminClient()

  switch (cfg.subject) {
    case 'tag_presence': {
      if (!args.contactId || !cfg.operand) return false
      const { count } = await admin.from('contact_tags')
        .select('*', { count: 'exact', head: true })
        .match({ contact_id: args.contactId, tag_id: cfg.operand })
      return (count ?? 0) > 0
    }
    case 'contact_field': {
      if (!args.contactId || !cfg.operand) return false
      const { data: contact } = await admin.from('contacts')
        .select(cfg.operand)
        .eq('id', args.contactId)
        .single()
      const v = (contact as Record<string, unknown> | null)?.[cfg.operand]
      return v != null && String(v) === String(cfg.value ?? '')
    }
    case 'message_content': {
      const text = (args.context.message_text ?? '').toString()
      return text.toLowerCase().includes((cfg.value ?? '').toLowerCase())
    }
    case 'time_of_day': {
      const [from, to] = (cfg.operand ?? '').split('-')
      if (!from || !to) return false
      const now = new Date()
      const mins = now.getHours() * 60 + now.getMinutes()
      const parse = (s: string) => {
        const [h, m] = s.split(':').map(Number)
        return (h || 0) * 60 + (m || 0)
      }
      const f = parse(from)
      const t = parse(to)
      return f <= t ? mins >= f && mins < t : mins >= f || mins < t
    }
    default:
      return false
  }
}

function waitMs(cfg: WaitStepConfig): number {
  const unitMs = cfg.unit === 'days' ? 86_400_000 : cfg.unit === 'hours' ? 3_600_000 : 60_000
  return Math.max(1_000, cfg.amount * unitMs)
}

function interpolate(s: string, args: ExecuteArgs): string {
  return s.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key) => {
    const [ns, prop] = String(key).split('.')
    if (ns === 'message' && prop === 'text') return String(args.context.message_text ?? '')
    if (ns === 'tag' && prop === 'id') return String(args.context.tag_id ?? '')
    if (ns === 'vars' && prop) return String(args.context.vars?.[prop] ?? '')
    return ''
  })
}

async function appendResults(
  logId: string | null,
  newItems: AutomationLogStepResult[],
  status: 'success' | 'partial' | 'failed' | null,
  errorMessage: string | null,
) {
  const admin = createAdminClient()
  if (!logId) return
  const { data: existing } = await admin.from('automation_logs')
    .select('steps_executed, status')
    .eq('id', logId)
    .single()
  const merged = [
    ...((existing?.steps_executed as AutomationLogStepResult[] | undefined) ?? []),
    ...newItems,
  ]
  const update: Record<string, unknown> = { steps_executed: merged }
  if (status !== null) {
    update.status = status
  }
  if (errorMessage) update.error_message = errorMessage
  await admin.from('automation_logs').update(update).eq('id', logId)
}

async function finalizeLog(
  logId: string | null,
  status: 'success' | 'partial' | 'failed',
  errorMessage: string | null,
) {
  const admin = createAdminClient()
  if (!logId) return
  await admin.from('automation_logs').update({
    status,
    error_message: errorMessage,
  }).eq('id', logId)
}

async function markPending(id: string, status: 'done' | 'failed') {
  const admin = createAdminClient()
  await admin.from('automation_pending_executions').update({ status }).eq('id', id)
}
