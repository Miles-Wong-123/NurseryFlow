ALTER TABLE inquiry_substitutions ADD FOREIGN KEY(batch_id) REFERENCES batches;
CREATE VIEW inquiry_candidates AS
SELECT i.id AS inquiry_line_id,i.project_id,b.id AS batch_id,b.code,b.species,b.diameter_basis,b.diameter,b.unit,
  b.tree_shape,b.measured_on,b.available,b.unit_cost_cents,(s.batch_id IS NOT NULL) AS substitute
FROM inquiry_lines i JOIN inventory_available b ON b.available>0 AND b.ready_date<=i.delivery_date
LEFT JOIN inquiry_substitutions s ON s.inquiry_line_id=i.id AND s.batch_id=b.id
WHERE i.confirmed AND (coalesce(i.tree_shape,'')='' OR b.photo_verified) AND (s.batch_id IS NOT NULL OR
 (b.species=i.species AND b.diameter_basis=i.measurement AND b.unit=i.unit AND b.diameter BETWEEN i.min_size AND i.max_size
  AND (coalesce(i.tree_shape,'')='' OR (b.tree_shape=i.tree_shape AND b.photo_verified))));
CREATE VIEW inquiry_supply AS
SELECT i.id AS inquiry_line_id,i.project_id,i.quantity,least(i.quantity,coalesce(sum(b.available),0)) AS available,
  greatest(i.quantity-coalesce(sum(b.available),0),0) AS gap
FROM inquiry_lines i LEFT JOIN inquiry_candidates b ON b.inquiry_line_id=i.id WHERE i.confirmed GROUP BY i.id;

CREATE TABLE milestones (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL REFERENCES orders, name text NOT NULL,
 amount_cents bigint NOT NULL CHECK(amount_cents>0), due_date date NOT NULL,
 trigger_condition text NOT NULL CHECK(trigger_condition IN ('contract','acceptance','manual')),
 triggered_at timestamptz, trigger_reference text
);
CREATE INDEX milestones_order ON milestones(order_id);
CREATE TABLE milestone_adjustments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), milestone_id uuid NOT NULL REFERENCES milestones, delta_cents bigint NOT NULL CHECK(delta_cents<>0),
 reason text NOT NULL, author_id uuid NOT NULL REFERENCES app_user, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE invoices (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL REFERENCES orders, milestone_id uuid NOT NULL REFERENCES milestones,
 number text NOT NULL UNIQUE, issued_on date NOT NULL, amount_cents bigint NOT NULL CHECK(amount_cents>0), author_id uuid NOT NULL REFERENCES app_user
);
CREATE TABLE payments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), customer_id uuid NOT NULL REFERENCES customers, received_on date NOT NULL,
 reference text NOT NULL UNIQUE, amount_cents bigint NOT NULL CHECK(amount_cents>0), author_id uuid NOT NULL REFERENCES app_user
);
CREATE TABLE payment_allocations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), payment_id uuid NOT NULL REFERENCES payments,
 milestone_id uuid NOT NULL REFERENCES milestones, amount_cents bigint NOT NULL CHECK(amount_cents<>0),
 reversal_of uuid UNIQUE REFERENCES payment_allocations, reason text NOT NULL, author_id uuid NOT NULL REFERENCES app_user,
 created_at timestamptz NOT NULL DEFAULT now(), CHECK((amount_cents>0)=(reversal_of IS NULL))
);
CREATE INDEX payment_allocations_node ON payment_allocations(milestone_id);
CREATE INDEX payment_allocations_payment ON payment_allocations(payment_id);
CREATE VIEW finance_node_balances AS
WITH balances AS (
 SELECT m.id,m.order_id,m.name AS label,m.due_date,m.trigger_condition,m.triggered_at,m.trigger_reference,
 m.amount_cents+coalesce((SELECT sum(delta_cents) FROM milestone_adjustments WHERE milestone_id=m.id),0) AS amount_cents,
 coalesce((SELECT sum(amount_cents) FROM payment_allocations WHERE milestone_id=m.id),0) AS paid_cents,
 timezone('Asia/Shanghai',clock_timestamp())::date AS today
 FROM milestones m JOIN orders o ON o.id=m.order_id WHERE o.status<>'cancelled'
)
SELECT *,amount_cents-paid_cents AS balance_cents, triggered_at IS NOT NULL AND amount_cents>paid_cents AND due_date<today AS overdue,
 triggered_at IS NOT NULL AND amount_cents>paid_cents AND due_date BETWEEN today AND today+7 AS due_soon FROM balances;
CREATE VIEW payment_balances AS SELECT p.*,p.amount_cents-coalesce(a.allocated,0) AS unallocated_cents
 FROM payments p LEFT JOIN (SELECT payment_id,sum(amount_cents) AS allocated FROM payment_allocations GROUP BY payment_id) a ON a.payment_id=p.id;
CREATE TABLE order_costs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL REFERENCES orders,
 category text NOT NULL CHECK(category IN ('digging','transport','service','other')),
 gross_cents bigint NOT NULL CHECK(gross_cents>=0), tax_bps integer NOT NULL CHECK(tax_bps BETWEEN 0 AND 10000),
 deductible_cents bigint NOT NULL CHECK(deductible_cents>=0 AND deductible_cents<=gross_cents),
 reference text NOT NULL, reason text NOT NULL, author_id uuid NOT NULL REFERENCES app_user, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE settlements (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL UNIQUE REFERENCES orders,
 net_revenue_cents bigint NOT NULL CHECK(net_revenue_cents>=0), stock_cost_cents bigint NOT NULL, other_cost_cents bigint NOT NULL,
 customer_confirmation text NOT NULL,cost_confirmation text NOT NULL,author_id uuid NOT NULL REFERENCES app_user, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE VIEW order_profits AS
WITH accepted AS (
 SELECT a.order_line_id,sum(coalesce(s.accepted,0)) AS qty FROM shipment_lines s JOIN allocations a ON a.id=s.allocation_id GROUP BY a.order_line_id
), confirmed_tree AS (
 SELECT l.order_id,sum(round(least(l.quantity,coalesce(a.qty,0))::numeric*l.unit_price_cents*10000/(10000+l.tax_bps))) AS revenue
 FROM order_lines l LEFT JOIN accepted a ON a.order_line_id=l.id GROUP BY l.order_id
), stocks AS (
 SELECT l.order_id,sum(a.shipped::numeric*a.unit_cost_cents) AS cost FROM allocations a JOIN order_lines l ON l.id=a.order_line_id GROUP BY l.order_id
), expenses AS (
 SELECT order_id,sum(gross_cents-deductible_cents) AS cost FROM order_costs GROUP BY order_id
), fees AS (
 SELECT o.id AS order_id,sum(ql.net_cents) AS revenue FROM orders o JOIN quote_lines ql ON ql.quote_id=o.quote_id AND ql.kind<>'tree'
 WHERE EXISTS(SELECT 1 FROM milestones m WHERE m.order_id=o.id AND m.trigger_condition='acceptance' AND m.triggered_at IS NOT NULL)
 GROUP BY o.id
), facts AS (
 SELECT o.id AS order_id,q.net_cents-q.estimated_cost_cents AS estimated_profit_cents,
 coalesce(t.revenue,0)+coalesce(f.revenue,0) AS current_revenue_cents,coalesce(st.cost,0) AS stock_cost_cents,coalesce(e.cost,0) AS other_cost_cents,
 se.net_revenue_cents-se.stock_cost_cents-se.other_cost_cents AS settled_profit_cents
 FROM orders o JOIN quotes q ON q.id=o.quote_id LEFT JOIN confirmed_tree t ON t.order_id=o.id
 LEFT JOIN fees f ON f.order_id=o.id LEFT JOIN stocks st ON st.order_id=o.id LEFT JOIN expenses e ON e.order_id=o.id LEFT JOIN settlements se ON se.order_id=o.id
)
SELECT *,current_revenue_cents-stock_cost_cents-other_cost_cents AS current_profit_cents FROM facts;
