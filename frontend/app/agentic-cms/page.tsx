'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/components/AuthContext';

export default function AgenticCmsPage() {
  const router = useRouter();
  const session = useAuth();

  useEffect(() => {
    // Once auth init finishes, bounce signed-out users to sign-in instead of
    // leaving them stuck on the loader (deep links / bookmarks).
    if (!session.loading && !session.isLoggedIn) {
      router.replace('/sign-in');
    }
  }, [session.loading, session.isLoggedIn, router]);

  return <div id="agentic-cms-root" className="mx-auto max-w-5xl p-6" aria-live="polite" />;
}
