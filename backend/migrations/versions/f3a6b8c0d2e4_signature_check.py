"""server-side signature check

Revision ID: f3a6b8c0d2e4
Revises: e2f5a7b9c4d6
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "f3a6b8c0d2e4"
down_revision: str | Sequence[str] | None = "e2f5a7b9c4d6"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("endpoints") as batch:
        batch.add_column(sa.Column("signature_provider", sa.String(20), nullable=True))
        batch.add_column(sa.Column("signature_secret_enc", sa.Text(), nullable=True))
    with op.batch_alter_table("events") as batch:
        batch.add_column(sa.Column("signature_ok", sa.Boolean(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("events") as batch:
        batch.drop_column("signature_ok")
    with op.batch_alter_table("endpoints") as batch:
        batch.drop_column("signature_secret_enc")
        batch.drop_column("signature_provider")
