import { useEffect, useState } from 'react';
import {
  isLocalMediaRef,
  peekLocalMediaRamCache,
  resolveLocalMediaUrl,
} from '../services/localPortalStore';

/**
 * Resolves an IndexedDB externalized media URI (`idbmed://...`) lazily on-demand
 * while keeping normal URLs / data URLs synchronous. Keeps RAM minimal on iPadOS.
 */
export function useResolvedMediaUrl(rawUrl: string | undefined | null): string {
  const clean = (rawUrl || '').trim();
  const [resolved, setResolved] = useState<string>(() => {
    if (!clean) return '';
    if (!isLocalMediaRef(clean)) return clean;
    return peekLocalMediaRamCache(clean) || '';
  });

  useEffect(() => {
    if (!clean) {
      setResolved('');
      return;
    }
    if (!isLocalMediaRef(clean)) {
      setResolved(clean);
      return;
    }
    const cached = peekLocalMediaRamCache(clean);
    if (cached) {
      setResolved(cached);
      return;
    }

    let cancelled = false;
    setResolved('');
    void resolveLocalMediaUrl(clean).then((val) => {
      if (!cancelled) {
        setResolved(val);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [clean]);

  return resolved;
}
