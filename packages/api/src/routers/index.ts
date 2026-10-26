import { router } from '../trpc.js';
import { agentRouter } from './agent.js';
import { aiKeyRouter } from './ai-key.js';
import { aiRouter } from './ai.js';
import { apiTokenRouter } from './api-token.js';
import { attachmentRouter } from './attachment.js';
import { automationRouter } from './automation.js';
import { bookmarkRouter } from './bookmark.js';
import { channelRouter } from './channel.js';
import { customFieldRouter } from './custom-field.js';
import { cycleRouter } from './cycle.js';
import { documentRouter } from './document.js';
import { estimateRouter } from './estimate.js';
import { goalRouter } from './goal.js';
import { inboxRouter } from './inbox.js';
import { intakeRouter } from './intake.js';
import { invitationRouter } from './invitation.js';
import { labelRouter } from './label.js';
import { messageRouter } from './message.js';
import { moduleRouter } from './module.js';
import { onboardingRouter } from './onboarding.js';
import { projectRouter } from './project.js';
import { relationRouter } from './relation.js';
import { savedRouter } from './saved.js';
import { scheduledMessageRouter } from './scheduled-message.js';
import { searchRouter } from './search.js';
import { stateRouter } from './state.js';
import { teamRouter } from './team.js';
import { threadRouter } from './thread.js';
import { timeRouter } from './time.js';
import { userRouter } from './user.js';
import { viewRouter } from './view.js';
import { workItemRouter } from './work-item.js';
import { workspaceRouter } from './workspace.js';

/**
 * The application router — the single choke point in one object.
 *
 * Everything reaches the database through here: the web app over tRPC, the REST
 * facade, the AI agent runtime, and Claude over MCP. The tool registry in
 * `@sprintwire/ai` walks this tree, reads each procedure's `.meta({ ai })`, and
 * derives the model-facing schema from its Zod input, so adding a procedure adds
 * an AI capability and the two can never drift. See docs/PROJECT.md §4 and §7.
 */
export const appRouter = router({
  workspace: workspaceRouter,
  user: userRouter,
  invitation: invitationRouter,
  project: projectRouter,
  state: stateRouter,
  label: labelRouter,
  estimate: estimateRouter,
  customField: customFieldRouter,
  document: documentRouter,
  channel: channelRouter,
  bookmark: bookmarkRouter,
  message: messageRouter,
  saved: savedRouter,
  thread: threadRouter,
  scheduledMessage: scheduledMessageRouter,
  search: searchRouter,
  attachment: attachmentRouter,
  cycle: cycleRouter,
  module: moduleRouter,
  workItem: workItemRouter,
  relation: relationRouter,
  view: viewRouter,
  team: teamRouter,
  time: timeRouter,
  intake: intakeRouter,
  goal: goalRouter,
  inbox: inboxRouter,
  onboarding: onboardingRouter,
  ai: aiRouter,
  aiKey: aiKeyRouter,
  apiToken: apiTokenRouter,
  agent: agentRouter,
  automation: automationRouter,
});

export type AppRouter = typeof appRouter;

export { aiRouter } from './ai.js';
export { aiKeyRouter } from './ai-key.js';
export { agentRouter } from './agent.js';
export { relationRouter } from './relation.js';
export { savedRouter } from './saved.js';
export { threadRouter } from './thread.js';
export { scheduledMessageRouter } from './scheduled-message.js';
export { bookmarkRouter } from './bookmark.js';
export { viewRouter } from './view.js';
export { teamRouter } from './team.js';
export { timeRouter } from './time.js';
export { intakeRouter } from './intake.js';
export { invitationRouter } from './invitation.js';
export { goalRouter } from './goal.js';
export { apiTokenRouter } from './api-token.js';
export { automationRouter } from './automation.js';
export { customFieldRouter } from './custom-field.js';
export { documentRouter } from './document.js';
export { cycleRouter } from './cycle.js';
export { estimateRouter } from './estimate.js';
export { inboxRouter } from './inbox.js';
export { labelRouter } from './label.js';
export { moduleRouter } from './module.js';
export { projectRouter } from './project.js';
export { stateRouter } from './state.js';
export { onboardingRouter } from './onboarding.js';
export { workItemRouter } from './work-item.js';
export { workspaceRouter } from './workspace.js';
