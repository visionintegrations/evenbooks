import { SendInviteUsersMailMessage } from './SendInviteUsersMailMessage.service';

describe('SendInviteUsersMailMessage', () => {
  const fromUser = {
    firstName: 'Pat',
    lastName: 'Owner',
    email: 'owner@example.com',
  } as any;
  const invite = { email: 'invitee@example.com', token: 'tok' } as any;

  const buildService = (send: jest.Mock) =>
    new SendInviteUsersMailMessage(
      { send } as any,
      {
        getTenant: jest
          .fn()
          .mockResolvedValue({ metadata: { name: 'Sample Co' } }),
      } as any,
      { get: jest.fn().mockReturnValue('http://localhost') } as any,
    );

  beforeAll(() => {
    (global as any).__images_dirname = '/tmp';
  });

  it('rejects with the SMTP error instead of leaving an unhandled rejection', async () => {
    const smtpError = Object.assign(
      new Error('connect ECONNREFUSED 127.0.0.1:587'),
      { code: 'ECONNREFUSED' },
    );
    const send = jest.fn().mockRejectedValue(smtpError);
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);

    try {
      await expect(
        buildService(send).sendInviteMail(fromUser, invite),
      ).rejects.toBe(smtpError);
      // Let any stray promise rejections surface before asserting.
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('resolves once the mail is sent', async () => {
    const send = jest.fn().mockResolvedValue({ messageId: 'x' });
    await expect(
      buildService(send).sendInviteMail(fromUser, invite),
    ).resolves.toBeUndefined();
    expect(send.mock.calls[0][0].to).toBe('invitee@example.com');
  });
});
