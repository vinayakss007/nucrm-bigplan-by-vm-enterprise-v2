/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
-- 0171: give existing workspaces the default role permissions (sales-rep flow
-- review, finding 1).
--
-- Every provisioning path (signup, first-run setup, super-admin provisioning)
-- wrote a hand copy of a nine-key sales_rep set: contacts and deals
-- view/create/edit, tasks view/create, and `tasks.manage`, an id no route
-- checks (task routes check `tasks.edit`). A rep could not open, create, edit
-- or convert a lead, open a company, ticket, quote or meeting, reply to a
-- customer email, or mark a task done. No manager or viewer role was created.
-- New workspaces now seed manager, sales_rep and viewer from
-- DEFAULT_ROLE_PERMISSIONS (lib/permissions/definitions.ts, via
-- lib/tenants/default-roles.ts); this brings existing ones to the same state.
--
-- Per tenant:
--  1. A sales_rep role whose permissions are still EXACTLY a set we seeded
--     (the nine-key set; the older `{contacts.view, deals.view}` super-admin
--     seed; the six-key dev seed) was never edited, because the role editor
--     rewrites the whole object. It gets the full default set, which contains
--     every key of those seeds except the dead `tasks.manage`. The same rule
--     upgrades a never-edited `{contacts.view, contacts.create, deals.view}`
--     manager role from the old super-admin seed.
--  2. A role whose permissions differ from every seed was edited by an admin,
--     so it is left alone. The one exception, on any role: `tasks.manage: true`
--     becomes `tasks.edit: true` unless the role already says something about
--     `tasks.edit`, because that is what the grant was meant to do. The dead
--     `tasks.manage` key is then removed; it is not in the catalog, nothing
--     reads it, and the Roles UI cannot show it.
--  3. A manager or viewer role is created where the tenant has no live role
--     with that slug. An existing one, customised or not, is not touched
--     beyond rule 1.
-- Nothing an admin granted is revoked. Every changed row gets a new
-- updated_at, which is the roleVersion the auth middleware compares, so
-- cached sessions pick the new grants up on their next request.
-- Re-running is a no-op: an upgraded role no longer equals a seed, no row
-- carries `tasks.manage`, and the roles exist.
--
-- roles has FORCE RLS on app.current_tenant, so the writes run per tenant
-- with that GUC set inside the loop (the 0153/0168 pattern).
--
-- The JSON below is DEFAULT_ROLE_PERMISSIONS at the time of writing;
-- tests/unit/sales-rep-role-defaults-audit.test.ts pins it to definitions.ts.

DO $$
DECLARE
  t RECORD;
  rep_perms jsonb := '{"contacts.view":true,"contacts.create":true,"contacts.edit":true,"contacts.view_all":false,"contacts.email":true,"leads.view":true,"leads.create":true,"leads.edit":true,"leads.view_all":false,"deals.view":true,"deals.create":true,"deals.edit":true,"deals.view_all":false,"deals.view_value":true,"tasks.view":true,"tasks.create":true,"tasks.edit":true,"companies.view":true,"companies.create":true,"companies.edit":true,"meetings.view":true,"meetings.create":true,"tickets.view":true,"tickets.manage":true,"quotes.view":true,"quotes.manage":true,"quotes.edit":true,"invoices.view":true,"invoices.create":true,"orders.view":true,"orders.create":true,"contracts.view":true,"contracts.create":true,"subscriptions.view":true,"products.view":true,"services.view":true,"documents.view":true,"ai.use":true,"team.view":true,"reports.view":false}'::jsonb;
  manager_perms jsonb := '{"contacts.view_all":true,"contacts.create":true,"contacts.edit":true,"contacts.import":true,"contacts.export":true,"contacts.merge":false,"contacts.assign":true,"contacts.view":true,"contacts.email":true,"leads.view":true,"leads.view_all":true,"leads.create":true,"leads.edit":true,"leads.delete":true,"leads.import":true,"leads.export":true,"leads.assign":true,"companies.view_all":true,"companies.create":true,"companies.edit":true,"companies.view":true,"companies.assign":true,"companies.import":true,"companies.export":true,"deals.view":true,"deals.view_all":true,"deals.create":true,"deals.edit":true,"deals.delete":false,"deals.assign":true,"deals.view_value":true,"deals.import":true,"deals.export":true,"tasks.view_all":true,"tasks.create":true,"tasks.edit":true,"tasks.delete":false,"tasks.assign":true,"tasks.view":true,"reports.view":true,"reports.export":true,"reports.create":true,"settings.view":true,"settings.manage":false,"team.view":true,"team.invite":true,"team.remove":false,"team.manage_roles":false,"automations.view":true,"automations.manage":true,"billing.view":true,"tickets.view":true,"tickets.manage":true,"quotes.view":true,"quotes.manage":true,"quotes.edit":true,"quotes.delete":false,"invoices.view":true,"invoices.create":true,"invoices.edit":true,"invoices.send":true,"orders.view":true,"orders.create":true,"orders.edit":true,"contracts.view":true,"contracts.create":true,"contracts.edit":true,"subscriptions.view":true,"subscriptions.manage":true,"subscriptions.edit":true,"subscriptions.delete":false,"products.view":true,"products.manage":true,"services.view":true,"services.manage":true,"segments.view":true,"segments.manage":true,"projects.create":true,"projects.edit":true,"projects.delete":false,"meetings.view":true,"meetings.create":true,"calendar.manage":true,"documents.view":true,"documents.manage":true,"ai.use":true,"partners.create":true}'::jsonb;
  viewer_perms jsonb := '{"contacts.view_all":true,"contacts.create":false,"contacts.edit":false,"contacts.delete":false,"contacts.import":false,"contacts.export":false,"contacts.merge":false,"contacts.assign":false,"contacts.view":true,"contacts.email":false,"leads.view":true,"leads.view_all":true,"leads.create":false,"leads.edit":false,"leads.delete":false,"leads.import":false,"leads.export":false,"leads.assign":false,"companies.view_all":true,"companies.create":false,"companies.edit":false,"companies.delete":false,"companies.view":true,"companies.assign":false,"companies.import":false,"companies.export":false,"deals.view":true,"deals.view_all":true,"deals.create":false,"deals.edit":false,"deals.delete":false,"deals.assign":false,"deals.view_value":false,"deals.import":false,"deals.export":false,"tasks.view_all":true,"tasks.create":false,"tasks.edit":false,"tasks.delete":false,"tasks.assign":false,"tasks.view":true,"reports.view":true,"reports.export":false,"reports.create":false,"settings.view":true,"settings.manage":false,"team.view":true,"team.invite":false,"team.remove":false,"team.manage_roles":false,"automations.view":true,"automations.manage":false,"billing.view":true,"billing.manage":false,"tickets.view":true,"tickets.manage":false,"quotes.view":true,"quotes.manage":false,"quotes.edit":false,"quotes.delete":false,"invoices.view":true,"invoices.create":false,"invoices.edit":false,"invoices.delete":false,"invoices.send":false,"orders.view":true,"orders.create":false,"orders.edit":false,"orders.delete":false,"contracts.view":true,"contracts.create":false,"contracts.edit":false,"contracts.delete":false,"contracts.sign":false,"subscriptions.view":true,"subscriptions.manage":false,"subscriptions.edit":false,"subscriptions.delete":false,"products.view":true,"products.manage":false,"services.view":true,"services.manage":false,"segments.view":true,"segments.manage":false,"projects.create":false,"projects.edit":false,"projects.delete":false,"meetings.view":true,"meetings.create":false,"calendar.manage":false,"documents.view":true,"documents.manage":false,"ai.use":false,"partners.create":false}'::jsonb;
BEGIN
  PERFORM set_config('app.is_super_admin', 'true', true);
  FOR t IN SELECT id FROM public.tenants LOOP
    PERFORM set_config('app.current_tenant', t.id::text, true);

    UPDATE roles
       SET permissions = rep_perms, updated_at = now()
     WHERE tenant_id = t.id
       AND slug = 'sales_rep'
       AND deleted_at IS NULL
       AND permissions IN (
         '{"contacts.view":true,"contacts.create":true,"contacts.edit":true,"deals.view":true,"deals.create":true,"deals.edit":true,"tasks.view":true,"tasks.create":true,"tasks.manage":true}'::jsonb,
         '{"contacts.view":true,"deals.view":true}'::jsonb,
         '{"contacts.view":true,"contacts.create":true,"contacts.edit":true,"deals.view":true,"deals.create":true,"deals.edit":true}'::jsonb
       );

    UPDATE roles
       SET permissions = manager_perms, updated_at = now()
     WHERE tenant_id = t.id
       AND slug = 'manager'
       AND deleted_at IS NULL
       AND permissions = '{"contacts.view":true,"contacts.create":true,"deals.view":true}'::jsonb;

    UPDATE roles
       SET permissions = CASE
             WHEN permissions->'tasks.manage' = 'true'::jsonb AND NOT permissions ? 'tasks.edit'
               THEN (permissions - 'tasks.manage') || '{"tasks.edit":true}'::jsonb
             ELSE permissions - 'tasks.manage'
           END,
           updated_at = now()
     WHERE tenant_id = t.id
       AND deleted_at IS NULL
       AND permissions ? 'tasks.manage';

    INSERT INTO roles (tenant_id, slug, name, is_system, sort_order, permissions)
    SELECT t.id, v.slug, v.name, false, v.sort_order, v.permissions
      FROM (VALUES
             ('manager', 'Manager', 1, manager_perms),
             ('viewer', 'Viewer', 3, viewer_perms)
           ) AS v(slug, name, sort_order, permissions)
     WHERE NOT EXISTS (
       SELECT 1 FROM roles r
        WHERE r.tenant_id = t.id AND r.slug = v.slug AND r.deleted_at IS NULL
     );
  END LOOP;
END $$;
