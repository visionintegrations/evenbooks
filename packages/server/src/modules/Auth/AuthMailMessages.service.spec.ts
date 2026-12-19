import { AuthenticationMailMesssages } from './AuthMailMessages.esrvice';
import { AuthMailSubscriber } from './subscribers/AuthMail.subscriber';
import { SendInviteUsersMailMessage } from '../UsersModule/commands/SendInviteUsersMailMessage.service';

/** The link of the mail's button, as a mail client reads it. */
const buttonLink = (html: string) =>
  html
    .match(/<a href="([^"]+)" target="_blank"/)[1]
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
    .replace(/&amp;/g, '&');

const config = { get: () => 'https://books.example.test' } as any;

describe('account mails', () => {
  beforeAll(() => {
    (global as any).__static_dirname = '/static';
    (global as any).__images_dirname = '/static/images';
  });

  const messages = () => new AuthenticationMailMesssages(config, {} as any);

  it('links the verification mail to the web app confirmation page', () => {
    const { html } = messages().signupVerificationMail(
      'pat+books@example.test',
      'Pat',
      'abc123',
    );
    expect(buttonLink(html)).toBe(
      'https://books.example.test/auth/email_confirmation?token=abc123&email=pat%2Bbooks%40example.test',
    );
    expect(html).not.toMatch(/bigcapital\.ly/i);
  });

  it('links the reset mail to the web app reset page', () => {
    const { html } = messages().resetPasswordMessage(
      { email: 'pat@example.test', firstName: 'Pat', lastName: 'A' } as any,
      'rt1',
    );
    expect(buttonLink(html)).toBe(
      'https://books.example.test/auth/reset_password/rt1',
    );
    expect(html).not.toMatch(/bigcapital\.ly/i);
  });

  it('uses the program name in the subject and the body, escaped', () => {
    const name = 'Tom & <Jerry> "Books"';
    const m = messages();
    const verify = m.signupVerificationMail('a@example.test', 'Pat', 't', name);
    const reset = m.resetPasswordMessage(
      { email: 'a@example.test', firstName: 'Pat', lastName: 'A' } as any,
      't',
      name,
    );
    for (const mail of [verify, reset]) {
      expect(mail.subject).toContain(name);
      expect(mail.html).toContain('Tom &amp; &lt;Jerry&gt;');
      expect(mail.html).not.toContain('<Jerry>');
      expect(mail.html).not.toMatch(/bigcapital|cid:/i);
      expect(mail.attachments ?? []).toHaveLength(0);
    }
  });

  it('defaults to Evenbooks in the mail', () => {
    const { subject, html } = messages().signupVerificationMail(
      'a@example.test',
      'Pat',
      't',
    );
    expect(subject).toBe('Evenbooks - Verify your email');
    expect(html).toContain('Sent by Evenbooks');
  });

  it('links the invitation mail to the web app accept page', async () => {
    const send = jest.fn();
    await new SendInviteUsersMailMessage(
      { send } as any,
      { getTenant: async () => ({ metadata: { name: 'Sample Co' } }) } as any,
      config,
    ).sendInviteMail(
      { firstName: 'Pat', lastName: 'A', email: 'pat@example.test' } as any,
      { email: 'new@example.test', token: 'inv1' } as any,
    );
    const { html } = send.mock.calls[0][0];
    expect(buttonLink(html)).toBe(
      'https://books.example.test/auth/invite/inv1/accept',
    );
    expect(html).not.toMatch(/bigcapital\.ly/i);
  });
});

describe('AuthMailSubscriber verification mail', () => {
  const signUp = async (user: Record<string, unknown>) => {
    const add = jest.fn();
    await new AuthMailSubscriber(
      {} as any,
      { add } as any,
    ).handleSignupSendVerificationMail({ user } as any);
    return add;
  };

  it('is queued with the token when the address needs confirming', async () => {
    const add = await signUp({
      email: 'pat@example.test',
      firstName: 'Pat',
      verifyToken: 'abc123',
      verified: false,
    });
    expect(add).toHaveBeenCalledWith(
      expect.anything(),
      { email: 'pat@example.test', fullName: 'Pat', token: 'abc123' },
      expect.anything(),
    );
  });

  it('is not queued when there is no token to confirm', async () => {
    const add = await signUp({
      email: 'pat@example.test',
      firstName: 'Pat',
      verifyToken: '',
      verified: true,
    });
    expect(add).not.toHaveBeenCalled();
  });
});
