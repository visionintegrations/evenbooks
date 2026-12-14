import {
  StatementMailService,
  statementMailHtml,
} from './StatementMail.service';
import { SALES_MAIL_ERRORS } from './SalesMail.rules';

const statement = {
  customer: { id: 7, displayName: 'Pine & Co', email: 'ar@pine.example' },
  statementDate: '2026-12-31',
};

function make(
  opts: {
    configured?: boolean;
    sendFails?: boolean;
    recordFails?: boolean;
  } = {},
) {
  const sent: any[] = [];
  const recorded: any[] = [];
  const statements = { preview: jest.fn(async () => statement) };
  const pdf = { pdf: jest.fn(async () => Buffer.from('%PDF-1.4')) };
  const transporter = {
    send: jest.fn(async (mail: any) => {
      if (opts.sendFails) throw new Error('ECONNREFUSED');
      sent.push(mail);
    }),
  };
  const salesMail = {
    isConfigured: () => opts.configured ?? true,
    record: jest.fn(async (...args: any[]) => {
      if (opts.recordFails) throw new Error('insert failed');
      recorded.push(args);
    }),
  };
  const svc = new StatementMailService(
    statements as any,
    pdf as any,
    transporter as any,
    salesMail as any,
  );
  return { svc, sent, recorded, statements, pdf };
}

const dto = (over: Record<string, unknown> = {}) => ({
  to: ['AR@pine.example'],
  cc: [],
  subject: 'Your statement',
  message: 'Hello <team>\nSee attached.',
  attachPdf: true,
  statementType: 'open_item' as const,
  ...over,
});

describe('StatementMailService', () => {
  it('refuses when SMTP is not configured, before building anything', async () => {
    const { svc, statements } = make({ configured: false });
    await expect(svc.send(7, dto())).rejects.toMatchObject({
      errorType: SALES_MAIL_ERRORS.MAIL_NOT_CONFIGURED,
    });
    expect(statements.preview).not.toHaveBeenCalled();
  });

  it('needs at least one To address', async () => {
    const { svc } = make();
    await expect(svc.send(7, dto({ to: [] }))).rejects.toMatchObject({
      errorType: SALES_MAIL_ERRORS.MAIL_RECIPIENT_REQUIRED,
    });
  });

  it('rejects an invalid Cc', async () => {
    const { svc } = make();
    await expect(svc.send(7, dto({ cc: ['nope'] }))).rejects.toMatchObject({
      errorType: SALES_MAIL_ERRORS.MAIL_RECIPIENT_INVALID,
    });
  });

  it('sends the statement with the PDF attached and records it', async () => {
    const { svc, sent, recorded, statements } = make();
    const out = await svc.send(7, dto());
    expect(statements.preview).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ statementType: 'open_item' }),
    );
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual(['ar@pine.example']);
    expect(sent[0].subject).toBe('Your statement');
    expect(sent[0].attachments).toEqual([
      { filename: 'statement-2026-12-31.pdf', content: expect.any(Buffer) },
    ]);
    expect(sent[0].content).toContain('Hello &lt;team&gt;<br>');
    expect(recorded).toEqual([
      ['statement', 7, ['ar@pine.example'], 'Your statement'],
    ]);
    expect(out).toEqual({ sent: true, to: ['ar@pine.example'] });
  });

  it('skips the PDF when attachPdf is false', async () => {
    const { svc, sent, pdf } = make();
    await svc.send(7, dto({ attachPdf: false }));
    expect(pdf.pdf).not.toHaveBeenCalled();
    expect(sent[0].attachments ?? []).toEqual([]);
  });

  it('maps a transport failure to MAIL_SEND_FAILED and records nothing', async () => {
    const { svc, recorded } = make({ sendFails: true });
    await expect(svc.send(7, dto())).rejects.toMatchObject({
      errorType: SALES_MAIL_ERRORS.MAIL_SEND_FAILED,
    });
    expect(recorded).toEqual([]);
  });

  it('still reports sent when the log insert fails after the email went out', async () => {
    const { svc, sent } = make({ recordFails: true });
    await expect(svc.send(7, dto())).resolves.toEqual({
      sent: true,
      to: ['ar@pine.example'],
    });
    expect(sent).toHaveLength(1);
  });

  it('escapes the message into simple HTML', () => {
    expect(statementMailHtml('a & b\n<c>')).toBe(
      '<p>a &amp; b<br>&lt;c&gt;</p>',
    );
  });
});
