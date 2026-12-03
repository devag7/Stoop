/**
 * Shortcodes and the glyphs they stand for.
 *
 * The API has always accepted any shortcode matching `^[a-z0-9_+-]+$` — the
 * limit was never the server, it was that the interface offered three buttons
 * and the comment beside them said the rest were "reachable through the API",
 * which is not an answer anyone can act on from a keyboard.
 *
 * This is a curated set, not the full Unicode list. Shipping two thousand
 * glyphs means shipping a search index and a virtualised grid to make them
 * findable, and the tail of that list is emoji nobody has ever reacted with.
 * A few hundred, grouped and searchable, covers what people actually use and
 * loads instantly.
 *
 * A shortcode outside this map still works: it round-trips through the API and
 * renders as its own text, which is legible rather than blank. That is the
 * property worth keeping — the map is a convenience over the vocabulary, not
 * the vocabulary itself.
 */

export interface EmojiGroup {
  name: string;
  emoji: readonly (readonly [shortcode: string, glyph: string])[];
}

export const EMOJI_GROUPS: readonly EmojiGroup[] = [
  {
    name: 'Reactions',
    emoji: [
      ['thumbsup', '👍'],
      ['thumbsdown', '👎'],
      ['eyes', '👀'],
      ['tada', '🎉'],
      ['rocket', '🚀'],
      ['fire', '🔥'],
      ['heart', '❤️'],
      ['clap', '👏'],
      ['pray', '🙏'],
      ['ok_hand', '👌'],
      ['raised_hands', '🙌'],
      ['muscle', '💪'],
      ['wave', '👋'],
      ['point_up', '☝️'],
      ['100', '💯'],
      ['sparkles', '✨'],
      ['star', '⭐'],
      ['boom', '💥'],
      ['zap', '⚡'],
      ['bulb', '💡'],
    ],
  },
  {
    name: 'Yes and no',
    emoji: [
      ['white_check_mark', '✅'],
      ['heavy_check_mark', '✔️'],
      ['ballot_box_with_check', '☑️'],
      ['x', '❌'],
      ['negative_squared_cross_mark', '❎'],
      ['no_entry', '⛔'],
      ['warning', '⚠️'],
      ['exclamation', '❗'],
      ['question', '❓'],
      ['grey_question', '❔'],
      ['bangbang', '‼️'],
      ['stop_sign', '🛑'],
      ['recycle', '♻️'],
      ['arrows_counterclockwise', '🔄'],
      ['hourglass', '⌛'],
      ['clock3', '🕒'],
      ['calendar', '📅'],
      ['alarm_clock', '⏰'],
    ],
  },
  {
    name: 'Faces',
    emoji: [
      ['smile', '😄'],
      ['grin', '😁'],
      ['joy', '😂'],
      ['rofl', '🤣'],
      ['sweat_smile', '😅'],
      ['wink', '😉'],
      ['blush', '😊'],
      ['slightly_smiling_face', '🙂'],
      ['upside_down_face', '🙃'],
      ['thinking_face', '🤔'],
      ['neutral_face', '😐'],
      ['expressionless', '😑'],
      ['grimacing', '😬'],
      ['zipper_mouth_face', '🤐'],
      ['raised_eyebrow', '🤨'],
      ['face_with_monocle', '🧐'],
      ['nerd_face', '🤓'],
      ['sunglasses', '😎'],
      ['star_struck', '🤩'],
      ['partying_face', '🥳'],
      ['exploding_head', '🤯'],
      ['cry', '😢'],
      ['sob', '😭'],
      ['sweat', '😓'],
      ['weary', '😩'],
      ['tired_face', '😫'],
      ['scream', '😱'],
      ['fearful', '😨'],
      ['confused', '😕'],
      ['worried', '😟'],
      ['pensive', '😔'],
      ['unamused', '😒'],
      ['rage', '😡'],
      ['triumph', '😤'],
      ['skull', '💀'],
      ['ghost', '👻'],
      ['see_no_evil', '🙈'],
      ['hear_no_evil', '🙉'],
      ['speak_no_evil', '🙊'],
      ['shrug', '🤷'],
      ['facepalm', '🤦'],
      ['salute', '🫡'],
      ['melting_face', '🫠'],
      ['sleeping', '😴'],
      ['yawning_face', '🥱'],
      ['face_holding_back_tears', '🥹'],
    ],
  },
  {
    name: 'Work',
    emoji: [
      ['computer', '💻'],
      ['keyboard', '⌨️'],
      ['bug', '🐛'],
      ['wrench', '🔧'],
      ['hammer', '🔨'],
      ['hammer_and_wrench', '🛠️'],
      ['gear', '⚙️'],
      ['nut_and_bolt', '🔩'],
      ['package', '📦'],
      ['ship', '🚢'],
      ['construction', '🚧'],
      ['test_tube', '🧪'],
      ['microscope', '🔬'],
      ['mag', '🔍'],
      ['lock', '🔒'],
      ['unlock', '🔓'],
      ['key', '🔑'],
      ['shield', '🛡️'],
      ['chart_with_upwards_trend', '📈'],
      ['chart_with_downwards_trend', '📉'],
      ['bar_chart', '📊'],
      ['clipboard', '📋'],
      ['memo', '📝'],
      ['page_facing_up', '📄'],
      ['books', '📚'],
      ['bookmark', '🔖'],
      ['pushpin', '📌'],
      ['paperclip', '📎'],
      ['link', '🔗'],
      ['mailbox', '📬'],
      ['telephone', '☎️'],
      ['loudspeaker', '📢'],
      ['bell', '🔔'],
      ['no_bell', '🔕'],
      ['robot', '🤖'],
      ['brain', '🧠'],
      ['coffee', '☕'],
      ['tea', '🍵'],
      ['pizza', '🍕'],
      ['doughnut', '🍩'],
      ['cake', '🍰'],
      ['beer', '🍺'],
      ['crystal_ball', '🔮'],
      ['dart', '🎯'],
      ['trophy', '🏆'],
      ['medal', '🏅'],
      ['checkered_flag', '🏁'],
      ['snail', '🐌'],
      ['turtle', '🐢'],
      ['rainbow', '🌈'],
      ['sunny', '☀️'],
      ['cloud', '☁️'],
      ['snowflake', '❄️'],
      ['seedling', '🌱'],
      ['deciduous_tree', '🌳'],
      ['earth_americas', '🌎'],
      ['moon', '🌙'],
      ['dizzy', '💫'],
      ['anchor', '⚓'],
      ['balance_scale', '⚖️'],
    ],
  },
] as const;

/** Every shortcode in the set, flattened once at module load. */
export const EMOJI_BY_SHORTCODE: Record<string, string> = Object.fromEntries(
  EMOJI_GROUPS.flatMap((group) => group.emoji.map(([shortcode, glyph]) => [shortcode, glyph])),
);

/**
 * The glyph for a shortcode, or the shortcode itself.
 *
 * Never blank. A reaction added through the API with something outside the set
 * has to render as *something*, and its own name is more use than an empty
 * button that still holds a count.
 */
export function glyphFor(shortcode: string): string {
  return EMOJI_BY_SHORTCODE[shortcode] ?? shortcode;
}

/**
 * Shortcodes matching a query, in group order.
 *
 * Substring rather than fuzzy: shortcodes are short and typed deliberately,
 * and fuzzy matching on a list this size puts `face_holding_back_tears` above
 * `tada` for the query "ta", which is worse than no ranking at all.
 */
export function searchEmoji(query: string, limit = 60): Array<[string, string]> {
  const needle = query.trim().toLowerCase().replace(/[\s:]/g, '');
  const all = EMOJI_GROUPS.flatMap((group) =>
    group.emoji.map((entry) => [...entry] as [string, string]),
  );
  if (!needle) return all.slice(0, limit);

  // Prefix matches first — typing "th" wants `thumbsup`, not `something_th`.
  const prefix = all.filter(([shortcode]) => shortcode.startsWith(needle));
  const contains = all.filter(
    ([shortcode]) => !shortcode.startsWith(needle) && shortcode.includes(needle),
  );
  return [...prefix, ...contains].slice(0, limit);
}

/**
 * Text with every known `:shortcode:` shown as its emoji.
 *
 * A reaction notification's body is `:thumbsup:`, and Home, Activity, the
 * toast and the desktop alert all printed exactly that (found live, Dec 3).
 * Unknown codes stay as typed, so `10:30:00` and `:not_an_emoji:` are left
 * alone.
 */
export function withGlyphs(text: string): string {
  return text.replace(
    /:([a-z0-9_+-]+):/g,
    (whole, code: string) => EMOJI_BY_SHORTCODE[code] ?? whole,
  );
}
