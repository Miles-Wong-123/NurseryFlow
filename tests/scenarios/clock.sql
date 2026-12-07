-- Install only in the private Postgres cluster started by scripts/test-scenarios.
-- Binding the migrations and API queries to this clock keeps source dates, reservations,
-- measurements and shipments consistent while scenarios advance days without waiting.
ALTER ROLE nurseryflow SET search_path TO public, pg_catalog;
SET search_path TO public, pg_catalog;
CREATE TABLE scenario_clock (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  instant timestamptz NOT NULL
);
INSERT INTO scenario_clock (instant) VALUES (pg_catalog.clock_timestamp());
CREATE FUNCTION public.clock_timestamp() RETURNS timestamptz LANGUAGE sql VOLATILE
AS 'SELECT instant FROM public.scenario_clock';
CREATE FUNCTION public.now() RETURNS timestamptz LANGUAGE sql STABLE
AS 'SELECT instant FROM public.scenario_clock';
