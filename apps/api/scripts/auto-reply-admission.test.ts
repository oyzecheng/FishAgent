import assert from 'node:assert/strict';
import test from 'node:test';
import { AutoReplyAdmission, AUTO_REPLY_SERVICE_STARTED_AT, xianyuMessageSenderRole } from '../src/auto-reply-admission.js';
import { AutoReplyService } from '../src/auto-reply.js';
import { AutoReplyAgentSettingsService, DEFAULT_AUTO_REPLY_AGENT_CONFIG } from '../src/auto-reply-agent-settings.js';
import { ReliableExternalAutoReplySender } from '../src/auto-reply-outbox.js';
import { MessageService } from '../src/messages.js';
import { MemoryStore } from '../src/store-memory.js';
import { XianyuImService } from '../src/xianyu-im-service.js';
import { buyerMessageIdentity } from './fixtures/auto-reply-buyer.js';

async function fixture() {
  const store = new MemoryStore();
  const admin = await store.createAdmin({ email: 'admission@example.com', passwordHash: 'hash', displayName: 'Admission' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: '100' });
  const conversation = await store.createConversation({ adminId: admin.id, accountId: account.id, buyerRef: '200', externalConversationRef: 'scope-conversation', itemRef: 'owned-item' });
  const settings = new AutoReplyAgentSettingsService(store, { ...DEFAULT_AUTO_REPLY_AGENT_CONFIG, sendMode: 'live', sendDelaySeconds: 0, replySegmentDelaySeconds: 0 }, async () => 'audit');
  const messages = new MessageService(store, async () => 'audit');
  const { message } = await store.createMessage({ ...await buyerMessageIdentity(store, admin.id, conversation.id), adminId: admin.id, conversationId: conversation.id, direction: 'inbound', senderRole: 'buyer', bodyType: 'text', bodyText: '你好', externalMessageRef: 'scope.PNM', source: 'system' });
  const admission = new AutoReplyAdmission(store, async () => AUTO_REPLY_SERVICE_STARTED_AT, (adminId, accountId) => settings.get(adminId, accountId));
  const input = { adminId: admin.id, accountId: account.id, conversationId: conversation.id, inboundMessageId: message.id };
  return { store, admin, account, conversation, settings, messages, message, admission, input };
}

test('admission requires a new buyer message with per-message ownership and trusted source time', async () => {
  const f = await fixture();
  const check = (patch: Partial<typeof f.message>) => f.admission.failure(f.admin.id, f.conversation, { ...f.message, ...patch });
  assert.equal(await check({}), undefined);
  assert.equal(await check({ createdAt: new Date(AUTO_REPLY_SERVICE_STARTED_AT - 1_000).toISOString() }), 'AUTO_REPLY_BEFORE_SERVICE_START');
  assert.equal(await check({ riskFlags: ['source_timestamp_invalid'] }), 'AUTO_REPLY_SOURCE_TIME_UNTRUSTED');
  assert.equal(await check({ createdAt: new Date(Date.now() + 60_000).toISOString() }), 'AUTO_REPLY_SOURCE_TIME_UNTRUSTED');
  for (const senderRole of ['seller', 'unknown', 'agent', 'system'] as const) assert.equal(await check({ senderRole }), 'AUTO_REPLY_NOT_BUYER');
  assert.equal(await check({ productRef: undefined }), 'AUTO_REPLY_ROLE_UNVERIFIED');
  assert.equal(await check({ senderRef: '201' }), 'AUTO_REPLY_ROLE_UNVERIFIED');
  assert.equal(await xianyuMessageSenderRole(f.store, f.admin.id, f.account.id, '200@goofish', 'owned-item'), 'buyer');
  await f.store.saveXianyuItemOwner({ adminId: f.admin.id, accountId: f.account.id, itemRef: 'owned-item', sellerRef: '200' });
  assert.equal(await xianyuMessageSenderRole(f.store, f.admin.id, f.account.id, '200', 'owned-item'), 'seller');
  assert.equal(await check({ senderRole: 'buyer' }), 'AUTO_REPLY_ROLE_UNVERIFIED');
  await f.store.updateAccount(f.admin.id, f.account.id, { sellerRef: '200', platformUserId: '200' });
  assert.equal(await check({ senderRole: 'buyer' }), 'AUTO_REPLY_ROLE_UNVERIFIED');
});

test('changing conversation metadata and editable product attributes cannot prove ownership', async () => {
  const f = await fixture();
  const conversation = { ...f.conversation, itemRef: 'owned-item' };
  const unbound = { ...f.message, productRef: 'foreign-item' };
  await f.store.createProduct({ adminId: f.admin.id, accountId: f.account.id, externalProductRef: 'foreign-item', title: 'Editable', priceMinor: 100, attributes: { xianyu: { detail: { seller: { sellerId: '100' } } } } });
  assert.equal(await f.admission.failure(f.admin.id, conversation, unbound), 'AUTO_REPLY_ROLE_UNVERIFIED');
  await f.store.upsertCredential({ adminId: f.admin.id, accountId: f.account.id, platform: 'xianyu', cookieHeader: 'unb=300' });
  assert.equal(await f.admission.failure(f.admin.id, conversation, f.message), 'AUTO_REPLY_ROLE_UNVERIFIED');
});

test('disabled defaults and simulate mode block durable sends even without a settings row', async () => {
  const f = await fixture();
  const disabled = new AutoReplyAdmission(f.store);
  await assert.rejects(disabled.assertSendAllowed(f.input), { code: 'AUTO_REPLY_DISABLED' });
  await f.admission.assertSendAllowed(f.input);
  await f.settings.update({ adminId: f.admin.id, accountId: f.account.id, expectedVersion: 0, patch: { sendMode: 'simulate' }, requestId: 'simulate', traceId: 'simulate' });
  await assert.rejects(f.admission.assertSendAllowed(f.input), { code: 'AUTO_REPLY_DISABLED' });
  const simulate = await f.settings.get(f.admin.id, f.account.id);
  const live = await f.settings.update({ adminId: f.admin.id, accountId: f.account.id, expectedVersion: simulate.configVersion, patch: { sendMode: 'live' }, requestId: 'live-again', traceId: 'live-again' });
  assert.ok(live.lastDisabledAt);
  await assert.rejects(f.admission.assertSendAllowed(f.input), { code: 'AUTO_REPLY_DISABLED' });
});

test('pending outbox never revives after disable then enable, while successful sends retain their receipt', async () => {
  const f = await fixture();
  const common = { adminId: f.admin.id, accountId: f.account.id, conversationId: f.conversation.id, inboundMessageId: f.message.id, text: 'queued', mode: 'live' };
  await f.store.enqueueAutoReplyOutbox({ scope: 'auto_reply_send', aggregateType: 'auto_reply_run', aggregateId: 'pending-run', operation: 'send_text', idempotencyKey: 'pending', payload: { ...common, runId: 'pending-run' } });
  let calls = 0;
  const sender = new ReliableExternalAutoReplySender(f.store, f.messages, async () => { calls++; return { externalMessageRef: 'sent.PNM' }; }, { admission: f.admission });
  const sent = await sender.send({ ...common, requestId: 'successful', traceId: 'successful', runId: 'successful-run', conversation: f.conversation, mode: 'live' });
  assert.equal(sent.outcome, 'known_success');
  const off = await f.settings.update({ adminId: f.admin.id, accountId: f.account.id, expectedVersion: 0, patch: { enabled: false }, requestId: 'off', traceId: 'off' });
  const on = await f.settings.update({ adminId: f.admin.id, accountId: f.account.id, expectedVersion: off.configVersion, patch: { enabled: true }, requestId: 'on', traceId: 'on' });
  assert.equal(on.lastDisabledAt, off.lastDisabledAt);
  assert.deepEqual((await sender.recoverRun({ adminId: f.admin.id, runId: 'pending-run' }))?.outboundMessageIds, []);
  assert.equal((await f.store.getAutoReplyOutbox('auto_reply_send', 'pending'))?.status, 'dead_lettered');
  assert.equal((await sender.recoverRun({ adminId: f.admin.id, runId: 'successful-run' }))?.outboundMessageIds.length, 1);
  assert.equal(calls, 1);
});

test('closing AI during generation stops its send, and historical messages remain available for human replies', async () => {
  const f = await fixture();
  const service = new AutoReplyService(f.store, f.messages, async () => 'audit', { admission: f.admission, sendMode: 'live', debounceMs: 0, sendDelaySeconds: 0, acknowledgementEvaluator: { evaluate: async () => ({ decision: 'reply', confidence: 1, reason: 'test' }) }, configProvider: (adminId, accountId) => f.settings.get(adminId, accountId), generator: { generate: async () => {
    await f.settings.update({ adminId: f.admin.id, accountId: f.account.id, expectedVersion: 0, patch: { enabled: false }, requestId: 'close-during-generation', traceId: 'close-during-generation' });
    return { kind: 'reply', text: 'must not send' };
  } }, sender: { send: async () => { throw new Error('must not send'); } } });
  const result = await service.processInbound({ adminId: f.admin.id, conversationId: f.conversation.id, inboundMessageId: f.message.id, requestId: 'generation', traceId: 'generation' });
  assert.equal(result.run.failureCode, 'AUTO_REPLY_DISABLED');
  assert.equal((await f.store.listMessages(f.admin.id, f.conversation.id, { limit: 10 })).items.length, 1);
  const im = new XianyuImService(f.store, {} as never, f.messages);
  (im as unknown as { ensureClient: () => Promise<unknown> }).ensureClient = async () => ({ sendText: async () => ({ externalMessageRef: 'manual.PNM' }) });
  await im.sendText(f.admin.id, f.account.id, f.conversation.id, '人工回复', 'manual', 'manual');
  assert.equal((await f.store.listMessages(f.admin.id, f.conversation.id, { limit: 10 })).items.length, 2);
});
