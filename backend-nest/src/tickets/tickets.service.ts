import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import * as QRCode from 'qrcode';
import { Ticket, TicketDocument } from './schemas/ticket.schema';
import { Booking, BookingDocument } from '../bookings/schemas/booking.schema';
import { Event, EventDocument } from '../events/schemas/event.schema';
import { UserRole } from '../users/schemas/user.schema';
import { createHash, randomBytes } from 'node:crypto';

const hashQr = (token: string) => `sha256:${createHash('sha256').update(token).digest('hex')}`;

// Tickets can be scanned from this long before the event date.
const SCAN_OPENS_BEFORE_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class TicketsService {
  private readonly logger = new Logger(TicketsService.name);

  constructor(
    @InjectModel(Ticket.name)
    private ticketModel: Model<TicketDocument>,
    @InjectModel(Booking.name)
    private bookingModel: Model<BookingDocument>,
    @InjectModel(Event.name)
    private eventModel: Model<EventDocument>,
  ) { }

  /**
   * Generate tickets with QR codes for a confirmed booking.
   * Called when organizer approves payment.
   */
  async generateTicketsForBooking(
    bookingId: string,
    eventId: string,
    userId: string,
    selectedSeats: Array<{
      row: string;
      seatNumber: number;
      section: string;
      seatType: string;
      price: number;
      attendeeFirstName?: string;
      attendeeLastName?: string;
      attendeePhone?: string;
      seatLabel?: string;
    }>,
  ): Promise<TicketDocument[]> {
    const tickets: TicketDocument[] = [];
    const created: TicketDocument[] = [];

    for (const seat of selectedSeats) {
      const seatFilter = {
        bookingId: new Types.ObjectId(bookingId),
        section: seat.section,
        seatRow: seat.row,
        seatNumber: seat.seatNumber,
      };
      const existing = await this.ticketModel.findOne(seatFilter).exec();
      if (existing) {
        tickets.push(existing);
        continue;
      }

      const qrData = `TICKET-v2-${randomBytes(32).toString('base64url')}`;

      // Generate QR code as base64 data URL
      const qrCodeImage = await QRCode.toDataURL(qrData, {
        width: 300,
        margin: 2,
        color: {
          dark: '#000000',
          light: '#FFFFFF',
        },
        errorCorrectionLevel: 'H',
      });

      const ticket = new this.ticketModel({
        bookingId: new Types.ObjectId(bookingId),
        eventId: new Types.ObjectId(eventId),
        userId: new Types.ObjectId(userId),
        seatRow: seat.row,
        seatNumber: seat.seatNumber,
        section: seat.section,
        seatType: seat.seatType,
        price: seat.price,
        attendeeFirstName: seat.attendeeFirstName || '',
        attendeeLastName: seat.attendeeLastName || '',
        attendeePhone: seat.attendeePhone || '',
        seatLabel: seat.seatLabel || '',
        qrData: hashQr(qrData),
        qrCodeImage,
        isScanned: false,
        scannedAt: null,
        scannedBy: null,
      });

      try {
        const saved = await ticket.save();
        tickets.push(saved);
        created.push(saved);
      } catch (error: any) {
        if (error?.code !== 11000) throw error;
        const concurrentTicket = await this.ticketModel.findOne(seatFilter).exec();
        if (!concurrentTicket) throw error;
        tickets.push(concurrentTicket);
      }
    }

    if (created.length === 0) return tickets;
    const discarded = await this.discardTicketsOutsideBooking(bookingId, created);
    return tickets.filter(ticket => !discarded.has(String(ticket._id)));
  }

  /**
   * The seats were read before the tickets were written. If a cancellation or
   * rejection was applied in between, the tickets just created for those seats are removed.
   */
  private async discardTicketsOutsideBooking(
    bookingId: string,
    created: TicketDocument[],
  ): Promise<Set<string>> {
    const booking = await this.bookingModel
      .findById(bookingId)
      .select('status hasTheaterSeating selectedSeats numberOfTickets')
      .lean()
      .exec();
    const valid = new Set<string>();
    if (booking?.status === 'confirmed') {
      if (booking.hasTheaterSeating) {
        for (const s of booking.selectedSeats || []) {
          valid.add(`${s.section || 'main'}-${s.row}-${s.seatNumber}`);
        }
      } else {
        for (let n = 1; n <= booking.numberOfTickets; n++) valid.add(`general-General-${n}`);
      }
    }
    const stale = created.filter(t => !valid.has(`${t.section}-${t.seatRow}-${t.seatNumber}`));
    if (stale.length > 0) {
      await this.ticketModel
        .deleteMany({ _id: { $in: stale.map(t => t._id) }, isScanned: { $ne: true } } as any)
        .exec();
    }
    return new Set(stale.map(t => String(t._id)));
  }

  /**
   * Get all tickets for a specific booking (for user to download).
   * Auto-generates tickets if the booking is confirmed but tickets don't exist yet.
   */
  private isAdmin(user: any): boolean {
    return user?.role === UserRole.ADMIN;
  }

  /** Organizer rights over an event require both ownership and the Organizer role at request time. */
  private isManagingOrganizer(event: EventDocument, user: any): boolean {
    return user?.role === UserRole.ORGANIZER
      && event.organizerId.toString() === user._id?.toString();
  }

  private async assertBookingAccess(bookingId: string, user?: any): Promise<BookingDocument> {
    const booking = await this.bookingModel.findById(bookingId).exec();
    if (!booking) throw new NotFoundException('Booking not found');
    if (!user || this.isAdmin(user) || booking.StandardId.toString() === user._id?.toString()) {
      return booking;
    }
    const event = await this.eventModel.findById(booking.eventId).exec();
    if (!event || !this.isManagingOrganizer(event, user)) {
      throw new ForbiddenException('You are not authorised to access these tickets');
    }
    return booking;
  }

  private async assertEventAccess(eventId: any, user?: any): Promise<EventDocument> {
    const event = await this.eventModel.findById(eventId).exec();
    if (!event) throw new NotFoundException('Event not found');
    if (!user || this.isAdmin(user) || user.role === UserRole.SCANNER || this.isManagingOrganizer(event, user)) {
      return event;
    }
    throw new ForbiddenException('You are not authorised to access this event tickets');
  }

  async getTicketsByBooking(bookingId: string, user?: any): Promise<TicketDocument[]> {
    const booking = await this.assertBookingAccess(bookingId, user);
    let tickets = await this.ticketModel
      .find({ bookingId: new Types.ObjectId(bookingId) })
      .populate('eventId', 'title date location')
      .populate('userId', 'name email phone')
      .exec();

    if (booking.status === 'confirmed') {
      const ticketSeats = booking.hasTheaterSeating
        ? (booking.selectedSeats || []).map((s: any) => ({
          row: s.row,
          seatNumber: s.seatNumber,
          section: s.section || 'main',
          seatType: s.seatType || 'standard',
          price: s.price || 0,
          attendeeFirstName: s.attendeeFirstName || '',
          attendeeLastName: s.attendeeLastName || '',
          attendeePhone: s.attendeePhone || '',
          seatLabel: s.seatLabel || '',
        }))
        : Array.from({ length: booking.numberOfTickets }, (_, index) => ({
          row: 'General', seatNumber: index + 1, section: 'general',
          seatType: 'standard', price: booking.totalPrice / booking.numberOfTickets,
          attendeeFirstName: '', attendeeLastName: '', attendeePhone: '', seatLabel: `General admission ${index + 1}`,
        }));

      // This is idempotent per seat. It repairs missing QR tickets without changing existing QR data.
      await this.generateTicketsForBooking(bookingId, booking.eventId.toString(), booking.StandardId.toString(), ticketSeats);
      tickets = await this.ticketModel
        .find({ bookingId: new Types.ObjectId(bookingId) })
        .populate('eventId', 'title date location')
        .populate('userId', 'name email phone')
        .exec();
    }

    return tickets;
  }

  /**
   * Get all tickets for an event (for organizer).
   */
  async getTicketsByEvent(eventId: string, user?: any): Promise<TicketDocument[]> {
    await this.assertEventAccess(eventId, user);
    return this.ticketModel
      .find({ eventId: new Types.ObjectId(eventId) })
      .populate('userId', 'name email phone')
      .populate('bookingId', 'status totalPrice')
      .exec();
  }

  /**
   * Scan a QR code - returns ticket details and marks as scanned.
   * If already scanned, returns info but flags it as not free.
   */
  async scanTicket(
    qrData: string,
    scannedByUserId: string,
    expectedEventId?: string,
    expectedSection?: 'main' | 'balcony',
    requestingUser?: any,
    requestId?: string,
  ): Promise<{
    ticket: any;
    userEmail?: string;
    userPhone?: string;
    userName: string;
    seatRow: string;
    seatNumber: number;
    section: string;
    seatType: string;
    seatLabel: string;
    attendeeFirstName: string;
    attendeeLastName: string;
    attendeePhone: string;
    isFree: boolean;
    message: string;
    eventId: string;
    eventTitle: string;
    eventDate: string;
    eventLocation: string;
    startTime: string;
    endTime: string;
  }> {
    if (expectedSection !== 'main' && expectedSection !== 'balcony') {
      throw new BadRequestException('Choose Main Floor or Balcony before scanning.');
    }
    const ticket = await this.ticketModel
      .findOne({
        qrData: qrData.startsWith('TICKET-v2-') ? hashQr(qrData) :
          /^TICKET-[a-f\d]{24}-[a-z\d_-]+$/i.test(qrData) ? qrData : null,
      })
      .select('+scanRequestId')
      .populate('userId', 'name email phone')
      .populate('eventId', 'title date location startTime endTime')
      .populate('bookingId', 'status')
      .exec();

    if (!ticket) {
      throw new NotFoundException('Invalid QR code - no ticket found');
    }

    const eventData = ticket.eventId as any;
    await this.assertEventAccess(eventData?._id ?? ticket.eventId, requestingUser);

    // Check that the ticket belongs to the expected event
    if (expectedEventId) {
      const ticketEventId = eventData?._id?.toString() || ticket.eventId?.toString();
      if (ticketEventId !== expectedEventId) {
        const eventTitle = eventData?.title || 'another event';
        throw new BadRequestException(
          `This ticket belongs to "${eventTitle}", not this event.`,
        );
      }
    }

    // General-admission tickets use the main entrance; a section mismatch must not consume a QR.
    const ticketSection = ticket.section === 'general' ? 'main' : ticket.section;
    if (ticketSection !== expectedSection) {
      throw new BadRequestException(`This ticket is for ${ticketSection === 'balcony' ? 'Balcony' : 'Main Floor'}, not ${expectedSection === 'balcony' ? 'Balcony' : 'Main Floor'}. It was not scanned.`);
    }

    // Check if event is expired
    if (eventData && eventData.date) {
      const eventDate = new Date(eventData.date);
      const expirationDate = new Date(eventDate.getTime() + 24 * 60 * 60 * 1000); // 1 day after event date
      const now = new Date();
      if (now >= expirationDate) {
        throw new BadRequestException('This event has already expired. Tickets cannot be scanned anymore.');
      }
      if (now.getTime() < eventDate.getTime() - SCAN_OPENS_BEFORE_MS) {
        throw new BadRequestException('This event has not started yet. Tickets can be scanned from 24 hours before the event date.');
      }
    }

    // Check if booking is confirmed
    const booking = ticket.bookingId as any;
    if (!booking || booking.status !== 'confirmed') {
      throw new BadRequestException(
        `This ticket belongs to a ${booking?.status || 'missing'} booking`,
      );
    }

    const user = ticket.userId as any;
    // Door staff see who the ticket belongs to, without the buyer's contact details.
    const isScannerRole = requestingUser?.role === UserRole.SCANNER;
    const ticketData: any = typeof (ticket as any).toObject === 'function'
      ? (ticket as any).toObject()
      : { ...ticket };
    delete ticketData.scanRequestId;
    if (isScannerRole && ticketData.userId && typeof ticketData.userId === 'object') {
      ticketData.userId = { _id: ticketData.userId._id, name: ticketData.userId.name };
    }

    const baseResponse = {
      ticket: ticketData,
      ...(isScannerRole ? {} : { userEmail: user?.email || '', userPhone: user?.phone || '' }),
      userName: user?.name || '',
      seatRow: ticket.seatRow,
      seatNumber: ticket.seatNumber,
      section: ticket.section,
      seatType: ticket.seatType,
      seatLabel: ticket.seatLabel || '',
      attendeeFirstName: ticket.attendeeFirstName,
      attendeeLastName: ticket.attendeeLastName,
      attendeePhone: ticket.attendeePhone,
      eventId: eventData?._id?.toString() || '',
      eventTitle: eventData?.title || '',
      eventDate: eventData?.date || '',
      eventLocation: eventData?.location || '',
      startTime: eventData?.startTime || '',
      endTime: eventData?.endTime || '',
    };

    const firstScanResponse = {
      ...baseResponse,
      isFree: true,
      message: '✅ Valid ticket! This is the first scan. Seat is free to enter.',
    };
    const isRetryOf = (claimed: { scanRequestId?: string; scannedBy?: unknown } | null) =>
      Boolean(requestId)
      && claimed?.scanRequestId === requestId
      && String(claimed?.scannedBy) === String(scannedByUserId);

    if (ticket.isScanned) {
      if (isRetryOf(ticket)) return firstScanResponse;
      // Already scanned - not free
      return {
        ...baseResponse,
        isFree: false,
        message: `⚠️ This ticket was already scanned on ${ticket.scannedAt?.toLocaleString('en-US', { timeZone: 'Africa/Cairo' })}. This seat is NOT free.`,
      };
    }

    // First scan - mark as scanned
    const scannedAt = new Date();
    const claimedTicket = await this.ticketModel.findOneAndUpdate(
      { _id: ticket._id, isScanned: false },
      { $set: {
        isScanned: true,
        scannedAt,
        scannedBy: new Types.ObjectId(scannedByUserId),
        ...(requestId ? { scanRequestId: requestId } : {}),
      } },
      { returnDocument: 'after' },
    ).exec();
    if (!claimedTicket) {
      if (requestId) {
        const winner = await this.ticketModel
          .findById(ticket._id)
          .select('+scanRequestId')
          .exec();
        if (isRetryOf(winner)) return firstScanResponse;
      }
      return {
        ...baseResponse,
        isFree: false,
        message: 'This ticket was already scanned. This seat is NOT free.',
      };
    }

    // Remove this seat from any pending cancellation request on the booking.
    // A general-admission request has no seat list and is closed by the first scan.
    try {
      const seat = { row: ticket.seatRow, seatNumber: ticket.seatNumber, section: ticket.section };
      await this.bookingModel.updateOne(
        {
          _id: booking._id,
          'cancellationRequest.status': 'pending',
          'cancellationRequest.seatsToCancel': { $elemMatch: seat },
        } as any,
        {
          $pull: { 'cancellationRequest.seatsToCancel': seat },
          $set: { 'cancellationRequest.cancelAll': false },
        } as any,
      ).exec();
      await this.bookingModel.updateOne(
        {
          _id: booking._id,
          'cancellationRequest.status': 'pending',
          'cancellationRequest.seatsToCancel': { $size: 0 },
        } as any,
        {
          $set: {
            cancellationRequest: {
              status: 'none',
              requestedAt: null,
              reason: '',
              seatsToCancel: [],
              cancelAll: false,
            },
          },
        } as any,
      ).exec();
    } catch (err) {
      this.logger.error(`Error updating cancellation request after scan:`, err);
    }

    return firstScanResponse;
  }

  /**
   * Get all scanned tickets for a booking (used to exclude from cancellation).
   */
  async getScannedSeatsForBooking(bookingId: string): Promise<TicketDocument[]> {
    return this.ticketModel
      .find({
        bookingId: new Types.ObjectId(bookingId),
        isScanned: true,
      })
      .exec();
  }

  /**
   * Delete all tickets for a booking (used when cancellation is approved).
   */
  async deleteTicketsForBooking(bookingId: string): Promise<number> {
    const result = await this.ticketModel
      .deleteMany({ bookingId: new Types.ObjectId(bookingId) })
      .exec();
    this.logger.log(`Deleted ${result.deletedCount} tickets for booking ${bookingId}`);
    return result.deletedCount;
  }

  /**
   * Delete the unused tickets of a booking whose cancellation was approved.
   */
  async deleteUnscannedTicketsForBooking(bookingId: string): Promise<number> {
    const result = await this.ticketModel
      .deleteMany({ bookingId: new Types.ObjectId(bookingId), isScanned: { $ne: true } })
      .exec();
    this.logger.log(`Deleted ${result.deletedCount} tickets for booking ${bookingId}`);
    return result.deletedCount;
  }

  /**
   * Delete the unused tickets for specific seats of a booking (partial cancellation).
   */
  async deleteTicketsForSeats(
    bookingId: string,
    seats: Array<{ row: string; seatNumber: number; section: string }>,
  ): Promise<number> {
    let deletedCount = 0;
    for (const seat of seats) {
      const result = await this.ticketModel
        .deleteMany({
          bookingId: new Types.ObjectId(bookingId),
          seatRow: seat.row,
          seatNumber: seat.seatNumber,
          section: seat.section,
          isScanned: { $ne: true },
        })
        .exec();
      deletedCount += result.deletedCount;
    }
    this.logger.log(`Deleted ${deletedCount} tickets for partial cancellation of booking ${bookingId}`);
    return deletedCount;
  }

  /**
   * Get a single ticket by ID.
   */
  async getTicketById(ticketId: string, user?: any): Promise<TicketDocument> {
    const ticket = await this.ticketModel
      .findById(ticketId)
      .populate('eventId', 'title date location')
      .populate('userId', 'name email phone')
      .exec();

    if (!ticket) {
      throw new NotFoundException('Ticket not found');
    }

    await this.assertBookingAccess(ticket.bookingId.toString(), user);

    return ticket;
  }

  /**
   * Get all tickets scanned by a specific user (Scanner).
   */
  async getTicketsScannedBy(scannerId: string): Promise<TicketDocument[]> {
    return this.ticketModel
      .find({ scannedBy: new Types.ObjectId(scannerId) })
      .populate('eventId', 'title date location')
      .populate('userId', 'name email phone')
      .sort({ scannedAt: -1 })
      .exec();
  }

  /**
   * Get scan statistics for an event.
   */
  async getEventScanStats(eventId: string, user?: any) {
    await this.assertEventAccess(eventId, user);
    const total = await this.ticketModel
      .countDocuments({ eventId: new Types.ObjectId(eventId) })
      .exec();
    const scanned = await this.ticketModel
      .countDocuments({
        eventId: new Types.ObjectId(eventId),
        isScanned: true,
      })
      .exec();

    return {
      total,
      scanned,
      remaining: total - scanned,
      percentage: total > 0 ? Math.round((scanned / total) * 100) : 0,
    };
  }
}
