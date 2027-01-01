import { randomBytes } from 'node:crypto';
export { callbackURL as releaseCallback } from './localFixture.mjs';

export function staging(options, origin) {
  const messages = [];
  options.bindings = {
    RELEASE_ENV: 'staging', RELEASE_SHA: 'a'.repeat(40), APP_ORIGIN: origin, VERSION_METADATA: { id: 'fictional' },
    AUTH_SECRET: options.bindings.FIXTURE_SECRET, CHECKPOINT_KEY: options.bindings.CHECKPOINT_KEY ?? randomBytes(32).toString('hex'),
    BREVO_MODE: 'sandbox', BREVO_SENDER_EMAIL: 'game@example.invalid', BREVO_SENDER_NAME: 'Game', BREVO_API_KEY: 'fictional',
    PUBLIC_READS: true,
  };
  delete options.serviceBindings;
  options.queueProducers = { FINISH_QUEUE: 'local' };
  options.queueConsumers = { local: { maxBatchSize: 1, maxBatchTimeout: 0 } };
  options.outboundService = async request => {
    const message = await request.json();
    messages.push({ url: request.url, method: request.method, key: request.headers.get('api-key'), message });
    return Response.json({ messageId: 'fixture' }, { status: 201 });
  };
  return messages;
}
