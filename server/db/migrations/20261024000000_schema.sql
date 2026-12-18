-- migrate:up

-- Squashes 20260310000000_schema … 20261024000000_squash_root.
-- Named after the last of them, so databases that ran those skip this file.

CREATE EXTENSION IF NOT EXISTS timescaledb;

CREATE TYPE column_kind AS ENUM ('field', 'tag');

CREATE TYPE column_type AS ENUM (
    'int16',
    'uint16',
    'int32',
    'uint32',
    'int64',
    'uint64',
    'float32',
    'float64',
    'bool',
    'string'
);

CREATE TABLE databases (
    id         int8 GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name       text COLLATE "C" NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tokens (
    id            int8 GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name          text COLLATE "C" NOT NULL UNIQUE,
    prefix        text NOT NULL,
    hash          bytea NOT NULL UNIQUE,
    permissions   text[] NOT NULL,
    all_databases bool NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    expires_at    timestamptz,
    last_used_at  timestamptz,
    -- Minting token's name. No FK, so it outlives the creator.
    created_by    text
);

CREATE TABLE token_databases (
    token_id    int8 NOT NULL REFERENCES tokens (id) ON DELETE CASCADE,
    database_id int8 NOT NULL REFERENCES databases (id) ON DELETE CASCADE,
    PRIMARY KEY (token_id, database_id)
);

CREATE TABLE tables (
    id          int8 GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    database_id int8 NOT NULL REFERENCES databases (id) ON DELETE CASCADE,
    name        text COLLATE "C" NOT NULL,
    title       text,
    description text,
    properties  text[],
    UNIQUE (database_id, name)
);

CREATE TABLE attributes (
    id          int8 GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    database_id int8 NOT NULL REFERENCES databases (id) ON DELETE CASCADE,
    name        text COLLATE "C" NOT NULL,
    type        column_type NOT NULL,
    unit        text,
    description text,
    display     jsonb,
    UNIQUE (database_id, name)
);

CREATE TABLE columns (
    id               int8 GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    table_id         int8 NOT NULL REFERENCES tables (id) ON DELETE CASCADE,
    -- NULL: ad hoc column.
    attribute_id     int8 REFERENCES attributes (id) ON DELETE RESTRICT,
    name             text COLLATE "C" NOT NULL,
    kind             column_kind NOT NULL,
    type             column_type NOT NULL,
    unit             text,
    pre_aggregate_fn text,
    description      text,
    UNIQUE (table_id, name),
    CHECK ((kind = 'tag') = (type = 'string')),
    CHECK (kind = 'field' OR pre_aggregate_fn IS NULL),
    CHECK (kind = 'field' OR unit IS NULL)
);
CREATE INDEX ON columns (attribute_id);
-- Each attribute and pre_aggregate_fn at most once per table.
CREATE UNIQUE INDEX ON columns (table_id, attribute_id, pre_aggregate_fn)
    NULLS NOT DISTINCT WHERE attribute_id IS NOT NULL;

CREATE TABLE tag_sets (
    id       int8 GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    table_id int8 NOT NULL REFERENCES tables (id) ON DELETE CASCADE,
    tags     jsonb NOT NULL,
    UNIQUE (table_id, tags),
    CHECK (jsonb_typeof(tags) = 'object')
);
CREATE INDEX ON tag_sets USING gin (tags jsonb_path_ops);

-- No FKs: they'd cost a lookup per inserted row and a cascade across every chunk.
-- The server deletes points itself, under a per-database advisory lock.
CREATE TABLE data (
    -- 8-byte columns only: no alignment padding.
    time       timestamptz NOT NULL,
    value      float8 NOT NULL,
    column_id  int8 NOT NULL,
    tag_set_id int8 NOT NULL,
    -- column_id first: every scan filters on it, not always on tag_set_id (benchmarked).
    UNIQUE (column_id, tag_set_id, time)
) WITH (
    tsdb.hypertable,
    tsdb.partition_column       = 'time',
    tsdb.chunk_interval         = '1 day',
    tsdb.create_default_indexes = false,
    tsdb.enable_columnstore,
    tsdb.segmentby              = 'column_id, tag_set_id',
    tsdb.orderby                = 'time DESC',
    tsdb.sparse_index           = 'minmax(value)'
);

-- migrate:down

DO $$ BEGIN RAISE EXCEPTION 'forward-only migration'; END $$;
