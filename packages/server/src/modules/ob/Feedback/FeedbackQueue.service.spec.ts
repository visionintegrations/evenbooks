import { FeedbackQueue, ENQUEUE_TIMEOUT_MS } from './FeedbackQueue.service';

describe('FeedbackQueue.enqueue', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('gives up when the queue never answers (Redis down)', async () => {
    const queue = { add: jest.fn(() => new Promise(() => undefined)) };
    const service = new FeedbackQueue(queue as any);
    const result = service.enqueue(1);
    const assertion = expect(result).rejects.toThrow('timed out');
    await jest.advanceTimersByTimeAsync(ENQUEUE_TIMEOUT_MS + 1);
    await assertion;
  });

  it('adds the job when the queue answers', async () => {
    const queue = { add: jest.fn().mockResolvedValue(undefined) };
    await new FeedbackQueue(queue as any).enqueue(4);
    expect(queue.add).toHaveBeenCalledWith(
      'send',
      { feedbackId: 4 },
      expect.objectContaining({ jobId: 'ob-feedback-4' }),
    );
  });
});
