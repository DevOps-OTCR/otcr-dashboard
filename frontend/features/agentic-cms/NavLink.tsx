'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';

export const NAV_MOUNT_ID = 'agentic-cms-nav';

/**
 * The navbar item for the Agentic CMS. It lives inside the feature, which only mounts when the backend
 * enables it for this account, so the navbar never needs the flag: it renders an empty mount point.
 */
export function NavLink() {
  const pathname = usePathname();
  const [mount, setMount] = useState<HTMLElement | null>(null);

  // The navbar can render after the feature (client navigation), so watch for the mount point.
  useEffect(() => {
    const sync = () => setMount(document.getElementById(NAV_MOUNT_ID));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  if (!mount) return null;
  const active = pathname === '/agentic-cms';
  return createPortal(
    <Link
      href="/agentic-cms"
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs lg:text-sm transition-colors whitespace-nowrap',
        active
          ? 'bg-[var(--primary)]/15 text-[var(--primary)]'
          : 'text-[var(--foreground)]/75 hover:bg-[var(--accent)] hover:text-[var(--foreground)]',
      )}
    >
      <Sparkles className="w-4 h-4 text-[var(--primary)]" />
      <span>Agentic CMS</span>
    </Link>,
    mount,
  );
}
