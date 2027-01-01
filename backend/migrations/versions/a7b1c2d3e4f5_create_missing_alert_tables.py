"""create the alert tables that no earlier migration created

Revision ID: a7b1c2d3e4f5
Revises: f1a9c3d5e7b2
"""

from collections.abc import Sequence

from alembic import op

from app.models import AlertLog, AlertSetting

revision: str = "a7b1c2d3e4f5"
down_revision: str | Sequence[str] | None = "f1a9c3d5e7b2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # checkfirst: a database that already has these tables is left alone
    for model in (AlertSetting, AlertLog):
        model.__table__.create(op.get_bind(), checkfirst=True)


def downgrade() -> None:
    # kept on purpose: the tables may predate this revision
    pass
