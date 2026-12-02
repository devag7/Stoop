#!/usr/bin/env node
// Finish the hosted Stoop setup in one run, on your own computer.
//
//   pnpm install && pnpm --filter @stoop/realtime build
//   node scripts/hosted-setup.mjs            # does it
//   node scripts/hosted-setup.mjs --dry-run  # shows what it would do, changes nothing
//
// It asks for five things you can only get from a dashboard, makes every other
// secret itself, and sends each one straight to where it belongs: Vercel
// (sensitive settings), the Cloudflare Worker (secrets), Supabase (Auth
// settings, through its Management API) and the database (the app role's
// password). Nothing is printed, written to disk or sent anywhere else.
//
// Safe to run again: it overwrites what it set last time with fresh values,
// so the app, the Worker and the database always end up agreeing.
//
// Needs: Node 22, pnpm, psql (brew install libpq && brew link --force libpq),
// and the repository on `main`. It logs in to Vercel and Cloudflare in your
// browser if you are not logged in already.

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DRY = process.argv.includes('--dry-run');

// What this deploy is. None of these are secret.
const PROJECT_REF = 'hveaapcoxdtudlxzcmhz';
const CLOUDFLARE_ACCOUNT = 'ecfbb26a5dcddc8c7d8a9add747e5e17';
const VERCEL_PROJECT = 'stoop';
const VERCEL_SCOPE = 'devagarwalla2004-6429s-projects';
const VERCEL_CLI = 'vercel@68.0.0';
const SITE = 'https://stoop.devshipit.com';
const VERCEL_ADDRESS = 'https://stoop-gilt.vercel.app';
const MAIL_FROM = 'stoop@devshipit.com';
const TEMPLATES = [
  // Supabase field stem, file in infra/supabase/templates/
  ['confirmation', 'confirm-signup.html'],
  ['magic_link', 'magic-link.html'],
  ['recovery', 'reset-password.html'],
  ['email_change', 'change-email.html'],
  ['invite', 'invite.html'],
];

const say = (line = '') => process.stdout.write(`${line}\n`);
const step = (line) => say(`\n▸ ${line}`);
const fail = (line) => {
  process.stderr.write(`\n✗ ${line}\n`);
  process.exit(1);
};

// ---------------------------------------------------------------------------
// Input. Secrets are read without echo; piped input (tests) is read by line.

let piped;
async function pipedLines() {
  if (!piped) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    piped = Buffer.concat(chunks).toString('utf8').split(/\r?\n/);
  }
  return piped.shift() ?? '';
}

function hidden(question) {
  return new Promise((resolve) => {
    const input = process.stdin;
    let value = '';
    process.stdout.write(question);
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    const onData = (text) => {
      for (const char of text) {
        if (char === '\u0003') {
          input.setRawMode(false);
          process.stdout.write('\n');
          process.exit(130);
        }
        if (char === '\r' || char === '\n') {
          input.removeListener('data', onData);
          input.setRawMode(false);
          input.pause();
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else value += char;
      }
    };
    input.on('data', onData);
  });
}

async function ask(question, where) {
  say(`\n  ${where}`);
  const value = (process.stdin.isTTY ? await hidden(`  ${question}: `) : await pipedLines()).trim();
  if (!value) fail(`${question} is required.`);
  return value;
}

// ---------------------------------------------------------------------------
// Running other tools. Secrets go in on stdin or in the environment, never in
// the command line, where other programs on the machine could read them.

function run(command, args, { input, env, cwd, quiet } = {}) {
  const result = spawnSync(command, args, {
    cwd: cwd ?? ROOT,
    input,
    env: { ...process.env, ...env },
    stdio: [input === undefined ? 'inherit' : 'pipe', quiet ? 'pipe' : 'inherit', 'pipe'],
    encoding: 'utf8',
  });
  if (result.error) fail(`${command} could not start: ${result.error.message}`);
  return result;
}

function must(result, what) {
  if (result.status !== 0) {
    fail(`${what} failed.\n${(result.stderr || result.stdout || '').trim().slice(-1500)}`);
  }
  return result;
}

function has(command) {
  return spawnSync(command, ['--version'], { stdio: 'ignore' }).status === 0;
}

// ---------------------------------------------------------------------------
// The database URL Supabase gives you, taken apart for psql.

function parseSessionUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail('That is not a connection string. Copy it from Supabase → Connect → Session pooler.');
  }
  if (!/^postgres(ql)?:$/.test(url.protocol))
    fail('The connection string must start with postgresql://');
  const user = decodeURIComponent(url.username);
  if (user !== `postgres.${PROJECT_REF}`) {
    fail(`The user should be postgres.${PROJECT_REF} (the session pooler string), not "${user}".`);
  }
  if (!url.hostname.endsWith('pooler.supabase.com')) {
    fail('Use the Session pooler string (its host ends in pooler.supabase.com).');
  }
  if (!url.password || url.password.includes('YOUR-PASSWORD')) {
    fail('Put your database password into the string in place of [YOUR-PASSWORD].');
  }
  return {
    host: url.hostname,
    port: url.port || '5432',
    user,
    password: decodeURIComponent(url.password),
    database: url.pathname.replace(/^\//, '') || 'postgres',
  };
}

function psql(conn, sql) {
  return run('psql', ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1'], {
    input: sql,
    quiet: true,
    env: {
      PGHOST: conn.host,
      PGPORT: conn.port,
      PGUSER: conn.user,
      PGPASSWORD: conn.password,
      PGDATABASE: conn.database,
      PGSSLMODE: 'require',
      PGCONNECT_TIMEOUT: '15',
    },
  });
}

// ---------------------------------------------------------------------------
// Supabase Management API.

async function supabase(token, method, path, body) {
  const response = await fetch(`https://api.supabase.com/v1/projects/${PROJECT_REF}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    fail(
      `Supabase ${method} ${path} answered ${response.status}: ${text.slice(0, 300)}
Check the access token (Supabase → Account → Access Tokens) and that it belongs to the account that owns the project.`,
    );
  }
  return text ? JSON.parse(text) : null;
}

function template(file) {
  const html = readFileSync(join(ROOT, 'infra/supabase/templates', file), 'utf8');
  const subject = html.match(/Subject:\s*(.+)/)?.[1]?.trim();
  if (!subject) fail(`No "Subject:" line in infra/supabase/templates/${file}.`);
  return { subject, html };
}

// ---------------------------------------------------------------------------

async function main() {
  say(DRY ? 'Stoop hosted setup (dry run: nothing will change)' : 'Stoop hosted setup');

  step('Checking tools');
  for (const tool of ['psql', 'npx', 'pnpm']) {
    if (!has(tool)) {
      fail(
        tool === 'psql'
          ? 'psql is missing. Install it: brew install libpq && brew link --force libpq'
          : `${tool} is missing.`,
      );
    }
  }
  let generateTicketKeys;
  try {
    ({ generateTicketKeys } = await import(
      new URL('../packages/realtime/dist/ticket.js', import.meta.url).href
    ));
  } catch {
    fail('Build the shared package first: pnpm install && pnpm --filter @stoop/realtime build');
  }
  const templates = TEMPLATES.map(([field, file]) => ({ field, ...template(file) }));
  say('  ok');

  if (!DRY) {
    step('Signing in to Vercel and Cloudflare (a browser opens only if needed)');
    if (run('npx', ['--yes', VERCEL_CLI, 'whoami'], { quiet: true }).status !== 0) {
      must(run('npx', ['--yes', VERCEL_CLI, 'login']), 'Vercel login');
    }
    const edge = join(ROOT, 'apps/edge');
    if (run('npx', ['wrangler', 'whoami'], { cwd: edge, quiet: true }).status !== 0) {
      must(run('npx', ['wrangler', 'login'], { cwd: edge }), 'Cloudflare login');
    }
    say('  ok');
  }

  step('Five things from your dashboards (pasted values are not shown)');
  const session = parseSessionUrl(
    await ask(
      'Session pooler connection string',
      'Supabase → project Stoop → Connect → Session pooler. Put your database password in it.',
    ),
  );
  const supabaseToken = await ask(
    'Supabase access token',
    'Supabase → your avatar → Account preferences → Access Tokens → Generate new token.',
  );
  const r2KeyId = await ask(
    'R2 access key ID',
    'Cloudflare → R2 → Manage API tokens → the token for bucket "stoop" (Access Key ID).',
  );
  const r2Secret = await ask('R2 secret access key', 'Same R2 token page (Secret Access Key).');
  const resendKey = await ask(
    'Resend API key',
    'resend.com → API Keys → Create API Key (Sending access, domain devshipit.com).',
  );

  step('Making the rest');
  const apiPassword = randomBytes(24).toString('hex');
  const encryptionKey = randomBytes(32).toString('hex');
  const edgeInternalKey = randomBytes(32).toString('base64url');
  const tickets = await generateTicketKeys();
  const databaseUrl =
    `postgresql://stoop_api.${PROJECT_REF}:${apiPassword}@${session.host}:6543/` +
    `${session.database}?sslmode=require`;
  say('  app role password, encryption key, edge key, ticket key pair: made');

  if (DRY) {
    say('\nWould now:');
    say(`  • set the database role stoop_api's password over ${session.host}:${session.port}`);
    say('  • check the app can sign in through the transaction pooler (port 6543)');
    say(`  • read the Supabase secret key and set Auth: Site URL ${SITE}, SMTP via Resend,`);
    say(
      `    sender ${MAIL_FROM}, links valid 1 hour, templates: ${templates.map((t) => t.subject).join(' / ')}`,
    );
    say(
      `  • add 9 sensitive settings to Vercel project ${VERCEL_PROJECT}: DATABASE_URL, SUPABASE_SECRET_KEY, ENCRYPTION_MASTER_KEY,`,
    );
    say(
      '    EDGE_INTERNAL_KEY, EDGE_TICKET_PRIVATE_KEY, S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, SMTP_PASSWORD',
    );
    say('  • set the Worker secret EDGE_INTERNAL_KEY and redeploy it with the new public key');
    say('\nDry run finished. Nothing was changed.');
    return;
  }

  step('Database: the app role');
  must(
    psql(session, `ALTER ROLE stoop_api WITH LOGIN PASSWORD '${apiPassword}';\n`),
    'Setting the stoop_api password',
  );
  const appConn = {
    host: session.host,
    port: '6543',
    user: `stoop_api.${PROJECT_REF}`,
    password: apiPassword,
    database: session.database,
  };
  // The pooler can take a few seconds to see a new password.
  let signedIn = false;
  for (let attempt = 0; attempt < 6 && !signedIn; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 5000));
    signedIn = psql(appConn, 'select 1;\n').status === 0;
  }
  if (!signedIn) fail('The app role could not sign in through the transaction pooler (port 6543).');
  say('  stoop_api can sign in through the transaction pooler');

  step('Supabase: secret key and Auth settings');
  const keys = await supabase(supabaseToken, 'GET', '/api-keys?reveal=true');
  let secret = keys?.find(
    (k) => k.type === 'secret' && k.api_key?.startsWith('sb_secret_'),
  )?.api_key;
  if (!secret) {
    const made = await supabase(supabaseToken, 'POST', '/api-keys?reveal=true', {
      type: 'secret',
      name: 'stoop_app',
      description: 'Stoop app server (Vercel)',
    });
    secret = made?.api_key;
  }
  if (!secret?.startsWith('sb_secret_')) fail('Could not read or create a Supabase secret key.');
  const auth = {
    site_url: SITE,
    uri_allow_list: `${SITE}/**,${VERCEL_ADDRESS}/**`,
    mailer_autoconfirm: false,
    mailer_secure_email_change_enabled: true,
    mailer_otp_exp: 3600,
    smtp_admin_email: MAIL_FROM,
    smtp_sender_name: 'Stoop',
    smtp_host: 'smtp.resend.com',
    smtp_port: '465',
    smtp_user: 'resend',
    smtp_pass: resendKey,
  };
  for (const t of templates) {
    auth[`mailer_subjects_${t.field}`] = t.subject;
    auth[`mailer_templates_${t.field}_content`] = t.html;
  }
  await supabase(supabaseToken, 'PATCH', '/config/auth', auth);
  say('  secret key read; Site URL, SMTP, link expiry and 5 email templates set');

  step('Vercel: sensitive settings');
  const settings = {
    DATABASE_URL: databaseUrl,
    SUPABASE_SECRET_KEY: secret,
    ENCRYPTION_MASTER_KEY: encryptionKey,
    EDGE_INTERNAL_KEY: edgeInternalKey,
    EDGE_TICKET_PRIVATE_KEY: tickets.privateKey,
    S3_ENDPOINT: `https://${CLOUDFLARE_ACCOUNT}.r2.cloudflarestorage.com`,
    S3_ACCESS_KEY_ID: r2KeyId,
    S3_SECRET_ACCESS_KEY: r2Secret,
    SMTP_PASSWORD: resendKey,
  };
  for (const [name, value] of Object.entries(settings)) {
    must(
      run(
        'npx',
        [
          '--yes',
          VERCEL_CLI,
          'env',
          'add',
          name,
          '--environment',
          'production',
          '--sensitive',
          '--force',
          '--yes',
          '--project',
          VERCEL_PROJECT,
          '--scope',
          VERCEL_SCOPE,
        ],
        { input: value, quiet: true },
      ),
      `Adding ${name} to Vercel`,
    );
    say(`  ${name}`);
  }

  step('Cloudflare: the Worker');
  const edge = join(ROOT, 'apps/edge');
  const cf = { CLOUDFLARE_ACCOUNT_ID: CLOUDFLARE_ACCOUNT };
  must(
    run('npx', ['wrangler', 'secret', 'put', 'EDGE_INTERNAL_KEY'], {
      cwd: edge,
      input: edgeInternalKey,
      env: cf,
      quiet: true,
    }),
    'Setting the Worker secret',
  );
  must(
    run(
      'npx',
      [
        'wrangler',
        'deploy',
        '--keep-vars',
        '--var',
        `APP_ORIGIN:${SITE},${VERCEL_ADDRESS}`,
        '--var',
        `API_ORIGIN:${SITE}`,
        '--var',
        `EDGE_TICKET_PUBLIC_KEY:${tickets.publicKey}`,
      ],
      { cwd: edge, env: cf, quiet: true },
    ),
    'Deploying the Worker',
  );
  say('  secret set, redeployed with the new public key');

  say('\n✓ Done. Tell Claude "setup done": it redeploys the site and tests it end to end.');
}

main().catch((error) => fail(error?.message ?? String(error)));
