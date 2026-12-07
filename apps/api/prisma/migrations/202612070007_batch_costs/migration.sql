ALTER TABLE batches ADD COLUMN cost_confirmed boolean NOT NULL DEFAULT false;
ALTER TABLE allocations ADD COLUMN cost_confirmed boolean NOT NULL DEFAULT false;
UPDATE batches SET cost_confirmed=true WHERE unit_cost_cents>0;
UPDATE allocations SET cost_confirmed=true WHERE unit_cost_cents>0;

CREATE VIEW inventory_with_cost AS SELECT a.*, b.cost_confirmed
FROM inventory_available a JOIN batches b ON b.id=a.id;

CREATE FUNCTION protect_known_allocation_cost() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.cost_confirmed AND (NOT NEW.cost_confirmed OR NEW.unit_cost_cents<>OLD.unit_cost_cents) THEN
    RAISE EXCEPTION 'Confirmed allocation cost is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER allocations_confirmed_cost BEFORE UPDATE OF cost_confirmed,unit_cost_cents ON allocations
FOR EACH ROW EXECUTE FUNCTION protect_known_allocation_cost();
