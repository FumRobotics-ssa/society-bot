CREATE TABLE IF NOT EXISTS finance_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(trim(name)) BETWEEN 1 AND 60),
  kind TEXT NOT NULL CHECK (kind IN ('unknown', 'bank', 'cash')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_by INTEGER NULL
);

INSERT OR IGNORE INTO finance_accounts(id, name, kind, active, created_by)
VALUES (1, 'حساب مشخص نشده', 'unknown', 1, NULL);

CREATE TRIGGER IF NOT EXISTS finance_accounts_protect_insert
BEFORE INSERT ON finance_accounts
WHEN NEW.kind = 'unknown' AND (NEW.id IS NULL OR NEW.id <> 1)
BEGIN
  SELECT RAISE(ABORT, 'SYSTEM_ACCOUNT_CONFLICT');
END;

CREATE TRIGGER IF NOT EXISTS finance_accounts_protect_update
BEFORE UPDATE ON finance_accounts
WHEN OLD.id = 1 OR (NEW.kind = 'unknown' AND NEW.id <> 1)
BEGIN
  SELECT RAISE(ABORT, 'SYSTEM_ACCOUNT_LOCKED');
END;

CREATE TRIGGER IF NOT EXISTS finance_accounts_protect_delete
BEFORE DELETE ON finance_accounts
WHEN OLD.id = 1
BEGIN
  SELECT RAISE(ABORT, 'SYSTEM_ACCOUNT_LOCKED');
END;

CREATE TABLE IF NOT EXISTS finance_order_cash (
  order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE RESTRICT,
  account_id INTEGER NOT NULL DEFAULT 1 REFERENCES finance_accounts(id) ON DELETE RESTRICT,
  received_at INTEGER NULL,
  actual_amount_toman INTEGER NULL CHECK (actual_amount_toman IS NULL OR actual_amount_toman BETWEEN 1 AND 1000000000000),
  reference TEXT NOT NULL DEFAULT '' CHECK (length(reference) <= 120),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  verified_at INTEGER NULL,
  verified_by INTEGER NULL,
  matched_at INTEGER NULL,
  matched_by INTEGER NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_by INTEGER NULL,
  CHECK ((verified_at IS NULL) = (verified_by IS NULL)),
  CHECK ((matched_at IS NULL) = (matched_by IS NULL)),
  CHECK (matched_at IS NULL OR (account_id <> 1 AND received_at IS NOT NULL AND length(trim(reference)) > 0))
);

CREATE INDEX IF NOT EXISTS finance_order_cash_verified
  ON finance_order_cash(verified_at) WHERE verified_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS finance_order_cash_received
  ON finance_order_cash(received_at) WHERE received_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS finance_order_cash_account
  ON finance_order_cash(account_id, received_at);

CREATE TABLE IF NOT EXISTS finance_entries (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('income', 'expense', 'refund', 'transfer', 'reversal')),
  amount_toman INTEGER NOT NULL CHECK (amount_toman BETWEEN 1 AND 1000000000000),
  account_id INTEGER NOT NULL REFERENCES finance_accounts(id) ON DELETE RESTRICT,
  to_account_id INTEGER NULL REFERENCES finance_accounts(id) ON DELETE RESTRICT,
  event_id INTEGER NULL REFERENCES events(id) ON DELETE RESTRICT,
  order_id TEXT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  reverses_id TEXT NULL UNIQUE REFERENCES finance_entries(id) ON DELETE RESTRICT,
  category TEXT NOT NULL CHECK (category IN (
    'sponsor', 'membership', 'donation', 'other_income',
    'venue', 'equipment', 'hospitality', 'media', 'honorarium', 'transport', 'other_expense',
    'refund', 'transfer'
  )),
  booked_at INTEGER NOT NULL,
  reference TEXT NOT NULL DEFAULT '' CHECK (length(reference) <= 120),
  note TEXT NOT NULL CHECK (length(note) <= 500),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_by INTEGER NOT NULL,
  CHECK (account_id <> 1),
  CHECK (to_account_id IS NULL OR to_account_id <> 1),
  CHECK (
    (kind = 'income' AND to_account_id IS NULL AND order_id IS NULL AND reverses_id IS NULL AND length(trim(note)) > 0
      AND category IN ('sponsor', 'membership', 'donation', 'other_income'))
    OR (kind = 'expense' AND to_account_id IS NULL AND order_id IS NULL AND reverses_id IS NULL AND length(trim(note)) > 0
      AND category IN ('venue', 'equipment', 'hospitality', 'media', 'honorarium', 'transport', 'other_expense'))
    OR (kind = 'refund' AND to_account_id IS NULL AND order_id IS NOT NULL AND event_id IS NOT NULL AND reverses_id IS NULL
      AND category = 'refund' AND length(trim(reference)) > 0 AND length(trim(note)) > 0)
    OR (kind = 'transfer' AND to_account_id IS NOT NULL AND to_account_id <> account_id AND event_id IS NULL AND order_id IS NULL AND reverses_id IS NULL
      AND category = 'transfer' AND length(trim(note)) > 0)
    OR (kind = 'reversal' AND reverses_id IS NOT NULL AND length(trim(note)) > 0)
  )
);

CREATE INDEX IF NOT EXISTS finance_entries_booked ON finance_entries(booked_at, id);
CREATE INDEX IF NOT EXISTS finance_entries_event_booked ON finance_entries(event_id, booked_at, id);
CREATE INDEX IF NOT EXISTS finance_entries_order_kind ON finance_entries(order_id, kind);
CREATE INDEX IF NOT EXISTS finance_entries_account_booked ON finance_entries(account_id, booked_at, id);
CREATE INDEX IF NOT EXISTS finance_entries_to_account_booked ON finance_entries(to_account_id, booked_at, id) WHERE to_account_id IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS finance_entries_reversal_guard
BEFORE INSERT ON finance_entries
WHEN NEW.kind = 'reversal'
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM finance_entries orig
    WHERE orig.id = NEW.reverses_id AND orig.kind <> 'reversal'
  ) THEN RAISE(ABORT, 'INVALID_REVERSAL_TARGET') END;
END;

CREATE TRIGGER IF NOT EXISTS finance_entries_refund_cap
BEFORE INSERT ON finance_entries
WHEN NEW.kind = 'refund'
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM orders o
    LEFT JOIN finance_order_cash f ON f.order_id = o.id
    WHERE o.id = NEW.order_id
      AND o.unit_price > 0
      AND (o.status = 'approved' OR f.verified_at IS NOT NULL)
      AND NEW.event_id = o.event_id
      AND NEW.amount_toman + COALESCE((
        SELECT SUM(e.amount_toman) FROM finance_entries e
        WHERE e.order_id = o.id AND e.kind = 'refund'
          AND NOT EXISTS (SELECT 1 FROM finance_entries r WHERE r.reverses_id = e.id AND r.kind = 'reversal')
      ), 0) <= COALESCE(f.actual_amount_toman, o.unit_price * CASE WHEN o.team_registration = 1 THEN 1 ELSE o.quantity END)
  ) THEN RAISE(ABORT, 'REFUND_EXCEEDS_CASH') END;
END;

CREATE TRIGGER IF NOT EXISTS finance_order_cash_refund_insert
BEFORE INSERT ON finance_order_cash
WHEN NEW.actual_amount_toman IS NOT NULL
BEGIN
  SELECT CASE WHEN NEW.actual_amount_toman < COALESCE((
    SELECT SUM(e.amount_toman) FROM finance_entries e
    WHERE e.order_id = NEW.order_id AND e.kind = 'refund'
      AND NOT EXISTS (SELECT 1 FROM finance_entries r WHERE r.reverses_id = e.id AND r.kind = 'reversal')
  ), 0) THEN RAISE(ABORT, 'REFUND_EXCEEDS_CASH') END;
END;

CREATE TRIGGER IF NOT EXISTS finance_order_cash_refund_update
BEFORE UPDATE OF actual_amount_toman ON finance_order_cash
BEGIN
  SELECT CASE WHEN COALESCE(NEW.actual_amount_toman, (
    SELECT o.unit_price * CASE WHEN o.team_registration = 1 THEN 1 ELSE o.quantity END
    FROM orders o WHERE o.id = NEW.order_id
  )) < COALESCE((
    SELECT SUM(e.amount_toman) FROM finance_entries e
    WHERE e.order_id = NEW.order_id AND e.kind = 'refund'
      AND NOT EXISTS (SELECT 1 FROM finance_entries r WHERE r.reverses_id = e.id AND r.kind = 'reversal')
  ), 0) THEN RAISE(ABORT, 'REFUND_EXCEEDS_CASH') END;
END;

CREATE TABLE IF NOT EXISTS finance_event_outcomes (
  event_id INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE RESTRICT,
  outcome TEXT NOT NULL CHECK (outcome IN ('held', 'cancelled')),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 240),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_by INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS finance_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT NOT NULL,
  before_json TEXT NULL,
  after_json TEXT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX IF NOT EXISTS finance_audit_target ON finance_audit(target_id, id);

CREATE INDEX IF NOT EXISTS orders_finance_approved
  ON orders(reviewed_at, id) WHERE status = 'approved' AND unit_price > 0;
CREATE INDEX IF NOT EXISTS orders_finance_approved_created
  ON orders(created_at, id) WHERE status = 'approved' AND unit_price > 0 AND reviewed_at IS NULL;
