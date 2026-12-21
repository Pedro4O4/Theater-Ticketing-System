import {
    Injectable,
    NotFoundException,
    BadRequestException,
    ForbiddenException,
    ConflictException,
    HttpException,
    HttpStatus,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { Event, EventDocument } from './schemas/event.schema';
import { Theater, TheaterDocument } from '../theaters/schemas/theater.schema';
import { isSellableSeat, seatKey } from '../theaters/seat-layout';
import { OtpLimit, OtpLimitDocument, clearOtpFailures, takeOtpAllowance } from '../auth/otp-limits';
import { Booking, BookingDocument } from '../bookings/schemas/booking.schema';
import { MailService } from '../mail/mail.service';
import { UserRole } from '../users/schemas/user.schema';
import { canIssueOtp, newOtp, otpMatches, unusedOtp } from '../auth/otp';
import { assertImageReference } from '../config/image-data';

const EVENT_STATUSES = ['approved', 'pending', 'declined'];
const PRICED_SEAT_TYPES = ['standard', 'vip', 'premium', 'wheelchair'];
const DEFAULT_PAYMENT_DEADLINE_MINUTES = 30;
const MIN_PAYMENT_DEADLINE_MINUTES = 1;
const MAX_PAYMENT_DEADLINE_MINUTES = 7 * 24 * 60;
const DEFAULT_SEAT_HOLD_DEADLINE_MINUTES = 3;
const MAX_SEAT_HOLD_DEADLINE_MINUTES = 24 * 60;

// Public event lists swap an inline image for a cacheable URL so the list stays small.
const IMAGE_AS_URL = {
    $addFields: {
        image: { $cond: [
            { $eq: [{ $substrCP: [{ $ifNull: ['$image', ''] }, 0, 5] }, 'data:'] },
            { $concat: [
                '/api/v1/event/', { $toString: '$_id' }, '/image?v=',
                { $toString: { $toLong: { $ifNull: ['$updatedAt', new Date(0)] } } },
            ] },
            '$image',
        ] },
    },
};
const HIDE_PRIVATE_FIELDS = { $project: { otp: 0, otpExpires: 0, otpAttempts: 0, bookedSeats: 0 } };

type SeatPosition = { section: string; row: string; seatNumber: number };

// A ledger entry with neither owner field is an organizer reservation.
const isTakenSeat = (seat: any) => Boolean(seat.bookingId || seat.holdId);
const takenSeatFilter = { $or: [{ bookingId: { $ne: null } }, { holdId: { $ne: null } }] };

@Injectable()
export class EventsService {
    constructor(
        @InjectModel(Event.name) private eventModel: Model<EventDocument>,
        @InjectModel(Booking.name) private bookingModel: Model<BookingDocument>,
        private mailService: MailService,
        private config: ConfigService,
        @InjectModel(Theater.name) private theaterModel: Model<TheaterDocument>,
        @InjectModel(OtpLimit.name) private otpLimitModel: Model<OtpLimitDocument>,
    ) { }

    /** Ownership only grants access while the caller still has the organizer role. */
    private isOwningOrganizer(organizerId: unknown, user: any): boolean {
        const ownerId = (organizerId as any)?._id ?? organizerId;
        return user?.role === UserRole.ORGANIZER
            && !!ownerId
            && String(ownerId) === String(user._id);
    }

    async create(createDto: any, userId: string, role: string): Promise<EventDocument> {
        if (role !== UserRole.ORGANIZER) {
            throw new ForbiddenException('Only organizers can create events');
        }

        const {
            title,
            description,
            date,
            startTime,
            endTime,
            cancellationDeadline,
            location,
            category,
            ticketPrice,
            totalTickets,
            image,
            theater,
            hasTheaterSeating,
            requiresOrganizerApproval,
            paymentDeadlineMinutes,
            seatHoldDeadlineMinutes,
            seatPricing,
            seatConfig,
            preBookedSeats,
        } = createDto;
        assertImageReference(image);

        const isTheater = hasTheaterSeating === 'true' || hasTheaterSeating === true;
        const normalizedRequiresApproval = this.normalizeBoolean(requiresOrganizerApproval, true);
        const normalizedPaymentDeadline = this.normalizePaymentDeadlineMinutes(paymentDeadlineMinutes);
        const normalizedSeatHoldDeadline = this.normalizeSeatHoldDeadlineMinutes(seatHoldDeadlineMinutes);
        const normalizedSeatPricing = this.normalizeSeatPricing(seatPricing);
        const normalizedSeatConfig = this.normalizeSeatConfig(seatConfig);

        // Convert preBookedSeats to bookedSeats format (no bookingId = organizer-reserved)
        let bookedSeats: SeatPosition[] = [];
        if (isTheater) {
            const theaterDoc = await this.findTheaterForSeating(theater);
            bookedSeats = this.normalizeSeatPositions(preBookedSeats);
            this.assertSeatsInLayout(theaterDoc, bookedSeats);
            if (bookedSeats.length > Number(totalTickets || 0)) {
                throw new BadRequestException('Reserved seats cannot exceed the total number of tickets');
            }
        }

        const event = new this.eventModel({
            organizerId: userId,
            title,
            description,
            date,
            startTime,
            endTime,
            cancellationDeadline,
            location,
            category,
            ticketPrice,
            totalTickets,
            remainingTickets: totalTickets,
            image: image || 'default-image.jpg',
            theater: isTheater ? theater : null,
            hasTheaterSeating: isTheater,
            requiresOrganizerApproval: normalizedRequiresApproval,
            paymentDeadlineMinutes: normalizedPaymentDeadline,
            seatHoldDeadlineMinutes: normalizedSeatHoldDeadline,
            seatPricing: normalizedSeatPricing,
            seatConfig: normalizedSeatConfig,
            bookedSeats,
        });

        return this.saveEvent(event);
    }

    async findAllApproved(): Promise<any[]> {
        return this.eventModel.aggregate([
            { $match: { status: 'approved' } },
            IMAGE_AS_URL,
            HIDE_PRIVATE_FIELDS,
        ]).exec();
    }

    /** The theater team's own plays, newest first. */
    async findTarallayHistory(): Promise<any[]> {
        return this.eventModel.aggregate([
            { $match: { status: 'approved', tarallayHistory: true } },
            { $sort: { date: -1 } },
            IMAGE_AS_URL,
            HIDE_PRIVATE_FIELDS,
        ]).exec();
    }

    /** Adds an event to the team's history or removes it. Returns only what the admin page needs. */
    async setTarallayHistory(id: string, tarallayHistory: boolean): Promise<{ _id: string; tarallayHistory: boolean }> {
        const event = isValidObjectId(id)
            ? await this.eventModel
                .findByIdAndUpdate(id, { $set: { tarallayHistory } }, { returnDocument: 'after' })
                .select('tarallayHistory')
                .lean()
                .exec()
            : null;
        if (!event) {
            throw new NotFoundException('Event not found');
        }
        return { _id: String(event._id), tarallayHistory: event.tarallayHistory };
    }

    /** Events whose tickets can be checked in at the door, including ones waiting for re-approval. */
    async findScannable() {
        return this.eventModel
            .find({ $or: [{ status: 'approved' }, { status: 'pending', reapprovalPending: true }] })
            .select('title date startTime location status')
            .lean()
            .exec();
    }

    async findAll(): Promise<EventDocument[]> {
        return this.eventModel.find().select('-otp -otpExpires').exec();
    }

    async findOne(id: string, user?: any): Promise<EventDocument> {
        const event = await this.eventModel
            .findById(id)
            .select('-otp -otpExpires -bookedSeats')
            .populate('organizerId', user ? 'name instapayNumber instapayQR instapayLink' : 'name')
            .exec();
        if (!event) {
            throw new NotFoundException('Event not found');
        }
        if (
            event.status !== 'approved' &&
            user?.role !== UserRole.ADMIN &&
            !(user?.role === UserRole.SCANNER && event.reapprovalPending) &&
            !this.isOwningOrganizer(event.organizerId, user)
        ) {
            throw new NotFoundException('Event not found');
        }
        return event;
    }

    async findImage(id: string): Promise<{ type: string; bytes: Buffer }> {
        const event = isValidObjectId(id)
            ? await this.eventModel
                .findOne({ _id: id, $or: [{ status: 'approved' }, { reapprovalPending: true }] })
                .select('image').lean().exec()
            : null;
        // Raster types only; gif is accepted for images stored before uploads were restricted.
        const match = /^data:(image\/(?:png|jpe?g|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(event?.image || '');
        if (!match) {
            throw new NotFoundException('Image not found');
        }
        const type = match[1].toLowerCase();
        return {
            type: type === 'image/jpg' ? 'image/jpeg' : type,
            bytes: Buffer.from(match[2], 'base64'),
        };
    }

    async findReservedSeats(id: string, user: any): Promise<{ reserved: SeatPosition[]; taken: SeatPosition[] }> {
        const event = await this.eventModel.findById(id).select('organizerId bookedSeats').lean().exec();
        if (!event) {
            throw new NotFoundException('Event not found');
        }
        if (user?.role !== UserRole.ADMIN && !this.isOwningOrganizer(event.organizerId, user)) {
            throw new ForbiddenException('You are not authorised to view the seats of this event');
        }

        const reserved: SeatPosition[] = [];
        const taken: SeatPosition[] = [];
        for (const seat of event.bookedSeats || []) {
            (isTakenSeat(seat) ? taken : reserved).push({
                section: seat.section || 'main',
                row: seat.row,
                seatNumber: seat.seatNumber,
            });
        }
        return { reserved, taken };
    }

    private async findTheaterForSeating(theaterId: unknown): Promise<TheaterDocument> {
        if (!theaterId) {
            throw new BadRequestException('Choose a theater for an event with seating');
        }
        const theater = isValidObjectId(theaterId)
            ? await this.theaterModel.findById(theaterId as any).exec()
            : null;
        if (!theater) {
            throw new BadRequestException('The selected theater was not found');
        }
        return theater;
    }

    private normalizeSeatPositions(value: unknown): SeatPosition[] {
        if (!Array.isArray(value)) return [];
        const seats = new Map<string, SeatPosition>();
        for (const item of value) {
            const seat = {
                row: String(item.row),
                seatNumber: Number(item.seatNumber),
                section: String(item.section || 'main'),
            };
            seats.set(seatKey(seat), seat);
        }
        return [...seats.values()];
    }

    private assertSeatsInLayout(theater: TheaterDocument, seats: SeatPosition[]): void {
        const invalid = seats.filter(seat => !isSellableSeat(theater, seat));
        if (invalid.length > 0) {
            throw new BadRequestException(
                `These seats do not exist or are unavailable in the selected theater: ${invalid.slice(0, 10).map(seatKey).join(', ')}`,
            );
        }
    }

    async update(id: string, updateDto: any, user?: any): Promise<EventDocument> {
        const event = await this.eventModel.findById(id).select('-otp -otpExpires').exec();
        if (!event) {
            throw new NotFoundException('Event not found');
        }

        // Only the event organizer or an admin can update the event
        const isAdmin = user?.role === UserRole.ADMIN;
        if (user && !isAdmin && !this.isOwningOrganizer(event.organizerId, user)) {
            throw new ForbiddenException('You are not authorised to update this event');
        }

        // A transformed DTO has an own property for every declared field; the ones
        // the request did not send are undefined and must not reach the document.
        let changes: Record<string, any> = Object.fromEntries(
            Object.entries(updateDto).filter(([, value]) => value !== undefined),
        );

        // Prevent revoking an approved event if it has bookings
        if (
            changes.status &&
            (event.status === 'approved'
                ? changes.status !== 'approved'
                : event.reapprovalPending && changes.status === 'declined')
        ) {
            const bookingCount = await this.bookingModel.countDocuments({ eventId: event._id } as any);
            if (bookingCount > 0) {
                throw new BadRequestException(
                    `Cannot revoke event with ${bookingCount} existing booking(s). Please cancel all bookings first.`
                );
            }
        }

        if (changes.venue !== undefined && changes.location === undefined) {
            changes.location = changes.venue;
        }
        delete changes.venue;

        if (changes.imageUrl !== undefined) {
            changes.image = changes.imageUrl;
            delete changes.imageUrl;
        }
        if (changes.image !== undefined) {
            const unchanged = changes.image === event.image ||
                String(changes.image).startsWith(`/api/v1/event/${event._id}/image`);
            if (unchanged) delete changes.image;
            else assertImageReference(changes.image);
        }

        if (changes.status !== undefined) {
            changes.status = String(changes.status).toLowerCase();
            if (!EVENT_STATUSES.includes(changes.status)) {
                throw new BadRequestException('Invalid event status');
            }
        }

        const protectedFields = ['organizerId', 'bookedSeats', 'remainingTickets', 'otp', 'otpExpires'];
        const attemptedProtectedField = protectedFields.find(field => changes[field] !== undefined);
        if (attemptedProtectedField) {
            throw new ForbiddenException(`Event field ${attemptedProtectedField} is managed by the server`);
        }
        if (changes.status !== undefined && !isAdmin) {
            throw new ForbiddenException('Only admins can change event approval status');
        }

        const allowedFields = new Set([
            'title', 'description', 'date', 'startTime', 'endTime', 'cancellationDeadline',
            'location', 'category', 'ticketPrice', 'totalTickets', 'image', 'theater',
            'hasTheaterSeating', 'requiresOrganizerApproval', 'paymentDeadlineMinutes',
            'seatHoldDeadlineMinutes', 'seatPricing', 'seatConfig', 'preBookedSeats', 'status',
        ]);
        changes = Object.fromEntries(
            Object.entries(changes).filter(([field]) => allowedFields.has(field)),
        );

        if (changes.hasTheaterSeating !== undefined) {
            changes.hasTheaterSeating =
                changes.hasTheaterSeating === 'true' ||
                changes.hasTheaterSeating === true;
        }

        if (changes.requiresOrganizerApproval !== undefined) {
            changes.requiresOrganizerApproval = this.normalizeBoolean(
                changes.requiresOrganizerApproval,
                true,
            );
        }

        if (changes.paymentDeadlineMinutes !== undefined) {
            changes.paymentDeadlineMinutes = this.normalizePaymentDeadlineMinutes(
                changes.paymentDeadlineMinutes,
            );
        }

        if (changes.seatHoldDeadlineMinutes !== undefined) {
            changes.seatHoldDeadlineMinutes = this.normalizeSeatHoldDeadlineMinutes(
                changes.seatHoldDeadlineMinutes,
            );
        }

        if (changes.ticketPrice !== undefined) {
            changes.ticketPrice = Number(changes.ticketPrice) || 0;
        }

        if (changes.totalTickets !== undefined) {
            changes.totalTickets = Number(changes.totalTickets) || 0;
        }

        if (changes.seatPricing !== undefined) {
            changes.seatPricing = this.normalizeSeatPricing(changes.seatPricing);
        }

        if (changes.seatConfig !== undefined) {
            changes.seatConfig = this.normalizeSeatConfig(changes.seatConfig);
        }

        // The edit form works in calendar days: the same day is not a new date.
        if (
            typeof changes.date === 'string' &&
            /^\d{4}-\d{2}-\d{2}$/.test(changes.date) &&
            event.date?.toISOString().slice(0, 10) === changes.date
        ) {
            delete changes.date;
        }

        const wasSeated = Boolean(event.hasTheaterSeating);
        const seated: boolean = changes.hasTheaterSeating ?? wasSeated;
        const oldTheater = event.theater ? String(event.theater) : null;
        const newTheater: string | null = seated
            ? (changes.theater !== undefined ? String(changes.theater) : oldTheater)
            : null;
        const theaterChanged = seated !== wasSeated || (seated && newTheater !== oldTheater);
        delete changes.theater;
        if (theaterChanged) {
            changes.theater = newTheater;
            // Seat types and reservations are positions in the previous theater.
            if (changes.seatConfig === undefined) changes.seatConfig = [];
        }

        // undefined leaves organizer reservations alone; an array replaces them.
        let reserved: SeatPosition[] | undefined;
        if (changes.preBookedSeats !== undefined) {
            reserved = seated ? this.normalizeSeatPositions(changes.preBookedSeats) : [];
            delete changes.preBookedSeats;
        } else if (theaterChanged) {
            reserved = [];
        }

        const ledger: any[] = event.bookedSeats || [];
        const taken = ledger.filter(isTakenSeat);
        if (theaterChanged) {
            if (taken.length > 0) {
                throw new ConflictException(
                    'The theater cannot be changed while seats of this event are held or booked',
                );
            }
            if (!wasSeated && await this.bookingModel.exists({
                eventId: event._id, status: { $in: ['pending', 'confirmed'] },
            } as any)) {
                throw new ConflictException(
                    'Seating cannot be changed while this event has pending or confirmed bookings',
                );
            }
        }
        if (reserved?.length) {
            const takenKeys = new Set(taken.map(seatKey));
            const overlapping = reserved.filter(seat => takenKeys.has(seatKey(seat)));
            if (overlapping.length > 0) {
                throw new ConflictException(
                    `These seats are already held or booked: ${overlapping.map(seatKey).join(', ')}`,
                );
            }
        }
        if (seated && (theaterChanged || reserved?.length)) {
            const theater = await this.findTheaterForSeating(newTheater);
            if (reserved?.length) {
                // Reservations that already exist stay valid even if the layout moved on.
                const existing = theaterChanged
                    ? new Set<string>()
                    : new Set(ledger.filter(seat => !isTakenSeat(seat)).map(seatKey));
                this.assertSeatsInLayout(theater, reserved.filter(seat => !existing.has(seatKey(seat))));
            }
        }

        // Cast and validate through the schema, then write only the changed paths.
        const before: any = event.toObject();
        event.set(changes);
        try {
            await event.validate(Object.keys(changes));
        } catch (err: any) {
            if (err?.name === 'ValidationError' || err?.name === 'CastError') {
                throw new BadRequestException(err.message);
            }
            throw err;
        }
        const after: any = event.toObject();

        const needsReapproval = !!user && !isAdmin &&
            (theaterChanged || this.changesReviewedDetails(before, after));

        // bookedSeats and remainingTickets move with every hold and booking, so they are
        // computed by MongoDB from the stored values, in the same write as the edit.
        const filter: Record<string, any> = {
            _id: event._id,
            hasTheaterSeating: wasSeated ? true : { $ne: true },
        };
        const pipeline: any[] = [];
        const storedSeats = { $ifNull: ['$bookedSeats', []] };
        const newTotal = changes.totalTickets !== undefined ? after.totalTickets : '$totalTickets';
        const totalChanged = changes.totalTickets !== undefined && after.totalTickets !== before.totalTickets;

        if (theaterChanged) {
            filter.theater = before.theater ?? null;
            filter.bookedSeats = { $not: { $elemMatch: takenSeatFilter } };
        } else if (reserved?.length) {
            filter.bookedSeats = { $not: { $elemMatch: {
                $and: [{ $or: reserved }, takenSeatFilter],
            } } };
        }

        const ownedSeat = { $or: [
            { $ne: [{ $ifNull: ['$$seat.bookingId', null] }, null] },
            { $ne: [{ $ifNull: ['$$seat.holdId', null] }, null] },
        ] };
        const takenSeats = { $filter: { input: storedSeats, as: 'seat', cond: ownedSeat } };

        if (seated) {
            const occupiedAfter = reserved !== undefined
                ? { $add: [{ $size: takenSeats }, reserved.length] }
                : { $size: storedSeats };
            if (totalChanged || reserved?.length) {
                filter.$expr = { $or: [
                    { $lte: [occupiedAfter, newTotal] },
                    // Events that were already over capacity can still be edited.
                    { $and: [
                        { $lte: [occupiedAfter, { $size: storedSeats }] },
                        { $gte: [newTotal, '$totalTickets'] },
                    ] },
                ] };
            }
            if (reserved !== undefined) {
                pipeline.push({ $set: { bookedSeats: { $concatArrays: [
                    takenSeats,
                    { $literal: reserved.map(seat => ({ _id: new Types.ObjectId(), ...seat, seatLabel: '' })) },
                ] } } });
            }
            pipeline.push({ $set: {
                remainingTickets: { $max: [0, { $subtract: [newTotal, { $size: { $ifNull: ['$bookedSeats', []] } }] }] },
            } });
        } else if (wasSeated) {
            pipeline.push({ $set: { bookedSeats: { $literal: [] }, remainingTickets: newTotal } });
        } else if (totalChanged) {
            const adjusted = { $add: ['$remainingTickets', { $subtract: [newTotal, '$totalTickets'] }] };
            filter.$expr = { $gte: [adjusted, 0] };
            pipeline.push({ $set: { remainingTickets: adjusted } });
        }

        const fields: Record<string, any> = {};
        for (const key of Object.keys(changes)) {
            fields[key] = { $literal: after[key] ?? null };
        }
        if (needsReapproval) {
            // Decided against the stored status, in case it was approved meanwhile.
            fields.status = { $cond: [{ $eq: ['$status', 'approved'] }, 'pending', '$status'] };
            fields.reapprovalPending = {
                $cond: [{ $eq: ['$status', 'approved'] }, true, { $ifNull: ['$reapprovalPending', false] }],
            };
        } else if (changes.status === 'approved' || changes.status === 'declined') {
            fields.reapprovalPending = false;
        }
        fields.updatedAt = new Date();
        pipeline.push({ $set: fields });

        const updated = await this.eventModel
            .findOneAndUpdate(filter as any, pipeline, { returnDocument: 'after', updatePipeline: true })
            .select('-otp -otpExpires')
            .exec();
        if (updated) return updated;

        const current = await this.eventModel.findById(event._id).select('bookedSeats').lean().exec();
        if (!current) {
            throw new NotFoundException('Event not found');
        }
        const takenNow = (current.bookedSeats || []).filter(isTakenSeat);
        const takenKeys = new Set(takenNow.map(seatKey));
        if ((theaterChanged && takenNow.length > 0) || reserved?.some(seat => takenKeys.has(seatKey(seat)))) {
            throw new ConflictException('Some of these seats were just held or booked. Reload and try again.');
        }
        if (filter.$expr) {
            throw new BadRequestException(
                'Total tickets cannot be lower than the number of tickets already sold, held or reserved',
            );
        }
        throw new ConflictException('The event was changed by another request. Reload and try again.');
    }

    /** Whether the edit changes anything an admin looked at when approving the event. */
    private changesReviewedDetails(before: any, after: any): boolean {
        for (const field of ['title', 'description', 'location', 'startTime']) {
            if (String(before[field] ?? '') !== String(after[field] ?? '')) return true;
        }
        const time = (value: any) => (value ? new Date(value).getTime() : null);
        if (time(before.date) !== time(after.date)) return true;
        if (Number(before.ticketPrice || 0) !== Number(after.ticketPrice || 0)) return true;

        // A seat type with no stored price is sold at ticketPrice.
        const priceOf = (doc: any, type: string) => Number(
            (doc.seatPricing || []).find((p: any) => p.seatType === type)?.price ?? (doc.ticketPrice || 0),
        );
        return PRICED_SEAT_TYPES.some(type => priceOf(before, type) !== priceOf(after, type));
    }

    private parseArrayField(value: any, fieldName: string): any[] {
        if (value === undefined || value === null || value === '') {
            return [];
        }

        if (typeof value === 'string') {
            try {
                const parsed = JSON.parse(value);
                if (!Array.isArray(parsed)) {
                    throw new Error();
                }
                return parsed;
            } catch {
                throw new BadRequestException(`Invalid ${fieldName}`);
            }
        }

        if (!Array.isArray(value)) {
            throw new BadRequestException(`Invalid ${fieldName}`);
        }

        return value;
    }

    private normalizeSeatPricing(value: any): any[] {
        return this.parseArrayField(value, 'seatPricing')
            .filter((item: any) => PRICED_SEAT_TYPES.includes(String(item?.seatType || '').toLowerCase()))
            .map((item: any) => ({
                seatType: String(item.seatType).toLowerCase(),
                price: Number(item.price) || 0,
            }));
    }

    private normalizeSeatConfig(value: any): any[] {
        return this.parseArrayField(value, 'seatConfig').map((item: any) => ({
            row: item.row,
            seatNumber: Number(item.seatNumber),
            section: item.section || 'main',
            seatType: String(item.seatType || 'standard').toLowerCase(),
            seatLabel: item.seatLabel || '',
        }));
    }

    private normalizeBoolean(value: any, defaultValue: boolean): boolean {
        if (value === undefined || value === null || value === '') {
            return defaultValue;
        }
        if (typeof value === 'boolean') {
            return value;
        }
        const normalized = String(value).trim().toLowerCase();
        if (['true', '1', 'yes', 'on'].includes(normalized)) {
            return true;
        }
        if (['false', '0', 'no', 'off'].includes(normalized)) {
            return false;
        }
        return defaultValue;
    }

    private normalizePaymentDeadlineMinutes(value: any): number {
        const minutes = Number(value);
        if (!Number.isFinite(minutes)) {
            return DEFAULT_PAYMENT_DEADLINE_MINUTES;
        }
        return Math.min(
            MAX_PAYMENT_DEADLINE_MINUTES,
            Math.max(MIN_PAYMENT_DEADLINE_MINUTES, Math.floor(minutes)),
        );
    }

    private normalizeSeatHoldDeadlineMinutes(value: any): number {
        const minutes = Number(value);
        if (!Number.isFinite(minutes)) {
            return DEFAULT_SEAT_HOLD_DEADLINE_MINUTES;
        }
        return Math.min(
            MAX_SEAT_HOLD_DEADLINE_MINUTES,
            Math.max(MIN_PAYMENT_DEADLINE_MINUTES, Math.floor(minutes)),
        );
    }

    private async saveEvent(event: EventDocument): Promise<EventDocument> {
        try {
            this.syncTheaterRemainingTickets(event);
            return await event.save();
        } catch (err: any) {
            if (err?.name === 'ValidationError' || err?.name === 'CastError') {
                throw new BadRequestException(err.message);
            }
            throw err;
        }
    }

    private syncTheaterRemainingTickets(event: EventDocument): void {
        if (!event.hasTheaterSeating) {
            return;
        }

        const totalTickets = Number(event.totalTickets || 0);
        const bookedSeatsCount = Array.isArray(event.bookedSeats)
            ? event.bookedSeats.length
            : 0;

        event.remainingTickets = Math.max(0, totalTickets - bookedSeatsCount);
    }

    async requestDeletionOTP(id: string, user: any): Promise<void> {
        const event = await this.eventModel.findById(id).exec();
        if (!event) {
            throw new NotFoundException('Event not found');
        }

        // Only admin can delete approved events
        if (user.role !== 'System Admin') {
            throw new ForbiddenException('Only admins can delete approved events');
        }

        if (event.status !== 'approved' && !event.reapprovalPending) {
            throw new BadRequestException(
                'OTP verification is only required for approved events',
            );
        }

        const secret = this.config.getOrThrow<string>('JWT_SECRET');
        const tooMany = () => new HttpException('Wait before requesting another code', HttpStatus.TOO_MANY_REQUESTS);
        if (!(await this.eventModel.exists({ _id: event._id, ...canIssueOtp() }))) throw tooMany();
        if (!(await takeOtpAllowance(this.otpLimitModel, secret, 'issues', 'delete-event', String(user._id)))) {
            throw tooMany();
        }

        const context = ['delete-event', id, String(user._id)];
        const challenge = newOtp(secret, context);
        const updated = await this.eventModel.updateOne(
            { _id: event._id, status: event.status, ...canIssueOtp() },
            { $set: challenge.fields },
        );
        if (updated.modifiedCount !== 1) throw tooMany();
        await this.mailService.sendVerificationOTP(user.email, challenge.code);
    }

    async verifyDeletionOTP(id: string, otp: string, user: any): Promise<void> {
        const event = await this.eventModel.findById(id).exec();
        if (!event) {
            throw new NotFoundException('Event not found');
        }

        if (user?.role !== UserRole.ADMIN) {
            throw new ForbiddenException('Only admins can verify event deletion OTPs');
        }

        const secret = this.config.getOrThrow<string>('JWT_SECRET');
        if (!(await takeOtpAllowance(this.otpLimitModel, secret, 'failures', 'delete-event', String(user._id)))) {
            throw new BadRequestException('Invalid or expired OTP');
        }

        if (event.status !== 'approved' && !event.reapprovalPending) {
            throw new BadRequestException('Invalid or expired OTP');
        }
        const claim = { _id: event._id, status: event.status, ...unusedOtp(event.otp) };
        const context = ['delete-event', id, String(user._id)];
        if (!otpMatches(secret, context, event.otp || '', otp)) {
            if (event.otp) await this.eventModel.updateOne(claim, { $inc: { otpAttempts: 1 } });
            throw new BadRequestException('Invalid or expired OTP');
        }
        if (await this.eventModel.exists(claim)) {
            await clearOtpFailures(this.otpLimitModel, secret, 'delete-event', String(user._id));
        }

        // Check for existing bookings before deletion
        const bookingCount = await this.bookingModel.countDocuments({ eventId: event._id } as any);
        if (bookingCount > 0) {
            throw new BadRequestException(
                `Cannot delete event with ${bookingCount} existing booking(s). Please cancel all bookings first.`
            );
        }

        const deleted = await this.eventModel.deleteOne(claim).exec();
        if (deleted.deletedCount !== 1) throw new BadRequestException('Invalid or expired OTP');
    }

    async delete(id: string, user?: any): Promise<void> {
        const event = await this.eventModel.findById(id).exec();
        if (!event) {
            throw new NotFoundException('Event not found');
        }

        // Only the event organizer or an admin can delete the event
        if (user && user.role !== UserRole.ADMIN && !this.isOwningOrganizer(event.organizerId, user)) {
            throw new ForbiddenException('You are not authorised to delete this event');
        }

        if (event.status === 'approved' || event.reapprovalPending) {
            throw new BadRequestException(
                'Approved events require OTP verification. Please use the OTP verification endpoint.',
            );
        }

        // Check for existing bookings before deletion
        const bookingCount = await this.bookingModel.countDocuments({ eventId: event._id } as any);
        if (bookingCount > 0) {
            throw new BadRequestException(
                `Cannot delete event with ${bookingCount} existing booking(s). Please cancel all bookings first.`
            );
        }

        await this.bookingModel.deleteMany({ eventId: event._id } as any).exec();
        await this.eventModel.deleteOne({ _id: event._id }).exec();
    }

    async findByOrganizer(organizerId: string): Promise<EventDocument[]> {
        return this.eventModel.find({ organizerId } as any).select('-otp -otpExpires -otpAttempts').exec();
    }

    async getOrganizerAnalytics(organizerId: string): Promise<any> {
        const events = await this.eventModel.find({ organizerId } as any).exec();

        if (events.length === 0) {
            return {
                totalEvents: 0,
                totalRevenue: 0,
                averageSoldPercentage: '0.00',
                events: [],
            };
        }

        const confirmedBookings = await this.bookingModel.aggregate([
            { $match: { eventId: { $in: events.map(event => event._id) }, status: 'confirmed' } },
            { $group: { _id: '$eventId', ticketsSold: { $sum: '$numberOfTickets' }, revenue: { $sum: '$totalPrice' } } },
        ]).exec();
        const totalsByEvent = new Map(confirmedBookings.map(total => [String(total._id), total]));

        const analytics = events.map((event) => {
            const totals = totalsByEvent.get(String(event._id));
            const ticketsSold = totals?.ticketsSold || 0;
            const percentageSold =
                event.totalTickets > 0
                    ? (ticketsSold / event.totalTickets) * 100
                    : 0;

            const revenue = totals?.revenue || 0;

            return {
                eventId: event._id,
                eventTitle: event.title,
                totalTickets: event.totalTickets,
                ticketsSold: ticketsSold,
                ticketsAvailable: event.remainingTickets,
                percentageSold: percentageSold.toFixed(2),
                revenue,
            };
        });

        const totalRevenue = analytics.reduce((sum, item) => sum + item.revenue, 0);
        const averageSoldPercentage =
            analytics.reduce((sum, item) => sum + parseFloat(item.percentageSold), 0) /
            analytics.length;

        return {
            totalEvents: analytics.length,
            totalRevenue: totalRevenue,
            averageSoldPercentage: averageSoldPercentage.toFixed(2),
            events: analytics.sort((a, b) => parseFloat(b.percentageSold) - parseFloat(a.percentageSold)),
        };
    }
}
