from pathlib import Path

from fastapi import FastAPI, Depends, APIRouter
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from auth import router as auth_router, require_auth


# ============================================================
# DIRECTORY CONFIGURATION
# ============================================================

BASE_DIR = Path(__file__).resolve().parent.parent

FRONTEND_DIR = BASE_DIR / "frontend" / "dist"

DATA_DIR = BASE_DIR / "data"

IMAGES_DIR = DATA_DIR / "images"
ANNOTATIONS_DIR = DATA_DIR / "annotations"
EXPORTS_DIR = DATA_DIR / "exports"


# ============================================================
# CREATE REQUIRED DIRECTORIES
# ============================================================

for directory in [
    IMAGES_DIR,
    ANNOTATIONS_DIR,
    EXPORTS_DIR,
]:
    directory.mkdir(parents=True, exist_ok=True)


# ============================================================
# FASTAPI APPLICATION
# ============================================================

app = FastAPI(
    title="PRISM Annotator API",
    version="0.1.0",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)


# ============================================================
# CORS CONFIGURATION
# ============================================================

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ============================================================
# API ROUTER
# ============================================================

api_router = APIRouter()

api_router.include_router(auth_router)


# ============================================================
# HEALTH CHECK
# ============================================================

@api_router.get("/health")
def health():
    return {
        "status": "healthy"
    }


# ============================================================
# PROTECTED LESION ENDPOINT
# ============================================================

@api_router.get(
    "/lesions",
    dependencies=[Depends(require_auth)]
)
def get_lesions():
    return [
        {
            "id": "MA",
            "name": "Microaneurysms"
        },
        {
            "id": "HE",
            "name": "Hemorrhages"
        },
        {
            "id": "EX",
            "name": "Hard Exudates"
        },
        {
            "id": "SE",
            "name": "Soft Exudates"
        },
    ]


# ============================================================
# REGISTER API ROUTES
# ============================================================

# Maintain compatibility with the Vite development proxy.
app.include_router(api_router)

# Production website API routes.
app.include_router(api_router, prefix="/api")


# ============================================================
# HOST COMPILED FRONTEND
# ============================================================

if FRONTEND_DIR.is_dir():

    app.mount(
        "/",
        StaticFiles(
            directory=str(FRONTEND_DIR),
            html=True,
        ),
        name="frontend",
    )

else:

    @app.get("/")
    def root():
        return {
            "application": "PRISM Annotator",
            "status": "running",
            "frontend": "Production build not found",
        }