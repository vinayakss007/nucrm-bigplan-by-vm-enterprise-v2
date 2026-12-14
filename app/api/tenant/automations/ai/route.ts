/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * POST /api/tenant/automations/ai
 *
 * "Describe the automation" for the existing create form. The model proposes a
 * trigger + up to three actions from the real vocabulary; the user reviews the
 * prefilled form and presses the existing Create button. Plan or gateway
 * failure answers an empty plan instead of an error.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth, requirePerm } from '@/lib/auth/middleware';
import { validateBody, readJsonBody } from '@/lib/api/validate';
import { checkRateLimit } from '@/lib/rate-limit';
import { requireAiFeature } from '@/lib/ai/plan-gate';
import { chat } from '@/lib/ai/gateway';
import { withApiRoute } from '@/lib/api/with-api-route';
import { apiError } from '@/lib/api-error';
import { logError } from '@/lib/errors-server';
import {
  AUTOMATION_ACTION_LABELS,
  AUTOMATION_ACTION_TYPES,
  AUTOMATION_TRIGGER_EVENTS,
  AUTOMATION_TRIGGER_LABELS,
} from '@/lib/automation/vocabulary';
import { emptyAutomationPlan, parseAiAutomationPlan } from '@/lib/automation/ai-recipe';

const SYSTEM_PROMPT = `You configure a CRM automation. Answer ONLY with JSON, no markdown:
{"name":"<short name>","description":"<one sentence>","trigger_type":"<trigger>","actions":[{"type":"<action>","config":{"<key>":"<string value>"}}]}

Triggers (use exactly one):
${AUTOMATION_TRIGGER_EVENTS.map((t) => `- ${t} (${AUTOMATION_TRIGGER_LABELS[t]})`).join('\n')}

Actions (one to three):
${AUTOMATION_ACTION_TYPES.map((a) => `- ${a} (${AUTOMATION_ACTION_LABELS[a]})`).join('\n')}

Config examples: send_email {subject, body}; send_notification {title, body};
create_task {title, priority}; enroll_sequence {sequence_id}; update_field {field, value};
send_whatsapp {template_name, language}; assign_contact {}; remove_tag {tag}.
Rules: every config value is a string; you may use {{first_name}}, {{email}},
{{company}} in message text; never invent a trigger or action; keep it to the
minimum actions that do the job.`;

const bodySchema = z.object({
  q: z.string().trim().min(1).max(500),
});

export const POST = withApiRoute(async (req: NextRequest) => {
  try {
    const limited = await checkRateLimit(req, { action: 'automation_ai', max: 20, windowMinutes: 60 });
    if (limited) return limited;

    const ctx = await requireAuth(req);
    if (ctx instanceof NextResponse) return ctx;

    const denied = requirePerm(ctx, 'ai.use');
    if (denied) return denied;

    const parsed = validateBody(bodySchema, await readJsonBody(req));
    if (parsed instanceof NextResponse) return parsed;
    const q = parsed.data.q;

    const gate = await requireAiFeature(ctx, 'ai_automation');
    if (gate) {
      return NextResponse.json({ data: emptyAutomationPlan() });
    }

    try {
      const response = await chat({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        // `insights` is in chk_ai_activity_action; an unlisted literal would
        // silently lose the usage row and its billing (#4698).
        action: 'insights',
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: q }],
        max_tokens: 600,
        temperature: 0,
      });
      return NextResponse.json({ data: parseAiAutomationPlan(response.text) });
    } catch (aiErr) {
      void logError({ error: aiErr, context: 'tenant/automations/ai gateway', level: 'warning' });
      return NextResponse.json({ data: emptyAutomationPlan() });
    }
  } catch (err) {
    return apiError(err);
  }
});
