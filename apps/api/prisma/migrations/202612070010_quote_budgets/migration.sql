-- Persist pricing assumptions only. Each read recalculates using current eligible stock.
CREATE TABLE inquiry_budgets (
  inquiry_line_id uuid PRIMARY KEY REFERENCES inquiry_lines(id) ON DELETE CASCADE,
  inputs jsonb NOT NULL CHECK (jsonb_typeof(inputs) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
