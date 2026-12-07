ALTER TABLE measurements
  ADD COLUMN dbh_min_cm numeric,
  ADD COLUMN dbh_max_cm numeric,
  ADD COLUMN ground_min_cm numeric,
  ADD COLUMN ground_max_cm numeric,
  ADD COLUMN height_max_m numeric,
  ADD CHECK ((dbh_min_cm IS NULL) = (dbh_max_cm IS NULL) AND dbh_min_cm > 0 AND dbh_max_cm >= dbh_min_cm),
  ADD CHECK ((ground_min_cm IS NULL) = (ground_max_cm IS NULL) AND ground_min_cm > 0 AND ground_max_cm >= ground_min_cm),
  ADD CHECK (height_max_m IS NULL OR (height_min_m IS NOT NULL AND height_max_m >= height_min_m));

-- Keep the public view column order and select every range from the same latest observation.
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
    m.diameter_max,m.crown_min_m,m.crown_max_m,m.height_min_m,m.planned_root_ball_cm,m.photo_id,
    m.dbh_min_cm,m.dbh_max_cm,m.ground_min_cm,m.ground_max_cm,m.height_max_m
  FROM batches b JOIN plots p ON p.id=b.plot_id CROSS JOIN inventory_settings s
  LEFT JOIN held h ON h.batch_id=b.id LEFT JOIN booked a ON a.batch_id=b.id
  LEFT JOIN LATERAL (SELECT * FROM measurements WHERE batch_id=b.id ORDER BY measured_on DESC,created_at DESC LIMIT 1) m ON true
)
SELECT id,code,plot_id,parent_id,species,source,planted_on,manager,ready_date,paused,on_hand,qualified,unit_cost_cents,version,
  plot_name,reserved,locked,measured_on,diameter,diameter_basis,unit,tree_shape,photo_verified,measurement_valid,
  CASE WHEN paused OR NOT measurement_valid THEN 0 ELSE greatest(qualified-reserved-locked,0) END AS available,
  greatest(locked+reserved-qualified,0) AS shortfall,diameter_max,crown_min_m,crown_max_m,height_min_m,planned_root_ball_cm,photo_id,
  dbh_min_cm,dbh_max_cm,ground_min_cm,ground_max_cm,height_max_m
FROM stock;

CREATE OR REPLACE VIEW inventory_with_cost AS
SELECT a.id,a.code,a.plot_id,a.parent_id,a.species,a.source,a.planted_on,a.manager,a.ready_date,a.paused,a.on_hand,a.qualified,
  a.unit_cost_cents,a.version,a.plot_name,a.reserved,a.locked,a.measured_on,a.diameter,a.diameter_basis,a.unit,a.tree_shape,
  a.photo_verified,a.measurement_valid,a.available,a.shortfall,b.cost_confirmed,
  a.diameter_max,a.crown_min_m,a.crown_max_m,a.height_min_m,a.planned_root_ball_cm,a.photo_id,
  a.dbh_min_cm,a.dbh_max_cm,a.ground_min_cm,a.ground_max_cm,a.height_max_m
FROM inventory_available a JOIN batches b ON b.id=a.id;

-- Null fields never enter the fingerprint, preserving approvals on existing measurements.
CREATE OR REPLACE FUNCTION measured_spec(b inventory_with_cost) RETURNS jsonb LANGUAGE SQL IMMUTABLE AS $$
  SELECT measured_spec(b.species,b.diameter_basis,b.diameter,b.unit,b.tree_shape)
    || jsonb_strip_nulls(jsonb_build_object('diameter_max',b.diameter_max,'crown_min_m',b.crown_min_m,
      'crown_max_m',b.crown_max_m,'height_min_m',b.height_min_m,'planned_root_ball_cm',b.planned_root_ball_cm,
      'dbh_min_cm',b.dbh_min_cm,'dbh_max_cm',b.dbh_max_cm,'ground_min_cm',b.ground_min_cm,
      'ground_max_cm',b.ground_max_cm,'height_max_m',b.height_max_m))
$$;

CREATE FUNCTION measurement_range_for_basis(b inventory_with_cost, basis text)
RETURNS TABLE(lower_size numeric, upper_size numeric, size_unit text, canonical boolean)
LANGUAGE SQL IMMUTABLE AS $$
  WITH observed AS (
    SELECT CASE basis WHEN 'dbh' THEN b.dbh_min_cm WHEN 'ground' THEN b.ground_min_cm
                      WHEN 'crown' THEN b.crown_min_m WHEN 'height' THEN b.height_min_m END AS lo,
           CASE basis WHEN 'dbh' THEN b.dbh_max_cm WHEN 'ground' THEN b.ground_max_cm
                      WHEN 'crown' THEN b.crown_max_m WHEN 'height' THEN b.height_max_m END AS hi,
           CASE WHEN basis IN ('dbh','ground') THEN 'cm' WHEN basis IN ('crown','height') THEN 'm' END AS unit
  ), chosen AS (
    -- Older primary observations represented a single exact value with a null diameter_max.
    -- A secondary minimum with no maximum only certifies a lower bound.
    SELECT *, hi IS NULL AND b.diameter_basis=basis AS use_primary FROM observed
  )
  SELECT CASE WHEN use_primary THEN b.diameter ELSE lo END,
         CASE WHEN use_primary THEN coalesce(b.diameter_max,b.diameter) ELSE hi END,
         CASE WHEN use_primary THEN b.unit ELSE unit END,
         CASE WHEN use_primary THEN false ELSE lo IS NOT NULL END
  FROM chosen
$$;

-- Keep PostgreSQL from expanding these per-batch checks repeatedly inside the supply views.
CREATE OR REPLACE FUNCTION check_measured_spec(b inventory_with_cost, wanted jsonb)
RETURNS TABLE(missing text[], mismatch text[]) LANGUAGE SQL IMMUTABLE ROWS 1 SET jit = off AS $$
  WITH dimensions AS (
    SELECT r.*, CASE
      WHEN size_unit=wanted->>'unit' THEN 1
      WHEN canonical AND size_unit='cm' AND wanted->>'unit'='m' THEN 0.01
      WHEN canonical AND size_unit='m' AND wanted->>'unit'='cm' THEN 100 END AS scale,
      coalesce(b.crown_min_m, CASE WHEN b.diameter_basis='crown' THEN
        b.diameter * CASE b.unit WHEN 'cm' THEN 0.01 WHEN 'm' THEN 1 END END) AS crown_m,
      coalesce(b.height_min_m, CASE WHEN b.diameter_basis='height' THEN
        b.diameter * CASE b.unit WHEN 'cm' THEN 0.01 WHEN 'm' THEN 1 END END) AS height_m
    FROM measurement_range_for_basis(b,wanted->>'measurement') r
  )
  SELECT array_remove(ARRAY[
    CASE WHEN lower_size IS NOT NULL AND upper_size IS NULL AND wanted->>'max_size' IS NOT NULL THEN '规格上限待复测' END,
    CASE WHEN wanted->>'min_crown_m' IS NOT NULL AND crown_m IS NULL THEN '冠幅待复测' END,
    CASE WHEN wanted->>'min_height_m' IS NOT NULL AND height_m IS NULL THEN '最低株高待复测' END,
    CASE WHEN wanted->>'min_root_ball_cm' IS NOT NULL AND b.planned_root_ball_cm IS NULL THEN '计划土球待复测' END
  ],NULL), array_remove(ARRAY[
    CASE WHEN b.species IS DISTINCT FROM wanted->>'species' THEN '树种不符' END,
    CASE WHEN lower_size IS NULL OR scale IS NULL THEN '测量口径或单位不符' END,
    CASE WHEN wanted->>'min_size' IS NULL THEN '需求规格下限缺失' END,
    CASE WHEN lower_size * scale < (wanted->>'min_size')::numeric OR upper_size * scale > (wanted->>'max_size')::numeric
      THEN format('实测规格范围 %s–%s %s，需求 %s–%s %s',lower_size,upper_size,size_unit,wanted->>'min_size',wanted->>'max_size',wanted->>'unit') END,
    CASE WHEN coalesce(wanted->>'tree_shape','')<>'' AND b.tree_shape<>wanted->>'tree_shape' THEN '树形不符' END,
    CASE WHEN crown_m < (wanted->>'min_crown_m')::numeric
      THEN format('冠幅下限 %s m，要求至少 %s m',crown_m,wanted->>'min_crown_m') END,
    CASE WHEN height_m < (wanted->>'min_height_m')::numeric
      THEN format('最低株高 %s m，要求至少 %s m',height_m,wanted->>'min_height_m') END,
    CASE WHEN b.planned_root_ball_cm < (wanted->>'min_root_ball_cm')::numeric
      THEN format('计划土球 %s cm，要求至少 %s cm',b.planned_root_ball_cm,wanted->>'min_root_ball_cm') END
  ],NULL)
  FROM dimensions
$$;

CREATE OR REPLACE VIEW inquiry_batch_assessments AS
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
  ],NULL) AS blockers,
  b.dbh_min_cm,b.dbh_max_cm,b.ground_min_cm,b.ground_max_cm,b.height_max_m
FROM inquiry_lines i JOIN inventory_with_cost b ON b.species=i.species
CROSS JOIN LATERAL check_measured_spec(b,to_jsonb(i)) check_spec
LEFT JOIN inquiry_substitutions s ON s.inquiry_line_id=i.id AND s.batch_id=b.id
WHERE i.confirmed
)
SELECT inquiry_line_id,project_id,batch_id,code,species,diameter_basis,diameter,unit,
  tree_shape,measured_on,available,unit_cost_cents,cost_confirmed,qualified,locked,reserved,
  diameter_max,crown_min_m,crown_max_m,height_min_m,planned_root_ball_cm,photo_id,min_root_ball_cm,
  measurement_valid,photo_verified,current_spec,substitute,spec_issues,blockers,
  cardinality(blockers)=0 AND cardinality(spec_issues)>0 AND NOT substitute AND (
    available>0 OR EXISTS (SELECT 1 FROM reservations r WHERE r.inquiry_line_id=checks.inquiry_line_id AND r.batch_id=checks.batch_id
      AND r.status='active' AND r.expires_at>clock_timestamp()) OR EXISTS (
      SELECT 1 FROM allocations a JOIN order_lines l ON l.id=a.order_line_id JOIN quote_lines q ON q.id=l.quote_line_id
      WHERE q.inquiry_line_id=checks.inquiry_line_id AND a.batch_id=checks.batch_id AND a.quantity>a.shipped)
  ) AS can_substitute,dbh_min_cm,dbh_max_cm,ground_min_cm,ground_max_cm,height_max_m
FROM checks;

CREATE OR REPLACE VIEW eligible_inquiry_batches AS
SELECT inquiry_line_id,project_id,batch_id,code,species,diameter_basis,diameter,unit,tree_shape,measured_on,
  available,unit_cost_cents,substitute,cost_confirmed,qualified,locked,reserved,
  diameter_max,crown_min_m,crown_max_m,height_min_m,planned_root_ball_cm,photo_id,min_root_ball_cm,
  dbh_min_cm,dbh_max_cm,ground_min_cm,ground_max_cm,height_max_m
FROM inquiry_batch_assessments WHERE cardinality(blockers)=0 AND (substitute OR cardinality(spec_issues)=0);

CREATE OR REPLACE VIEW inquiry_candidates AS
SELECT inquiry_line_id,project_id,batch_id,code,species,diameter_basis,diameter,unit,tree_shape,measured_on,
  available,unit_cost_cents,substitute,cost_confirmed,diameter_max,crown_min_m,crown_max_m,height_min_m,planned_root_ball_cm,photo_id,min_root_ball_cm,
  dbh_min_cm,dbh_max_cm,ground_min_cm,ground_max_cm,height_max_m
FROM eligible_inquiry_batches WHERE available>0;
