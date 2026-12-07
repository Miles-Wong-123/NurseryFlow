-- Identify exactly which alternative specification the customer accepted.
CREATE FUNCTION measured_spec(species text, diameter_basis text, diameter numeric, unit text, tree_shape text)
RETURNS jsonb LANGUAGE SQL IMMUTABLE AS $$
  SELECT jsonb_build_object('species',species,'measurement',diameter_basis,'diameter',diameter,'unit',unit,'tree_shape',tree_shape)
$$;
ALTER TABLE inquiry_substitutions ADD COLUMN approved_spec jsonb;
UPDATE inquiry_substitutions s SET approved_spec=(
  SELECT measured_spec(b.species,m.diameter_basis,m.diameter,m.unit,m.tree_shape)
  FROM measurements m JOIN batches b ON b.id=m.batch_id
  WHERE m.batch_id=s.batch_id AND m.created_at<=s.created_at
  ORDER BY m.measured_on DESC,m.created_at DESC LIMIT 1
);

-- Eligibility is independent of free quantity. A valid reservation may occupy every tree in a batch.
CREATE VIEW eligible_inquiry_batches AS
SELECT i.id AS inquiry_line_id,i.project_id,b.id AS batch_id,b.code,b.species,b.diameter_basis,b.diameter,b.unit,
  b.tree_shape,b.measured_on,b.available,b.unit_cost_cents,(s.batch_id IS NOT NULL) AS substitute,b.cost_confirmed,
  b.qualified,b.locked,b.reserved
FROM inquiry_lines i JOIN inventory_with_cost b ON b.ready_date<=i.delivery_date AND NOT b.paused AND b.measurement_valid
LEFT JOIN inquiry_substitutions s ON s.inquiry_line_id=i.id AND s.batch_id=b.id
  AND s.approved_spec=measured_spec(b.species,b.diameter_basis,b.diameter,b.unit,b.tree_shape)
WHERE i.confirmed AND (coalesce(i.tree_shape,'')='' OR b.photo_verified) AND (s.batch_id IS NOT NULL OR
 (b.species=i.species AND b.diameter_basis=i.measurement AND b.unit=i.unit AND b.diameter BETWEEN i.min_size AND i.max_size
  AND (coalesce(i.tree_shape,'')='' OR b.tree_shape=i.tree_shape)));
CREATE OR REPLACE VIEW inquiry_candidates AS
SELECT inquiry_line_id,project_id,batch_id,code,species,diameter_basis,diameter,unit,tree_shape,measured_on,
  available,unit_cost_cents,substitute,cost_confirmed FROM eligible_inquiry_batches WHERE available>0;

CREATE OR REPLACE VIEW inquiry_supply AS
WITH held_by_batch AS (
  SELECT inquiry_line_id,batch_id,sum(quantity) AS own_hold FROM reservations
  WHERE status='active' AND expires_at>clock_timestamp() GROUP BY inquiry_line_id,batch_id
), inventory AS (
  SELECT b.inquiry_line_id,sum(b.available) AS free,
    sum(greatest(0,least(coalesce(r.own_hold,0),b.qualified-b.locked-b.reserved+coalesce(r.own_hold,0)))) AS held
  FROM eligible_inquiry_batches b LEFT JOIN held_by_batch r USING(inquiry_line_id,batch_id) GROUP BY b.inquiry_line_id
), contracts AS (
  SELECT ql.inquiry_line_id,sum(l.quantity) AS allocated FROM order_lines l JOIN quote_lines ql ON ql.id=l.quote_line_id
  JOIN orders o ON o.id=l.order_id WHERE o.status<>'cancelled' GROUP BY ql.inquiry_line_id
), quantities AS (
  SELECT i.id AS inquiry_line_id,i.project_id,i.quantity,least(i.quantity,coalesce(c.allocated,0))::bigint AS allocated_quantity,
    least(greatest(i.quantity-coalesce(c.allocated,0),0),coalesce(v.held,0))::bigint AS reserved_quantity,
    coalesce(v.free,0) AS free FROM inquiry_lines i LEFT JOIN inventory v ON v.inquiry_line_id=i.id
    LEFT JOIN contracts c ON c.inquiry_line_id=i.id WHERE i.confirmed
), supply AS (
 SELECT *,quantity-allocated_quantity-reserved_quantity AS remaining_quantity FROM quantities
)
SELECT inquiry_line_id,project_id,quantity,least(remaining_quantity,free)::bigint AS available,
  greatest(remaining_quantity-free,0)::bigint AS gap,allocated_quantity,reserved_quantity,remaining_quantity FROM supply;

-- A missing stock cost must not become a zero-cost profit. Closed historical settlements retain their confirmed totals.
ALTER VIEW order_profits RENAME TO order_profit_amounts;
CREATE VIEW order_profits AS
SELECT f.order_id,f.estimated_profit_cents,f.current_revenue_cents,f.stock_cost_cents,f.other_cost_cents,f.settled_profit_cents,
  CASE WHEN missing.count IS NULL THEN f.current_profit_cents END AS current_profit_cents,
  coalesce(missing.count,0) AS pending_stock_batches
FROM order_profit_amounts f LEFT JOIN (
  SELECT l.order_id,count(DISTINCT a.batch_id)::int AS count FROM allocations a JOIN order_lines l ON l.id=a.order_line_id
  WHERE a.shipped>0 AND NOT a.cost_confirmed AND NOT EXISTS(SELECT 1 FROM settlements s WHERE s.order_id=l.order_id) GROUP BY l.order_id
) missing USING(order_id);
