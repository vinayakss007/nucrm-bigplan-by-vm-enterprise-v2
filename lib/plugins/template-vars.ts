/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * `{{variable}}` discovery for plugin actions.
 *
 * A plugin action declares its inputs only implicitly, in its path and body
 * template. The tester needs that list to ask for values instead of running
 * with an empty params object.
 */

const VARIABLE = /\{\{\s*(\w+)\s*\}\}/g;

/**
 * Ordered, de-duplicated variable names across the given templates.
 * Malformed braces (`{{}}`, `{{ not-a-name }}`, `{single}`) are ignored.
 */
export function extractTemplateVariables(
  ...templates: Array<string | null | undefined>
): string[] {
  const seen = new Set<string>();
  for (const template of templates) {
    if (!template) continue;
    for (const match of template.matchAll(VARIABLE)) {
      if (match[1]) seen.add(match[1]);
    }
  }
  return [...seen];
}
