'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AppNavbar } from '@/components/AppNavbar';
import { useAuth } from '@/components/AuthContext';
import { getEffectiveRole, type AppRole } from '@/lib/permissions';

// The Agentic CMS fills #agentic-cms-root only when the backend enables it for this account
// (components/AgenticCmsFeature.tsx); the navbar keeps the rest of the CMS reachable either way.
export default function AgenticCmsPage() {
  const router = useRouter();
  const { loading, isLoggedIn, user, getToken } = useAuth();
  const [role, setRole] = useState<AppRole>('CONSULTANT');

  useEffect(() => {
    if (!loading && !isLoggedIn) router.replace('/sign-in');
  }, [loading, isLoggedIn, router]);

  useEffect(() => {
    if (!isLoggedIn) return;
    let active = true;
    void (async () => {
      const resolved = await getEffectiveRole(await getToken(), user?.email || '');
      if (active) setRole(resolved);
    })().catch(() => { /* keep the least-privileged navbar */ });
    return () => { active = false; };
  }, [isLoggedIn, user?.email, getToken]);

  return (
    <>
      <AppNavbar role={role} currentPath="/agentic-cms" />
      <div id="agentic-cms-root" className="mx-auto max-w-5xl p-6" aria-live="polite" />
    </>
  );
}
