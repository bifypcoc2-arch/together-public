"""Private pair, observations and delivery state."""
from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

def upgrade():
    op.execute("""
    CREATE TABLE users (
        id uuid PRIMARY KEY, email text UNIQUE NOT NULL, name text NOT NULL,
        settings jsonb NOT NULL DEFAULT '{}'::jsonb
    );
    CREATE TABLE sessions (
        id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
        refresh text NOT NULL UNIQUE, expires timestamptz NOT NULL
    );
    CREATE TABLE login_codes (
        email text PRIMARY KEY, digest text NOT NULL, expires timestamptz NOT NULL,
        attempts integer NOT NULL DEFAULT 0
    );
    CREATE TABLE pairs (
        id uuid PRIMARY KEY, a uuid NOT NULL REFERENCES users ON DELETE CASCADE,
        b uuid NOT NULL REFERENCES users ON DELETE CASCADE, created timestamptz NOT NULL DEFAULT now(),
        CHECK(a <> b)
    );
    CREATE TABLE invites (
        digest text PRIMARY KEY, creator uuid UNIQUE NOT NULL REFERENCES users ON DELETE CASCADE,
        recipient text NOT NULL, expires timestamptz NOT NULL
    );
    CREATE TABLE devices (
        id uuid PRIMARY KEY, owner uuid NOT NULL REFERENCES users ON DELETE CASCADE,
        session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
        pair_id uuid REFERENCES pairs ON DELETE SET NULL, token text UNIQUE,
        platform text NOT NULL CHECK(platform IN ('ios','android')),
        created timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE observations (
        owner uuid NOT NULL REFERENCES users ON DELETE CASCADE, device uuid NOT NULL,
        pair_id uuid REFERENCES pairs ON DELETE CASCADE, id text NOT NULL,
        category text NOT NULL, occurred timestamptz NOT NULL,
        received timestamptz NOT NULL DEFAULT now(), payload bytea NOT NULL,
        PRIMARY KEY(device, id)
    );
    CREATE INDEX observations_timeline ON observations(owner, category, occurred DESC);
    CREATE TABLE zones (
        id uuid PRIMARY KEY, owner uuid NOT NULL REFERENCES users ON DELETE CASCADE,
        payload bytea NOT NULL
    );
    CREATE TABLE zone_states (
        zone uuid PRIMARY KEY REFERENCES zones ON DELETE CASCADE, inside boolean NOT NULL,
        observed timestamptz NOT NULL
    );
    CREATE TABLE audit (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        owner uuid NOT NULL REFERENCES users ON DELETE CASCADE,
        viewer uuid NOT NULL REFERENCES users ON DELETE CASCADE, path text NOT NULL,
        created timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE push_tokens (
        token_hash text PRIMARY KEY, session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
        platform text NOT NULL, payload bytea NOT NULL
    );
    CREATE TABLE outbox (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        pair_id uuid NOT NULL REFERENCES pairs ON DELETE CASCADE,
        owner uuid NOT NULL REFERENCES users ON DELETE CASCADE,
        category text NOT NULL, kind text NOT NULL,
        created timestamptz NOT NULL DEFAULT now()
    );
    """)

def downgrade():
    op.execute("""
    DROP TABLE outbox, push_tokens, audit, zone_states, zones, observations,
        devices, invites, pairs, login_codes, sessions, users CASCADE;
    """)
