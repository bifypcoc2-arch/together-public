from math import asin, cos, radians, sin, sqrt

def distance(a_lat: float, a_lon: float, b_lat: float, b_lon: float) -> float:
    a_lat, a_lon, b_lat, b_lon = map(radians, (a_lat, a_lon, b_lat, b_lon))
    h = sin((b_lat - a_lat) / 2) ** 2 + cos(a_lat) * cos(b_lat) * sin((b_lon - a_lon) / 2) ** 2
    return 12742000 * asin(sqrt(min(1, h)))

def membership(meters: float, radius: float, accuracy: float | None) -> bool | None:
    if accuracy is None:
        return None
    if meters + accuracy < radius:
        return True
    if meters - accuracy > radius:
        return False
    return None
