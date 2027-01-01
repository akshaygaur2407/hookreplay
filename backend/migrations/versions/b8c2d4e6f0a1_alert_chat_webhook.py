"""alert chat webhook

Revision ID: b8c2d4e6f0a1
Revises: a7b1c2d3e4f5
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "b8c2d4e6f0a1"
down_revision: str | Sequence[str] | None = "a7b1c2d3e4f5"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("alert_settings") as batch:
        batch.add_column(sa.Column("chat_webhook_enc", sa.Text(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("alert_settings") as batch:
        batch.drop_column("chat_webhook_enc")
