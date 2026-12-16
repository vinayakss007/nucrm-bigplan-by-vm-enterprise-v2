/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { Handle, Position } from '@xyflow/react';

/**
 * ReactFlow connection points for a workflow node (#4756, #4757).
 *
 * Extracted from workflow-builder.tsx to keep the page under the file-size
 * ratchet. Condition and approval nodes branch, so they expose one output per
 * outcome; every other node has a single output, and triggers have no input.
 */
const BRANCHES: Record<string, { id: string; color: string; label: string; text: string }[]> = {
  condition: [
    { id: 'true', color: 'bg-emerald-500', label: 'yes', text: 'text-emerald-600' },
    { id: 'false', color: 'bg-rose-500', label: 'no', text: 'text-rose-600' },
  ],
  approval: [
    { id: 'approved', color: 'bg-emerald-500', label: 'approved', text: 'text-emerald-600' },
    { id: 'rejected', color: 'bg-rose-500', label: 'rejected', text: 'text-rose-600' },
  ],
};

export function WorkflowNodeHandles({ nodeType }: { nodeType: string }) {
  const branches = BRANCHES[nodeType];

  return (
    <>
      {nodeType !== 'trigger' && (
        <Handle
          type="target"
          position={Position.Top}
          className="w-3 h-3 bg-violet-500 border-2 border-white dark:border-slate-900"
        />
      )}

      {branches ? (
        <>
          {branches.map((branch, i) => (
            <Handle
              key={branch.id}
              type="source"
              id={branch.id}
              position={Position.Bottom}
              style={{ left: i === 0 ? '30%' : '70%' }}
              className={`w-3 h-3 ${branch.color} border-2 border-white dark:border-slate-900`}
            />
          ))}
          {branches.map((branch, i) => (
            <span
              key={branch.id}
              className={`absolute -bottom-5 ${i === 0 ? 'left-[24%]' : 'left-[64%]'} text-[10px] font-medium ${branch.text}`}
            >
              {branch.label}
            </span>
          ))}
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
