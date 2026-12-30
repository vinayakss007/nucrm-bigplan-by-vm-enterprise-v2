/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Deterministic BullMQ job ids (queue idempotency).
 *
 * Jobs retry up to three times and used to carry no id, so the same logical
 * job enqueued twice (a repeated request, a redelivered webhook) ran twice.
 * BullMQ dedupes on `jobId`: a second add with an id it still holds returns
 * the existing job. Pure so producers can import it without loading BullMQ.
 */
import type { JobType } from './index';

/**
 * The jobId for one logical job: the job type plus the natural key parts that
 * identify it, joined with `-`. BullMQ rejects ids that contain `:` or are
 * integers, so both are refused here, where the caller can see why.
 */
export function jobIdFor(jobType: JobType, ...parts: string[]): string {
  if (parts.length === 0 || parts.some((part) => !part)) {
    throw new Error(`[Queue] ${jobType} jobId needs a non-empty natural key`);
  }
  const id = [jobType, ...parts].join('-');
  assertValidJobId(id);
  return id;
}

export function assertValidJobId(id: string): void {
  if (!id) throw new Error('[Queue] jobId must not be empty');
  if (id.includes(':')) throw new Error(`[Queue] jobId must not contain ':' (BullMQ reserves it): ${id}`);
  if (`${parseInt(id, 10)}` === id) throw new Error(`[Queue] jobId must not be an integer: ${id}`);
}
