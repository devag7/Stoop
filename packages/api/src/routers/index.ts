import { router } from '../trpc.js';
import { cycleRouter } from './cycle.js';
import { labelRouter } from './label.js';
import { moduleRouter } from './module.js';
import { projectRouter } from './project.js';
import { stateRouter } from './state.js';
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
  project: projectRouter,
  state: stateRouter,
  label: labelRouter,
  cycle: cycleRouter,
  module: moduleRouter,
  workItem: workItemRouter,
});

export type AppRouter = typeof appRouter;

export { cycleRouter } from './cycle.js';
export { labelRouter } from './label.js';
export { moduleRouter } from './module.js';
export { projectRouter } from './project.js';
export { stateRouter } from './state.js';
export { workItemRouter } from './work-item.js';
export { workspaceRouter } from './workspace.js';
