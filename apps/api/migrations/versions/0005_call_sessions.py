"""Add account-owned call sessions and optional transcript entries."""

import sqlalchemy as sa
from alembic import op

revision = "0005_call_sessions"
down_revision = "0004_store_image_documents"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "call_sessions",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("title", sa.String(160), nullable=False),
        sa.Column("company", sa.String(120), nullable=False),
        sa.Column("mode", sa.String(16), nullable=False),
        sa.Column("brief", sa.Text(), nullable=False),
        sa.Column("save_transcript", sa.Boolean(), nullable=False),
        sa.Column("state", sa.String(12), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True)),
        sa.Column("ended_at", sa.DateTime(timezone=True)),
    )
    op.create_index("ix_call_sessions_owner_created", "call_sessions", ["user_id", "created_at"])
    op.create_table(
        "call_entries",
        sa.Column("session_id", sa.String(36), sa.ForeignKey("call_sessions.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("reply", sa.Text()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_call_entries_session_created", "call_entries", ["session_id", "created_at"])


def downgrade() -> None:
    op.drop_table("call_entries")
    op.drop_table("call_sessions")
