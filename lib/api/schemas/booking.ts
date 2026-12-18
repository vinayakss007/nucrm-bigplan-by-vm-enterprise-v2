/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Booking request contracts (#4628).
 *
 * Every field a public visitor can influence is validated here, server-side:
 * the slug is path-shaped, the weekly window is a real IANA timezone with
 * well-formed HH:MM ranges, and a booking start is an ISO instant. The routes
 * never read a tenant id, host id or link id from the body.
 */
import { z } from 'zod';
import { isValidTimeWindow, isValidTimeZone, WEEKDAY_KEYS } from '@/lib/booking/availability';
import { BOOKING_SLUG_RE } from '@/lib/booking/slug';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected HH:MM');

export const bookingTimeWindowSchema = z
  .object({ start: hhmm, end: hhmm })
  .refine((w) => isValidTimeWindow(w), { message: 'end must be after start' });

export const bookingAvailabilitySchema = z.object({
  timezone: z.string().min(1).max(64).refine(isValidTimeZone, 'invalid IANA timezone'),
  days: z
    .record(z.string(), z.array(bookingTimeWindowSchema).max(8))
    .refine((days) => Object.keys(days).every((key) => (WEEKDAY_KEYS as readonly string[]).includes(key)), {
      message: 'unknown weekday key',
    }),
});

export const bookingSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(BOOKING_SLUG_RE, 'lowercase letters, digits and dashes only (max 64 chars)');

export const createBookingLinkSchema = z.object({
  slug: bookingSlugSchema,
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).optional().nullable(),
  duration_minutes: z.number().int().min(5).max(480).default(30),
  buffer_minutes: z.number().int().min(0).max(120).default(0),
  timezone: z.string().max(64).refine(isValidTimeZone, 'invalid IANA timezone').default('UTC'),
  availability: bookingAvailabilitySchema,
  is_active: z.boolean().optional(),
});

export const updateBookingLinkSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().max(2000).nullable(),
    duration_minutes: z.number().int().min(5).max(480),
    buffer_minutes: z.number().int().min(0).max(120),
    timezone: z.string().max(64).refine(isValidTimeZone, 'invalid IANA timezone'),
    availability: bookingAvailabilitySchema,
    is_active: z.boolean(),
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, { message: 'nothing to update' });

export const publicBookingCreateSchema = z.object({
  guest_name: z.string().trim().min(1).max(120),
  guest_email: z.string().trim().email().max(254),
  guest_phone: z.string().trim().max(40).optional().nullable(),
  guest_timezone: z.string().max(64).optional().default('UTC'),
  notes: z.string().trim().max(2000).optional().nullable(),
  start_time: z.string().datetime(),
});

export const bookingAvailabilityQuerySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export type CreateBookingLinkInput = z.infer<typeof createBookingLinkSchema>;
export type UpdateBookingLinkInput = z.infer<typeof updateBookingLinkSchema>;
export type PublicBookingCreateInput = z.infer<typeof publicBookingCreateSchema>;
