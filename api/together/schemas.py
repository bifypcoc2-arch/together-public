from typing import Annotated, Literal
from uuid import UUID
from pydantic import AwareDatetime, BaseModel, ConfigDict, EmailStr, Field, StringConstraints, model_validator

Category = Literal["activity", "location", "device", "status"]
Platform = Literal["ios", "android"]
Kind = Literal["zone_enter", "zone_exit", "battery", "paused", "stale", "status", "app_opened"]

class Body(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

class Email(Body):
    email: EmailStr

class Login(Email):
    code: str = Field(pattern=r"^[0-9]{6}$")

class PasswordLogin(Body):
    username: str = Field(min_length=1, max_length=40, pattern=r"^[A-Za-z0-9_]+$")
    password: Annotated[str, StringConstraints(strip_whitespace=False, min_length=1, max_length=128)]
    device_secret: str = Field(pattern=r"^[a-f0-9]{64}$")

class Refresh(Body):
    refresh_token: str = Field(min_length=30, max_length=128)
    device_secret: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")

class TokenPair(Body):
    access_token: str
    refresh_token: str

class Settings(Body):
    name: str | None = Field(default=None, min_length=1, max_length=40)
    retention: int | None = Field(default=None, ge=1, le=90)
    paused: bool | None = None
    share: dict[Category, bool] | None = None
    open_alerts: bool | None = None
    alerts: dict[Kind, bool] | None = None

class InviteCode(Body):
    code: str = Field(pattern=r"^[A-Za-z0-9]{10}$")

class Device(Body):
    platform: Platform

class Push(Device):
    locale: Literal["en", "ru", "uk", "pl"] = "en"
    token: str = Field(min_length=16, max_length=4096)

class Activity(Body):
    event: Literal["app_opened", "app_closed", "activity_updated", "opened", "closed"]
    app_name: str | None = Field(default=None, min_length=1, max_length=80)
    timestamp: AwareDatetime
    device_id: str | None = Field(default=None, max_length=100)
    test: bool = False

    @model_validator(mode="after")
    def require_app(self):
        if not self.test and self.event != "activity_updated" and self.app_name is None:
            raise ValueError("app_name required")
        return self

class Location(Body):
    timestamp: AwareDatetime
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    accuracy: float | None = Field(default=None, ge=0, le=100000)
    speed: float | None = Field(default=None, ge=0, le=500)

class Telemetry(Body):
    timestamp: AwareDatetime
    model: str | None = Field(default=None, max_length=100)
    os: str | None = Field(default=None, max_length=100)
    battery: int | None = Field(default=None, ge=0, le=100)
    charging: bool | None = None
    network: str | None = Field(default=None, max_length=40)

class Zone(Body):
    name: str = Field(min_length=1, max_length=40)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    radius: int = Field(ge=50, le=5000)

class Status(Body):
    text: str = Field(min_length=1, max_length=140)

class Receipt(BaseModel):
    accepted: bool

class Observation(BaseModel):
    id: str
    device: UUID
    occurred: AwareDatetime
    received: AwareDatetime

class ActivityObservation(Observation):
    event: Literal["app_opened", "app_closed", "activity_updated", "sharing_paused", "sharing_resumed", "zone_enter", "zone_exit"]
    app_name: str | None
    label: str | None = None

class LocationObservation(Observation):
    latitude: float
    longitude: float
    accuracy: float | None
    speed: float | None

class DeviceObservation(Observation):
    model: str | None
    os: str | None
    battery: int | None
    charging: bool | None
    network: str | None

class StatusObservation(Observation):
    text: str

class SessionSummary(BaseModel):
    app: str
    start: AwareDatetime
    end: AwareDatetime | None
    seconds: int | None
    estimated_end: bool

class Latest(BaseModel):
    location: LocationObservation | None
    device: DeviceObservation | None
    status: StatusObservation | None

class Dashboard(BaseModel):
    name: str
    paused: bool
    availability: dict[Category, bool]
    latest: Latest
    activity: ActivityObservation | None
    duration: SessionSummary | None
    activity_received: AwareDatetime | None
    sync: AwareDatetime | None
    observed: AwareDatetime | None
    feed: list[ActivityObservation]

class AppTotal(BaseModel):
    app: str
    seconds: int

class History(BaseModel):
    sessions: list[SessionSummary]
    totals: list[AppTotal]
    activity: list[ActivityObservation]
    locations: list[LocationObservation]
    truncated: bool
