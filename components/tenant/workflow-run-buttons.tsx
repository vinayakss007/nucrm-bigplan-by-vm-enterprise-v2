/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { Button } from '@/components/ui/button';
import { Loader2, Play, Zap } from 'lucide-react';

/**
 * Test / dry-run triggers for the workflow builder (#4737).
 *
 * Split out of workflow-builder.tsx, which is a grandfathered >500-line file
 * under the #1843 ratchet: the dry-run button is the newest code in it, and the
 * two buttons share the spinner/disabled logic.
 */
export function WorkflowRunButtons({ testing, canRun, onRun }: {
  testing: boolean;
  canRun: boolean;
  onRun: (dryRun: boolean) => void;
}) {
  const spinner = <Loader2 className="w-4 h-4 mr-1 animate-spin" />;
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => onRun(false)} disabled={testing || !canRun}>
        {testing ? spinner : <Play className="w-4 h-4 mr-1" />}
        Test
      </Button>
      <Button variant="outline" size="sm" onClick={() => onRun(true)} disabled={testing || !canRun} title="Runs the workflow without side effects">
        {testing ? spinner : <Zap className="w-4 h-4 mr-1" />} Dry run
      </Button>
    </>
  );
}
