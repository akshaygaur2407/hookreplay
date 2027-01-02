"""daily alert digest

Revision ID: e2f5a7b9c4d6
Revises: d1e4f6a8b2c3
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "e2f5a7b9c4d6"
down_revision: str | Sequence[str] | None = "d1e4f6a8b2c3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("alert_settings") as batch:
        batch.add_column(
            sa.Column("digest_enabled", sa.Boolean(), nullable=False, server_default=sa.false())
        )


def downgrade() -> None:
    with op.batch_alter_table("alert_settings") as batch:
        batch.drop_column("digest_enabled")
