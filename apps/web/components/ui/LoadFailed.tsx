import { failureReason } from '@/lib/chat/failure';
import { WarningCircle } from '@phosphor-icons/react';
import { Button } from './Button';
import { EmptyState } from './EmptyState';

/**
 * A list that could not be loaded says so, and offers to try again.
 *
 * In place of the empty state, never inside it: "Nothing saved" over a failed
 * request is a lie that looks like good news. Announced as an alert, because
 * it replaces content somebody may be waiting on.
 */
export function LoadFailed({
  what,
  error,
  onRetry,
  size = 'md',
}: {
  /** What did not load, as it would finish "Couldn’t load …": "your saved items". */
  what: string;
  /** The failure: a server's own message is shown, else "check your connection". */
  error?: unknown;
  onRetry: () => void;
  size?: 'sm' | 'md';
}) {
  return (
    <div role="alert">
      <EmptyState
        action={
          <Button onClick={onRetry} size="sm" variant="secondary">
            Try again
          </Button>
        }
        description={failureReason(error)}
        icon={<WarningCircle size={size === 'sm' ? 20 : 24} />}
        size={size}
        title={`Couldn’t load ${what}`}
      />
    </div>
  );
}
