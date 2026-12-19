import { createServer, Server } from 'net';
import knexFactory from 'knex';
import { createTransport } from 'nodemailer';
import { knexSnakeCaseMappers } from 'objection';
import { Mail } from '@/modules/Mail/Mail';
import { MailTransporter } from '@/modules/Mail/MailTransporter.service';
import { addressDomain, describeMailError } from './MailFailures.rules';
import {
  MailFailuresService,
  MAX_WAITING_MAIL_FAILURES,
} from './MailFailures.service';
import { ObMailFailure } from './models/ObMailFailure.model';

type Stmt = { sql: string; bindings: any[] };

/** The real transporter and model; only the database driver is replaced. */
function harness(
  sendMail: any,
  answer: (s: Stmt) => any = () => ({ insertId: 500, affectedRows: 1 }),
) {
  const log: Stmt[] = [];
  const knex = knexFactory({ client: 'mysql2', ...knexSnakeCaseMappers() });
  const client: any = knex.client;
  client.acquireConnection = async () => ({});
  client.releaseConnection = async () => undefined;
  client._query = async (_c: any, obj: any) => {
    const stmt = { sql: obj.sql as string, bindings: obj.bindings as any[] };
    log.push(stmt);
    obj.response = [await answer(stmt), []];
    return obj;
  };
  class Model extends ObMailFailure {}
  Model.knex(knex);
  const transporter = new MailTransporter({ sendMail } as any);
  const failures = new MailFailuresService(transporter, Model as any);
  (failures as any).logger = { error: jest.fn() };
  failures.onModuleInit();
  return { log, transporter, failures };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));
const mail = (to: string | string[]) =>
  new Mail().setTo(to).setSubject('Invoice 42').setContent('Due: 99.50');

describe('the failure code', () => {
  it.each([
    [{ code: 'EAUTH', responseCode: 535 }, 'MAIL_LOGIN_FAILED', 535],
    [{ code: 'EDNS' }, 'MAIL_CONNECTION_FAILED', null],
    [{ code: 'ETIMEDOUT' }, 'MAIL_TIMED_OUT', null],
    [{ code: 'ETLS' }, 'MAIL_TLS_FAILED', null],
    // MAIL_SECURE=true on a plaintext port: nodemailer says ESOCKET.
    [
      {
        code: 'ESOCKET',
        library: 'SSL routines',
        message: 'error:0A00010B:SSL routines:wrong version number',
      },
      'MAIL_TLS_FAILED',
      null,
    ],
    [
      { code: 'ESOCKET', message: 'self-signed certificate (TLS)' },
      'MAIL_TLS_FAILED',
      null,
    ],
    [{ code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }, 'MAIL_TLS_FAILED', null],
    [
      { code: 'ESOCKET', message: 'read ECONNRESET' },
      'MAIL_CONNECTION_FAILED',
      null,
    ],
    [{ code: 'EENVELOPE', responseCode: 550 }, 'MAIL_ADDRESS_REFUSED', 550],
    [{ code: 'secret', responseCode: 'secret' }, 'MAIL_FAILED', null],
    [{ code: 'EMESSAGE', responseCode: 9999 }, 'MAIL_MESSAGE_REFUSED', null],
    [null, 'MAIL_FAILED', null],
    ['text', 'MAIL_FAILED', null],
  ])('of %j', (error, errorCode, smtpStatus) => {
    expect(describeMailError(error)).toEqual({ errorCode, smtpStatus });
  });
});

describe('the recipient domain', () => {
  it.each([
    ['jane@Customer.example', 'customer.example'],
    ['"a@b.example" <jane@customer.example>', 'customer.example'],
    [['jane@one.example', 'joe@two.example'], 'one.example'],
    ['jane@one.example, joe@two.example', 'one.example'],
    ['jane', null],
    ['jane@one.example some text', null],
    [[], null],
    [undefined, null],
    [{ address: 'jane@one.example' }, null],
  ])('of %j', (to: any, domain) => {
    expect(addressDomain(to)).toBe(domain);
  });
});

describe('recording a failure', () => {
  const failure = Object.assign(
    new Error('550 jane@customer.example unknown'),
    {
      code: 'EENVELOPE',
      responseCode: 550,
      response: '550 jane@customer.example unknown',
    },
  );

  it('keeps the code and the domain, and only the newest rows', async () => {
    const h = harness(jest.fn().mockRejectedValue(failure));
    await expect(
      h.transporter.send(mail('jane@customer.example')),
    ).rejects.toBe(failure);
    await flush();

    expect(h.log).toHaveLength(2);
    expect(h.log[0].sql).toMatch(/^insert into `ob_mail_failures`/);
    expect(h.log[0].bindings).toHaveLength(4);
    expect(h.log[0].bindings).toEqual(
      expect.arrayContaining([
        'MAIL_ADDRESS_REFUSED',
        550,
        'customer.example',
        expect.any(Date),
      ]),
    );
    expect(h.log[1].sql).toMatch(
      /^delete from `ob_mail_failures` where `id` <=/,
    );
    expect(h.log[1].bindings).toEqual([300]);
    expect(JSON.stringify(h.log)).not.toMatch(/jane|Invoice|99\.50|unknown/);
  });

  it('records a recipient that was refused while others were not', async () => {
    const info = {
      rejected: ['jane@customer.example'],
      rejectedErrors: [failure],
    };
    const h = harness(jest.fn().mockResolvedValue(info));
    await expect(
      h.transporter.send(mail(['joe@other.example', 'jane@customer.example'])),
    ).resolves.toBe(info);
    await flush();
    expect(h.log[0].bindings).toContain('customer.example');
  });

  it('records nothing for an email that was sent', async () => {
    const h = harness(jest.fn().mockResolvedValue({ rejected: [] }));
    await h.transporter.send(mail('jane@customer.example'));
    await flush();
    expect(h.log).toEqual([]);
  });

  it('leaves the result of the send alone when it cannot be written', async () => {
    const h = harness(jest.fn().mockRejectedValue(failure), () => {
      throw new Error('database gone');
    });
    await expect(h.transporter.send(mail('a@b.example'))).rejects.toBe(failure);
    await flush();
    // And the next one is tried again.
    await expect(h.transporter.send(mail('a@b.example'))).rejects.toBe(failure);
    await flush();
    expect(h.log).toHaveLength(2);
  });

  it('does not let the sender wait for the database, or a listener fail it', async () => {
    const h = harness(
      jest.fn().mockRejectedValue(failure),
      () => new Promise(() => undefined),
    );
    h.transporter.onFailure(() => {
      throw new Error('listener');
    });
    await expect(h.transporter.send(mail('a@b.example'))).rejects.toBe(failure);
  });

  it('keeps a bounded number waiting, and goes on afterwards', async () => {
    let release: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const h = harness(jest.fn(), async () => {
      await gate;
      return { insertId: 1, affectedRows: 1 };
    });
    const writes = Array.from({ length: MAX_WAITING_MAIL_FAILURES + 30 }, () =>
      h.failures.record(failure, 'a@b.example'),
    );
    release!();
    await Promise.all(writes);
    const inserts = () => h.log.filter((s) => /^insert/.test(s.sql)).length;
    expect(inserts()).toBe(MAX_WAITING_MAIL_FAILURES);
    await h.failures.record(failure, 'a@b.example');
    expect(inserts()).toBe(MAX_WAITING_MAIL_FAILURES + 1);
  });
});

describe('with a real mail server connection', () => {
  let server: Server;
  afterEach(() => new Promise((resolve) => server.close(resolve)));

  it('reduces a refused recipient to a code', async () => {
    server = createServer((socket) => {
      socket.on('error', () => undefined);
      socket.write('220 test\r\n');
      socket.on('data', (data) => {
        const line = data.toString();
        if (/^RCPT/i.test(line)) {
          socket.write('550 no mailbox jane@customer.example\r\n');
        } else {
          socket.write('250 ok\r\n');
        }
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const { port } = server.address() as any;
    const real = createTransport({ host: '127.0.0.1', port, secure: false });
    const h = harness((options: any) =>
      real.sendMail({ ...options, from: 'books@example.com' }),
    );

    await expect(
      h.transporter.send(mail('jane@customer.example')),
    ).rejects.toThrow();
    await flush();
    expect(h.log[0].bindings).toEqual(
      expect.arrayContaining(['MAIL_ADDRESS_REFUSED', 550, 'customer.example']),
    );
    expect(JSON.stringify(h.log)).not.toContain('jane');
  });
});
