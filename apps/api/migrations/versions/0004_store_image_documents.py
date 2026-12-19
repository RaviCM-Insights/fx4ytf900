"""Store uploaded image bytes for vision-model analysis."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0004_store_image_documents"
down_revision: str | None = "0003_password_reset_tokens"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("documents", sa.Column("image_data", sa.LargeBinary(), nullable=True))
    op.add_column("documents", sa.Column("image_mime_type", sa.String(length=64), nullable=True))


def downgrade() -> None:
    op.drop_column("documents", "image_mime_type")
    op.drop_column("documents", "image_data")
