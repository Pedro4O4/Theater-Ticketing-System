import { EventsController } from './events.controller';
import { EventsService } from './events.service';

describe('EventsController', () => {
  it('uses the approved event listing for public requests', async () => {
    const findAllApproved = jest.fn().mockResolvedValue([]);
    const controller = new EventsController({ findAllApproved } as unknown as EventsService);
    await expect(controller.findAllApproved()).resolves.toEqual({ success: true, data: [] });
    expect(findAllApproved).toHaveBeenCalledTimes(1);
  });

  it('lists the theater team history for public requests', async () => {
    const findTarallayHistory = jest.fn().mockResolvedValue([{ title: 'Play' }]);
    const controller = new EventsController({ findTarallayHistory } as unknown as EventsService);
    await expect(controller.findTarallayHistory()).resolves.toEqual({ success: true, data: [{ title: 'Play' }] });
    expect(findTarallayHistory).toHaveBeenCalledTimes(1);
  });

  it('passes the admin choice for the history flag to the service', async () => {
    const setTarallayHistory = jest.fn().mockResolvedValue({ _id: 'e1', tarallayHistory: true });
    const controller = new EventsController({ setTarallayHistory } as unknown as EventsService);
    await expect(controller.setTarallayHistory('e1', { tarallayHistory: true }))
      .resolves.toEqual({ success: true, data: { _id: 'e1', tarallayHistory: true } });
    expect(setTarallayHistory).toHaveBeenCalledWith('e1', true);
  });
});
