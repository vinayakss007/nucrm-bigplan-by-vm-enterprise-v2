/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/** Shapes shared by the custom-entity UI and the API it talks to (#4627). */

export const CUSTOM_FIELD_TYPES = [
  'text', 'number', 'boolean', 'date', 'email', 'url', 'phone', 'select', 'json',
] as const;

export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export interface CustomEntityField {
  name: string;
  type: CustomFieldType;
  required?: boolean;
  label?: string;
  options?: string[];
}

export interface CustomEntity {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  icon: string | null;
  fields: CustomEntityField[];
  settings: Record<string, unknown>;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CustomEntityRow {
  id: string;
  entityId: string;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}
