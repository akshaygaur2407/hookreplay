import asyncio
import hmac
import logging
from datetime import timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import config
from app.database import get_db
from app.models import (
    AlertLog,
    AlertSetting,
    ApiToken,
    AuthSession,
    ChaosAttempt,
    ChaosRun,
    Endpoint,
    Event,
    Forward,
    OtpCode,
    Replay,
    SavedTarget,
    SharedLink,
    User,
)
from app.models.endpoint import utcnow
from app.services import chaos, security
from app.services.deps import get_current_user
from app.services.email import send_otp_email
from app.services.ratelimit import enforce, limit_by_ip

log = logging.getLogger("hookreplay.auth")
router = APIRouter(prefix="/api/auth", tags=["auth"])

# Used so "unknown email" takes as long as "wrong password"
DUMMY_HASH = security.hash_password("dummy-password-for-timing")

Purpose = Literal["login", "reset"]


class SignupIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)


class VerifyIn(BaseModel):
    email: EmailStr
    otp: str = Field(pattern=r"^\d{6}$")


class OnboardingIn(BaseModel):
    account_type: Literal["personal", "company"]


class ForgotIn(BaseModel):
    email: EmailStr


class ResetIn(BaseModel):
    email: EmailStr
    otp: str = Field(pattern=r"^\d{6}$")
    new_password: str = Field(min_length=8, max_length=128)

class ChangePasswordIn(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)


class DeleteAccountIn(BaseModel):
    password: str = Field(min_length=1, max_length=128)


def user_payload(user: User) -> dict:
    return {"id": user.id, "email": user.email, "account_type": user.account_type}


def bad_code() -> HTTPException:
    return HTTPException(400, "Invalid or expired code")


async def get_user_by_email(db: AsyncSession, email: str) -> User | None:
    return (
        await db.execute(select(User).where(User.email == email.lower()))
    ).scalar_one_or_none()


async def latest_code(db: AsyncSession, user_id: int, purpose: Purpose) -> OtpCode | None:
    return (
        await db.execute(
            select(OtpCode)
            .where(OtpCode.user_id == user_id, OtpCode.purpose == purpose)
            .order_by(OtpCode.id.desc())
            .limit(1)
        )
    ).scalar_one_or_none()


async def issue_otp(db: AsyncSession, user: User, purpose: Purpose = "login") -> None:
    last = await latest_code(db, user.id, purpose)
    if last and (utcnow() - last.created_at).total_seconds() < config.OTP_RESEND_SECONDS:
        raise HTTPException(429, "Please wait a minute before requesting another code")

    await enforce(
        f"otp-email:{user.email}", 5, 3600, "Too many verification codes were requested for this email."
    )

    # replace only this purpose's code: a pending login code must survive a reset request
    await db.execute(
        delete(OtpCode).where(OtpCode.user_id == user.id, OtpCode.purpose == purpose)
    )
    code = security.generate_otp()
    db.add(
        OtpCode(
            user_id=user.id,
            purpose=purpose,
            code_hash=security.hash_otp(user.id, code),
            expires_at=utcnow() + timedelta(minutes=config.OTP_TTL_MINUTES),
        )
    )
    await db.flush()

    try:
        await send_otp_email(user.email, code, purpose)
    except Exception:  # noqa: BLE001
        raise HTTPException(502, "Could not send verification email")

    await db.commit()


async def consume_code(db: AsyncSession, user: User, code: str, purpose: Purpose) -> None:
    """Check a code of this purpose and mark it used. Raises on any problem."""
    otp = await latest_code(db, user.id, purpose)
    if otp is None or otp.expires_at < utcnow():
        raise bad_code()
    if otp.attempts >= config.OTP_MAX_ATTEMPTS:
        raise HTTPException(429, "Too many attempts. Please request a new code.")

    if not hmac.compare_digest(otp.code_hash, security.hash_otp(user.id, code)):
        otp.attempts += 1
        await db.commit()  # persist the attempt before raising
        raise bad_code()

    await db.delete(otp)


@router.post(
    "/signup",
    dependencies=[Depends(limit_by_ip("signup", 10, 3600, "Too many sign-up attempts."))],
)
async def signup(body: SignupIn, db: AsyncSession = Depends(get_db)):
    user = await get_user_by_email(db, body.email)
    if user and user.is_verified:
        raise HTTPException(409, "An account with this email already exists. Please log in.")

    password_hash = await asyncio.to_thread(security.hash_password, body.password)
    if user is None:
        user = User(email=body.email.lower(), password_hash=password_hash, is_verified=False)
        db.add(user)
    else:
        # Unverified leftover signup: let the latest attempt win
        user.password_hash = password_hash
    await db.flush()

    await issue_otp(db, user)
    await db.commit()
    return {"otp_required": True}


@router.post(
    "/login",
    dependencies=[Depends(limit_by_ip("login", 10, 900, "Too many sign-in attempts."))],
)
async def login(body: LoginIn, db: AsyncSession = Depends(get_db)):
    await enforce(
        f"login-email:{body.email.lower()}", 10, 900, "Too many sign-in attempts for this account."
    )

    user = await get_user_by_email(db, body.email)
    if user is None:
        await asyncio.to_thread(security.verify_password, DUMMY_HASH, body.password)
        raise HTTPException(401, "Invalid email or password")

    ok = await asyncio.to_thread(security.verify_password, user.password_hash, body.password)
    if not ok:
        raise HTTPException(401, "Invalid email or password")

    await issue_otp(db, user)
    await db.commit()
    return {"otp_required": True}


@router.post(
    "/verify-otp",
    dependencies=[Depends(limit_by_ip("verify", 20, 900, "Too many verification attempts."))],
)
async def verify_otp(body: VerifyIn, response: Response, db: AsyncSession = Depends(get_db)):
    user = await get_user_by_email(db, body.email)
    if user is None:
        raise bad_code()

    await consume_code(db, user, body.otp, "login")
    user.is_verified = True

    token = security.new_session_token()
    db.add(
        AuthSession(
            user_id=user.id,
            token_hash=security.hash_token(token),
            expires_at=utcnow() + timedelta(days=config.SESSION_DAYS),
        )
    )
    await db.commit()

    response.set_cookie(
        key=config.COOKIE_NAME,
        value=token,
        max_age=config.SESSION_DAYS * 24 * 3600,
        httponly=True,
        secure=config.COOKIE_SECURE,
        samesite="lax",
        path="/",
    )
    return user_payload(user)


@router.post(
    "/forgot-password",
    dependencies=[Depends(limit_by_ip("forgot", 10, 3600, "Too many reset requests."))],
)
async def forgot_password(body: ForgotIn, db: AsyncSession = Depends(get_db)):
    """Always answers the same way, so it can't be used to find out who has an account."""
    email = body.email.lower()
    await enforce(f"forgot-email:{email}", 5, 3600, "Too many reset requests for this email.")

    user = await get_user_by_email(db, email)
    if user is not None and user.is_verified:
        user_id = user.id  # read now: a rollback expires the object
        try:
            await issue_otp(db, user, "reset")
            await db.commit()
        except HTTPException as exc:
            await db.rollback()
            log.info("reset code not sent for user %s: %s", user_id, exc.detail)

    return {"sent": True}


@router.post(
    "/reset-password",
    dependencies=[Depends(limit_by_ip("reset", 20, 900, "Too many attempts."))],
)
async def reset_password(body: ResetIn, db: AsyncSession = Depends(get_db)):
    user = await get_user_by_email(db, body.email)
    if user is None or not user.is_verified:
        raise bad_code()

    await consume_code(db, user, body.otp, "reset")

    user.password_hash = await asyncio.to_thread(security.hash_password, body.new_password)
    # a reset must end every existing session, and drop any code still waiting
    await db.execute(delete(AuthSession).where(AuthSession.user_id == user.id))
    await db.execute(delete(ApiToken).where(ApiToken.user_id == user.id))
    await db.execute(delete(OtpCode).where(OtpCode.user_id == user.id))
    await db.commit()
    return {"reset": True}


@router.get("/me")
async def me(user: User = Depends(get_current_user)):
    return user_payload(user)


@router.post("/onboarding")
async def onboarding(
    body: OnboardingIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if body.account_type == "company":
        raise HTTPException(400, "Company accounts are coming soon")
    if user.account_type is None:
        user.account_type = "personal"
        await db.commit()
    return user_payload(user)


@router.post("/logout")
async def logout(request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    token = request.cookies.get(config.COOKIE_NAME)
    if token:
        await db.execute(
            delete(AuthSession).where(AuthSession.token_hash == security.hash_token(token))
        )
        await db.commit()
    response.delete_cookie(config.COOKIE_NAME, path="/")
    return {"ok": True}


async def check_password(user: User, password: str) -> bool:
    return await asyncio.to_thread(security.verify_password, user.password_hash, password)


@router.get("/account")
async def get_account(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    owned = select(Endpoint.id).where(Endpoint.user_id == user.id)

    endpoints = (
        await db.execute(select(func.count()).select_from(Endpoint).where(Endpoint.user_id == user.id))
    ).scalar_one()
    requests = (
        await db.execute(select(func.count()).select_from(Event).where(Event.endpoint_id.in_(owned)))
    ).scalar_one()
    sessions = (
        await db.execute(
            select(func.count())
            .select_from(AuthSession)
            .where(AuthSession.user_id == user.id, AuthSession.expires_at > utcnow())
        )
    ).scalar_one()

    return {
        "email": user.email,
        "created_at": user.created_at.isoformat() + "Z",
        "endpoints": endpoints,
        "requests": requests,
        "sessions": sessions,
    }


@router.post("/change-password")
async def change_password(
    body: ChangePasswordIn,
    request: Request,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    # limits password guessing from a stolen session, successful or not
    await enforce(f"change-password:{user.id}", 10, 900, "Too many attempts. Try again in a few minutes.")

    if not await check_password(user, body.current_password):
        raise HTTPException(400, "Current password is incorrect")
    if body.new_password == body.current_password:
        raise HTTPException(400, "The new password must be different from the current one")

    user.password_hash = await asyncio.to_thread(security.hash_password, body.new_password)

    # keep this session, end every other one
    token = request.cookies.get(config.COOKIE_NAME)
    keep = security.hash_token(token) if token else ""
    ended = await db.execute(
        delete(AuthSession).where(AuthSession.user_id == user.id, AuthSession.token_hash != keep)
    )
    await db.commit()
    return {"changed": True, "other_sessions_ended": ended.rowcount or 0}


@router.post("/sign-out-everywhere")
async def sign_out_everywhere(
    response: Response,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await db.execute(delete(AuthSession).where(AuthSession.user_id == user.id))
    await db.execute(delete(ApiToken).where(ApiToken.user_id == user.id))
    await db.commit()
    response.delete_cookie(config.COOKIE_NAME, path="/")
    return {"ok": True}


# POST rather than DELETE: a request body on DELETE is poorly supported by proxies and clients
@router.post("/delete-account")
async def delete_account(
    body: DeleteAccountIn,
    response: Response,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await enforce(f"delete-account:{user.id}", 5, 900, "Too many attempts. Try again in a few minutes.")

    if not await check_password(user, body.password):
        raise HTTPException(400, "Password is incorrect")

    user_id = user.id
    await chaos.cancel_user_runs(user_id)  # running tasks write to these tables

    run_ids = select(ChaosRun.id).where(ChaosRun.user_id == user_id)
    endpoint_ids = select(Endpoint.id).where(Endpoint.user_id == user_id)
    event_ids = select(Event.id).where(Event.endpoint_id.in_(endpoint_ids))

    # children first: SQLite doesn't enforce ON DELETE CASCADE, and MySQL enforces the order
    await db.execute(delete(ChaosAttempt).where(ChaosAttempt.run_id.in_(run_ids)))
    await db.execute(delete(ChaosRun).where(ChaosRun.user_id == user_id))
    await db.execute(delete(Forward).where(Forward.endpoint_id.in_(endpoint_ids)))
    await db.execute(delete(SharedLink).where(SharedLink.user_id == user_id))
    await db.execute(delete(Replay).where(Replay.event_id.in_(event_ids)))
    await db.execute(delete(Event).where(Event.endpoint_id.in_(endpoint_ids)))
    await db.execute(delete(Endpoint).where(Endpoint.user_id == user_id))
    await db.execute(delete(SavedTarget).where(SavedTarget.user_id == user_id))
    await db.execute(delete(OtpCode).where(OtpCode.user_id == user_id))
    await db.execute(delete(AuthSession).where(AuthSession.user_id == user_id))
    await db.execute(delete(User).where(User.id == user_id))
    await db.execute(delete(AlertSetting).where(AlertSetting.user_id == user_id))
    await db.execute(delete(AlertLog).where(AlertLog.user_id == user_id))
    await db.execute(delete(ApiToken).where(ApiToken.user_id == user_id))
    await db.commit()

    response.delete_cookie(config.COOKIE_NAME, path="/")
    return {"deleted": True}