/**
 * @stoop/realtime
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

export {
  type InProcessCommands,
  type InProcessPublisher,
  type InProcessSubscriber,
  type InProcessValkey,
  createInProcessValkey,
} from './memory-store.js';

export {
  TICKET_TTL_SECONDS,
  TICKET_VERSION,
  type IssueTicketInput,
  type TicketAudience,
  type TicketClaims,
  type TicketFailure,
  type TicketResult,
  base64UrlDecode,
  base64UrlEncode,
  generateTicketKeys,
  importTicketPrivateKey,
  importTicketPublicKey,
  issueTicket,
  verifyTicket,
} from './ticket.js';

export {
  SIGNATURE_HEADER,
  SIGNATURE_TOLERANCE_SECONDS,
  signInternalRequest,
  signedFetch,
  verifyInternalRequest,
} from './internal-auth.js';

export {
  type BatchingBus,
  type HttpBusOptions,
  MAX_EVENTS_PER_PUBLISH,
  createHttpBus,
} from './http-bus.js';

export {
  MAX_FRAME_BYTES,
  type AuthFrame,
  type ClientFrame,
  type ServerErrorCode,
  type ServerFrame,
  authFrameSchema,
  clientFrameSchema,
  encode,
  readClientFrame,
} from './protocol.js';

export * from './edge-contract.js';
