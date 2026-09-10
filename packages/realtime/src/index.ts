/**
 * @sprintwire/realtime
 *
 * The transport-shaped half of Phase 2: what a change looks like on the wire,
 * where it is published, and how one process holds subscriptions for many
 * sockets without holding many subscriptions.
 *
 * Deliberately absent: any socket, any HTTP, and any Redis library. Those live
 * in `apps/server`, which supplies the clients these are built from. Keeping
 * them out is what lets everything here be tested without a container.
 */

export {
  REALTIME_VERSION,
  TOPIC_SCOPES,
  type ParsedTopic,
  type NewRealtimeEvent,
  type RealtimeEvent,
  type Topic,
  type TopicScope,
  createEvent,
  parseTopic,
  readEvent,
  realtimeEventSchema,
  topics,
} from './events.js';

export {
  type Listener,
  type PublisherClient,
  type RealtimeBus,
  type SubscriberClient,
  type Subscription,
  type ValkeyBusOptions,
  createInMemoryBus,
  createValkeyBus,
} from './bus.js';

export {
  type EphemeralSignal,
  type PresenceClient,
  type PresenceEntry,
  type PresenceLocation,
  type PresenceStore,
  type PresenceStoreOptions,
  type PresentUser,
  createPresenceStore,
} from './presence.js';

export {
  MAX_HUDDLE_PARTICIPANTS,
  type HuddleParticipant,
  type HuddleSignal,
  type HuddleStore,
  type HuddleStoreOptions,
  type SignalRelay,
  createHuddleStore,
  createSignalRelay,
} from './huddle.js';
