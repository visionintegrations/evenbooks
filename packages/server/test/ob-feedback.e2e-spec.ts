import request = require('supertest');
import { app, AuthorizationHeader, orgainzationId } from './init-app-test';

/**
 * Beta feedback is off in CI (no FEEDBACK_GITHUB_* values), and GitHub is never
 * called: the status says off, and a send is refused before anything is stored.
 */
describe('Feedback (e2e)', () => {
  it('requires sign-in', () =>
    request(app.getHttpServer()).get('/ob/feedback/status').expect(401));

  it('reports only on/off', async () => {
    const res = await request(app.getHttpServer())
      .get('/ob/feedback/status')
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader)
      .expect(200);
    expect(res.body).toEqual({ enabled: false });
  });

  it('refuses a send while off', () =>
    request(app.getHttpServer())
      .post('/ob/feedback')
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader)
      .send({ kind: 'idea', message: 'Please add a thing', page: '/x' })
      .expect(503));

  it('rejects a bad kind', () =>
    request(app.getHttpServer())
      .post('/ob/feedback')
      .set('organization-id', orgainzationId)
      .set('Authorization', AuthorizationHeader)
      .send({ kind: 'rant', message: 'Please add a thing' })
      .expect(400));
});
