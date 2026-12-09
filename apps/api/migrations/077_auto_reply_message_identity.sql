ALTER TABLE messages.messages ADD COLUMN IF NOT EXISTS sender_ref text;
ALTER TABLE settings.auto_reply_agent_account_configs ADD COLUMN IF NOT EXISTS last_disabled_at timestamptz;
ALTER TABLE messages.messages DROP CONSTRAINT IF EXISTS messages_sender_role_check;
ALTER TABLE messages.messages ADD CONSTRAINT messages_sender_role_check
  CHECK (sender_role IN ('buyer', 'seller', 'unknown', 'agent', 'system'));

-- Identity facts are written by platform sync, independently of editable product attributes.
CREATE TABLE IF NOT EXISTS products.xianyu_item_owners (
  account_id uuid NOT NULL REFERENCES accounts.accounts(id) ON DELETE CASCADE,
  item_ref text NOT NULL,
  seller_ref text NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, item_ref)
);
