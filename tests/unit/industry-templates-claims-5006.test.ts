/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * #5006 — every industry the marketing site claims maps to a template that
 * actually fits it.
 *
 * The marketing pages advertise N industry blueprints ("configured before you
 * log in"), and the onboarding flow installs whichever template the industry
 * resolves to. A claimed industry with no template, a template requiring an
 * unregistered module, a one-stage pipeline or a dashboard widget that does
 * not exist would all be a promise the product cannot keep.
 */
import { describe, it, expect } from 'vitest';
import { SOLUTIONS } from '@/lib/marketing/solutions';
import { INDUSTRY_TEMPLATES } from '@/lib/modules/industry-templates';
import { BUILTIN_MODULES } from '@/lib/modules/registry';
import { getWidget } from '@/components/tenant/dashboard/widget-registry';

/** Marketing slugs are kebab-case; the template keys are snake_case. */
const templateKey = (slug: string) => slug.replace(/-/g, '_');

describe('the industries marketing claims are backed by a template (#5006)', () => {
  const moduleIds = new Set(BUILTIN_MODULES.map((m) => m.id));

  it.each(SOLUTIONS.map((solution) => [solution.slug, solution.name]))('%s (%s)', (slug) => {
    const template = INDUSTRY_TEMPLATES[templateKey(slug)];
    expect(template, `/${slug} is advertised but has no industry template`).toBeDefined();

    expect(template!.pipelines.length, `${slug} installs no pipeline`).toBeGreaterThan(0);
    for (const pipeline of template!.pipelines) {
      expect(pipeline.stages.length, `${slug}/${pipeline.name} has fewer than two stages`).toBeGreaterThanOrEqual(2);
    }

    for (const moduleId of template!.modules) {
      expect(moduleIds.has(moduleId), `${slug} requires the unknown module '${moduleId}'`).toBe(true);
    }

    for (const widget of template!.defaultDashboardLayout ?? []) {
      expect(getWidget(widget.widget), `${slug} seeds the unknown widget '${widget.widget}'`).toBeDefined();
    }
  });
});
