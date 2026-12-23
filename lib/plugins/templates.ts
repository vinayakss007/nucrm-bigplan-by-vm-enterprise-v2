/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Starter catalogue for the plugin create form.
 *
 * These are metadata only: base URL, auth shape and a couple of useful actions
 * with `{{variable}}` templates. Nothing here holds a credential or makes a
 * request; the user still supplies their own key/token, and the engine executes
 * the action under their tenant context.
 */
import type { PluginTemplate } from './types';

export const PLUGIN_TEMPLATES: PluginTemplate[] = [
  {
    id: 'generic-rest',
    name: 'Generic REST API',
    description: 'Connect any REST API with bearer token auth',
    baseUrl: 'https://api.example.com/v1',
    authType: 'bearer',
    actions: [
      { id: 'list', name: 'List Items', method: 'GET', path: '/items' },
      { id: 'create', name: 'Create Item', method: 'POST', path: '/items', bodyTemplate: '{"name": "{{name}}", "value": "{{value}}"}' },
    ],
  },
  {
    id: 'stripe',
    name: 'Stripe',
    description: 'Customers and charges through the Stripe API',
    baseUrl: 'https://api.stripe.com/v1',
    authType: 'bearer',
    actions: [
      { id: 'list-customers', name: 'List Customers', method: 'GET', path: '/customers' },
      { id: 'create-charge', name: 'Create Charge', method: 'POST', path: '/charges', bodyTemplate: '{"amount": {{amount}}, "currency": "{{currency}}"}' },
    ],
  },
  {
    id: 'github',
    name: 'GitHub',
    description: 'Repositories and issues for a personal access token',
    baseUrl: 'https://api.github.com',
    authType: 'bearer',
    actions: [
      { id: 'list-repos', name: 'List Repos', method: 'GET', path: '/user/repos' },
      { id: 'create-issue', name: 'Create Issue', method: 'POST', path: '/repos/{{owner}}/{{repo}}/issues', bodyTemplate: '{"title": "{{title}}", "body": "{{body}}"}' },
    ],
  },
  {
    id: 'hubspot',
    name: 'HubSpot',
    description: 'Contacts in and out of HubSpot CRM',
    baseUrl: 'https://api.hubapi.com',
    authType: 'bearer',
    actions: [
      { id: 'list-contacts', name: 'List Contacts', method: 'GET', path: '/crm/v3/objects/contacts' },
      { id: 'create-contact', name: 'Create Contact', method: 'POST', path: '/crm/v3/objects/contacts', bodyTemplate: '{"properties": {"email": "{{email}}", "firstname": "{{first_name}}", "lastname": "{{last_name}}"}}' },
    ],
  },
  {
    id: 'slack',
    name: 'Slack',
    description: 'Post messages with a bot or user token',
    baseUrl: 'https://slack.com/api',
    authType: 'bearer',
    actions: [
      { id: 'post-message', name: 'Post Message', method: 'POST', path: '/chat.postMessage', bodyTemplate: '{"channel": "{{channel}}", "text": "{{text}}"}' },
      { id: 'list-channels', name: 'List Channels', method: 'GET', path: '/conversations.list' },
    ],
  },
  {
    id: 'airtable',
    name: 'Airtable',
    description: 'Records in a base and table',
    baseUrl: 'https://api.airtable.com/v0',
    authType: 'bearer',
    actions: [
      { id: 'list-records', name: 'List Records', method: 'GET', path: '/{{base_id}}/{{table}}' },
      { id: 'create-record', name: 'Create Record', method: 'POST', path: '/{{base_id}}/{{table}}', bodyTemplate: '{"fields": {"Name": "{{name}}"}}' },
    ],
  },
  {
    id: 'notion',
    name: 'Notion',
    description: 'Query a database or create a page',
    baseUrl: 'https://api.notion.com/v1',
    authType: 'bearer',
    actions: [
      { id: 'query-database', name: 'Query Database', method: 'POST', path: '/databases/{{database_id}}/query', bodyTemplate: '{}' },
      { id: 'create-page', name: 'Create Page', method: 'POST', path: '/pages', bodyTemplate: '{"parent": {"database_id": "{{database_id}}"}, "properties": {}}' },
    ],
  },
  {
    id: 'google-sheets',
    name: 'Google Sheets',
    description: 'Read or append rows in a spreadsheet',
    baseUrl: 'https://sheets.googleapis.com/v4',
    authType: 'bearer',
    actions: [
      { id: 'read-range', name: 'Read Range', method: 'GET', path: '/spreadsheets/{{spreadsheet_id}}/values/{{range}}' },
      { id: 'append-row', name: 'Append Row', method: 'POST', path: '/spreadsheets/{{spreadsheet_id}}/values/{{range}}:append?valueInputOption=RAW', bodyTemplate: '{"values": [[{{values}}]]}' },
    ],
  },
  {
    id: 'resend',
    name: 'Resend',
    description: 'Send transactional email',
    baseUrl: 'https://api.resend.com',
    authType: 'bearer',
    actions: [
      { id: 'send-email', name: 'Send Email', method: 'POST', path: '/emails', bodyTemplate: '{"from": "{{from}}", "to": "{{to}}", "subject": "{{subject}}", "html": "{{html}}"}' },
    ],
  },
  {
    id: 'zendesk',
    name: 'Zendesk',
    description: 'Support tickets (agent email + API token as basic auth)',
    baseUrl: 'https://{{subdomain}}.zendesk.com/api/v2',
    authType: 'basic',
    actions: [
      { id: 'list-tickets', name: 'List Tickets', method: 'GET', path: '/tickets' },
      { id: 'create-ticket', name: 'Create Ticket', method: 'POST', path: '/tickets', bodyTemplate: '{"ticket": {"subject": "{{subject}}", "comment": {"body": "{{body}}"}}}' },
    ],
  },
];
