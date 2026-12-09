"""Security primitives: Argon2id passwords, JWTs, opaque tokens, TOTP and secret encryption.

Nothing here touches the database or HTTP; the API and CLI build on these.

* Passwords: Argon2id (argon2-cffi defaults, RFC 9106 low-memory profile). Unknown
  accounts are checked against a dummy hash so timing does not reveal them.
* JWTs: HS256 with ``iss``/``aud``/``typ`` checks. Types: ``access`` (API calls),
  ``mfa`` (between password and TOTP), ``mfa_enroll`` (first TOTP setup) and
  ``step_up`` (short-lived elevation for sensitive actions).
* Opaque tokens (refresh tokens, invitation links): 256 random bits, stored only
  as SHA-256 digests.
* TOTP: RFC 6238, 30 s steps, +/-1 step of clock drift; a code is accepted only
  for a step later than the last one used (no replay).
"""

import hashlib
import hmac
import secrets
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from typing import Any, Final, Literal

import jwt
import pyotp
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from cryptography.fernet import Fernet, InvalidToken

from federase.core.config import Settings

__all__ = [
    "AUDIENCE",
    "ISSUER",
    "MAX_PASSWORD_LENGTH",
    "MIN_PASSWORD_LENGTH",
    "InvalidTokenError",
    "TokenClaims",
    "TokenType",
    "decode_token",
    "decrypt_secret",
    "encrypt_secret",
    "hash_password",
    "issue_token",
    "new_opaque_token",
    "new_totp_secret",
    "password_needs_rehash",
    "token_digest",
    "totp_code",
    "totp_uri",
    "utc_now",
    "validate_new_password",
    "verify_password",
    "verify_totp",
]

ISSUER: Final = "federase"
AUDIENCE: Final = "federase-api"
MIN_PASSWORD_LENGTH: Final = 12
MAX_PASSWORD_LENGTH: Final = 128
TOTP_STEP_SECONDS: Final = 30
TokenType = Literal["access", "mfa", "mfa_enroll", "step_up"]

_HASHER: Final = PasswordHasher()


def utc_now() -> datetime:
    """Current time, timezone-aware UTC."""
    return datetime.now(UTC)


# ------------------------------------------------------------------ passwords


@lru_cache(maxsize=1)
def _dummy_hash() -> str:
    return _HASHER.hash(secrets.token_urlsafe(16))


def hash_password(password: str) -> str:
    """Argon2id hash (with a random salt) of ``password``."""
    return _HASHER.hash(password)


def verify_password(password_hash: str | None, password: str) -> bool:
    """Check ``password`` against ``password_hash``; ``None`` (no account) always fails.

    A missing account is still checked against a dummy hash so the response time
    does not reveal whether the account exists.
    """
    try:
        return _HASHER.verify(password_hash or _dummy_hash(), password) and bool(password_hash)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def password_needs_rehash(password_hash: str) -> bool:
    """Whether the hash uses older parameters than the current hasher."""
    return _HASHER.check_needs_rehash(password_hash)


def validate_new_password(password: str, email: str) -> None:
    """Reject passwords that are too short/long or contain the account's email name.

    Raises:
        ValueError: With a user-facing reason.
    """
    if not MIN_PASSWORD_LENGTH <= len(password) <= MAX_PASSWORD_LENGTH:
        raise ValueError(
            f"password must be {MIN_PASSWORD_LENGTH}-{MAX_PASSWORD_LENGTH} characters long"
        )
    local = email.split("@", 1)[0].lower()
    if len(local) >= 3 and local in password.lower():
        raise ValueError("password must not contain the email address")
    if len(set(password)) < 5:
        raise ValueError("password is too repetitive")


# ----------------------------------------------------------------------- JWTs


class InvalidTokenError(Exception):
    """A JWT is malformed, expired, of the wrong type, or has a bad signature."""


@dataclass(frozen=True)
class TokenClaims:
    """Validated claims of a FedErase JWT."""

    subject: str
    type: TokenType
    token_id: str
    issued_at: datetime
    expires_at: datetime
    extra: dict[str, Any]


def issue_token(
    settings: Settings,
    *,
    subject: str,
    kind: TokenType,
    lifetime: timedelta,
    now: datetime | None = None,
    extra: dict[str, Any] | None = None,
) -> str:
    """Sign a JWT for ``subject`` (a user id) valid for ``lifetime`` from ``now``."""
    issued = now or utc_now()
    payload = {
        **(extra or {}),
        "iss": ISSUER,
        "aud": AUDIENCE,
        "sub": subject,
        "typ": kind,
        "jti": uuid.uuid4().hex,
        "iat": int(issued.timestamp()),
        "exp": int((issued + lifetime).timestamp()),
    }
    return jwt.encode(payload, settings.jwt_secret.get_secret_value(), algorithm="HS256")


def decode_token(settings: Settings, token: str, *, kind: TokenType) -> TokenClaims:
    """Verify signature, issuer, audience, expiry and type.

    Raises:
        InvalidTokenError: If any check fails.
    """
    try:
        payload = jwt.decode(
            token,
            settings.jwt_secret.get_secret_value(),
            algorithms=["HS256"],
            audience=AUDIENCE,
            issuer=ISSUER,
            options={"require": ["exp", "iat", "sub", "jti", "typ", "iss", "aud"]},
        )
    except jwt.PyJWTError as exc:
        raise InvalidTokenError(type_name(exc)) from exc
    if payload.get("typ") != kind:
        raise InvalidTokenError("wrong token type")
    reserved = {"iss", "aud", "sub", "typ", "jti", "iat", "exp"}
    return TokenClaims(
        subject=str(payload["sub"]),
        type=kind,
        token_id=str(payload["jti"]),
        issued_at=datetime.fromtimestamp(payload["iat"], UTC),
        expires_at=datetime.fromtimestamp(payload["exp"], UTC),
        extra={k: v for k, v in payload.items() if k not in reserved},
    )


def type_name(exc: BaseException) -> str:
    """Short, non-sensitive description of a token error."""
    return type(exc).__name__


# ------------------------------------------------------------- opaque tokens


def new_opaque_token() -> str:
    """A fresh 256-bit URL-safe token (refresh tokens, invitation links)."""
    return secrets.token_urlsafe(32)


def token_digest(token: str) -> str:
    """SHA-256 hex digest under which an opaque token is stored."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


# ----------------------------------------------------------------------- TOTP


def new_totp_secret() -> str:
    """A random base32 TOTP secret (160 bits)."""
    return pyotp.random_base32(length=32)


def totp_uri(secret: str, email: str) -> str:
    """``otpauth://`` URI for authenticator apps."""
    return pyotp.TOTP(secret).provisioning_uri(name=email, issuer_name="FedErase")


def totp_code(secret: str, step: int) -> str:
    """The code for time step ``step`` (used by tests and the acceptance client)."""
    return pyotp.TOTP(secret).at(step * TOTP_STEP_SECONDS)


def verify_totp(
    secret: str, code: str, *, last_used_step: int | None, now: datetime | None = None
) -> int | None:
    """Return the matching time step if ``code`` is valid and unused, else ``None``.

    Accepts the current step and one step either side. A step at or before
    ``last_used_step`` is rejected, so a code (or an older one) cannot be replayed.
    """
    if len(code) != 6 or not code.isdigit():
        return None
    current = int((now or utc_now()).timestamp()) // TOTP_STEP_SECONDS
    for step in (current - 1, current, current + 1):
        if last_used_step is not None and step <= last_used_step:
            continue
        if hmac.compare_digest(totp_code(secret, step), code):
            return step
    return None


# ---------------------------------------------------------- secret encryption


def _fernet(settings: Settings) -> Fernet:
    return Fernet(settings.mfa_encryption_key.get_secret_value().encode("ascii"))


def encrypt_secret(settings: Settings, plaintext: str) -> str:
    """Encrypt (AES-128-CBC + HMAC-SHA256, Fernet) a secret for storage."""
    return _fernet(settings).encrypt(plaintext.encode("utf-8")).decode("ascii")


def decrypt_secret(settings: Settings, ciphertext: str) -> str:
    """Decrypt a value from :func:`encrypt_secret`.

    Raises:
        ValueError: If the ciphertext was modified or the key is wrong.
    """
    try:
        return _fernet(settings).decrypt(ciphertext.encode("ascii")).decode("utf-8")
    except InvalidToken as exc:
        raise ValueError("stored secret cannot be decrypted with the configured key") from exc
