import { useCallback, useRef, useState } from 'react';

// A short message at the bottom of the screen, which hides itself.
export function useToast() {
  const [toast, setToast] = useState(null);
  const timer = useRef(null);

  const showToast = useCallback((text, kind = 'ok') => {
    setToast({ text, kind });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 4600);
  }, []);

  return { toast, showToast };
}
