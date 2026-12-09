"""ASGI entry point: ``uvicorn federase.api.main:app``.

Settings come from the environment and ``<project root>/.env``; see ``.env.example``.
"""

from federase.api.app import create_app

app = create_app()
