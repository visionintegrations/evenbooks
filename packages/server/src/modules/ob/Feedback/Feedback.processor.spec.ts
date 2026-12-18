import { feedbackBackoff } from './Feedback.processor';
import { GithubIssueError } from './GithubIssueClient';

describe('feedbackBackoff', () => {
  it('doubles from 30 seconds', () => {
    expect(feedbackBackoff(1)).toBe(30_000);
    expect(feedbackBackoff(3)).toBe(120_000);
  });
  it('honours a longer Retry-After, never a shorter one', () => {
    const long = new GithubIssueError('github_429', true, false, 300_000);
    const short = new GithubIssueError('github_429', true, false, 1_000);
    expect(feedbackBackoff(1, 'custom', long)).toBe(300_000);
    expect(feedbackBackoff(1, 'custom', short)).toBe(30_000);
  });
});
