/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import Image from 'next/image';
import { forms, tenants } from '@/drizzle/schema';
import { eq, and } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { formLookupValue, withFormLookupContext } from '@/lib/db/form-capture-context';
import PublicFormClient from './public-form-client';

export default async function PublicFormPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  // A path segment that cannot name a form row is a 404, not a Postgres uuid
  // cast (or the lookup helper's throw) surfacing as a 500 — `isEntityId`'s
  // own doc calls that #2288's class.
  let lookupId: string;
  try {
    lookupId = formLookupValue(id);
  } catch {
    return notFound();
  }

  // #3163: this render is anonymous, so `app.current_tenant` is '' and a bare
  // read of `forms` deparse-fails closed — every published form 404'd here
  // (measured on the shipped policy set; migration 0132). The lookup context
  // is the sanctioned single-row read for exactly this: one GUC naming this
  // form, SELECT-only, transaction-local. `tenants` has read anonymously since
  // 0088 (`tenants_read_all`), so the branding join underneath still works.
  const [form] = await withFormLookupContext(lookupId, tx => tx
    .select({
      id: forms.id,
      tenantId: forms.tenantId,
      name: forms.name,
      description: forms.description,
      fields: forms.fields,
      isActive: forms.isActive,
      settings: forms.settings,
      // Tenant branding
      tenant_name: tenants.name,
      primary_color: tenants.primaryColor,
      logo_url: tenants.logoUrl,
    })
    .from(forms)
    .innerJoin(tenants, eq(tenants.id, forms.tenantId))
    .where(and(
      eq(forms.id, lookupId),
      eq(forms.isActive, true)
    ))
    .limit(1));

  if (!form) {
    return notFound();
  }

  return (
    <div className="min-h-dvh bg-muted/30 flex items-center justify-center p-4">
      <div className="w-full max-w-xl">
        {form.logo_url && (
          <div className="flex justify-center mb-8">
            <Image src={form.logo_url} alt={form.tenant_name} width={200} height={48} className="h-12 w-auto object-contain" />
          </div>
        )}

        <div className="bg-card border border-border rounded-3xl shadow-2xl overflow-hidden animate-fade-in">
          <div className="p-5 sm:p-8 border-b border-border bg-gradient-to-br from-violet-50/50 to-transparent">
            <h1 className="text-2xl font-bold text-center">{form.name}</h1>
            {form.description && (
              <p className="text-sm text-muted-foreground text-center mt-2">{form.description}</p>
            )}
          </div>

          <div className="p-5 sm:p-8">
            <PublicFormClient form={form as unknown as {
              id: string;
              fields: unknown;
              settings?: { success_message?: string; submit_button_text?: string; theme_color?: string };
            }} />
          </div>
        </div>

        <p className="text-center text-[10px] text-muted-foreground mt-8 uppercase tracking-widest">
          Powered by abetworks.in — NuCRM
        </p>
      </div>
    </div>
  );
}
