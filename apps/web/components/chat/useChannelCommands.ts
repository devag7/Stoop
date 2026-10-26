'use client';

import { useToast } from '@/components/ui/Toast';
import { EMOJI_BY_SHORTCODE } from '@/lib/chat/emoji';
import {
  SLASH_COMMANDS,
  type SlashCommand,
  parseDndArgs,
  parseStatusArgs,
} from '@/lib/chat/slash-commands';
import { describeReminder } from '@/lib/reminders';
import { trpc } from '@/lib/trpc';
import { useRouter } from 'next/navigation';

/**
 * The slash commands available in a channel, and what they do.
 *
 * Every command wraps a procedure the menus already call — the command is only
 * the faster way to say it — so this owns those mutations and nothing else does.
 * `commands` is filtered to what means something *here*: no topic in a DM or for
 * someone who cannot set one, and mute/unmute is one command that names the way
 * it goes.
 */
export function useChannelCommands({
  workspaceId,
  workspaceSlug,
  channelId,
  name,
  isDirect,
  isMember,
  canManageChannel,
  muted,
}: {
  workspaceId: string | undefined;
  workspaceSlug: string;
  channelId: string;
  name: string;
  isDirect: boolean;
  isMember: boolean;
  canManageChannel: boolean;
  muted: boolean;
}): {
  commands: SlashCommand[];
  runCommand: (command: string, args: string) => Promise<{ send: string } | undefined>;
} {
  const utils = trpc.useUtils();
  const toast = useToast();
  const router = useRouter();

  const setStatus = trpc.workspace.setStatus.useMutation({
    onSuccess: () => void utils.workspace.members.invalidate(),
  });
  const setDnd = trpc.workspace.setDoNotDisturb.useMutation({
    onSuccess: () => void utils.workspace.members.invalidate(),
  });
  const refreshChannel = () => {
    void utils.channel.byId.invalidate({ workspaceId, id: channelId });
    void utils.channel.list.invalidate();
  };
  const updateChannel = trpc.channel.update.useMutation({ onSuccess: refreshChannel });
  const setPreferences = trpc.channel.setPreferences.useMutation({ onSuccess: refreshChannel });
  const leaveChannel = trpc.channel.leave.useMutation({
    onSuccess: () => void utils.channel.list.invalidate(),
  });

  const commands = SLASH_COMMANDS.filter((command) => {
    if (command.name === 'topic') return !isDirect && canManageChannel;
    if (command.name === 'leave') return !isDirect && isMember;
    if (command.name === 'mute') return isMember && !muted;
    if (command.name === 'unmute') return isMember && muted;
    return true;
  });

  async function runCommand(command: string, args: string): Promise<{ send: string } | undefined> {
    if (!workspaceId) return undefined;
    try {
      switch (command) {
        case 'shrug':
          return { send: `${args} ¯\\_(ツ)_/¯`.trim() };
        case 'status': {
          const parsed = parseStatusArgs(args, (code) => EMOJI_BY_SHORTCODE[code]);
          await setStatus.mutateAsync({
            workspaceId,
            emoji: parsed.emoji,
            text: parsed.text,
            // Until it is changed, like the menu's presets that never expire.
            // `/status clear` is the way back.
            expiresAt: null,
          });
          toast(parsed.clear ? 'Status cleared' : 'Status updated');
          return undefined;
        }
        case 'dnd': {
          const parsed = parseDndArgs(args, new Date());
          // Thrown, not toasted here: the catch below says it once, and the
          // composer puts the text back.
          if ('error' in parsed) throw new Error(parsed.error);
          await setDnd.mutateAsync({ workspaceId, until: parsed.until });
          toast(
            parsed.until
              ? `Notifications paused until ${describeReminder(parsed.until, new Date())}`
              : 'Notifications resumed',
          );
          return undefined;
        }
        case 'topic':
          await updateChannel.mutateAsync({ workspaceId, id: channelId, topic: args || null });
          toast(args ? 'Topic updated' : 'Topic cleared');
          return undefined;
        case 'mute':
        case 'unmute':
          await setPreferences.mutateAsync({
            workspaceId,
            id: channelId,
            isMuted: command === 'mute',
          });
          toast(command === 'mute' ? `Muted ${name}` : `Unmuted ${name}`);
          return undefined;
        case 'leave':
          await leaveChannel.mutateAsync({ workspaceId, id: channelId });
          toast(`You left ${name}`);
          router.push(`/w/${workspaceSlug}`);
          return undefined;
        default:
          return undefined;
      }
    } catch (error) {
      // Said in words, and thrown on so the composer puts the text back.
      toast(error instanceof Error ? error.message : 'That did not work');
      throw error;
    }
  }

  return { commands, runCommand };
}
