import os
import re
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent.parent  # backend/

DATABASE_URL = os.getenv(
    "DATABASE_URL",
    f"sqlite+aiosqlite:///{BASE_DIR / 'hookreplay.db'}",
)

# hosts hand out postgres:// addresses; the async driver has to be named
DATABASE_URL = re.sub(r"^postgres(ql)?://", "postgresql+asyncpg://", DATABASE_URL)

# Supabase's free pooler allows few connections
pool = {"pool_size": 5, "max_overflow": 5} if DATABASE_URL.startswith("postgresql") else {}
engine = create_async_engine(DATABASE_URL, pool_pre_ping=True, **pool)
SessionLocal = async_sessionmaker(engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


async def get_db():
    async with SessionLocal() as session:
        yield session
