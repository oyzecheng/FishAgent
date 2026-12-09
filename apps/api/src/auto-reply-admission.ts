import type { ConversationRecord, MessageRecord, MessageSenderRole, Store } from './domain.js';
import { ServiceError } from './services.js';

export const AUTO_REPLY_SERVICE_STARTED_AT = Date.now() - process.uptime() * 1_000;

function identity(value: string | undefined): string | undefined {
  return value?.trim().replace(/@goofish$/, '') || undefined;
}

export async function xianyuMessageSenderRole(store: Store, adminId: string, accountId: string, senderRef: string | undefined, itemRef: string | undefined): Promise<MessageSenderRole> {
  const sender = identity(senderRef);
  if (!sender || !itemRef) return 'unknown';
  const credential = await store.getCredential(adminId, accountId);
  const self = identity(credential?.cookieHeader?.split(';').map((part) => part.trim()).find((part) => part.startsWith('unb='))?.slice(4));
  if (!self || credential?.status !== 'active') return 'unknown';
  if (self === sender) return 'agent';
  const seller = identity(await store.getXianyuItemOwner(adminId, accountId, itemRef));
  if (!seller) return 'unknown';
  if (seller === sender) return 'seller';
  return self === seller ? 'buyer' : 'unknown';
}

export function isAutoReplyAdmissionFailure(code: string): boolean {
  return ['AUTO_REPLY_BEFORE_SERVICE_START', 'AUTO_REPLY_SOURCE_TIME_UNTRUSTED', 'AUTO_REPLY_NOT_BUYER', 'AUTO_REPLY_ROLE_UNVERIFIED', 'AUTO_REPLY_DISABLED', 'AUTO_REPLY_CANCELLED_BY_HUMAN'].includes(code);
}

/** Shared by inbound processing, durable recovery, and the final platform write. */
export class AutoReplyAdmission {
  constructor(
    private readonly store: Store,
    readonly getStartedAt: (adminId: string, accountId: string) => Promise<number> = async () => AUTO_REPLY_SERVICE_STARTED_AT,
    private readonly getSettings: (adminId: string, accountId: string) => Promise<{ enabled: boolean; sendMode: string; lastDisabledAt?: string }> = async (adminId, accountId) => await store.getAutoReplyAgentConfig(adminId, accountId) ?? { enabled: false, sendMode: 'simulate' },
  ) {}

  async failure(adminId: string, conversation: ConversationRecord, message: MessageRecord): Promise<string | undefined> {
    const at = Date.parse(message.createdAt);
    if (!Number.isFinite(at) || message.riskFlags.includes('source_timestamp_invalid') || at > Date.now()) return 'AUTO_REPLY_SOURCE_TIME_UNTRUSTED';
    if (at <= await this.getStartedAt(adminId, conversation.accountId)) return 'AUTO_REPLY_BEFORE_SERVICE_START';
    if (message.direction !== 'inbound' || message.senderRole !== 'buyer') return 'AUTO_REPLY_NOT_BUYER';
    const settings = await this.getSettings(adminId, conversation.accountId);
    if (settings.lastDisabledAt && at <= Date.parse(settings.lastDisabledAt)) return 'AUTO_REPLY_DISABLED';
    // External messages require per-message platform identity, including old rows labelled buyer.
    if (message.externalMessageRef || message.source === 'system') {
      if (!message.senderRef || identity(message.senderRef) !== identity(conversation.buyerRef)) return 'AUTO_REPLY_ROLE_UNVERIFIED';
      if (await xianyuMessageSenderRole(this.store, adminId, conversation.accountId, message.senderRef, message.productRef) !== 'buyer') return 'AUTO_REPLY_ROLE_UNVERIFIED';
    }
    return undefined;
  }

  async assertSendAllowed(input: { adminId: string; accountId: string; conversationId: string; inboundMessageId?: string }): Promise<void> {
    const conversation = await this.store.getConversation(input.adminId, input.conversationId);
    if (!conversation || conversation.accountId !== input.accountId) throw new ServiceError(409, 'AUTO_REPLY_ROLE_UNVERIFIED', 'Automatic reply recipient is unverified');
    const history = await this.store.listMessages(input.adminId, input.conversationId, { limit: 200 });
    const message = history.items.find((item) => item.id === input.inboundMessageId);
    if (!message) throw new ServiceError(409, 'AUTO_REPLY_ROLE_UNVERIFIED', 'Automatic reply source message is missing');
    const failure = await this.failure(input.adminId, conversation, message);
    if (failure) throw new ServiceError(409, failure, 'Automatic reply source is outside the current buyer message scope');
    if (!message.senderRef || identity(message.senderRef) !== identity(conversation.buyerRef) || await xianyuMessageSenderRole(this.store, input.adminId, input.accountId, message.senderRef, message.productRef) !== 'buyer') {
      throw new ServiceError(409, 'AUTO_REPLY_ROLE_UNVERIFIED', 'Automatic reply buyer identity is unverified');
    }
    const settings = await this.getSettings(input.adminId, input.accountId);
    if (!settings.enabled || settings.sendMode !== 'live' || (settings.lastDisabledAt && Date.parse(message.createdAt) <= Date.parse(settings.lastDisabledAt))) throw new ServiceError(409, 'AUTO_REPLY_DISABLED', 'Automatic reply sending is disabled');
    if (conversation.handlingMode === 'human') throw new ServiceError(409, 'AUTO_REPLY_CANCELLED_BY_HUMAN', 'Conversation is handled manually');
  }
}
