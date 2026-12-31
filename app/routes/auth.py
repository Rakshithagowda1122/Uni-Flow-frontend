import hashlib
import re
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.database.session import get_session_factory
from app.dependencies.auth import (
    AuthenticatedPrincipal,
    UserRole,
    get_current_principal,
)
from app.models import College, Department, PasswordResetToken, PortalDashboard, User
from app.security import (
    SESSION_COOKIE_NAME,
    create_access_token,
    hash_password,
    principal_from_request,
    verify_password,
)

router = APIRouter(prefix="/auth", tags=["Authentication"])


class LoginRequest(BaseModel):
    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$", max_length=255)
    password: str = Field(min_length=1, max_length=256)
    role: UserRole | None = None
    college_slug: str | None = Field(default=None, max_length=63)

    model_config = ConfigDict(extra="forbid")

    @field_validator("college_slug", mode="before")
    @classmethod
    def normalize_college_slug(cls, value: object) -> object:
        if isinstance(value, str):
            trimmed = value.strip()
            return trimmed or None
        return value


class RegisterRequest(BaseModel):
    full_name: str = Field(min_length=2, max_length=150)
    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$", max_length=255)
    password: str = Field(min_length=6, max_length=256)
    role: Literal["STUDENT", "FACULTY"]
    institutional_id: str = Field(min_length=1, max_length=64)
    college_slug: str | None = Field(default=None, max_length=63)
    department_id: UUID | None = None
    department_name: str | None = Field(default=None, max_length=150)
    semester: str | None = Field(default=None, max_length=64)

    model_config = ConfigDict(extra="forbid")

    @field_validator("role", mode="before")
    @classmethod
    def normalize_role(cls, value: object) -> object:
        if isinstance(value, str):
            return value.strip().upper()
        return value

    @field_validator("department_id", mode="before")
    @classmethod
    def normalize_department_id(cls, value: object) -> object:
        if value is None or value == "" or value == "none" or value == "null":
            return None
        return value

    @field_validator("college_slug", "department_name", "semester", mode="before")
    @classmethod
    def strip_optional_text(cls, value: object) -> object:
        if isinstance(value, str):
            trimmed = value.strip()
            return trimmed or None
        return value


class ForgotPasswordRequest(BaseModel):
    email: str = Field(pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$", max_length=255)
    college_slug: str | None = Field(default=None, max_length=63)

    model_config = ConfigDict(extra="forbid")

    @field_validator("college_slug", mode="before")
    @classmethod
    def normalize_college_slug(cls, value: object) -> object:
        if isinstance(value, str):
            trimmed = value.strip()
            return trimmed or None
        return value


class ResetPasswordRequest(BaseModel):
    token: str = Field(min_length=16, max_length=256)
    new_password: str = Field(min_length=6, max_length=256)
    college_slug: str | None = Field(default=None, max_length=63)

    model_config = ConfigDict(extra="forbid")

    @field_validator("college_slug", mode="before")
    @classmethod
    def normalize_college_slug(cls, value: object) -> object:
        if isinstance(value, str):
            trimmed = value.strip()
            return trimmed or None
        return value


class LoginResponse(BaseModel):
    user: dict[str, str | None]
    token: str | None = None


CurrentPrincipal = Annotated[AuthenticatedPrincipal, Depends(get_current_principal)]


def _cookie_secure() -> bool:
    return get_settings().environment.lower() not in {"development", "test"}


def _cookie_samesite() -> Literal["none", "lax"]:
    # Production cross-site calls (e.g. Vercel -> Render) require SameSite=None + Secure=True
    return "none" if _cookie_secure() else "lax"


def _set_session_cookie(response: Response, access_token: str, expires_at: int) -> None:
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=access_token,
        max_age=max(0, expires_at - int(time.time())),
        httponly=True,
        secure=_cookie_secure(),
        samesite=_cookie_samesite(),
        path="/",
    )


def _serialize_user(
    user: User, college: College, department: Department | None = None
) -> dict[str, str | None]:
    return {
        "id": str(user.id),
        "name": user.full_name,
        "email": user.email,
        "role": user.role.lower(),
        "institutional_id": user.institutional_id,
        "student_id": user.institutional_id if user.role == UserRole.STUDENT.value else None,
        "faculty_id": user.institutional_id if user.role == UserRole.FACULTY.value else None,
        "department": department.name if department is not None else None,
        "department_id": str(user.department_id) if user.department_id is not None else None,
        "semester": user.semester,
        "college_name": college.name,
        "college_slug": college.slug,
    }


def _generate_department_code(name: str) -> str:
    tokens = [part for part in re.split(r"[^A-Za-z0-9]+", name.upper()) if part]
    if not tokens:
        return "GEN"
    if len(tokens) == 1:
        return tokens[0][:10]
    initials = "".join(token[0] for token in tokens[:6])
    return initials if len(initials) >= 2 else "".join(tokens)[:10]


async def _resolve_department(
    session: AsyncSession,
    college_id: UUID,
    department_id: UUID | None,
    department_name: str | None,
) -> Department:
    if department_id is not None:
        department = await session.scalar(
            select(Department).where(
                Department.id == department_id,
                Department.college_id == college_id,
            )
        )
        if department is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Selected department was not found for this campus.",
            )
        return department

    if not department_name:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Please select or enter your department.",
        )

    normalized_name = department_name.strip()
    existing = await session.scalar(
        select(Department).where(
            Department.college_id == college_id,
            (func.lower(Department.name) == normalized_name.lower())
            | (func.lower(Department.code) == normalized_name.lower()),
        )
    )
    if existing is not None:
        return existing

    base_code = _generate_department_code(normalized_name)[:16]
    candidate_code = base_code
    suffix = 1
    while await session.scalar(
        select(Department.id).where(
            Department.college_id == college_id,
            Department.code == candidate_code,
        )
    ):
        suffix += 1
        candidate_code = f"{base_code[:14]}{suffix}"

    department = Department(
        college_id=college_id,
        name=normalized_name,
        code=candidate_code,
    )
    session.add(department)
    await session.flush()
    return department


def _is_unique_violation(error: IntegrityError) -> bool:
    original = error.orig
    sqlstate = getattr(original, "sqlstate", None) or getattr(
        original, "pgcode", None
    )
    if sqlstate is None:
        sqlstate = getattr(getattr(original, "__cause__", None), "sqlstate", None)
    return sqlstate == "23505"


@router.get("/campuses")
async def list_campuses() -> list[dict[str, str]]:
    try:
        session_factory = get_session_factory()
        async with session_factory() as session:
            colleges = (
                await session.scalars(
                    select(College)
                    .where(College.status == "active")
                    .order_by(College.name)
                )
            ).all()
            return [
                {
                    "id": str(college.id),
                    "name": college.name,
                    "slug": college.slug,
                }
                for college in colleges
            ]
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Unable to load campuses. Please check database connectivity.",
        ) from exc


@router.get("/campuses/{college_slug}/departments")
async def list_campus_departments(college_slug: str) -> list[dict[str, str]]:
    try:
        session_factory = get_session_factory()
        async with session_factory() as session:
            async with session.begin():
                college = await session.scalar(
                    select(College).where(
                        College.slug == college_slug.strip(),
                        College.status == "active",
                    )
                )
                if college is None:
                    raise HTTPException(
                        status_code=status.HTTP_404_NOT_FOUND,
                        detail="Selected campus was not found.",
                    )
                await session.execute(
                    text("SELECT set_config('app.current_tenant_id', :tenant_id, true)"),
                    {"tenant_id": str(college.id)},
                )
                departments = (
                    await session.scalars(
                        select(Department)
                        .where(Department.college_id == college.id)
                        .order_by(Department.name)
                    )
                ).all()
                return [
                    {
                        "id": str(department.id),
                        "code": department.code,
                        "name": department.name,
                    }
                    for department in departments
                ]
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Unable to load departments. Please check database connectivity.",
        ) from exc


@router.post("/register", response_model=LoginResponse, status_code=status.HTTP_201_CREATED)
async def register(payload: RegisterRequest, response: Response) -> LoginResponse:
    full_name = payload.full_name.strip()
    email = payload.email.strip().lower()
    institutional_id = payload.institutional_id.strip()
    semester = payload.semester.strip() if payload.semester else None

    if not full_name or len(full_name) < 2:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Please enter your full name.",
        )
    if not institutional_id:
        id_label = "Student ID" if payload.role == "STUDENT" else "Faculty ID"
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Please enter your {id_label}.",
        )
    if payload.role == "STUDENT" and not semester:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Please select your current semester.",
        )

    try:
        session_factory = get_session_factory()
        async with session_factory() as session:
            async with session.begin():
                if payload.college_slug:
                    college = await session.scalar(
                        select(College).where(
                            College.slug == payload.college_slug,
                            College.status == "active",
                        )
                    )
                    if college is None:
                        raise HTTPException(
                            status_code=status.HTTP_404_NOT_FOUND,
                            detail="Selected campus was not found or is inactive.",
                        )
                else:
                    college = await session.scalar(
                        select(College)
                        .where(College.status == "active")
                        .order_by(College.created_at)
                        .limit(1)
                    )
                    if college is None:
                        raise HTTPException(
                            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                            detail="No active campus is configured for registration.",
                        )

                await session.execute(
                    text("SELECT set_config('app.current_tenant_id', :tenant_id, true)"),
                    {"tenant_id": str(college.id)},
                )

                existing_email = await session.scalar(
                    select(User.id).where(
                        User.college_id == college.id,
                        func.lower(User.email) == email,
                    )
                )
                if existing_email is not None:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail="An account with this email address is already registered.",
                    )

                existing_id = await session.scalar(
                    select(User.id).where(
                        User.college_id == college.id,
                        func.lower(User.institutional_id) == institutional_id.lower(),
                    )
                )
                if existing_id is not None:
                    id_label = "Student ID" if payload.role == "STUDENT" else "Faculty ID"
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail=f"This {id_label} is already registered on this campus.",
                    )

                department = await _resolve_department(
                    session,
                    college.id,
                    payload.department_id,
                    payload.department_name,
                )

                user = User(
                    college_id=college.id,
                    department_id=department.id,
                    email=email,
                    password_hash=hash_password(payload.password),
                    full_name=full_name,
                    institutional_id=institutional_id,
                    semester=semester if payload.role == "STUDENT" else None,
                    role=payload.role,
                    status="active",
                    last_login_at=func.clock_timestamp(),
                )
                session.add(user)
                try:
                    await session.flush()
                except IntegrityError as error:
                    if _is_unique_violation(error):
                        raise HTTPException(
                            status_code=status.HTTP_409_CONFLICT,
                            detail="This email or ID is already registered on this campus.",
                        ) from error
                    raise

                if payload.role == UserRole.STUDENT.value:
                    initial_dashboard = {
                        "student_profile": {
                            "name": user.full_name,
                            "email": user.email,
                            "student_id": user.institutional_id,
                            "program": department.name,
                            "department_id": str(department.id),
                            "semester": user.semester or "Not assigned",
                            "enrollment_status": "Active",
                            "advisory_batch": "Section not assigned",
                            "college_name": college.name,
                        },
                        "academic_progress": {
                            "cgpa": 0,
                            "cgpa_scale": 10,
                            "sgpa_current": 0,
                            "standing": "Not available",
                        },
                        "courses": [],
                        "notice_board": [],
                    }
                else:
                    initial_dashboard = {
                        "instructor": {
                            "name": user.full_name,
                            "email": user.email,
                            "faculty_id": user.institutional_id,
                            "designation": "Faculty",
                            "department": department.name,
                            "department_id": str(department.id),
                            "college_name": college.name,
                            "office": "Not assigned",
                        },
                        "stats": {
                            "lectures_remaining": "0 remaining",
                            "avg_attendance": "0%",
                            "student_inquiries": "0 Pending",
                        },
                        "lectures_today": [],
                        "advisory_notices": [],
                    }

                session.add(
                    PortalDashboard(
                        college_id=college.id,
                        user_id=user.id,
                        role=user.role,
                        data=initial_dashboard,
                    )
                )
                await session.flush()

                principal = AuthenticatedPrincipal(
                    user_id=user.id,
                    college_id=college.id,
                    role=UserRole(user.role),
                    auth_version=user.auth_version,
                )
                access_token, expires_at = create_access_token(principal)
                _set_session_cookie(response, access_token, expires_at)
                return LoginResponse(
                    user=_serialize_user(user, college, department),
                    token=access_token,
                )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database service connection error. Please try again shortly.",
        ) from exc


@router.post("/login", response_model=LoginResponse)
async def login(payload: LoginRequest, response: Response) -> LoginResponse:
    normalized_email = payload.email.strip().lower()
    try:
        session_factory = get_session_factory()
        async with session_factory() as session:
            async with session.begin():
                if payload.college_slug:
                    colleges = (
                        await session.scalars(
                            select(College).where(
                                College.slug == payload.college_slug,
                                College.status == "active",
                            )
                        )
                    ).all()
                    if not colleges:
                        raise HTTPException(
                            status_code=status.HTTP_401_UNAUTHORIZED,
                            detail="Selected campus was not found or is inactive.",
                        )
                else:
                    colleges = (
                        await session.scalars(
                            select(College)
                            .where(College.status == "active")
                            .order_by(College.created_at)
                        )
                    ).all()

                matched_user: User | None = None
                matched_college: College | None = None
                for college in colleges:
                    await session.execute(
                        text("SELECT set_config('app.current_tenant_id', :tenant_id, true)"),
                        {"tenant_id": str(college.id)},
                    )
                    candidate = await session.scalar(
                        select(User).where(
                            User.college_id == college.id,
                            func.lower(User.email) == normalized_email,
                        )
                    )
                    if candidate is not None and verify_password(
                        payload.password, candidate.password_hash
                    ):
                        matched_user = candidate
                        matched_college = college
                        break

                if matched_user is None or matched_college is None:
                    raise HTTPException(
                        status_code=status.HTTP_401_UNAUTHORIZED,
                        detail="Invalid email address or password.",
                    )

                if matched_user.status != "active":
                    raise HTTPException(
                        status_code=status.HTTP_403_FORBIDDEN,
                        detail="This account is currently inactive or suspended. Please contact your administrator.",
                    )

                if payload.role is not None and matched_user.role != payload.role.value:
                    actual_role = matched_user.role.title()
                    raise HTTPException(
                        status_code=status.HTTP_403_FORBIDDEN,
                        detail=f"This account is registered as {actual_role}. Please select the {actual_role} role to sign in.",
                    )

                await session.execute(
                    text("SELECT set_config('app.current_tenant_id', :tenant_id, true)"),
                    {"tenant_id": str(matched_college.id)},
                )
                department = (
                    await session.get(Department, matched_user.department_id)
                    if matched_user.department_id is not None
                    else None
                )
                await session.execute(
                    update(User)
                    .where(
                        User.id == matched_user.id,
                        User.college_id == matched_college.id,
                    )
                    .values(last_login_at=func.clock_timestamp())
                )
                principal = AuthenticatedPrincipal(
                    user_id=matched_user.id,
                    college_id=matched_college.id,
                    role=UserRole(matched_user.role),
                    auth_version=matched_user.auth_version,
                )
                access_token, expires_at = create_access_token(principal)
                _set_session_cookie(response, access_token, expires_at)
                return LoginResponse(
                    user=_serialize_user(matched_user, matched_college, department),
                    token=access_token,
                )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database service connection error. Please verify your Supabase database status.",
        ) from exc


@router.get("/session")
async def get_session(principal: CurrentPrincipal) -> dict[str, object]:
    session_factory = get_session_factory()
    async with session_factory() as session:
        async with session.begin():
            await session.execute(
                text("SELECT set_config('app.current_tenant_id', :tenant_id, true)"),
                {"tenant_id": str(principal.college_id)},
            )
            college = await session.get(College, principal.college_id)
            user = await session.get(User, principal.user_id)
            if (
                college is None
                or user is None
                or user.status != "active"
                or college.status != "active"
            ):
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="The session is no longer valid.",
                )
            department = (
                await session.get(Department, user.department_id)
                if user.department_id is not None
                else None
            )
            return {
                "authenticated": True,
                "user": _serialize_user(user, college, department),
            }


def _hash_reset_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.strip().encode("utf-8")).hexdigest()


@router.post("/forgot-password")
async def forgot_password(payload: ForgotPasswordRequest) -> dict[str, str | None]:
    normalized_email = payload.email.strip().lower()
    is_dev_mode = get_settings().environment.lower() in {"development", "test"}
    generic_message = (
        "If an active account matches that email for the selected institution, "
        "a password reset token has been generated."
    )
    issued_dev_token: str | None = None

    try:
        session_factory = get_session_factory()
        async with session_factory() as session:
            async with session.begin():
                if payload.college_slug:
                    colleges = (
                        await session.scalars(
                            select(College).where(
                                College.slug == payload.college_slug,
                                College.status == "active",
                            )
                        )
                    ).all()
                else:
                    colleges = (
                        await session.scalars(
                            select(College)
                            .where(College.status == "active")
                            .order_by(College.created_at)
                        )
                    ).all()

                for college in colleges:
                    await session.execute(
                        text("SELECT set_config('app.current_tenant_id', :tenant_id, true)"),
                        {"tenant_id": str(college.id)},
                    )
                    user = await session.scalar(
                        select(User).where(
                            User.college_id == college.id,
                            func.lower(User.email) == normalized_email,
                            User.status == "active",
                        )
                    )
                    if user is not None:
                        raw_token = secrets.token_urlsafe(32)
                        session.add(
                            PasswordResetToken(
                                college_id=college.id,
                                user_id=user.id,
                                token_hash=_hash_reset_token(raw_token),
                                expires_at=datetime.now(timezone.utc) + timedelta(minutes=30),
                            )
                        )
                        await session.flush()
                        if is_dev_mode:
                            issued_dev_token = raw_token
                        break
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Unable to process password reset right now. Please try again shortly.",
        ) from exc

    response_payload: dict[str, str | None] = {"message": generic_message}
    if issued_dev_token is not None:
        response_payload["reset_token"] = issued_dev_token
    return response_payload


@router.post("/reset-password")
async def reset_password(payload: ResetPasswordRequest) -> dict[str, str]:
    token_hash = _hash_reset_token(payload.token)
    now = datetime.now(timezone.utc)
    try:
        session_factory = get_session_factory()
        async with session_factory() as session:
            async with session.begin():
                if payload.college_slug:
                    colleges = (
                        await session.scalars(
                            select(College).where(
                                College.slug == payload.college_slug,
                                College.status == "active",
                            )
                        )
                    ).all()
                else:
                    colleges = (
                        await session.scalars(
                            select(College)
                            .where(College.status == "active")
                            .order_by(College.created_at)
                        )
                    ).all()

                matched_token: PasswordResetToken | None = None
                matched_college: College | None = None
                for college in colleges:
                    await session.execute(
                        text("SELECT set_config('app.current_tenant_id', :tenant_id, true)"),
                        {"tenant_id": str(college.id)},
                    )
                    candidate = await session.scalar(
                        select(PasswordResetToken).where(
                            PasswordResetToken.college_id == college.id,
                            PasswordResetToken.token_hash == token_hash,
                            PasswordResetToken.used_at.is_(None),
                            PasswordResetToken.expires_at > now,
                        )
                    )
                    if candidate is not None:
                        matched_token = candidate
                        matched_college = college
                        break

                if matched_token is None or matched_college is None:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="Invalid or expired password reset token. Please request a new one.",
                    )

                await session.execute(
                    text("SELECT set_config('app.current_tenant_id', :tenant_id, true)"),
                    {"tenant_id": str(matched_college.id)},
                )
                user = await session.scalar(
                    select(User).where(
                        User.id == matched_token.user_id,
                        User.college_id == matched_college.id,
                    )
                )
                if user is None:
                    raise HTTPException(
                        status_code=status.HTTP_404_NOT_FOUND,
                        detail="Associated account was not found.",
                    )

                user.password_hash = hash_password(payload.new_password)
                user.auth_version += 1
                matched_token.used_at = now
                await session.flush()
                return {
                    "message": "Your password has been reset successfully. You can now sign in with your new password."
                }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Unable to reset password right now. Please try again shortly.",
        ) from exc


@router.post("/logout")
async def logout(
    request: Request,
    response: Response,
) -> dict[str, str]:
    try:
        principal = await principal_from_request(request)
    except HTTPException as error:
        if error.status_code != status.HTTP_401_UNAUTHORIZED:
            raise
    else:
        session_factory = get_session_factory()
        async with session_factory() as session:
            async with session.begin():
                await session.execute(
                    text("SELECT set_config('app.current_tenant_id', :tenant_id, true)"),
                    {"tenant_id": str(principal.college_id)},
                )
                await session.execute(
                    update(User)
                    .where(
                        User.id == principal.user_id,
                        User.college_id == principal.college_id,
                        User.auth_version == principal.auth_version,
                    )
                    .values(auth_version=User.auth_version + 1)
                )

    response.delete_cookie(
        key=SESSION_COOKIE_NAME,
        path="/",
        secure=_cookie_secure(),
        httponly=True,
        samesite=_cookie_samesite(),
    )
    return {"message": "Signed out."}
