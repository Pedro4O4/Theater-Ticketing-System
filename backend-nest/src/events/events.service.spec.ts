import { ConfigService } from '@nestjs/config';
import { Model } from 'mongoose';
import { EventsService } from './events.service';
import { EventDocument } from './schemas/event.schema';
import { BookingDocument } from '../bookings/schemas/booking.schema';
import { MailService } from '../mail/mail.service';
import { UserRole } from '../users/schemas/user.schema';
import { TheaterDocument } from '../theaters/schemas/theater.schema';
import { OtpLimitDocument } from '../auth/otp-limits';

describe('EventsService', () => {
  it('rejects event creation by standard users before touching MongoDB', async () => {
    const service = new EventsService({} as Model<EventDocument>,
      {} as Model<BookingDocument>, {} as MailService, new ConfigService(),
      {} as Model<TheaterDocument>, {} as Model<OtpLimitDocument>);
    await expect(service.create({}, 'fixture-user', UserRole.STANDARD)).rejects.toThrow('Only organizers');
  });

  it('reports a missing event for a history change with a malformed id, without a database call', async () => {
    const eventModel = { findByIdAndUpdate: jest.fn() };
    const service = new EventsService(eventModel as unknown as Model<EventDocument>,
      {} as Model<BookingDocument>, {} as MailService, new ConfigService(),
      {} as Model<TheaterDocument>, {} as Model<OtpLimitDocument>);
    await expect(service.setTarallayHistory('not-an-id', true)).rejects.toThrow('Event not found');
    expect(eventModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });
});
