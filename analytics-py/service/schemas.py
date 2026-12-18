from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

Status = Literal["todo", "in_progress", "in_review", "blocked", "done", "cancelled"]
MAX_TASKS = 10_000


class TaskIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    task_id: str = Field(min_length=1, max_length=64)
    project_id: str = Field(min_length=1, max_length=64)
    assignee_id: str | None = Field(default=None, max_length=64)
    status: Status
    created_at: datetime
    completed_at: datetime | None = None
    due_date: date | None = None

    @model_validator(mode="after")
    def _consistent(self) -> TaskIn:
        if (self.status == "done") != (self.completed_at is not None):
            raise ValueError("completed_at must be set exactly when status is done")
        if self.completed_at and self.completed_at < self.created_at:
            raise ValueError("completed_at is before created_at")
        return self


class AnalyticsRequest(BaseModel):
    """The caller (Express API) sends ONE organization's tasks. This service stores nothing."""

    model_config = ConfigDict(extra="forbid")
    as_of: date | None = None
    tasks: list[TaskIn] = Field(max_length=MAX_TASKS)


class ErrorBody(BaseModel):
    error: dict


class TriageRequest(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    description: str = Field(default="", max_length=20000)


class TriageResponse(BaseModel):
    priority: str
    labels: list[str]
    confidence: float = Field(ge=0, le=1)
    evidence: list[str]
    generated: bool = True  # always true: a suggestion, never a verified fact
    model: str = "keyword-rules-v1"


class Passage(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    text: str = Field(min_length=1, max_length=2000)


class RankRequest(BaseModel):
    query: str = Field(min_length=1, max_length=500)
    passages: list[Passage] = Field(min_length=1, max_length=50)


class RankedPassage(BaseModel):
    id: str
    score: float


class RankResponse(BaseModel):
    ranked: list[RankedPassage]
    generated: bool = False  # deterministic similarity scores, not model-written text


# ---------------- RouteSphere logistics contracts ----------------
from datetime import datetime as _dt

from pydantic import BaseModel as _B
from pydantic import Field as _F


class LatLng(_B):
    lat: float = _F(ge=-90, le=90)
    lng: float = _F(ge=-180, le=180)


class RouteStopIn(LatLng):
    id: str = _F(min_length=1, max_length=64)
    demand_kg: float = _F(gt=0, le=40000)
    window_start: _dt | None = None
    window_end: _dt | None = None


class OptimizeRequest(_B):
    depot: LatLng
    start_at: _dt
    vehicle_capacity_kg: float = _F(gt=0, le=40000)
    avg_speed_kmh: float = _F(default=35, gt=0, le=120)
    service_min: float = _F(default=5, ge=0, le=120)
    stops: list[RouteStopIn] = _F(min_length=1, max_length=50)


class OptimizeResponse(_B):
    algorithm: str
    route: list[dict]
    unassigned: list[dict]
    total_km: float
    total_min: float
    limitations: list[str]


class GpsIn(_B):
    event_id: str = _F(min_length=1, max_length=80)
    vehicle_id: str = _F(min_length=1, max_length=64)
    lat: float
    lng: float
    recorded_at: _dt


class ProjectRequest(_B):
    now: _dt | None = None
    events: list[GpsIn] = _F(min_length=1, max_length=5000)


class EtaRequest(_B):
    position: LatLng
    destination: LatLng
    position_at: _dt
    avg_speed_kmh: float = _F(default=35, gt=0, le=120)


class FleetVehicle(_B):
    vehicle_id: str
    plate: str | None = None
    status: str | None = None
    last_seen: str | None = None


class FleetReportRequest(_B):
    now: _dt | None = None
    vehicles: list[FleetVehicle] = _F(max_length=5000)
    event_counts: list[dict] = _F(default_factory=list, max_length=20000)
