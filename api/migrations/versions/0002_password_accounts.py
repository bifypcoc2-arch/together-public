"""Password accounts with persistent first-installation binding."""
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None

def upgrade():
    op.execute("""
    CREATE TABLE password_accounts (
        username text PRIMARY KEY CHECK(username = lower(username)),
        display_name text NOT NULL,
        role text UNIQUE NOT NULL CHECK(role IN ('owner', 'partner')),
        password_hash text NOT NULL,
        user_id uuid UNIQUE REFERENCES users ON DELETE CASCADE,
        device_binding text,
        bound_at timestamptz,
        CHECK ((device_binding IS NULL) = (bound_at IS NULL))
    );
    """)

def downgrade():
    op.execute("DROP TABLE password_accounts")
