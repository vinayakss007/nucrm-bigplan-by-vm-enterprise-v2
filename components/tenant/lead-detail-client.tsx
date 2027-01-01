/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import {
  Target, Mail, Phone, Building2, MapPin, Globe, Contact,
  User, Clock, DollarSign, Briefcase, TrendingUp, Star, Edit, Trash2,
  MoreHorizontal, ChevronDown, CheckCircle, XCircle, RotateCcw, Zap, Archive,
  ArrowLeft, Activity, FileText, MessageSquare, BarChart3, Award,
  Copy, ExternalLink, Plus
} from 'lucide-react';
import { cn, formatDate, formatCurrency, apiFetch, goBackOr } from '@/lib/utils';
import { openExternalUrl } from '@/lib/sanitize';
import { fetchJsonOrThrow, fetchJsonSafe, expectedVersion } from '@/lib/fetch-json';
import { showSaveError } from '@/components/shared/record-conflict-toast';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import toast from 'react-hot-toast';
import { promptLeadConverted } from '@/components/tenant/next-step-prompts';
import { useWorkspaceCurrency } from '@/hooks/use-workspace-currency';

const PIPELINE_CONFIG = {
  new: { label: 'New Lead', color: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300', icon: Star },
  contacted: { label: 'Contacted', color: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400', icon: Phone },
  qualified: { label: 'Qualified', color: 'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-400', icon: CheckCircle },
  unqualified: { label: 'Unqualified', color: 'bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400', icon: XCircle },
  converted: { label: 'Converted', color: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400', icon: Zap },
  lost: { label: 'Lost', color: 'bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400', icon: Archive },
  nurturing: { label: 'Nurturing', color: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400', icon: RotateCcw },
};

const LIFECYCLE_STAGES = {
  visitor: { label: 'Visitor', icon: Target },
  lead: { label: 'Lead', icon: Target },
  marketing_qualified_lead: { label: 'MQL', icon: Star },
  sales_qualified_lead: { label: 'SQL', icon: CheckCircle },
  opportunity: { label: 'Opportunity', icon: TrendingUp },
  customer: { label: 'Customer', icon: Zap },
  evangelist: { label: 'Evangelist', icon: Award },
};

const AUTHORITY_LEVELS = {
  decision_maker: { label: 'Decision Maker', color: 'text-emerald-600' },
  influencer: { label: 'Influencer', color: 'text-blue-600' },
  user: { label: 'User', color: 'text-gray-600' },
  unknown: { label: 'Unknown', color: 'text-muted-foreground' },
};

interface TeamMemberOpt { user_id: string; full_name: string; email?: string }

export interface Lead {
  id: string; first_name?: string; last_name?: string; email?: string; phone?: string;
  title?: string; company_name?: string; company_industry?: string; company_size?: string; company_website?: string;
  budget?: number | string; budget_currency?: string; authority_level?: string; need_description?: string;
  timeline?: string; timeline_target_date?: string; lead_status?: string; lifecycle_stage?: string;
  lead_source?: string; score?: number; assigned_name?: string; assigned_to?: string; linkedin_url?: string;
  country?: string; city?: string; tags?: string[]; notes?: string; created_at?: string; last_activity_at?: string;
  requested_product_name?: string; requested_service_name?: string; team_name?: string;
  updated_at?: string | Date; // optimistic-lock token sent back on save (H3 audit)
}

export interface Activity { id: string; description?: string; performed_at?: string; performed_by_name?: string }
export interface RelatedContact { id: string; first_name?: string; last_name?: string; email?: string }

export interface FollowUp {
  id: string;
  title?: string;
  description?: string | null;
  due_date?: string | Date | null;
  status?: string | null;
  completed_at?: string | Date | null;
  assignee_name?: string | null;
}

interface Props {
  lead: Lead;
  activities: Activity[];
  relatedContacts: RelatedContact[];
  teamMembers: TeamMemberOpt[];
  followUps?: FollowUp[];
  followUpsLoadFailed?: boolean;
  tenantId: string;
  userId: string;
}

export default function LeadDetailClient({ lead, activities, relatedContacts, teamMembers, followUps = [], followUpsLoadFailed = false }: Props) {
  const workspaceCurrency = useWorkspaceCurrency(); // CRM amounts in the workspace currency, not USD
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<'overview' | 'activities' | 'notes'>('overview');
  const [showEdit, setShowEdit] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [editForm, setEditForm] = useState({
    first_name: lead.first_name ?? '',
    last_name: lead.last_name ?? '',
    email: lead.email ?? '',
    phone: lead.phone ?? '',
    title: lead.title ?? '',
    company_name: lead.company_name ?? '',
  });
  const [showAddNote, setShowAddNote] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [noteSaving, setNoteSaving] = useState(false);
  const [showAddActivity, setShowAddActivity] = useState(false);
  const [activityDraft, setActivityDraft] = useState({ type: 'call', description: '' });
  const [activitySaving, setActivitySaving] = useState(false);
  const [editingBant, setEditingBant] = useState(false);
  const [bantSaving, setBantSaving] = useState(false);
  const [bantDraft, setBantDraft] = useState({
    budget: lead.budget ?? '',
    budget_currency: lead.budget_currency ?? 'USD',
    authority_level: lead.authority_level ?? 'unknown',
    need_description: lead.need_description ?? '',
    timeline: lead.timeline ?? '',
    timeline_target_date: lead.timeline_target_date
      ? String(lead.timeline_target_date).slice(0, 10)
      : '',
  });

  const saveBant = async () => {
    setBantSaving(true);
    try {
      // #3408: a refused PATCH can no longer close the editor as if it landed.
      await fetchJsonOrThrow(`/api/tenant/leads/${lead.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          budget: bantDraft.budget === '' ? null : bantDraft.budget,
          budget_currency: bantDraft.budget_currency || null,
          authority_level: bantDraft.authority_level || null,
          need_description: bantDraft.need_description || null,
          timeline: bantDraft.timeline || null,
          timeline_target_date: bantDraft.timeline_target_date || null,
          ...expectedVersion(lead.updated_at),
        }),
      });
      toast.success('Discovery updated');
      setEditingBant(false);
      router.refresh();
    } catch (err) {
      showSaveError(err, 'Failed to update');
    }
    setBantSaving(false);
  };

  const openEdit = () => {
    setEditForm({
      first_name: lead.first_name ?? '',
      last_name: lead.last_name ?? '',
      email: lead.email ?? '',
      phone: lead.phone ?? '',
      title: lead.title ?? '',
      company_name: lead.company_name ?? '',
    });
    setShowEdit(true);
  };

  const saveEdit = async () => {
    setEditSaving(true);
    try {
      await fetchJsonOrThrow(`/api/tenant/leads/${lead.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...editForm, ...expectedVersion(lead.updated_at) }),
      });
      toast.success('Lead updated');
      setShowEdit(false);
      router.refresh();
    } catch (err) { showSaveError(err, 'Failed to update lead'); } finally {
      setEditSaving(false);
    }
  };

  const saveNote = async () => {
    const text = noteText.trim();
    if (!text) return;
    setNoteSaving(true);
    try {
      // The Notes tab renders leads.notes, so append to it (with a stamp)
      // instead of writing an activity the tab would never show.
      const stamped = `[${new Date().toLocaleString()}] ${text}`;
      const nextNotes = lead.notes ? `${lead.notes}\n\n${stamped}` : stamped;
      await fetchJsonOrThrow(`/api/tenant/leads/${lead.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notes: nextNotes, ...expectedVersion(lead.updated_at) }),
      });
      toast.success('Note added');
      setNoteText('');
      setShowAddNote(false);
      router.refresh();
    } catch (err) {
      showSaveError(err, 'Failed to add note');
    } finally {
      setNoteSaving(false);
    }
  };

  const saveActivity = async () => {
    const description = activityDraft.description.trim();
    if (!description) return;
    setActivitySaving(true);
    try {
      await fetchJsonOrThrow('/api/tenant/activities', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: activityDraft.type, description, lead_id: lead.id }),
      });
      toast.success('Activity logged');
      setActivityDraft({ type: 'call', description: '' });
      setShowAddActivity(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : 'Failed to log activity');
    } finally {
      setActivitySaving(false);
    }
  };

  const [showConvert, setShowConvert] = useState(false);
  const [converting, setConverting] = useState(false);
  const [convertDraft, setConvertDraft] = useState({ create_deal: false, deal_title: '', deal_value: '', pipeline_id: '', stage_id: '' });
  const [pipelinesData, setPipelinesData] = useState<Array<{ id: string; name: string; stages?: Array<{ id: string; name: string }> }>>([]);
  const [pipelinesError, setPipelinesError] = useState(false);

  // Fetch pipelines for convert dialog
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    fetchJsonSafe('/api/tenant/pipelines', { signal }).then(result => {
      if (signal.aborted) return;
      if (result.status === 'ok') { const d = result.data as { data?: typeof pipelinesData; pipelines?: typeof pipelinesData } | typeof pipelinesData; setPipelinesData(Array.isArray(d) ? d : (d.data ?? d.pipelines ?? [])); setPipelinesError(false); }
      else setPipelinesError(true);
    });
    return () => controller.abort();
  }, []);

  const submitConvert = async () => {
    setConverting(true);
    try {
      // #3408: kept raw deliberately — the 409 "already converted" body carries
      // contact_id, which the canonical helpers discard on a failed response.
      // It is pinned in scripts/client-fetch-ledger.json until that helper exists.
      const res = await apiFetch(`/api/tenant/leads/${lead.id}/convert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          create_deal: convertDraft.create_deal,
          deal_title: convertDraft.deal_title || null,
          deal_value: convertDraft.deal_value ? Number(convertDraft.deal_value) : 0,
          pipeline_id: convertDraft.pipeline_id || undefined,
          deal_stage: convertDraft.stage_id || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409) {
        toast.success('Lead already converted. Redirecting to contact...');
        router.push(`/tenant/contacts/${data.contact_id}`);
        return;
      }
      if (!res.ok) {
        toast.error(data.error || 'Conversion failed');
        return;
      }
      promptLeadConverted(data, (href) => router.push(href)); // toast with next steps, then the contact page
    } catch {
      toast.error('Conversion failed');
    } finally {
      setConverting(false);
      setShowConvert(false);
    }
  };

  const [showHandoff, setShowHandoff] = useState(false);
  const [handoffSaving, setHandoffSaving] = useState(false);
  const [handoffDraft, setHandoffDraft] = useState({ assigned_to: '', reason: '' });

  const submitHandoff = async () => {
    if (!handoffDraft.assigned_to) {
      toast.error('Pick a team member to hand off to');
      return;
    }
    setHandoffSaving(true);
    try {
      // #3408: a refused handoff throws with the server's reason.
      const data = await fetchJsonOrThrow<{ no_op?: boolean }>(`/api/tenant/leads/${lead.id}/assign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(handoffDraft),
      });
      if (data.no_op) {
        toast('Already assigned to that user', { icon: 'ℹ️' });
      } else {
        toast.success('Lead handed off');
      }
      setShowHandoff(false);
      setHandoffDraft({ assigned_to: '', reason: '' });
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : 'Handoff failed');
    } finally {
      setHandoffSaving(false);
    }
  };

  const statusConfig = PIPELINE_CONFIG[lead.lead_status as keyof typeof PIPELINE_CONFIG] || PIPELINE_CONFIG.new;
  const StatusIcon = statusConfig.icon;
  const lifecycleConfig = LIFECYCLE_STAGES[lead.lifecycle_stage as keyof typeof LIFECYCLE_STAGES];

  const updateLeadStatus = async (newStatus: string) => {
    try {
      // #3408: a refused status change cannot toast success.
      await fetchJsonOrThrow(`/api/tenant/leads/${lead.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lead_status: newStatus, ...expectedVersion(lead.updated_at) }),
      });
      toast.success('Status updated');
      router.refresh();
    } catch (err) {
      showSaveError(err, 'Failed to update status');
    }
  };

  const deleteLead = async () => {
    await confirmThen(`Delete lead "${lead.first_name} ${lead.last_name}"?`, async () => {
      // #3408: a refused delete can no longer navigate as if it landed.
      await fetchJsonOrThrow(`/api/tenant/leads/${lead.id}`, { method: 'DELETE' });
      toast.success('Lead deleted');
      router.push('/tenant/leads');
    });
  };

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    toast.success(`${label} copied to clipboard`);
  };

  const _ScoreBadge = ({ score }: { score: number }) => {
    const color = score >= 70 ? 'text-emerald-600 bg-emerald-50' : score >= 40 ? 'text-amber-600 bg-amber-50' : 'text-gray-600 bg-gray-50';
    return (
      <div className={cn('flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-semibold', color)}>
        <Star className={cn('w-4 h-4', score >= 70 ? 'fill-emerald-600' : score >= 40 ? 'fill-amber-600' : '')} />
        Lead Score: {score}/100
      </div>
    );
  };

  return (
    <div className="max-w-[1600px] mx-auto space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-4">
          <Button variant="outline" size="sm" onClick={() => goBackOr('/tenant/leads')}>
            <ArrowLeft className="w-4 h-4 mr-2" />
            Back
          </Button>
          <div className="flex items-center gap-4">
            <div className="w-16 h-16 rounded-full bg-gradient-to-br from-violet-500 to-indigo-600 flex items-center justify-center text-white text-2xl font-bold shadow-lg">
              {lead.first_name?.charAt(0)}{lead.last_name?.charAt(0)}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <h1 className="text-2xl font-bold break-words min-w-0">{lead.first_name} {lead.last_name}</h1>
                <Badge variant="secondary" className="text-xs">
                  {lead.title || 'No title'}
                </Badge>
              </div>
              <div className="flex items-center gap-2 mt-1 text-sm text-muted-foreground">
                {lead.company_name && (
                  <span className="flex items-center gap-1">
                    <Building2 className="w-3.5 h-3.5" />
                    {lead.company_name}
                  </span>
                )}
                {lead.assigned_name && (
                  <span className="flex items-center gap-1">
                    <User className="w-3.5 h-3.5" />
                    {lead.assigned_name}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline">
                <StatusIcon className="w-4 h-4 mr-2" />
                {statusConfig.label}
                <ChevronDown className="w-3 h-3 ml-1" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {Object.entries(PIPELINE_CONFIG).map(([key, config]) => (
                <DropdownMenuItem key={key} onClick={() => updateLeadStatus(key)}>
                  <config.icon className="w-4 h-4 mr-2" />
                  {config.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="outline" onClick={openEdit}>
            <Edit className="w-4 h-4 mr-2" />
            Edit
          </Button>
          <Button variant="default" onClick={() => setShowConvert(true)} title="Convert this lead to a contact">
            <Zap className="w-4 h-4 mr-2" />
            Convert
          </Button>
          <Button variant="outline" onClick={() => setShowHandoff(true)} title="Hand this lead off to another team member">
            <User className="w-4 h-4 mr-2" />
            Hand off
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" aria-label={`Lead actions for ${lead.first_name ?? ''} ${lead.last_name ?? ''}`.trim()}>
                <MoreHorizontal className="w-4 h-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => copyToClipboard(lead.email ?? '', 'Email')}>
                <Copy className="w-4 h-4 mr-2" />
                Copy Email
              </DropdownMenuItem>
              {lead.linkedin_url && (
                <DropdownMenuItem onClick={() => openExternalUrl(lead.linkedin_url)}>
                  <Contact className="w-4 h-4 mr-2" />
                  View LinkedIn
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={deleteLead} className="text-red-600">
                <Trash2 className="w-4 h-4 mr-2" />
                Delete Lead
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Stats Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="admin-card p-4">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-violet-100 dark:bg-violet-900/30">
              <Star className="w-5 h-5 text-violet-600 dark:text-violet-400" />
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Lead Score</p>
              <p className="text-lg font-bold">{lead.score || 0}</p>
            </div>
          </div>
        </div>
        <div className="admin-card p-4">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-emerald-100 dark:bg-emerald-900/30">
              <DollarSign className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Budget</p>
              <p className="text-lg font-bold">{lead.budget ? formatCurrency(lead.budget, lead.budget_currency ?? workspaceCurrency) : 'Not set'}</p>
            </div>
          </div>
        </div>
        <div className="admin-card p-4">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-blue-100 dark:bg-blue-900/30">
              <Briefcase className="w-5 h-5 text-blue-600 dark:text-blue-400" />
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Authority</p>
              <p className={cn('text-sm font-semibold', AUTHORITY_LEVELS[lead.authority_level as keyof typeof AUTHORITY_LEVELS]?.color)}>
                {AUTHORITY_LEVELS[lead.authority_level as keyof typeof AUTHORITY_LEVELS]?.label}
              </p>
            </div>
          </div>
        </div>
        <div className="admin-card p-4">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-amber-100 dark:bg-amber-900/30">
              <Clock className="w-5 h-5 text-amber-600 dark:text-amber-400" />
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Timeline</p>
              <p className="text-sm font-semibold">{lead.timeline || 'Not set'}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-border overflow-x-auto">
        <button data-tab="overview"
          onClick={() => setActiveTab('overview')}
          className={cn(
            'px-4 py-2 text-sm font-medium transition-colors border-b-2 shrink-0 whitespace-nowrap',
            activeTab === 'overview'
              ? 'border-violet-600 text-violet-600'
              : 'border-transparent text-muted-foreground hover:text-foreground'
          )}
        >
          Overview
        </button>
        <button data-tab="activities"
          onClick={() => setActiveTab('activities')}
          className={cn(
            'px-4 py-2 text-sm font-medium transition-colors border-b-2 shrink-0 whitespace-nowrap',
            activeTab === 'activities'
              ? 'border-violet-600 text-violet-600'
              : 'border-transparent text-muted-foreground hover:text-foreground'
          )}
        >
          Conversation ({activities.length})
        </button>
        <button data-tab="notes"
          onClick={() => setActiveTab('notes')}
          className={cn(
            'px-4 py-2 text-sm font-medium transition-colors border-b-2 shrink-0 whitespace-nowrap',
            activeTab === 'notes'
              ? 'border-violet-600 text-violet-600'
              : 'border-transparent text-muted-foreground hover:text-foreground'
          )}
        >
          Notes
        </button>
      </div>

      {/* Tab Content */}
      {activeTab === 'overview' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Basic Information */}
          <div className="admin-card p-6 space-y-4">
            <h3 className="font-semibold flex items-center gap-2">
              <User className="w-4 h-4" />
              Basic Information
            </h3>
            <div className="space-y-3">
              <div>
                <p className="text-xs text-muted-foreground">Full Name</p>
                <p className="text-sm font-medium">{lead.first_name} {lead.last_name}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Email</p>
                <div className="flex items-center gap-2">
                  <Mail className="w-3.5 h-3.5 text-muted-foreground" />
                  <a href={`mailto:${lead.email}`} className="text-sm text-violet-600 hover:underline">
                    {lead.email}
                  </a>
                   <button onClick={() => copyToClipboard(lead.email ?? '', 'Email')} aria-label="Copy email address" className="text-muted-foreground hover:text-foreground">
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              {lead.phone && (
                <div>
                  <p className="text-xs text-muted-foreground">Phone</p>
                  <div className="flex items-center gap-2">
                    <Phone className="w-3.5 h-3.5 text-muted-foreground" />
                    <a href={`tel:${lead.phone}`} className="text-sm text-violet-600 hover:underline">
                      {lead.phone}
                    </a>
                  </div>
                </div>
              )}
              {lead.title && (
                <div>
                  <p className="text-xs text-muted-foreground">Job Title</p>
                  <p className="text-sm">{lead.title}</p>
                </div>
              )}
              {lifecycleConfig && (
                <div>
                  <p className="text-xs text-muted-foreground">Lifecycle Stage</p>
                  <Badge variant="secondary">
                    <lifecycleConfig.icon className="w-3 h-3 mr-1" />
                    {lifecycleConfig.label}
                  </Badge>
                </div>
              )}
            </div>
          </div>

          {/* Company Information */}
          <div className="admin-card p-6 space-y-4">
            <h3 className="font-semibold flex items-center gap-2">
              <Building2 className="w-4 h-4" />
              Company Information
            </h3>
            <div className="space-y-3">
              {lead.company_name && (
                <div>
                  <p className="text-xs text-muted-foreground">Company Name</p>
                  <p className="text-sm font-medium">{lead.company_name}</p>
                </div>
              )}
              {lead.company_industry && (
                <div>
                  <p className="text-xs text-muted-foreground">Industry</p>
                  <p className="text-sm">{lead.company_industry}</p>
                </div>
              )}
              {lead.company_size && (
                <div>
                  <p className="text-xs text-muted-foreground">Company Size</p>
                  <p className="text-sm">{lead.company_size}</p>
                </div>
              )}
              {lead.company_website && (
                <div>
                  <p className="text-xs text-muted-foreground">Website</p>
                  <a href={lead.company_website} target="_blank" rel="noopener noreferrer" className="text-sm text-violet-600 hover:underline flex items-center gap-1">
                    <Globe className="w-3.5 h-3.5" />
                    {lead.company_website}
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              )}
            </div>
          </div>

          {/* Request & Ownership (WF-02/WF-04) */}
          {(lead.requested_product_name || lead.requested_service_name || lead.team_name) && (
            <div className="admin-card p-6 space-y-4">
              <h3 className="font-semibold flex items-center gap-2">
                <Briefcase className="w-4 h-4" />
                Request &amp; Ownership
              </h3>
              <div className="space-y-3">
                {lead.requested_product_name && (
                  <div>
                    <p className="text-xs text-muted-foreground">Requested product</p>
                    <p className="text-sm font-medium">{lead.requested_product_name}</p>
                  </div>
                )}
                {lead.requested_service_name && (
                  <div>
                    <p className="text-xs text-muted-foreground">Requested service</p>
                    <p className="text-sm font-medium">{lead.requested_service_name}</p>
                  </div>
                )}
                {lead.team_name && (
                  <div>
                    <p className="text-xs text-muted-foreground">Owning team</p>
                    <p className="text-sm font-medium">{lead.team_name}</p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* BANT Qualification */}
          <div className="admin-card p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold flex items-center gap-2">
                <BarChart3 className="w-4 h-4" />
                BANT Qualification
              </h3>
              {!editingBant ? (
                <Button size="sm" variant="outline" onClick={() => setEditingBant(true)}>
                  <Edit className="w-3.5 h-3.5 mr-1.5" />Edit
                </Button>
              ) : (
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" disabled={bantSaving} onClick={() => {
                    setEditingBant(false);
                    setBantDraft({
                      budget: lead.budget ?? '',
                      budget_currency: lead.budget_currency ?? 'USD',
                      authority_level: lead.authority_level ?? 'unknown',
                      need_description: lead.need_description ?? '',
                      timeline: lead.timeline ?? '',
                      timeline_target_date: lead.timeline_target_date
                        ? String(lead.timeline_target_date).slice(0, 10)
                        : '',
                    });
                  }}>Cancel</Button>
                  <Button size="sm" disabled={bantSaving} onClick={() => void saveBant()}>
                    {bantSaving ? 'Saving…' : 'Save'}
                  </Button>
                </div>
              )}
            </div>
            {!editingBant ? (
              <div className="space-y-3">
                {lead.budget && (
                  <div>
                    <p className="text-xs text-muted-foreground">Budget</p>
                    <p className="text-sm font-medium">{formatCurrency(lead.budget, lead.budget_currency ?? workspaceCurrency)}</p>
                  </div>
                )}
                <div>
                  <p className="text-xs text-muted-foreground">Authority Level</p>
                  <p className={cn('text-sm font-semibold', AUTHORITY_LEVELS[lead.authority_level as keyof typeof AUTHORITY_LEVELS]?.color)}>
                    {AUTHORITY_LEVELS[lead.authority_level as keyof typeof AUTHORITY_LEVELS]?.label}
                  </p>
                </div>
                {lead.need_description && (
                  <div>
                    <p className="text-xs text-muted-foreground">Need</p>
                    <p className="text-sm whitespace-pre-wrap">{lead.need_description}</p>
                  </div>
                )}
                {lead.timeline && (
                  <div>
                    <p className="text-xs text-muted-foreground">Timeline</p>
                    <p className="text-sm">{lead.timeline}</p>
                  </div>
                )}
                {lead.timeline_target_date && (
                  <div>
                    <p className="text-xs text-muted-foreground">Target date</p>
                    <p className="text-sm">{formatDate(lead.timeline_target_date)}</p>
                  </div>
                )}
                {!lead.budget && !lead.authority_level && !lead.need_description && !lead.timeline && (
                  <p className="text-xs text-muted-foreground">No qualification info yet — click Edit to capture budget, authority, need and timeline.</p>
                )}
              </div>
            ) : (
              <div className="space-y-3 text-sm">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <label htmlFor="lead-budget" className="text-xs text-muted-foreground block mb-1">Budget</label>
                    <input id="lead-budget"
                      type="number"
                      step="0.01"
                      min="0"
                      placeholder="e.g. 50000"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40"
                      value={bantDraft.budget}
                      onChange={(e) => setBantDraft((p) => ({ ...p, budget: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label htmlFor="lead-currency" className="text-xs text-muted-foreground block mb-1">Currency</label>
                    <select id="lead-currency"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40"
                      value={bantDraft.budget_currency}
                      onChange={(e) => setBantDraft((p) => ({ ...p, budget_currency: e.target.value }))}
                    >
                      <option value="USD">USD</option>
                      <option value="EUR">EUR</option>
                      <option value="GBP">GBP</option>
                      <option value="INR">INR</option>
                      <option value="AUD">AUD</option>
                      <option value="CAD">CAD</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label htmlFor="lead-authority-level" className="text-xs text-muted-foreground block mb-1">Authority Level</label>
                  <select id="lead-authority-level"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40"
                    value={bantDraft.authority_level}
                    onChange={(e) => setBantDraft((p) => ({ ...p, authority_level: e.target.value }))}
                  >
                    <option value="unknown">Unknown</option>
                    <option value="user">User</option>
                    <option value="influencer">Influencer</option>
                    <option value="decision_maker">Decision Maker</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="lead-need-requirements" className="text-xs text-muted-foreground block mb-1">Need / Requirements</label>
                  <textarea id="lead-need-requirements"
                    rows={3}
                    placeholder="What does this client want? What problem are they solving?"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40"
                    value={bantDraft.need_description}
                    onChange={(e) => setBantDraft((p) => ({ ...p, need_description: e.target.value }))}
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="lead-timeline" className="text-xs text-muted-foreground block mb-1">Timeline</label>
                    <input id="lead-timeline"
                      type="text"
                      placeholder="e.g. Q3, Next month, ASAP"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40"
                      value={bantDraft.timeline}
                      onChange={(e) => setBantDraft((p) => ({ ...p, timeline: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label htmlFor="lead-target-date" className="text-xs text-muted-foreground block mb-1">Target date</label>
                    <input id="lead-target-date"
                      type="date"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40"
                      value={bantDraft.timeline_target_date}
                      onChange={(e) => setBantDraft((p) => ({ ...p, timeline_target_date: e.target.value }))}
                    />
                  </div>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  These fields are carried over to the contact + deal when this lead is converted, so the team always sees what the client wants.
                </p>
              </div>
            )}
          </div>

          {/* Additional Information */}
          <div className="admin-card p-6 space-y-4">
            <h3 className="font-semibold flex items-center gap-2">
              <FileText className="w-4 h-4" />
              Additional Information
            </h3>
            <div className="space-y-3">
              <div>
                <p className="text-xs text-muted-foreground">Lead Source</p>
                <Badge variant="secondary" className="capitalize">{lead.lead_source}</Badge>
              </div>
              {lead.country || lead.city ? (
                <div>
                  <p className="text-xs text-muted-foreground">Location</p>
                  <div className="flex items-center gap-1 text-sm">
                    <MapPin className="w-3.5 h-3.5 text-muted-foreground" />
                    {[lead.city, lead.country].filter(Boolean).join(', ')}
                  </div>
                </div>
              ) : null}
              {lead.linkedin_url && (
                <div>
                  <p className="text-xs text-muted-foreground">LinkedIn</p>
                  <a href={lead.linkedin_url} target="_blank" rel="noopener noreferrer" className="text-sm text-violet-600 hover:underline flex items-center gap-1">
                    <Contact className="w-3.5 h-3.5" />
                    View Profile
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              )}
              {lead.tags && lead.tags.length > 0 && (
                <div>
                  <p className="text-xs text-muted-foreground">Tags</p>
                  <div className="flex flex-wrap gap-1 mt-1">
                    {lead.tags.map((tag: string, i: number) => (
                      <Badge key={i} variant="outline" className="text-xs">{tag}</Badge>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'activities' && (
        <div className="admin-card">
          <div className="p-4 border-b border-border flex items-center justify-between">
            <h3 className="font-semibold">Activity Timeline</h3>
            <Button size="sm" onClick={() => setShowAddActivity(true)}>
              <Plus className="w-4 h-4 mr-2" />
              Add Activity
            </Button>
          </div>
          <div className="p-4">
            {activities.length === 0 ? (
              <div className="text-center py-12 text-muted-foreground">
                <Activity className="w-12 h-12 mx-auto mb-4 opacity-30" />
                <p>No activities yet</p>
              </div>
            ) : (
              <div className="space-y-4">
                {activities.map((activity) => (
                  <div key={activity.id} className="flex items-start gap-3">
                    <div className="p-2 rounded-full bg-muted">
                      <Activity className="w-4 h-4 text-muted-foreground" />
                    </div>
                    <div className="flex-1">
                      <p className="text-sm">{activity.description}</p>
                      <p className="text-xs text-muted-foreground mt-1">
                        {formatDate(activity.performed_at)} by {activity.performed_by_name || 'System'}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'notes' && (
        <div className="admin-card">
          <div className="p-4 border-b border-border flex items-center justify-between">
            <h3 className="font-semibold">Notes</h3>
            <Button size="sm" onClick={() => setShowAddNote(true)}>
              <Plus className="w-4 h-4 mr-2" />
              Add Note
            </Button>
          </div>
          <div className="p-4">
            {lead.notes ? (
              <p className="text-sm whitespace-pre-wrap">{String(lead.notes ?? '')}</p>
            ) : (
              <div className="text-center py-12 text-muted-foreground">
                <MessageSquare className="w-12 h-12 mx-auto mb-4 opacity-30" />
                <p>No notes yet</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Follow-ups (#1815) */}
      <div className="admin-card p-4">
        <h3 className="font-semibold mb-4 flex items-center gap-2">
          <Clock className="w-4 h-4" /> Follow-ups
          {!followUpsLoadFailed && <span className="text-xs font-normal text-muted-foreground">
            ({followUps.filter(f => f.status !== 'completed' && f.status !== 'done' && !f.completed_at).length} open)
          </span>}
        </h3>
        {followUpsLoadFailed ? (
          <p role="alert" className="text-sm text-amber-700 dark:text-amber-300">Follow-ups could not be loaded, so they are not shown here. Reload the page to try again.</p>
        ) : followUps.length === 0 ? (
          <p className="text-sm text-muted-foreground">No follow-ups scheduled for this lead.</p>
        ) : (
          <div className="space-y-2">
            {followUps.map((f) => {
              const done = f.status === 'completed' || f.status === 'done' || !!f.completed_at;
              const overdue = !done && f.due_date && new Date(f.due_date) < new Date();
              return (
                <div key={String(f.id)} className="flex items-center gap-3 p-3 rounded-lg border border-border">
                  <div className={cn('shrink-0', done ? 'text-emerald-600' : overdue ? 'text-red-600' : 'text-muted-foreground')}>
                    {done ? <CheckCircle className="w-4 h-4" /> : <Clock className="w-4 h-4" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className={cn('text-sm font-medium', done && 'line-through text-muted-foreground')}>{f.title}</p>
                    {f.description && <p className="text-xs text-muted-foreground truncate">{f.description}</p>}
                    <div className="flex items-center gap-2 mt-0.5">
                      <span className={cn('text-[11px] font-semibold px-1.5 py-0.5 rounded-full capitalize',
                        done ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400'
                             : overdue ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
                                       : 'bg-muted text-muted-foreground')}>
                        {done ? 'done' : overdue ? 'overdue' : (f.status || 'pending')}
                      </span>
                      {f.assignee_name && <span className="text-xs text-muted-foreground">· {f.assignee_name}</span>}
                    </div>
                  </div>
                  {f.due_date && (
                    <span className={cn('text-xs shrink-0', overdue ? 'text-red-600 font-medium' : 'text-muted-foreground')}>
                      {formatDate(f.due_date)}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Related Contacts */}
      {relatedContacts.length > 0 && (
        <div className="admin-card p-4">
          <h3 className="font-semibold mb-4">Related Contacts</h3>
          <div className="space-y-2">
            {relatedContacts.map((contact) => (
              <div
                key={String(contact.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(ev)=>{if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();router.push(`/tenant/contacts/${contact.id}`);}}}
                className="flex items-center justify-between p-3 rounded-lg border border-border hover:bg-accent cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
                onClick={() => router.push(`/tenant/contacts/${contact.id}`)}
              >
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-full bg-gradient-to-br from-blue-500 to-cyan-500 flex items-center justify-center text-white text-xs font-bold">
                    {getInitials(contact)}
                  </div>
                  <div>
                    <p className="text-sm font-medium">{String(contact.first_name ?? '')} {String(contact.last_name ?? '')}</p>
                    <p className="text-xs text-muted-foreground">{String(contact.email ?? '')}</p>
                  </div>
                </div>
                <ExternalLink className="w-4 h-4 text-muted-foreground" />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Convert dialog */}
      {showConvert && (
        <Dialog open={showConvert} onOpenChange={(open) => { if (!open && !converting) setShowConvert(false); }}>
          <DialogContent className="admin-card max-w-md p-6 gap-0">
            <DialogHeader className="mb-4">
              <DialogTitle className="font-semibold flex items-center gap-2">
                <Zap className="w-4 h-4" />
                Convert lead to contact
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                This will create a contact from this lead and mark the lead as converted.
                BANT discovery fields will be carried over automatically.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <label className="flex items-center gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  className="w-4 h-4 rounded border-border accent-violet-600"
                  checked={convertDraft.create_deal}
                  onChange={(e) => setConvertDraft((p) => ({ ...p, create_deal: e.target.checked }))}
                  disabled={converting}
                />
                <span className="text-sm font-medium">Create a deal from this lead</span>
              </label>
              {convertDraft.create_deal && (
                <div className="space-y-3 pl-7">
                  <div>
                    <label htmlFor="lead-deal-title-optional" className="text-xs font-semibold text-muted-foreground block mb-1">
                      Deal title <span className="font-normal">(optional)</span>
                    </label>
                    <input id="lead-deal-title-optional"
                      type="text"
                      className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40"
                      placeholder="e.g. ACME Corp — Q3 Proposal"
                      value={convertDraft.deal_title}
                      onChange={(e) => setConvertDraft((p) => ({ ...p, deal_title: e.target.value }))}
                      disabled={converting}
                    />
                  </div>
                  <div>
                    <label htmlFor="lead-deal-value-optional" className="text-xs font-semibold text-muted-foreground block mb-1">
                      Deal value <span className="font-normal">(optional)</span>
                    </label>
                    <input id="lead-deal-value-optional"
                      type="number"
                      min="0"
                      step="0.01"
                      className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40"
                      placeholder="e.g. 50000"
                      value={convertDraft.deal_value}
                      onChange={(e) => setConvertDraft((p) => ({ ...p, deal_value: e.target.value }))}
                      disabled={converting}
                    />
                  </div>
                  {(pipelinesData.length > 0 || pipelinesError) && (
                    <div>
                      <label htmlFor="lead-pipelineserror-pipeline-options-could-not-be" className="text-xs font-semibold text-muted-foreground block mb-1" role={pipelinesError ? 'alert' : undefined}>{pipelinesError ? 'Pipeline options could not be loaded — the default will be used.' : 'Pipeline'}</label>
                      <select id="lead-pipelineserror-pipeline-options-could-not-be"
                        className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm"
                        value={convertDraft.pipeline_id}
                        onChange={(e) => setConvertDraft((p) => ({ ...p, pipeline_id: e.target.value, stage_id: '' }))}
                        disabled={converting}
                      >
                        <option value="">Default Pipeline</option>
                        {pipelinesData.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                    </div>
                  )}
                  {convertDraft.pipeline_id && (() => {
                    const selectedPipeline = pipelinesData.find(p => p.id === convertDraft.pipeline_id);
                    const stages = selectedPipeline?.stages ?? [];
                    return stages.length > 0 ? (
                      <div>
                        <label htmlFor="lead-stage" className="text-xs font-semibold text-muted-foreground block mb-1">Stage</label>
                        <select id="lead-stage"
                          className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm"
                          value={convertDraft.stage_id}
                          onChange={(e) => setConvertDraft((p) => ({ ...p, stage_id: e.target.value }))}
                          disabled={converting}
                        >
                          <option value="">First Stage</option>
                          {stages.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </select>
                      </div>
                    ) : null;
                  })()}
                </div>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <Button variant="outline" size="sm" disabled={converting} onClick={() => setShowConvert(false)}>
                  Cancel
                </Button>
                <Button size="sm" disabled={converting} onClick={() => void submitConvert()}>
                  {converting ? 'Converting…' : 'Convert'}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* Handoff dialog */}
      {showHandoff && (
        <Dialog open={showHandoff} onOpenChange={(open) => { if (!open && !handoffSaving) setShowHandoff(false); }}>
          <DialogContent className="admin-card max-w-md p-6 gap-0">
            <DialogHeader className="mb-4">
              <DialogTitle className="font-semibold flex items-center gap-2">
                <User className="w-4 h-4" />
                Hand off lead
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                Reassign this lead to another team member. The handoff is logged on the contact's
                activity timeline so the next person sees the full history.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <div>
                <label htmlFor="lead-hand-off-to" className="text-xs font-semibold text-muted-foreground block mb-1">
                  Hand off to
                </label>
                <select id="lead-hand-off-to"
                  className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40"
                  value={handoffDraft.assigned_to}
                  onChange={(e) => setHandoffDraft((p) => ({ ...p, assigned_to: e.target.value }))}
                  disabled={handoffSaving}
                >
                  <option value="">Select team member…</option>
                  {teamMembers
                    .filter((m) => m.user_id !== lead.assigned_to)
                    .map((m) => (
                      <option key={m.user_id} value={m.user_id}>
                        {m.full_name || m.email}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label htmlFor="lead-reason-handoff-notes-optional-but-recommende" className="text-xs font-semibold text-muted-foreground block mb-1">
                  Reason / handoff notes <span className="font-normal">(optional, but recommended)</span>
                </label>
                <textarea id="lead-reason-handoff-notes-optional-but-recommende"
                  className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40"
                  rows={3}
                  placeholder="e.g. Handing over for the demo on Tuesday — they're keen on the Pro tier."
                  value={handoffDraft.reason}
                  onChange={(e) => setHandoffDraft((p) => ({ ...p, reason: e.target.value }))}
                  disabled={handoffSaving}
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={handoffSaving}
                  onClick={() => setShowHandoff(false)}
                >
                  Cancel
                </Button>
                <Button
                  size="sm"
                  disabled={handoffSaving || !handoffDraft.assigned_to}
                  onClick={() => void submitHandoff()}
                >
                  {handoffSaving ? 'Handing off…' : 'Hand off'}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}
      {/* Edit lead dialog */}
      <Dialog open={showEdit} onOpenChange={(open) => { if (!editSaving) setShowEdit(open); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit lead</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="lead-edit-first" className="text-xs font-semibold text-muted-foreground block mb-1">First name</label>
                <input id="lead-edit-first" className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40" value={editForm.first_name} onChange={(e) => setEditForm((f) => ({ ...f, first_name: e.target.value }))} />
              </div>
              <div>
                <label htmlFor="lead-edit-last" className="text-xs font-semibold text-muted-foreground block mb-1">Last name</label>
                <input id="lead-edit-last" className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40" value={editForm.last_name} onChange={(e) => setEditForm((f) => ({ ...f, last_name: e.target.value }))} />
              </div>
            </div>
            <div>
              <label htmlFor="lead-edit-email" className="text-xs font-semibold text-muted-foreground block mb-1">Email</label>
              <input id="lead-edit-email" type="email" className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40" value={editForm.email} onChange={(e) => setEditForm((f) => ({ ...f, email: e.target.value }))} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="lead-edit-phone" className="text-xs font-semibold text-muted-foreground block mb-1">Phone</label>
                <input id="lead-edit-phone" className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40" value={editForm.phone} onChange={(e) => setEditForm((f) => ({ ...f, phone: e.target.value }))} />
              </div>
              <div>
                <label htmlFor="lead-edit-title" className="text-xs font-semibold text-muted-foreground block mb-1">Job title</label>
                <input id="lead-edit-title" className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40" value={editForm.title} onChange={(e) => setEditForm((f) => ({ ...f, title: e.target.value }))} />
              </div>
            </div>
            <div>
              <label htmlFor="lead-edit-company" className="text-xs font-semibold text-muted-foreground block mb-1">Company</label>
              <input id="lead-edit-company" className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40" value={editForm.company_name} onChange={(e) => setEditForm((f) => ({ ...f, company_name: e.target.value }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" disabled={editSaving} onClick={() => setShowEdit(false)}>Cancel</Button>
            <Button size="sm" disabled={editSaving} onClick={() => void saveEdit()}>{editSaving ? 'Saving…' : 'Save'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add note dialog */}
      <Dialog open={showAddNote} onOpenChange={(open) => { if (!noteSaving) setShowAddNote(open); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add note</DialogTitle>
          </DialogHeader>
          <div>
            <label htmlFor="lead-note" className="text-xs font-semibold text-muted-foreground block mb-1">Note</label>
            <textarea id="lead-note" rows={5} className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40" placeholder="What happened?" value={noteText} onChange={(e) => setNoteText(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" disabled={noteSaving} onClick={() => setShowAddNote(false)}>Cancel</Button>
            <Button size="sm" disabled={noteSaving || !noteText.trim()} onClick={() => void saveNote()}>{noteSaving ? 'Saving…' : 'Add note'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add activity dialog */}
      <Dialog open={showAddActivity} onOpenChange={(open) => { if (!activitySaving) setShowAddActivity(open); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Log activity</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label htmlFor="lead-activity-type" className="text-xs font-semibold text-muted-foreground block mb-1">Type</label>
              <select id="lead-activity-type" className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm" value={activityDraft.type} onChange={(e) => setActivityDraft((d) => ({ ...d, type: e.target.value }))}>
                <option value="call">Call</option>
                <option value="email">Email</option>
                <option value="meeting">Meeting</option>
                <option value="note">Note</option>
              </select>
            </div>
            <div>
              <label htmlFor="lead-activity-description" className="text-xs font-semibold text-muted-foreground block mb-1">Description</label>
              <textarea id="lead-activity-description" rows={4} className="w-full px-3 py-2 rounded-lg border border-border bg-transparent text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40" placeholder="e.g. Called about pricing — wants a demo next week." value={activityDraft.description} onChange={(e) => setActivityDraft((d) => ({ ...d, description: e.target.value }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" disabled={activitySaving} onClick={() => setShowAddActivity(false)}>Cancel</Button>
            <Button size="sm" disabled={activitySaving || !activityDraft.description.trim()} onClick={() => void saveActivity()}>{activitySaving ? 'Saving…' : 'Log activity'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function getInitials(contact: { first_name?: string; last_name?: string }) {
  return (contact.first_name?.charAt(0) || '') + (contact.last_name?.charAt(0) || '');
}
