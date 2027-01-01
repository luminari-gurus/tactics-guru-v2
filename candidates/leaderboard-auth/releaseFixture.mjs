import { randomBytes } from 'node:crypto';

export function staging(options, origin, mailbox) {
  const messages = [];
  options.bindings = {
    RELEASE_ENV: 'staging', RELEASE_SHA: 'a'.repeat(40), APP_ORIGIN: origin, VERSION_METADATA: { id: 'fictional' },
    AUTH_SECRET: options.bindings.FIXTURE_SECRET, CHECKPOINT_KEY: options.bindings.CHECKPOINT_KEY ?? randomBytes(32).toString('hex'),
    MAIL_ENDPOINT: 'https://relay.invalid/send', MAIL_FROM: 'game@example.invalid', MAIL_TOKEN: 'fictional',
    PUBLIC_READS: true,
  };
  delete options.serviceBindings;
  options.queueProducers = { FINISH_QUEUE: 'local' };
  options.queueConsumers = { local: { maxBatchSize: 1, maxBatchTimeout: 0 } };
  options.outboundService = async request => {
    const message = await request.json();
    mailbox?.push({ email: message.to, url: message.text.split('\n')[1] });
    messages.push({ url: request.url, method: request.method, token: request.headers.get('Authorization'), message });
    return new Response(null, { status: 202 });
  };
  return messages;
}
