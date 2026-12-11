'use client';

import { LEAVE, MOVE, SPRING } from '@/lib/motion';
import { cn } from '@stoop/ui';
import { AnimatePresence, m } from 'motion/react';
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

/**
 * One-line confirmations: "Link copied", "We'll remind you at 3:30 PM".
 *
 * This is deliberately not the inbox toaster. That one carries somebody else's
 * words and stays until read; this one is the product acknowledging what you
 * just did, and gets out of the way. Without it a menu action that changes
 * nothing visible — copying a link, setting a reminder — looks like it did not
 * happen, and people press it twice.
 */

const LIFETIME_MS = 4_000;
const MAX_VISIBLE = 3;

interface ToastItem {
  id: number;
  message: string;
  action?: { label: string; onClick: () => void };
}

type Show = (message: string, options?: { action?: ToastItem['action'] }) => void;

const ToastContext = createContext<Show>(() => {});

/** `const toast = useToast(); toast('Link copied')`. Safe outside a provider: it does nothing. */
export function useToast(): Show {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer) clearTimeout(timer);
    timers.current.delete(id);
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const show = useCallback<Show>(
    (message, options) => {
      const id = next.current++;
      setItems((current) => [...current.slice(-(MAX_VISIBLE - 1)), { id, message, ...options }]);
      timers.current.set(
        id,
        setTimeout(() => dismiss(id), LIFETIME_MS),
      );
    },
    [dismiss],
  );

  useEffect(() => {
    const live = timers.current;
    return () => {
      for (const timer of live.values()) clearTimeout(timer);
      live.clear();
    };
  }, []);

  const value = useMemo(() => show, [show]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      {/*
        Always mounted, so screen readers have the live region before the first
        message lands in it. Toasts rise in on the spring, the stack slides to
        make room (a layout animation), and each leaves with a quick fade.
      */}
      <section
        aria-label="Confirmations"
        aria-live="polite"
        className="pointer-events-none fixed bottom-[calc(1.5rem+env(safe-area-inset-bottom))] left-1/2 z-600 flex -translate-x-1/2 flex-col items-center gap-2"
      >
        <AnimatePresence initial={false}>
          {items.map((item) => (
            <m.output
              animate={{ opacity: 1, y: 0, transition: SPRING }}
              className={cn(
                'pointer-events-auto flex items-center gap-3 rounded-lg px-4 py-2.5',
                'bg-primary font-medium text-inverse text-sm shadow-lg',
              )}
              exit={{ opacity: 0, transition: LEAVE }}
              initial={{ opacity: 0, y: 8 }}
              key={item.id}
              layout="position"
              transition={MOVE}
            >
              <span>{item.message}</span>
              {item.action ? (
                <button
                  className="font-bold underline underline-offset-2 hover:no-underline"
                  onClick={() => {
                    item.action?.onClick();
                    dismiss(item.id);
                  }}
                  type="button"
                >
                  {item.action.label}
                </button>
              ) : null}
            </m.output>
          ))}
        </AnimatePresence>
      </section>
    </ToastContext.Provider>
  );
}
