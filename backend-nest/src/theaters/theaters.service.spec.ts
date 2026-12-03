import { Model } from 'mongoose';
import { TheatersService } from './theaters.service';
import { TheaterDocument } from './schemas/theater.schema';
import { EventDocument } from '../events/schemas/event.schema';

describe('TheatersService', () => {
  it('requires a named theater with a main-floor layout', async () => {
    const service = new TheatersService({} as Model<TheaterDocument>, {} as Model<EventDocument>);
    await expect(service.create({}, 'fixture-user')).rejects.toThrow('rows');
  });
});
