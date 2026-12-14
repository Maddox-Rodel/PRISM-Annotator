import os
import time
import secrets

from ipaddress import ip_address

from pathlib import Path
from collections import defaultdict, deque
from threading import Lock

from dotenv import load_dotenv
from pwdlib import PasswordHash
from itsdangerous import URLSafeTimedSerializer, BadSignature

from fastapi import APIRouter, Request, Response, HTTPException
from pydantic import BaseModel, Field


# ============================================================
# ENVIRONMENT CONFIGURATION
# ============================================================

load_dotenv(Path(__file__).resolve().parent / ".env")

PASSWORD_HASH = os.environ["ANNOTATOR_PASSWORD_HASH"]
SESSION_SECRET = os.environ["SESSION_SECRET"]

SESSION_DURATION = int(
    os.getenv("SESSION_DURATION", "86400")
)

COOKIE_NAME = "prism_session"


# ============================================================
# PASSWORD AND SESSION CONFIGURATION
# ============================================================

hasher = PasswordHash.recommended()

serializer = URLSafeTimedSerializer(
    SESSION_SECRET,
    salt="prism-auth-v1",
)

router = APIRouter(
    prefix="/auth",
    tags=["Authentication"],
)


# ============================================================
# LOGIN ATTEMPT PROTECTION
# ============================================================

MAX_ATTEMPTS = 5
ATTEMPT_WINDOW = 300

attempts = defaultdict(deque)
attempt_lock = Lock()


def get_client_ip(request: Request):

    peer = (
        request.client.host
        if request.client
        else "unknown"
    )

    if peer in ("127.0.0.1", "::1"):

        cloudflare_ip = request.headers.get(
            "CF-Connecting-IP"
        )

        if cloudflare_ip:

            try:
                return str(ip_address(cloudflare_ip))

            except ValueError:
                pass

    return peer


def check_attempt_limit(request: Request):

    client = get_client_ip(request)
    now = time.monotonic()

    with attempt_lock:

        # Remove expired login attempt records.
        for key in list(attempts):

            history = attempts[key]

            while (
                history
                and now - history[0] >= ATTEMPT_WINDOW
            ):
                history.popleft()

            if not history:
                del attempts[key]

        history = attempts[client]

        if len(history) >= MAX_ATTEMPTS:

            retry_after = max(
                1,
                int(ATTEMPT_WINDOW - (now - history[0])) + 1,
            )

            raise HTTPException(
                status_code=429,
                detail=(
                    "Too many login attempts. "
                    "Try again in 5 minutes."
                ),
                headers={
                    "Retry-After": str(retry_after)
                },
            )

        history.append(now)


def clear_attempts(request: Request):

    client = get_client_ip(request)

    with attempt_lock:
        attempts.pop(client, None)


# ============================================================
# SESSION VERIFICATION
# ============================================================

def is_authenticated(request: Request):

    token = request.cookies.get(COOKIE_NAME)

    if not token:
        return False

    try:

        data = serializer.loads(
            token,
            max_age=SESSION_DURATION,
        )

        return data.get("authenticated") is True

    except BadSignature:

        return False


def require_auth(request: Request):

    if not is_authenticated(request):

        raise HTTPException(
            status_code=401,
            detail="Authentication required.",
        )


# ============================================================
# LOGIN REQUEST FORMAT
# ============================================================

class LoginRequest(BaseModel):

    password: str = Field(
        min_length=1,
        max_length=256,
    )


# ============================================================
# LOGIN ENDPOINT
# ============================================================

@router.post("/login")
def login(
    body: LoginRequest,
    request: Request,
    response: Response,
):

    check_attempt_limit(request)

    if not hasher.verify(
        body.password,
        PASSWORD_HASH,
    ):

        raise HTTPException(
            status_code=401,
            detail="Incorrect password.",
        )

    # Reset failed attempts after successful login.
    clear_attempts(request)

    # Generate a signed session token.
    token = serializer.dumps({
        "authenticated": True,
        "session_id": secrets.token_hex(16),
    })

    # Store the session in a secure browser cookie.
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=SESSION_DURATION,
        httponly=True,
        secure=True,
        samesite="strict",
        path="/",
    )

    response.headers["Cache-Control"] = "no-store"

    return {
        "authenticated": True
    }


# ============================================================
# AUTHENTICATION STATUS ENDPOINT
# ============================================================

@router.get("/status")
def auth_status(
    request: Request,
    response: Response,
):

    response.headers["Cache-Control"] = "no-store"

    return {
        "authenticated": is_authenticated(request)
    }


# ============================================================
# LOGOUT ENDPOINT
# ============================================================

@router.post("/logout")
def logout(response: Response):

    response.delete_cookie(
        key=COOKIE_NAME,
        path="/",
        secure=True,
        httponly=True,
        samesite="strict",
    )

    response.headers["Cache-Control"] = "no-store"

    return {
        "authenticated": False
    }