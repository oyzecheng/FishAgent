import assert from 'node:assert/strict';
import type { Store } from '../../src/domain.js';

/** Platform ownership and per-message identity for tests that exercise buyer replies. */
export async function buyerMessageIdentity(store: Store, adminId: string, conversationId: string): Promise<{ senderRef: string; productRef: string }> {
  const conversation = await store.getConversation(adminId, conversationId);
  assert.ok(conversation);
  const account = await store.getAccount(adminId, conversation.accountId);
  assert.ok(account);
  if (!await store.getCredential(adminId, account.id)) await store.upsertCredential({ adminId, accountId: account.id, platform: 'xianyu', cookieHeader: `unb=${account.platformUserId ?? account.sellerRef}` });
  const productRef = conversation.itemRef ?? 'fixture-owned-item';
  await store.saveXianyuItemOwner({ adminId, accountId: account.id, itemRef: productRef, sellerRef: account.platformUserId ?? account.sellerRef });
  return { senderRef: conversation.buyerRef, productRef };
}
