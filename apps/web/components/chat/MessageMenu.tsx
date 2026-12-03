'use client';

import { MenuDivider, MenuItem, PopoverMenu } from '@/components/ui/Menu';
import { WhenPicker } from '@/components/ui/WhenPicker';
import {
  Alarm,
  DotsThreeVertical,
  EnvelopeSimple,
  LinkSimple,
  PencilSimple,
  PushPin,
  PushPinSlash,
  Trash,
} from '@phosphor-icons/react';
import { cn } from '@stoop/ui';
import { useRef, useState } from 'react';

export interface MessageMenuProps {
  onCopyLink?: () => void;
  /** Absent in a thread, where there is no channel unread line to move. */
  onMarkUnread?: () => void;
  onRemind?: (at: Date) => void;
  onPin?: () => void;
  pinned?: boolean;
  onEdit?: () => void;
  onDelete?: () => void;
}

type View = 'menu' | 'remind';

/**
 * The "⋮" on a message: everything you can do to it that is not one click away.
 *
 * The hover row used to be six text buttons, and it grew a button for every
 * feature. Slack's answer, and the right one, is three quick reactions and the
 * verbs people use constantly on the row, with the rest behind one control.
 * Frequency decides what stays on the row, not how recently it was built.
 */
export function MessageMenu(props: MessageMenuProps) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // A control that opens an empty menu is worse than no control.
  const offers =
    props.onCopyLink ||
    props.onMarkUnread ||
    props.onRemind ||
    props.onPin ||
    props.onEdit ||
    props.onDelete;
  if (!offers) return null;

  const close = () => {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  };

  return (
    <>
      <button
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="More actions"
        className={cn(
          'flex size-8 items-center justify-center rounded-md text-secondary pointer-coarse:size-10',
          'transition-colors duration-fast ease-out hover:bg-hover hover:text-primary',
          open && 'bg-hover text-primary',
        )}
        onClick={() => setOpen((value) => !value)}
        ref={button}
        title="More actions"
        type="button"
      >
        <DotsThreeVertical aria-hidden="true" size={18} weight="bold" />
      </button>
      {open ? <Panel anchor={button.current} close={close} {...props} /> : null}
    </>
  );
}

function Panel({
  anchor,
  close,
  onCopyLink,
  onMarkUnread,
  onRemind,
  onPin,
  pinned = false,
  onEdit,
  onDelete,
}: MessageMenuProps & { anchor: HTMLElement | null; close: () => void }) {
  const [view, setView] = useState<View>('menu');

  const pick = (run: () => void) => () => {
    close();
    run();
  };

  return (
    <PopoverMenu
      anchor={anchor}
      onClose={close}
      onEscape={() => {
        if (view === 'remind') {
          setView('menu');
          return true;
        }
        return false;
      }}
      refocusKey={view}
    >
      {view === 'menu' ? (
        <>
          {onMarkUnread ? (
            <MenuItem icon={<EnvelopeSimple size={16} />} onClick={pick(onMarkUnread)} trailing="U">
              Mark unread
            </MenuItem>
          ) : null}
          {onRemind ? (
            <MenuItem icon={<Alarm size={16} />} onClick={() => setView('remind')} trailing="›">
              Remind me about this
            </MenuItem>
          ) : null}
          {onCopyLink ? (
            <MenuItem icon={<LinkSimple size={16} />} onClick={pick(onCopyLink)} trailing="L">
              Copy link
            </MenuItem>
          ) : null}
          {onPin ? <MenuDivider /> : null}
          {onPin ? (
            <MenuItem
              icon={pinned ? <PushPinSlash size={16} /> : <PushPin size={16} />}
              onClick={pick(onPin)}
              trailing="P"
            >
              {pinned ? 'Unpin from channel' : 'Pin to channel'}
            </MenuItem>
          ) : null}
          {onEdit || onDelete ? <MenuDivider /> : null}
          {onEdit ? (
            <MenuItem icon={<PencilSimple size={16} />} onClick={pick(onEdit)} trailing="E">
              Edit message
            </MenuItem>
          ) : null}
          {onDelete ? (
            <MenuItem danger icon={<Trash size={16} />} onClick={pick(onDelete)}>
              Delete message…
            </MenuItem>
          ) : null}
        </>
      ) : (
        <WhenPicker
          heading="Remind me about this"
          onBack={() => setView('menu')}
          onPick={(at) => {
            close();
            onRemind?.(at);
          }}
        />
      )}
    </PopoverMenu>
  );
}
