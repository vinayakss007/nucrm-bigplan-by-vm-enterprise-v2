/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { notFound } from 'next/navigation';
import TestJsClient from './test-js-client';

/**
 * #4496: dev-only route, gated server-side. Production gets a real 404
 * (notFound) instead of a shipped page that renders "development only" —
 * the client bundle is never served there at all.
 */
export default function TestPage() {
  if (process.env.NODE_ENV === 'production') notFound();
  return <TestJsClient />;
}
