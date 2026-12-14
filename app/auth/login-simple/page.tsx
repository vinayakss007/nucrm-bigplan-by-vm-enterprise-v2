/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { fetchJsonOrThrow } from '@/lib/fetch-json';

export default function SimpleLogin() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const router = useRouter();

  // #1328: login via useMutation (was raw fetch + useState loading/message).
  const loginMutation = useMutation({
    mutationFn: async () => {
      // #3408: the canonical client throws with the server's message on a
      // refused login; a network failure keeps the connection-error wording.
      return fetchJsonOrThrow<{ token?: string }>('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      }).catch((err: unknown) => {
        if (err instanceof Error && /Network error/.test(err.message)) {
          throw new Error('Error: Cannot connect to server');
        }
        throw new Error('Error: ' + (err instanceof Error ? err.message : 'Login failed'));
      });
    },
    onSuccess: () => {
      setTimeout(() => router.push('/tenant/dashboard'), 1500);
    },
  });
  const loading = loginMutation.isPending;
  const message = loginMutation.isError
    ? loginMutation.error.message
    : loginMutation.isSuccess
      ? 'Success! Signing you in…'
      : '';

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    loginMutation.mutate();
  };

  return (
    <div style={{ minHeight: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'linear-gradient(135deg, #f5f3ff, #fff)', padding: '20px' }}>
      <div style={{ background: 'white', padding: '40px', borderRadius: '16px', boxShadow: '0 10px 40px rgba(0,0,0,0.1)', width: '100%', maxWidth: '400px' }}>
        <h1 style={{ textAlign: 'center', color: '#7c3aed', marginBottom: '30px', fontSize: '28px', fontWeight: 'bold' }}>NuCRM</h1>
        
        {message && (
          <div style={{ 
            padding: '12px', 
            borderRadius: '8px', 
            marginBottom: '20px',
            background: message.startsWith('Success') ? '#dcfce7' : '#fee2e2',
            color: message.startsWith('Success') ? '#166534' : '#dc2626',
            fontSize: '14px'
          }}>
            {message}
          </div>
        )}
        
        <form method="post" onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <div>
            <label htmlFor="simple-login-email" style={{ display: 'block', marginBottom: '8px', fontWeight: '500', color: '#374151' }}>Email</label>
            <input
              id="simple-login-email"
              name="email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              placeholder="you@example.com"
              style={{ 
                width: '100%', 
                padding: '12px 16px', 
                border: '1px solid #e5e7eb', 
                borderRadius: '10px',
                fontSize: '14px',
                outline: 'none',
                backgroundColor: 'white',
                color: '#0f172a'
              }}
            />
          </div>
          
          <div>
            <label htmlFor="simple-login-password" style={{ display: 'block', marginBottom: '8px', fontWeight: '500', color: '#374151' }}>Password</label>
            <input
              id="simple-login-password"
              name="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              placeholder="••••••••"
              style={{ 
                width: '100%', 
                padding: '12px 16px', 
                border: '1px solid #e5e7eb', 
                borderRadius: '10px',
                fontSize: '14px',
                outline: 'none',
                backgroundColor: 'white',
                color: '#0f172a'
              }}
            />
          </div>
          
          <button
            type="submit"
            disabled={loading}
            style={{
              width: '100%',
              padding: '14px',
              background: loading ? '#a78bfa' : 'linear-gradient(135deg, #7c3aed, #6366f1)',
              color: 'white',
              border: 'none',
              borderRadius: '10px',
              fontSize: '16px',
              fontWeight: '600',
              cursor: loading ? 'not-allowed' : 'pointer',
              opacity: loading ? 0.7 : 1
            }}
          >
            {loading ? 'Signing in...' : 'Sign in'}
          </button>
        </form>
        
        <p style={{ textAlign: 'center', marginTop: '20px', color: '#6b7280', fontSize: '14px' }}>
          Test: signuptest@test.com / Test12345678!
        </p>
      </div>
    </div>
  );
}