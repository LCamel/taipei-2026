import re
import unicodedata
from collections import defaultdict

import pdfplumber


STATION = re.compile(r"臺北市([^區]+區)第([0-9]{4})投開票所")
KEY = ["district", "village", "neighborhood"]


def compact(value):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", value or ""))


def names(value):
    return compact(value).replace("台", "臺")


def station_sheet(path, indigenous=False):
    stations = {}
    with pdfplumber.open(path) as document:
        for page in document.pages:
            active = None
            for table in page.extract_tables():
                if not table[0][0] or compact(table[0][0]) != "投開票所編號":
                    continue
                for row in table[1:]:
                    if not any(row):
                        continue
                    cells = [compact(cell) for cell in row]
                    label, name, address, village, neighbors = cells[:5]
                    if label:
                        match = STATION.fullmatch(names(label))
                        if not match:
                            raise ValueError(f"{path.name} page {page.page_number}: {label}")
                        district, station_id = match.groups()
                        if station_id in stations:
                            raise ValueError(f"{path.name}: repeated station {station_id}")
                        active = stations[station_id] = {
                            "station_id": station_id,
                            "district": district,
                            "station_name": name,
                            "station_address": address,
                            "village": names(village),
                            "neighbors": neighbors,
                            "mapping_source": f"{path.name} p.{page.page_number}",
                            "indigenous": [],
                        }
                    if indigenous:
                        identity, special_village, special_neighbors = cells[5:]
                    else:
                        special_village, special_neighbors = cells[5:]
                        identity = "未區分" if special_village else ""
                    if special_village or special_neighbors or identity:
                        if active is None:
                            raise ValueError(f"{path.name}: orphaned coverage at page {page.page_number}")
                        active["indigenous"].append(
                            (identity, names(special_village), special_neighbors)
                        )
    if not stations:
        raise ValueError(f"No station tables found in {path.name}")
    return stations


def neighborhood_numbers(spec, available):
    if spec == "全里":
        return sorted(available)
    terms = re.split(r"[,、.]", spec.replace("~", "-").replace("至", "-"))
    numbers = []
    for term in terms:
        if re.fullmatch(r"[0-9]+", term):
            numbers.append(int(term))
            continue
        bounds = re.fullmatch(r"([0-9]+)-([0-9]+)", term)
        if bounds and int(bounds[1]) <= int(bounds[2]):
            numbers.extend(range(int(bounds[1]), int(bounds[2]) + 1))
            continue
        raise ValueError(f"Unrecognized neighborhood range {spec!r}")
    return numbers


def comparable_coverage(station):
    spec = station["neighbors"]
    sequence = ("全里",) if spec == "全里" else tuple(sorted(neighborhood_numbers(spec, [])))
    return station["village"], sequence


def load_stations(raw):
    stations = station_sheet(raw / "stations.pdf")
    corrections = []
    for filename, expected in [
        ("correction-oct.pdf", 16),
        ("correction-nov.pdf", 46),
        ("correction-indigenous.pdf", 456),
    ]:
        special = filename == "correction-indigenous.pdf"
        amendments = station_sheet(raw / filename, indigenous=special)
        if len(amendments) != expected:
            raise ValueError(f"{filename}: expected {expected}, found {len(amendments)}")
        # The November 11 notice supplies the revised Indigenous assignments.
        # Replace that field citywide so vacated assignments do not survive.
        if special:
            for record in stations.values():
                record["indigenous"] = []
        coverage_changes = []
        for station_id, row in amendments.items():
            prior = stations[station_id]
            if row["district"] != prior["district"]:
                raise ValueError(f"Correction district mismatch: {station_id}")
            if comparable_coverage(row) != comparable_coverage(prior):
                coverage_changes.append(station_id)
            if special:
                prior["indigenous"] = row["indigenous"]
                prior["indigenous_source"] = row["mapping_source"]
                prior["station_name"] = row["station_name"]
                prior["station_address"] = row["station_address"]
                prior["venue_source"] = row["mapping_source"]
            else:
                stations[station_id] = row
        corrections.append({
            "file": filename, "station_count": len(amendments), "status": "applied",
            "general_coverage_differences": coverage_changes,
        })
    return stations, corrections


def coverage_index(stations, geography):
    groups = geography.groupby(KEY[:2])["neighborhood"].agg(set).to_dict()
    assignments = defaultdict(list)
    indigenous = defaultdict(list)
    unmapped_specs = []
    indigenous_notes = []
    for station_id, record in stations.items():
        district = record["district"]
        specs = [(None, record["village"], record["neighbors"])] + record["indigenous"]
        for identity, village, spec in specs:
            if identity and "異動至" in identity and not village and not spec:
                indigenous_notes.append({"station_id": station_id, "notice": identity,
                                         "source": record["indigenous_source"]})
                continue
            if not village or not spec:
                unmapped_specs.append({
                    "station_id": station_id, "identity": identity, "district": district,
                    "village": village, "spec": spec,
                })
                continue
            available = groups.get((district, village), set())
            numbers = neighborhood_numbers(spec, available)
            if not numbers:
                unmapped_specs.append({
                    "station_id": station_id, "identity": identity, "district": district,
                    "village": village, "spec": spec,
                })
            for number in numbers:
                key = (district, village, number)
                if identity is None:
                    assignments[key].append(station_id)
                else:
                    indigenous[key].append((identity, station_id))
    return assignments, indigenous, unmapped_specs, indigenous_notes
