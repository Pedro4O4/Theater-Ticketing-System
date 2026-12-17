/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
import { Controller, Get, INestApplication, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { Throttle, ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { hash } from 'bcryptjs';
import { Types } from 'mongoose';
import request from 'supertest';
import {
  TicketingHarness,
  TEST_ORIGIN,
  seat,
} from './support/ticketing-harness';
import { UserRole } from '../src/users/schemas/user.schema';
import { configureHttp } from '../src/config/http';
import { throttlerOptions } from '../src/config/throttling';
import { otpDailyLimits, takeOtpAllowance } from '../src/auth/otp-limits';

const secret = 'isolated-integration-test-secret';
const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XkAAAAASUVORK5CYII=';

describe('Events, theaters, accounts and sessions', () => {
  const h = new TicketingHarness();
  let f: Awaited<ReturnType<TicketingHarness['fixture']>>;
  const auth = (user: any) => `ticketing_session=${h.token(user)}`;
  const freshEvent = () => h.model('Event').findById(f.eventId);
  const freshTheater = () => h.model('Theater').findById(f.theater._id);
  const put = (user: any, body: object) =>
    h
      .http()
      .put(`/api/v1/event/${f.eventId}`)
      .set('Cookie', auth(user))
      .send(body);
  const reservedSeats = (user: any) =>
    h
      .http()
      .get(`/api/v1/event/${f.eventId}/reserved-seats`)
      .set('Cookie', auth(user));
  const position = (seatNumber: number, row = 'A', section = 'main') => ({
    section,
    row,
    seatNumber,
  });
  const demote = (user: any) =>
    h.model('User').updateOne({ _id: user._id }, { role: UserRole.STANDARD });

  beforeAll(() => h.start(), 600000);
  afterAll(() => h.stop());
  beforeEach(async () => {
    await h.reset();
    f = await h.fixture();
    h.mail.sendVerificationOTP.mockClear();
    h.mail.sendPasswordResetOTP.mockClear();
  });

  describe('event updates over HTTP', () => {
    // What the edit form sends when the organizer saves without touching anything.
    const fullForm = () => ({
      title: f.event.title,
      description: f.event.description,
      date: f.event.date.toISOString().split('T')[0],
      location: f.event.location,
      category: 'theater',
      startTime: '',
      endTime: '',
      ticketPrice: 80,
      totalTickets: 14,
      hasTheaterSeating: true,
      requiresOrganizerApproval: true,
      paymentDeadlineMinutes: 90,
      seatHoldDeadlineMinutes: 120,
      image: 'default-image.jpg',
      theater: f.theater._id.toString(),
      seatPricing: [
        { seatType: 'standard', price: 80 },
        { seatType: 'vip', price: 150 },
      ],
    });

    test('an admin can approve a pending event with a status-only body', async () => {
      await h
        .model('Event')
        .updateOne({ _id: f.eventId }, { status: 'pending' });
      const res = await put(f.admin, { status: 'approved' }).expect(200);
      expect(res.body.data).toMatchObject({
        status: 'approved',
        title: f.event.title,
        location: f.event.location,
        totalTickets: 14,
      });
      expect(res.body.data).not.toHaveProperty('otp');
      expect((await freshEvent()).date).toEqual(f.event.date);
    });

    test('an admin can reject a pending event with a status-only body', async () => {
      await h
        .model('Event')
        .updateOne({ _id: f.eventId }, { status: 'pending' });
      await put(f.admin, { status: 'declined' }).expect(200);
      expect(await freshEvent()).toMatchObject({
        status: 'declined',
        title: f.event.title,
        ticketPrice: 80,
      });
    });

    test('an admin cannot revoke an approved event that has bookings', async () => {
      await h.book(f);
      await put(f.admin, { status: 'declined' }).expect(400);
      expect((await freshEvent()).status).toBe('approved');
    });

    test('an organizer partial edit changes only the submitted field', async () => {
      const res = await put(f.owner, { paymentDeadlineMinutes: 45 }).expect(
        200,
      );
      expect(res.body.data).toMatchObject({
        paymentDeadlineMinutes: 45,
        seatHoldDeadlineMinutes: 120,
        status: 'approved',
        title: f.event.title,
      });
      expect((await freshEvent()).seatPricing).toHaveLength(2);
    });

    test('an organizer full-form save with no changes keeps the event approved', async () => {
      const res = await put(f.owner, fullForm()).expect(200);
      expect(res.body.data.status).toBe('approved');
      expect((await freshEvent()).date).toEqual(f.event.date);
    });

    test.each([
      ['title', { title: 'A different show' }],
      ['description', { description: 'A different description' }],
      ['date', { date: '2099-01-01' }],
      ['startTime', { startTime: '21:30' }],
      ['location', { location: 'Another venue' }],
      ['ticketPrice', { ticketPrice: 90 }],
      [
        'seatPricing',
        {
          seatPricing: [
            { seatType: 'standard', price: 80 },
            { seatType: 'vip', price: 999 },
          ],
        },
      ],
    ])(
      'an organizer full-form save that changes %s sends the event back for approval',
      async (_field, change) => {
        await put(f.owner, { ...fullForm(), ...change }).expect(200);
        expect((await freshEvent()).status).toBe('pending');
      },
    );

    test.each([
      [
        'deadlines',
        { paymentDeadlineMinutes: 15, seatHoldDeadlineMinutes: 10 },
      ],
      ['image', { image: png }],
      ['ticket count', { totalTickets: 20 }],
      [
        'reservations',
        { preBookedSeats: [{ row: 'A', seatNumber: 4, section: 'main' }] },
      ],
    ])(
      'an organizer edit of %s keeps the event approved',
      async (_field, change) => {
        await put(f.owner, change).expect(200);
        expect((await freshEvent()).status).toBe('approved');
      },
    );

    test('an admin edit of reviewed details keeps the event approved', async () => {
      await put(f.admin, { title: 'Corrected title' }).expect(200);
      expect(await freshEvent()).toMatchObject({
        status: 'approved',
        title: 'Corrected title',
      });
    });

    test('an image URL produced by the public listing is treated as unchanged', async () => {
      await h.model('Event').updateOne({ _id: f.eventId }, { image: png });
      await put(f.owner, {
        image: `/api/v1/event/${f.eventId}/image?v=123`,
      }).expect(200);
      expect((await freshEvent()).image).toBe(png);
    });
  });

  describe('an approved event waiting for re-approval', () => {
    const scannable = (user: any) =>
      h.http().get('/api/v1/event/scannable').set('Cookie', auth(user));
    beforeEach(async () => {
      await put(f.owner, { description: 'Changed after approval' }).expect(200);
      expect(await freshEvent()).toMatchObject({
        status: 'pending',
        reapprovalPending: true,
      });
    });

    test('stays available to door scanners', async () => {
      const list = await scannable(f.scanner).expect(200);
      expect(list.body.data.map((e: any) => e._id)).toContain(f.eventId);
      await h
        .http()
        .get(`/api/v1/event/${f.eventId}`)
        .set('Cookie', auth(f.scanner))
        .expect(200);
      await h
        .http()
        .get(`/api/v1/event/${f.eventId}`)
        .set('Cookie', auth(f.buyer))
        .expect(404);
    });

    test('the scanner list is for scanners and admins', async () => {
      await scannable(f.admin).expect(200);
      await scannable(f.buyer).expect(403);
      await h.http().get('/api/v1/event/scannable').expect(401);
    });

    test('a never-approved pending event is not listed for scanning', async () => {
      await h
        .model('Event')
        .updateOne({ _id: f.eventId }, { reapprovalPending: false });
      const list = await scannable(f.scanner).expect(200);
      expect(list.body.data).toHaveLength(0);
    });

    test('cannot be declined while it has bookings', async () => {
      await h
        .model('Event')
        .updateOne({ _id: f.eventId }, { status: 'approved' });
      await h.book(f);
      await h
        .model('Event')
        .updateOne({ _id: f.eventId }, { status: 'pending' });
      await put(f.admin, { status: 'declined' }).expect(400);
      await put(f.admin, { status: 'approved' }).expect(200);
      expect((await freshEvent()).reapprovalPending).toBe(false);
    });

    test('cannot be deleted without the admin code', async () => {
      await h
        .http()
        .delete(`/api/v1/event/${f.eventId}`)
        .set('Cookie', auth(f.owner))
        .expect(400);
      expect(await freshEvent()).not.toBeNull();
    });
  });

  describe('row names left over from removed rows', () => {
    beforeEach(() =>
      h
        .model('Theater')
        .updateOne(
          { _id: f.theater._id },
          { 'layout.mainFloor.rowLabels': ['A', 'B', 'C', 'D'] },
        ),
    );

    test('are not offered as seats', async () => {
      const res = await h
        .http()
        .get(`/api/v1/booking/event/${f.eventId}/seats`)
        .set('Cookie', auth(f.buyer))
        .expect(200);
      const body = JSON.stringify(res.body);
      expect(body).toContain('"row":"B"');
      expect(body).not.toContain('"row":"C"');
      expect(body).not.toContain('"row":"D"');
    });

    test('cannot be booked', async () => {
      await expect(h.book(f, [seat(1, 'main', 'C')])).rejects.toThrow();
    });
  });

  test('the raw seat ledger route is admin-only', async () => {
    const path = `/api/v1/theater/event-layout/${f.theater._id}/${f.eventId}`;
    await h.http().get(path).expect(401);
    await h.http().get(path).set('Cookie', auth(f.buyer)).expect(403);
    await h.http().get(path).set('Cookie', auth(f.admin)).expect(200);
  });

  describe('organizer reservations', () => {
    test('owner and admin see reserved and taken seats separately', async () => {
      await put(f.owner, { preBookedSeats: [position(3)] }).expect(200);
      await h.book(f, [seat(1)]);
      await h.bookings.holdSeats(
        f.eventId,
        [seat(2)],
        f.stranger._id.toString(),
      );
      for (const user of [f.owner, f.admin]) {
        const res = await reservedSeats(user).expect(200);
        expect(res.body).toEqual({
          success: true,
          data: {
            reserved: [position(3)],
            taken: expect.arrayContaining([position(1), position(2)]),
          },
        });
        expect(res.body.data.taken).toHaveLength(2);
      }
      await reservedSeats(f.stranger).expect(403);
      await h
        .http()
        .get(`/api/v1/event/${f.eventId}/reserved-seats`)
        .expect(401);
    });

    test('a supplied list replaces the reservations, an empty list clears them, an absent one keeps them', async () => {
      await put(f.owner, { preBookedSeats: [position(3), position(4)] }).expect(
        200,
      );
      expect((await freshEvent()).remainingTickets).toBe(12);
      await put(f.owner, { paymentDeadlineMinutes: 40 }).expect(200);
      expect((await reservedSeats(f.owner)).body.data.reserved).toHaveLength(2);
      await put(f.owner, { preBookedSeats: [position(5)] }).expect(200);
      expect((await reservedSeats(f.owner)).body.data.reserved).toEqual([
        position(5),
      ]);
      expect((await freshEvent()).remainingTickets).toBe(13);
      await put(f.owner, { preBookedSeats: [] }).expect(200);
      expect((await freshEvent()).bookedSeats).toHaveLength(0);
      expect((await freshEvent()).remainingTickets).toBe(14);
    });

    test.each(['held', 'booked'])(
      'a seat that is %s by a buyer cannot be reserved',
      async (kind) => {
        if (kind === 'held')
          await h.bookings.holdSeats(
            f.eventId,
            [seat(1)],
            f.buyer._id.toString(),
          );
        else await h.book(f, [seat(1)]);
        await put(f.owner, {
          preBookedSeats: [position(1), position(3)],
        }).expect(409);
        expect((await reservedSeats(f.owner)).body.data.reserved).toEqual([]);
        await h.assertIntegrity(f.eventId);
      },
    );

    test.each([
      position(99),
      position(1, 'Z'),
      position(6, 'B'),
      position(5, 'B'),
      position(1, 'Z', 'balcony'),
    ])(
      'a reservation outside the sellable layout is refused: %j',
      async (invalid) => {
        await put(f.owner, { preBookedSeats: [invalid] }).expect(400);
        expect((await freshEvent()).bookedSeats).toHaveLength(0);
      },
    );

    test('event creation validates reserved seats against the theater', async () => {
      const body = {
        title: 'New event',
        description: 'Test',
        date: new Date(Date.now() + 86400000),
        location: 'Test',
        theater: f.theater._id,
        hasTheaterSeating: true,
        totalTickets: 14,
      };
      await h
        .http()
        .post('/api/v1/event')
        .set('Cookie', auth(f.owner))
        .send({ ...body, preBookedSeats: [position(99)] })
        .expect(400);
      const created = await h
        .http()
        .post('/api/v1/event')
        .set('Cookie', auth(f.owner))
        .send({ ...body, preBookedSeats: [position(1)] })
        .expect(201);
      expect(created.body.data.remainingTickets).toBe(13);
    });

    test('a hold placed while an edit is in flight is preserved', async () => {
      const prototype = h.model('Event').prototype;
      const validate = prototype.validate;
      const spy = jest
        .spyOn(prototype, 'validate')
        .mockImplementationOnce(async function (this: any, ...args: any[]) {
          await h.bookings.holdSeats(
            f.eventId,
            [seat(1)],
            f.buyer._id.toString(),
          );
          return validate.apply(this, args);
        });
      await put(f.owner, { preBookedSeats: [position(3)] }).expect(200);
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
      expect((await reservedSeats(f.owner)).body.data).toEqual({
        reserved: [position(3)],
        taken: [position(1)],
      });
      await h.assertIntegrity(f.eventId);
    });

    test('a seat held while the edit is in flight makes a reservation of that seat fail', async () => {
      const prototype = h.model('Event').prototype;
      const validate = prototype.validate;
      const spy = jest
        .spyOn(prototype, 'validate')
        .mockImplementationOnce(async function (this: any, ...args: any[]) {
          await h.bookings.holdSeats(
            f.eventId,
            [seat(1)],
            f.buyer._id.toString(),
          );
          return validate.apply(this, args);
        });
      await put(f.owner, { preBookedSeats: [position(1)] }).expect(409);
      spy.mockRestore();
      expect((await reservedSeats(f.owner)).body.data).toEqual({
        reserved: [],
        taken: [position(1)],
      });
      await h.assertIntegrity(f.eventId);
    });

    test('the theater cannot change while a seat is taken', async () => {
      const other = await h.model('Theater').create({
        name: 'Other theater',
        createdBy: f.admin._id,
        layout: { mainFloor: { rows: 1, seatsPerRow: 3, rowLabels: ['A'] } },
      });
      await h.book(f, [seat(1)]);
      await put(f.owner, { theater: other._id.toString() }).expect(409);
      expect(String((await freshEvent()).theater)).toBe(String(f.theater._id));
    });

    test('changing the theater clears the previous seat config and reservations', async () => {
      await put(f.owner, {
        preBookedSeats: [position(3)],
        seatConfig: [{ row: 'A', seatNumber: 1, seatType: 'vip' }],
      }).expect(200);
      const other = await h.model('Theater').create({
        name: 'Other theater',
        createdBy: f.admin._id,
        layout: { mainFloor: { rows: 1, seatsPerRow: 3, rowLabels: ['A'] } },
      });
      await put(f.owner, { theater: other._id.toString() }).expect(200);
      const event = await freshEvent();
      expect(String(event.theater)).toBe(String(other._id));
      expect(event.seatConfig).toHaveLength(0);
      expect(event.bookedSeats).toHaveLength(0);
      expect(event.remainingTickets).toBe(14);
      expect(event.status).toBe('pending');
    });

    test('ticket capacity of a seated event cannot drop below the occupied seats', async () => {
      await h.book(f, [seat(1), seat(2)]);
      await put(f.owner, { totalTickets: 1 }).expect(400);
      expect((await freshEvent()).totalTickets).toBe(14);
      await put(f.owner, { totalTickets: 2 }).expect(200);
      expect((await freshEvent()).remainingTickets).toBe(0);
    });
  });

  describe('general admission capacity', () => {
    beforeEach(async () => {
      await h.model('Event').updateOne(
        { _id: f.eventId },
        {
          hasTheaterSeating: false,
          theater: null,
          totalTickets: 10,
          remainingTickets: 6,
        },
      );
    });

    test('raising the total adds the difference to the remaining tickets', async () => {
      await put(f.owner, { totalTickets: 20 }).expect(200);
      expect(await freshEvent()).toMatchObject({
        totalTickets: 20,
        remainingTickets: 16,
      });
    });

    test('the total can be lowered to exactly what is sold', async () => {
      await put(f.owner, { totalTickets: 4 }).expect(200);
      expect(await freshEvent()).toMatchObject({
        totalTickets: 4,
        remainingTickets: 0,
      });
    });

    test('the total cannot be lowered below what is sold', async () => {
      await put(f.owner, { totalTickets: 3 }).expect(400);
      expect(await freshEvent()).toMatchObject({
        totalTickets: 10,
        remainingTickets: 6,
      });
    });

    test('tickets sold while the edit is in flight are accounted for', async () => {
      const prototype = h.model('Event').prototype;
      const validate = prototype.validate;
      const spy = jest
        .spyOn(prototype, 'validate')
        .mockImplementationOnce(async function (this: any, ...args: any[]) {
          await h.bookings.create(
            { eventId: f.eventId, numberOfTickets: 2 },
            f.buyer._id.toString(),
          );
          return validate.apply(this, args);
        });
      await put(f.owner, { totalTickets: 20 }).expect(200);
      spy.mockRestore();
      expect(await freshEvent()).toMatchObject({
        totalTickets: 20,
        remainingTickets: 14,
      });
    });
  });

  describe('event visibility', () => {
    beforeEach(async () => {
      await h.model('User').updateOne(
        { _id: f.owner._id },
        {
          instapayNumber: '01000000001',
          instapayLink: 'https://pay.example/organizer',
          instapayQR: png,
        },
      );
    });

    test('anonymous callers receive no organizer payment details', async () => {
      const res = await h.http().get(`/api/v1/event/${f.eventId}`).expect(200);
      expect(res.body.data.organizerId.name).toBe('Integration User');
      for (const field of ['instapayNumber', 'instapayLink', 'instapayQR']) {
        expect(res.body.data.organizerId).not.toHaveProperty(field);
      }
    });

    test('logged-in callers receive the organizer payment details', async () => {
      const res = await h
        .http()
        .get(`/api/v1/event/${f.eventId}`)
        .set('Cookie', auth(f.buyer))
        .expect(200);
      expect(res.body.data.organizerId).toMatchObject({
        instapayNumber: '01000000001',
        instapayLink: 'https://pay.example/organizer',
        instapayQR: png,
      });
    });

    test.each(['pending', 'declined'])(
      'a %s event is visible only to its owner and admins',
      async (status) => {
        await h.model('Event').updateOne({ _id: f.eventId }, { status });
        const get = (user?: any) => {
          const req = h.http().get(`/api/v1/event/${f.eventId}`);
          return user ? req.set('Cookie', auth(user)) : req;
        };
        await get().expect(404);
        await get(f.buyer).expect(404);
        await get(f.owner).expect(200);
        await get(f.admin).expect(200);
        await demote(f.owner);
        await get(f.owner).expect(404);
      },
    );

    test('the public list replaces inline images with an image URL', async () => {
      await h.model('Event').updateOne({ _id: f.eventId }, { image: png });
      const res = await h.http().get('/api/v1/event/approved').expect(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].image).toMatch(
        new RegExp(`^/api/v1/event/${f.eventId}/image\\?v=\\d{10,}$`),
      );
      expect(res.body.data[0]).not.toHaveProperty('bookedSeats');
      expect(res.body.data[0]).not.toHaveProperty('otp');
      expect(
        (await h.http().get(`/api/v1/event/${f.eventId}`)).body.data.image,
      ).toBe(png);
    });

    test.each(['default-image.jpg', 'https://images.example/poster.jpg'])(
      'the public list leaves %s unchanged',
      async (image) => {
        await h.model('Event').updateOne({ _id: f.eventId }, { image });
        const res = await h.http().get('/api/v1/event/approved').expect(200);
        expect(res.body.data[0].image).toBe(image);
      },
    );

    test('the image endpoint serves the decoded bytes with a public cache header', async () => {
      await h.model('Event').updateOne({ _id: f.eventId }, { image: png });
      const res = await h
        .http()
        .get(`/api/v1/event/${f.eventId}/image`)
        .buffer(true)
        .parse((response, done) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => done(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(res.headers['content-type']).toBe('image/png');
      expect(res.headers['cache-control']).toBe('public, max-age=86400');
      expect(res.body).toEqual(Buffer.from(png.split(',')[1], 'base64'));
    });

    test('the image endpoint serves a previously stored GIF poster', async () => {
      await h.model('Event').updateOne(
        { _id: f.eventId },
        {
          image:
            'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
        },
      );
      await h
        .http()
        .get(`/api/v1/event/${f.eventId}/image`)
        .expect('Content-Type', 'image/gif')
        .expect(200);
    });

    test('the image endpoint serves approved events with an inline image only', async () => {
      await h.http().get(`/api/v1/event/${f.eventId}/image`).expect(404);
      await h
        .model('Event')
        .updateOne({ _id: f.eventId }, { image: png, status: 'pending' });
      await h.http().get(`/api/v1/event/${f.eventId}/image`).expect(404);
      await h.http().get('/api/v1/event/not-an-id/image').expect(404);
    });
  });

  describe('organizer-only access follows the current role', () => {
    test('events of an organizer are listed for that organizer and admins, without OTP fields', async () => {
      await h
        .model('Event')
        .updateOne(
          { _id: f.eventId },
          { otp: 'stored', otpExpires: new Date() },
        );
      const path = `/api/v1/event/organizer/${f.owner._id}/events`;
      for (const user of [f.owner, f.admin]) {
        const res = await h
          .http()
          .get(path)
          .set('Cookie', auth(user))
          .expect(200);
        expect(res.body.data).toHaveLength(1);
        for (const field of ['otp', 'otpExpires', 'otpAttempts']) {
          expect(res.body.data[0]).not.toHaveProperty(field);
        }
      }
      await h.http().get(path).set('Cookie', auth(f.buyer)).expect(403);
      await h
        .http()
        .get(path)
        .set('Cookie', auth(await h.user(UserRole.ORGANIZER)))
        .expect(403);
    });

    test.each([
      '/api/v1/user/events',
      '/api/v1/user/events/analytics',
      '/api/v1/event/organizer/my-events',
      '/api/v1/event/organizer/analytics',
    ])('%s requires the organizer role', async (path) => {
      await h.http().get(path).set('Cookie', auth(f.owner)).expect(200);
      await demote(f.owner);
      await h.http().get(path).set('Cookie', auth(f.owner)).expect(403);
    });

    test('a demoted owner cannot edit, delete or inspect the event', async () => {
      await h
        .model('Event')
        .updateOne({ _id: f.eventId }, { status: 'pending' });
      await demote(f.owner);
      await put(f.owner, { title: 'Edited after demotion' }).expect(403);
      await reservedSeats(f.owner).expect(403);
      await h
        .http()
        .delete(`/api/v1/event/${f.eventId}`)
        .set('Cookie', auth(f.owner))
        .expect(403);
      expect((await freshEvent()).title).toBe(f.event.title);
    });
  });

  describe('theaters', () => {
    const path = () => `/api/v1/theater/${f.theater._id}`;
    const update = (body: object) =>
      h.http().put(path()).set('Cookie', auth(f.admin)).send(body);

    test('only admins create, update and delete theaters', async () => {
      const cookie = auth(f.owner);
      const layout = { mainFloor: { rows: 1, seatsPerRow: 2 } };
      await h
        .http()
        .post('/api/v1/theater')
        .set('Cookie', cookie)
        .send({ name: 'Organizer theater', layout })
        .expect(403);
      await h
        .http()
        .put(path())
        .set('Cookie', cookie)
        .send({ name: 'Renamed' })
        .expect(403);
      await h
        .http()
        .put(`${path()}/seat-config`)
        .set('Cookie', cookie)
        .send({ seatConfig: [] })
        .expect(403);
      await h.http().delete(path()).set('Cookie', cookie).expect(403);
      // Having created a theater earlier does not grant access to it.
      await h
        .model('Theater')
        .updateOne({ _id: f.theater._id }, { createdBy: f.owner._id });
      await h
        .http()
        .put(path())
        .set('Cookie', cookie)
        .send({ name: 'Renamed' })
        .expect(403);
      await update({ name: 'Renamed by admin' }).expect(200);
    });

    test('public theater responses do not include the creator email', async () => {
      for (const url of ['/api/v1/theater', path()]) {
        const res = await h.http().get(url).expect(200);
        expect(JSON.stringify(res.body)).not.toContain(f.admin.email);
        expect(JSON.stringify(res.body)).toContain('Integration User');
      }
    });

    test('a name-only update leaves the layout untouched', async () => {
      const before = (await freshTheater()).toObject().layout;
      await update({ name: 'New name' }).expect(200);
      expect((await freshTheater()).toObject().layout).toEqual(before);
    });

    test('a partial floor update keeps the fields it does not mention', async () => {
      await update({ layout: { mainFloor: { rows: 3 } } }).expect(200);
      expect((await freshTheater()).layout.mainFloor).toMatchObject({
        rows: 3,
        seatsPerRow: 6,
      });
      expect([...(await freshTheater()).layout.mainFloor.rowLabels]).toEqual([
        'A',
        'B',
        'C',
      ]);
    });

    test('adding a row with stale labels yields a row that can be held', async () => {
      await update({
        layout: {
          mainFloor: { rows: 3, seatsPerRow: 6, rowLabels: ['A', 'B'] },
        },
      }).expect(200);
      await h.bookings.holdSeats(
        f.eventId,
        [seat(1, 'main', 'C')],
        f.buyer._id.toString(),
      );
    });

    test('custom row names are kept and new rows get unused names', async () => {
      await update({
        layout: {
          mainFloor: { rows: 3, seatsPerRow: 6, rowLabels: ['A', 'C'] },
        },
      }).expect(200);
      expect([...(await freshTheater()).layout.mainFloor.rowLabels]).toEqual([
        'A',
        'C',
        'D',
      ]);
    });

    test('removing rows truncates the labels, including for the balcony', async () => {
      await update({
        layout: {
          mainFloor: { rows: 1, seatsPerRow: 6, rowLabels: ['A', 'B'] },
          balcony: { rows: 2, seatsPerRow: 4, rowLabels: ['A'] },
        },
      }).expect(200);
      expect([...(await freshTheater()).layout.mainFloor.rowLabels]).toEqual([
        'A',
      ]);
      expect([...(await freshTheater()).layout.balcony.rowLabels]).toEqual([
        'A',
        'BALC-B',
      ]);
    });

    test('generated row names continue with R27 after Z', async () => {
      const res = await h
        .http()
        .post('/api/v1/theater')
        .set('Cookie', auth(f.admin))
        .send({
          name: 'Tall theater',
          layout: { mainFloor: { rows: 28, seatsPerRow: 2, rowLabels: [] } },
        })
        .expect(201);
      const labels = res.body.data.layout.mainFloor.rowLabels;
      expect(labels).toHaveLength(28);
      expect(labels.slice(24)).toEqual(['Y', 'Z', 'R27', 'R28']);
    });

    describe.each(['held', 'booked', 'reserved'])(
      'with a seat that is %s',
      (kind) => {
        beforeEach(async () => {
          if (kind === 'held')
            await h.bookings.holdSeats(
              f.eventId,
              [seat(3, 'main', 'B')],
              f.buyer._id.toString(),
            );
          else if (kind === 'booked') await h.book(f, [seat(3, 'main', 'B')]);
          else
            await put(f.owner, { preBookedSeats: [position(3, 'B')] }).expect(
              200,
            );
        });

        test.each([
          [
            'removing the seat',
            { layout: { removedSeats: ['main-B-6', 'main-B-3'] } },
          ],
          [
            'disabling the seat',
            { layout: { disabledSeats: ['main-B-5', 'main-B-3'] } },
          ],
          ['removing its row', { layout: { mainFloor: { rows: 1 } } }],
          ['shortening its row', { layout: { mainFloor: { seatsPerRow: 2 } } }],
          [
            'renaming its row',
            { layout: { mainFloor: { rowLabels: ['A', 'K'] } } },
          ],
          [
            'deactivating it in the seat config',
            {
              seatConfig: [
                { row: 'B', seatNumber: 3, section: 'main', isActive: false },
              ],
            },
          ],
        ])('%s is refused', async (_name, body) => {
          const before = (await freshTheater()).toObject();
          const res = await update(body).expect(409);
          expect(res.body.message).toContain('main-B-3');
          expect((await freshTheater()).toObject().layout).toEqual(
            before.layout,
          );
        });

        test('changes that leave the seat in place are allowed', async () => {
          await update({
            layout: {
              removedSeats: ['main-B-6', 'main-A-1'],
              mainFloor: { rows: 3 },
            },
          }).expect(200);
        });

        test('the seat-config endpoint refuses to deactivate it', async () => {
          await h
            .http()
            .put(`${path()}/seat-config`)
            .set('Cookie', auth(f.admin))
            .send({
              seatConfig: [
                { row: 'B', seatNumber: 3, section: 'main', isActive: false },
              ],
            })
            .expect(409);
        });

        test('events that have ended do not block layout changes', async () => {
          await h
            .model('Event')
            .updateOne(
              { _id: f.eventId },
              { date: new Date(Date.now() - 7 * 86400000) },
            );
          await update({ layout: { mainFloor: { rows: 1 } } }).expect(200);
        });
      },
    );
  });

  describe('registration verification', () => {
    const email = 'new-person@example.invalid';
    const password = 'Fixture-own-password';
    const verify = (body: object) =>
      h
        .http()
        .post('/api/v1/auth/verify-registration')
        .send({ email, ...body });
    let otp: string;

    beforeEach(async () => {
      await h
        .http()
        .post('/api/v1/auth/register')
        .send({ email, password, name: 'New Person' })
        .expect(201);
      otp = h.mail.sendVerificationOTP.mock.lastCall![1] as string;
    });

    test('the password is required', async () => {
      await verify({ otp }).expect(400);
      expect(await h.model('User').countDocuments({ email })).toBe(0);
    });

    test('a password that does not match the pending registration creates no account', async () => {
      await verify({ otp, password: 'Fixture-other-password' }).expect(400);
      expect(await h.model('User').countDocuments({ email })).toBe(0);
      expect(
        (await h.model('PendingRegistration').findOne({ email })).otpAttempts,
      ).toBe(1);
    });

    test('the code together with the registered password creates the account', async () => {
      await verify({ otp, password }).expect(200);
      expect(
        await h.model('User').countDocuments({ email, isVerified: true }),
      ).toBe(1);
      await h
        .http()
        .post('/api/v1/auth/login')
        .send({ email, password })
        .expect(200);
    });

    test('a registration replaced with another password cannot be completed with the first one', async () => {
      await h
        .model('PendingRegistration')
        .updateOne({ email }, { otpExpires: new Date(Date.now() + 60_000) });
      await h
        .http()
        .post('/api/v1/auth/register')
        .send({
          email,
          password: 'Fixture-replacement-password',
          name: 'New Person',
        })
        .expect(201);
      const latest = h.mail.sendVerificationOTP.mock.lastCall![1];
      await verify({ otp: latest, password }).expect(400);
      expect(await h.model('User').countDocuments({ email })).toBe(0);
    });
  });

  describe('verification of an existing unverified account', () => {
    test('requires the account password as well as the code', async () => {
      const password = 'Fixture-unverified-password';
      const user = await h.user(UserRole.STANDARD, {
        password: await hash(password, 4),
        isVerified: false,
      });
      await h
        .http()
        .post('/api/v1/auth/login')
        .send({ email: user.email, password })
        .expect(403);
      const otp = h.mail.sendVerificationOTP.mock.lastCall![1];
      const verify = (value: string) =>
        h
          .http()
          .post('/api/v1/auth/verify-registration')
          .send({ email: user.email, otp, password: value });
      await verify('Fixture-other-password').expect(400);
      expect((await h.model('User').findById(user._id)).isVerified).toBe(false);
      await verify(password).expect(200);
      expect((await h.model('User').findById(user._id)).isVerified).toBe(true);
    });
  });

  describe('per-account code limits', () => {
    const limits = () => h.model('OtpLimit');
    const use = async (
      kind: 'issues' | 'failures',
      purpose: 'register' | 'reset' | 'delete-event',
      account: string,
      times: number,
    ) => {
      for (let i = 0; i < times; i++) {
        expect(
          await takeOtpAllowance(
            limits() as any,
            secret,
            kind,
            purpose,
            account,
          ),
        ).toBe(true);
      }
    };
    const reset = (email: string, otp: string) =>
      h
        .http()
        .post('/api/v1/auth/reset-password')
        .send({ email, otp, newPassword: 'Disposable-password' });

    test('failed reset verifications are bounded across different codes', async () => {
      const email = f.buyer.email;
      let attempts = 0;
      while (attempts < otpDailyLimits.failures) {
        await h
          .model('User')
          .updateOne(
            { _id: f.buyer._id },
            { $unset: { otp: 1, otpExpires: 1, otpAttempts: 1 } },
          );
        await h
          .http()
          .post('/api/v1/auth/forget-password')
          .send({ email })
          .expect(200);
        const valid = h.mail.sendPasswordResetOTP.mock.lastCall![1] as string;
        const wrong = valid === '100000' ? '100001' : '100000';
        for (let i = 0; i < 5; i++, attempts++)
          await reset(email, wrong).expect(400);
      }
      await h
        .model('User')
        .updateOne(
          { _id: f.buyer._id },
          { $unset: { otp: 1, otpExpires: 1, otpAttempts: 1 } },
        );
      await h
        .http()
        .post('/api/v1/auth/forget-password')
        .send({ email })
        .expect(200);
      await reset(email, h.mail.sendPasswordResetOTP.mock.lastCall![1]).expect(
        400,
      );
    });

    test('the failure window is rolling', async () => {
      await use('failures', 'reset', f.buyer.email, otpDailyLimits.failures);
      expect(
        await takeOtpAllowance(
          limits() as any,
          secret,
          'failures',
          'reset',
          f.buyer.email,
        ),
      ).toBe(false);
      await limits().updateMany(
        {},
        { $set: { failures: [new Date(Date.now() - 25 * 3600_000)] } },
      );
      expect(
        await takeOtpAllowance(
          limits() as any,
          secret,
          'failures',
          'reset',
          f.buyer.email,
        ),
      ).toBe(true);
    });

    test('parallel attempts share one allowance', async () => {
      const results = await Promise.all(
        Array.from({ length: otpDailyLimits.failures + 15 }, () =>
          takeOtpAllowance(
            limits() as any,
            secret,
            'failures',
            'reset',
            'parallel@example.invalid',
          ),
        ),
      );
      expect(results.filter(Boolean)).toHaveLength(otpDailyLimits.failures);
    });

    test('a successful reset clears the failure count', async () => {
      const email = f.buyer.email;
      await use('failures', 'reset', email, otpDailyLimits.failures - 1);
      await h
        .http()
        .post('/api/v1/auth/forget-password')
        .send({ email })
        .expect(200);
      await reset(email, h.mail.sendPasswordResetOTP.mock.lastCall![1]).expect(
        200,
      );
      expect(
        (await limits().findOne({ 'issues.0': { $exists: true } })).failures,
      ).toHaveLength(0);
    });

    test('a successful registration clears the failure count', async () => {
      const email = 'counted@example.invalid';
      const password = 'Fixture-own-password';
      await h
        .http()
        .post('/api/v1/auth/register')
        .send({ email, password, name: 'Counted' })
        .expect(201);
      await use('failures', 'register', email, otpDailyLimits.failures - 1);
      await h
        .http()
        .post('/api/v1/auth/verify-registration')
        .send({
          email,
          password,
          otp: h.mail.sendVerificationOTP.mock.lastCall![1],
        })
        .expect(200);
      expect((await limits().findOne({})).failures).toHaveLength(0);
    });

    test('an exhausted reset allowance answers the same for known and unknown addresses', async () => {
      const unknown = 'nobody@example.invalid';
      for (const email of [f.buyer.email, unknown])
        await use('failures', 'reset', email, otpDailyLimits.failures);
      const known = await reset(f.buyer.email, '123456').expect(400);
      const missing = await reset(unknown, '123456').expect(400);
      expect(known.body).toEqual(missing.body);
    });

    test('reset code issues are bounded without changing the response', async () => {
      const email = f.buyer.email;
      await use('issues', 'reset', email, otpDailyLimits.issues);
      const known = await h
        .http()
        .post('/api/v1/auth/forget-password')
        .send({ email })
        .expect(200);
      const missing = await h
        .http()
        .post('/api/v1/auth/forget-password')
        .send({ email: 'nobody@example.invalid' })
        .expect(200);
      expect(known.body).toEqual(missing.body);
      expect(h.mail.sendPasswordResetOTP).not.toHaveBeenCalled();
    });

    test('registration code issues are bounded per address', async () => {
      const email = 'many-codes@example.invalid';
      await use('issues', 'register', email, otpDailyLimits.issues);
      await h
        .http()
        .post('/api/v1/auth/register')
        .send({ email, password: 'Fixture-password', name: 'Many' })
        .expect(429);
      expect(h.mail.sendVerificationOTP).not.toHaveBeenCalled();
    });

    test('a resend inside the cooldown does not use up the daily allowance', async () => {
      const email = 'cooldown@example.invalid';
      const body = { email, password: 'Fixture-password', name: 'Cooldown' };
      await h.http().post('/api/v1/auth/register').send(body).expect(201);
      await h.http().post('/api/v1/auth/register').send(body).expect(429);
      expect((await limits().findOne({})).issues).toHaveLength(1);
    });

    test('event-deletion code issues and verifications are bounded per admin', async () => {
      const admin = String(f.admin._id);
      const request_ = () =>
        h
          .http()
          .post(`/api/v1/event/${f.eventId}/request-deletion-otp`)
          .set('Cookie', auth(f.admin));
      const verify = (otp: string) =>
        h
          .http()
          .post('/api/v1/event/verify-deletion-otp')
          .set('Cookie', auth(f.admin))
          .send({ eventId: f.eventId, otp });
      await request_().expect(200);
      const otp = h.mail.sendVerificationOTP.mock.lastCall![1] as string;
      await use('failures', 'delete-event', admin, otpDailyLimits.failures);
      await verify(otp).expect(400);
      expect(await freshEvent()).not.toBeNull();

      await limits().deleteMany({});
      await verify(otp).expect(200);
      expect(await freshEvent()).toBeNull();

      f = await h.fixture();
      await use(
        'issues',
        'delete-event',
        String(f.admin._id),
        otpDailyLimits.issues,
      );
      await request_().expect(429);
    });
  });

  describe('changing the profile email', () => {
    const password = 'Fixture-current-password';
    let cookie: string;
    const update = (body: object) =>
      h.http().put('/api/v1/user/profile').set('Cookie', cookie).send(body);
    const stored = () => h.model('User').findById(f.buyer._id);

    beforeEach(async () => {
      await h
        .model('User')
        .updateOne({ _id: f.buyer._id }, { password: await hash(password, 4) });
      cookie = auth(f.buyer);
    });

    test('requires the current password', async () => {
      const res = await update({ email: 'changed@example.invalid' }).expect(
        400,
      );
      expect(res.body.message).toMatch(/current password/i);
      expect((await stored()).email).toBe(f.buyer.email);
    });

    test('rejects a wrong current password with 400', async () => {
      await update({
        email: 'changed@example.invalid',
        currentPassword: 'Fixture-wrong-password',
      }).expect(400);
      expect((await stored()).email).toBe(f.buyer.email);
    });

    test('succeeds with the current password', async () => {
      const res = await update({
        email: 'changed@example.invalid',
        currentPassword: password,
      }).expect(200);
      expect(res.body.data.email).toBe('changed@example.invalid');
      expect(res.body.data).not.toHaveProperty('currentPassword');
    });

    test('other edits and an unchanged email need no password', async () => {
      await update({
        email: f.buyer.email.toUpperCase(),
        name: 'Renamed Buyer',
        phone: '01000000002',
      }).expect(200);
      expect(await stored()).toMatchObject({
        name: 'Renamed Buyer',
        phone: '01000000002',
        email: f.buyer.email,
      });
    });
  });

  describe('session renewal', () => {
    const now = () => Math.floor(Date.now() / 1000);
    const session = (expiresIn: number, loginAt = now(), extra: object = {}) =>
      h.jwt.sign(
        { sub: f.buyer._id.toString(), loginAt, ...extra },
        { expiresIn },
      );
    const profile = (token: string) =>
      h
        .http()
        .get('/api/v1/user/profile')
        .set('Cookie', `ticketing_session=${token}`);
    const renewed = (res: request.Response) => {
      const header = ([] as string[])
        .concat(res.headers['set-cookie'] || [])
        .find((c) => c.startsWith('ticketing_session='));
      return header
        ? h.jwt.decode<any>(
            header.split(';')[0].slice('ticketing_session='.length),
          )
        : null;
    };

    test('a session far from expiry is not renewed', async () => {
      expect(renewed(await profile(session(25 * 60)).expect(200))).toBeNull();
    });

    test('activity close to expiry renews the cookie for the normal lifetime', async () => {
      const loginAt = now() - 3600;
      const payload = renewed(
        await profile(session(5 * 60, loginAt)).expect(200),
      );
      expect(payload).toMatchObject({
        sub: f.buyer._id.toString(),
        loginAt,
        tokenVersion: 0,
      });
      expect(payload.exp - now()).toBeGreaterThan(29 * 60);
      expect(payload.exp - now()).toBeLessThanOrEqual(30 * 60);
    });

    test('a session issued before loginAt existed is renewed from its issue time', async () => {
      const token = h.jwt.sign(
        { sub: f.buyer._id.toString() },
        { expiresIn: 5 * 60 },
      );
      const payload = renewed(await profile(token).expect(200));
      expect(payload.loginAt).toBe(h.jwt.decode<any>(token).iat);
    });

    test('renewal never extends past twelve hours from login', async () => {
      const loginAt = now() - 12 * 3600 + 600;
      const payload = renewed(await profile(session(60, loginAt)).expect(200));
      expect(payload.exp).toBeLessThanOrEqual(loginAt + 12 * 3600 + 1);
    });

    test('a session at the absolute cap is not renewed', async () => {
      const loginAt = now() - 12 * 3600 + 100;
      expect(
        renewed(await profile(session(100, loginAt)).expect(200)),
      ).toBeNull();
    });

    test('a revoked session is neither accepted nor renewed', async () => {
      const token = session(5 * 60);
      await h
        .model('User')
        .updateOne({ _id: f.buyer._id }, { $inc: { tokenVersion: 1 } });
      expect(renewed(await profile(token).expect(401))).toBeNull();
    });

    test('a blocked account is neither accepted nor renewed', async () => {
      const token = session(5 * 60);
      await h
        .model('User')
        .updateOne({ _id: f.buyer._id }, { isBlocked: true });
      expect(renewed(await profile(token).expect(401))).toBeNull();
    });

    test('logout clears the cookie without issuing a new one', async () => {
      const res = await h
        .http()
        .post('/api/v1/auth/logout')
        .set('Cookie', `ticketing_session=${session(5 * 60)}`)
        .expect(200);
      const cookies = ([] as string[])
        .concat(res.headers['set-cookie'] || [])
        .filter((c) => c.startsWith('ticketing_session='));
      expect(cookies).toHaveLength(1);
      expect(cookies[0]).toMatch(/^ticketing_session=;/);
    });

    test('a password login records the login time', async () => {
      const password = 'Fixture-login-password';
      await h
        .model('User')
        .updateOne({ _id: f.buyer._id }, { password: await hash(password, 4) });
      const res = await h
        .http()
        .post('/api/v1/auth/login')
        .send({ email: f.buyer.email, password })
        .expect(200);
      expect(Math.abs(renewed(res).loginAt - now())).toBeLessThan(10);
    });
  });
});

describe('Rate limiting behind a shared proxy', () => {
  @Controller('api/v1')
  class ProbeController {
    @Post('auth/login')
    @Throttle({ default: { limit: 15, ttl: 60_000 } })
    login() {
      return { ok: true };
    }

    @Get('probe')
    @Throttle({ default: { limit: 3, ttl: 60_000 } })
    probe() {
      return { ok: true };
    }
  }

  let app: INestApplication;
  const jwt = new JwtService({ secret });
  const login = (email: string, address = '198.51.100.7') =>
    request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', TEST_ORIGIN)
      .set('X-Forwarded-For', address)
      .send({ email });
  const probe = (address: string, cookie?: string) => {
    const req = request(app.getHttpServer())
      .get('/api/v1/probe')
      .set('X-Forwarded-For', address);
    return cookie ? req.set('Cookie', `ticketing_session=${cookie}`) : req;
  };

  beforeEach(async () => {
    const config = new ConfigService({
      JWT_SECRET: secret,
      CORS_ORIGINS: TEST_ORIGIN,
    });
    const fixture = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(throttlerOptions(config))],
      controllers: [ProbeController],
      providers: [
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: ConfigService, useValue: config },
      ],
    }).compile();
    app = fixture.createNestApplication({ logger: false, bodyParser: false });
    configureHttp(app);
    await app.init();
  });
  afterEach(() => app.close());

  test('failed logins for one account do not limit another account on the same address', async () => {
    for (let i = 0; i < 15; i++)
      await login('first@example.invalid').expect(201);
    await login('first@example.invalid').expect(429);
    await login('second@example.invalid').expect(201);
  });

  test('the per-account limit holds across addresses and letter case', async () => {
    for (let i = 0; i < 15; i++)
      await login('first@example.invalid', `203.0.113.${i + 1}`).expect(201);
    await login('  First@Example.Invalid ', '203.0.113.200').expect(429);
  });

  test('one address cycling through accounts reaches the wider address limit', async () => {
    for (let i = 0; i < 300; i++)
      await login(`account-${i}@example.invalid`).expect(201);
    await login('one-more@example.invalid').expect(429);
    await login('one-more@example.invalid', '198.51.100.8').expect(201);
  }, 120000);

  test('anonymous calls are bucketed by forwarded address, ignoring the source port', async () => {
    for (let i = 0; i < 3; i++)
      await probe(`198.51.100.1:${5000 + i}`).expect(200);
    await probe('198.51.100.1:6000').expect(429);
    await probe('198.51.100.2').expect(200);
  });

  test('logged-in calls are bucketed by user', async () => {
    const first = jwt.sign({ sub: new Types.ObjectId().toString() });
    const second = jwt.sign({ sub: new Types.ObjectId().toString() });
    for (let i = 0; i < 3; i++) await probe('198.51.100.1', first).expect(200);
    await probe('198.51.100.9', first).expect(429);
    await probe('198.51.100.1', second).expect(200);
  });

  test('a cookie this server did not sign does not get its own bucket', async () => {
    for (let i = 0; i < 3; i++) await probe('198.51.100.3').expect(200);
    const unsigned = new JwtService({ secret: 'a-different-secret' }).sign({
      sub: 'someone',
    });
    await probe('198.51.100.3', unsigned).expect(429);
  });
});
