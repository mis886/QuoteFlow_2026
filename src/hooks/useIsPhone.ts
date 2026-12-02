import { useEffect, useState } from 'react';

// True below Tailwind's md breakpoint (< 768px) — the phone layout. Desktop
// code paths read false, so they behave exactly as before.
const QUERY = '(max-width: 767.98px)';

export function useIsPhone(): boolean {
  const [isPhone, setIsPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(QUERY);
    const on = () => setIsPhone(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return isPhone;
}
