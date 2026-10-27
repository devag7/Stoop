/**
 * Schema barrel.
 *
 * `createDb()` passes this namespace to drizzle, so anything exported here that
 * is a table or a relations config becomes part of the typed query API. Keep the
 * exports flat — a nested re-export would break `db.query.<table>`.
 */

export * from './_shared.js';
export * from './enums.js';

export * from './identity.js';
export * from './chat.js';
export * from './documents.js';
export * from './files.js';
export * from './ai.js';
export * from './system.js';
