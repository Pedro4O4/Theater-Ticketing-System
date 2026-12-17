import {
    Injectable,
    NotFoundException,
    BadRequestException,
    ConflictException,
    ForbiddenException,
    OnModuleInit,
    OnModuleDestroy,
    Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Booking, BookingDocument } from './schemas/booking.schema';
import { SeatHold, SeatHoldDocument } from './schemas/seat-hold.schema';
import { Event, EventDocument } from '../events/schemas/event.schema';
import { Theater, TheaterDocument } from '../theaters/schemas/theater.schema';
import { TicketsService } from '../tickets/tickets.service';
import { User, UserDocument, UserRole } from '../users/schemas/user.schema';
import { assertImageData } from '../config/image-data';

const DEFAULT_PAYMENT_DEADLINE_MINUTES = 30;
const DEFAULT_SEAT_HOLD_DEADLINE_MINUTES = 3;
const EVENT_TIME_ZONE = 'Africa/Cairo';
// A receipt is still accepted this long after the payment deadline, and cleanup waits as long.
const PAYMENT_GRACE_MS = 10 * 60 * 1000;
// Seats one user can have held or awaiting approval for a single event.
const MAX_UNAPPROVED_SEATS = 10;
// How long a seat-selection update waits for the same user's previous request to finish.
const HOLD_LOCK_WAIT_MS = 4000;

type SeatRef = { row: string; seatNumber: number; section: 'main' | 'balcony' };
type DescribedSeat = SeatRef & { seatType: string; price: number; seatLabel: string };
type HoldResult = {
    holdId: string;
    expiresAt: Date;
    remainingMs: number;
    seats: DescribedSeat[];
};

const emptyCancellationRequest = () => ({
    status: 'none',
    requestedAt: null,
    reason: '',
    seatsToCancel: [],
    cancelAll: false,
});

const seatKeyOf = (seat: any) => `${seat.section || 'main'}-${seat.row}-${seat.seatNumber}`;

function getSeatSide(layout: any, section: string, seatNumber: number): 'Left Side' | 'Right Side' {
    const floor = section === 'balcony' ? layout?.balcony : layout?.mainFloor;
    const seatsPerRow = floor?.seatsPerRow || 0;
    if (!seatsPerRow) return 'Left Side';

    // Lower seat numbers are on the left with the stage at the top, mirrored with it at the bottom.
    const isLogicalLeft = seatNumber <= (seatsPerRow + 1) / 2;
    if ((layout?.stage?.position || 'top') === 'top') {
        return isLogicalLeft ? 'Left Side' : 'Right Side';
    }
    return isLogicalLeft ? 'Right Side' : 'Left Side';
}

function formatSeatLabel(layout: any, section: string, row: string, seatNumber: number): string {
    return `${row} (${getSeatSide(layout, section, seatNumber)}) ${seatNumber}`;
}

function zonedDateTimeToTimestamp(
    year: number,
    month: number,
    day: number,
    hour: number,
    minute: number,
    second: number,
): number {
    const requestedWallTime = Date.UTC(year, month - 1, day, hour, minute, second);
    let candidate = requestedWallTime;
    const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: EVENT_TIME_ZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
    });

    // Two passes account for daylight-saving transitions at the target date.
    for (let pass = 0; pass < 2; pass += 1) {
        const parts = Object.fromEntries(
            formatter.formatToParts(new Date(candidate)).map(({ type, value }) => [type, value]),
        );
        const renderedWallTime = Date.UTC(
            Number(parts.year),
            Number(parts.month) - 1,
            Number(parts.day),
            Number(parts.hour),
            Number(parts.minute),
            Number(parts.second),
        );
        candidate += requestedWallTime - renderedWallTime;
    }
    return candidate;
}

/**
 * A deadline picked from a date input is stored as UTC midnight of that date
 * and lasts until the end of that day in the event time zone. Values that
 * carry an explicit time are used as they are.
 */
function effectiveCancellationDeadline(value: Date): Date {
    const date = new Date(value);
    const isDateOnly = date.getUTCHours() === 0 && date.getUTCMinutes() === 0
        && date.getUTCSeconds() === 0 && date.getUTCMilliseconds() === 0;
    if (!Number.isFinite(date.getTime()) || !isDateOnly) return date;
    return new Date(zonedDateTimeToTimestamp(
        date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), 23, 59, 59,
    ) + 999);
}

@Injectable()
export class BookingsService implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(BookingsService.name);
    private cleanupTimer?: NodeJS.Timeout;
    private cleanupRunning = false;

    constructor(
        @InjectModel(Booking.name) private bookingModel: Model<BookingDocument>,
        @InjectModel(SeatHold.name) private seatHoldModel: Model<SeatHoldDocument>,
        @InjectModel(Event.name) private eventModel: Model<EventDocument>,
        @InjectModel(Theater.name) private theaterModel: Model<TheaterDocument>,
        @InjectModel(User.name) private userModel: Model<UserDocument>,
        private readonly ticketsService: TicketsService,
    ) { }

    onModuleInit() {
        // Check for expired pending bookings every 60 seconds
        this.cleanupTimer = setInterval(() => void this.cleanupExpiredBookings(), 60 * 1000);
        this.cleanupTimer.unref();
        // Also run immediately on startup
        void this.cleanupExpiredBookings();
    }

    onModuleDestroy() {
        if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    }

    private async cleanupExpiredBookings() {
        if (this.cleanupRunning) return;
        this.cleanupRunning = true;
        try {
            // 1. Cleanup expired seat holds
            const expiredHolds = await this.seatHoldModel.find({
                expiresAt: { $lte: new Date() },
            }).exec();

            for (const hold of expiredHolds) {
                const claimedHold = await this.seatHoldModel.findOneAndDelete({
                    _id: hold._id,
                    expiresAt: { $lte: new Date() },
                }).exec();
                if (!claimedHold) continue;
                await this.removeSeatClaims(hold.eventId, [hold._id], []);
                this.logger.log(`Expired seat hold ${hold._id} cleaned up (${hold.seats.length} seats released)`);
            }

            // 2. Cleanup pending bookings whose payment deadline and grace period have both passed
            const expiredBookings = await this.bookingModel.find({
                status: 'pending',
                pendingExpiresAt: { $lte: new Date(Date.now() - PAYMENT_GRACE_MS) },
                isReceiptUploaded: { $ne: true }, // Don't delete if receipt is uploaded
            } as any).exec();

            for (const booking of expiredBookings) {
                const claimedBooking = await this.bookingModel.findOneAndDelete({
                    _id: booking._id,
                    status: 'pending',
                    pendingExpiresAt: { $lte: new Date(Date.now() - PAYMENT_GRACE_MS) },
                    isReceiptUploaded: { $ne: true },
                } as any).exec();
                if (!claimedBooking) continue;
                // Release seats from the event
                if (claimedBooking.hasTheaterSeating && claimedBooking.selectedSeats?.length > 0) {
                    await this.removeSeatClaims(claimedBooking.eventId, [], [claimedBooking._id]);
                } else {
                    await this.eventModel.findByIdAndUpdate(claimedBooking.eventId, {
                        $inc: { remainingTickets: claimedBooking.numberOfTickets },
                    });
                }
                this.logger.log(`Expired pending booking ${booking._id} cleaned up`);
            }

            // 3. Deep Sync / Ghost Removal: Cleanup any seats in Event.bookedSeats that point to non-existent bookings or expired holds
            const eventsWithSeats = await this.eventModel.find({ "bookedSeats.0": { $exists: true } }).exec();
            for (const event of eventsWithSeats) {
                const bookingIds = [...new Set(event.bookedSeats.filter(s => s.bookingId).map(s => s.bookingId.toString()))];
                const holdIds = [...new Set(event.bookedSeats.filter(s => s.holdId).map(s => s.holdId.toString()))];

                const [validBookings, validHolds] = await Promise.all([
                    this.bookingModel.find({ _id: { $in: bookingIds } }).select('_id').lean().exec(),
                    this.seatHoldModel.find({ _id: { $in: holdIds }, expiresAt: { $gt: new Date() } }).select('_id').lean().exec()
                ]);

                const validBookingSet = new Set(validBookings.map(b => b._id.toString()));
                const validHoldSet = new Set(validHolds.map(h => h._id.toString()));

                const orphanedBookingIds = bookingIds.filter(id => !validBookingSet.has(id));
                const orphanedHoldIds = holdIds.filter(id => !validHoldSet.has(id));

                if (orphanedBookingIds.length > 0 || orphanedHoldIds.length > 0) {
                    await this.removeSeatClaims(
                        event._id,
                        orphanedHoldIds,
                        orphanedBookingIds,
                    );
                }
            }

            // Repair an active booking/hold that lost its matching event.bookedSeats entry.
            // A conflicting existing owner is deliberately not overwritten; the audit must resolve it.
            await this.repairOrphanedSeatClaims();
        } catch {
            this.logger.error('Error cleaning up expired bookings/holds');
        } finally {
            this.cleanupRunning = false;
        }
    }

    private async removeSeatClaims(eventId: unknown, holdIds: unknown[], bookingIds: unknown[]) {
        // Recompute from the filtered seats in the same write so retries cannot increment twice.
        const holdOwners = holdIds.map(id => new Types.ObjectId(String(id)));
        const bookingOwners = bookingIds.map(id => new Types.ObjectId(String(id)));
        await this.eventModel.updateOne({ _id: String(eventId), hasTheaterSeating: true }, [
            { $set: { bookedSeats: { $filter: {
                input: { $ifNull: ['$bookedSeats', []] },
                as: 'seat',
                cond: { $not: [{ $or: [
                    { $in: ['$$seat.holdId', holdOwners] },
                    { $in: ['$$seat.bookingId', bookingOwners] },
                ] }] },
            } } } },
            { $set: {
                remainingTickets: { $max: [0, { $subtract: ['$totalTickets', { $size: '$bookedSeats' }] }] },
            } },
        ], { updatePipeline: true }).exec();
    }

    /** Releases the ledger entries of specific seats owned by one booking. */
    private async releaseBookingSeats(eventId: unknown, bookingId: unknown, seats: any[]) {
        if (seats.length === 0) return;
        const owner = new Types.ObjectId(String(bookingId));
        const seatMatches = seats.map(seat => ({ $and: [
            { $eq: ['$$seat.row', { $literal: String(seat.row) }] },
            { $eq: ['$$seat.seatNumber', Number(seat.seatNumber)] },
            { $eq: [{ $ifNull: ['$$seat.section', 'main'] }, { $literal: seat.section || 'main' }] },
        ] }));
        await this.eventModel.updateOne({ _id: String(eventId), hasTheaterSeating: true }, [
            { $set: { bookedSeats: { $filter: {
                input: { $ifNull: ['$bookedSeats', []] },
                as: 'seat',
                cond: { $not: [{ $and: [
                    { $eq: ['$$seat.bookingId', owner] },
                    { $or: seatMatches },
                ] }] },
            } } } },
            { $set: {
                remainingTickets: { $max: [0, { $subtract: ['$totalTickets', { $size: '$bookedSeats' }] }] },
            } },
        ], { updatePipeline: true }).exec();
    }

    /**
     * Atomically replaces the ledger entries owned by a hold with entries for `seats`,
     * owned by `owner`. Nothing is written if any of the seats belongs to someone else.
     */
    private async replaceHoldClaims(
        eventId: unknown,
        holdId: unknown,
        seats: { row: string; seatNumber: number; section: string; seatLabel?: string }[],
        owner: { holdId: unknown } | { bookingId: unknown },
        extraFilter: Record<string, unknown> = {},
    ): Promise<boolean> {
        const holdObjectId = new Types.ObjectId(String(holdId));
        const ownerFields = 'bookingId' in owner
            ? { bookingId: new Types.ObjectId(String(owner.bookingId)) }
            : { holdId: new Types.ObjectId(String(owner.holdId)) };
        const entries = seats.map(seat => ({
            _id: new Types.ObjectId(),
            row: seat.row,
            seatNumber: seat.seatNumber,
            section: seat.section,
            seatLabel: seat.seatLabel || '',
            ...ownerFields,
        }));
        const result = await this.eventModel.updateOne(
            {
                _id: String(eventId),
                ...extraFilter,
                $nor: seats.map(seat => ({
                    bookedSeats: { $elemMatch: {
                        row: seat.row,
                        seatNumber: seat.seatNumber,
                        section: seat.section,
                        holdId: { $ne: holdObjectId },
                    } },
                })),
            } as any,
            [
                { $set: { bookedSeats: { $concatArrays: [
                    { $filter: {
                        input: { $ifNull: ['$bookedSeats', []] },
                        as: 'seat',
                        cond: { $ne: ['$$seat.holdId', holdObjectId] },
                    } },
                    { $literal: entries },
                ] } } },
                { $set: {
                    remainingTickets: { $max: [0, { $subtract: ['$totalTickets', { $size: '$bookedSeats' }] }] },
                } },
            ],
            { updatePipeline: true },
        ).exec();
        return result.matchedCount === 1;
    }

    private async repairOrphanedSeatClaims(): Promise<void> {
        const now = new Date();
        const [bookingEventIds, holdEventIds] = await Promise.all([
            this.bookingModel.distinct('eventId', {
                status: { $in: ['pending', 'confirmed'] },
                hasTheaterSeating: true,
            } as any).exec(),
            this.seatHoldModel.distinct('eventId', { expiresAt: { $gt: now } } as any).exec(),
        ]);
        const eventIds = [...new Set([...bookingEventIds, ...holdEventIds].map(id => id.toString()))];

        for (const eventId of eventIds) {
            const eventObjectId = new Types.ObjectId(eventId);
            const [event, bookings, holds] = await Promise.all([
                this.eventModel.findById(eventObjectId).select('_id bookedSeats').lean().exec(),
                this.bookingModel.find({
                    eventId: eventObjectId,
                    status: { $in: ['pending', 'confirmed'] },
                    hasTheaterSeating: true,
                } as any).select('_id selectedSeats').lean().exec(),
                this.seatHoldModel.find({ eventId: eventObjectId, expiresAt: { $gt: now } } as any).select('_id seats').lean().exec(),
            ]);
            if (!event) continue;

            const occupied = new Map<string, any[]>();
            for (const entry of event.bookedSeats || []) {
                const key = `${entry.section || 'main'}-${entry.row}-${entry.seatNumber}`;
                const entries = occupied.get(key) || [];
                entries.push(entry);
                occupied.set(key, entries);
            }

            const repair = async (seat: any, owner: { bookingId?: any; holdId?: any }) => {
                const section = seat.section || 'main';
                const row = String(seat.row);
                const seatNumber = Number(seat.seatNumber);
                const key = `${section}-${row}-${seatNumber}`;
                const currentEntries = occupied.get(key) || [];
                const ownerId = owner.bookingId || owner.holdId;
                const ownerField = owner.bookingId ? 'bookingId' : 'holdId';
                const alreadyLinked = currentEntries.some(entry =>
                    entry[ownerField] && entry[ownerField].toString() === ownerId.toString(),
                );
                if (alreadyLinked) return;
                if (currentEntries.length > 0) {
                    this.logger.error(`Seat reconciliation conflict for ${eventId}/${key}; leaving existing owner unchanged`);
                    return;
                }

                // The owner was read earlier in this run; confirm it still claims the seat.
                const stillClaimed = owner.bookingId
                    ? await this.bookingModel.exists({
                        _id: owner.bookingId,
                        status: { $in: ['pending', 'confirmed'] },
                        selectedSeats: { $elemMatch: { row, seatNumber } },
                    } as any)
                    : await this.seatHoldModel.exists({
                        _id: owner.holdId,
                        expiresAt: { $gt: new Date() },
                        seats: { $elemMatch: { row, seatNumber } },
                    } as any);
                if (!stillClaimed) return;

                const entry = {
                    row,
                    seatNumber,
                    section,
                    seatLabel: seat.seatLabel || '',
                    ...owner,
                };
                const result = await this.eventModel.updateOne(
                    {
                        _id: eventObjectId,
                        bookedSeats: {
                            $not: { $elemMatch: { row, seatNumber, section } },
                        },
                    },
                    {
                        $push: { bookedSeats: entry },
                        $inc: { remainingTickets: -1 },
                    },
                ).exec();
                if (result.modifiedCount === 1) {
                    occupied.set(key, [entry]);
                    this.logger.warn(`Repaired orphaned ${ownerField} seat claim for ${eventId}/${key}`);
                }
            };

            for (const booking of bookings) {
                for (const seat of (booking.selectedSeats || [])) {
                    await repair(seat, { bookingId: booking._id });
                }
            }
            for (const hold of holds) {
                for (const seat of (hold.seats || [])) {
                    await repair(seat, { holdId: hold._id });
                }
            }
        }
    }

    // ─── Seat Hold Methods ────────────────────────────────────────────

    /**
     * Hold seats temporarily while user fills attendee info.
     * Uses atomic findOneAndUpdate to prevent race conditions.
     */
    private assertBookableEvent(event: EventDocument): void {
        if (event.status !== 'approved') {
            throw new BadRequestException('Only approved events can be booked');
        }

        const date = new Date(event.date);
        if (!Number.isFinite(date.getTime())) {
            throw new BadRequestException('This event is no longer available for booking');
        }
        const parsedStartTime = /^(\d{1,2}):(\d{2})$/.exec(String(event.startTime || ''));
        const hour = parsedStartTime ? Number(parsedStartTime[1]) : 23;
        const minute = parsedStartTime ? Number(parsedStartTime[2]) : 59;
        const hasValidStartTime = Boolean(
            parsedStartTime && hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59,
        );
        const cutoff = zonedDateTimeToTimestamp(
            date.getUTCFullYear(),
            date.getUTCMonth() + 1,
            date.getUTCDate(),
            hasValidStartTime ? hour : 23,
            hasValidStartTime ? minute : 59,
            hasValidStartTime ? 0 : 59,
        );

        if (cutoff <= Date.now()) {
            throw new BadRequestException('This event is no longer available for booking');
        }
    }

    private getRowLabels(floor: any, section: 'main' | 'balcony'): string[] {
        if (Array.isArray(floor?.rowLabels) && floor.rowLabels.length > 0) {
            const labels: string[] = floor.rowLabels.map((row: unknown) => String(row));
            // Older layouts kept the names of rows that were later removed.
            return labels.slice(0, Number(floor.rows) || 0);
        }
        const prefix = section === 'balcony' ? 'BALC-' : '';
        return Array.from(
            { length: Number(floor?.rows) || 0 },
            (_, index) => `${prefix}${String.fromCharCode(65 + index)}`,
        );
    }

    /** Theater seat configuration with the event's per-seat overrides applied. */
    private getEffectiveSeatConfig(theater: any, event: any): any[] {
        const plain = (value: any) => typeof value?.toObject === 'function' ? value.toObject() : value;
        const merged: any[] = (theater?.seatConfig || []).map(plain);
        for (const raw of event?.seatConfig || []) {
            const eventSeat = plain(raw);
            const existingIdx = merged.findIndex(
                (ts: any) =>
                    String(ts.row).trim().toLowerCase() === String(eventSeat.row).trim().toLowerCase() &&
                    Number(ts.seatNumber) === Number(eventSeat.seatNumber) &&
                    (String(ts.section || 'main').toLowerCase()) === (String(eventSeat.section || 'main').toLowerCase()),
            );
            if (existingIdx < 0) {
                merged.push(eventSeat);
            } else {
                merged[existingIdx] = merged[existingIdx].isActive === false
                    ? { ...eventSeat, isActive: false }
                    : eventSeat;
            }
        }
        return merged;
    }

    private findSeatConfig(config: any[], section: string, row: string, seatNumber: number): any {
        return config.find(
            (s: any) =>
                String(s.row).trim().toLowerCase() === String(row).trim().toLowerCase() &&
                Number(s.seatNumber) === Number(seatNumber) &&
                (String(s.section || 'main').toLowerCase()) === String(section).toLowerCase(),
        );
    }

    private isSeatConfigActive(seatConfig: any): boolean {
        return seatConfig?.isActive !== false
            && String(seatConfig?.seatType || '').toLowerCase() !== 'disabled';
    }

    /** Server-side type, price and label of a seat. */
    private describeSeat(event: any, theater: any, config: any[], seat: any): DescribedSeat {
        const section = seat.section === 'balcony' ? 'balcony' : 'main';
        const row = String(seat.row);
        const seatNumber = Number(seat.seatNumber);
        const seatConfig = this.findSeatConfig(config, section, row, seatNumber);
        const seatType = (seatConfig?.seatType || 'standard').toLowerCase();
        const pricing = (event.seatPricing || []).find(
            (p: any) => String(p.seatType).toLowerCase() === seatType,
        );
        return {
            row,
            seatNumber,
            section,
            seatType,
            price: pricing ? pricing.price : (event.ticketPrice || 0),
            seatLabel: formatSeatLabel(theater?.layout, section, row, seatNumber),
        };
    }

    private validateTheaterSeats(theater: TheaterDocument, event: EventDocument, seats: any[], requireAttendees = false): any[] {
        if (!Array.isArray(seats) || seats.length === 0 || seats.length > MAX_UNAPPROVED_SEATS) {
            throw new BadRequestException(`Select between 1 and ${MAX_UNAPPROVED_SEATS} seats`);
        }

        const config = this.getEffectiveSeatConfig(theater, event);
        const keys = new Set<string>();
        return seats.map((seat) => {
            const section = seat.section === 'balcony' ? 'balcony' : 'main';
            const floor = section === 'balcony' ? theater.layout.balcony : theater.layout.mainFloor;
            const row = String(seat.row || '').trim();
            const seatNumber = Number(seat.seatNumber);
            const key = `${section}-${row}-${seatNumber}`;
            if (!row || !Number.isInteger(seatNumber) || seatNumber < 1 || seatNumber > Number(floor?.seatsPerRow || 0)) {
                throw new BadRequestException(`Invalid seat ${key}`);
            }
            if (section === 'balcony' && !theater.layout.hasBalcony) {
                throw new BadRequestException(`Invalid seat ${key}`);
            }
            if (!this.getRowLabels(floor, section).includes(row) || keys.has(key)) {
                throw new BadRequestException(`Invalid or duplicate seat ${key}`);
            }
            keys.add(key);
            if ((theater.layout.removedSeats || []).includes(key)
                || (theater.layout.disabledSeats || []).includes(key)
                || !this.isSeatConfigActive(this.findSeatConfig(config, section, row, seatNumber))) {
                throw new BadRequestException(`Seat ${key} is unavailable`);
            }
            if (requireAttendees && (!String(seat.attendeeFirstName || '').trim() || !String(seat.attendeeLastName || '').trim() || !/^01\d{9}$/.test(String(seat.attendeePhone || '')))) {
                throw new BadRequestException(`Attendee information is required for ${key}`);
            }
            return { ...seat, row, seatNumber, section };
        });
    }

    /**
     * Limits how many seats a user can have tied up for one event before approval:
     * pending bookings (with or without a receipt) plus the seats being requested.
     */
    private async assertUnapprovedSeatLimit(eventId: string, userId: string, requestedSeats: number): Promise<void> {
        const pendingBookings = await this.bookingModel
            .find({ StandardId: userId, eventId, status: 'pending' } as any)
            .select('numberOfTickets')
            .lean()
            .exec();
        const pendingSeats = pendingBookings.reduce((sum: number, b: any) => sum + (b.numberOfTickets || 0), 0);
        if (pendingSeats + requestedSeats > MAX_UNAPPROVED_SEATS) {
            throw new BadRequestException(
                `You can have up to ${MAX_UNAPPROVED_SEATS} seats held or awaiting approval for this event. ` +
                `You already have ${pendingSeats} awaiting approval and are requesting ${requestedSeats}.`,
            );
        }
    }

    /**
     * Sets the seats the user is holding for an event. Called on every change of the
     * seat selection: an unexpired hold keeps its original expiry and only its seats change.
     */
    async holdSeats(
        eventId: string,
        seats: { row: string; seatNumber: number; section: string }[],
        userId: string,
    ): Promise<HoldResult> {
        return this.withUserBookingLock(userId, async () => {
            await this.assertNoUnpaidBooking(userId, eventId);
            return this.holdSeatsUnlocked(eventId, seats, userId);
        }, HOLD_LOCK_WAIT_MS);
    }

    private holdResponse(hold: { _id: unknown; expiresAt: Date }, seats: DescribedSeat[]): HoldResult {
        return {
            holdId: String(hold._id),
            expiresAt: hold.expiresAt,
            remainingMs: Math.max(0, new Date(hold.expiresAt).getTime() - Date.now()),
            seats,
        };
    }

    private async seatConflictError(
        eventId: string,
        seats: DescribedSeat[],
        ownHoldId?: unknown,
    ): Promise<ConflictException> {
        const currentEvent = await this.eventModel.findById(eventId).select('bookedSeats').lean().exec();
        const taken = new Set(
            (currentEvent?.bookedSeats || [])
                .filter((s: any) => !ownHoldId || String(s.holdId) !== String(ownHoldId))
                .map(seatKeyOf),
        );
        const conflicting = seats.filter(s => taken.has(seatKeyOf(s))).map(s => s.seatLabel);
        return new ConflictException(
            `One or more seats are no longer available${conflicting.length ? `: ${conflicting.join(', ')}` : ''}. Please refresh the page to see current availability.`,
        );
    }

    private async holdSeatsUnlocked(
        eventId: string,
        seats: { row: string; seatNumber: number; section: string }[],
        userId: string,
    ): Promise<HoldResult> {
        const event = await this.eventModel.findById(eventId).exec();
        if (!event) {
            throw new NotFoundException('Event not found');
        }
        this.assertBookableEvent(event);

        if (!event.hasTheaterSeating) {
            throw new BadRequestException('This event does not have theater seating');
        }

        const theater = await this.theaterModel.findById(event.theater).exec();
        if (!theater) {
            throw new NotFoundException('Theater not found for this event');
        }
        const config = this.getEffectiveSeatConfig(theater, event);
        const described: DescribedSeat[] = this.validateTheaterSeats(theater, event, seats)
            .map((s: any) => this.describeSeat(event, theater, config, s));
        await this.assertUnapprovedSeatLimit(eventId, userId, described.length);

        const storedSeats = described.map(s => ({ row: s.row, seatNumber: s.seatNumber, section: s.section }));

        // One hold per user and event: the unexpired one is updated, any others are released.
        const existingHolds = await this.seatHoldModel
            .find({ eventId, userId } as any)
            .sort({ createdAt: -1 })
            .exec();
        const now = new Date();
        const activeHold = existingHolds.find(hold => hold.expiresAt > now);
        for (const hold of existingHolds) {
            if (hold !== activeHold) await this.releaseHold(hold._id.toString(), userId);
        }

        if (activeHold) {
            const holdId = activeHold._id;
            const replaced = await this.replaceHoldClaims(
                eventId, holdId, described, { holdId },
                { remainingTickets: { $gte: described.length - activeHold.seats.length } },
            );
            if (!replaced) {
                // Nothing was written, so the previous selection is still held.
                throw await this.seatConflictError(eventId, described, holdId);
            }
            const updatedHold = await this.seatHoldModel.findOneAndUpdate(
                { _id: holdId, userId, expiresAt: { $gt: new Date() } } as any,
                { $set: { seats: storedSeats } },
                { returnDocument: 'after' },
            ).exec();
            if (!updatedHold) {
                await this.seatHoldModel.deleteOne({ _id: holdId }).exec();
                await this.removeSeatClaims(eventId, [holdId], []);
                throw new BadRequestException('Seat hold has expired. Please select seats again.');
            }
            return this.holdResponse(updatedHold as any, described);
        }

        // No active hold: create one, which starts the timer.
        const seatHoldDeadlineMinutes = this.getSeatHoldDeadlineMinutes(event);
        const holdExpiresAt = new Date(Date.now() + seatHoldDeadlineMinutes * 60 * 1000);

        const seatHold = new this.seatHoldModel({
            userId,
            eventId,
            seats: storedSeats,
            expiresAt: holdExpiresAt,
        });
        const savedHold = await seatHold.save();

        // Atomic: push seats to event.bookedSeats ONLY if none of them exist yet
        const seatConditions = storedSeats.map(s => ({
            bookedSeats: {
                $elemMatch: {
                    row: s.row,
                    seatNumber: s.seatNumber,
                    section: s.section,
                },
            },
        }));

        const holdEntries = described.map(s => ({
            row: s.row,
            seatNumber: s.seatNumber,
            section: s.section,
            seatLabel: s.seatLabel,
            holdId: savedHold._id,
        }));

        const result = await this.eventModel.findOneAndUpdate(
            {
                _id: eventId,
                remainingTickets: { $gte: storedSeats.length },
                $nor: seatConditions,
            },
            {
                $push: { bookedSeats: { $each: holdEntries } },
                $inc: { remainingTickets: -storedSeats.length },
            },
            { returnDocument: 'after' },
        );

        if (!result) {
            // Atomic check failed: some seats are already taken
            await this.seatHoldModel.findByIdAndDelete(savedHold._id).exec();
            throw await this.seatConflictError(eventId, described);
        }

        return this.holdResponse(savedHold as any, described);
    }

    /**
     * Find an active seat hold for a specific user and event, in the same shape as holdSeats.
     */
    async findActiveHold(eventId: string, userId: string): Promise<(HoldResult & { _id: string }) | null> {
        if (!Types.ObjectId.isValid(eventId)) {
            throw new BadRequestException('Invalid event ID');
        }
        const hold = await this.seatHoldModel.findOne({
            eventId,
            userId,
            expiresAt: { $gt: new Date() },
        } as any).sort({ createdAt: -1 }).exec();
        if (!hold) return null;

        const event = await this.eventModel
            .findById(eventId)
            .select('theater seatConfig seatPricing ticketPrice')
            .exec();
        if (!event) return null;
        const theater = await this.theaterModel.findById(event.theater).exec();
        const config = this.getEffectiveSeatConfig(theater, event);
        const seats = hold.seats.map((s: any) => this.describeSeat(event, theater, config, s));
        return { _id: hold._id.toString(), ...this.holdResponse(hold as any, seats) };
    }

    /**
     * Release a specific seat hold.
     */
    async releaseHold(holdId: string, userId: string): Promise<void> {
        const hold = await this.seatHoldModel.findOneAndDelete({ _id: holdId, userId } as any).exec();
        if (!hold) {
            return; // Already released or expired — no-op
        }

        await this.removeSeatClaims(hold.eventId, [hold._id], []);

    }

    /**
     * Release every unconverted seat hold owned by a user.
     * Pending and confirmed bookings are intentionally left untouched.
     */
    async releaseAllUserHolds(userId: string): Promise<void> {
        const holds = await this.seatHoldModel.find({ userId } as any).select('_id').lean().exec();

        for (const hold of holds) {
            await this.releaseHold(hold._id.toString(), userId);
        }
    }

    async findUnpaidBookings(userId: string) {
        const bookings = await this.bookingModel.find({
            StandardId: userId,
            status: 'pending',
            isReceiptUploaded: { $ne: true },
            pendingExpiresAt: { $gt: new Date() },
        } as any).select('_id eventId status isReceiptUploaded pendingExpiresAt numberOfTickets').lean().exec();
        return bookings.map(booking => ({ ...booking, pendingRemainingMs: this.pendingRemainingMs(booking) }));
    }

    private async assertNoUnpaidBooking(userId: string, eventId: string): Promise<void> {
        const unpaidBooking = await this.bookingModel.exists({
            StandardId: userId,
            eventId,
            status: 'pending',
            isReceiptUploaded: { $ne: true },
            pendingExpiresAt: { $gt: new Date() },
        } as any);
        if (unpaidBooking) {
            throw new ConflictException('Finish payment and upload the receipt for your pending booking before booking more seats.');
        }
    }

    private async withUserBookingLock<T>(userId: string, action: () => Promise<T>, waitMs = 0): Promise<T> {
        const lockToken = new Types.ObjectId().toString();
        const waitUntil = Date.now() + waitMs;
        const acquire = () => {
            const now = new Date();
            return this.userModel.findOneAndUpdate(
                { _id: userId, $or: [
                    { bookingCreationLockUntil: { $exists: false } },
                    { bookingCreationLockUntil: { $lte: now } },
                ] },
                { $set: { bookingCreationLockUntil: new Date(now.getTime() + 5 * 60_000), bookingCreationLockToken: lockToken } },
            ).exec();
        };
        let lockedUser = await acquire();
        while (!lockedUser && Date.now() < waitUntil) {
            await new Promise(resolve => setTimeout(resolve, 100));
            lockedUser = await acquire();
        }
        if (!lockedUser) {
            throw new ConflictException('Another booking is being processed. Please try again in a moment.');
        }
        try {
            return await action();
        } finally {
            await this.userModel.updateOne(
                { _id: userId, bookingCreationLockToken: lockToken },
                { $unset: { bookingCreationLockUntil: 1, bookingCreationLockToken: 1 } },
            ).exec();
        }
    }

    async create(createDto: any, userId: string): Promise<BookingDocument> {
        return this.withUserBookingLock(userId, async () => {
            await this.assertNoUnpaidBooking(userId, createDto.eventId);
            return this.createUnlocked(createDto, userId);
        });
    }

    private async createUnlocked(createDto: any, userId: string): Promise<BookingDocument> {
        let { eventId, numberOfTickets, status, selectedSeats, holdId } = createDto;

        const event = await this.eventModel.findById(eventId).exec();
        if (!event) {
            throw new NotFoundException('Event not found');
        }
        this.assertBookableEvent(event);

        const requiresOrganizerApproval = (event as any).requiresOrganizerApproval !== false;
        const paymentDeadlineMinutes = this.getPaymentDeadlineMinutes(event);
        const initialStatus = requiresOrganizerApproval ? 'pending' : 'confirmed';
        let totalPrice = 0;
        const bookingData: any = {
            StandardId: userId,
            eventId,
            status: initialStatus,
            pendingExpiresAt: requiresOrganizerApproval
                ? new Date(Date.now() + paymentDeadlineMinutes * 60 * 1000)
                : null,
        };

        if (event.hasTheaterSeating) {
            if (!Array.isArray(selectedSeats) || selectedSeats.length === 0) {
                throw new BadRequestException('Selected seats are required for theater events');
            }
            // ── Validate hold if provided ───────────────────────────────
            let hold: SeatHoldDocument | null = null;
            if (holdId) {
                hold = await this.seatHoldModel.findById(holdId).exec();
                if (!hold) {
                    throw new BadRequestException('Seat hold expired or not found. Please select seats again.');
                }
                if (hold.userId.toString() !== userId.toString()) {
                    throw new ForbiddenException('This hold does not belong to you');
                }
                if (hold.eventId.toString() !== eventId.toString()) {
                    throw new BadRequestException('Hold does not match this event');
                }
                if (new Date() > hold.expiresAt) {
                    // Hold expired — clean it up
                    await this.releaseHold(hold._id.toString(), userId);
                    throw new BadRequestException('Seat hold has expired. Please select seats again.');
                }

                // Verify all selected seats match the hold
                const holdSeatKeys = new Set(
                    hold.seats.map((s: any) => `${s.section || 'main'}-${s.row}-${s.seatNumber}`),
                );
                for (const seat of selectedSeats) {
                    const key = `${seat.section || 'main'}-${seat.row}-${seat.seatNumber}`;
                    if (!holdSeatKeys.has(key)) {
                        throw new BadRequestException(
                            `Seat ${seat.row}${seat.seatNumber} is not in your hold. Please select seats again.`,
                        );
                    }
                }
                if (holdSeatKeys.size !== selectedSeats.length) {
                    throw new BadRequestException('All held seats must be included in the booking');
                }
            } else {
                // No hold — use atomic check to prevent race conditions
                const seatConditions = selectedSeats.map((seat: any) => ({
                    bookedSeats: {
                        $elemMatch: {
                            row: String(seat.row),
                            seatNumber: Number(seat.seatNumber),
                            section: seat.section || 'main',
                        },
                    },
                }));

                // Dry-run: check if any seats are taken (for detailed error)
                const unavailableSeats = [];
                for (const seat of selectedSeats) {
                    const isBooked = event.bookedSeats.some(
                        (bs: any) =>
                            bs.row === String(seat.row) &&
                            bs.seatNumber === Number(seat.seatNumber) &&
                            (bs.section || 'main') === (seat.section || 'main'),
                    );
                    if (isBooked) {
                        unavailableSeats.push(`${seat.row}${seat.seatNumber}`);
                    }
                }

                if (unavailableSeats.length > 0) {
                    throw new BadRequestException(
                        `Seats already booked: ${unavailableSeats.join(', ')}`,
                    );
                }
            }

            const theater = await this.theaterModel.findById(event.theater).exec();
            if (!theater) {
                throw new NotFoundException('Theater not found for this event');
            }
            selectedSeats = this.validateTheaterSeats(theater, event, selectedSeats, true);
            if (requiresOrganizerApproval) {
                const otherHolds = await this.seatHoldModel.find({
                    eventId,
                    userId,
                    expiresAt: { $gt: new Date() },
                    ...(hold ? { _id: { $ne: hold._id } } : {}),
                } as any).select('seats').lean().exec();
                const heldElsewhere = otherHolds.reduce((sum: number, h: any) => sum + h.seats.length, 0);
                await this.assertUnapprovedSeatLimit(eventId, userId, selectedSeats.length + heldElsewhere);
            }

            // Type, price and label are derived on the server; client-supplied values are ignored.
            const config = this.getEffectiveSeatConfig(theater, event);
            const seatsWithPrices = selectedSeats.map((seat: any) => ({
                ...this.describeSeat(event, theater, config, seat),
                attendeeFirstName: seat.attendeeFirstName || '',
                attendeeLastName: seat.attendeeLastName || '',
                attendeePhone: seat.attendeePhone || '',
            }));

            totalPrice = seatsWithPrices.reduce(
                (sum: number, seat: any) => sum + seat.price,
                0,
            );

            bookingData.hasTheaterSeating = true;
            bookingData.selectedSeats = seatsWithPrices;
            bookingData.numberOfTickets = selectedSeats.length;
            bookingData.totalPrice = totalPrice;

            const booking = new this.bookingModel(bookingData);
            const savedBooking = await booking.save();

            if (hold) {
                const consumedHold = await this.seatHoldModel.findOneAndDelete({
                    _id: hold._id,
                    userId,
                    eventId,
                    expiresAt: { $gt: new Date() },
                } as any).exec();
                if (!consumedHold) {
                    await this.bookingModel.findByIdAndDelete(savedBooking._id).exec();
                    throw new BadRequestException('Seat hold was already used or has expired. Please select seats again.');
                }
                // Replace the hold's entries with booking entries in one write, so the seats are never briefly available.
                const converted = await this.replaceHoldClaims(
                    eventId, hold._id, seatsWithPrices, { bookingId: savedBooking._id },
                    { 'bookedSeats.holdId': hold._id },
                );
                if (!converted) {
                    await this.bookingModel.findByIdAndDelete(savedBooking._id).exec();
                    await this.removeSeatClaims(eventId, [hold._id], []);
                    throw new BadRequestException('Seat hold could not be converted. Please select seats again.');
                }

            } else {
                // No hold — atomic push with $nor guard
                const seatUpdates = seatsWithPrices.map((seat: any) => ({
                    row: seat.row,
                    seatNumber: seat.seatNumber,
                    section: seat.section,
                    seatLabel: seat.seatLabel,
                    bookingId: savedBooking._id,
                }));

                const atomicSeatConditions = seatsWithPrices.map((seat: any) => ({
                    bookedSeats: {
                        $elemMatch: {
                            row: seat.row,
                            seatNumber: seat.seatNumber,
                            section: seat.section,
                        },
                    },
                }));

                const atomicResult = await this.eventModel.findOneAndUpdate(
                    {
                        _id: eventId,
                        remainingTickets: { $gte: seatsWithPrices.length },
                        $nor: atomicSeatConditions,
                    },
                    {
                        $push: { bookedSeats: { $each: seatUpdates } },
                        $inc: { remainingTickets: -selectedSeats.length },
                    },
                    { returnDocument: 'after' },
                );

                if (!atomicResult) {
                    // Race condition: seats were taken between check and update
                    await this.bookingModel.findByIdAndDelete(savedBooking._id).exec();
                    throw new BadRequestException(
                        'Some seats were just booked by another user. Please refresh and try again.',
                    );
                }
            }

            try {
                await this.generateTicketsIfAutoConfirmed(savedBooking);
            } catch {
                await this.rollbackAutoConfirmedBooking(savedBooking);
                throw new BadRequestException('Unable to issue QR tickets. The booking was not completed.');
            }
            return savedBooking;
        } else {
            if (!Number.isInteger(numberOfTickets) || numberOfTickets < 1) {
                throw new BadRequestException('Number of tickets must be a positive integer');
            }

            if (requiresOrganizerApproval) {
                await this.assertUnapprovedSeatLimit(eventId, userId, numberOfTickets);
            }

            totalPrice = numberOfTickets * event.ticketPrice;

            const reserved = await this.eventModel.findOneAndUpdate({
                _id: eventId,
                remainingTickets: { $gte: numberOfTickets },
            }, {
                $inc: { remainingTickets: -numberOfTickets },
            }, { returnDocument: 'after' }).exec();
            if (!reserved) {
                throw new BadRequestException('Not enough tickets available');
            }

            bookingData.numberOfTickets = numberOfTickets;
            bookingData.totalPrice = totalPrice;
            bookingData.hasTheaterSeating = false;

            const booking = new this.bookingModel(bookingData);
            let savedBooking: BookingDocument;
            try {
                savedBooking = await booking.save();
            } catch (error) {
                await this.eventModel.updateOne(
                    { _id: eventId },
                    { $inc: { remainingTickets: numberOfTickets } },
                ).exec();
                throw error;
            }
            try {
                await this.generateTicketsIfAutoConfirmed(savedBooking);
            } catch {
                await this.rollbackAutoConfirmedBooking(savedBooking);
                throw new BadRequestException('Unable to issue QR tickets. The booking was not completed.');
            }
            return savedBooking;
        }
    }

    private getPaymentDeadlineMinutes(event: EventDocument): number {
        const configuredMinutes = Number((event as any).paymentDeadlineMinutes);
        if (!Number.isFinite(configuredMinutes) || configuredMinutes < 1) {
            return DEFAULT_PAYMENT_DEADLINE_MINUTES;
        }
        return Math.floor(configuredMinutes);
    }

    private getSeatHoldDeadlineMinutes(event: EventDocument): number {
        const configuredMinutes = Number((event as any).seatHoldDeadlineMinutes);
        if (!Number.isFinite(configuredMinutes) || configuredMinutes < 1) {
            return DEFAULT_SEAT_HOLD_DEADLINE_MINUTES;
        }
        return Math.floor(configuredMinutes);
    }

    private async generateTicketsIfAutoConfirmed(booking: BookingDocument): Promise<void> {
        if (booking.status !== 'confirmed') {
            return;
        }

        const ticketSeats = booking.hasTheaterSeating
            ? (booking.selectedSeats || []).map((s: any) => ({
                    row: s.row,
                    seatNumber: s.seatNumber,
                    section: s.section || 'main',
                    seatType: s.seatType || 'standard',
                    price: s.price || 0,
                    seatLabel: s.seatLabel,
                    attendeeFirstName: s.attendeeFirstName || '',
                    attendeeLastName: s.attendeeLastName || '',
                    attendeePhone: s.attendeePhone || '',
                }))
            : Array.from({ length: booking.numberOfTickets }, (_, index) => ({
                row: 'General', seatNumber: index + 1, section: 'general', seatType: 'standard',
                price: booking.totalPrice / booking.numberOfTickets, attendeeFirstName: '', attendeeLastName: '',
                attendeePhone: '', seatLabel: `General admission ${index + 1}`,
            }));

        await this.ticketsService.generateTicketsForBooking(
            booking._id.toString(), booking.eventId.toString(), booking.StandardId.toString(), ticketSeats,
        );
        this.logger.log(`Generated ${ticketSeats.length} QR tickets for auto-confirmed booking ${booking._id}`);
    }

    private async rollbackAutoConfirmedBooking(booking: BookingDocument): Promise<void> {
        await this.ticketsService.deleteTicketsForBooking(booking._id.toString());
        const releaseUpdate = booking.hasTheaterSeating && booking.selectedSeats?.length > 0
            ? { $pull: { bookedSeats: { bookingId: booking._id } }, $inc: { remainingTickets: booking.numberOfTickets } }
            : { $inc: { remainingTickets: booking.numberOfTickets } };
        await this.eventModel.findByIdAndUpdate(booking.eventId, releaseUpdate).exec();
        await this.bookingModel.findByIdAndDelete(booking._id).exec();
    }

    private isAdmin(user: any): boolean {
        return user?.role === UserRole.ADMIN;
    }

    /** Organizer rights over an event require both ownership and the Organizer role at request time. */
    private isManagingOrganizer(event: EventDocument, user: any): boolean {
        return user?.role === UserRole.ORGANIZER
            && event.organizerId.toString() === user?._id?.toString();
    }

    private async assertEventManager(eventId: any, user: any): Promise<EventDocument> {
        const event = await this.eventModel.findById(eventId).exec();
        if (!event) {
            throw new NotFoundException('Event not found');
        }
        if (!this.isAdmin(user) && !this.isManagingOrganizer(event, user)) {
            throw new ForbiddenException('Only the event organizer or an admin can access these bookings');
        }
        return event;
    }

    private async assertBookingAccess(booking: BookingDocument, user: any): Promise<void> {
        if (this.isAdmin(user) || booking.StandardId.toString() === user?._id?.toString()) {
            return;
        }
        await this.assertEventManager(booking.eventId, user);
    }

    /** Milliseconds left to pay, on the server clock; null when no payment deadline is running. */
    private pendingRemainingMs(booking: any): number | null {
        if (booking.status !== 'pending' || booking.isReceiptUploaded || !booking.pendingExpiresAt) {
            return null;
        }
        return Math.max(0, new Date(booking.pendingExpiresAt).getTime() - Date.now());
    }

    private presentBooking(booking: any): any {
        const item = typeof booking.toObject === 'function' ? booking.toObject() : booking;
        item.pendingRemainingMs = this.pendingRemainingMs(item);
        if (item.eventId?.cancellationDeadline) {
            item.eventId.cancellationDeadline = effectiveCancellationDeadline(item.eventId.cancellationDeadline);
        }
        return item;
    }

    async findOne(id: string, user: any): Promise<any> {
        const owner = await this.bookingModel.findById(id).select('StandardId eventId').exec();
        if (!owner) {
            throw new NotFoundException('Booking not found');
        }
        await this.assertBookingAccess(owner, user);

        const booking = await this.bookingModel
            .findById(id)
            .select('-instapayReceipt')
            .populate({
                path: 'eventId',
                select:
                    'title description date startTime endTime location category image ticketPrice ' +
                    'cancellationDeadline organizerId hasTheaterSeating theater',
                populate: {
                    path: 'organizerId',
                    select: 'name instapayNumber instapayQR instapayLink'
                }
            })
            .exec();
        if (!booking) {
            throw new NotFoundException('Booking not found');
        }
        return this.presentBooking(booking);
    }

    async findReceipt(id: string, user: any): Promise<string> {
        const booking = await this.bookingModel
            .findById(id)
            .exec();

        if (!booking) {
            throw new NotFoundException('Booking not found');
        }
        await this.assertBookingAccess(booking, user);

        return booking.instapayReceipt;
    }

    async findAllForUser(userId: string): Promise<any[]> {
        const bookings = await this.bookingModel
            .find({ StandardId: userId } as any)
            .select(
                'StandardId eventId numberOfTickets totalPrice status hasTheaterSeating ' +
                'pendingExpiresAt selectedSeats isReceiptUploaded cancellationRequest createdAt updatedAt',
            )
            .populate({
                path: 'eventId',
                select:
                    'title date location ticketPrice cancellationDeadline startTime endTime ' +
                    'organizerId hasTheaterSeating',
                populate: {
                    path: 'organizerId',
                    select: 'name instapayNumber instapayQR instapayLink'
                }
            })
            .sort({ createdAt: -1 })
            .exec();

        return bookings.map((booking) => {
            const item = this.presentBooking(booking);
            const organizer = item.eventId?.organizerId;
            const needsPaymentDetails = item.status === 'pending' && !item.isReceiptUploaded;
            if (!needsPaymentDetails && organizer && typeof organizer === 'object') {
                delete organizer.instapayQR;
            }
            return item;
        });
    }

    async findMyConfirmedEventSeats(eventId: string, userId: string): Promise<{
        currentSeats: Array<{ row: string; seatNumber: number; section: string }>;
    }> {
        if (!Types.ObjectId.isValid(eventId)) {
            throw new BadRequestException('Invalid event ID');
        }

        const event = await this.eventModel.findById(eventId).select('hasTheaterSeating').lean().exec();
        if (!event) {
            throw new NotFoundException('Event not found');
        }
        if (!event.hasTheaterSeating) {
            return { currentSeats: [] };
        }

        const bookings = await this.bookingModel
            .find({ eventId, StandardId: userId, status: 'confirmed', hasTheaterSeating: true } as any)
            .select('selectedSeats')
            .lean()
            .exec();

        const currentSeats = new Map<string, { row: string; seatNumber: number; section: string }>();
        for (const booking of bookings) {
            for (const seat of booking.selectedSeats || []) {
                const section = seat.section || 'main';
                const key = `${section}-${seat.row}-${seat.seatNumber}`;
                currentSeats.set(key, { row: seat.row, seatNumber: seat.seatNumber, section });
            }
        }
        return { currentSeats: [...currentSeats.values()] };
    }

    async findAllForSpecificUser(targetUserId: string, requestingUser: any): Promise<any[]> {
        // Enforce admin check
        if (requestingUser.role !== 'System Admin') {
            throw new ForbiddenException('Only admins can view other users bookings');
        }

        const bookings = await this.bookingModel
            .find({ StandardId: targetUserId } as any)
            .select(
                'StandardId eventId numberOfTickets totalPrice status hasTheaterSeating ' +
                'pendingExpiresAt selectedSeats isReceiptUploaded cancellationRequest createdAt updatedAt',
            )
            .populate({
                path: 'eventId',
                select:
                    'title date location ticketPrice cancellationDeadline startTime endTime ' +
                    'organizerId hasTheaterSeating',
                populate: {
                    path: 'organizerId',
                    select: 'name instapayNumber instapayLink'
                }
            })
            .sort({ createdAt: -1 })
            .exec();
        return bookings.map((booking) => this.presentBooking(booking));
    }

    private bookingChangedError(): ConflictException {
        return new ConflictException('This booking was changed by another request. Refresh and try again.');
    }

    /** Returns the capacity of a booking that this request has just deleted or moved out of an active status. */
    private async releaseBookingCapacity(booking: BookingDocument): Promise<void> {
        if (booking.hasTheaterSeating && booking.selectedSeats?.length > 0) {
            await this.removeSeatClaims(booking.eventId, [], [booking._id]);
        } else {
            await this.eventModel.updateOne(
                { _id: booking.eventId } as any,
                { $inc: { remainingTickets: booking.numberOfTickets } },
            ).exec();
        }
    }

    async delete(id: string, userId: string): Promise<void> {
        const booking = await this.bookingModel.findById(id).exec();
        if (!booking) {
            throw new NotFoundException('Booking not found');
        }

        // Only the booking owner can cancel their own booking
        if (booking.StandardId.toString() !== userId.toString()) {
            throw new ForbiddenException('You are not authorised to cancel this booking');
        }

        if (booking.status !== 'pending') {
            throw new BadRequestException(`Cannot cancel a ${booking.status} booking`);
        }

        const event = await this.eventModel.findById(booking.eventId).select('_id').exec();
        if (!event) {
            throw new NotFoundException('Event not found');
        }

        // Claim the booking first: only the request that removes it gives its seats back.
        const claimed = await this.bookingModel.findOneAndDelete({
            _id: booking._id,
            status: 'pending',
        } as any).exec();
        if (!claimed) {
            throw this.bookingChangedError();
        }
        await this.releaseBookingCapacity(claimed);
    }

    async findAllForEvent(eventId: string, user: any): Promise<BookingDocument[]> {
        await this.assertEventManager(eventId, user);
        return this.bookingModel
            .find({ eventId } as any)
            .select('-instapayReceipt')
            .populate('StandardId', 'name email phone')
            .sort({ createdAt: -1 })
            .exec();
    }

    async updateBookingStatus(bookingId: string, status: string, user: any): Promise<BookingDocument> {
        const booking = await this.bookingModel.findById(bookingId).exec();
        if (!booking) {
            throw new NotFoundException('Booking not found');
        }

        if (!['confirmed', 'rejected'].includes(status)) {
            throw new BadRequestException('Status must be confirmed or rejected');
        }
        if (booking.status !== 'pending') {
            throw new BadRequestException(`Cannot transition a ${booking.status} booking`);
        }

        // Only the event organizer or an admin can update booking status
        const event = await this.eventModel.findById(booking.eventId).exec();
        if (!event) {
            throw new NotFoundException('Event not found');
        }
        if (!this.isAdmin(user) && !this.isManagingOrganizer(event, user)) {
            throw new ForbiddenException('Only the event organizer or an admin can update booking status');
        }

        return status === 'rejected'
            ? this.rejectPendingBooking(booking)
            : this.approvePendingBooking(booking, event);
    }

    private async rejectPendingBooking(booking: BookingDocument): Promise<BookingDocument> {
        const rejected = await this.bookingModel.findOneAndUpdate(
            { _id: booking._id, status: 'pending' } as any,
            { $set: { status: 'rejected' } },
            { returnDocument: 'after' },
        ).exec();
        if (!rejected) {
            throw this.bookingChangedError();
        }

        await this.releaseBookingCapacity(rejected);

        if (rejected.cancellationRequest?.status !== 'pending') {
            return rejected;
        }
        // A rejected booking has nothing left to cancel, so an open request is closed with it.
        const closed = await this.bookingModel.findOneAndUpdate(
            { _id: booking._id, 'cancellationRequest.status': 'pending' } as any,
            {
                $set: { cancellationRequest: emptyCancellationRequest() },
                $push: { cancellationHistory: {
                    status: 'rejected',
                    requestedAt: rejected.cancellationRequest.requestedAt,
                    reason: rejected.cancellationRequest.reason,
                    seatsToCancel: rejected.cancellationRequest.seatsToCancel,
                    cancelAll: rejected.cancellationRequest.cancelAll,
                } },
            } as any,
            { returnDocument: 'after' },
        ).exec();
        return closed ?? rejected;
    }

    private async approvePendingBooking(booking: BookingDocument, event: EventDocument): Promise<BookingDocument> {
        const hasReceipt = booking.isReceiptUploaded === true || Boolean(booking.instapayReceipt);
        if (event.requiresOrganizerApproval !== false && !hasReceipt) {
            throw new BadRequestException('This booking cannot be approved until the buyer uploads the payment receipt');
        }

        const eventId = booking.eventId.toString();
        // Row labels are compared as plain strings, ignoring case.
        const sameSeat = (entry: any, seat: any) =>
            String(entry.row).toLowerCase() === String(seat.row).toLowerCase()
            && Number(entry.seatNumber) === Number(seat.seatNumber)
            && (entry.section || 'main') === (seat.section || 'main');
        const missingSeats: any[] = [];
        for (const seat of booking.selectedSeats || []) {
            const entries = (event.bookedSeats || []).filter((entry: any) => sameSeat(entry, seat));
            if (entries.some((entry: any) => entry.holdId
                || (entry.bookingId && String(entry.bookingId) !== String(booking._id)))) {
                throw new ConflictException(`Seat ${seat.seatLabel || `${seat.row}${seat.seatNumber}`} is no longer reserved for this booking`);
            }
            if (entries.length === 0) missingSeats.push(seat);
        }

        // Claim the transition first; a concurrent reject then finds a non-pending booking.
        const claimed = await this.bookingModel.findOneAndUpdate(
            { _id: booking._id, status: 'pending' } as any,
            { $set: { status: 'confirmed', pendingExpiresAt: null } },
            { returnDocument: 'after' },
        ).exec();
        if (!claimed) {
            throw this.bookingChangedError();
        }

        // Do not keep a confirmed state unless every seat is recorded and every QR was issued.
        try {
            for (const seat of missingSeats) {
                if (!(claimed.selectedSeats || []).some((s: any) => sameSeat(s, seat))) continue;
                const section = seat.section || 'main';
                const row = String(seat.row);
                const seatNumber = Number(seat.seatNumber);
                await this.eventModel.updateOne(
                    {
                        _id: eventId,
                        bookedSeats: { $not: { $elemMatch: { row, seatNumber, section } } },
                    } as any,
                    {
                        $push: { bookedSeats: {
                            row,
                            seatNumber,
                            section,
                            seatLabel: seat.seatLabel || '',
                            bookingId: booking._id,
                        } },
                        $inc: { remainingTickets: -1 },
                    } as any,
                ).exec();
            }
            await this.generateTicketsIfAutoConfirmed(claimed);
        } catch {
            await this.ticketsService.deleteTicketsForBooking(booking._id.toString());
            await this.bookingModel.updateOne(
                { _id: booking._id, status: 'confirmed' } as any,
                { $set: { status: 'pending', pendingExpiresAt: booking.pendingExpiresAt ?? null } },
            ).exec();
            throw new BadRequestException('Unable to issue QR tickets. The booking remains pending.');
        }

        return claimed;
    }

    async uploadReceipt(bookingId: string, userId: string, receiptBase64: string): Promise<BookingDocument> {
        const booking = await this.bookingModel.findById(bookingId).select('StandardId status pendingExpiresAt').exec();

        if (!booking) {
            throw new NotFoundException('Booking not found');
        }

        if (booking.StandardId.toString() !== userId.toString()) {
            throw new BadRequestException('You do not have permission to modify this booking');
        }

        if (booking.status !== 'pending') {
            throw new BadRequestException('Receipts can only be uploaded for pending bookings');
        }
        // A payment made just before the deadline may arrive slightly after it.
        const oldestAcceptedDeadline = new Date(Date.now() - PAYMENT_GRACE_MS);
        if (booking.pendingExpiresAt && booking.pendingExpiresAt <= oldestAcceptedDeadline) {
            throw new BadRequestException('This booking has expired');
        }
        assertImageData(receiptBase64);

        const updated = await this.bookingModel.findOneAndUpdate(
            {
                _id: booking._id,
                status: 'pending',
                $or: [
                    { pendingExpiresAt: null },
                    { pendingExpiresAt: { $gt: oldestAcceptedDeadline } },
                ],
            } as any,
            // Clearing the expiration time keeps the booking out of automatic cleanup.
            { $set: { instapayReceipt: receiptBase64, isReceiptUploaded: true, pendingExpiresAt: null } },
            { returnDocument: 'after' },
        ).exec();
        if (!updated) {
            throw new BadRequestException('This booking has expired or is no longer pending');
        }
        return updated;
    }

    async getAvailableSeats(eventId: string): Promise<any> {
        const event = await this.eventModel
            .findById(eventId)
            .populate('theater')
            .exec();
        if (!event) {
            throw new NotFoundException('Event not found');
        }

        if (!event.hasTheaterSeating || !event.theater) {
            throw new BadRequestException('This event does not have theater seating');
        }

        const theater = event.theater as any;
        const bookedSeatsSet = new Set(
            event.bookedSeats.map((s: any) => `${s.section}-${s.row}-${s.seatNumber}`),
        );

        // Run pending bookings + active holds queries in parallel
        const [pendingBookings, activeHolds] = await Promise.all([
            this.bookingModel.find({
                eventId,
                status: 'pending',
            } as any).select('selectedSeats isReceiptUploaded').lean().exec(),
            this.seatHoldModel.find({
                eventId,
                expiresAt: { $gt: new Date() },
            } as any).select('seats').lean().exec(),
        ]);

        const pendingSeatsSet = new Set<string>();
        const paymentSubmittedSeatsSet = new Set<string>();
        for (const pb of pendingBookings) {
            if ((pb as any).selectedSeats) {
                for (const s of (pb as any).selectedSeats) {
                    const key = `${s.section}-${s.row}-${s.seatNumber}`;
                    pendingSeatsSet.add(key);
                    if ((pb as any).isReceiptUploaded) paymentSubmittedSeatsSet.add(key);
                }
            }
        }

        const heldSeatsSet = new Set<string>();
        for (const hold of activeHolds) {
            for (const s of (hold as any).seats) {
                heldSeatsSet.add(`${(s.section || 'main')}-${s.row}-${s.seatNumber}`);
            }
        }

        const config = this.getEffectiveSeatConfig(theater, event);
        const allSeats = [];
        const removedSeatsSet = new Set(theater.layout.removedSeats || []);
        const disabledSeatsSet = new Set(theater.layout.disabledSeats || []);

        const sections: Array<['main' | 'balcony', any]> = [['main', theater.layout.mainFloor]];
        if (theater.layout.hasBalcony && theater.layout.balcony?.rows > 0) {
            sections.push(['balcony', theater.layout.balcony]);
        }

        // Rows come from the same labels that hold and booking validation accept.
        for (const [section, floor] of sections) {
            for (const rowLabel of this.getRowLabels(floor, section)) {
                for (let s = 1; s <= Number(floor?.seatsPerRow || 0); s++) {
                    const seatKey = `${section}-${rowLabel}-${s}`;
                    if (removedSeatsSet.has(seatKey)) continue;

                    const seatConfig = this.findSeatConfig(config, section, rowLabel, s);
                    const described = this.describeSeat(event, theater, config, { section, row: rowLabel, seatNumber: s });

                    allSeats.push({
                        row: rowLabel,
                        seatNumber: s,
                        section,
                        seatType: described.seatType,
                        isActive: !disabledSeatsSet.has(seatKey) && this.isSeatConfigActive(seatConfig),
                        isBooked: bookedSeatsSet.has(seatKey),
                        isPending: pendingSeatsSet.has(seatKey) || heldSeatsSet.has(seatKey),
                        isPaymentSubmitted: paymentSubmittedSeatsSet.has(seatKey),
                        price: described.price,
                        seatLabel: described.seatLabel,
                        side: getSeatSide(theater.layout, section, s),
                    });
                }
            }
        }

        return {
            theater: {
                _id: theater._id,
                name: theater.name,
                layout: theater.layout,
                seatConfig: theater.seatConfig,
                totalSeats: theater.totalSeats,
            },
            seatPricing: event.seatPricing,
            seats: allSeats,
            bookedCount: event.bookedSeats.length,
            availableCount: allSeats.filter((s) => !s.isBooked && s.isActive).length,
        };
    }

    /**
     * Cancel selected seats from a pending booking.
     * If all seats are cancelled, the entire booking is deleted.
     */
    async cancelSelectedSeats(
        bookingId: string,
        userId: string,
        seatKeys: string[], // e.g. ['main-A-1', 'balcony-B-3']
        cancelAll: boolean,
    ): Promise<{ message: string; booking?: BookingDocument }> {
        const booking = await this.bookingModel.findById(bookingId).exec();
        if (!booking) {
            throw new NotFoundException('Booking not found');
        }

        if (booking.StandardId.toString() !== userId.toString()) {
            throw new ForbiddenException('You are not authorised to modify this booking');
        }

        if (booking.status !== 'pending') {
            throw new BadRequestException('Can only cancel seats from a pending booking');
        }

        if (!booking.hasTheaterSeating || !booking.selectedSeats?.length) {
            // Non-theater booking: just delete the whole booking
            await this.delete(bookingId, userId);
            return { message: 'Booking cancelled successfully' };
        }

        // Partial cancel: remove only selected seats
        const requestedKeys = new Set(seatKeys);
        const seatsToRemove = cancelAll
            ? booking.selectedSeats
            : booking.selectedSeats.filter((s: any) => requestedKeys.has(seatKeyOf(s)));

        if (seatsToRemove.length === 0) {
            throw new BadRequestException('No matching seats found to cancel');
        }

        if (seatsToRemove.length === booking.selectedSeats.length) {
            await this.delete(bookingId, userId);
            return { message: 'All seats cancelled. Booking removed.' };
        }

        const seatKeysToRemove = new Set(seatsToRemove.map(seatKeyOf));
        const remainingSeats = booking.selectedSeats.filter(
            (s: any) => !seatKeysToRemove.has(seatKeyOf(s)),
        );
        const removedPrice = seatsToRemove.reduce((sum: number, s: any) => sum + (s.price || 0), 0);

        // Applies only if the booking still has the seats this decision was based on.
        const savedBooking = await this.bookingModel.findOneAndUpdate(
            { _id: booking._id, status: 'pending', numberOfTickets: booking.numberOfTickets } as any,
            { $set: {
                selectedSeats: remainingSeats,
                numberOfTickets: remainingSeats.length,
                totalPrice: booking.totalPrice - removedPrice,
            } } as any,
            { returnDocument: 'after' },
        ).exec();
        if (!savedBooking) {
            throw this.bookingChangedError();
        }

        await this.releaseBookingSeats(booking.eventId, booking._id, seatsToRemove);

        if (savedBooking.cancellationRequest?.status === 'pending') {
            for (const seat of seatsToRemove) {
                await this.bookingModel.updateOne(
                    { _id: booking._id, 'cancellationRequest.status': 'pending' } as any,
                    { $pull: { 'cancellationRequest.seatsToCancel': {
                        row: seat.row, seatNumber: seat.seatNumber, section: seat.section || 'main',
                    } } } as any,
                ).exec();
            }
            await this.bookingModel.updateOne(
                { _id: booking._id, 'cancellationRequest.status': 'pending', 'cancellationRequest.seatsToCancel': { $size: 0 } } as any,
                { $set: { cancellationRequest: emptyCancellationRequest() } } as any,
            ).exec();
        }

        return {
            message: `${seatsToRemove.length} seat(s) cancelled successfully`,
            booking: savedBooking,
        };
    }

    /**
     * Request cancellation for a confirmed booking (user side).
     * Seated bookings can cancel individual seats; general admission is cancelled as a whole.
     */
    async requestCancellation(
        bookingId: string,
        userId: string,
        seatKeys: string[],
        cancelAll: boolean,
        reason: string,
    ): Promise<BookingDocument> {
        const booking = await this.bookingModel.findById(bookingId).exec();
        if (!booking) {
            throw new NotFoundException('Booking not found');
        }

        if (booking.StandardId.toString() !== userId.toString()) {
            throw new ForbiddenException('You are not authorised to modify this booking');
        }

        const isConfirmed = booking.status === 'confirmed';
        const isPendingWithReceipt = booking.status === 'pending' && booking.isReceiptUploaded === true;
        if (!isConfirmed && !isPendingWithReceipt) {
            throw new BadRequestException('Can only request cancellation for confirmed bookings or pending bookings with receipt uploaded');
        }

        const event = await this.eventModel.findById(booking.eventId).exec();
        if (!event) {
            throw new NotFoundException('Event not found');
        }
        if (event.cancellationDeadline && effectiveCancellationDeadline(event.cancellationDeadline) <= new Date()) {
            throw new BadRequestException('The cancellation deadline has passed');
        }

        // Filter out already-scanned seats
        const scannedTickets = await this.ticketsService.getScannedSeatsForBooking(bookingId);
        const existing = booking.cancellationRequest?.status === 'pending'
            ? booking.cancellationRequest
            : null;

        let request: Record<string, unknown>;
        if (!booking.hasTheaterSeating) {
            if (scannedTickets.length > 0) {
                throw new BadRequestException('Tickets from this booking have already been scanned and it cannot be cancelled');
            }
            request = {
                status: 'pending',
                requestedAt: existing?.requestedAt || new Date(),
                reason: reason || existing?.reason || '',
                seatsToCancel: [],
                cancelAll: true,
            };
        } else {
            const scannedKeys = new Set(
                scannedTickets.map((t: any) => `${t.section}-${t.seatRow}-${t.seatNumber}`),
            );
            const candidates: any[] = cancelAll
                ? booking.selectedSeats
                : seatKeys.map((key) => booking.selectedSeats.find((s: any) => seatKeyOf(s) === key));
            const uniqueSeats = new Map<string, SeatRef>();
            for (const candidate of candidates) {
                if (candidate) {
                    uniqueSeats.set(seatKeyOf(candidate), {
                        section: (candidate.section || 'main') as SeatRef['section'],
                        row: candidate.row,
                        seatNumber: candidate.seatNumber,
                    });
                }
            }
            const newSeatsToCancel = [...uniqueSeats.values()].filter(
                (s) => !scannedKeys.has(seatKeyOf(s)),
            );

            if (newSeatsToCancel.length === 0) {
                throw new BadRequestException('All selected seats have already been scanned and cannot be cancelled');
            }

            // If a request is already pending, merge new seats into it
            const merged: any[] = [...(existing?.seatsToCancel || [])];
            const mergedKeys = new Set(merged.map(seatKeyOf));
            for (const seat of newSeatsToCancel) {
                if (!mergedKeys.has(seatKeyOf(seat))) {
                    merged.push(seat);
                    mergedKeys.add(seatKeyOf(seat));
                }
            }
            request = {
                status: 'pending',
                requestedAt: existing?.requestedAt || new Date(),
                reason: reason || existing?.reason || '',
                seatsToCancel: merged,
                cancelAll: merged.length === booking.selectedSeats.length,
            };
        }

        // Applies only if neither the booking nor its request changed since they were read.
        const existingSeatCount = existing?.seatsToCancel?.length || 0;
        const updated = await this.bookingModel.findOneAndUpdate(
            {
                _id: booking._id,
                status: booking.status,
                numberOfTickets: booking.numberOfTickets,
                ...(existing
                    ? {
                        'cancellationRequest.status': 'pending',
                        ...(existingSeatCount > 0 ? { 'cancellationRequest.seatsToCancel': { $size: existingSeatCount } } : {}),
                    }
                    : { 'cancellationRequest.status': { $ne: 'pending' } }),
            } as any,
            { $set: { cancellationRequest: request } } as any,
            { returnDocument: 'after' },
        ).exec();
        if (!updated) {
            throw this.bookingChangedError();
        }
        return updated;
    }

    /**
     * Get all cancellation requests for an event (organizer side).
     */
    async getCancellationRequests(eventId: string, user: any): Promise<BookingDocument[]> {
        await this.assertEventManager(eventId, user);
        return this.bookingModel
            .find({
                eventId,
                $or: [
                    { 'cancellationRequest.status': 'pending' },
                    { 'cancellationHistory.0': { $exists: true } }
                ],
            } as any)
            .select('-instapayReceipt')
            .populate('StandardId', 'name email phone')
            .sort({ 'cancellationRequest.requestedAt': -1 })
            .exec();
    }

    /**
     * Approve a cancellation request: free the chairs and update booking.
     */
    async approveCancellation(bookingId: string, user: any): Promise<BookingDocument> {
        const booking = await this.bookingModel.findById(bookingId).exec();
        if (!booking) {
            throw new NotFoundException('Booking not found');
        }

        const event = await this.eventModel.findById(booking.eventId).exec();
        if (!event) {
            throw new NotFoundException('Event not found');
        }

        if (!this.isAdmin(user) && !this.isManagingOrganizer(event, user)) {
            throw new ForbiddenException('Only the event organizer or an admin can approve cancellations');
        }

        if (!['pending', 'confirmed'].includes(booking.status)) {
            throw new BadRequestException(`Cannot approve a cancellation for a ${booking.status} booking`);
        }
        const request = booking.cancellationRequest;
        if (request?.status !== 'pending') {
            throw new BadRequestException('No pending cancellation request found');
        }

        const scannedTickets = await this.ticketsService.getScannedSeatsForBooking(bookingId);
        const requestedSeats = request.seatsToCancel || [];
        // Applies only if neither the booking nor its request changed since they were read.
        const claimFilter = {
            _id: booking._id,
            status: booking.status,
            numberOfTickets: booking.numberOfTickets,
            'cancellationRequest.status': 'pending',
            ...(requestedSeats.length > 0 ? { 'cancellationRequest.seatsToCancel': { $size: requestedSeats.length } } : {}),
        };

        let seatsToCancel: any[] = [];
        let cancelAll = true;
        if (booking.hasTheaterSeating) {
            const requestedKeys = new Set(requestedSeats.map(seatKeyOf));
            const scannedKeys = new Set(
                scannedTickets.map((t: any) => `${t.section}-${t.seatRow}-${t.seatNumber}`),
            );
            seatsToCancel = booking.selectedSeats.filter(
                (seat: any) => requestedKeys.has(seatKeyOf(seat)) && !scannedKeys.has(seatKeyOf(seat)),
            );
            if (seatsToCancel.length === 0) {
                throw new BadRequestException('No valid seats found in the cancellation request');
            }
            cancelAll = seatsToCancel.length === booking.selectedSeats.length;
        } else if (scannedTickets.length > 0) {
            throw new BadRequestException('Tickets from this booking have already been scanned and it cannot be cancelled');
        }

        const approvedRequest = {
            status: 'approved',
            requestedAt: request.requestedAt,
            reason: request.reason,
            seatsToCancel,
            cancelAll,
        };

        if (cancelAll) {
            const canceled = await this.bookingModel.findOneAndUpdate(
                claimFilter as any,
                {
                    $set: { status: 'canceled', cancellationRequest: approvedRequest },
                    $push: { cancellationHistory: approvedRequest },
                } as any,
                { returnDocument: 'after' },
            ).exec();
            if (!canceled) {
                throw this.bookingChangedError();
            }

            await this.releaseBookingCapacity(canceled);
            try {
                await this.ticketsService.deleteUnscannedTicketsForBooking(bookingId);
            } catch (err) {
                this.logger.error(`Error deleting tickets for booking ${bookingId}:`, err);
            }
            return canceled;
        }

        // Partial cancellation: free only selected seats
        const seatKeysToCancel = new Set(seatsToCancel.map(seatKeyOf));
        const remainingSeats = booking.selectedSeats.filter(
            (s: any) => !seatKeysToCancel.has(seatKeyOf(s)),
        );
        const removedPrice = seatsToCancel.reduce((sum: number, s: any) => sum + (s.price || 0), 0);

        const updated = await this.bookingModel.findOneAndUpdate(
            claimFilter as any,
            {
                $set: {
                    selectedSeats: remainingSeats,
                    numberOfTickets: remainingSeats.length,
                    totalPrice: booking.totalPrice - removedPrice,
                    // Reset to 'none' so the user can request cancellation for remaining seats
                    cancellationRequest: emptyCancellationRequest(),
                },
                $push: { cancellationHistory: approvedRequest },
            } as any,
            { returnDocument: 'after' },
        ).exec();
        if (!updated) {
            throw this.bookingChangedError();
        }

        await this.releaseBookingSeats(booking.eventId, booking._id, seatsToCancel);
        try {
            await this.ticketsService.deleteTicketsForSeats(
                bookingId,
                seatsToCancel.map((s: any) => ({
                    row: s.row,
                    seatNumber: s.seatNumber,
                    section: s.section || 'main',
                })),
            );
        } catch (err) {
            this.logger.error(`Error deleting tickets for partial cancellation of booking ${bookingId}:`, err);
        }

        return updated;
    }

    /**
     * Reject a cancellation request.
     */
    async rejectCancellation(bookingId: string, user: any): Promise<BookingDocument> {
        const booking = await this.bookingModel.findById(bookingId).exec();
        if (!booking) {
            throw new NotFoundException('Booking not found');
        }

        const event = await this.eventModel.findById(booking.eventId).exec();
        if (!event) {
            throw new NotFoundException('Event not found');
        }

        if (!this.isAdmin(user) && !this.isManagingOrganizer(event, user)) {
            throw new ForbiddenException('Only the event organizer or an admin can reject cancellations');
        }

        const request = booking.cancellationRequest;
        if (request?.status !== 'pending') {
            throw new BadRequestException('No pending cancellation request found');
        }

        const updated = await this.bookingModel.findOneAndUpdate(
            { _id: booking._id, 'cancellationRequest.status': 'pending' } as any,
            {
                // Reset to 'none' so the user can request cancellation for remaining seats
                $set: { cancellationRequest: emptyCancellationRequest() },
                $push: { cancellationHistory: {
                    status: 'rejected',
                    requestedAt: request.requestedAt,
                    reason: request.reason,
                    seatsToCancel: request.seatsToCancel,
                    cancelAll: request.cancelAll,
                } },
            } as any,
            { returnDocument: 'after' },
        ).exec();
        if (!updated) {
            throw this.bookingChangedError();
        }
        return updated;
    }
}
