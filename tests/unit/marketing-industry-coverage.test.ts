/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #5006 — every industry the marketing site claims must exist as a product
 * blueprint, and the page's "taken verbatim from the blueprint" claim must
 * actually hold for its pipelines, fields and automations.
 */
import { describe, it, expect } from 'vitest';
import { SOLUTIONS } from '@/lib/marketing/solutions';
import { INDUSTRY_TEMPLATES } from '@/lib/modules/industry-templates';

describe('marketing industries are backed by product templates (#5006)', () => {
  for (const s of SOLUTIONS) {
    it(`${s.name} (${s.templateId})`, () => {
      const t = INDUSTRY_TEMPLATES[s.templateId];
      expect(t, `no product industry template for ${s.slug}`).toBeTruthy();

      const names = new Set(t.pipelines.map((p) => p.name));
      for (const p of s.pipelines) {
        expect(names, `${s.slug} claims pipeline "${p.name}"`).toContain(p.name);
      }

      const fieldLabels = new Set(t.custom_fields.map((f) => f.label));
      for (const f of s.fields) {
        expect(fieldLabels, `${s.slug} claims field "${f.label}"`).toContain(f.label);
      }

      const automationNames = new Set(t.automations.map((a) => a.name));
      for (const a of s.automations) {
        expect(automationNames, `${s.slug} claims automation "${a}"`).toContain(a);
      }

      // The issue asks for ten named problems per industry, each with the
      // NuCRM capability that solves it.
      expect(s.problems.length, `${s.slug} needs 10 problems`).toBe(10);
      for (const p of s.problems) {
        expect(p.problem.length).toBeGreaterThan(10);
        expect(p.solvedBy.length).toBeGreaterThan(2);
      }
    });
  }
});
