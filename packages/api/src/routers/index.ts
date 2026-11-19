import { router } from '../trpc.js';
import { agentRouter } from './agent.js';
import { aiKeyRouter } from './ai-key.js';
import { aiRouter } from './ai.js';
import { apiTokenRouter } from './api-token.js';
import { attachmentRouter } from './attachment.js';
import { bookmarkRouter } from './bookmark.js';
import { channelRouter } from './channel.js';
import { documentRouter } from './document.js';
import { inboxRouter } from './inbox.js';
import { invitationRouter } from './invitation.js';
import { messageRouter } from './message.js';
import { onboardingRouter } from './onboarding.js';
import { realtimeRouter } from './realtime.js';
import { savedRouter } from './saved.js';
import { scheduledMessageRouter } from './scheduled-message.js';
import { searchRouter } from './search.js';
import { teamRouter } from './team.js';
import { threadRouter } from './thread.js';
import { userRouter } from './user.js';
import { workspaceRouter } from './workspace.js';

/**
 * The application router — the single choke point in one object.
 *
 * Everything reaches the database through here: the web app over tRPC, the REST
 * facade, the AI agent runtime, and Claude over MCP. The tool registry in
 * `@stoop/ai` walks this tree, reads each procedure's `.meta({ ai })`, and
 * derives the model-facing schema from its Zod input, so adding a procedure adds
 * an AI capability and the two can never drift. See docs/PROJECT.md §4 and §7.
 */
export const appRouter = router({
  workspace: workspaceRouter,
  user: userRouter,
  invitation: invitationRouter,
  document: documentRouter,
  channel: channelRouter,
  bookmark: bookmarkRouter,
  message: messageRouter,
  saved: savedRouter,
  thread: threadRouter,
  scheduledMessage: scheduledMessageRouter,
  search: searchRouter,
  attachment: attachmentRouter,
  team: teamRouter,
  inbox: inboxRouter,
  onboarding: onboardingRouter,
  realtime: realtimeRouter,
  ai: aiRouter,
  aiKey: aiKeyRouter,
  apiToken: apiTokenRouter,
  agent: agentRouter,
});

export type AppRouter = typeof appRouter;

export { aiRouter } from './ai.js';
export { aiKeyRouter } from './ai-key.js';
export { agentRouter } from './agent.js';
export { savedRouter } from './saved.js';
export { threadRouter } from './thread.js';
export { scheduledMessageRouter } from './scheduled-message.js';
export { bookmarkRouter } from './bookmark.js';
export { teamRouter } from './team.js';
export { invitationRouter } from './invitation.js';
export { apiTokenRouter } from './api-token.js';
export { documentRouter } from './document.js';
export { inboxRouter } from './inbox.js';
export { onboardingRouter } from './onboarding.js';
export { workspaceRouter } from './workspace.js';
