import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { EventsService } from '../events/events.service';
import { BookingsService } from '../bookings/bookings.service';

describe('UsersController', () => {
  it('uses the public user projection for admin detail requests', async () => {
    const findPublicById = jest.fn().mockResolvedValue({ name: 'Test User' });
    const controller = new UsersController({ findPublicById } as unknown as UsersService,
      {} as EventsService, {} as BookingsService);
    await expect(controller.findOne('fixture-id')).resolves.toEqual({ success: true, data: { name: 'Test User' } });
    expect(findPublicById).toHaveBeenCalledWith('fixture-id');
  });
});
