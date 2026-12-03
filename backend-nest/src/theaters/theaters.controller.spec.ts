import { TheatersController } from './theaters.controller';
import { TheatersService } from './theaters.service';

describe('TheatersController', () => {
  it('forwards the active-only filter to the service', async () => {
    const findAll = jest.fn().mockResolvedValue([]);
    const controller = new TheatersController({ findAll } as unknown as TheatersService);
    await expect(controller.findAll('true')).resolves.toEqual({ success: true, data: [], count: 0 });
    expect(findAll).toHaveBeenCalledWith(true);
  });
});
