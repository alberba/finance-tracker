-- A pending movement may count in a month other than its due date's (#573).
-- NULL counts it in the month of the due date, like transactions.accounting_month.
ALTER TABLE pending_movements ADD COLUMN accounting_month INTEGER;
