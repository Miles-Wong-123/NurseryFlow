ALTER TABLE measurements
  ADD COLUMN diameter_max numeric CHECK (diameter_max >= diameter),
  ADD COLUMN crown_min_m numeric CHECK (crown_min_m > 0),
  ADD COLUMN crown_max_m numeric CHECK (crown_max_m IS NULL OR (crown_min_m IS NOT NULL AND crown_max_m >= crown_min_m)),
  ADD COLUMN height_min_m numeric CHECK (height_min_m > 0),
  ADD COLUMN planned_root_ball_cm numeric CHECK (planned_root_ball_cm > 0);
ALTER TABLE inquiry_lines
  ADD COLUMN min_crown_m numeric CHECK (min_crown_m > 0),
  ADD COLUMN min_height_m numeric CHECK (min_height_m > 0),
  ADD COLUMN min_root_ball_cm numeric CHECK (min_root_ball_cm > 0);
ALTER TABLE shipment_lines ADD COLUMN actual_root_ball_cm numeric CHECK (actual_root_ball_cm > 0);

-- Preserve the established column order when extending the stock projections.
CREATE OR REPLACE VIEW inventory_available AS
WITH held AS (
  SELECT batch_id,sum(quantity)::integer AS reserved FROM reservations
  WHERE status='active' AND expires_at>clock_timestamp() GROUP BY batch_id
), booked AS (
  SELECT batch_id,sum(quantity-shipped)::integer AS locked FROM allocations GROUP BY batch_id
), stock AS (
  SELECT b.id,b.code,b.plot_id,b.parent_id,b.species,b.source,b.planted_on,b.manager,b.ready_date,b.paused,
    b.on_hand,b.qualified,b.unit_cost_cents,b.version,p.name AS plot_name,
    coalesce(h.reserved,0) AS reserved,coalesce(a.locked,0) AS locked,
    m.measured_on,m.diameter,m.diameter_basis,m.unit,m.tree_shape,m.photo_id IS NOT NULL AS photo_verified,
    coalesce(m.measured_on BETWEEN (timezone('Asia/Shanghai',clock_timestamp())::date - s.measurement_days)
           AND timezone('Asia/Shanghai',clock_timestamp())::date,false) AS measurement_valid,
    m.diameter_max,m.crown_min_m,m.crown_max_m,m.height_min_m,m.planned_root_ball_cm,m.photo_id
  FROM batches b JOIN plots p ON p.id=b.plot_id CROSS JOIN inventory_settings s
  LEFT JOIN held h ON h.batch_id=b.id LEFT JOIN booked a ON a.batch_id=b.id
  LEFT JOIN LATERAL (SELECT * FROM measurements WHERE batch_id=b.id ORDER BY measured_on DESC,created_at DESC LIMIT 1) m ON true
)
SELECT id,code,plot_id,parent_id,species,source,planted_on,manager,ready_date,paused,on_hand,qualified,unit_cost_cents,version,
  plot_name,reserved,locked,measured_on,diameter,diameter_basis,unit,tree_shape,photo_verified,measurement_valid,
  CASE WHEN paused OR NOT measurement_valid THEN 0 ELSE greatest(qualified-reserved-locked,0) END AS available,
  greatest(locked+reserved-qualified,0) AS shortfall,diameter_max,crown_min_m,crown_max_m,height_min_m,planned_root_ball_cm,photo_id
FROM stock;

CREATE OR REPLACE VIEW inventory_with_cost AS
SELECT a.id,a.code,a.plot_id,a.parent_id,a.species,a.source,a.planted_on,a.manager,a.ready_date,a.paused,a.on_hand,a.qualified,
  a.unit_cost_cents,a.version,a.plot_name,a.reserved,a.locked,a.measured_on,a.diameter,a.diameter_basis,a.unit,a.tree_shape,
  a.photo_verified,a.measurement_valid,a.available,a.shortfall,b.cost_confirmed,
  a.diameter_max,a.crown_min_m,a.crown_max_m,a.height_min_m,a.planned_root_ball_cm,a.photo_id
FROM inventory_available a JOIN batches b ON b.id=a.id;

-- Legacy single-value measurements retain their original approval fingerprint.
CREATE FUNCTION measured_spec(b inventory_with_cost) RETURNS jsonb LANGUAGE SQL IMMUTABLE AS $$
  SELECT measured_spec(b.species,b.diameter_basis,b.diameter,b.unit,b.tree_shape)
    || jsonb_strip_nulls(jsonb_build_object('diameter_max',b.diameter_max,'crown_min_m',b.crown_min_m,
      'crown_max_m',b.crown_max_m,'height_min_m',b.height_min_m,'planned_root_ball_cm',b.planned_root_ball_cm))
$$;

-- Apply the same checks to live inquiries and immutable quote-line specifications.
CREATE FUNCTION check_measured_spec(b inventory_with_cost, wanted jsonb)
RETURNS TABLE(missing text[], mismatch text[]) LANGUAGE SQL IMMUTABLE AS $$
  SELECT array_remove(ARRAY[
    CASE WHEN wanted->>'min_crown_m' IS NOT NULL AND b.crown_min_m IS NULL THEN '冠幅待复测' END,
    CASE WHEN wanted->>'min_height_m' IS NOT NULL AND b.height_min_m IS NULL THEN '最低株高待复测' END,
    CASE WHEN wanted->>'min_root_ball_cm' IS NOT NULL AND b.planned_root_ball_cm IS NULL THEN '计划土球待复测' END
  ],NULL), array_remove(ARRAY[
    CASE WHEN b.species IS DISTINCT FROM wanted->>'species' THEN '树种不符' END,
    CASE WHEN b.diameter_basis IS DISTINCT FROM wanted->>'measurement' OR b.unit IS DISTINCT FROM wanted->>'unit' THEN '测量口径或单位不符' END,
    CASE WHEN wanted->>'min_size' IS NULL THEN '需求规格下限缺失' END,
    CASE WHEN b.diameter < (wanted->>'min_size')::numeric OR coalesce(b.diameter_max,b.diameter) > (wanted->>'max_size')::numeric
      THEN format('实测规格范围 %s–%s %s，需求 %s–%s %s',b.diameter,coalesce(b.diameter_max,b.diameter),b.unit,wanted->>'min_size',wanted->>'max_size',wanted->>'unit') END,
    CASE WHEN coalesce(wanted->>'tree_shape','')<>'' AND b.tree_shape<>wanted->>'tree_shape' THEN '树形不符' END,
    CASE WHEN b.crown_min_m < (wanted->>'min_crown_m')::numeric
      THEN format('冠幅下限 %s m，要求至少 %s m',b.crown_min_m,wanted->>'min_crown_m') END,
    CASE WHEN b.height_min_m < (wanted->>'min_height_m')::numeric
      THEN format('最低株高 %s m，要求至少 %s m',b.height_min_m,wanted->>'min_height_m') END,
    CASE WHEN b.planned_root_ball_cm < (wanted->>'min_root_ball_cm')::numeric
      THEN format('计划土球 %s cm，要求至少 %s cm',b.planned_root_ball_cm,wanted->>'min_root_ball_cm') END
  ],NULL)
$$;

CREATE VIEW inquiry_batch_assessments AS
WITH checks AS (
SELECT i.id AS inquiry_line_id,i.project_id,b.id AS batch_id,b.code,b.species,b.diameter_basis,b.diameter,b.unit,
  b.tree_shape,b.measured_on,b.available,b.unit_cost_cents,b.cost_confirmed,b.qualified,b.locked,b.reserved,
  b.diameter_max,b.crown_min_m,b.crown_max_m,b.height_min_m,b.planned_root_ball_cm,b.photo_id,i.min_root_ball_cm,
  b.measurement_valid,b.photo_verified,measured_spec(b) AS current_spec,
  coalesce(s.approved_spec=measured_spec(b) AND length(trim(s.customer_confirmation))>0,false) AS substitute,
  check_spec.mismatch AS spec_issues, check_spec.missing || array_remove(ARRAY[
    CASE WHEN NOT b.measurement_valid THEN '实测缺失或过期，待复测' END,
    CASE WHEN b.paused THEN '批次暂停供苗' END,
    CASE WHEN b.ready_date>i.delivery_date THEN '预计出圃晚于交期' END,
    CASE WHEN coalesce(i.tree_shape,'')<>'' AND NOT b.photo_verified THEN '缺少树形照片' END
  ],NULL) AS blockers
FROM inquiry_lines i JOIN inventory_with_cost b ON b.species=i.species
CROSS JOIN LATERAL check_measured_spec(b,to_jsonb(i)) check_spec
LEFT JOIN inquiry_substitutions s ON s.inquiry_line_id=i.id AND s.batch_id=b.id
WHERE i.confirmed
)
SELECT checks.*, cardinality(blockers)=0 AND cardinality(spec_issues)>0 AND NOT substitute AND (
  available>0 OR EXISTS (SELECT 1 FROM reservations r WHERE r.inquiry_line_id=checks.inquiry_line_id AND r.batch_id=checks.batch_id
    AND r.status='active' AND r.expires_at>clock_timestamp()) OR EXISTS (
    SELECT 1 FROM allocations a JOIN order_lines l ON l.id=a.order_line_id JOIN quote_lines q ON q.id=l.quote_line_id
    WHERE q.inquiry_line_id=checks.inquiry_line_id AND a.batch_id=checks.batch_id AND a.quantity>a.shipped)
  ) AS can_substitute FROM checks;

CREATE OR REPLACE VIEW eligible_inquiry_batches AS
SELECT inquiry_line_id,project_id,batch_id,code,species,diameter_basis,diameter,unit,tree_shape,measured_on,
  available,unit_cost_cents,substitute,cost_confirmed,qualified,locked,reserved,
  diameter_max,crown_min_m,crown_max_m,height_min_m,planned_root_ball_cm,photo_id,min_root_ball_cm
FROM inquiry_batch_assessments WHERE cardinality(blockers)=0 AND (substitute OR cardinality(spec_issues)=0);

CREATE OR REPLACE VIEW inquiry_candidates AS
SELECT inquiry_line_id,project_id,batch_id,code,species,diameter_basis,diameter,unit,tree_shape,measured_on,
  available,unit_cost_cents,substitute,cost_confirmed,diameter_max,crown_min_m,crown_max_m,height_min_m,planned_root_ball_cm,photo_id,min_root_ball_cm
FROM eligible_inquiry_batches WHERE available>0;
