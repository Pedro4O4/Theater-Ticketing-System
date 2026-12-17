import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { EventsService } from './events.service';
import { EventsController } from './events.controller';
import { Event, EventSchema } from './schemas/event.schema';
import { Booking, BookingSchema } from '../bookings/schemas/booking.schema';
import { MailModule } from '../mail/mail.module';
import { Theater, TheaterSchema } from '../theaters/schemas/theater.schema';
import { OtpLimit, OtpLimitSchema } from '../auth/otp-limits';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Event.name, schema: EventSchema },
      { name: Booking.name, schema: BookingSchema },
      { name: Theater.name, schema: TheaterSchema },
      { name: OtpLimit.name, schema: OtpLimitSchema },
    ]),
    MailModule,
  ],
  providers: [EventsService],
  controllers: [EventsController],
  exports: [EventsService],
})
export class EventsModule { }
