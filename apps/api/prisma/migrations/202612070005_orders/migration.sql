CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL UNIQUE,
  project_id uuid NOT NULL REFERENCES projects, quote_id uuid NOT NULL UNIQUE REFERENCES quotes,
  customer_confirmation text NOT NULL, contract_ref text NOT NULL, delivery_date date NOT NULL,
  status text NOT NULL DEFAULT 'confirmed' CHECK(status IN ('confirmed','adjusted','cancelled')),
  version integer NOT NULL DEFAULT 1, created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE order_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL REFERENCES orders,
  quote_line_id uuid NOT NULL REFERENCES quote_lines, quantity integer NOT NULL CHECK(quantity>=0),
  unit_price_cents bigint NOT NULL CHECK(unit_price_cents>=0), tax_bps integer NOT NULL,
  UNIQUE(order_id,quote_line_id)
);
CREATE TABLE reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), inquiry_line_id uuid NOT NULL REFERENCES inquiry_lines,
  batch_id uuid NOT NULL REFERENCES batches, quantity integer NOT NULL CHECK(quantity>0),
  expires_at timestamptz NOT NULL, status text NOT NULL DEFAULT 'active'
    CHECK(status IN ('active','converted','cancelled','expired')),
  created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX reservations_batch ON reservations(batch_id,status,expires_at);
CREATE TABLE allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_line_id uuid NOT NULL REFERENCES order_lines,
  batch_id uuid NOT NULL REFERENCES batches, quantity integer NOT NULL CHECK(quantity>=0),
  shipped integer NOT NULL DEFAULT 0 CHECK(shipped BETWEEN 0 AND quantity),
  unit_cost_cents bigint NOT NULL, issue_id uuid, reservation_id uuid UNIQUE REFERENCES reservations
);
CREATE INDEX allocations_batch ON allocations(batch_id);
CREATE TABLE shipments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL REFERENCES orders, code text NOT NULL UNIQUE,
  vehicle text NOT NULL, ship_date date NOT NULL, documents text NOT NULL, created_by uuid NOT NULL
);
CREATE TABLE shipment_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), shipment_id uuid NOT NULL REFERENCES shipments,
  allocation_id uuid NOT NULL REFERENCES allocations, quantity integer NOT NULL CHECK(quantity>0),
  received integer CHECK(received BETWEEN 0 AND quantity), accepted integer CHECK(accepted IS NULL OR (received IS NOT NULL AND accepted BETWEEN 0 AND received)),
  received_on date, accepted_on date, receipt_proof uuid, acceptance_proof uuid,
  received_by uuid, accepted_by uuid, receiver text, inspector text, UNIQUE(shipment_id,allocation_id)
);
CREATE TABLE delivery_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), shipment_line_id uuid NOT NULL REFERENCES shipment_lines,
  kind text NOT NULL CHECK(kind IN ('short','rejected')), quantity integer NOT NULL CHECK(quantity>0),
  reason text NOT NULL, responsible text NOT NULL, due_date date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')), returned integer NOT NULL DEFAULT 0,
  credited integer NOT NULL DEFAULT 0, UNIQUE(shipment_line_id,kind)
);
ALTER TABLE allocations ADD FOREIGN KEY(issue_id) REFERENCES delivery_issues;
CREATE TABLE issue_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), issue_id uuid NOT NULL REFERENCES delivery_issues,
  action text NOT NULL, reason text NOT NULL, quantity integer NOT NULL DEFAULT 0,
  discount_cents bigint NOT NULL DEFAULT 0, related_id uuid, created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE stock_requests (
  actor_id uuid NOT NULL, operation text NOT NULL, request_key text NOT NULL, digest text NOT NULL,
  result jsonb, PRIMARY KEY(actor_id,operation,request_key)
);
CREATE VIEW inventory_available AS
WITH held AS (
  SELECT batch_id,sum(quantity)::integer AS reserved FROM reservations
  WHERE status='active' AND expires_at>clock_timestamp() GROUP BY batch_id
), booked AS (
  SELECT batch_id,sum(quantity-shipped)::integer AS locked FROM allocations GROUP BY batch_id
), stock AS (
  SELECT b.*, p.name AS plot_name, coalesce(h.reserved,0) AS reserved, coalesce(a.locked,0) AS locked,
    m.measured_on,m.diameter,m.diameter_basis,m.unit,m.tree_shape, m.photo_id IS NOT NULL AS photo_verified,
    coalesce(m.measured_on BETWEEN (timezone('Asia/Shanghai',clock_timestamp())::date - s.measurement_days)
           AND timezone('Asia/Shanghai',clock_timestamp())::date,false) AS measurement_valid
  FROM batches b JOIN plots p ON p.id=b.plot_id CROSS JOIN inventory_settings s
  LEFT JOIN held h ON h.batch_id=b.id LEFT JOIN booked a ON a.batch_id=b.id
  LEFT JOIN LATERAL (SELECT * FROM measurements WHERE batch_id=b.id ORDER BY measured_on DESC,created_at DESC LIMIT 1) m ON true
)
SELECT stock.*, CASE WHEN paused OR NOT measurement_valid THEN 0 ELSE greatest(qualified-reserved-locked,0) END AS available,
  greatest(locked+reserved-qualified,0) AS shortfall FROM stock;
