/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState } from 'react';
import { useApiQuery } from '@/lib/query/client';
import { ShieldX } from 'lucide-react';
import InlineErrorState from '@/components/shared/inline-error-state';

type Tab = 'field-permissions' | 'record-permissions' | 'approval-rules';

interface FieldPermission {
  id: string;
  roleId: string;
  roleName: string;
  entityType: string;
  fieldName: string;
  access: 'read' | 'write' | 'none';
}

interface RecordPermission {
  id: string;
  roleId: string;
  roleName: string;
  entityType: string;
  accessLevel: string;
}

interface ApprovalRule {
  id: string;
  name: string;
  entityType: string;
  conditions: Record<string, unknown>;
  approvers: string[];
  isActive: boolean;
}

export default function RBACSettingsPage() {
  const [activeTab, setActiveTab] = useState<Tab>('field-permissions');
  const [message] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // #1328: reads via TanStack Query (were parallel raw fetch + useEffect).
  // #2872: each read now also hands back its own `refetch`, because the retry a
  // refused refresh needs has to re-run the read that was refused and not one of
  // the other two.
  const {
    data: fpData, isLoading: fpLoading, error: fpError, refetch: refetchFp,
  } = useApiQuery<{ data?: FieldPermission[] }>(
    ['tenant', 'rbac', 'field-permissions'],
    '/api/tenant/rbac/field-permissions',
    { retry: false },
  );
  const {
    data: rpData, isLoading: rpLoading, error: rpError, refetch: refetchRp,
  } = useApiQuery<{ data?: RecordPermission[] }>(
    ['tenant', 'rbac', 'record-permissions'],
    '/api/tenant/rbac/record-permissions',
    { retry: false },
  );
  const {
    data: arData, isLoading: arLoading, error: arError, refetch: refetchAr,
  } = useApiQuery<{ data?: ApprovalRule[] }>(
    ['tenant', 'rbac', 'approval-rules'],
    '/api/tenant/rbac/approval-rules',
    { retry: false },
  );
  const { data: meData, isLoading: meLoading } = useApiQuery<{ is_admin?: boolean }>(['tenant', 'me'], '/api/tenant/me');
  const fieldPermissions: FieldPermission[] = fpData?.data ?? [];
  const recordPermissions: RecordPermission[] = rpData?.data ?? [];
  const approvalRules: ApprovalRule[] = arData?.data ?? [];

  // #2872: three reads, and each tab judged its own by one error flag. TanStack Query
  // keeps `data` when a revalidation of a read that already succeeded fails, so
  // `error ?` alone made "answered, then refused" look exactly like "never answered" —
  // and the other way round too: with rows in hand the refusal went unmentioned, while
  // a last read that legitimately held nothing got the outage card. `failed` is the
  // outage #2597 pinned; `stale` keeps the list and says it is the last read.
  // The status code and the words "endpoint"/"route" belong in `…Reason` (server
  // internals from `ApiQueryError.message`), never in the operator's banner copy below.
  const fpFailed = Boolean(fpError) && !fpData;
  const fpStale = Boolean(fpError) && Boolean(fpData);
  const fpReason = fpError?.message || 'no response from the server';
  const rpFailed = Boolean(rpError) && !rpData;
  const rpStale = Boolean(rpError) && Boolean(rpData);
  const rpReason = rpError?.message || 'no response from the server';
  const arFailed = Boolean(arError) && !arData;
  const arStale = Boolean(arError) && Boolean(arData);
  const arReason = arError?.message || 'no response from the server';

  // #2872: this was `fpLoading || rpLoading || arLoading` gating a whole-page
  // `Loading RBAC settings…` return, so two reads that had answered were replaced by a
  // spinner because the third had not — the tab navigation gone with them, and a read
  // that hangs is indistinguishable from a page that failed. Each tab now waits on its
  // own read only.
  const tabs: { id: Tab; label: string }[] = [
    { id: 'field-permissions', label: 'Field Permissions' },
    { id: 'record-permissions', label: 'Record Permissions' },
    { id: 'approval-rules', label: 'Approval Rules' },
  ];

  // #5021: every /api/tenant/rbac/* write answers 403 to non-admins; gate the page.
  if (meLoading) return <div className="flex items-center justify-center h-64"><div className="w-6 h-6 border-2 border-violet-500 border-t-transparent rounded-full animate-spin" /></div>;
  if (!meData?.is_admin) return (
    <div className="flex flex-col items-center justify-center py-24 gap-3 text-center">
      <ShieldX className="w-10 h-10 text-muted-foreground/40" />
      <p className="font-medium">Admin access required</p>
      <p className="text-sm text-muted-foreground">Only administrators can manage RBAC rules.</p>
    </div>
  );

  return (
    <div className="max-w-3xl space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Access Control (RBAC)</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Configure granular field-level permissions, record access rules, and approval workflows.
        </p>
      </div>

      {message && (
        <div className={`rounded-md p-3 text-sm ${message.type === 'success' ? 'bg-green-50 text-green-700 dark:bg-green-900/20 dark:text-green-300' : 'bg-red-50 text-red-700 dark:bg-red-900/20 dark:text-red-300'}`}>
          {message.text}
        </div>
      )}

      {/* Tab Navigation */}
      <div className="border-b border-border gap-x-6 overflow-x-auto">
        <nav className="-mb-px flex min-w-max gap-x-6">
          {tabs.map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`whitespace-nowrap border-b-2 px-1 py-3 text-sm font-medium ${
                activeTab === tab.id
                  ? 'border-violet-500 text-violet-600 dark:text-violet-400'
                  : 'border-transparent text-muted-foreground hover:border-gray-300 dark:hover:border-gray-600 hover:text-gray-700 dark:hover:text-gray-300'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </div>

      {/* Field Permissions Tab */}
      {activeTab === 'field-permissions' && (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Control which roles can read or write specific fields on each entity type.
          </p>
          {/* The refused refresh sits ABOVE the rows it did not replace (#2872). */}
          {fpStale && (
            <InlineErrorState
              message={`Could not refresh, so the field-level grants below are the last read: ${fpReason}. A field a role was just given or denied is not reflected here.`}
              onRetry={() => void refetchFp()}
            />
          )}
          {fpLoading ? (
            <p className="text-sm text-muted-foreground">Loading field permissions…</p>
          ) : fpFailed ? (
            // #2597: a read that never answered is not an empty matrix. This sentence
            // is pinned by tests/unit/rbac-tab-error-state-2597.test.tsx.
            <InlineErrorState
              message={`Failed to load field permissions: ${fpReason}`}
              onRetry={() => void refetchFp()}
            />
          ) : fieldPermissions.length > 0 ? (
            <div className="overflow-hidden rounded-lg border border-border">
              <div className="overflow-x-auto">
                <table className="min-w-[640px] divide-y divide-border">
                  <thead className="bg-muted">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground">
                        Role
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground">
                        Entity
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground">
                        Field
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground">
                        Access
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {fieldPermissions.map((fp) => (
                      <tr key={fp.id}>
                        <td className="px-4 py-3 text-sm text-foreground">{fp.roleName}</td>
                        <td className="px-4 py-3 text-sm text-muted-foreground">
                          {fp.entityType}
                        </td>
                        <td className="px-4 py-3 text-sm text-muted-foreground">
                          {fp.fieldName}
                        </td>
                        <td className="px-4 py-3 text-sm">
                          <span
                            className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                              fp.access === "write"
                                ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400"
                                : fp.access === "read"
                                  ? "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400"
                                  : "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400"
                            }`}
                          >
                            {fp.access}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-gray-300 p-6 sm:p-8 text-center dark:border-gray-600">
              <p className="text-sm text-muted-foreground">
                No field permissions configured yet. Field permissions allow you to restrict which fields
                each role can see or edit.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Record Permissions Tab */}
      {activeTab === 'record-permissions' && (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Share a single record with a role. Ownership rules come from the role's view_all
            permission; a grant here is an explicit exception for one record, not a team-wide rule.
          </p>
          {rpStale && (
            <InlineErrorState
              message={`Could not refresh, so the record access rules below are the last read: ${rpReason}. A rule you just added or removed is not reflected here.`}
              onRetry={() => void refetchRp()}
            />
          )}
          {rpLoading ? (
            <p className="text-sm text-muted-foreground">Loading record permissions…</p>
          ) : rpFailed ? (
            // #2597: pinned by tests/unit/rbac-tab-error-state-2597.test.tsx.
            <InlineErrorState
              message={`Failed to load record permissions: ${rpReason}`}
              onRetry={() => void refetchRp()}
            />
          ) : recordPermissions.length > 0 ? (
            <div className="overflow-hidden rounded-lg border border-border">
              <div className="overflow-x-auto">
                <table className="min-w-[640px] divide-y divide-border">
                  <thead className="bg-muted">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground">
                        Role
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground">
                        Entity
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground">
                        Access Level
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {recordPermissions.map((rp) => (
                      <tr key={rp.id}>
                        <td className="px-4 py-3 text-sm text-foreground">{rp.roleName}</td>
                        <td className="px-4 py-3 text-sm text-muted-foreground">
                          {rp.entityType}
                        </td>
                        <td className="px-4 py-3 text-sm text-muted-foreground capitalize">
                          {rp.accessLevel}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-gray-300 p-6 sm:p-8 text-center dark:border-gray-600">
              <p className="text-sm text-muted-foreground">
                No record permissions configured yet. A grant lets one role see one record
                it would otherwise be restricted from by ownership.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Approval Rules Tab */}
      {activeTab === 'approval-rules' && (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Configure approval workflows that require manager sign-off before changes take effect.
          </p>
          {arStale && (
            <InlineErrorState
              message={`Could not refresh, so the approval rules below are the last read: ${arReason}. A rule just created, edited or switched off is not reflected here.`}
              onRetry={() => void refetchAr()}
            />
          )}
          {arLoading ? (
            <p className="text-sm text-muted-foreground">Loading approval rules…</p>
          ) : arFailed ? (
            // #2597: GET /api/tenant/rbac/approval-rules now exists and answers 200
            // with [], so an empty list really does mean "none configured" — the 404
            // that used to masquerade as an empty state is gone. This arm still matters:
            // a refusal (or a stale read after one) must not be reported as "none".
            // The wording is pinned by tests/unit/rbac-tab-error-state-2597.test.tsx,
            // which asserts the reason (and its status code) reaches the operator;
            // only the tail that said "endpoint responded successfully" was moved to
            // #2872 rule #3's operator wording.
            <InlineErrorState
              message={`Failed to load approval rules: ${arReason}. An empty list would say none are configured; this says the read never came back.`}
              onRetry={() => void refetchAr()}
            />
          ) : approvalRules.length > 0 ? (
            <div className="space-y-3">
              {approvalRules.map(rule => (
                <div key={rule.id} className="rounded-lg border border-gray-200 p-4 dark:border-gray-700">
                  <div className="flex items-center justify-between">
                    <h4 className="text-sm font-medium text-foreground">{rule.name}</h4>
                    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                      rule.isActive ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' : 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400'
                    }`}>
                      {rule.isActive ? 'Active' : 'Inactive'}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Entity: {rule.entityType} | Approvers: {rule.approvers.length}
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-gray-300 p-6 sm:p-8 text-center dark:border-gray-600">
              <p className="text-sm text-muted-foreground">
                No approval rules configured yet. Approval rules require specific actions to be
                approved before they take effect (e.g., deals above a certain value).
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
