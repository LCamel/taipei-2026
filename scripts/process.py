import argparse
import hashlib
import json
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory

import geopandas as gpd
import pandas as pd
import shapely

from results import read_summary, station_results
from stations import KEY, coverage_index, load_stations, names, neighborhood_numbers


ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data/raw"
VOTE_FIELDS = ["shen_votes", "shen_pct", "chiang_votes", "chiang_pct", "valid_votes", "margin_pp"]
NEIGHBORHOODS_WITHOUT_RESIDENTS = {
    ("士林區", "承德里", 15): "2026 年選舉期間拆遷中，無住戶。",
}


def read_geography():
    source = gpd.read_file(f"zip://{RAW / 'boundaries.zip'}")
    if source.crs is None:
        raise ValueError("Missing source CRS")
    frame = source.rename(columns={"SECT_NAME": "district", "LIE_NAME": "village",
                                   "LI_NO": "neighborhood", "SDFKEY": "neighborhood_id"})
    district_names = frame.dropna(subset=["district"]).groupby("SECT_CODE").district
    if not district_names.nunique().eq(1).all():
        raise ValueError("Conflicting district names per official code")
    district = frame.SECT_CODE.map(district_names.first())
    village = frame.SDFNAME.str.extract(r"^(.+里)[0-9,\-]+鄰$", expand=False)
    if district.isna().any() or village.isna().any():
        raise ValueError("Unresolved district or village labels")
    labels = []
    for index in frame.index[(frame.district != district) | (frame.village != village)]:
        labels.append({
            "neighborhood_id": frame.at[index, "neighborhood_id"],
            "source_district": None if pd.isna(frame.at[index, "district"]) else frame.at[index, "district"],
            "district": district[index], "source_village": frame.at[index, "village"],
            "village": village[index],
        })
    frame["district"] = district.map(names)
    frame["village"] = village.map(names)
    frame["neighborhood"] = frame.neighborhood.map(
        lambda spec: ",".join(map(str, neighborhood_numbers(spec, []))))
    invalid = []
    for index, row in frame.iterrows():
        geom = row.geometry
        if geom is None or geom.is_empty or not geom.is_valid or geom.geom_type not in {"Polygon", "MultiPolygon"}:
            invalid.append({"neighborhood_id": row.neighborhood_id,
                            "reason": shapely.is_valid_reason(geom)})
            frame.at[index, "geometry"] = None
    if frame.groupby("neighborhood_id")[KEY].nunique().gt(1).any().any():
        raise ValueError("Conflicting geography keys per neighborhood ID")
    original_ids = frame.neighborhood_id.copy()
    frame["neighborhood_id"] = frame.LIE_CODE + frame.neighborhood.map(
        lambda spec: ",".join(number.zfill(3) for number in spec.split(",")))
    identifiers = [
        {"neighborhood_id": group.neighborhood_id.iloc[0],
         "source_ids": sorted(set(original_ids.loc[group.index]))}
        for _, group in frame.groupby(KEY)
        if original_ids.loc[group.index].nunique() > 1
    ]
    grouped = frame[[*KEY, "neighborhood_id", "geometry"]].to_crs(3826).dissolve(
        by="neighborhood_id", as_index=False, aggfunc="first")
    if grouped.duplicated(KEY).any():
        raise ValueError("Multiple neighborhood IDs for the same geography key")
    invalid_source_ids = {item["neighborhood_id"] for item in invalid}
    invalid_ids = set(frame.loc[original_ids.isin(invalid_source_ids), "neighborhood_id"])
    grouped.loc[grouped.neighborhood_id.isin(invalid_ids), "geometry"] = None
    return grouped.sort_values(KEY), {
        "source_rows": len(source), "source_crs": str(source.crs), "label_corrections": labels,
        "merged_parts": len(source) - len(grouped), "invalid_geometries": invalid,
        "conflicting_source_ids": identifiers,
    }


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def write_geojson(frame, output):
    value = frame.to_crs(4326).to_json(drop_id=True, ensure_ascii=False, separators=(",", ":"))
    output.write_text(value + "\n", encoding="utf-8")


def summarize_keys(keys):
    return [dict(zip(KEY, key)) for key in sorted(keys)]


def read_sources(results_path):
    sources = json.loads((RAW / "sources.json").read_text(encoding="utf-8"))
    filenames = {item["file"]: item for item in sources if item.get("file")}
    for filename, item in filenames.items():
        digest = hashlib.sha256((RAW / filename).read_bytes()).hexdigest()
        if item["sha256"] != digest:
            raise ValueError(f"Raw snapshot checksum mismatch: {filename}")
    registered = [item for item in filenames.values() if item.get("role") == "station_results_input"]
    if results_path is None:
        if not registered:
            archives = [item for item in filenames.values() if item.get("role") == "official_cec_bulk_results"]
            if len(archives) > 1:
                raise ValueError("Multiple official CEC bulk archives are registered")
            return sources, RAW / archives[0]["file"] if archives else None
        if len(registered) != 1:
            raise ValueError("Multiple station results inputs registered; use --station-results")
        results_path = RAW / registered[0]["file"]
    if results_path.resolve().parent != RAW:
        raise ValueError("Archive the station results input in data/raw")
    item = filenames.get(results_path.name, {})
    if item.get("role") != "station_results_input":
        raise ValueError("Register the station results input in data/raw/sources.json")
    original = filenames.get(item.get("derived_from", ""), {})
    if original.get("role") != "official_station_results":
        raise ValueError("Register the original official station results and link it via derived_from")
    return sources, results_path


def read_district_references(sources, stations, official):
    counts = Counter(station["district"] for station in stations.values())
    names = {number: candidate["name"] for number, candidate in official.items()}
    references = {}
    for source in sources:
        if source.get("role") != "official_district_results":
            continue
        district = source["district"]
        candidates, count = read_summary(RAW / source["file"], district)
        if (district in references or count != counts[district]
                or {number: candidate["name"] for number, candidate in candidates.items()} != names):
            raise ValueError(f"Unexpected official district summary for {district}")
        references[district] = {
            "counts": {f"votes_{number}": candidate["votes"] for number, candidate in candidates.items()},
            "reference": source["file"],
        }
    return references


def generate(output, results_path):
    sources, results_path = read_sources(results_path)
    geo, geo_report = read_geography()
    stations, corrections = load_stations(RAW)
    official, expected = read_summary(RAW / "city-results.html")
    if len(stations) != expected:
        raise ValueError("Station directory and official reporting count differ")
    result_source = next((item for item in sources if results_path and item["file"] == results_path.name), None)
    vote_corrections = [item for item in sources if item.get("role") == "official_station_result_correction"
                        and result_source and item["archive_sha256"] == result_source["sha256"]]
    district_references = read_district_references(sources, stations, official)
    results, vote_report = station_results(results_path, stations, official, expected, result_source,
                                           vote_corrections, district_references)
    vote_report["input_file"] = results_path.name if results_path else None
    expanded = geo[[*KEY, "neighborhood_id"]].assign(
        neighborhood=geo.neighborhood.str.split(",")).explode("neighborhood")
    expanded["neighborhood"] = expanded.neighborhood.astype(int)
    assignments, indigenous, unresolved, indigenous_notes = coverage_index(stations, expanded)
    keys = set(expanded[KEY].itertuples(index=False, name=None))
    unmatched = keys - assignments.keys()
    without_residents = unmatched & NEIGHBORHOODS_WITHOUT_RESIDENTS.keys()
    for key in without_residents:
        # 「全里」從鄰界圖展開，排除選舉時無住戶的範圍。
        indigenous.pop(key, None)
    multiple_shapes = expanded.loc[expanded.duplicated(KEY, keep=False)]
    duplicates = []
    splits = []
    alternate = []
    for key, ids in sorted(assignments.items()):
        repeated = sorted(station for station, n in Counter(ids).items() if n > 1)
        if repeated:
            duplicates.append({**dict(zip(KEY, key)), "station_ids": repeated})
        if len(set(ids)) > 1:
            splits.append({**dict(zip(KEY, key)), "station_ids": sorted(set(ids))})

    location = []
    shared_shapes = []
    unrenderable = set()
    for district, village, neighborhood in geo[KEY].itertuples(index=False, name=None):
        parts = [(district, village, int(number)) for number in neighborhood.split(",")]
        station_sets = [set(assignments.get(part, [])) for part in parts]
        candidates = sorted(set().union(*station_sets))
        complete = all(station_sets)
        station_id = candidates[0] if len(candidates) == 1 and complete else None
        if station_id is None:
            unrenderable.update(parts)
        special = sorted({record for part in parts for record in indigenous.get(part, [])})
        other = sorted({sid for _, sid in special} - {station_id})
        if other:
            alternate.append({**dict(zip(KEY, (district, village, neighborhood))), "general_station_id": station_id,
                              "indigenous_station_ids": other})
        if len(parts) > 1:
            shared_shapes.append({**dict(zip(KEY, (district, village, neighborhood))),
                                  "station_candidates": candidates, "station_id": station_id})
        station = stations.get(station_id, {})
        status_reason = (NEIGHBORHOODS_WITHOUT_RESIDENTS[parts[0]]
                         if len(parts) == 1 and parts[0] in without_residents else None)
        location.append({"station_id": station_id, "station_candidates": "|".join(candidates),
                         "coverage_complete": complete, "neighborhood_count": len(parts),
                         "station_name": station.get("station_name"),
                         "station_address": station.get("station_address"),
                         "mapping_source": station.get("mapping_source"),
                         "venue_source": station.get("venue_source", station.get("mapping_source")),
                         "indigenous_station_ids": "|".join(sorted({sid for _, sid in special})),
                         "alternate_indigenous_stations": "|".join(other),
                         "status_reason": status_reason})
    geo = geo.join(pd.DataFrame(location, index=geo.index))
    geo = geo.merge(results[["station_id", *VOTE_FIELDS]], on="station_id",
                    how="left", validate="many_to_one")
    geo["status"] = "missing_votes"
    geo.loc[~geo.coverage_complete, "status"] = "unmatched"
    geo.loc[geo.status_reason.notna(), "status"] = "no_residents"
    geo.loc[geo.station_candidates.str.contains("|", regex=False), "status"] = "split"
    geo.loc[geo.station_id.notna() & geo.valid_votes.eq(0), "status"] = "zero_valid"
    geo.loc[geo.margin_pp.notna(), "status"] = "available"
    geo["vote_level"] = geo.valid_votes.notna().map({True: "polling_station", False: None})
    geo["coverage_level"] = "general_electors"
    geo = geo.set_geometry("geometry")

    matched = geo[geo.station_id.notna() & geo.geometry.notna()]
    count_by_station = (
        matched.assign(neighborhood=matched.neighborhood.str.split(","))
        .explode("neighborhood")
        .drop_duplicates(["station_id", *KEY])
        .groupby("station_id").size()
    )
    areas = matched.dissolve(by=["district", "station_id"], as_index=False, aggfunc={
        **{column: "first" for column in [*VOTE_FIELDS, "status", "vote_level", "coverage_level",
                                         "station_name", "station_address", "mapping_source", "venue_source"]},
        "village": lambda values: "、".join(sorted(set(values))),
        "alternate_indigenous_stations": lambda values: "|".join(sorted(
            {station for value in values for station in value.split("|") if station}
        )),
    })
    areas["neighborhood_count"] = areas.station_id.map(count_by_station)
    unassigned = geo[geo.station_id.isna() & geo.geometry.notna()]
    areas = pd.concat([areas, unassigned], ignore_index=True)
    map_geometry = geo[geo.geometry.notna()]
    villages = map_geometry[["district", "village", "geometry"]].dissolve(
        by=["district", "village"], as_index=False)
    districts = map_geometry[["district", "geometry"]].dissolve(by="district", as_index=False)

    report = {
        "data_status": vote_report["status"],
        "geography": {**geo_report, "features": len(geo), "neighborhoods": len(keys),
                      "districts": len(districts), "villages": len(villages),
                      "shared_shapes": shared_shapes,
                      "neighborhoods_in_multiple_shapes": multiple_shapes.to_dict("records")},
        "mapping": {
            "directory_stations": len(stations),
            "matched_neighborhoods": len(keys - unrenderable),
            "neighborhoods_without_renderable_station": summarize_keys(unrenderable),
            "unmatched_neighborhoods": summarize_keys(unmatched - without_residents),
            "neighborhoods_without_residents": [
                {**dict(zip(KEY, key)), "reason": NEIGHBORHOODS_WITHOUT_RESIDENTS[key],
                 "source": "專案補充資訊"}
                for key in sorted(without_residents)
            ],
            "duplicate_assignments": duplicates, "split_general_assignments": splits,
            "general_coverage_without_geometry": summarize_keys(assignments.keys() - keys),
            "indigenous_coverage_without_geometry": summarize_keys(indigenous.keys() - keys),
            "unresolved_coverage_specs": unresolved, "corrections": corrections,
            "indigenous_notes": indigenous_notes,
            "indigenous_stations": [sid for sid, record in stations.items() if record["indigenous"]],
            "indigenous_catchments": [dict(zip(KEY, key), assignments=[
                {"identity": identity, "station_id": sid} for identity, sid in sorted(set(records))
            ]) for key, records in sorted(indigenous.items()) if key in keys],
            "different_indigenous_station": alternate,
            "stations_without_mapped_geometry": sorted(set(stations) - set(matched.station_id)),
            "station_service_areas": int(areas.station_id.notna().sum()),
        },
        "results": vote_report,
        "official_city_valid_votes": sum(c["votes"] for c in official.values()),
        "sources": sources,
    }

    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output) as temporary:
        staging = Path(temporary)
        csv = pd.DataFrame(geo.drop(columns="geometry"))
        csv["geometry_wkt_epsg3826"] = geo.geometry.to_wkt(rounding_precision=-1)
        csv.to_csv(staging / "neighborhoods.csv", index=False, encoding="utf-8-sig")
        directory = pd.DataFrame(stations.values()).drop(columns="indigenous")
        directory.merge(results, on="station_id", how="left", validate="one_to_one").to_csv(
            staging / "stations.csv", index=False, encoding="utf-8-sig")
        for name, frame in [("neighborhoods", geo), ("service-areas", areas),
                            ("villages", villages), ("districts", districts)]:
            write_geojson(frame, staging / f"{name}.geojson")
        write_json(staging / "validation.json", report)
        for file in sorted(staging.iterdir(), key=lambda file: file.name == "validation.json"):
            file.replace(output / file.name)
    return report


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--station-results", type=Path, help="Normalized official city mayor station CSV")
    parser.add_argument("--output", type=Path, default=ROOT / "data/processed")
    parser.add_argument("--require-results", action="store_true")
    args = parser.parse_args()
    report = generate(args.output, args.station_results)
    print(f"{report['mapping']['matched_neighborhoods']} / {report['geography']['neighborhoods']} "
          f"neighborhoods matched. Station results: {report['data_status']}.")
    return int(report["data_status"] == "rejected" or
               (args.require_results and report["data_status"] != "verified"))


if __name__ == "__main__":
    raise SystemExit(main())
