/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import {
  LayoutDashboard, Users, Building2, TrendingUp, CheckSquare,
  BarChart3, Calendar, FileBarChart,
  UserCheck, Trash2, Book,
  LifeBuoy, FileText, ShoppingCart, FileSignature, RefreshCw, Library,
  Database, Upload, Workflow, MessageSquare, MessageCircle,
  Trophy, Wrench, Sparkles, ArrowRightLeft, Tag, Send, ShieldCheck, FolderKanban, Video, Activity, PieChart, Plug, Phone, Inbox,
  AtSign, Smartphone, ListTodo, AlarmClock, Kanban, Package, Mails, FormInput, LayoutTemplate, Eye,
  Receipt, Files, Signature, History, Blocks, Puzzle, Server, Shapes, Webhook, ScrollText, Archive, KeyRound, KeySquare,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { SETTINGS_HUB } from '@/lib/navigation/nav-doors';

export type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  shortcut?: string;
  exact?: boolean;
  perm?: string;
  adminOnly?: boolean;
  keywords?: string;
  /** Module ID that must be active for this item to appear. Omit = always visible. */
  module?: string;
  /**
   * Not a sidebar row. The page is reached from the tabs of the row with this
   * href (a merged "door"), or from the Settings hub when it is SETTINGS_HUB.
   * The item stays in the registry so ⌘K, the nav filter and saved pins still
   * find it, and its gates are unchanged.
   */
  via?: string;
};

export type NavSection = {
  id: string;
  label: string;
  items: NavItem[];
  defaultOpen?: boolean;
};

export { SETTINGS_HUB };

// ── Navigation taxonomy ───────────────────────────────────────
// Single source of truth. All filter / search / pin operations
// derive from this list. Grouped by job: about 30 rows, plus `via` entries
// that open as tabs of their door or from Settings (#4618, #4707).
export const NAV_SECTIONS: NavSection[] = [
  {
    id: 'home', label: 'Home', defaultOpen: true,
    items: [
      { href:'/tenant/dashboard', label:'Dashboard',  icon:LayoutDashboard, shortcut:'⌘1', exact:true, keywords:'home overview' },
      { href:'/tenant/inbox',     label:'Inbox',      icon:Inbox,           keywords:'email inbox mailbox sync threads messages', module:'email-sync' },
      { href:'/tenant/emails',    label:'Emails',     icon:AtSign,          keywords:'email compose send inbox', via:'/tenant/inbox' },
      { href:'/tenant/whatsapp',  label:'WhatsApp',   icon:MessageCircle,   keywords:'whatsapp inbox messages conversations', via:'/tenant/inbox' },
      { href:'/tenant/sms',       label:'SMS',        icon:Smartphone,      keywords:'text messages', module:'service-helpdesk', via:'/tenant/inbox' },
      { href:'/tenant/tasks',     label:'Tasks',      icon:CheckSquare,     shortcut:'⌘6', keywords:'todo activities next actions follow ups' },
      { href:'/tenant/next',      label:'Next Actions', icon:ListTodo,      keywords:'todo queue what next inbox attention', via:'/tenant/tasks' },
      { href:'/tenant/follow-ups', label:'Follow-Ups', icon:AlarmClock,     keywords:'follow up missed overdue reminders', via:'/tenant/tasks' },
      { href:'/tenant/activities', label:'Activities', icon:Activity,       keywords:'activity timeline history log', via:'/tenant/tasks' },
      { href:'/tenant/calls',     label:'Calls',      icon:Phone,           keywords:'call log recording notes', via:'/tenant/tasks' },
      { href:'/tenant/calendar',  label:'Calendar',   icon:Calendar,        keywords:'meetings events' },
      { href:'/tenant/meetings',  label:'Meetings',   icon:Video,           keywords:'meetings calls video conference', via:'/tenant/calendar' },
    ],
  },
  {
    id: 'sell', label: 'Sales', defaultOpen: true,
    items: [
      { href:'/tenant/leads',     label:'Leads',      icon:UserCheck,       shortcut:'⌘2', keywords:'prospects pipeline' },
      { href:'/tenant/contacts',  label:'Contacts',   icon:Users,           shortcut:'⌘3', keywords:'people customers' },
      { href:'/tenant/companies', label:'Companies',  icon:Building2,       shortcut:'⌘4', keywords:'accounts orgs' },
      { href:'/tenant/deals',     label:'Deals',      icon:TrendingUp,      shortcut:'⌘5', keywords:'opportunities pipeline' },
      { href:'/tenant/pipelines', label:'Pipelines',  icon:Kanban,          keywords:'stages funnel kanban', via:'/tenant/deals' },
      { href:'/tenant/quotes',    label:'Quotes',     icon:FileText,        perm:'quotes.view', keywords:'proposal estimate', module:'sales-quotes' },
      { href:'/tenant/offers',    label:'Offers',     icon:Send,            perm:'quotes.view', keywords:'buyer link accept decline public', module:'sales-quotes', via:'/tenant/quotes' },
      { href:'/tenant/products',  label:'Products',   icon:Package,         perm:'products.view', keywords:'catalog sku price book' },
      { href:'/tenant/services',  label:'Services',   icon:Wrench,          perm:'services.view', keywords:'offerings', via:'/tenant/products' },
    ],
  },
  {
    id: 'marketing', label: 'Marketing',
    items: [
      { href:'/tenant/segments',  label:'Segments',   icon:PieChart,        keywords:'segment audience filter group targeting' },
      { href:'/tenant/sequences', label:'Sequences',  icon:Mails,           keywords:'cadence drip email', module:'automation-pro' },
      { href:'/tenant/forms',     label:'Forms',      icon:FormInput,       keywords:'capture lead forms', module:'forms-builder' },
      { href:'/tenant/email-templates', label:'Email Templates', icon:LayoutTemplate, keywords:'snippets templates', module:'email-sync' },
      { href:'/tenant/visitors',  label:'Visitors',   icon:Eye,             keywords:'website traffic page views' },
    ],
  },
  {
    id: 'service', label: 'Service',
    items: [
      { href:'/tenant/tickets',   label:'Helpdesk',   icon:LifeBuoy,        keywords:'support tickets cases', module:'service-helpdesk' },
      { href:'/tenant/kb',        label:'Knowledge',  icon:Library,         keywords:'docs articles', module:'service-helpdesk' },
      { href:'/tenant/chat',      label:'Live Chat',  icon:MessageSquare,   keywords:'inbox messaging', module:'service-helpdesk' },
      { href:'/tenant/projects',  label:'Projects',   icon:FolderKanban,    keywords:'project milestone tracking delivery', module:'project-management' },
    ],
  },
  {
    id: 'finance', label: 'Finance',
    items: [
      { href:'/tenant/orders',        label:'Orders',        icon:ShoppingCart,  perm:'orders.view', keywords:'sales order' },
      { href:'/tenant/invoices',      label:'Invoices',      icon:Receipt,       perm:'invoices.view', keywords:'billing receipts' },
      { href:'/tenant/subscriptions', label:'Subscriptions', icon:RefreshCw,     perm:'subscriptions.view', keywords:'recurring mrr' },
      { href:'/tenant/contracts',     label:'Contracts',     icon:FileSignature, perm:'contracts.view', keywords:'agreements legal' },
      { href:'/tenant/documents',     label:'Documents',     icon:Files,         perm:'documents.view', keywords:'files folders templates e-signature' },
      { href:'/tenant/esignature',    label:'E-Signature',   icon:Signature,     perm:'contracts.view', keywords:'signing requests envelope', via:'/tenant/documents' },
    ],
  },
  {
    // #4707: the AI Hub is the only AI entry point. Its capability cards are
    // the doorway to every /tenant/ai subpage.
    id: 'automation', label: 'Automation',
    items: [
      { href:'/tenant/automation',      label:'Workflows',     icon:Workflow,    perm:'automations.view', keywords:'automation rules triggers runs', module:'automation-pro' },
      { href:'/tenant/automation/runs', label:'Run History',   icon:History,     perm:'automations.view', keywords:'runs executions logs failures history', via:'/tenant/automation' },
      { href:'/tenant/approvals',       label:'Approvals',     icon:ShieldCheck, keywords:'pending review approve reject', adminOnly:true },
      { href:'/tenant/ai',              label:'AI Hub',        icon:Sparkles,    keywords:'ai artificial intelligence draft scoring at-risk summarize lead warming', module:'ai-assistant' },
      { href:'/tenant/modules',         label:'Apps',          icon:Blocks,      keywords:'modules features toggles plugins integrations marketplace' },
      { href:'/tenant/integrations',    label:'Plugin Engine', icon:Plug,        keywords:'integrations connect api key service', adminOnly:true, via:'/tenant/modules' },
      { href:'/tenant/plugins',         label:'Plugins',       icon:Puzzle,      keywords:'extensions', via:'/tenant/modules' },
      { href:'/tenant/mcp',             label:'MCP Server',    icon:Server,      keywords:'mcp model context protocol ai agent claude cursor', module:'mcp-server', via:'/tenant/modules' },
      { href:'/docs',                   label:'Documentation', icon:Book,        keywords:'docs guide help api reference openapi' },
    ],
  },
  {
    id: 'insights', label: 'Insights',
    items: [
      { href:'/tenant/reports',         label:'Reports',         icon:FileBarChart, perm:'reports.view', keywords:'dashboards charts leaderboards' },
      { href:'/tenant/leaderboards',    label:'Leaderboards',    icon:Trophy,       keywords:'gamification ranking', via:'/tenant/reports' },
      { href:'/tenant/analytics',       label:'Analytics',       icon:BarChart3,    perm:'reports.view', keywords:'metrics insights', module:'analytics-pro' },
      { href:'/tenant/data-explorer',   label:'Data Explorer',   icon:Database,     keywords:'search browse filter custom entities trash' },
      { href:'/tenant/custom-entities', label:'Custom Entities', icon:Shapes,       keywords:'custom objects record types track anything', via:'/tenant/data-explorer' },
      { href:'/tenant/trash',           label:'Trash',           icon:Trash2,       keywords:'deleted restore recycle', via:'/tenant/data-explorer' },
    ],
  },
  {
    // Admin and developer plumbing: every page below is also in the Settings
    // hub (settings-config.ts), so it is not a sidebar row any more.
    id: 'admin', label: 'Settings',
    items: [
      { href:'/tenant/settings/import-export', label:'Import / Export', icon:Upload,         keywords:'csv migration', adminOnly:true, via:SETTINGS_HUB },
      { href:'/tenant/settings/bulk-transfer', label:'Bulk Transfer',   icon:ArrowRightLeft, keywords:'reassign offboard ownership', adminOnly:true, via:SETTINGS_HUB },
      { href:'/tenant/settings/tags-manager',  label:'Tags Manager',    icon:Tag,            keywords:'labels rename merge', adminOnly:true, via:SETTINGS_HUB },
      { href:'/tenant/settings/webhooks',      label:'Webhooks',        icon:Webhook,        keywords:'events callbacks', adminOnly:true, via:SETTINGS_HUB },
      { href:'/tenant/settings/webhooks/logs', label:'Webhook Logs',    icon:ScrollText,     keywords:'delivery attempts', adminOnly:true, via:'/tenant/settings/webhooks' },
      { href:'/tenant/settings/webhooks/dlq',  label:'Dead Letters',    icon:Archive,        keywords:'failed retries', adminOnly:true, via:'/tenant/settings/webhooks' },
      { href:'/tenant/settings/api-keys',      label:'API Keys',        icon:KeyRound,       keywords:'tokens auth', adminOnly:true, via:SETTINGS_HUB },
      { href:'/tenant/settings/oauth-clients', label:'OAuth Clients',   icon:KeySquare,      keywords:'oauth client secret redirect', adminOnly:true, via:SETTINGS_HUB },
    ],
  },
];

/** i18n keys for the row labels that have a translation. */
export const NAV_LABEL_KEYS: Record<string, string> = {
  Dashboard: 'navigation.dashboard',
  Leads: 'navigation.leads',
  Contacts: 'navigation.contacts',
  Companies: 'navigation.companies',
  Deals: 'navigation.deals',
  Tasks: 'navigation.tasks',
  Calendar: 'navigation.calendar',
  Settings: 'navigation.settings',
  Reports: 'navigation.reports',
  Invoices: 'navigation.invoices',
  Quotes: 'navigation.quotes',
};

// Settings groups — kept compact in the sidebar; full nav lives in
// the settings page sub-rail.
export const SETTINGS_QUICK = [
  { href:'/tenant/settings/profile',     label:'My Profile' },
  { href:'/tenant/settings/preferences', label:'Preferences' },
  { href:'/tenant/settings/notifications', label:'Notifications' },
  { href:'/tenant/settings/general',     label:'Workspace' },
  { href:'/tenant/settings/team',        label:'Team' },
  { href:'/tenant/settings/admin',       label:'Org Admin', adminOnly:true },
  { href:'/tenant/settings/audit',       label:'Audit Log',  adminOnly:true },
  { href:'/tenant/settings/billing',     label:'Plan & Billing' },
];
