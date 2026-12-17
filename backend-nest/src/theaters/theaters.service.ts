import { Injectable, NotFoundException, BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Error as MongooseError, Model } from 'mongoose';
import { Theater, TheaterDocument } from './schemas/theater.schema';
import { UserRole } from '../users/schemas/user.schema';
import { assertImageReference } from '../config/image-data';
import { isSellableSeat, reconcileRowLabels, seatKey } from './seat-layout';

// Event dates are stored as a calendar day, so a show is treated as not ended
// until well into the night that follows it.
const EVENT_END_GRACE_MS = 36 * 60 * 60_000;

function definedOnly<T extends object>(value: T): Partial<T> {
    return Object.fromEntries(
        Object.entries(value).filter(([, entry]) => entry !== undefined),
    ) as Partial<T>;
}

@Injectable()
export class TheatersService {
    constructor(
        @InjectModel(Theater.name) private theaterModel: Model<TheaterDocument>,
        @InjectModel('Event') private eventModel: Model<any>,
    ) { }

    async getTheaterForEvent(theaterId: string, eventId: string): Promise<any> {
        const theater = await this.theaterModel.findById(theaterId).exec();
        if (!theater) {
            throw new NotFoundException('Theater not found');
        }

        const event = await this.eventModel
            .findById(eventId)
            .select('bookedSeats seatPricing hasTheaterSeating')
            .exec();

        if (!event) {
            throw new NotFoundException('Event not found');
        }

        const bookedSeatsMap = new Map();
        event.bookedSeats.forEach((seat: any) => {
            const key = `${seat.section}-${seat.row}-${seat.seatNumber}`;
            bookedSeatsMap.set(key, seat.bookingId);
        });

        return {
            theater,
            bookedSeats: event.bookedSeats,
            seatPricing: event.seatPricing,
            bookedSeatsMap: Object.fromEntries(bookedSeatsMap),
        };
    }

    async create(createTheaterDto: any, userId: string): Promise<TheaterDocument> {
        const { name, description, layout, seatConfig, image } = createTheaterDto;
        assertImageReference(image);

        if (!name || !layout?.mainFloor?.rows || !layout?.mainFloor?.seatsPerRow) {
            throw new BadRequestException('Name, rows, and seatsPerRow are required');
        }

        try {
            const mainFloor = layout.mainFloor || { rows: 0, seatsPerRow: 0, aislePositions: [], rowLabels: [] };
            const balcony = layout.balcony || { rows: 0, seatsPerRow: 0, aislePositions: [], rowLabels: [] };

            const theater = new this.theaterModel({
                name,
                description,
                createdBy: userId,
                layout: {
                    stage: layout.stage || { position: 'top', width: 80, height: 15 },
                    mainFloor: {
                        rows: mainFloor.rows,
                        seatsPerRow: mainFloor.seatsPerRow,
                        aislePositions: mainFloor.aislePositions || [],
                        rowLabels: reconcileRowLabels(mainFloor.rowLabels, mainFloor.rows, 'main'),
                    },
                    hasBalcony: layout.hasBalcony || false,
                    balcony: layout.hasBalcony
                        ? {
                            rows: balcony.rows || 0,
                            seatsPerRow: balcony.seatsPerRow || 0,
                            aislePositions: balcony.aislePositions || [],
                            rowLabels: reconcileRowLabels(balcony.rowLabels, balcony.rows || 0, 'balcony'),
                        }
                        : { rows: 0, seatsPerRow: 0, aislePositions: [], rowLabels: [] },
                    removedSeats: layout.removedSeats || [],
                    disabledSeats: layout.disabledSeats || [],
                    hCorridors: layout.hCorridors || {},
                    vCorridors: layout.vCorridors || {},
                    seatCategories: layout.seatCategories || {},
                    labels: layout.labels || [],
                },
                seatConfig: seatConfig || [],
                image,
            });

            return await theater.save();
        } catch (error) {
            if (error instanceof MongooseError.ValidationError) {
                throw new BadRequestException(
                    Object.values(error.errors).map((e: any) => e.message).join('; ')
                );
            }
            throw error;
        }
    }

    async findAll(activeOnly = false): Promise<TheaterDocument[]> {
        const filter: any = {};
        if (activeOnly) {
            filter.isActive = true;
        }
        return this.theaterModel
            .find(filter)
            .populate('createdBy', 'name')
            .sort({ createdAt: -1 })
            .exec();
    }

    async findOne(id: string): Promise<TheaterDocument> {
        const theater = await this.theaterModel
            .findById(id)
            .populate('createdBy', 'name')
            .exec();
        if (!theater) {
            throw new NotFoundException('Theater not found');
        }
        return theater;
    }

    private assertTheaterManager(user: any): void {
        if (user?.role !== UserRole.ADMIN) {
            throw new ForbiddenException('Only an admin can modify theaters');
        }
    }

    private async assertSeatsInUseRemain(id: string, before: any, after: any): Promise<void> {
        const events = await this.eventModel
            .find({
                theater: id,
                hasTheaterSeating: true,
                status: { $in: ['approved', 'pending'] },
                date: { $gte: new Date(Date.now() - EVENT_END_GRACE_MS) },
            })
            .select('bookedSeats')
            .lean()
            .exec();

        const lost = new Set<string>();
        for (const event of events) {
            for (const seat of (event as any).bookedSeats || []) {
                if (isSellableSeat(before, seat) && !isSellableSeat(after, seat)) {
                    lost.add(seatKey(seat));
                }
            }
        }
        if (lost.size > 0) {
            const listed = [...lost].slice(0, 10).join(', ');
            throw new ConflictException(
                `This change would remove or disable ${lost.size} seat(s) that are held, booked or reserved for an upcoming event (${listed}${lost.size > 10 ? ', ...' : ''}). Keep those seats in the layout or free them first.`,
            );
        }
    }

    async update(id: string, updateDto: any, user: any): Promise<TheaterDocument> {
        const theater = await this.theaterModel.findById(id).exec();
        if (!theater) {
            throw new NotFoundException('Theater not found');
        }
        this.assertTheaterManager(user);

        const before: any = theater.toObject();
        const { name, description, layout, seatConfig, isActive, image } = updateDto;
        if (image !== theater.image) assertImageReference(image);

        if (name) theater.name = name;
        if (description !== undefined) theater.description = description;
        if (isActive !== undefined) theater.isActive = isActive;
        if (image !== undefined) theater.image = image;

        if (layout) {
            // Merge from plain objects: request DTOs carry unset fields as undefined.
            if (layout.stage) {
                theater.set('layout.stage', { ...before.layout.stage, ...definedOnly(layout.stage) });
            }
            if (layout.mainFloor) {
                const floor: any = { ...before.layout.mainFloor, ...definedOnly(layout.mainFloor) };
                floor.rowLabels = reconcileRowLabels(floor.rowLabels, floor.rows, 'main');
                theater.set('layout.mainFloor', floor);
            }
            if (layout.hasBalcony !== undefined) {
                theater.layout.hasBalcony = layout.hasBalcony;
            }
            if (layout.balcony) {
                const floor: any = { ...before.layout.balcony, ...definedOnly(layout.balcony) };
                floor.rowLabels = reconcileRowLabels(floor.rowLabels, floor.rows, 'balcony');
                theater.set('layout.balcony', floor);
            }

            if (layout.removedSeats !== undefined)
                theater.layout.removedSeats = layout.removedSeats;
            if (layout.disabledSeats !== undefined)
                theater.layout.disabledSeats = layout.disabledSeats;
            if (layout.hCorridors !== undefined)
                theater.layout.hCorridors = layout.hCorridors;
            if (layout.vCorridors !== undefined)
                theater.layout.vCorridors = layout.vCorridors;
            if (layout.seatCategories !== undefined)
                theater.layout.seatCategories = layout.seatCategories;
            if (layout.labels !== undefined) theater.layout.labels = layout.labels;

            theater.markModified('layout.hCorridors');
            theater.markModified('layout.vCorridors');
            theater.markModified('layout.seatCategories');
            theater.markModified('layout.labels');
        }

        if (seatConfig) {
            theater.seatConfig = seatConfig;
        }

        if (layout || seatConfig) {
            await this.assertSeatsInUseRemain(id, before, theater.toObject());
        }

        try {
            const updatedTheater = await theater.save();
            return updatedTheater;
        } catch (error) {
            if (error instanceof MongooseError.ValidationError) {
                throw new BadRequestException(
                    Object.values(error.errors).map((e: any) => e.message).join('; ')
                );
            }
            throw error;
        }
    }

    async hardDelete(id: string, user: any): Promise<void> {
        const theater = await this.theaterModel.findById(id).exec();
        if (!theater) {
            throw new NotFoundException('Theater not found');
        }
        this.assertTheaterManager(user);

        // Check if any events are using this theater
        const eventsUsingTheater = await this.eventModel.countDocuments({ theater: id }).exec();

        if (eventsUsingTheater > 0) {
            throw new BadRequestException(
                `Cannot delete theater. ${eventsUsingTheater} event(s) are using this theater. Please remove or reassign those events first.`
            );
        }

        // Permanently delete the theater
        await this.theaterModel.findByIdAndDelete(id).exec();
    }

    async updateSeatConfig(id: string, seatConfig: any[], user: any): Promise<TheaterDocument> {
        const theater = await this.theaterModel.findById(id).exec();
        if (!theater) {
            throw new NotFoundException('Theater not found');
        }
        this.assertTheaterManager(user);

        const before: any = theater.toObject();
        const merged: any[] = [...(before.seatConfig || [])];
        seatConfig.forEach((newSeat) => {
            const changes = definedOnly(newSeat);
            const existingIndex = merged.findIndex(
                (s) =>
                    s.row === newSeat.row &&
                    s.seatNumber === newSeat.seatNumber &&
                    (s.section || 'main') === (newSeat.section || 'main'),
            );

            if (existingIndex >= 0) {
                merged[existingIndex] = { ...merged[existingIndex], ...changes };
            } else {
                merged.push(changes);
            }
        });
        theater.set('seatConfig', merged);
        await this.assertSeatsInUseRemain(id, before, theater.toObject());

        return theater.save();
    }
}
