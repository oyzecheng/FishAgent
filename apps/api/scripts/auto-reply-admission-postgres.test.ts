import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { AutoReplyAdmission } from '../src/auto-reply-admission.js';
import { AutoReplyAgentSettingsService, DEFAULT_AUTO_REPLY_AGENT_CONFIG } from '../src/auto-reply-agent-settings.js';
import { ReliableExternalAutoReplySender } from '../src/auto-reply-outbox.js';
import { MessageService } from '../src/messages.js';
import { PostgresStore } from '../src/store-postgres.js';
import { buyerMessageIdentity } from './fixtures/auto-reply-buyer.js';

// Use an isolated migrated database; its lifecycle belongs to the test caller.
const databaseUrl = process.env.TEST_DATABASE_URL;

test('postgres preserves message identity and permanently cancels queued sends across mode changes', { skip: !databaseUrl }, async () => {
  const store = new PostgresStore(databaseUrl!);
  try {
    const admin = await store.createAdmin({ email: `scope-${Date.now()}@example.com`, passwordHash: 'test-hash', displayName: 'Scope' });
    const sellerRef = String(Date.now());
    const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef });
    const conversation = await store.createConversation({ adminId: admin.id, accountId: account.id, buyerRef: '200', itemRef: 'owned-item', externalConversationRef: 'scope-postgres' });
    const identity = await buyerMessageIdentity(store, admin.id, conversation.id);
    assert.equal(await store.getXianyuItemOwner(admin.id, account.id, 'owned-item'), sellerRef);
    const source = await store.createMessage({ adminId: admin.id, conversationId: conversation.id, direction: 'inbound', senderRole: 'unknown', bodyType: 'text', bodyText: '你好', source: 'system', externalMessageRef: 'scope.PNM' });
    const reconciled = await store.reconcileExternalMessage({ adminId: admin.id, conversationId: conversation.id, externalMessageRef: 'scope.PNM', senderRole: 'buyer', bodyType: 'text', source: 'system', ...identity });
    assert.equal(reconciled?.message.senderRef, '200');
    assert.equal(reconciled?.message.productRef, 'owned-item');
    assert.equal(reconciled?.message.senderRole, 'buyer');
    await store.createMessage({ adminId: admin.id, conversationId: conversation.id, direction: 'inbound', senderRole: 'seller', bodyType: 'text', bodyText: '卖家消息', source: 'system' });
    const settings = new AutoReplyAgentSettingsService(store, { ...DEFAULT_AUTO_REPLY_AGENT_CONFIG, sendMode: 'live' }, async () => 'audit');
    const admission = new AutoReplyAdmission(store, async () => 0, (adminId, accountId) => settings.get(adminId, accountId));
    const input = { adminId: admin.id, accountId: account.id, conversationId: conversation.id, inboundMessageId: source.message.id };
    await admission.assertSendAllowed(input);
    const runId = randomUUID();
    await store.enqueueAutoReplyOutbox({ scope: 'auto_reply_send', aggregateType: 'auto_reply_run', aggregateId: runId, operation: 'send_text', idempotencyKey: runId, payload: { ...input, runId, text: 'must not send', mode: 'live' } });
    const simulate = await settings.update({ adminId: admin.id, accountId: account.id, expectedVersion: 0, patch: { sendMode: 'simulate' }, requestId: 'simulate', traceId: 'simulate' });
    assert.ok(simulate.lastDisabledAt);
    const live = await settings.update({ adminId: admin.id, accountId: account.id, expectedVersion: simulate.configVersion, patch: { sendMode: 'live' }, requestId: 'live', traceId: 'live' });
    assert.equal(live.lastDisabledAt, simulate.lastDisabledAt);
    await assert.rejects(admission.assertSendAllowed(input), { code: 'AUTO_REPLY_DISABLED' });
    const sender = new ReliableExternalAutoReplySender(store, new MessageService(store, async () => 'audit'), async () => { throw new Error('must not send'); }, { admission });
    assert.deepEqual((await sender.recoverRun({ adminId: admin.id, runId })).outboundMessageIds, []);
    assert.equal((await store.getAutoReplyOutbox('auto_reply_send', runId))?.status, 'dead_lettered');
    const off = await settings.update({ adminId: admin.id, accountId: account.id, expectedVersion: live.configVersion, patch: { enabled: false }, requestId: 'off', traceId: 'off' });
    const on = await settings.update({ adminId: admin.id, accountId: account.id, expectedVersion: off.configVersion, patch: { enabled: true }, requestId: 'on', traceId: 'on' });
    assert.equal(on.lastDisabledAt, off.lastDisabledAt);
  } finally {
    await store.pool.end();
  }
});
