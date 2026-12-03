import { Model } from 'mongoose';
import { UsersService } from './users.service';
import { UserDocument } from './schemas/user.schema';

describe('UsersService', () => {
  it('omits sensitive authentication fields from the user payload', () => {
    const service = new UsersService({} as Model<UserDocument>);
    const user = { toObject: () => ({ name: 'Test User', password: 'fixture', otp: 'fixture', otpExpires: new Date(), otpAttempts: 2 }) };
    expect(service.toPublicUser(user as UserDocument)).toEqual({ name: 'Test User' });
  });
});
