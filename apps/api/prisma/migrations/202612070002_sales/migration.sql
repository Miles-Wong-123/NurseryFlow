CREATE SEQUENCE sales_document_number;
CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL UNIQUE DEFAULT ('C-'||nextval('sales_document_number')),
  name text NOT NULL, contact text NOT NULL DEFAULT '', owner_id uuid NOT NULL REFERENCES app_user,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL UNIQUE DEFAULT ('P-'||nextval('sales_document_number')),
  customer_id uuid NOT NULL REFERENCES customers, name text NOT NULL, owner_id uuid NOT NULL REFERENCES app_user,
  source text NOT NULL, delivery_location text NOT NULL, next_follow_up date, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX projects_owner_idx ON projects(owner_id);
CREATE TABLE project_followups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), project_id uuid NOT NULL REFERENCES projects, note text NOT NULL,
  next_date date, author_id uuid NOT NULL REFERENCES app_user, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE inquiry_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), project_id uuid NOT NULL REFERENCES projects, raw_text text NOT NULL,
  source_row integer, species text, measurement text, unit text, min_size numeric, max_size numeric, tree_shape text,
  quantity integer CHECK (quantity>0), quantity_unit text, delivery_date date,
  confirmed boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inquiry_project_idx ON inquiry_lines(project_id);
CREATE TABLE inquiry_substitutions (
  inquiry_line_id uuid NOT NULL REFERENCES inquiry_lines, batch_id uuid NOT NULL, customer_confirmation text NOT NULL,
  author_id uuid NOT NULL REFERENCES app_user, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (inquiry_line_id,batch_id)
);
CREATE TABLE sales_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), project_id uuid NOT NULL REFERENCES projects,
  inquiry_line_id uuid NOT NULL REFERENCES inquiry_lines, kind text NOT NULL CHECK(kind IN ('remeasure','shortage','split','source')),
  note text NOT NULL, status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','done')), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE pricing_rules (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  margin_bps integer NOT NULL CHECK(margin_bps BETWEEN 0 AND 10000),
  term_days integer NOT NULL CHECK(term_days >= 0), floor_cents bigint NOT NULL CHECK(floor_cents >= 0)
);
INSERT INTO pricing_rules VALUES(true,1500,30,0);
CREATE TABLE quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL UNIQUE DEFAULT ('Q-'||nextval('sales_document_number')),
  project_id uuid NOT NULL REFERENCES projects, customer_name text NOT NULL, project_name text NOT NULL, delivery_location text NOT NULL,
  version integer NOT NULL, status text NOT NULL CHECK(status IN ('draft','pending','approved','rejected','published')),
  valid_until date NOT NULL, terms text NOT NULL, service_scope text NOT NULL, term_days integer NOT NULL,
  total_cents bigint NOT NULL, net_cents bigint NOT NULL, estimated_cost_cents bigint NOT NULL,
  rule_snapshot jsonb NOT NULL, exceptions text[] NOT NULL, author_id uuid NOT NULL REFERENCES app_user,
  submitted_by uuid REFERENCES app_user, approved_by uuid REFERENCES app_user, approval_note text, approved_at timestamptz,
  published_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(project_id,version)
);
CREATE TABLE quote_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), quote_id uuid NOT NULL REFERENCES quotes, position integer NOT NULL,
  inquiry_line_id uuid REFERENCES inquiry_lines, kind text NOT NULL CHECK(kind IN ('tree','digging','transport','service')),
  description text NOT NULL, spec jsonb NOT NULL, quantity integer NOT NULL CHECK(quantity>0), unit_price_cents bigint NOT NULL,
  tax_bps integer NOT NULL, total_cents bigint NOT NULL, net_cents bigint NOT NULL, estimated_cost_cents bigint NOT NULL,
  cost_basis text NOT NULL, UNIQUE(quote_id,position), UNIQUE(quote_id,inquiry_line_id)
);
