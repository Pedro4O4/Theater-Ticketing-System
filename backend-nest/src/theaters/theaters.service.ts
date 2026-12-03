import { Injectable, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Error as MongooseError, Model } from 'mongoose';
import { Theater, TheaterDocument } from './schemas/theater.schema';
import { UserRole } from '../users/schemas/user.schema';
import { assertImageReference } from '../config/image-data';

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
                        rowLabels:
                            mainFloor.rowLabels ||
                            this.generateRowLabels(mainFloor.rows, ''),
                    },
                    hasBalcony: layout.hasBalcony || false,
                    balcony: layout.hasBalcony
                        ? {
                            rows: balcony.rows || 0,
                            seatsPerRow: balcony.seatsPerRow || 0,
                            aislePositions: balcony.aislePositions || [],
                            rowLabels:
                                balcony.rowLabels ||
                                this.generateRowLabels(balcony.rows || 0, 'BALC-'),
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
            .populate('createdBy', 'name email')
            .sort({ createdAt: -1 })
            .exec();
    }

    async findOne(id: string): Promise<TheaterDocument> {
        const theater = await this.theaterModel
            .findById(id)
            .populate('createdBy', 'name email')
            .exec();
        if (!theater) {
            throw new NotFoundException('Theater not found');
        }
        return theater;
    }

    private assertTheaterManager(theater: TheaterDocument, user: any): void {
        const isAdmin = user?.role === UserRole.ADMIN;
        const isCreator = theater.createdBy?.toString() === user?._id?.toString();
        if (!isAdmin && !isCreator) {
            throw new ForbiddenException('Only the theater creator or an admin can modify this theater');
        }
    }

    async update(id: string, updateDto: any, user: any): Promise<TheaterDocument> {
        const theater = await this.theaterModel.findById(id).exec();
        if (!theater) {
            throw new NotFoundException('Theater not found');
        }
        this.assertTheaterManager(theater, user);

        const { name, description, layout, seatConfig, isActive, image } = updateDto;
        assertImageReference(image);

        if (name) theater.name = name;
        if (description !== undefined) theater.description = description;
        if (isActive !== undefined) theater.isActive = isActive;
        if (image !== undefined) theater.image = image;

        if (layout) {
            if (layout.stage) {
                theater.layout.stage = { ...theater.layout.stage, ...layout.stage };
            }
            if (layout.mainFloor) {
                theater.layout.mainFloor = {
                    ...theater.layout.mainFloor,
                    ...layout.mainFloor,
                    rowLabels:
                        layout.mainFloor.rowLabels ||
                        this.generateRowLabels(
                            layout.mainFloor.rows || theater.layout.mainFloor.rows,
                            '',
                        ),
                };
            }
            if (layout.hasBalcony !== undefined) {
                theater.layout.hasBalcony = layout.hasBalcony;
            }
            if (layout.balcony) {
                theater.layout.balcony = {
                    ...theater.layout.balcony,
                    ...layout.balcony,
                    rowLabels:
                        layout.balcony.rowLabels ||
                        this.generateRowLabels(
                            layout.balcony.rows || theater.layout.balcony.rows,
                            'BALC-',
                        ),
                };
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
        this.assertTheaterManager(theater, user);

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
        this.assertTheaterManager(theater, user);

        seatConfig.forEach((newSeat) => {
            const existingIndex = theater.seatConfig.findIndex(
                (s) =>
                    s.row === newSeat.row &&
                    s.seatNumber === newSeat.seatNumber &&
                    s.section === newSeat.section,
            );

            if (existingIndex >= 0) {
                theater.seatConfig[existingIndex] = {
                    ...theater.seatConfig[existingIndex],
                    ...newSeat,
                };
            } else {
                theater.seatConfig.push(newSeat);
            }
        });

        return theater.save();
    }

    private generateRowLabels(count: number, prefix = ''): string[] {
        const labels = [];
        for (let i = 0; i < count; i++) {
            if (i < 26) {
                labels.push(prefix + String.fromCharCode(65 + i));
            } else {
                labels.push(prefix + 'R' + (i + 1));
            }
        }
        return labels;
    }
}
