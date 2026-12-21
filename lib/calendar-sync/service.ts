/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { withTenantDb } from '@/lib/db';
import { NO_USER_SENTINEL } from '@/lib/db/rls';
import { meetings, integrations } from '@/drizzle/schema';
import { eq, and, isNull, gte, lte } from 'drizzle-orm';
import { createGoogleCalendarProvider } from './google';
import { createOutlookCalendarProvider } from './outlook';
import type { CalendarProvider, CalendarEvent, SyncResult, TokenSet } from './types';

const PROVIDERS = {
  google: createGoogleCalendarProvider,
  outlook: createOutlookCalendarProvider,
} as const;

export function getProvider(type: 'google' | 'outlook'): CalendarProvider {
  const factory = PROVIDERS[type];
  if (!factory) throw new Error(`Unknown calendar provider: ${type}`);
  return factory();
}

export async function getIntegrationConfig(tenantId: string, providerType: 'google' | 'outlook') {
  const [integration] = await withTenantDb(tenantId, NO_USER_SENTINEL, async (tx) =>
    tx
      .select()
      .from(integrations)
      .where(
        and(
          eq(integrations.tenantId, tenantId),
          eq(integrations.type, providerType),
          eq(integrations.isActive, true),
          isNull(integrations.deletedAt)
        )
      )
      .limit(1));

  return integration || null;
}

export async function saveIntegrationConfig(
  tenantId: string,
  userId: string,
  providerType: 'google' | 'outlook',
  tokens: TokenSet,
  calendarId?: string
) {
  const config = {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: tokens.expiresAt?.toISOString(),
    calendarId: calendarId || 'primary',
    syncEnabled: true,
    lastSyncAt: new Date().toISOString(),
  };

  // withTenantDb supplies the transaction and sets the tenant GUC on it.
  await withTenantDb(tenantId, userId, async (tx) => {
    const [existing] = await tx
      .select({ id: integrations.id })
      .from(integrations)
      .where(
        and(
          eq(integrations.tenantId, tenantId),
          eq(integrations.type, providerType),
          isNull(integrations.deletedAt)
        )
      )
      .limit(1);

    if (existing) {
      await tx
        .update(integrations)
        .set({
          config,
          isActive: true,
          updatedAt: new Date(),
        })
        .where(eq(integrations.id, existing.id));
    } else {
      await tx.insert(integrations).values({
        tenantId,
        userId,
        type: providerType,
        name: providerType === 'google' ? 'Google Calendar' : 'Outlook Calendar',
        config,
        isActive: true,
      });
    }
  });
}

export async function syncCalendarEvents(
  tenantId: string,
  userId: string,
  providerType: 'google' | 'outlook',
  from: Date,
  to: Date
): Promise<SyncResult> {
  const result: SyncResult = { created: 0, updated: 0, deleted: 0, errors: [] };
  // #3405: the config read now runs on the branded client, so a transaction
  // failure there is part of the sync's failures — never an uncaught throw.
  let integration;
  try {
    integration = await getIntegrationConfig(tenantId, providerType);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    result.errors.push(`Transaction failed: ${message}`);
    return result;
  }
  if (!integration) throw new Error('Calendar integration not configured');

  const config = integration.config as Record<string, unknown>;
  let accessToken = config.accessToken as string;

  // Refresh token if expired
  if (config.expiresAt && new Date(config.expiresAt as string) < new Date()) {
    const provider = getProvider(providerType);
    const tokens = await provider.refreshToken(config.refreshToken as string);
    accessToken = tokens.accessToken;
    await saveIntegrationConfig(tenantId, userId, providerType, tokens, config.calendarId as string);
  }

  const provider = getProvider(providerType);
  const externalEvents = await provider.listEvents(accessToken, from, to);

  // Get existing meetings in the time range
  const existingMeetings = await withTenantDb(tenantId, userId, async (tx) =>
    tx
      .select()
      .from(meetings)
      .where(
        and(
          eq(meetings.tenantId, tenantId),
          gte(meetings.startTime, from),
          lte(meetings.startTime, to),
          isNull(meetings.deletedAt)
        )
      ));

  // Map external events by external_id
  const existingByExternal = new Map(
    existingMeetings
      .filter(m => m.externalId)
      .map(m => [m.externalId, m])
  );

  // Sync events + integration config atomically
  try {
    await withTenantDb(tenantId, userId, async (tx) => {
      const inserts: (typeof meetings.$inferInsert)[] = [];
      const updatePromises: Promise<unknown>[] = [];

      for (const event of externalEvents) {
        const existing = existingByExternal.get(event.externalId!);
        if (existing) {
          updatePromises.push(
            tx.update(meetings)
              .set({
                title: event.title,
                description: event.description || null,
                startTime: event.startTime,
                endTime: event.endTime || null,
                location: event.location || null,
                meetingUrl: event.meetingUrl || null,
                updatedAt: new Date(),
              })
              .where(eq(meetings.id, existing.id))
          );
          result.updated++;
        } else {
          inserts.push({
            tenantId,
            userId,
            title: event.title,
            description: event.description || null,
            startTime: event.startTime,
            endTime: event.endTime || null,
            location: event.location || null,
            meetingUrl: event.meetingUrl || null,
            status: 'scheduled',
            externalId: event.externalId,
            syncProvider: providerType,
            syncDirection: 'inbound',
            syncedAt: new Date(),
          });
          result.created++;
        }
      }

      if (inserts.length > 0) {
        await tx.insert(meetings).values(inserts);
      }

      if (updatePromises.length > 0) {
        await Promise.all(updatePromises);
      }

      // Update integration config
      const [existing] = await tx
        .select({ id: integrations.id })
        .from(integrations)
        .where(and(eq(integrations.tenantId, tenantId), eq(integrations.type, providerType), isNull(integrations.deletedAt)))
        .limit(1);

      const integrationConfig = {
        accessToken,
        refreshToken: config.refreshToken as string,
        expiresAt: config.expiresAt ? new Date(config.expiresAt as string).toISOString() : undefined,
        calendarId: config.calendarId || 'primary',
        syncEnabled: true,
        lastSyncAt: new Date().toISOString(),
      };

      if (existing) {
        await tx.update(integrations)
          .set({ config: integrationConfig, isActive: true, updatedAt: new Date() })
          .where(eq(integrations.id, existing.id));
      }
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    result.errors.push(`Transaction failed: ${message}`);
  }

  return result;
}

export async function pushMeetingToCalendar(
  tenantId: string,
  meetingId: string,
  providerType: 'google' | 'outlook'
): Promise<string | null> {
  const integration = await getIntegrationConfig(tenantId, providerType);
  if (!integration) throw new Error('Calendar integration not configured');

  const config = integration.config as Record<string, unknown>;
  let accessToken = config.accessToken as string;

  // Refresh if needed
  if (config.expiresAt && new Date(config.expiresAt as string) < new Date()) {
    const provider = getProvider(providerType);
    const tokens = await provider.refreshToken(config.refreshToken as string);
    accessToken = tokens.accessToken;
  }

  const [meeting] = await withTenantDb(tenantId, NO_USER_SENTINEL, async (tx) =>
    tx
      .select()
      .from(meetings)
      .where(and(eq(meetings.id, meetingId), eq(meetings.tenantId, tenantId)))
      .limit(1));

  if (!meeting) throw new Error('Meeting not found');

  const provider = getProvider(providerType);
  const event: CalendarEvent = {
    externalId: meeting.externalId || undefined,
    title: meeting.title,
    description: meeting.description || undefined,
    startTime: meeting.startTime,
    endTime: meeting.endTime || undefined,
    location: meeting.location || undefined,
    meetingUrl: meeting.meetingUrl || undefined,
  };

  let externalId: string;
  if (meeting.externalId) {
    await provider.updateEvent(accessToken, meeting.externalId, event);
    externalId = meeting.externalId;
  } else {
    externalId = await provider.createEvent(accessToken, event);
  }

  // Update meeting with sync info
  await withTenantDb(tenantId, NO_USER_SENTINEL, async (tx) =>
    tx
      .update(meetings)
      .set({
        externalId,
        syncProvider: providerType,
        syncDirection: 'outbound',
        syncedAt: new Date(),
      })
      .where(eq(meetings.id, meetingId)));

  return externalId;
}

/**
 * The calendar this workspace has connected, if any.
 *
 * Reuses the single-provider lookup instead of a new query: a workspace has at
 * most one calendar integration in practice, and Google wins when both exist
 * because that is the order the settings page lists them.
 */
export async function getConnectedCalendarProvider(tenantId: string): Promise<'google' | 'outlook' | null> {
  if (await getIntegrationConfig(tenantId, 'google')) return 'google';
  if (await getIntegrationConfig(tenantId, 'outlook')) return 'outlook';
  return null;
}

/**
 * Mirror a meeting into the connected calendar.
 * No-op when no calendar is connected; returns whether a push happened.
 * Errors are left to the caller so the meeting write itself never fails.
 */
export async function syncMeetingToCalendar(tenantId: string, meetingId: string): Promise<boolean> {
  const providerType = await getConnectedCalendarProvider(tenantId);
  if (!providerType) return false;
  await pushMeetingToCalendar(tenantId, meetingId, providerType);
  return true;
}

/**
 * Delete a meeting's external calendar event, if it has one, and clear the
 * sync columns. No-op for meetings that were never pushed.
 */
export async function removeMeetingFromCalendar(tenantId: string, meetingId: string): Promise<boolean> {
  const [meeting] = await withTenantDb(tenantId, NO_USER_SENTINEL, async (tx) =>
    tx
      .select({ externalId: meetings.externalId, syncProvider: meetings.syncProvider })
      .from(meetings)
      .where(and(eq(meetings.id, meetingId), eq(meetings.tenantId, tenantId)))
      .limit(1));

  if (!meeting?.externalId || !meeting.syncProvider) return false;
  const providerType = meeting.syncProvider as 'google' | 'outlook';
  const integration = await getIntegrationConfig(tenantId, providerType);
  if (!integration) return false;

  const config = integration.config as Record<string, unknown>;
  let accessToken = config.accessToken as string;
  if (config.expiresAt && new Date(config.expiresAt as string) < new Date()) {
    const tokens = await getProvider(providerType).refreshToken(config.refreshToken as string);
    accessToken = tokens.accessToken;
  }

  await getProvider(providerType).deleteEvent(accessToken, meeting.externalId);

  await withTenantDb(tenantId, NO_USER_SENTINEL, async (tx) =>
    tx
      .update(meetings)
      .set({ externalId: null, syncProvider: null, syncDirection: null, syncedAt: null, updatedAt: new Date() })
      .where(eq(meetings.id, meetingId)));

  return true;
}
