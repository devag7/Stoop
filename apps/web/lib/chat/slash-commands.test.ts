import { describe, expect, it } from 'vitest';

import {
  SLASH_COMMANDS,
  matchCommands,
  parseDndArgs,
  parseInvocation,
  parseStatusArgs,
} from './slash-commands';

const NOW = new Date('2026-09-25T10:00:00.000Z');
const glyphs: Record<string, string> = { palm_tree: '🌴', tada: '🎉' };
const glyphFor = (code: string) => glyphs[code];

describe('the picker', () => {
  it('lists every command for a bare slash', () => {
    expect(matchCommands('/', SLASH_COMMANDS)).toHaveLength(SLASH_COMMANDS.length);
  });

  it('narrows by prefix, case-insensitively', () => {
    expect(matchCommands('/st', SLASH_COMMANDS).map((c) => c.name)).toEqual(['status']);
    expect(matchCommands('/MU', SLASH_COMMANDS).map((c) => c.name)).toEqual(['mute']);
  });

  it('stays out of the way once arguments are being typed', () => {
    expect(matchCommands('/status ', SLASH_COMMANDS)).toEqual([]);
    expect(matchCommands('/status :tada:', SLASH_COMMANDS)).toEqual([]);
  });

  it('is empty for ordinary text and for a slash mid-sentence', () => {
    expect(matchCommands('hello', SLASH_COMMANDS)).toEqual([]);
    expect(matchCommands('a/b', SLASH_COMMANDS)).toEqual([]);
  });

  it('only offers what is available here', () => {
    const inDm = SLASH_COMMANDS.filter((c) => c.name !== 'topic' && c.name !== 'leave');
    expect(matchCommands('/', inDm).map((c) => c.name)).not.toContain('topic');
  });
});

describe('reading a command out of a message', () => {
  it('finds the command and its arguments', () => {
    const found = parseInvocation('/status :palm_tree: on leave', SLASH_COMMANDS);
    expect(found?.command.name).toBe('status');
    expect(found?.args).toBe(':palm_tree: on leave');
  });

  it('reads a command with no arguments', () => {
    expect(parseInvocation('/mute', SLASH_COMMANDS)?.args).toBe('');
    expect(parseInvocation('/mute   ', SLASH_COMMANDS)?.command.name).toBe('mute');
  });

  it('leaves a message that merely starts with a slash alone', () => {
    // A path or a fraction is a message. Swallowing it as a failed command loses it.
    expect(parseInvocation('/usr/local/bin is on the path', SLASH_COMMANDS)).toBeNull();
    expect(parseInvocation('/unknowncommand hi', SLASH_COMMANDS)).toBeNull();
    expect(parseInvocation('1/2 done', SLASH_COMMANDS)).toBeNull();
  });

  it('will not run a command that is not available in this channel', () => {
    const inDm = SLASH_COMMANDS.filter((c) => c.name !== 'topic');
    expect(parseInvocation('/topic new plan', inDm)).toBeNull();
  });
});

describe('/status', () => {
  it('takes an emoji shortcode and words', () => {
    expect(parseStatusArgs(':palm_tree: on leave', glyphFor)).toEqual({
      clear: false,
      emoji: '🌴',
      text: 'on leave',
    });
  });

  it('takes an emoji glyph and words', () => {
    expect(parseStatusArgs('🎉 shipped it', glyphFor)).toEqual({
      clear: false,
      emoji: '🎉',
      text: 'shipped it',
    });
  });

  it('takes words alone, or an emoji alone', () => {
    expect(parseStatusArgs('heads down', glyphFor)).toEqual({
      clear: false,
      emoji: null,
      text: 'heads down',
    });
    expect(parseStatusArgs(':tada:', glyphFor)).toEqual({ clear: false, emoji: '🎉', text: null });
  });

  it('keeps an unknown shortcode as words rather than dropping it', () => {
    expect(parseStatusArgs(':nope: back soon', glyphFor)).toEqual({
      clear: false,
      emoji: null,
      text: ':nope: back soon',
    });
  });

  it('clears on `clear`, or on nothing', () => {
    expect(parseStatusArgs('clear', glyphFor).clear).toBe(true);
    expect(parseStatusArgs('', glyphFor).clear).toBe(true);
  });
});

describe('/dnd', () => {
  it('treats a bare number as minutes and understands units', () => {
    expect(parseDndArgs('30', NOW)).toEqual({ until: new Date(NOW.getTime() + 30 * 60_000) });
    expect(parseDndArgs('30m', NOW)).toEqual({ until: new Date(NOW.getTime() + 30 * 60_000) });
    expect(parseDndArgs('2h', NOW)).toEqual({ until: new Date(NOW.getTime() + 2 * 3_600_000) });
    expect(parseDndArgs('1 day', NOW)).toEqual({ until: new Date(NOW.getTime() + 86_400_000) });
  });

  it('defaults to an hour, and turns off on `off`', () => {
    expect(parseDndArgs('', NOW)).toEqual({ until: new Date(NOW.getTime() + 3_600_000) });
    expect(parseDndArgs('off', NOW)).toEqual({ until: null });
  });

  it('refuses nonsense and anything over a week, saying what works', () => {
    expect(parseDndArgs('soon', NOW)).toMatchObject({ error: expect.stringContaining('/dnd 30m') });
    expect(parseDndArgs('0', NOW)).toMatchObject({ error: expect.any(String) });
    expect(parseDndArgs('8d', NOW)).toMatchObject({ error: expect.stringContaining('a week') });
  });
});
