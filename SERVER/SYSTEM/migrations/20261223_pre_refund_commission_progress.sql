-- Freeze the payment progress that determines commission eligibility at cancellation.
-- NULL identifies older cancellations that still need reconciliation.
SET @pre_refund_progress_sql = IF(
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE()
    AND table_name = 'lot_project_accounts' AND column_name = 'commission_payment_percent_at_cancellation'),
  'SELECT 1',
  'ALTER TABLE lot_project_accounts ADD COLUMN commission_payment_percent_at_cancellation DECIMAL(7,4) NULL'
);
PREPARE pre_refund_progress_stmt FROM @pre_refund_progress_sql;
EXECUTE pre_refund_progress_stmt;
DEALLOCATE PREPARE pre_refund_progress_stmt;
