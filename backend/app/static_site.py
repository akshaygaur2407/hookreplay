"""Serve the built React app from the API process, so one service hosts both."""

from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse


def mount_frontend(app: FastAPI, directory: str) -> None:
    """Call after every router: this catch-all only gets what nothing else matched."""
    root = Path(directory).resolve()
    if not (root / "index.html").is_file():
        return

    @app.get("/{path:path}", include_in_schema=False)
    async def frontend(path: str):
        if path.split("/")[0] in ("api", "h"):
            raise HTTPException(404, "Not found")
        file = (root / path).resolve()
        if file.is_relative_to(root) and file.is_file():
            return FileResponse(file)
        return FileResponse(root / "index.html", headers={"Cache-Control": "no-cache"})
