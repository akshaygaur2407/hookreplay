"""create the alert tables that no earlier migration created

Revision ID: a7b1c2d3e4f5
Revises: f1a9c3d5e7b2
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "a7b1c2d3e4f5"
down_revision: str | Sequence[str] | None = "f1a9c3d5e7b2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # fixed column lists (not the live models); a database that has the tables is left alone
    existing = sa.inspect(op.get_bind()).get_table_names()

    def col(name, type_, default=None, **kw):
        return sa.Column(name, type_, nullable=False, server_default=default, **kw)

    if "alert_settings" not in existing:
        op.create_table(
            "alert_settings",
            col("id", sa.Integer(), primary_key=True, autoincrement=True),
            col("user_id", sa.Integer()),
            col("endpoint_id", sa.Integer()),
            col("failures_enabled", sa.Boolean(), sa.false()),
            col("failures_threshold", sa.Integer(), "5"),
            col("failures_window_min", sa.Integer(), "10"),
            col("quiet_enabled", sa.Boolean(), sa.false()),
            col("quiet_hours", sa.Integer(), "6"),
            col("updated_at", sa.DateTime()),
        )
        op.create_index("ix_alert_settings_user_id", "alert_settings", ["user_id"])
        op.create_index(
            "ix_alert_settings_endpoint_id", "alert_settings", ["endpoint_id"], unique=True
        )
    if "alert_logs" not in existing:
        op.create_table(
            "alert_logs",
            col("id", sa.Integer(), primary_key=True, autoincrement=True),
            col("user_id", sa.Integer()),
            col("endpoint_id", sa.Integer()),
            col("kind", sa.String(12)),
            col("bucket", sa.BigInteger()),
            col("summary", sa.String(500)),
            col("created_at", sa.DateTime()),
            sa.UniqueConstraint("endpoint_id", "kind", "bucket", name="uq_alert_once"),
        )
        for name in ("created_at", "endpoint_id", "user_id"):
            op.create_index(f"ix_alert_logs_{name}", "alert_logs", [name])


def downgrade() -> None:
    # kept on purpose: the tables may predate this revision
    pass
