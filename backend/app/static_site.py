"""Serve the built React app from the API process, so one service hosts both."""

from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse


def mount_frontend(app: FastAPI, directory: str) -> None:
    """Call after every router: this catch-all only gets what nothing else matched."""
    root = Path(directory).resolve()
    if not (root / "index.html").is_file():
        return

    # listed once at startup: the URL only looks a name up, it never builds a file path
    files = {f.relative_to(root).as_posix(): f for f in root.rglob("*") if f.is_file()}

    @app.get("/{path:path}", include_in_schema=False)
    async def frontend(path: str):
        if path.split("/")[0] in ("api", "h"):
            raise HTTPException(404, "Not found")
        if path in files:
            return FileResponse(files[path])
        return FileResponse(root / "index.html", headers={"Cache-Control": "no-cache"})
