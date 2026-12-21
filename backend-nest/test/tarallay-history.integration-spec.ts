import { TicketingHarness } from './support/ticketing-harness';

const inlineImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XkAAAAASUVORK5CYII=';
const DAY = 86_400_000;

describe('Tarallay team history', () => {
  const h = new TicketingHarness();
  let f: Awaited<ReturnType<TicketingHarness['fixture']>>;
  const auth = (user: any) => `ticketing_session=${h.token(user)}`;
  const toggle = (id: unknown) => h.http().put(`/api/v1/event/${id}/tarallay-history`);
  const history = () => h.http().get('/api/v1/event/tarallay-history');

  const play = (title: string, daysAgo: number, extra: Record<string, unknown> = {}) =>
    h.model('Event').create({
      title, description: 'Past play', date: new Date(Date.now() - daysAgo * DAY), location: 'Stage',
      organizerId: f.owner._id, status: 'approved', image: inlineImage, ...extra,
    });

  beforeAll(() => h.start(), 600000);
  afterAll(() => h.stop());
  beforeEach(async () => { await h.reset(); f = await h.fixture(); });

  test('only an admin can add a play to the history, and the choice is saved', async () => {
    const event = await play('First play', 400);

    await toggle(event._id).send({ tarallayHistory: true }).expect(401);
    for (const user of [f.buyer, f.owner, f.scanner]) {
      await toggle(event._id).set('Cookie', auth(user)).send({ tarallayHistory: true }).expect(403);
    }
    expect((await h.model('Event').findById(event._id).lean()).tarallayHistory).toBe(false);

    const added = await toggle(event._id).set('Cookie', auth(f.admin)).send({ tarallayHistory: true }).expect(200);
    expect(added.body).toEqual({ success: true, data: { _id: String(event._id), tarallayHistory: true } });
    expect((await h.model('Event').findById(event._id).lean()).tarallayHistory).toBe(true);

    const removed = await toggle(event._id).set('Cookie', auth(f.admin)).send({ tarallayHistory: false }).expect(200);
    expect(removed.body.data.tarallayHistory).toBe(false);
  });

  test('rejects a body that is not exactly one boolean, and ids that are not events', async () => {
    const event = await play('First play', 400);
    const admin = auth(f.admin);

    await toggle(event._id).set('Cookie', admin).send({ tarallayHistory: 'yes' }).expect(400);
    await toggle(event._id).set('Cookie', admin).send({}).expect(400);
    await toggle(event._id).set('Cookie', admin).send({ tarallayHistory: true, status: 'declined' }).expect(400);
    await toggle('507f1f77bcf86cd799439011').set('Cookie', admin).send({ tarallayHistory: true }).expect(404);
    await toggle('not-an-id').set('Cookie', admin).send({ tarallayHistory: true }).expect(404);
  });

  test('the ordinary event update cannot set the flag, so organizers cannot flag their own plays', async () => {
    const event = await play('Own play', 5);
    await h.http().put(`/api/v1/event/${event._id}`).set('Cookie', auth(f.owner)).send({ tarallayHistory: true }).expect(400);
    await h.http().put(`/api/v1/event/${event._id}`).set('Cookie', auth(f.admin)).send({ tarallayHistory: true }).expect(400);
    expect((await h.model('Event').findById(event._id).lean()).tarallayHistory).toBe(false);
  });

  test('the public list holds approved flagged plays only, newest first, with image links instead of inline data', async () => {
    const oldest = await play('Oldest', 900, { tarallayHistory: true });
    const newest = await play('Newest', 100, { tarallayHistory: true });
    await play('Still pending', 50, { tarallayHistory: true, status: 'pending' });
    await play('Not part of the history', 60);

    const response = await history().expect(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data.map((e: any) => e.title)).toEqual(['Newest', 'Oldest']);
    expect(response.body.data.map((e: any) => e._id)).toEqual([String(newest._id), String(oldest._id)]);
    for (const entry of response.body.data) {
      expect(entry.tarallayHistory).toBe(true);
      expect(entry.image).toMatch(new RegExp(`^/api/v1/event/${entry._id}/image\\?v=\\d+$`));
      expect(entry).not.toHaveProperty('otp');
      expect(entry).not.toHaveProperty('bookedSeats');
    }

    // The link really serves the picture.
    const picture = await h.http().get(response.body.data[0].image).expect(200);
    expect(picture.headers['content-type']).toMatch(/image\/png/);
  });

  test('a play leaves the list as soon as the admin removes it', async () => {
    const event = await play('Temporary', 10, { tarallayHistory: true });
    expect((await history().expect(200)).body.data).toHaveLength(1);
    await toggle(event._id).set('Cookie', auth(f.admin)).send({ tarallayHistory: false }).expect(200);
    expect((await history().expect(200)).body.data).toEqual([]);
  });
});
