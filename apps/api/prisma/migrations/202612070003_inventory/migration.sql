CREATE TABLE plots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL UNIQUE,
  name text NOT NULL, location text NOT NULL, manager text NOT NULL
);
CREATE TABLE batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL UNIQUE,
  plot_id uuid NOT NULL REFERENCES plots, parent_id uuid REFERENCES batches,
  species text NOT NULL, source text NOT NULL, planted_on date NOT NULL,
  manager text NOT NULL, ready_date date NOT NULL, paused boolean NOT NULL DEFAULT false,
  on_hand integer NOT NULL CHECK (on_hand>=0),
  qualified integer NOT NULL DEFAULT 0 CHECK (qualified>=0 AND qualified<=on_hand),
  unit_cost_cents integer NOT NULL DEFAULT 0 CHECK (unit_cost_cents>=0),
  version integer NOT NULL DEFAULT 1
);
CREATE TABLE measurements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), batch_id uuid NOT NULL REFERENCES batches,
  measured_on date NOT NULL, observed_quantity integer NOT NULL CHECK(observed_quantity>=0),
  qualified integer NOT NULL CHECK(qualified BETWEEN 0 AND observed_quantity),
  diameter numeric NOT NULL CHECK(diameter>0), diameter_basis text NOT NULL CHECK(diameter_basis IN ('dbh','ground','height','crown')),
  unit text NOT NULL CHECK(unit IN ('cm','m')), tree_shape text NOT NULL,
  photo_id uuid, photo_taken_on date, operator_id uuid, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK((photo_id IS NULL)=(photo_taken_on IS NULL))
);
CREATE INDEX measurements_latest ON measurements(batch_id,measured_on DESC,created_at DESC);
CREATE TABLE inventory_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), batch_id uuid NOT NULL REFERENCES batches,
  action text NOT NULL, on_hand_delta integer NOT NULL, qualified_delta integer NOT NULL,
  reason text NOT NULL, operator_id uuid, related_batch_id uuid REFERENCES batches,
  reference_id uuid, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX inventory_ledger_batch ON inventory_ledger(batch_id,created_at);
CREATE TABLE inventory_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  measurement_days integer NOT NULL DEFAULT 90 CHECK(measurement_days BETWEEN 1 AND 730)
);
INSERT INTO inventory_settings DEFAULT VALUES;
