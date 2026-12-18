import {
  buildIssue,
  buildTitle,
  cleanMessage,
  cleanVersion,
  decodeStored,
  encodeForStorage,
  fenceText,
  parseRepo,
  readFeedbackConfig,
  scrubPagePath,
} from './Feedback.rules';

describe('feedback config', () => {
  it('is off unless both values are set', () => {
    expect(readFeedbackConfig({})).toBeNull();
    expect(readFeedbackConfig({ FEEDBACK_GITHUB_TOKEN: 't' })).toBeNull();
    expect(readFeedbackConfig({ FEEDBACK_GITHUB_REPO: 'a/b' })).toBeNull();
    expect(
      readFeedbackConfig({
        FEEDBACK_GITHUB_TOKEN: 't',
        FEEDBACK_GITHUB_REPO: 'a/b',
      }),
    ).toEqual({ token: 't', repo: 'a/b' });
  });
  it('is off for an invalid repo or token', () => {
    for (const repo of [
      'a',
      'a/b/c',
      '../x',
      'a/..',
      'a b/c',
      'a/b?x=1',
      'https://github.com/a/b',
      '-a/b',
      'a/b.git',
      '',
    ]) {
      expect(parseRepo(repo)).toBeNull();
    }
    expect(
      readFeedbackConfig({
        FEEDBACK_GITHUB_TOKEN: 'a b',
        FEEDBACK_GITHUB_REPO: 'a/b',
      }),
    ).toBeNull();
  });
  it('accepts normal owner/name values', () => {
    expect(parseRepo('some-org/my.repo_1')).toBe('some-org/my.repo_1');
  });
});

describe('page path scrubbing', () => {
  it.each([
    ['/sales/invoices/123?tab=x#top', '/sales/invoices/:id'],
    [
      '/customers/3f2504e0-4f89-11d3-9a0c-0305e82c3301/edit',
      '/customers/:id/edit',
    ],
    ['https://example.test/reports/aging?customer=Acme', '/reports/aging'],
    ['/bills/a1b2c3d4e5f6', '/bills/:id'],
    ['/search/John Smith', '/search/:id'],
    ['relative/path', '/'],
    [undefined, '/'],
    ['/', '/'],
  ])('%s -> %s', (input, expected) => {
    expect(scrubPagePath(input)).toBe(expected);
  });
  it('bounds the length and depth', () => {
    expect(
      scrubPagePath('/a/b/c/d/e/f/g/h/i/j').split('/').length,
    ).toBeLessThanOrEqual(9);
    expect(scrubPagePath('/' + 'a'.repeat(5000)).length).toBeLessThanOrEqual(
      200,
    );
  });
});

describe('issue content', () => {
  it('fences text longer than any backtick run', () => {
    const out = fenceText('x ```` y `` z');
    expect(out.startsWith('`````text\n')).toBe(true);
    expect(out.endsWith('\n`````')).toBe(true);
    expect(fenceText('plain').startsWith('```text\n')).toBe(true);
  });
  it('keeps mentions, references, html and images inside the fence only', () => {
    const msg =
      'hi @octocat see #12 and abc1234 <img src="http://x/y.png"> ![a](http://x)';
    const { body, title } = buildIssue({
      kind: 'problem',
      message: msg,
      page: '/x',
      appVersion: '1.0.0',
    });
    const [head, rest] = body.split('```text\n');
    expect(head).not.toMatch(/@octocat|#12|<img/);
    expect(rest).toContain(msg);
    expect(title.replace(/^\[Problem\] /, '')).not.toMatch(/[@#<>!\[\]()]/);
    expect(title).not.toMatch(/abc1234/);
  });
  it('bounds and prefixes the title, and handles an empty first line', () => {
    expect(buildTitle('idea', 'x'.repeat(500)).length).toBeLessThanOrEqual(80);
    expect(buildTitle('idea', '\n\nsecond line\nthird')).toBe(
      '[Idea] second line',
    );
    expect(buildTitle('problem', '@@@')).toBe('[Problem] Feedback');
  });
  it('labels by kind and carries no identity', () => {
    const issue = buildIssue({
      kind: 'idea',
      message: 'Add dark mode',
      page: '/invoices/42?name=Jane',
      appVersion: '1.2.3',
    });
    expect(issue.labels).toEqual(['idea']);
    expect(issue.body).toContain('`/invoices/:id`');
    expect(issue.body).toContain('`1.2.3`');
    expect(issue.body).not.toContain('Jane');
  });
  it('cleans message, version', () => {
    expect(cleanMessage('a\r\nb\u0000\u202e')).toBe('a\nb');
    expect(cleanMessage('x'.repeat(5000)).length).toBe(2000);
    expect(cleanVersion('1.0.0-beta.1')).toBe('1.0.0-beta.1');
    expect(cleanVersion('`x` @y')).toBe('unknown');
  });
});

describe('4-byte characters and short ids', () => {
  const emoji = '\u{1F600}';
  it('round-trips awkward text through the storage encoding', () => {
    const samples = [
      `Love it ${emoji}`,
      '\\u{1f600} literal',
      `\\${emoji}`,
      '\\\\u{41}',
      'trailing \\',
      `${emoji}${emoji}\\\\${emoji}`,
      'plain',
    ];
    for (const s of samples) {
      const stored = encodeForStorage(s);
      expect(/[\ud800-\udfff]/.test(stored)).toBe(false);
      expect(decodeStored(stored)).toBe(s);
    }
    const alphabet = ['a', '\\', 'u', '{', '}', '1', emoji, ' '];
    for (let i = 0; i < 300; i++) {
      let s = '';
      for (let j = 0; j < 12; j++)
        s += alphabet[(i * 7 + j * j * 3 + (i >> j)) % alphabet.length];
      expect(decodeStored(encodeForStorage(s))).toBe(s);
    }
  });

  it('never splits a surrogate pair in a title or a long message', () => {
    const title = buildTitle('idea', emoji.repeat(100));
    expect(/[\ud800-\udbff](?![\udc00-\udfff])/.test(title)).toBe(false);
    expect(/(?<![\ud800-\udbff])[\udc00-\udfff]/.test(title)).toBe(false);
    expect(Array.from(title).length).toBeLessThanOrEqual(80);
    const msg = cleanMessage(`${'a'.repeat(1999)}${emoji}`);
    expect(Array.from(msg)).toHaveLength(2000);
    expect(cleanMessage('x\ud800y')).toBe('x\uFFFDy');
  });

  it('scrubs short document numbers in a path', () => {
    expect(scrubPagePath('/invoices/INV-001/edit')).toBe('/invoices/:id/edit');
    expect(scrubPagePath('/bills/bill2')).toBe('/bills/:id');
    expect(scrubPagePath('/reports/profit-and-loss')).toBe(
      '/reports/profit-and-loss',
    );
  });

  it('puts the random reference in the issue body only when well formed', () => {
    const base = {
      kind: 'idea' as const,
      message: 'hello there',
      page: '/',
      appVersion: '1',
    };
    expect(
      buildIssue({ ...base, reference: 'abcdef0123456789' }).body,
    ).toContain('_Reference: abcdef0123456789_');
    expect(
      buildIssue({ ...base, reference: 'oops [x](y)' }).body,
    ).not.toContain('oops');
  });
});
