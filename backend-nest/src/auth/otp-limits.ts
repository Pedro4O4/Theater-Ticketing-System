import { createHmac } from 'node:crypto';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Model } from 'mongoose';

// Per-account limits that sit on top of the per-code attempt limit: a new code
// resets the code's own counter, but not these.
export const otpDailyLimits = { issues: 10, failures: 20 } as const;
const windowMs = 24 * 60 * 60_000;

export type OtpLimitPurpose = 'register' | 'reset' | 'delete-event';

export type OtpLimitDocument = OtpLimit & Document;

@Schema({ versionKey: false })
export class OtpLimit {
  @Prop({ required: true, unique: true })
  key: string;

  @Prop({ type: [Date], default: [] })
  issues: Date[];

  @Prop({ type: [Date], default: [] })
  failures: Date[];

  @Prop({ expires: 0 })
  expiresAt: Date;
}

export const OtpLimitSchema = SchemaFactory.createForClass(OtpLimit);

function limitKey(secret: string, purpose: OtpLimitPurpose, account: string) {
  // Keyed by a digest, so the collection does not hold email addresses. Rows are
  // created the same way whether or not the address belongs to an account.
  return createHmac('sha256', secret)
    .update(
      JSON.stringify([
        'ticketing-otp-limit-v1',
        purpose,
        account.trim().toLowerCase(),
      ]),
    )
    .digest('hex');
}

/**
 * Atomically records one event of `kind` for the account if fewer than the daily
 * maximum happened in the last 24 hours. Returns false when the limit is reached.
 * Verification attempts are recorded before the code is checked, so parallel
 * requests share the same allowance; a success clears them.
 */
export async function takeOtpAllowance(
  model: Model<OtpLimitDocument>,
  secret: string,
  kind: keyof typeof otpDailyLimits,
  purpose: OtpLimitPurpose,
  account: string,
): Promise<boolean> {
  const key = limitKey(secret, purpose, account);
  const now = new Date();
  const recent = {
    $filter: {
      input: { $ifNull: [`$${kind}`, []] },
      as: 'at',
      cond: { $gt: ['$$at', new Date(now.getTime() - windowMs)] },
    },
  };

  try {
    await model.updateOne(
      { key },
      { $setOnInsert: { key, expiresAt: new Date(now.getTime() + windowMs) } },
      { upsert: true },
    );
  } catch (error) {
    // A concurrent request created the row first.
    if ((error as { code?: number }).code !== 11000) throw error;
  }

  const result = await model.updateOne(
    { key, $expr: { $lt: [{ $size: recent }, otpDailyLimits[kind]] } },
    [
      {
        $set: {
          [kind]: { $concatArrays: [recent, [now]] },
          expiresAt: new Date(now.getTime() + windowMs),
        },
      },
    ],
    { updatePipeline: true },
  );
  return result.modifiedCount === 1;
}

export async function clearOtpFailures(
  model: Model<OtpLimitDocument>,
  secret: string,
  purpose: OtpLimitPurpose,
  account: string,
): Promise<void> {
  await model.updateOne(
    { key: limitKey(secret, purpose, account) },
    { $set: { failures: [] } },
  );
}
