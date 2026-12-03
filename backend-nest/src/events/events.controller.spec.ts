import { EventsController } from './events.controller';
import { EventsService } from './events.service';

describe('EventsController', () => {
  it('uses the approved event listing for public requests', async () => {
    const findAllApproved = jest.fn().mockResolvedValue([]);
    const controller = new EventsController({ findAllApproved } as unknown as EventsService);
    await expect(controller.findAllApproved()).resolves.toEqual({ success: true, data: [] });
    expect(findAllApproved).toHaveBeenCalledTimes(1);
  });
});
