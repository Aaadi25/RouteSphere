-- RouteSphere logistics domain. Every table carries org_id; children use composite FKs (org_id, id) so cross-tenant links are impossible.
ALTER TYPE org_role ADD VALUE IF NOT EXISTS 'dispatcher';
ALTER TYPE org_role ADD VALUE IF NOT EXISTS 'driver';
ALTER TYPE org_role ADD VALUE IF NOT EXISTS 'warehouse_operator';
ALTER TYPE org_role ADD VALUE IF NOT EXISTS 'customer';
ALTER TYPE org_role ADD VALUE IF NOT EXISTS 'fleet_admin';

CREATE TYPE shipment_status AS ENUM ('created','assigned','picked_up','in_transit','out_for_delivery','delivered','failed','returned','cancelled');
CREATE TYPE vehicle_status AS ENUM ('active','maintenance','retired');

CREATE TABLE warehouses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code text NOT NULL CHECK (code ~ '^[A-Z0-9-]{2,12}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  address text NOT NULL DEFAULT '',
  lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id), UNIQUE (org_id, code)
);

CREATE TABLE vehicles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  plate text NOT NULL CHECK (length(plate) BETWEEN 2 AND 20),
  kind text NOT NULL DEFAULT 'van' CHECK (kind IN ('bike','van','truck')),
  capacity_kg numeric(10,2) NOT NULL CHECK (capacity_kg > 0 AND capacity_kg <= 40000),
  status vehicle_status NOT NULL DEFAULT 'active',
  home_warehouse_id uuid,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id), UNIQUE (org_id, plate),
  FOREIGN KEY (org_id, home_warehouse_id) REFERENCES warehouses(org_id, id)
);

CREATE TABLE drivers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  license_no text NOT NULL CHECK (length(license_no) BETWEEN 3 AND 40),
  vehicle_id uuid,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id), UNIQUE (org_id, user_id),
  FOREIGN KEY (org_id, user_id) REFERENCES memberships(org_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, vehicle_id) REFERENCES vehicles(org_id, id) ON DELETE SET NULL (vehicle_id)
);
CREATE UNIQUE INDEX drivers_vehicle_uq ON drivers (org_id, vehicle_id) WHERE vehicle_id IS NOT NULL; -- one driver per vehicle

CREATE TABLE route_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  vehicle_id uuid NOT NULL,
  plan_date date NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','completed')),
  algorithm text NOT NULL,
  total_km numeric(10,2) NOT NULL DEFAULT 0,
  total_min numeric(10,1) NOT NULL DEFAULT 0,
  stops jsonb NOT NULL DEFAULT '[]',
  unassigned jsonb NOT NULL DEFAULT '[]',
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, vehicle_id) REFERENCES vehicles(org_id, id) ON DELETE CASCADE
);

CREATE TABLE shipments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  reference text NOT NULL CHECK (reference ~ '^[A-Z0-9-]{3,24}$'),
  customer_id uuid,
  origin_warehouse_id uuid NOT NULL,
  dest_address text NOT NULL CHECK (length(dest_address) BETWEEN 3 AND 300),
  dest_lat double precision NOT NULL CHECK (dest_lat BETWEEN -90 AND 90),
  dest_lng double precision NOT NULL CHECK (dest_lng BETWEEN -180 AND 180),
  weight_kg numeric(10,2) NOT NULL CHECK (weight_kg > 0 AND weight_kg <= 40000),
  window_start timestamptz, window_end timestamptz,
  status shipment_status NOT NULL DEFAULT 'created',
  status_at timestamptz NOT NULL DEFAULT now(),       -- occurred_at of the last APPLIED status event (guards against stale events)
  driver_id uuid, vehicle_id uuid, route_plan_id uuid,
  eta timestamptz,
  is_delayed boolean NOT NULL DEFAULT false,
  label_ref text,
  notes text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (org_id, id), UNIQUE (org_id, reference),
  CHECK (window_end IS NULL OR window_start IS NULL OR window_end > window_start),
  CHECK (status IN ('created','cancelled') OR driver_id IS NOT NULL),            -- any active status needs a driver
  FOREIGN KEY (org_id, customer_id) REFERENCES memberships(org_id, user_id),
  FOREIGN KEY (org_id, origin_warehouse_id) REFERENCES warehouses(org_id, id),
  FOREIGN KEY (org_id, driver_id) REFERENCES drivers(org_id, id),
  FOREIGN KEY (org_id, vehicle_id) REFERENCES vehicles(org_id, id),
  FOREIGN KEY (org_id, route_plan_id) REFERENCES route_plans(org_id, id) ON DELETE SET NULL (route_plan_id)
);
CREATE INDEX shipments_status_idx ON shipments (org_id, status, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX shipments_driver_idx ON shipments (org_id, driver_id) WHERE driver_id IS NOT NULL;
CREATE INDEX shipments_customer_idx ON shipments (org_id, customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX shipments_vehicle_active_idx ON shipments (org_id, vehicle_id) WHERE status IN ('assigned','picked_up','in_transit','out_for_delivery');
CREATE INDEX shipments_late_idx ON shipments (org_id, window_end) WHERE status NOT IN ('delivered','returned','cancelled');

-- Explicit shipment state machine in the DB too (mirrored in src/domain/shipmentStatus.ts)
CREATE FUNCTION enforce_shipment_transition() RETURNS trigger AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
    (OLD.status = 'created'          AND NEW.status IN ('assigned','cancelled')) OR
    (OLD.status = 'assigned'         AND NEW.status IN ('created','picked_up','cancelled')) OR
    (OLD.status = 'picked_up'        AND NEW.status IN ('in_transit')) OR
    (OLD.status = 'in_transit'       AND NEW.status IN ('out_for_delivery','failed')) OR
    (OLD.status = 'out_for_delivery' AND NEW.status IN ('delivered','failed')) OR
    (OLD.status = 'failed'           AND NEW.status IN ('out_for_delivery','returned'))
  ) THEN
    RAISE EXCEPTION 'invalid shipment status transition % -> %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER shipments_transition BEFORE UPDATE ON shipments FOR EACH ROW EXECUTE FUNCTION enforce_shipment_transition();

CREATE TABLE shipment_stops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  shipment_id uuid NOT NULL,
  seq int NOT NULL CHECK (seq >= 1),
  kind text NOT NULL CHECK (kind IN ('pickup','dropoff')),
  address text NOT NULL,
  lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  completed_at timestamptz,
  UNIQUE (shipment_id, seq),
  FOREIGN KEY (org_id, shipment_id) REFERENCES shipments(org_id, id) ON DELETE CASCADE
);

-- Status history: append-only, one row per received status event (applied or not). event_id makes driver retries idempotent.
CREATE TABLE shipment_events (
  id bigserial PRIMARY KEY,
  org_id uuid NOT NULL,
  shipment_id uuid NOT NULL,
  event_id text NOT NULL CHECK (length(event_id) BETWEEN 1 AND 80),
  from_status shipment_status,
  to_status shipment_status NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  applied boolean NOT NULL,
  reason text,
  source text NOT NULL CHECK (source IN ('dispatcher','driver','warehouse','system','agent')),
  actor_id uuid REFERENCES users(id),
  request_id text,
  UNIQUE (org_id, shipment_id, event_id),
  FOREIGN KEY (org_id, shipment_id) REFERENCES shipments(org_id, id) ON DELETE CASCADE
);
CREATE INDEX shipment_events_idx ON shipment_events (org_id, shipment_id, occurred_at, id);

CREATE TABLE delivery_proofs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  shipment_id uuid NOT NULL,
  recipient_name text NOT NULL CHECK (length(recipient_name) BETWEEN 1 AND 120),
  photo_object_key text,
  signature_sha256 text CHECK (signature_sha256 ~ '^[a-f0-9]{64}$'),
  lat double precision CHECK (lat BETWEEN -90 AND 90),
  lng double precision CHECK (lng BETWEEN -180 AND 180),
  captured_at timestamptz NOT NULL,
  captured_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, shipment_id),                      -- one proof per shipment (retry-safe)
  FOREIGN KEY (org_id, shipment_id) REFERENCES shipments(org_id, id) ON DELETE CASCADE
);

CREATE TABLE maintenance_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  vehicle_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('service','repair','inspection','tyres')),
  description text NOT NULL CHECK (length(description) BETWEEN 1 AND 2000),
  due_date date NOT NULL,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','done','cancelled')),
  odometer_km int CHECK (odometer_km >= 0),
  cost numeric(10,2) CHECK (cost >= 0),
  idempotency_key text,
  created_by uuid NOT NULL REFERENCES users(id),
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id), UNIQUE (org_id, idempotency_key),
  CHECK ((status = 'done') = (completed_at IS NOT NULL)),
  FOREIGN KEY (org_id, vehicle_id) REFERENCES vehicles(org_id, id) ON DELETE CASCADE
);
CREATE INDEX maintenance_vehicle_idx ON maintenance_records (org_id, vehicle_id, due_date);

-- CAPSTONE. Raw GPS history: append-only, every received event kept (late / out-of-order / suspect included).
-- (org_id, vehicle_id, event_id) makes duplicate deliveries a no-op.
CREATE TABLE gps_events (
  id bigserial PRIMARY KEY,
  org_id uuid NOT NULL,
  vehicle_id uuid NOT NULL,
  shipment_id uuid,
  event_id text NOT NULL CHECK (length(event_id) BETWEEN 1 AND 80),
  lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  speed_kmh real CHECK (speed_kmh >= 0 AND speed_kmh <= 300),
  recorded_at timestamptz NOT NULL,                  -- device clock (event time)
  received_at timestamptz NOT NULL DEFAULT now(),    -- server clock (processing time)
  quality text NOT NULL CHECK (quality IN ('ok','late','suspect')),
  UNIQUE (org_id, vehicle_id, event_id),
  FOREIGN KEY (org_id, vehicle_id) REFERENCES vehicles(org_id, id) ON DELETE CASCADE
);
CREATE INDEX gps_events_vehicle_time_idx ON gps_events (org_id, vehicle_id, recorded_at DESC);
CREATE TRIGGER gps_events_append_only BEFORE UPDATE OR DELETE ON gps_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Latest-position projection. Only ever moves FORWARD in event time (see tracking.service.ts upsert WHERE clause).
CREATE TABLE vehicle_positions (
  org_id uuid NOT NULL,
  vehicle_id uuid NOT NULL,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  speed_kmh real,
  recorded_at timestamptz NOT NULL,
  event_id text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, vehicle_id),
  FOREIGN KEY (org_id, vehicle_id) REFERENCES vehicles(org_id, id) ON DELETE CASCADE
);

-- Mock shipping-label provider ledger (idempotency key = shipment id)
CREATE TABLE integration_calls (
  id bigserial PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider text NOT NULL,
  idempotency_key text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('ok','rate_limited','error')),
  response jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX integration_calls_ok_uq ON integration_calls (org_id, provider, idempotency_key) WHERE outcome = 'ok';

-- AI over logistics records: new chunk source types; agent runs are no longer bound to a project.
ALTER TABLE ai_chunks DROP CONSTRAINT ai_chunks_source_type_check;
ALTER TABLE ai_chunks ADD CONSTRAINT ai_chunks_source_type_check CHECK (source_type IN ('task','comment','workflow_rule','shipment','maintenance'));
ALTER TABLE ai_chunks ADD COLUMN shipment_id uuid;
ALTER TABLE ai_agent_runs ALTER COLUMN project_id DROP NOT NULL;
