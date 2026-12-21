import {
    Controller,
    Get,
    Post,
    Put,
    Delete,
    Body,
    Param,
    UseGuards,
    Req,
    HttpCode,
    HttpStatus,
    ForbiddenException,
    Res,
    StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';
import { OptionalSessionGuard } from '../auth/session';
import { EventsService } from './events.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../users/schemas/user.schema';
import { EventFieldsDto, TarallayHistoryDto, UpdateEventDto, VerifyDeletionDto } from './event.dto';
import { Throttle } from '@nestjs/throttler';

@Controller('api/v1/event')
export class EventsController {
    constructor(private readonly eventsService: EventsService) { }

    @Post()
    @UseGuards(JwtAuthGuard)
    async create(
        @Body() createDto: EventFieldsDto,
        @Req() req: any,
    ) {
        // Image is expected to be sent as base64 string in createDto.image
        const data = await this.eventsService.create(createDto, req.user._id, req.user.role);
        return { success: true, data };
    }

    @Get('approved')
    async findAllApproved() {
        const data = await this.eventsService.findAllApproved();
        return { success: true, data };
    }

    @Get('tarallay-history')
    async findTarallayHistory() {
        const data = await this.eventsService.findTarallayHistory();
        return { success: true, data };
    }

    @Get('scannable')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.SCANNER, UserRole.ADMIN)
    async findScannable() {
        const data = await this.eventsService.findScannable();
        return { success: true, data };
    }

    @Get('all')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN)
    async findAll() {
        const data = await this.eventsService.findAll();
        return { success: true, data };
    }

    @Get('organizer/my-events')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ORGANIZER, UserRole.ADMIN)
    async getMyEvents(@Req() req: any) {
        const data = await this.eventsService.findByOrganizer(req.user._id);
        return { success: true, data };
    }

    @Get('organizer/:id/events')
    @UseGuards(JwtAuthGuard)
    async getOrganizerEventsById(@Param('id') id: string, @Req() req: any) {
        const isSelf = req.user.role === UserRole.ORGANIZER && String(req.user._id) === id;
        if (req.user.role !== UserRole.ADMIN && !isSelf) {
            throw new ForbiddenException('You are not authorised to view these events');
        }
        const data = await this.eventsService.findByOrganizer(id);
        return { success: true, data };
    }

    @Get('organizer/analytics')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ORGANIZER, UserRole.ADMIN)
    async getOrganizerAnalytics(@Req() req: any) {
        const data = await this.eventsService.getOrganizerAnalytics(req.user._id);
        return { success: true, data };
    }

    @Get(':id/image')
    async findImage(@Param('id') id: string, @Res({ passthrough: true }) res: Response) {
        const { type, bytes } = await this.eventsService.findImage(id);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        return new StreamableFile(bytes, { type, length: bytes.length });
    }

    @Get(':id/reserved-seats')
    @UseGuards(JwtAuthGuard)
    async findReservedSeats(@Param('id') id: string, @Req() req: any) {
        const data = await this.eventsService.findReservedSeats(id, req.user);
        return { success: true, data };
    }

    @Get(':id')
    @UseGuards(OptionalSessionGuard)
    async findOne(@Param('id') id: string, @Req() req: any) {
        const data = await this.eventsService.findOne(id, req.user || undefined);
        return { success: true, data };
    }

    @Put(':id')
    @UseGuards(JwtAuthGuard)
    async update(
        @Param('id') id: string,
        @Body() updateDto: UpdateEventDto,
        @Req() req: any,
    ) {
        // Image is expected to be sent as base64 string in updateDto.image
        const data = await this.eventsService.update(id, updateDto, req.user);
        return { success: true, data };
    }

    @Put(':id/tarallay-history')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles(UserRole.ADMIN)
    async setTarallayHistory(@Param('id') id: string, @Body() { tarallayHistory }: TarallayHistoryDto) {
        const data = await this.eventsService.setTarallayHistory(id, tarallayHistory);
        return { success: true, data };
    }

    @Post(':id/request-deletion-otp')
    @UseGuards(JwtAuthGuard)
    @HttpCode(HttpStatus.OK)
    @Throttle({ default: { limit: 5, ttl: 60_000 } })
    async requestDeletionOTP(@Param('id') id: string, @Req() req: any) {
        await this.eventsService.requestDeletionOTP(id, req.user);
        return { success: true, message: 'OTP sent successfully' };
    }

    @Post('verify-deletion-otp')
    @UseGuards(JwtAuthGuard)
    @HttpCode(HttpStatus.OK)
    @Throttle({ default: { limit: 15, ttl: 60_000 } })
    async verifyDeletionOTP(@Body() { eventId, otp }: VerifyDeletionDto, @Req() req: any) {
        await this.eventsService.verifyDeletionOTP(eventId, otp, req.user);
        return { success: true, message: 'Event deleted successfully' };
    }

    @Delete(':id')
    @UseGuards(JwtAuthGuard)
    async remove(@Param('id') id: string, @Req() req: any) {
        await this.eventsService.delete(id, req.user);
        return { success: true, message: 'Event deleted successfully' };
    }
}
