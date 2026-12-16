import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeStartupLog } from './azure-startup-diagnostics.mjs';

test('reports configuration failures without exposing unrelated log contents', () => {
  const summary = summarizeStartupLog('Invalid environment settings: JWT_SECRET (string.min), CORS_ORIGINS (any.required)\nFAKE_TOKEN=do-not-output-this\nmongodb://private-fixture\nA_SECRET_NAME (any.required)');
  assert.deepEqual(summary.invalidSettings, ['CORS_ORIGINS (any.required)', 'JWT_SECRET (string.min)']);
  assert.ok(!JSON.stringify(summary).includes('do-not-output-this'));
  assert.ok(!JSON.stringify(summary).includes('private-fixture'));
  assert.ok(!JSON.stringify(summary).includes('A_SECRET_NAME'));
});

test('distinguishes startup, missing entry point, and database failure', () => {
  assert.equal(summarizeStartupLog('Nest application successfully started').applicationStarted, true);
  assert.equal(summarizeStartupLog("Cannot find module '/home/site/wwwroot/dist/main.js'").missingEntryPoint, true);
  assert.equal(summarizeStartupLog('MongooseServerSelectionError').mongoConnectionFailure, true);
});
