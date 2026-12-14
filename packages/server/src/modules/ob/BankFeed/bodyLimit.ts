import { createRequire } from 'module';
import type { INestApplication } from '@nestjs/common';

/**
 * Evenbooks C1: statement files (up to 5 MB, see MAX_FILE_BYTES) travel as text inside the JSON body
 * of POST /api/ob/bank-feed/imports[/preview]. Express's default JSON limit is 100 KB, so these two
 * routes get their own parser. JSON escaping can double a file's size (a CSV with every field quoted
 * turns each `"` into `\"`), so the limit is twice the file cap plus 2 MB of headroom: 12 MB. The
 * file cap itself is still enforced on the decoded text. Every other route keeps the default limit.
 */
export const BANK_FEED_JSON_LIMIT = 12 * 1024 * 1024;
export const BANK_FEED_UPLOAD_PATH = '/api/ob/bank-feed/imports';

// body-parser is the parser Nest's Express adapter itself uses; resolve it through that package.
const bodyParser = createRequire(require.resolve('@nestjs/platform-express'))(
  'body-parser',
);

/**
 * Must be called before `app.init()`/`listen()`: middleware added with `app.use` runs before the
 * global parsers Nest registers at init, and those skip a body that is already parsed.
 */
export function applyBankFeedBodyLimit(app: INestApplication) {
  const parser = bodyParser.json({
    limit: BANK_FEED_JSON_LIMIT,
    // Keep req.rawBody like Nest's own parser does with `rawBody: true`.
    verify: (req: any, _res: unknown, buf: Buffer) => {
      if (Buffer.isBuffer(buf)) req.rawBody = buf;
    },
  });
  // Named wrapper on purpose: Nest skips registering its global JSON parser when it finds a
  // middleware named `jsonParser` already mounted, which would leave every other route unparsed.
  app.use(
    BANK_FEED_UPLOAD_PATH,
    function obBankFeedUploadJson(req: any, res: any, next: any) {
      parser(req, res, next);
    },
  );
}
