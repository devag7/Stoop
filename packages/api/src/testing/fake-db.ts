/**
 * A drizzle stand-in that reads the query instead of ignoring it.
 *
 * The obvious way to fake a query builder is to make every chain method a no-op
 * and resolve to a canned result. That is what the first version of
 * `estimate.test.ts` did, and it has a failure mode worth naming: the test
 * passes no matter what the procedure asks the database for. Drop the
 * `workspace_id` predicate from a tenancy check and nothing goes red.
 *
 * So this builder records what it was asked. `.where(...)` is rendered back to
 * SQL text plus bound parameters, `.set(...)` and `.values(...)` are captured,
 * and `.returning({ id })` projects the queued row onto exactly the requested
 * keys — throwing if the row does not have one, because a `returning` fake that
 * hands back whatever it was given turns `expect(result.id).toBe(...)` into an
 * assertion about the test's own fixture.
 *
 * Rendering is done by walking drizzle's `SQL` chunks directly rather than by
 * importing its dialect: `drizzle-orm` is a dependency of `@stoop/db`, not
 * of this package, and it should stay that way. The shapes walked here
 * (`queryChunks`, `Param.value`, `Column.name`) are the same ones
 * `SQL.buildQueryFromSourceParams` walks.
 */

import type { Role } from '@stoop/shared';
import type { Actor, Context } from '../context.js';

const ENTITY_KIND = Symbol.for('drizzle:entityKind');
const TABLE_NAME = Symbol.for('drizzle:Name');

type Row = Record<string, unknown>;

export interface Join {
  table: string;
  on: string;
}

/** One round trip, as the procedure actually issued it. */
export interface Op {
  kind: 'select' | 'insert' | 'update' | 'delete';
  table: string;
  joins: Join[];
  /** The predicate, rendered. `$1`, `$2` … index into {@link Op.params}. */
  where: string;
  /** Bound values, in the order the predicate references them. */
  params: unknown[];
  /** Keys asked for by `select({…})` / `returning({…})`; null means whole rows. */
  columns: string[] | null;
  /** The object handed to `.set(…)`, with any SQL expression rendered inline. */
  set: Row | null;
  /** The rows handed to `.values(…)`, with any SQL expression rendered inline. */
  values: Row[];
  orderBy: string[];
  /** Columns handed to `.groupBy(…)`, rendered. Empty when the query is not grouped. */
  groupBy: string[];
  limit: number | null;
  onConflict: 'nothing' | 'update' | null;
}

/** Rows to hand back, or a function of the query that asked for them. */
export type Reply = readonly Row[] | ((op: Op) => readonly Row[]);

export interface FakeDbOptions {
  /** Consumed in order. A query past the end of this list is an error. */
  replies?: readonly Reply[];
  /** The role the membership lookup in `trpc.ts` resolves to. */
  role?: Role;
  /** `false` makes the caller a non-member of the workspace. */
  member?: boolean;
  workspaceId?: string;
  workspaceSlug?: string;
}

export interface FakeDb {
  db: Context['db'];
  /** Every query issued, in order. */
  ops: Op[];
  /** Raw statements run outside the builder — currently the RLS scope. */
  executed: unknown[];
  queriesRun: () => number;
  /**
   * The workspace write counter, as the choke point has left it.
   *
   * Zero unless the procedure under test announced something. A test that cares
   * whether a mutation emits can assert on this without knowing anything about
   * how the counter is stored.
   */
  seq: () => number;
}

/* -------------------------------------------------------------------------- */
/*  Rendering                                                                   */
/* -------------------------------------------------------------------------- */

function entityKinds(value: unknown): string[] {
  if (typeof value !== 'object' || value === null) return [];
  const kinds: string[] = [];
  let cls: unknown = Object.getPrototypeOf(value)?.constructor;
  while (typeof cls === 'function') {
    const kind = (cls as unknown as Record<symbol, unknown>)[ENTITY_KIND];
    if (typeof kind === 'string') kinds.push(kind);
    cls = Object.getPrototypeOf(cls);
  }
  return kinds;
}

function isKind(value: unknown, kind: string): boolean {
  return entityKinds(value).includes(kind);
}

function quote(name: string): string {
  return `"${name}"`;
}

function literal(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'string') return `'${value}'`;
  return JSON.stringify(value) ?? String(value);
}

function bind(value: unknown, params: unknown[], inline: boolean): string {
  if (inline) return literal(value);
  params.push(value);
  return `$${params.length}`;
}

/**
 * Render a drizzle SQL fragment.
 *
 * `inline: false` collects bound values into `params` and emits `$n`, which is
 * what makes a predicate assertable independently of the values in it.
 */
function render(node: unknown, params: unknown[], inline: boolean): string {
  if (node === undefined) return '';
  if (Array.isArray(node)) {
    return `(${node.map((item) => render(item, params, inline)).join(', ')})`;
  }

  if (isKind(node, 'Table')) {
    return quote(String((node as Record<symbol, unknown>)[TABLE_NAME]));
  }
  if (isKind(node, 'Column')) {
    const column = node as { name: string; table: Record<symbol, unknown> };
    return `${quote(String(column.table[TABLE_NAME]))}.${quote(column.name)}`;
  }
  if (isKind(node, 'StringChunk')) {
    return (node as { value: string[] }).value.join('');
  }
  if (isKind(node, 'Name')) {
    return quote(String((node as { value: unknown }).value));
  }
  if (isKind(node, 'SQL')) {
    return (node as { queryChunks: unknown[] }).queryChunks
      .map((chunk) => render(chunk, params, inline))
      .join('');
  }
  if (isKind(node, 'Param')) {
    return bind((node as { value: unknown }).value, params, inline);
  }

  return bind(node, params, inline);
}

/** Values written by `.set(…)` / `.values(…)`, with SQL expressions made readable. */
function renderRow(value: unknown): Row {
  const source = (value ?? {}) as Row;
  const out: Row = {};
  for (const [key, entry] of Object.entries(source)) {
    out[key] = isKind(entry, 'SQL') ? render(entry, [], true) : entry;
  }
  return out;
}

/** A one-line summary, used when a test under-queues replies. */
export function describeOp(op: Op): string {
  const parts = [`${op.kind} ${op.table || '?'}`];
  if (op.where) parts.push(`where ${op.where}`);
  if (op.params.length) parts.push(`params ${JSON.stringify(op.params)}`);
  return parts.join(' ');
}

/* -------------------------------------------------------------------------- */
/*  The builder                                                                 */
/* -------------------------------------------------------------------------- */

function tableName(table: unknown): string {
  const name = (table as Record<symbol, unknown> | null)?.[TABLE_NAME];
  return typeof name === 'string' ? name : '';
}

function appendWhere(op: Op, predicate: unknown): void {
  const rendered = render(predicate, op.params, false);
  op.where = op.where ? `${op.where} and ${rendered}` : rendered;
}

interface Chain extends PromiseLike<Row[]> {
  from(table: unknown): Chain;
  innerJoin(table: unknown, on: unknown): Chain;
  leftJoin(table: unknown, on: unknown): Chain;
  where(predicate: unknown): Chain;
  orderBy(...expressions: unknown[]): Chain;
  groupBy(...expressions: unknown[]): Chain;
  limit(count: number): Chain;
  offset(count: number): Chain;
  set(values: unknown): Chain;
  values(rows: unknown): Chain;
  returning(fields?: Record<string, unknown>): Chain;
  onConflictDoNothing(): Chain;
  onConflictDoUpdate(config?: unknown): Chain;
}

function makeChain(op: Op, run: (op: Op) => Row[]): Chain {
  let settled: Promise<Row[]> | undefined;

  const chain: Chain = {
    from(table) {
      op.table = tableName(table);
      return chain;
    },
    innerJoin(table, on) {
      op.joins.push({ table: tableName(table), on: render(on, op.params, true) });
      return chain;
    },
    leftJoin(table, on) {
      return chain.innerJoin(table, on);
    },
    where(predicate) {
      appendWhere(op, predicate);
      return chain;
    },
    orderBy(...expressions) {
      for (const expression of expressions) op.orderBy.push(render(expression, [], true));
      return chain;
    },
    groupBy(...expressions) {
      // Recorded rather than simulated. The fake answers from a queued reply,
      // so it cannot aggregate — but a test asserting "this counted in one
      // query rather than one per row" needs to see that the grouping is
      // actually there, and an ignored `groupBy` would let that pass wrongly.
      for (const expression of expressions) op.groupBy.push(render(expression, [], true));
      return chain;
    },
    limit(count) {
      op.limit = count;
      return chain;
    },
    offset() {
      return chain;
    },
    set(values) {
      op.set = renderRow(values);
      return chain;
    },
    values(rows) {
      op.values = (Array.isArray(rows) ? rows : [rows]).map(renderRow);
      return chain;
    },
    returning(fields) {
      op.columns = fields ? Object.keys(fields) : null;
      return chain;
    },
    onConflictDoNothing() {
      op.onConflict = 'nothing';
      return chain;
    },
    onConflictDoUpdate() {
      op.onConflict = 'update';
      return chain;
    },
    // Resolution is deferred to the await, not the construction: the op is only
    // complete once the caller has stopped chaining `.where(…)` onto it.
    // biome-ignore lint/suspicious/noThenProperty: standing in for a drizzle query builder, which is a thenable
    then(onFulfilled, onRejected) {
      settled ??= (async () => run(op))();
      return settled.then(onFulfilled, onRejected);
    },
  };

  return chain;
}

/* -------------------------------------------------------------------------- */
/*  The database                                                                */
/* -------------------------------------------------------------------------- */

export function createFakeDb(options: FakeDbOptions = {}): FakeDb {
  const {
    replies = [],
    role = 'admin',
    member = true,
    workspaceId = WORKSPACE_ID,
    workspaceSlug = 'acme',
  } = options;

  const ops: Op[] = [];
  /** Raw statements run outside the query builder — currently the RLS scope. */
  const executed: unknown[] = [];
  let cursor = 0;
  let seq = 0;

  function project(op: Op, rows: readonly Row[]): Row[] {
    if (!op.columns) return rows.map((row) => ({ ...row }));
    const columns = op.columns;

    return rows.map((row, index) => {
      const out: Row = {};
      for (const key of columns) {
        if (!(key in row)) {
          throw new Error(
            `Query ${ops.length} (${describeOp(op)}) selected "${key}", but row ${index} of the queued reply is ${JSON.stringify(row)}. Queue a row that has it — otherwise an assertion about that key is really an assertion about this fixture.`,
          );
        }
        out[key] = row[key];
      }
      return out;
    });
  }

  function run(op: Op): Row[] {
    // The write counter is the choke point's business, not the procedure's.
    //
    // Answered here rather than queued by each test because it is issued by
    // middleware every caller shares: making seventeen router tests append a
    // reply for it would be asking them to encode where the transport keeps its
    // bookkeeping, and every one of them would break again the day it moves.
    if (op.table === 'workspace_event_seq') {
      if (op.kind === 'insert') seq += 1;
      return project(op, [{ seq }]);
    }

    ops.push(op);
    if (cursor >= replies.length) {
      throw new Error(
        `The procedure issued query ${ops.length} (${describeOp(op)}) but the test queued ` +
          `only ${replies.length}.`,
      );
    }
    const reply = replies[cursor++];
    const rows = typeof reply === 'function' ? reply(op) : (reply ?? []);
    return project(op, rows);
  }

  function start(kind: Op['kind'], table: unknown, fields?: Record<string, unknown>): Chain {
    return makeChain(
      {
        kind,
        table: tableName(table),
        joins: [],
        where: '',
        params: [],
        columns: fields ? Object.keys(fields) : null,
        set: null,
        values: [],
        orderBy: [],
        groupBy: [],
        limit: null,
        onConflict: null,
      },
      run,
    );
  }

  const handle = {
    select: (fields?: Record<string, unknown>) => start('select', undefined, fields),
    insert: (table: unknown) => start('insert', table),
    update: (table: unknown) => start('update', table),
    delete: (table: unknown) => start('delete', table),
    transaction: async <T>(fn: (tx: unknown) => Promise<T> | T): Promise<T> => fn(handle),
    /**
     * `workspaceScoped` sets the row-level security scope with a raw
     * `set_config` before anything else runs, and the routers' own
     * transactions inherit this handle. Recording rather than ignoring it
     * means a test can assert the scope was actually set — a middleware that
     * opened a transaction and forgot would otherwise pass here and leave
     * every query unpoliced in production.
     */
    execute: async (statement: unknown) => {
      executed.push(statement);

      /**
       * Two very different things arrive here.
       *
       * `set_config` is infrastructure — the row-level security scope the
       * middleware sets before anything else runs — and answering it from the
       * reply queue would make every test offset by one for a statement it never
       * wrote. A recursive CTE is a real query a procedure issued (the document
       * ancestry walk is one), and answering it with `[]` regardless means a
       * test can never describe what it found.
       *
       * So: scope statements are recorded and answered empty, everything else
       * takes the next queued reply like any other query.
       */
      const text = render(statement, [], true);
      if (text.includes('set_config')) return [];

      // Recorded as an ordinary read so `ops` shows it in sequence and a test
      // can assert on the predicate. `table: 'raw'` marks where it came from:
      // there is no builder here to name one.
      return run({
        kind: 'select',
        table: 'raw',
        joins: [],
        where: text,
        params: [],
        columns: null,
        set: null,
        values: [],
        orderBy: [],
        groupBy: [],
        limit: null,
        onConflict: null,
      });
    },
    query: {
      members: {
        findFirst: async () =>
          member ? { role, workspace: { id: workspaceId, slug: workspaceSlug } } : undefined,
      },
    },
  };

  return {
    db: handle as unknown as Context['db'],
    ops,
    executed,
    queriesRun: () => ops.length,
    seq: () => seq,
  };
}

/* -------------------------------------------------------------------------- */
/*  Identities                                                                  */
/* -------------------------------------------------------------------------- */

/** A distinct, schema-valid UUID. `uuid(1)` is stable across runs and files. */
export function uuid(n: number): string {
  const tail = String(n).padStart(12, '0');
  return `00000000-0000-4000-8000-${tail}`;
}

export const WORKSPACE_ID = uuid(1);
export const OTHER_WORKSPACE_ID = uuid(2);
export const USER_ID = uuid(3);
export const OTHER_USER_ID = uuid(4);
export const PROJECT_ID = uuid(5);
export const OTHER_PROJECT_ID = uuid(6);

export function fakeContext(
  db: Context['db'],
  overrides: {
    actor?: Partial<Actor>;
    approvalToken?: string;
    workspaceId?: string;
    /** Supply one to assert on what a procedure announced. */
    bus?: Context['bus'];
    /**
     * Provider-key encryption.
     *
     * Absent by default, so a procedure that forgets to check for it fails in
     * a test rather than in an install with no `ENCRYPTION_MASTER_KEY`.
     */
    secrets?: Context['secrets'];
    /** Email. Absent by default, as on an install with no mail server. */
    mailer?: Context['mailer'];
    appUrl?: string;
    log?: Context['log'];
    /** The hosted job clock's wake-up call. Absent by default, as on self-host. */
    wake?: Context['wake'];
    /** Object storage. Absent by default, as on an install with none configured. */
    storage?: Context['storage'];
  } = {},
): Context {
  const workspaceId = overrides.workspaceId ?? WORKSPACE_ID;
  return {
    db,
    session: { userId: USER_ID, email: 'dev@example.com', activeWorkspaceId: workspaceId },
    actor: { kind: 'human', userId: USER_ID, ...overrides.actor },
    request: { approvalToken: overrides.approvalToken },
    ...(overrides.bus ? { bus: overrides.bus } : {}),
    ...(overrides.secrets ? { secrets: overrides.secrets } : {}),
    ...(overrides.mailer ? { mailer: overrides.mailer } : {}),
    ...(overrides.appUrl ? { appUrl: overrides.appUrl } : {}),
    ...(overrides.log ? { log: overrides.log } : {}),
    ...(overrides.wake ? { wake: overrides.wake } : {}),
    ...(overrides.storage ? { storage: overrides.storage } : {}),
    observed: {},
  };
}
