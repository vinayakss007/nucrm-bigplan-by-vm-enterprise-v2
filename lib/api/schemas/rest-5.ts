/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5308 (batch rest-5): request-body schemas for routes that used to read
 * `readJsonBody` straight into the handler. Each schema mirrors what its
 * handler reads: the same keys and the same optional/required split.
 */
import { z } from 'zod';
import { uuidIdSchema } from '@/lib/validation/uuid';

// ── test-email POST ──
export const testEmailBodySchema = z.object({
  to: z.string().trim().min(1, 'Email address required').email().max(320),
});

// ── webhooks/retry POST ──
export const webhookRetryBodySchema = z.object({
  // A webhook_queue row id.
  delivery_id: uuidIdSchema,
});
