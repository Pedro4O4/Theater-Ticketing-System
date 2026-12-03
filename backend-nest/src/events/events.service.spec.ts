import { ConfigService } from '@nestjs/config';
import { Model } from 'mongoose';
import { EventsService } from './events.service';
import { EventDocument } from './schemas/event.schema';
import { BookingDocument } from '../bookings/schemas/booking.schema';
import { MailService } from '../mail/mail.service';
import { UserRole } from '../users/schemas/user.schema';

describe('EventsService', () => {
  it('rejects event creation by standard users before touching MongoDB', async () => {
    const service = new EventsService({} as Model<EventDocument>,
      {} as Model<BookingDocument>, {} as MailService, new ConfigService());
    await expect(service.create({}, 'fixture-user', UserRole.STANDARD)).rejects.toThrow('Only organizers');
  });
});
