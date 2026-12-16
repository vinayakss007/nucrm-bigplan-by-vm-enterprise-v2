/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { Handle, Position } from '@xyflow/react';

/**
 * ReactFlow connection points for a workflow node (#4756).
 *
 * Extracted from workflow-builder.tsx to keep the page under the file-size
 * ratchet. A condition branches, so it exposes one output per outcome; every
 * other node has a single output, and triggers have no input.
 */
export function WorkflowNodeHandles({ nodeType }: { nodeType: string }) {
  return (
    <>
      {nodeType !== 'trigger' && (
        <Handle
          type="target"
          position={Position.Top}
          className="w-3 h-3 bg-violet-500 border-2 border-white dark:border-slate-900"
        />
      )}

      {nodeType === 'condition' ? (
        <>
          <Handle
            type="source"
            id="true"
            position={Position.Bottom}
            style={{ left: '30%' }}
            className="w-3 h-3 bg-emerald-500 border-2 border-white dark:border-slate-900"
          />
          <Handle
            type="source"
            id="false"
            position={Position.Bottom}
            style={{ left: '70%' }}
            className="w-3 h-3 bg-rose-500 border-2 border-white dark:border-slate-900"
          />
          <span className="absolute -bottom-5 left-[24%] text-[10px] font-medium text-emerald-600">yes</span>
          <span className="absolute -bottom-5 left-[64%] text-[10px] font-medium text-rose-600">no</span>
        </>
      ) : (
        <Handle
          type="source"
          position={Position.Bottom}
          className="w-3 h-3 bg-violet-500 border-2 border-white dark:border-slate-900"
        />
      )}
    </>
  );
}
