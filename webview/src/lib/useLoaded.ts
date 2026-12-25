import { useEffect, useState } from 'react';

/** Loads `request` again whenever something in `reasons` changes. Keeps the last answer until then. */
export function useLoaded<T>(request: () => Promise<T>, ...reasons: unknown[]): { value: T | null; error: string | null } {
  const [loaded, setLoaded] = useState<{ value: T | null; error: string | null }>({ value: null, error: null });
  useEffect(() => {
    let current = true;
    request().then(
      (value) => current && setLoaded({ value, error: null }),
      (reason: unknown) => current && setLoaded({ value: null, error: reason instanceof Error ? reason.message : String(reason) }),
    );
    return () => {
      current = false;
    };
    // The caller says through `reasons` when the answer could be different.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, reasons);
  return loaded;
}
