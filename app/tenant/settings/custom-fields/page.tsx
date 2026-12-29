/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import {
  Plus,
  Trash2,
  Edit2,
  Settings,
  Check,
  Eye,
  Loader2,
  Search,
  Tag,
  Database,
  Lightbulb,
  Code,
} from 'lucide-react';
import { confirmThen } from '@/components/ui/confirm-dialog';
import InlineErrorState from '@/components/shared/inline-error-state';
import toast from 'react-hot-toast';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useSettingsIdentity } from '@/components/tenant/settings/settings-identity';

// ── Types ────────────────────────────────────────────────────────────────────

interface CustomField {
  id: string;
  entity_type: string;
  fieldKey: string;
  fieldLabel: string;
  fieldType: string;
  fieldOptions?: string[];
  isRequired: boolean;
  isSearchable: boolean;
  isCalculated: boolean;
  formula?: string;
  defaultValue?: string;
  displayOrder: number;
  createdAt: string;
}

interface Feature {
  id: string;
  feature_name: string;
  description?: string;
  version: string;
  enabled: boolean;
  metadata_keys: string[];
  entities: string[];
  requires_tables: string[];
  registered_at: string;
}

interface FieldFormData {
  fieldId?: string;
  fieldKey: string;
  fieldLabel: string;
  fieldType: string;
  fieldOptions?: string[];
  isRequired: boolean;
  isSearchable: boolean;
  isCalculated: boolean;
  formula?: string;
  defaultValue?: string;
  displayOrder: number;
}

// ── Main Page ────────────────────────────────────────────────────────────────

export default function TenantCustomFields() {
  const queryClient = useQueryClient();
  // #5021: creating, editing and deleting a field definition all need settings.manage.
  const { can, ready } = useSettingsIdentity();
  const canManage = !ready || can('settings.manage');
  const [entityType, setEntityType] = useState('contact');
  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingField, setEditingField] = useState<CustomField | null>(null);
  const [showPreview, setShowPreview] = useState(false);

  // #1328: load fields (per entityType) + features via TanStack Query
  // (was raw fetch + useEffect). The list URL depends on the active tab, so
  // entityType is part of the query key.
  const { data: fieldsData, isLoading: loading, error: fieldsError, refetch } = useApiQuery<{ fields?: CustomField[] }>(
    ['tenant', 'custom-fields', entityType],
    `/api/tenant/custom-fields?entityType=${entityType}`,
  );
  const { data: featuresData, error: featuresError, refetch: refetchFeatures } = useApiQuery<{ features?: Feature[] }>(
    ['tenant', 'custom-fields', 'features'],
    '/api/tenant/custom-fields?action=features',
    { retry: false },
  );

  const fields: CustomField[] = fieldsData?.fields ?? [];
  const features: Feature[] = featuresData?.features ?? [];

  const reloadFields = () =>
    queryClient.invalidateQueries({ queryKey: ['tenant', 'custom-fields', entityType] });

  const createMutation = useMutation({
    mutationFn: async (fieldData: FieldFormData) => {
      const data = await fetchJsonOrThrow<{ field?: unknown }>('/api/tenant/custom-fields', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entityType, ...fieldData }),
      });
      if (!data.field) throw new Error('Failed to create field');
    },
    onSuccess: () => { setShowAddModal(false); reloadFields(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to create field'),
  });

  const updateMutation = useMutation({
    mutationFn: async (fieldData: FieldFormData) => {
      if (!editingField) throw new Error('No field selected');
      const data = await fetchJsonOrThrow<{ field?: unknown }>('/api/tenant/custom-fields', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fieldId: editingField.id, ...fieldData }),
      });
      if (!data.field) throw new Error('Failed to update field');
    },
    onSuccess: () => { setShowEditModal(false); setEditingField(null); reloadFields(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to update field'),
  });

  const deleteMutation = useMutation({
    mutationFn: async (fieldId: string) => {
      await fetchJsonOrThrow(`/api/tenant/custom-fields?fieldId=${fieldId}`, { method: 'DELETE' });
    },
    onSuccess: () => reloadFields(),
    onError: (e: Error) => toast.error(e.message || 'Failed to delete field'),
  });

  const handleCreate = (fieldData: FieldFormData) => createMutation.mutate(fieldData);

  const handleUpdate = (fieldData: FieldFormData) => {
    if (!editingField) return;
    updateMutation.mutate(fieldData);
  };

  const handleDelete = async (fieldId: string) => {
    const field = fields?.find(f => f.id === fieldId);
    await confirmThen(`Delete custom field "${field?.fieldLabel || fieldId}"?`, async () => {
      deleteMutation.mutate(fieldId);
    });
  };

  const ENTITY_TYPES = [
    { value: 'contact', label: 'Contacts', icon: '👤' },
    { value: 'deal', label: 'Deals', icon: '💰' },
    { value: 'company', label: 'Companies', icon: '🏢' },
    { value: 'lead', label: 'Leads', icon: '🎯' },
    { value: 'task', label: 'Tasks', icon: '✅' },
  ];

  const FIELD_TYPES = [
    { value: 'text', label: 'Text', example: 'Any text value' },
    { value: 'number', label: 'Number', example: '42, 3.14' },
    { value: 'date', label: 'Date', example: '2026-04-07' },
    { value: 'select', label: 'Dropdown', example: 'Pick one option' },
    { value: 'multiselect', label: 'Multi-Select', example: 'Pick multiple' },
    { value: 'boolean', label: 'Yes/No', example: 'true / false' },
    { value: 'url', label: 'URL', example: 'https://example.com' },
    { value: 'email', label: 'Email', example: 'user@example.com' },
    { value: 'phone', label: 'Phone', example: '+1-555-0123' },
    { value: 'currency', label: 'Currency', example: '$1,000.00' },
  ];

  return (
    <div className="dark bg-background text-foreground rounded-xl min-h-full p-6 mx-auto space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-white flex items-center gap-2">
          <Settings className="w-7 h-7 text-cyan-400" />
          Custom Fields
        </h1>
        <p className="text-gray-400 mt-1">
          Add fields to any entity — no code changes, no database migrations
        </p>
      </div>

      {/* Entity Type Tabs */}
      <div className="flex gap-1 bg-gray-900 p-1 rounded-lg w-fit max-w-full overflow-x-auto">
        {ENTITY_TYPES.map(et => (
          <button
            key={et.value}
            onClick={() => setEntityType(et.value)}
            className={`px-4 py-2 rounded-md text-sm font-medium flex items-center gap-2 transition-colors shrink-0 whitespace-nowrap ${
              entityType === et.value
                ? 'bg-cyan-600 text-white'
                : 'text-gray-400 hover:text-white hover:bg-gray-800'
            }`}
          >
            <span>{et.icon}</span>
            {et.label}
          </button>
        ))}
      </div>

      {/* Info Banner */}
      <div className="bg-cyan-900/20 border border-cyan-800/50 rounded-xl p-4 flex items-start gap-3">
        <Lightbulb className="w-5 h-5 text-cyan-400 mt-0.5 shrink-0" />
        <div>
          <h3 className="text-cyan-300 font-medium">Dynamic Schema — Zero Migrations</h3>
          <p className="text-cyan-400/80 text-sm mt-1">
            Custom fields are stored in a JSONB column. Adding new fields is instant — no <code className="bg-cyan-900/50 px-1.5 py-0.5 rounded">ALTER TABLE</code> needed.
            Values are preserved even if you delete a field definition.
          </p>
        </div>
      </div>

      {/* Fields List */}
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-white">
          {ENTITY_TYPES.find(e => e.value === entityType)?.icon} {ENTITY_TYPES.find(e => e.value === entityType)?.label} — Custom Fields ({fieldsError ? '—' : fields.length})
        </h2>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowPreview(!showPreview)}
            className="px-3 py-2 text-sm bg-gray-800 hover:bg-gray-700 rounded-lg flex items-center gap-1.5"
          >
            <Eye className="w-4 h-4" />
            Preview Data
          </button>
          {canManage && (
            <button
              onClick={() => setShowAddModal(true)}
              className="px-3 py-2 text-sm bg-cyan-600 hover:bg-cyan-700 rounded-lg flex items-center gap-1.5 text-white font-medium"
            >
              <Plus className="w-4 h-4" />
              Add Field
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="w-6 h-6 animate-spin text-cyan-500" />
        </div>
      ) : fieldsError ? (
        <div className="py-6">
          <InlineErrorState
            message={`Failed to load custom fields: ${fieldsError.message || 'no response from the server'}`}
            onRetry={refetch}
          />
        </div>
      ) : fields.length === 0 ? (
        <div className="text-center py-16 bg-gray-900 rounded-xl border border-gray-800">
          <Tag className="w-12 h-12 text-gray-600 mx-auto mb-4" />
          <p className="text-gray-400 text-lg">No custom fields yet</p>
          <p className="text-gray-500 text-sm mt-1">Click "Add Field" to create your first custom field</p>
        </div>
      ) : (
        <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-x-auto">
          <table className="w-full min-w-[640px]">
            <thead>
              <tr className="border-b border-gray-800">
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Order</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Label</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Key</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Type</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Mode</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Required</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Searchable</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-800/50">
              {fields.map((field, _i) => (
                <tr key={field.id} className="hover:bg-gray-800/30">
                  <td className="px-4 py-3 text-sm text-gray-500 w-16">{field.displayOrder}</td>
                  <td className="px-4 py-3 text-sm font-medium text-white">{field.fieldLabel}</td>
                  <td className="px-4 py-3">
                    <code className="px-2 py-0.5 bg-gray-800 rounded text-xs text-cyan-300 font-mono">
                      {field.fieldKey}
                    </code>
                  </td>
                  <td className="px-4 py-3">
                    <span className="px-2 py-0.5 bg-gray-800 text-gray-300 rounded text-xs capitalize">
                      {field.fieldType}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    {field.isCalculated ? (
                      <span className="px-2 py-0.5 bg-purple-900/50 text-purple-300 border border-purple-700 rounded text-[11px] font-bold uppercase tracking-wider">
                        Formula
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 bg-gray-800 text-gray-500 rounded text-[11px] font-bold uppercase tracking-wider">
                        Manual
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {field.isRequired ? (
                      <Check className="w-4 h-4 text-green-400" />
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {field.isSearchable ? (
                      <Search className="w-4 h-4 text-blue-400" />
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {canManage && <div className="flex items-center gap-1">
                      <button
                        onClick={() => { setEditingField(field); setShowEditModal(true); }}
                        className="p-1.5 hover:bg-gray-700 rounded"
                        title="Edit"
                      >
                        <Edit2 className="w-4 h-4 text-blue-400" />
                      </button>
                      <button
                        onClick={() => handleDelete(field.id)}
                        className="p-1.5 hover:bg-gray-700 rounded"
                        title="Delete"
                      >
                        <Trash2 className="w-4 h-4 text-red-400" />
                      </button>
                    </div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Active Features */}
      {featuresError ? <div className="p-3"><InlineErrorState message="Active Features could not be loaded — an empty list here would be a lie." onRetry={() => void refetchFeatures()} /></div> : features.length > 0 && (
        <div className="bg-gray-900 border border-gray-800 rounded-xl p-5">
          <h3 className="text-sm font-medium text-gray-400 mb-3 flex items-center gap-2">
            <Database className="w-4 h-4" />
            Active Features (auto-registered)
          </h3>
          <div className="flex flex-wrap gap-2">
            {features.filter(f => f.enabled).map(feature => (
              <div key={feature.id} className="px-3 py-2 bg-gray-800 rounded-lg text-sm flex items-center gap-2">
                <Code className="w-3.5 h-3.5 text-purple-400" />
                <span className="text-white">{feature.feature_name}</span>
                <span className="text-gray-500">v{feature.version}</span>
                {feature.metadata_keys.length > 0 && (
                  <span className="text-gray-600">· {feature.metadata_keys.length} keys</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Add Modal ─────────────────────────────────────────────────────── */}
      {showAddModal && (
        <FieldFormModal
          mode="add"
          fieldTypes={FIELD_TYPES}
          onClose={() => setShowAddModal(false)}
          onSubmit={handleCreate}
        />
      )}

      {/* ── Edit Modal ────────────────────────────────────────────────────── */}
      {showEditModal && editingField && (
        <FieldFormModal
          mode="edit"
          field={editingField}
          fieldTypes={FIELD_TYPES}
          onClose={() => { setShowEditModal(false); setEditingField(null); }}
          onSubmit={handleUpdate}
        />
      )}

      {/* ── Preview Modal ─────────────────────────────────────────────────── */}
      <Dialog open={showPreview} onOpenChange={(open) => { if (!open) setShowPreview(false); }}>
        <DialogContent className="bg-gray-900 border-gray-700 max-h-[80vh] overflow-y-auto p-6 gap-0">
            <DialogHeader>
              <DialogTitle className="text-lg font-semibold text-white flex items-center gap-2">
                <Eye className="w-5 h-5 text-cyan-400" />
                How Custom Fields Work
              </DialogTitle>
            </DialogHeader>

            <div className="space-y-4 text-sm text-gray-300">
              <div className="bg-gray-800 rounded-lg p-4 space-y-2">
                <p className="text-white font-medium">1. You define a field:</p>
                <pre className="text-xs text-cyan-300">
{`POST /api/tenant/custom-fields
{
  "entityType": "contact",
  "fieldKey": "linkedin_url",
  "fieldLabel": "LinkedIn Profile",
  "fieldType": "url"
}`}
                </pre>
              </div>

              <div className="bg-gray-800 rounded-lg p-4 space-y-2">
                <p className="text-white font-medium">2. Set a value (auto-stored in JSONB):</p>
                <pre className="text-xs text-green-300">
{`POST /api/tenant/custom-fields?action=set-value
{
  "entityType": "contact",
  "entityId": "abc-123",
  "fieldKey": "linkedin_url",
  "value": "https://linkedin.com/in/john"
}`}
                </pre>
              </div>

              <div className="bg-gray-800 rounded-lg p-4 space-y-2">
                <p className="text-white font-medium">3. Register a feature (no migrations!):</p>
                <pre className="text-xs text-purple-300">
{`POST /api/tenant/custom-fields?action=register-feature
{
  "featureName": "ai_scoring",
  "metadataKeys": ["ai_score", "ai_sentiment"],
  "entities": ["contact", "lead"]
}`}
                </pre>
              </div>

              <div className="bg-amber-900/20 border border-amber-800/50 rounded-lg p-3">
                <p className="text-amber-300">
                  <strong>Key point:</strong> All custom data is stored in the <code className="bg-amber-900/50 px-1.5 rounded">metadata</code> JSONB column.
                  No <code className="bg-amber-900/50 px-1.5 rounded">ALTER TABLE</code>. No migration files. No schema conflicts.
                </p>
              </div>
            </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Field Form Modal ─────────────────────────────────────────────────────────

function FieldFormModal({ mode, field, fieldTypes, onClose, onSubmit }: {
  mode: 'add' | 'edit';
  field?: CustomField;
  fieldTypes: { value: string; label: string; example: string }[];
  onClose: () => void;
  onSubmit: (data: FieldFormData) => void;
}) {
  const [fieldKey, setFieldKey] = useState(field?.fieldKey || '');
  const [fieldLabel, setFieldLabel] = useState(field?.fieldLabel || '');
  const [fieldType, setFieldType] = useState(field?.fieldType || 'text');
  const [isRequired, setIsRequired] = useState(field?.isRequired || false);
  const [isSearchable, setIsSearchable] = useState(field?.isSearchable !== false);
  const [isCalculated, setIsCalculated] = useState(field?.isCalculated || false);
  const [formula, setFormula] = useState(field?.formula || '');
  const [defaultValue, _setDefaultValue] = useState(field?.defaultValue || '');
  const [displayOrder, setDisplayOrder] = useState(field?.displayOrder || 0);
  const [optionsText, setOptionsText] = useState(
    field?.fieldOptions ? field.fieldOptions.join('\n') : ''
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const fieldOptions = (fieldType === 'select' || fieldType === 'multiselect')
      ? optionsText.split('\n').filter(o => o.trim())
      : undefined;

    // #1342: validate before POST.
    const normalizedKey = fieldKey.replace(/[^a-z0-9_]/gi, '_').toLowerCase();
    if (!fieldLabel.trim()) {
      toast.error('Field label is required');
      return;
    }
    if (!normalizedKey || normalizedKey.replace(/_/g, '') === '') {
      toast.error('Field key must contain at least one letter or number');
      return;
    }
    if ((fieldType === 'select' || fieldType === 'multiselect') && (!fieldOptions || fieldOptions.length === 0)) {
      toast.error('Add at least one option for a select field');
      return;
    }
    if (isCalculated && !formula.trim()) {
      toast.error('A calculated field requires a formula');
      return;
    }

    onSubmit({
      ...(mode === 'edit' ? { fieldId: field?.id } : {}),
      fieldKey: normalizedKey,
      fieldLabel,
      fieldType,
      fieldOptions,
      isRequired,
      isSearchable,
      isCalculated,
      formula: isCalculated ? formula : undefined,
      defaultValue: defaultValue || undefined,
      displayOrder,
    });
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="bg-gray-900 border-gray-700 max-w-lg p-6 gap-0">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold text-white">
            {mode === 'add' ? 'Add Custom Field' : 'Edit Custom Field'}
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="col-span-2 sm:col-span-1">
              <label htmlFor="cf-field-label" className="text-sm text-gray-400 block mb-1">Field Label *</label>
              <input id="cf-field-label"
                type="text"
                value={fieldLabel}
                onChange={(e) => setFieldLabel(e.target.value)}
                placeholder="e.g. LinkedIn Profile"
                className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
                required
              />
            </div>
            <div className="col-span-2 sm:col-span-1">
              <label htmlFor="cf-field-key" className="text-sm text-gray-400 block mb-1">Field Key *</label>
              <input id="cf-field-key"
                type="text"
                value={fieldKey}
                onChange={(e) => setFieldKey(e.target.value)}
                placeholder="e.g. linkedin_url"
                className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white font-mono text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="cf-field-type" className="text-sm text-gray-400 block mb-1">Field Type</label>
              <select id="cf-field-type"
                value={fieldType}
                onChange={(e) => setFieldType(e.target.value)}
                className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
              >
                {fieldTypes.map(ft => (
                  <option key={ft.value} value={ft.value}>{ft.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="cf-display-order" className="text-sm text-gray-400 block mb-1">Display Order</label>
              <input id="cf-display-order"
                type="number"
                value={displayOrder}
                onChange={(e) => setDisplayOrder(parseInt(e.target.value) || 0)}
                className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
              />
            </div>
          </div>

          <div className="p-4 bg-gray-950/50 border border-gray-800 rounded-xl space-y-3">
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isCalculated}
                  onChange={(e) => setIsCalculated(e.target.checked)}
                  className="w-4 h-4 rounded border-gray-600 text-purple-500 focus:ring-purple-500 bg-gray-800"
                />
                <span className="text-sm font-semibold text-purple-300">Calculated Field (Formula)</span>
              </label>
              <div className="px-2 py-0.5 bg-purple-900/30 text-purple-400 rounded text-[11px] font-bold uppercase">No-Code Logic</div>
            </div>

            {isCalculated ? (
              <div className="space-y-2 animate-in fade-in slide-in-from-top-2 duration-200">
                <textarea
                  aria-label="Formula"
                  value={formula}
                  onChange={(e) => setFormula(e.target.value)}
                  placeholder="e.g. {{value}} * 0.1 or {{first_name}} + ' ' + {{last_name}}"
                  className="w-full px-3 py-2 bg-gray-900 border border-purple-900/50 rounded-lg text-cyan-300 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-purple-500"
                  rows={2}
                />
                <p className="text-[11px] text-muted-foreground">
                  Use <code className="text-purple-400">{'{{field_key}}'}</code> to reference other fields. Supports math and strings.
                </p>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">Manual entry fields are editable by users in the CRM.</p>
            )}
          </div>

          {(fieldType === 'select' || fieldType === 'multiselect') && (
            <div>
              <label htmlFor="cf-options-one-per-line" className="text-sm text-gray-400 block mb-1">Options (one per line)</label>
              <textarea id="cf-options-one-per-line"
                value={optionsText}
                onChange={(e) => setOptionsText(e.target.value)}
                placeholder="Option 1&#10;Option 2"
                rows={3}
                className="w-full px-3 py-2 bg-gray-800 border border-gray-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
              />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={isRequired}
                onChange={(e) => setIsRequired(e.target.checked)}
                className="w-4 h-4 rounded border-gray-600 text-cyan-500 focus:ring-cyan-500 bg-gray-800"
              />
              <span className="text-sm text-gray-300">Required</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={isSearchable}
                onChange={(e) => setIsSearchable(e.target.checked)}
                className="w-4 h-4 rounded border-gray-600 text-cyan-500 focus:ring-cyan-500 bg-gray-800"
              />
              <span className="text-sm text-gray-300">Searchable</span>
            </label>
          </div>

          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 px-4 py-2.5 bg-gray-800 hover:bg-gray-700 rounded-lg text-white"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="flex-1 px-4 py-2.5 bg-cyan-600 hover:bg-cyan-700 rounded-lg text-white font-medium shadow-lg shadow-cyan-900/20"
            >
              {mode === 'add' ? 'Create Field' : 'Save Changes'}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
