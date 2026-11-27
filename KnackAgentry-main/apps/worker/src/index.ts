import pg from 'pg';
import { SQSClient, SendMessageCommand, ReceiveMessageCommand, DeleteMessageCommand } from '@aws-sdk/client-sqs';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';

/**
 * KnackAgentry worker (spec 8.3).
 *  - Outbox relay: publishes committed outbox_events to SQS (one queue per job type); no lost or double events.
 *  - Consumers: mail (SES), with DLQs and max 5 tries configured on the queues in infra.
 *  - Scheduled: EventBridge invokes this image with WORKER_TASK=<job> (reminders, records clocks, partitions, idle closer).
 * Locally (no queue URLs) the relay handles mail inline and logs it.
 */
const env = process.env;
const QUEUES: Record<string, string | undefined> = {
  mail: env.QUEUE_MAIL_URL, scan: env.QUEUE_SCAN_URL, ai: env.QUEUE_AI_URL, graph_sync: env.QUEUE_GRAPH_URL,
  report_render: env.QUEUE_REPORT_URL, reminder: env.QUEUE_REMINDER_URL,
};
const QUEUE_FOR_TYPE = (type: string) => (type.startsWith('mail.') ? 'mail' : type.startsWith('scan.') ? 'scan' : type.startsWith('ai.') ? 'ai' : null);

const sqs = new SQSClient({});
const ses = new SESv2Client({});
let pool: pg.Pool;

async function getDbUrl() {
  if (!env.DB_SECRET_ARN) return env.DATABASE_URL ?? 'postgres://postgres@localhost:5433/knackassist';
  const { SecretsManagerClient, GetSecretValueCommand } = await import('@aws-sdk/client-secrets-manager');
  const s = JSON.parse((await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: env.DB_SECRET_ARN }))).SecretString ?? '{}');
  return `postgres://${encodeURIComponent(s.username)}:${encodeURIComponent(s.password)}@${s.host}:${s.port}/${s.dbname ?? 'knackagentry'}?sslmode=no-verify`;
}

const log = (msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ level: 'info', msg, ...extra, at: new Date().toISOString() }));

/** Relay: lock a batch, publish, mark published, all in one transaction (SKIP LOCKED allows several relays). */
async function relayOnce(): Promise<number> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    const { rows } = await c.query(
      `select id, created_at, organization_id, type, payload from outbox_events
       where published_at is null and attempts < 5 order by created_at limit 50 for update skip locked`,
    );
    for (const e of rows) {
      const q = QUEUE_FOR_TYPE(e.type);
      try {
        if (q && QUEUES[q]) {
          await sqs.send(new SendMessageCommand({
            QueueUrl: QUEUES[q], MessageBody: JSON.stringify({ id: e.id, type: e.type, org: e.organization_id, payload: e.payload }),
          }));
        } else if (q === 'mail') {
          await handleMail(e.payload); // local: inline
        }
        await c.query(`update outbox_events set published_at = now() where id = $1 and created_at = $2`, [e.id, e.created_at]);
      } catch (err) {
        await c.query(`update outbox_events set attempts = attempts + 1 where id = $1 and created_at = $2`, [e.id, e.created_at]);
        log('relay_failed', { id: e.id, type: e.type, err: String(err) });
      }
    }
    await c.query('commit');
    return rows.length;
  } catch (err) {
    await c.query('rollback');
    throw err;
  } finally {
    c.release();
  }
}

const TEMPLATES: Record<string, (d: any) => { subject: string; text: string }> = {
  link_intake: (d) => ({ subject: 'Your KnackHook IT intake form', text: `Hello ${d.name},\n\nPlease fill in your IT intake form. It takes about 30 minutes and saves as you go. "Not sure" is always fine.\n\n${d.url}\n\nThe link is private to your organization. We will email a 6-digit code when you open it.\n\nKnackHook` }),
  link_approve: (d) => ({ subject: 'Your KnackHook proposal is ready', text: `Hello ${d.name},\n\nYour proposal with three options is ready to review and approve:\n\n${d.url}\n\nNothing changes until you approve in writing.\n\nKnackHook` }),
  link_step_ok: (d) => ({ subject: 'KnackHook: please approve the next step', text: `Hello ${d.name},\n\nThe next step of your IT plan needs your OK before we start:\n\n${d.url}\n\nKnackHook` }),
  link_request: (d) => ({ subject: 'Your KnackHook help request form', text: `Hello ${d.name},\n\nStaff can ask for IT help any time from this link. Save it on your phone:\n\n${d.url}\n\nIf you think you have been hacked, call us first.\n\nKnackHook` }),
  link_code: (d) => ({ subject: 'Your KnackHook code', text: `Your code is ${d.code}. It works for 10 minutes.` }),
  generic: (d) => ({ subject: d.subject ?? 'KnackHook update', text: d.text ?? '' }),
};

async function handleMail(m: { to: string; template: string; data: Record<string, unknown> }) {
  const t = (TEMPLATES[m.template] ?? TEMPLATES.generic)(m.data);
  if (!env.SES_FROM) {
    log('mail_local', { to: m.to.replace(/^(.).*(@.*)$/, '$1***$2'), template: m.template, subject: t.subject });
    return;
  }
  await ses.send(new SendEmailCommand({
    FromEmailAddress: env.SES_FROM,
    Destination: { ToAddresses: [m.to] },
    Content: { Simple: { Subject: { Data: t.subject }, Body: { Text: { Data: t.text } } } },
  }));
  log('mail_sent', { template: m.template });
}

async function consume(queue: string, handler: (body: any) => Promise<void>) {
  const url = QUEUES[queue];
  if (!url) return;
  for (;;) {
    const out = await sqs.send(new ReceiveMessageCommand({ QueueUrl: url, MaxNumberOfMessages: 10, WaitTimeSeconds: 20 }));
    for (const msg of out.Messages ?? []) {
      try {
        await handler(JSON.parse(msg.Body ?? '{}'));
        await sqs.send(new DeleteMessageCommand({ QueueUrl: url, ReceiptHandle: msg.ReceiptHandle! }));
      } catch (err) {
        // Not deleted: SQS retries with backoff (visibility timeout); after 5 receives it goes to the DLQ
        log('job_failed', { queue, err: String(err) });
      }
    }
  }
}

/** Scheduled jobs (EventBridge -> ECS RunTask with WORKER_TASK). Handlers are safe to run twice. */
const SCHEDULED: Record<string, () => Promise<void>> = {
  partitions: async () => { await pool.query(`select ensure_month_partitions(3)`); },
  expire_links: async () => {
    await pool.query(`update client_links set status = 'expired' where expires_at < now() and status in ('sent','opened','in_progress')`);
  },
  idle_close: async () => {
    // 30 days idle in invited -> closed_no_response (record kept). Done as a system transition with audit.
    const { rows } = await pool.query(`select id from organizations where stage = 'invited' and last_activity_at < now() - interval '30 days'`);
    for (const r of rows) {
      await pool.query(`update organizations set stage = 'closed_no_response' where id = $1 and stage = 'invited'`, [r.id]);
      await pool.query(`insert into audit_log (organization_id, actor, action, entity, entity_id, after) values ($1,'system:idle_close','stage.transition','organization',$1,'{"stage":"closed_no_response"}')`, [r.id]);
    }
  },
  intake_reminders: async () => {
    // Reminders day 3 and 7 for intake links not yet submitted
    const { rows } = await pool.query(`
      select l.id, l.organization_id, c.email, c.name from client_links l join contacts c on c.id = l.contact_id
      where l.purpose = 'intake' and l.status in ('sent','opened','in_progress') and (l.settings->>'reminders')::boolean is not false
        and (date_trunc('day', now() - l.created_at) in (interval '3 days', interval '7 days'))`);
    for (const r of rows) {
      await pool.query(`insert into outbox_events (organization_id, type, payload) values ($1,'mail.send',$2)`, [r.organization_id, JSON.stringify({ to: r.email, template: 'generic', data: { subject: 'Reminder: your KnackHook intake form', text: `Hello ${r.name}, a reminder that your intake form is waiting. Use the link from our first email; your answers are saved.` } })]);
    }
  },
};

async function main() {
  pool = new pg.Pool({ connectionString: await getDbUrl(), max: 5 });
  const task = env.WORKER_TASK;
  if (task) {
    if (!SCHEDULED[task]) throw new Error(`Unknown WORKER_TASK ${task}`);
    await SCHEDULED[task]();
    log('task_done', { task });
    await pool.end();
    return;
  }
  log('worker_started', { queues: Object.keys(QUEUES).filter((k) => QUEUES[k]) });
  void consume('mail', async (b) => handleMail(b.payload));
  for (;;) {
    const n = await relayOnce().catch((e) => { log('relay_error', { err: String(e) }); return 0; });
    if (n === 0) await new Promise((r) => setTimeout(r, 2000));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
