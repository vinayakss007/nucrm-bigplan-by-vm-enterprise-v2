/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useEffect } from 'react';
import { clientLogDebug } from '@/lib/client-logger';

export default function TestJsClient() {
  const [test, setTest] = useState('Loading...');

  useEffect(() => {
    setTest('JavaScript is working! Time: ' + new Date().toLocaleTimeString());
  }, []);

  return (
    <div className="p-6 sm:p-12 text-center font-sans">
      <h1>NuCRM JS Test</h1>
      <p className="text-2xl text-green-600">{test}</p>
      <button 
        onClick={() => clientLogDebug('test-js:button-click', 'Button works!')}
        className="px-8 py-4 text-lg bg-violet-600 text-white rounded-xl cursor-pointer hover:bg-violet-700"
      >
        Click Me
      </button>
    </div>
  );
}
