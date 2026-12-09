"""Shared schema building blocks."""

from pydantic import BaseModel, ConfigDict

__all__ = ["StrictBody"]


class StrictBody(BaseModel):
    """Request body base: unknown fields are rejected."""

    model_config = ConfigDict(extra="forbid")
