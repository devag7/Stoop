import type { Instance } from './client.js';

/**
 * Context Claude can read without spending a tool call (PROJECT.md §8).
 *
 * The distinction that makes resources worth having: a tool call is a decision
 * the model has to make and a round trip it has to pay for, while a resource is
 * something it can be handed. "Which projects exist" is not a question worth
 * deliberating over, and a model that has to ask it will sometimes guess
 * instead.
 *
 * Everything here is a procedure call, so a resource cannot show anything the
 * connecting user could not already read.
 */

export interface ResourceSpec {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
  read(instance: Instance): Promise<unknown>;
}

export const RESOURCES: ResourceSpec[] = [
  {
    uri: 'sprintwire://workspace',
    name: 'This workspace',
    description: 'The workspace this connection is scoped to, and your role in it.',
    mimeType: 'application/json',
    read: (instance) =>
      instance.query('workspace.byId', {
        workspaceId: instance.workspaceId,
        id: instance.workspaceId,
      }),
  },
  {
    uri: 'sprintwire://projects',
    name: 'Projects',
    description: 'Every project you can see, with its key and status.',
    mimeType: 'application/json',
    read: (instance) => instance.query('project.list', { workspaceId: instance.workspaceId }),
  },
  {
    uri: 'sprintwire://cycles',
    name: 'Cycles',
    description: 'Cycles across the workspace, including which one is active.',
    mimeType: 'application/json',
    read: (instance) => instance.query('cycle.list', { workspaceId: instance.workspaceId }),
  },
  {
    uri: 'sprintwire://documents',
    name: 'Documents',
    description: 'Document titles and ids. Read one with document.byId.',
    mimeType: 'application/json',
    read: (instance) => instance.query('document.list', { workspaceId: instance.workspaceId }),
  },
  {
    uri: 'sprintwire://channels',
    name: 'Channels',
    description: 'Channels you are in. Private ones you are not in do not appear.',
    mimeType: 'application/json',
    read: (instance) => instance.query('channel.list', { workspaceId: instance.workspaceId }),
  },
];
