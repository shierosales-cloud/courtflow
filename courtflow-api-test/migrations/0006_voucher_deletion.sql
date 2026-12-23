-- A deleted voucher is hidden everywhere and blocked from redemption, while retaining
-- its unique session award key so an old offline session cannot issue it again.
ALTER TABLE cf_loyalty_vouchers ADD COLUMN deleted_at TEXT;
