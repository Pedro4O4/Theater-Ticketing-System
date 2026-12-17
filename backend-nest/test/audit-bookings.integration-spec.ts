/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/restrict-template-expressions */
import { Types } from 'mongoose';
import { TicketingHarness, seat } from './support/ticketing-harness';
import { UserRole } from '../src/users/schemas/user.schema';

const validReceipt =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XkAAAAASUVORK5CYII=';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// Makes the first `count` reads of a kind complete together, so the writes that follow overlap.
function synchronizeReads(model: any, method: string, count: number) {
  const original = model[method].bind(model);
  let arrivals = 0;
  let release: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  jest.spyOn(model, method).mockImplementation((...args: any[]) => {
    const query = original(...args);
    const exec = query.exec.bind(query);
    query.exec = async (...execArgs: any[]) => {
      const result = await exec(...execArgs);
      if (arrivals < count) {
        arrivals++;
        if (arrivals === count) release();
        await barrier;
      }
      return result;
    };
    return query;
  });
}

describe('Bookings and tickets regressions', () => {
  const h = new TicketingHarness();
  let f: Awaited<ReturnType<TicketingHarness['fixture']>>;
  const auth = (user: any) => `ticketing_session=${h.token(user)}`;
  const buyerId = () => f.buyer._id.toString();
  const cleanup = () => (h.bookings as any).cleanupExpiredBookings();
  const freshEvent = () => h.model('Event').findById(f.eventId);
  const freshBooking = (b: any) => h.model('Booking').findById(b._id);
  const withReceipt = async (b: any) => {
    await h.bookings.uploadReceipt(
      b._id.toString(),
      String(b.StandardId),
      validReceipt,
    );
    return b;
  };
  const confirm = async (b: any) => {
    await h
      .model('Booking')
      .updateOne({ _id: b._id }, { isReceiptUploaded: true });
    return h.bookings.updateBookingStatus(
      b._id.toString(),
      'confirmed',
      f.owner,
    );
  };
  const openDoors = () =>
    h
      .model('Event')
      .updateOne({ _id: f.eventId }, { date: new Date(Date.now() + HOUR) });
  const hold = (seats: any[], user: any = f.buyer) =>
    h.bookings.holdSeats(f.eventId, seats, user._id.toString());
  const mainSeat = (n: number, row = 'A') => ({
    row,
    seatNumber: n,
    section: 'main',
  });
  const postHold = (seats: any[], user: any = f.buyer) =>
    h
      .http()
      .post('/api/v1/booking/hold-seats')
      .set('Cookie', auth(user))
      .send({ eventId: f.eventId, seats });

  beforeAll(() => h.start(), 600000);
  afterAll(() => h.stop());
  beforeEach(async () => {
    await h.reset();
    f = await h.fixture();
  });

  describe('seat holds', () => {
    test('the response carries server-side type, price, label and remaining time', async () => {
      const res = await postHold([mainSeat(2), mainSeat(5)]).expect(201);
      expect(res.body.data.seats).toEqual([
        {
          row: 'A',
          seatNumber: 2,
          section: 'main',
          seatType: 'vip',
          price: 150,
          seatLabel: 'A (Left Side) 2',
        },
        {
          row: 'A',
          seatNumber: 5,
          section: 'main',
          seatType: 'standard',
          price: 80,
          seatLabel: 'A (Right Side) 5',
        },
      ]);
      expect(res.body.data.holdId).toEqual(expect.any(String));
      expect(Number.isFinite(Date.parse(res.body.data.expiresAt))).toBe(true);
      expect(res.body.data.remainingMs).toBeGreaterThan(119 * MINUTE);
      expect(res.body.data.remainingMs).toBeLessThanOrEqual(120 * MINUTE);
    });

    test('changing the selection keeps the hold and its original expiry', async () => {
      const first = await hold([mainSeat(1)]);
      const originalExpiry = new Date(Date.now() + 40_000);
      await h
        .model('SeatHold')
        .updateOne({ _id: first.holdId }, { expiresAt: originalExpiry });

      const grown = await hold([mainSeat(1), mainSeat(2), mainSeat(3)]);
      expect(grown.holdId).toBe(first.holdId);
      expect(grown.expiresAt.getTime()).toBe(originalExpiry.getTime());
      expect(grown.remainingMs).toBeLessThanOrEqual(40_000);
      expect((await freshEvent()).remainingTickets).toBe(11);
      await h.assertIntegrity(f.eventId);

      const shrunk = await hold([mainSeat(3)]);
      expect(shrunk.holdId).toBe(first.holdId);
      expect(
        (await freshEvent()).bookedSeats.map((s: any) => s.seatNumber),
      ).toEqual([3]);
      expect((await freshEvent()).remainingTickets).toBe(13);
      expect(await h.model('SeatHold').countDocuments()).toBe(1);
      await h.assertIntegrity(f.eventId);

      const same = await hold([mainSeat(3)]);
      expect(same.expiresAt.getTime()).toBe(originalExpiry.getTime());
      await h.assertIntegrity(f.eventId);
    });

    test('a replacement that includes a taken seat returns 409 and changes nothing', async () => {
      const mine = await postHold([mainSeat(1), mainSeat(2)]).expect(201);
      await hold([mainSeat(4)], f.stranger);
      const res = await postHold([
        mainSeat(1),
        mainSeat(3),
        mainSeat(4),
      ]).expect(409);
      expect(res.body.message).toContain('A (Right Side) 4');

      const stored = await h.model('SeatHold').findById(mine.body.data.holdId);
      expect(stored.seats.map((s: any) => s.seatNumber)).toEqual([1, 2]);
      const owned = (await freshEvent()).bookedSeats
        .filter((s: any) => String(s.holdId) === mine.body.data.holdId)
        .map((s: any) => s.seatNumber);
      expect(owned).toEqual([1, 2]);
      expect((await freshEvent()).remainingTickets).toBe(11);
      await h.assertIntegrity(f.eventId);
    });

    test('an expired hold is replaced by a new one with a new timer', async () => {
      const first = await hold([mainSeat(1)]);
      await h
        .model('SeatHold')
        .updateOne(
          { _id: first.holdId },
          { expiresAt: new Date(Date.now() - 1000) },
        );
      const second = await hold([mainSeat(2)]);
      expect(second.holdId).not.toBe(first.holdId);
      expect(second.remainingMs).toBeGreaterThan(119 * MINUTE);
      expect(
        (await freshEvent()).bookedSeats.map((s: any) => s.seatNumber),
      ).toEqual([2]);
      await h.assertIntegrity(f.eventId);
    });

    test('two users moving their holds onto the same seat at once produce one owner', async () => {
      await hold([mainSeat(1)], f.buyer);
      await hold([mainSeat(2)], f.stranger);
      const results = await Promise.allSettled([
        hold([mainSeat(1), mainSeat(3)], f.buyer),
        hold([mainSeat(2), mainSeat(3)], f.stranger),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect((await freshEvent()).remainingTickets).toBe(11);
      await h.assertIntegrity(f.eventId);
    });

    test('rapid selection changes by one user are serialized into a single hold', async () => {
      const results = await Promise.allSettled([
        hold([mainSeat(1)]),
        hold([mainSeat(1), mainSeat(2)]),
        hold([mainSeat(1), mainSeat(2), mainSeat(3)]),
      ]);
      expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
      expect(await h.model('SeatHold').countDocuments()).toBe(1);
      await h.assertIntegrity(f.eventId);
    });

    test('a replaced hold converts into a booking for exactly its current seats', async () => {
      await hold([mainSeat(1), mainSeat(2)]);
      const current = await hold([mainSeat(2), mainSeat(3)]);
      await h.book(f, [seat(2), seat(3)], { holdId: current.holdId });
      expect(await h.model('SeatHold').countDocuments()).toBe(0);
      expect(
        (await freshEvent()).bookedSeats.map((s: any) => s.seatNumber).sort(),
      ).toEqual([2, 3]);
      await h.assertIntegrity(f.eventId);
    });

    test('active-hold returns the same shape as hold-seats', async () => {
      const created = await postHold([mainSeat(2)]).expect(201);
      const res = await h
        .http()
        .get(`/api/v1/booking/active-hold/${f.eventId}`)
        .set('Cookie', auth(f.buyer))
        .expect(200);
      expect(res.body.data).toMatchObject({
        holdId: created.body.data.holdId,
        expiresAt: created.body.data.expiresAt,
        seats: created.body.data.seats,
      });
      expect(res.body.data.remainingMs).toBeGreaterThan(0);
      const none = await h
        .http()
        .get(`/api/v1/booking/active-hold/${f.eventId}`)
        .set('Cookie', auth(f.stranger))
        .expect(200);
      expect(none.body.data).toBeNull();
    });
  });

  describe('seat labels and availability', () => {
    test('labels on bookings and tickets are generated by the server', async () => {
      const b = await h.book(f, [
        { ...seat(5), seatLabel: 'client text' } as any,
      ]);
      expect(b.selectedSeats[0].seatLabel).toBe('A (Right Side) 5');
      const confirmed = await confirm(b);
      const tickets = await h.tickets.getTicketsByBooking(
        confirmed._id.toString(),
      );
      expect(tickets[0].seatLabel).toBe('A (Right Side) 5');
    });

    test('a client label is accepted by validation and ignored', async () => {
      const res = await h
        .http()
        .post('/api/v1/booking')
        .set('Cookie', auth(f.buyer))
        .send({
          eventId: f.eventId,
          selectedSeats: [{ ...seat(1), seatLabel: 'anything' }],
        })
        .expect(201);
      expect(res.body.data.selectedSeats[0].seatLabel).toBe('A (Left Side) 1');
    });

    test('left and right are mirrored when the stage is at the bottom', async () => {
      await h
        .model('Theater')
        .updateOne(
          { _id: f.theater._id },
          { 'layout.stage.position': 'bottom' },
        );
      const { seats } = await h.bookings.getAvailableSeats(f.eventId);
      expect(
        seats.find(
          (s: any) =>
            s.section === 'main' && s.row === 'A' && s.seatNumber === 1,
        ).seatLabel,
      ).toBe('A (Right Side) 1');
      expect(
        seats.find((s: any) => s.section === 'balcony' && s.seatNumber === 4)
          .seatLabel,
      ).toBe('A (Left Side) 4');
    });

    test('availability lists exactly the stored row labels', async () => {
      await h.model('Theater').updateOne(
        { _id: f.theater._id },
        {
          'layout.mainFloor': {
            rows: 3,
            seatsPerRow: 6,
            rowLabels: ['K', 'M'],
          },
          'layout.removedSeats': [],
          'layout.disabledSeats': [],
        },
      );
      const { seats } = await h.bookings.getAvailableSeats(f.eventId);
      expect([
        ...new Set(
          seats.filter((s: any) => s.section === 'main').map((s: any) => s.row),
        ),
      ]).toEqual(['K', 'M']);
    });
  });

  describe('inactive seats', () => {
    beforeEach(async () => {
      await h.model('Theater').updateOne(
        { _id: f.theater._id },
        {
          $push: {
            seatConfig: {
              row: 'A',
              seatNumber: 3,
              section: 'main',
              seatType: 'standard',
              isActive: false,
            },
          },
        },
      );
    });

    test('cannot be held', async () => {
      await postHold([mainSeat(3)]).expect(400);
      expect((await freshEvent()).bookedSeats).toHaveLength(0);
    });

    test('cannot be booked directly', async () => {
      await expect(h.book(f, [seat(3)])).rejects.toThrow('unavailable');
      await h.assertIntegrity(f.eventId);
    });

    test('stay inactive when the event overrides their type', async () => {
      await h.model('Event').updateOne(
        { _id: f.eventId },
        {
          seatConfig: [
            { row: 'A', seatNumber: 3, section: 'main', seatType: 'vip' },
          ],
        },
      );
      await postHold([mainSeat(3)]).expect(400);
      const { seats } = await h.bookings.getAvailableSeats(f.eventId);
      expect(
        seats.find(
          (s: any) =>
            s.section === 'main' && s.row === 'A' && s.seatNumber === 3,
        ).isActive,
      ).toBe(false);
    });

    test('a seat the event marks as disabled cannot be held', async () => {
      await h.model('Event').updateOne(
        { _id: f.eventId },
        {
          seatConfig: [
            { row: 'A', seatNumber: 4, section: 'main', seatType: 'disabled' },
          ],
        },
      );
      await postHold([mainSeat(4)]).expect(400);
    });
  });

  describe('per-user limit of unapproved seats', () => {
    const nine = [1, 2, 3, 4, 5, 6]
      .map((n) => seat(n))
      .concat([1, 2, 3].map((n) => seat(n, 'main', 'B')));

    test('pending bookings with a receipt count towards the limit on holds', async () => {
      await withReceipt(await h.book(f, nine));
      const res = await postHold([
        mainSeat(4, 'B'),
        { row: 'A', seatNumber: 1, section: 'balcony' },
      ]).expect(400);
      expect(res.body.message).toContain('up to 10 seats');
      await postHold([mainSeat(4, 'B')]).expect(201);
      await h.assertIntegrity(f.eventId);
    });

    test('pending bookings count towards the limit on direct bookings', async () => {
      await withReceipt(await h.book(f, nine));
      await expect(
        h.book(f, [seat(1, 'balcony'), seat(2, 'balcony')]),
      ).rejects.toThrow('up to 10 seats');
      await h.assertIntegrity(f.eventId);
    });

    test('seats held in an active hold count when booking other seats without it', async () => {
      await withReceipt(await h.book(f, nine));
      await hold([mainSeat(4, 'B')]);
      await expect(h.book(f, [seat(1, 'balcony')])).rejects.toThrow(
        'up to 10 seats',
      );
    });

    test('confirmed bookings do not count', async () => {
      await confirm(await h.book(f, nine));
      await postHold([
        mainSeat(4, 'B'),
        { row: 'A', seatNumber: 1, section: 'balcony' },
      ]).expect(201);
    });

    test('general admission bookings awaiting approval are limited as well', async () => {
      await h
        .model('Event')
        .updateOne({ _id: f.eventId }, { hasTheaterSeating: false });
      await withReceipt(
        await h.bookings.create(
          { eventId: f.eventId, numberOfTickets: 8 },
          buyerId(),
        ),
      );
      await expect(
        h.bookings.create(
          { eventId: f.eventId, numberOfTickets: 3 },
          buyerId(),
        ),
      ).rejects.toThrow('up to 10 seats');
      expect((await freshEvent()).remainingTickets).toBe(6);
    });
  });

  describe('server-computed payment time', () => {
    test('is returned by my-bookings, user bookings and booking details', async () => {
      const b = await h.book(f);
      for (const path of [
        '/api/v1/booking/my-bookings',
        '/api/v1/user/bookings',
        '/api/v1/booking/my-bookings?unpaidOnly=true',
      ]) {
        const res = await h
          .http()
          .get(path)
          .set('Cookie', auth(f.buyer))
          .expect(200);
        expect(res.body.data[0].pendingRemainingMs).toBeGreaterThan(
          89 * MINUTE,
        );
        expect(res.body.data[0].pendingRemainingMs).toBeLessThanOrEqual(
          90 * MINUTE,
        );
      }
      const details = await h
        .http()
        .get(`/api/v1/booking/${b._id}`)
        .set('Cookie', auth(f.buyer))
        .expect(200);
      expect(details.body.data.pendingRemainingMs).toBeGreaterThan(89 * MINUTE);
      const admin = await h
        .http()
        .get(`/api/v1/booking/user/${buyerId()}`)
        .set('Cookie', auth(f.admin))
        .expect(200);
      expect(admin.body.data[0].pendingRemainingMs).toBeGreaterThan(
        89 * MINUTE,
      );
    });

    test('is null once the receipt is uploaded', async () => {
      const b = await withReceipt(await h.book(f));
      const details = await h
        .http()
        .get(`/api/v1/booking/${b._id}`)
        .set('Cookie', auth(f.buyer))
        .expect(200);
      expect(details.body.data.pendingRemainingMs).toBeNull();
    });

    test('is zero, not negative, during the grace period', async () => {
      const b = await h.book(f);
      await h
        .model('Booking')
        .updateOne(
          { _id: b._id },
          { pendingExpiresAt: new Date(Date.now() - MINUTE) },
        );
      const details = await h
        .http()
        .get(`/api/v1/booking/${b._id}`)
        .set('Cookie', auth(f.buyer))
        .expect(200);
      expect(details.body.data.pendingRemainingMs).toBe(0);
    });
  });

  describe('booking details projection', () => {
    test('returns the fields the page renders and no internal event data', async () => {
      const b = await withReceipt(await h.book(f));
      await h
        .model('User')
        .updateOne({ _id: f.owner._id }, { instapayNumber: '01012345678' });
      await h
        .model('Event')
        .updateOne(
          { _id: f.eventId },
          { otp: '123456', otpExpires: new Date(), image: 'poster.png' },
        );
      const res = await h
        .http()
        .get(`/api/v1/booking/${b._id}`)
        .set('Cookie', auth(f.buyer))
        .expect(200);
      expect(res.body.data).not.toHaveProperty('instapayReceipt');
      expect(res.body.data).toMatchObject({
        status: 'pending',
        numberOfTickets: 1,
        totalPrice: 80,
      });
      const event = res.body.data.eventId;
      expect(event).toMatchObject({
        _id: f.eventId,
        title: 'Isolated integration event',
        location: 'Test venue',
        image: 'poster.png',
        organizerId: { instapayNumber: '01012345678' },
      });
      for (const field of [
        'otp',
        'otpExpires',
        'otpAttempts',
        'bookedSeats',
        'seatConfig',
      ]) {
        expect(event).not.toHaveProperty(field);
      }
    });
  });

  describe('receipt grace period', () => {
    const expireMinutesAgo = (b: any, minutes: number) =>
      h
        .model('Booking')
        .updateOne(
          { _id: b._id },
          { pendingExpiresAt: new Date(Date.now() - minutes * MINUTE) },
        );

    test('a receipt arriving shortly after the deadline is accepted', async () => {
      const b = await h.book(f);
      await expireMinutesAgo(b, 5);
      await h
        .http()
        .post(`/api/v1/booking/${b._id}/receipt`)
        .set('Cookie', auth(f.buyer))
        .send({ receiptBase64: validReceipt })
        .expect(201);
      expect((await freshBooking(b)).isReceiptUploaded).toBe(true);
    });

    test('a receipt arriving after the grace period is refused', async () => {
      const b = await h.book(f);
      await expireMinutesAgo(b, 11);
      await expect(withReceipt(b)).rejects.toThrow('expired');
    });

    test('cleanup keeps the booking and its seats until the grace period has passed', async () => {
      const b = await h.book(f);
      await expireMinutesAgo(b, 9);
      await cleanup();
      expect(await freshBooking(b)).not.toBeNull();
      expect((await freshEvent()).remainingTickets).toBe(13);
      await h.assertIntegrity(f.eventId);

      await expireMinutesAgo(b, 11);
      await cleanup();
      expect(await freshBooking(b)).toBeNull();
      expect((await freshEvent()).remainingTickets).toBe(14);
      await h.assertIntegrity(f.eventId);
    });
  });

  describe('approval', () => {
    test('requires a receipt when the event needs organizer approval', async () => {
      const b = await h.book(f);
      const res = await h
        .http()
        .patch(`/api/v1/booking/${b._id}/status`)
        .set('Cookie', auth(f.owner))
        .send({ status: 'confirmed' })
        .expect(400);
      expect(res.body.message).toContain('receipt');
      expect((await freshBooking(b)).status).toBe('pending');
      expect(await h.model('Ticket').countDocuments()).toBe(0);
    });

    test('accepts a stored receipt from before the uploaded flag existed', async () => {
      const b = await h.book(f);
      await h.model('Booking').collection.updateOne(
        { _id: b._id },
        {
          $set: { instapayReceipt: validReceipt },
          $unset: { isReceiptUploaded: '' },
        },
      );
      await h.bookings.updateBookingStatus(
        b._id.toString(),
        'confirmed',
        f.owner,
      );
      expect((await freshBooking(b)).status).toBe('confirmed');
    });

    test('does not need a receipt when the event no longer requires approval', async () => {
      const b = await h.book(f);
      await h
        .model('Event')
        .updateOne({ _id: f.eventId }, { requiresOrganizerApproval: false });
      await h.bookings.updateBookingStatus(
        b._id.toString(),
        'confirmed',
        f.owner,
      );
      expect((await freshBooking(b)).status).toBe('confirmed');
      await h.assertIntegrity(f.eventId);
    });

    test.each(['C++', 'Row (A', 'B.1*'])(
      'works for a row labelled %s',
      async (row) => {
        await h
          .model('Theater')
          .updateOne(
            { _id: f.theater._id },
            { 'layout.mainFloor.rowLabels': ['A', row] },
          );
        const b = await confirm(await h.book(f, [seat(1, 'main', row)]));
        expect(b.status).toBe('confirmed');
        await h.assertIntegrity(f.eventId);
      },
    );

    test('a ticket failure leaves the booking pending', async () => {
      const b = await h.book(f);
      jest
        .spyOn(h.tickets, 'generateTicketsForBooking')
        .mockRejectedValueOnce(new Error('injected QR failure'));
      await expect(confirm(b)).rejects.toThrow('remains pending');
      expect((await freshBooking(b)).status).toBe('pending');
      await h.assertIntegrity(f.eventId);
    });
  });

  describe('concurrent state transitions', () => {
    test('parallel deletes of one booking return its seats once', async () => {
      await h
        .model('Event')
        .updateOne(
          { _id: f.eventId },
          { hasTheaterSeating: false, totalTickets: 10, remainingTickets: 10 },
        );
      const b = await h.bookings.create(
        { eventId: f.eventId, numberOfTickets: 5 },
        buyerId(),
      );
      synchronizeReads(h.model('Booking'), 'findById', 6);
      const results = await Promise.allSettled(
        Array.from({ length: 6 }, () =>
          h.bookings.delete(b._id.toString(), buyerId()),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect((await freshEvent()).remainingTickets).toBe(10);
    });

    test('approve and reject at the same time: exactly one takes effect', async () => {
      const b = await withReceipt(await h.book(f, [seat(1), seat(2)]));
      synchronizeReads(h.model('Booking'), 'findById', 2);
      const results = await Promise.allSettled([
        h.bookings.updateBookingStatus(b._id.toString(), 'confirmed', f.owner),
        h.bookings.updateBookingStatus(b._id.toString(), 'rejected', f.owner),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(['confirmed', 'rejected']).toContain(
        (await freshBooking(b)).status,
      );
      await h.assertIntegrity(f.eventId);
    });

    test('two rejections of a quantity booking return its capacity once', async () => {
      await h
        .model('Event')
        .updateOne({ _id: f.eventId }, { hasTheaterSeating: false });
      const b = await h.bookings.create(
        { eventId: f.eventId, numberOfTickets: 4 },
        buyerId(),
      );
      synchronizeReads(h.model('Booking'), 'findById', 2);
      const results = await Promise.allSettled(
        [1, 2].map(() =>
          h.bookings.updateBookingStatus(b._id.toString(), 'rejected', f.owner),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect((await freshEvent()).remainingTickets).toBe(14);
    });

    test('two partial seat cancellations at the same time keep the booking consistent', async () => {
      const b = await h.book(f, [seat(1), seat(2), seat(3)]);
      synchronizeReads(h.model('Booking'), 'findById', 2);
      const results = await Promise.allSettled(
        [1, 3].map((n) =>
          h.bookings.cancelSelectedSeats(
            b._id.toString(),
            buyerId(),
            [`main-A-${n}`],
            false,
          ),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect((await freshBooking(b)).numberOfTickets).toBe(2);
      await h.assertIntegrity(f.eventId);
    });

    test('two cancellation approvals at the same time free the seats once', async () => {
      const b = await confirm(await h.book(f, [seat(1), seat(2)]));
      await h.bookings.requestCancellation(
        b._id.toString(),
        buyerId(),
        ['main-A-1'],
        false,
        '',
      );
      synchronizeReads(h.model('Booking'), 'findById', 2);
      const results = await Promise.allSettled(
        [1, 2].map(() =>
          h.bookings.approveCancellation(b._id.toString(), f.owner),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect((await freshBooking(b)).cancellationHistory).toHaveLength(1);
      expect((await freshEvent()).remainingTickets).toBe(13);
      await h.assertIntegrity(f.eventId);
    });

    test('approving and rejecting a cancellation at the same time: exactly one takes effect', async () => {
      const b = await confirm(await h.book(f));
      await h.bookings.requestCancellation(
        b._id.toString(),
        buyerId(),
        [],
        true,
        '',
      );
      synchronizeReads(h.model('Booking'), 'findById', 2);
      const results = await Promise.allSettled([
        h.bookings.approveCancellation(b._id.toString(), f.owner),
        h.bookings.rejectCancellation(b._id.toString(), f.owner),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect((await freshBooking(b)).cancellationHistory).toHaveLength(1);
      await h.assertIntegrity(f.eventId);
    });

    test('a request made from a stale read does not overwrite a newer request', async () => {
      const b = await confirm(await h.book(f, [seat(1), seat(2), seat(3)]));
      synchronizeReads(h.model('Booking'), 'findById', 2);
      const results = await Promise.allSettled(
        [1, 2].map((n) =>
          h.bookings.requestCancellation(
            b._id.toString(),
            buyerId(),
            [`main-A-${n}`],
            false,
            '',
          ),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(
        (await freshBooking(b)).cancellationRequest.seatsToCancel,
      ).toHaveLength(1);
    });

    test('ticket auto-repair does not issue a QR for a seat cancelled while it was running', async () => {
      const b = await confirm(await h.book(f, [seat(1), seat(2)]));
      await h.model('Ticket').deleteOne({ bookingId: b._id, seatNumber: 2 });
      await h.bookings.requestCancellation(
        b._id.toString(),
        buyerId(),
        ['main-A-2'],
        false,
        '',
      );
      const Ticket: any = h.model('Ticket');
      const originalSave = Ticket.prototype.save;
      jest
        .spyOn(Ticket.prototype, 'save')
        .mockImplementationOnce(async function (this: any, ...args: any[]) {
          // The cancellation is approved after the repair read the booking and before it writes.
          await h.bookings.approveCancellation(b._id.toString(), f.owner);
          return originalSave.apply(this, args);
        });
      const tickets = await h.tickets.getTicketsByBooking(b._id.toString());
      expect(tickets.map((t) => t.seatNumber)).toEqual([1]);
      expect(
        await h
          .model('Ticket')
          .countDocuments({ bookingId: b._id, seatNumber: 2 }),
      ).toBe(0);
      await h.assertIntegrity(f.eventId);
    });
  });

  describe('cancellation requests and booking status', () => {
    test('rejecting a booking closes its open cancellation request', async () => {
      const b = await withReceipt(await h.book(f));
      await h.bookings.requestCancellation(
        b._id.toString(),
        buyerId(),
        [],
        true,
        'changed plans',
      );
      await h.bookings.updateBookingStatus(
        b._id.toString(),
        'rejected',
        f.owner,
      );
      const stored = await freshBooking(b);
      expect(stored.status).toBe('rejected');
      expect(stored.cancellationRequest.status).toBe('none');
      expect(stored.cancellationHistory).toHaveLength(1);
      expect((await freshEvent()).remainingTickets).toBe(14);
    });

    test.each(['rejected', 'canceled'])(
      'a cancellation cannot be approved on a %s booking',
      async (status) => {
        await h
          .model('Event')
          .updateOne({ _id: f.eventId }, { hasTheaterSeating: false });
        const b = await h.bookings.create(
          { eventId: f.eventId, numberOfTickets: 2 },
          buyerId(),
        );
        await h.model('Booking').updateOne(
          { _id: b._id },
          {
            status,
            cancellationRequest: { status: 'pending', cancelAll: true },
          },
        );
        await expect(
          h.bookings.approveCancellation(b._id.toString(), f.owner),
        ).rejects.toThrow(`${status} booking`);
        expect((await freshEvent()).remainingTickets).toBe(12);
      },
    );
  });

  describe('cancellation deadline', () => {
    const cairoDay = (offsetDays: number) => {
      const [y, m, d] = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Cairo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
        .format(new Date())
        .split('-')
        .map(Number);
      return new Date(Date.UTC(y, m - 1, d + offsetDays));
    };

    test('a date deadline is open until the end of that day in Cairo', async () => {
      const b = await confirm(await h.book(f));
      await h
        .model('Event')
        .updateOne({ _id: f.eventId }, { cancellationDeadline: cairoDay(0) });
      const updated = await h.bookings.requestCancellation(
        b._id.toString(),
        buyerId(),
        [],
        true,
        '',
      );
      expect(updated.cancellationRequest.status).toBe('pending');
    });

    test('a date deadline is closed on the following day', async () => {
      const b = await confirm(await h.book(f));
      await h
        .model('Event')
        .updateOne({ _id: f.eventId }, { cancellationDeadline: cairoDay(-1) });
      await expect(
        h.bookings.requestCancellation(
          b._id.toString(),
          buyerId(),
          [],
          true,
          '',
        ),
      ).rejects.toThrow('deadline has passed');
    });

    test('a deadline with an explicit time is used as stored', async () => {
      const b = await confirm(await h.book(f));
      await h
        .model('Event')
        .updateOne(
          { _id: f.eventId },
          { cancellationDeadline: new Date(Date.now() - MINUTE - 123) },
        );
      await expect(
        h.bookings.requestCancellation(
          b._id.toString(),
          buyerId(),
          [],
          true,
          '',
        ),
      ).rejects.toThrow('deadline has passed');
    });

    test.each([
      ['winter', '2027-01-15T00:00:00.000Z', '2027-01-15T21:59:59.999Z'],
      ['summer', '2027-07-15T00:00:00.000Z', '2027-07-15T20:59:59.999Z'],
    ])(
      'booking lists report the effective deadline (%s)',
      async (_season, stored, effective) => {
        await h.book(f);
        await h
          .model('Event')
          .updateOne(
            { _id: f.eventId },
            { cancellationDeadline: new Date(stored) },
          );
        const res = await h
          .http()
          .get('/api/v1/booking/my-bookings')
          .set('Cookie', auth(f.buyer))
          .expect(200);
        expect(res.body.data[0].eventId.cancellationDeadline).toBe(effective);
      },
    );
  });

  describe('general admission cancellation', () => {
    let b: any;
    beforeEach(async () => {
      await h
        .model('Event')
        .updateOne(
          { _id: f.eventId },
          { hasTheaterSeating: false, requiresOrganizerApproval: false },
        );
      b = await h.bookings.create(
        { eventId: f.eventId, numberOfTickets: 3 },
        buyerId(),
      );
      expect((await freshEvent()).remainingTickets).toBe(11);
    });
    const request = () =>
      h
        .http()
        .post(`/api/v1/booking/${b._id}/request-cancellation`)
        .set('Cookie', auth(f.buyer))
        .send({ cancelAll: true, reason: 'cannot attend' });

    test('can be requested for the whole booking and approved', async () => {
      const res = await request().expect(201);
      expect(res.body.data.cancellationRequest).toMatchObject({
        status: 'pending',
        cancelAll: true,
        seatsToCancel: [],
      });
      await h
        .http()
        .patch(`/api/v1/booking/${b._id}/approve-cancellation`)
        .set('Cookie', auth(f.owner))
        .expect(200);
      expect((await freshBooking(b)).status).toBe('canceled');
      expect((await freshEvent()).remainingTickets).toBe(14);
      expect(await h.model('Ticket').countDocuments()).toBe(0);
      await h
        .http()
        .patch(`/api/v1/booking/${b._id}/approve-cancellation`)
        .set('Cookie', auth(f.owner))
        .expect(400);
      expect((await freshEvent()).remainingTickets).toBe(14);
    });

    test('can be rejected, keeping the booking and its tickets', async () => {
      await request().expect(201);
      await h
        .http()
        .patch(`/api/v1/booking/${b._id}/reject-cancellation`)
        .set('Cookie', auth(f.owner))
        .expect(200);
      expect((await freshBooking(b)).status).toBe('confirmed');
      expect((await freshEvent()).remainingTickets).toBe(11);
      expect(await h.model('Ticket').countDocuments()).toBe(3);
    });

    test('parallel approvals credit the tickets once', async () => {
      await request().expect(201);
      synchronizeReads(h.model('Booking'), 'findById', 2);
      const results = await Promise.allSettled(
        [1, 2].map(() =>
          h.bookings.approveCancellation(b._id.toString(), f.owner),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect((await freshEvent()).remainingTickets).toBe(14);
    });

    test('is closed by a scan and cannot be requested afterwards', async () => {
      await request().expect(201);
      await openDoors();
      const [ticket] = await h.tickets.getTicketsByBooking(b._id.toString());
      expect(
        (
          await h.tickets.scanTicket(
            h.qrCode(ticket),
            f.scanner._id.toString(),
            f.eventId,
            'main',
          )
        ).isFree,
      ).toBe(true);
      expect((await freshBooking(b)).cancellationRequest.status).toBe('none');
      await request().expect(400);
    });
  });

  describe('organizer rights follow the current role', () => {
    let b: any;
    let ticketId: string;
    beforeEach(async () => {
      b = await confirm(await h.book(f));
      const [ticket] = await h.tickets.getTicketsByBooking(b._id.toString());
      ticketId = ticket._id.toString();
      await h
        .model('Booking')
        .updateOne({ _id: b._id }, { instapayReceipt: validReceipt });
      await h
        .model('User')
        .updateOne({ _id: f.owner._id }, { role: UserRole.STANDARD });
    });

    test.each([
      ['booking details', () => `/api/v1/booking/${b._id}`],
      ['receipt', () => `/api/v1/booking/${b._id}/receipt`],
      ['attendee list', () => `/api/v1/booking/event/${f.eventId}/bookings`],
      [
        'cancellation requests',
        () => `/api/v1/booking/event/${f.eventId}/cancellation-requests`,
      ],
      ['booking tickets', () => `/api/v1/tickets/booking/${b._id}`],
      ['single ticket', () => `/api/v1/tickets/${ticketId}`],
    ])('a former organizer cannot read %s', async (_name, path) => {
      await h.http().get(path()).set('Cookie', auth(f.owner)).expect(403);
      await h.http().get(path()).set('Cookie', auth(f.admin)).expect(200);
    });

    test.each(['approve-cancellation', 'reject-cancellation'])(
      'a former organizer cannot call %s',
      async (action) => {
        await h.bookings.requestCancellation(
          b._id.toString(),
          buyerId(),
          [],
          true,
          '',
        );
        await h
          .http()
          .patch(`/api/v1/booking/${b._id}/${action}`)
          .set('Cookie', auth(f.owner))
          .expect(403);
        expect((await freshBooking(b)).cancellationRequest.status).toBe(
          'pending',
        );
      },
    );

    test('a former organizer cannot change a booking status', async () => {
      await h.model('Booking').updateOne({ _id: b._id }, { status: 'pending' });
      await h
        .http()
        .patch(`/api/v1/booking/${b._id}/status`)
        .set('Cookie', auth(f.owner))
        .send({ status: 'rejected' })
        .expect(403);
      expect((await freshBooking(b)).status).toBe('pending');
    });

    test('the buyer keeps access to their own booking and tickets', async () => {
      await h
        .http()
        .get(`/api/v1/booking/${b._id}`)
        .set('Cookie', auth(f.buyer))
        .expect(200);
      await h
        .http()
        .get(`/api/v1/tickets/booking/${b._id}`)
        .set('Cookie', auth(f.buyer))
        .expect(200);
    });
  });

  describe('scanning', () => {
    let code: string;
    beforeEach(async () => {
      await h
        .model('User')
        .updateOne({ _id: f.buyer._id }, { phone: '01055555555' });
      const b = await confirm(await h.book(f));
      const [ticket] = await h.tickets.getTicketsByBooking(b._id.toString());
      code = h.qrCode(ticket);
      await openDoors();
    });
    const scan = (user: any, requestId?: string) =>
      h
        .http()
        .post('/api/v1/tickets/scan')
        .set('Cookie', auth(user))
        .send({
          qrData: code,
          eventId: f.eventId,
          section: 'main',
          ...(requestId ? { requestId } : {}),
        });

    test('a retry with the same request id gets the original success response', async () => {
      const first = await scan(f.scanner, 'request-1').expect(201);
      const retry = await scan(f.scanner, 'request-1').expect(201);
      expect(retry.body).toMatchObject({
        isFree: true,
        message: first.body.message,
        seatNumber: 1,
      });
    });

    test('a different request id is already scanned', async () => {
      await scan(f.scanner, 'request-1').expect(201);
      const repeat = await scan(f.scanner, 'request-2').expect(409);
      expect(repeat.body.message).toMatch(/already scanned/i);
      await scan(f.scanner).expect(409);
    });

    test('the same request id from another user is already scanned', async () => {
      await scan(f.scanner, 'request-1').expect(201);
      await scan(f.owner, 'request-1').expect(409);
    });

    test('a scan without a request id is not replayed', async () => {
      await scan(f.scanner).expect(201);
      await scan(f.scanner).expect(409);
    });

    test('overlapping deliveries of one request both get the success response', async () => {
      synchronizeReads(h.model('Ticket'), 'findOne', 2);
      const results = await Promise.all([
        scan(f.scanner, 'request-1'),
        scan(f.scanner, 'request-1'),
      ]);
      expect(results.map((r) => r.status)).toEqual([201, 201]);
    });

    test('request ids longer than 64 characters are refused', async () => {
      await scan(f.scanner, 'x'.repeat(65)).expect(400);
    });

    test('scanner accounts do not receive the buyer email or phone', async () => {
      for (const status of [201, 409]) {
        const res = await scan(f.scanner).expect(status);
        expect(res.body).not.toHaveProperty('userEmail');
        expect(res.body).not.toHaveProperty('userPhone');
        expect(res.body.userName).toBe('Integration User');
        expect(res.body.ticket.userId).toEqual({
          _id: buyerId(),
          name: 'Integration User',
        });
        expect(JSON.stringify(res.body)).not.toContain(f.buyer.email);
        expect(JSON.stringify(res.body)).not.toContain('01055555555');
      }
    });

    test('the event organizer still receives them', async () => {
      const res = await scan(f.owner).expect(201);
      expect(res.body).toMatchObject({
        userEmail: f.buyer.email,
        userPhone: '01055555555',
      });
    });

    test('the stored request id is not part of the response', async () => {
      await scan(f.scanner, 'request-1').expect(201);
      const retry = await scan(f.scanner, 'request-1').expect(201);
      expect(retry.body.ticket).not.toHaveProperty('scanRequestId');
    });

    test('a former organizer cannot scan', async () => {
      await h
        .model('User')
        .updateOne({ _id: f.owner._id }, { role: UserRole.STANDARD });
      await scan(f.owner).expect(403);
    });

    test('scanning before the window opens is refused without using the ticket', async () => {
      await h
        .model('Event')
        .updateOne(
          { _id: f.eventId },
          { date: new Date(Date.now() + 25 * HOUR) },
        );
      const res = await scan(f.scanner).expect(400);
      expect(res.body.message).toContain('has not started yet');
      expect(
        await h.model('Ticket').countDocuments({
          eventId: new Types.ObjectId(f.eventId),
          isScanned: true,
        }),
      ).toBe(0);
    });

    test('scanning is allowed from 24 hours before the event date', async () => {
      await h
        .model('Event')
        .updateOne(
          { _id: f.eventId },
          { date: new Date(Date.now() + 23 * HOUR) },
        );
      await scan(f.scanner).expect(201);
    });
  });
});
