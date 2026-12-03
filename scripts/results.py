import re
from io import BytesIO, StringIO
from zipfile import ZipFile

import pandas as pd

from stations import compact


def read_summary(path, district=None):
    html = path.read_text(encoding="utf-8")
    scope = f"臺北市 直轄市長選舉 {district + ' ' if district else ''}候選人得票數"
    count = re.search(r"已送投票所數/總投票所數:\s*([0-9,]+)/([0-9,]+)", html)
    if scope not in html or not count:
        raise ValueError(f"Unexpected election summary: {path.name}")
    sent, total = (int(value.replace(",", "")) for value in count.groups())
    # The corrected CEC pages show 0 sent while retaining the published vote totals.
    # Completeness is checked against the station directory and every candidate total.
    if not total or sent not in (0, total):
        raise ValueError(f"Incomplete election summary: {path.name}")
    frame = pd.read_html(StringIO(html))[0]
    frame = frame.set_index("號次").sort_index()
    if list(frame.index) != list(range(1, 7)):
        raise ValueError(f"Unexpected candidate numbers in {path.name}")
    candidates = {
        str(number): {"name": row["姓名"], "votes": int(row["得票數"])}
        for number, row in frame.iterrows()
    }
    if candidates["3"]["name"] != "沈伯洋" or candidates["5"]["name"] != "蔣萬安":
        raise ValueError(f"Unexpected candidate names in {path.name}")
    votes = [candidate["votes"] for candidate in candidates.values()]
    if min(votes) < 0 or not sum(votes):
        raise ValueError(f"Missing or invalid vote totals in {path.name}")
    return candidates, total


def read_cec_workbook(path, source, stations, candidates):
    member = source["archive_member"]
    with ZipFile(path) as archive:
        if archive.namelist().count(member) != 1:
            raise ValueError("Expected exactly one Taipei mayor results workbook")
        table = pd.read_excel(BytesIO(archive.read(member)), sheet_name="臺北市", header=None,
                              engine="xlrd", dtype=str, keep_default_na=False)

    if compact(table.iat[0, 0]) != "115年臺北市市長選舉候選人在各投開票所得票數一覽表":
        raise ValueError("Unexpected election in Taipei mayor results workbook")
    if compact(table.iat[1, 2]) != "投開票所別" or "有效票數" not in compact(table.iat[1, 9]):
        raise ValueError("Missing station or valid vote column in results workbook")
    columns = [f"votes_{number}" for number in candidates]
    for column, (number, candidate) in enumerate(candidates.items(), start=3):
        header = table.iat[2, column].splitlines()
        if [compact(value) for value in header[:2]] != [number, candidate["name"]]:
            raise ValueError(f"Unexpected candidate header in results workbook: {header}")

    expected_districts = {record["district"] for record in stations.values()}
    district_totals = {}
    district = None
    records = []
    for excel_row, cells in enumerate(table.iloc[3:, :10].itertuples(index=False, name=None), start=4):
        if not any(cells):
            continue
        label, _, station_id, *counts = cells
        if label in expected_districts and not station_id and label not in district_totals:
            district = label
            votes = [int(compact(value).replace(",", "")) for value in counts]
            if min(votes) < 0 or sum(votes[:-1]) != votes[-1]:
                raise ValueError(f"Invalid district subtotal on workbook row {excel_row}")
            district_totals[district] = {"counts": dict(zip(columns, votes[:-1])),
                                        "reference": f"{member} row {excel_row}"}
            continue
        if label or not re.fullmatch(r"[0-9]{1,4}", station_id):
            raise ValueError(f"Unexpected data on workbook row {excel_row}")
        station_id = station_id.zfill(4)
        if not district or stations.get(station_id, {}).get("district") != district:
            raise ValueError(f"District mismatch for station {station_id} on workbook row {excel_row}")
        records.append({
            "station_id": station_id, **dict(zip(columns, counts[:-1])), "valid_votes": counts[-1],
            "station_result_url": source["url"], "station_result_row": excel_row,
        })
    if district_totals.keys() != expected_districts:
        raise ValueError("Missing district subtotals in results workbook")
    return pd.DataFrame.from_records(records), district_totals


def district_checks(raw, stations, vote_columns, references):
    groups = {}
    for sid, station in stations.items():
        groups.setdefault(station["district"], set()).add(sid)
    checks = []
    for district, group in sorted(groups.items()):
        if district not in references:
            continue
        available = raw[raw.station_id.isin(group)]
        reference = references[district]
        counts = available[vote_columns].sum().to_dict()
        expected_counts = reference["counts"]
        complete = len(available) == len(group)
        matches = counts == expected_counts if complete else None
        checks.append({
            "district": district, "station_count": len(group), "station_rows": len(available),
            "station_votes": counts, "reference_votes": expected_counts,
            "reference": reference["reference"], "matches": matches,
            "has_conflict": matches is False or any(counts[key] > expected_counts[key] for key in counts),
        })
    return checks


def apply_vote_corrections(raw, stations, votes, corrections, district_references):
    applied = []
    for correction in corrections:
        sid = correction["station_id"]
        district = correction["district"]
        before, after = correction["before"], correction["after"]
        if stations.get(sid, {}).get("district") != district or district not in district_references:
            raise ValueError(f"Missing district verification for vote correction at station {sid}")
        if (not before or before.keys() != after.keys() or not before.keys() <= set(votes)
                or min(after.values()) < 0 or sum(before.values()) != sum(after.values())):
            raise ValueError(f"Invalid official vote correction for station {sid}")
        match = raw.station_id.eq(sid)
        if match.sum() != 1 or raw.loc[match, list(before)].iloc[0].to_dict() != before:
            raise ValueError(f"Vote correction for station {sid} does not match the archived values")
        for column, value in after.items():
            raw.loc[match, column] = value
        applied.append({
            "station_id": sid, "district": district, "before": before, "after": after,
            "archive_row": int(raw.loc[match, "station_result_row"].iloc[0]),
            "source_file": correction["file"], "source_url": correction["page"],
        })
    return applied


def station_results(path, stations, candidates, count, source, corrections, district_references):
    votes = [f"votes_{number}" for number in candidates]
    columns = ["station_id", *votes, "valid_votes"]
    empty = pd.DataFrame(columns=[*columns, "shen_votes", "chiang_votes",
                                  "shen_pct", "chiang_pct", "margin_pp"])
    expected = {column: candidate["votes"] for column, candidate in zip(votes, candidates.values())}
    totals = [{"name": c["name"], "official_votes": c["votes"], "station_votes": None,
               "matches": None} for c in candidates.values()]
    report = {"status": "missing", "station_rows": 0, "expected_station_count": count,
              "candidate_totals": totals, "vote_corrections": []}
    if path is None:
        return empty, report

    role = source["role"]
    district_totals = {}
    report["valid_vote_source"] = "reported_valid_votes"
    if role == "official_cec_bulk_results":
        raw, district_totals = read_cec_workbook(path, source, stations, candidates)
        report["archive_member"] = source["archive_member"]
        report["worksheet"] = "臺北市"
    else:
        raw = pd.read_csv(path, dtype=str, keep_default_na=False, encoding="utf-8-sig")
        raw = raw[columns].copy()
    raw["station_id"] = raw.station_id.map(compact)
    if not raw.station_id.str.fullmatch(r"[0-9]{1,4}").all():
        raise ValueError("Invalid station identifiers in results")
    raw["station_id"] = raw.station_id.str.zfill(4)
    for column in columns[1:]:
        numbers = raw[column].map(compact).str.replace(",", "", regex=False)
        if not numbers.str.fullmatch(r"[0-9]+").all():
            raise ValueError(f"Invalid vote count in {column}")
        raw[column] = numbers.astype("int64")

    duplicate_ids = sorted(set(raw.loc[raw.station_id.duplicated(keep=False), "station_id"]))
    missing_ids = sorted(set(stations) - set(raw.station_id))
    unknown_ids = sorted(set(raw.station_id) - set(stations))
    invalid_valid_votes = sorted(raw.loc[raw[votes].sum(axis=1) != raw.valid_votes, "station_id"])
    report.update(station_rows=len(raw), duplicate_ids=duplicate_ids, missing_ids=missing_ids,
                  unknown_ids=unknown_ids, invalid_valid_votes=invalid_valid_votes)
    valid = not any((duplicate_ids, unknown_ids, invalid_valid_votes))
    complete = len(raw) == count and not missing_ids
    references = {**district_totals, **district_references}
    if valid and corrections:
        report["vote_corrections"] = apply_vote_corrections(raw, stations, votes, corrections, district_references)
    if valid and references:
        checks = district_checks(raw, stations, votes, references)
        report["district_checks"] = checks
        valid = not any(check["has_conflict"] for check in checks)
    if valid:
        for column, item in zip(votes, totals):
            item["station_votes"] = int(raw[column].sum())
            if complete:
                item["matches"] = item["station_votes"] == expected[column]
    if valid and complete and all(item["matches"] for item in totals):
        report["status"] = "verified"
    else:
        report["status"] = "rejected"
        return empty, report

    denominator = raw.valid_votes.where(raw.valid_votes > 0)
    return raw.assign(
        shen_votes=raw.votes_3,
        chiang_votes=raw.votes_5,
        shen_pct=100 * raw.votes_3 / denominator,
        chiang_pct=100 * raw.votes_5 / denominator,
        margin_pp=100 * (raw.votes_3 - raw.votes_5) / denominator,
    ), report
