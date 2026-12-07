-- A contract may move all deliveries forward. It cannot postpone an earlier quoted line.
CREATE FUNCTION line_arrival_date(contract_date date, quoted_spec jsonb)
RETURNS date LANGUAGE sql IMMUTABLE AS $$
  SELECT LEAST(contract_date, NULLIF(quoted_spec->>'delivery_date', '')::date)
$$;

ALTER TABLE order_lines ADD COLUMN planned_arrival_on date;
UPDATE order_lines l SET planned_arrival_on = line_arrival_date(o.delivery_date, q.spec)
FROM orders o, quote_lines q WHERE l.order_id=o.id AND l.quote_line_id=q.id;
ALTER TABLE order_lines ALTER COLUMN planned_arrival_on SET NOT NULL;

CREATE FUNCTION freeze_line_arrival() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT line_arrival_date(o.delivery_date, q.spec) INTO STRICT NEW.planned_arrival_on
    FROM orders o JOIN quote_lines q ON q.quote_id=o.quote_id
    WHERE o.id=NEW.order_id AND q.id=NEW.quote_line_id;
  ELSIF NEW.planned_arrival_on IS DISTINCT FROM OLD.planned_arrival_on
        OR NEW.quote_line_id IS DISTINCT FROM OLD.quote_line_id OR NEW.order_id IS DISTINCT FROM OLD.order_id THEN
    RAISE EXCEPTION 'Confirmed line schedule is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER freeze_line_arrival_before_write
BEFORE INSERT OR UPDATE OF planned_arrival_on,quote_line_id,order_id ON order_lines
FOR EACH ROW EXECUTE FUNCTION freeze_line_arrival();
CREATE INDEX order_lines_arrival ON order_lines(planned_arrival_on,order_id) WHERE quantity>0;
