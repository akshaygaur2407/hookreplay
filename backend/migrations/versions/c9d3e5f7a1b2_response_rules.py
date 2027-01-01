"""per-request response rules

Revision ID: c9d3e5f7a1b2
Revises: b8c2d4e6f0a1
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c9d3e5f7a1b2"
down_revision: str | Sequence[str] | None = "b8c2d4e6f0a1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("endpoints") as batch:
        batch.add_column(sa.Column("response_rules", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("endpoints") as batch:
        batch.drop_column("response_rules")
