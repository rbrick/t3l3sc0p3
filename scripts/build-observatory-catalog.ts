#!/usr/bin/env node
// Fork-only. Builds the target selector's offline catalog from OpenNGC and HEASARC's Sharpless,
// Lynds, reflection, planetary and Green SNR tables, kept to objects big or bright enough to frame.
// Usage: node scripts/build-observatory-catalog.ts
import * as NodeFS from "node:fs";

const OUT = "packages/observatory-core/src/catalog/deepSky.json";
const OPENNGC = "https://raw.githubusercontent.com/mattiaverga/OpenNGC/master/database_files";
const xamin = (table: string) =>
  `https://heasarc.gsfc.nasa.gov/xamin/query?table=${table}&format=text&resultmax=0&fields=all`;

type Kind =
  | "galaxy"
  | "openCluster"
  | "globularCluster"
  | "clusterNebula"
  | "planetary"
  | "emission"
  | "reflection"
  | "nebula"
  | "dark"
  | "snr";

/** [id, common name, kind, raDeg, decDeg, major arcmin, minor arcmin, magnitude, aliases] */
type Row = [string, string, Kind, number, number, number, number, number | null, string];

const NGC_KINDS: Record<string, Kind> = {
  G: "galaxy",
  GPair: "galaxy",
  GTrpl: "galaxy",
  GGroup: "galaxy",
  OCl: "openCluster",
  "*Ass": "openCluster",
  GCl: "globularCluster",
  "Cl+N": "clusterNebula",
  PN: "planetary",
  HII: "emission",
  EmN: "emission",
  RfN: "reflection",
  Neb: "nebula",
  DrkN: "dark",
  SNR: "snr",
};

/** Well-known names the source catalogs lack. */
const EXTRA_NAMES: Record<string, string> = {
  "Sh2-101": "Tulip Nebula",
  "Sh2-106": "Celestial Snow Angel",
  "Sh2-114": "Flying Dragon Nebula",
  "Sh2-119": "Clamshell Nebula",
  "Sh2-129": "Flying Bat Nebula",
  "Sh2-132": "Lion Nebula",
  "Sh2-136": "Ghost Nebula",
  "Sh2-157": "Lobster Claw Nebula",
  "Sh2-240": "Spaghetti Nebula",
  "Sh2-261": "Lower's Nebula",
  "Sh2-264": "Angelfish Nebula",
  "Sh2-274": "Medusa Nebula",
  "Sh2-276": "Barnard's Loop",
  "Sh2-308": "Dolphin Head Nebula",
  "LDN 1235": "Shark Nebula",
  "vdB 141": "Ghost Nebula",
  "vdB 152": "Wolf's Cave Nebula",
  "B 150": "Seahorse Nebula",
  "IC 1805": "Heart Nebula",
  "IC 1848": "Soul Nebula",
  "Sh2-190": "Heart Nebula",
  "Sh2-199": "Soul Nebula",
};

/** Designations people search by; survey ids (2MASX, IRAS, PGC) only add bulk. */
const USEFUL_ALIAS = /^(NGC|IC|M|C|B|Sh2-|LBN|LDN|vdB|Abell|Cr|Mel|Ced|Arp|UGC|Tr|PK)\s?\d/;

const fetchText = async (url: string) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.text();
};

/** HEASARC's text format: a header row, then rows separated by "|". */
const parsePipes = (text: string) => {
  const [header = "", ...lines] = text.split("\n").filter((line) => line.includes("|"));
  const keys = header.split("|").map((key) => key.trim());
  return lines.map((line) => {
    const cells = line.split("|").map((cell) => cell.trim());
    return Object.fromEntries(keys.map((key, i) => [key, cells[i] === "null" ? "" : cells[i]]));
  }) as Array<Record<string, string>>;
};

const sexagesimal = (text: string, hours: boolean) => {
  const parts = text
    .trim()
    .split(/[\s:]+/)
    .map(Number);
  const sign = text.trim().startsWith("-") ? -1 : 1;
  const [a = 0, b = 0, c = 0] = parts.map(Math.abs);
  const value = sign * (a + b / 60 + c / 3600);
  return hours ? value * 15 : value;
};

const num = (text: string | undefined) => {
  const value = Number.parseFloat(text ?? "");
  return Number.isFinite(value) ? value : null;
};

/** "SH 2-155" → "Sh2-155", "LBN 529" stays, "B 033" → "B 33", for matching across catalogs. */
const canonical = (raw: string) => {
  const id = raw.trim().replace(/\s+/g, " ");
  const sh2 = /^(?:SH ?2|S) ?-?\s*(\d+)$/i.exec(id);
  if (sh2) return `Sh2-${Number(sh2[1])}`;
  const numbered = /^(NGC|IC|M|C|B|LBN|LDN|vdB|VDB|Abell|A)\s?0*(\d+)([A-Z]?)$/i.exec(id);
  if (numbered) {
    const prefix = numbered[1]!.toUpperCase() === "VDB" ? "vdB" : numbered[1]!.toUpperCase();
    return `${prefix === "A" ? "Abell" : prefix === "ABELL" ? "Abell" : prefix} ${Number(numbered[2])}${numbered[3] ?? ""}`;
  }
  return id;
};

const rows: Row[] = [];
const byId = new Map<string, Row>();
/** A later catalog's copy of a known object only adds its designations to the first one. */
const add = (row: Row, aliases: ReadonlyArray<string>) => {
  const ids = [row[0], ...aliases].map(canonical);
  const existing = ids.map((id) => byId.get(id)).find((found) => found !== undefined);
  const target = existing ?? row;
  for (const id of ids) {
    byId.set(id, target);
    target[1] ||= EXTRA_NAMES[id] ?? "";
  }
  const kept = new Set(target[8].split(",").filter(Boolean));
  for (const id of ids) if (id !== target[0] && USEFUL_ALIAS.test(id)) kept.add(id);
  target[8] = [...kept].join(",");
  if (existing === undefined) rows.push(row);
};
const round = (value: number, digits: number) => Number(value.toFixed(digits));

// OpenNGC first: it carries the common names and cross-identifications.
for (const file of ["NGC.csv", "addendum.csv"]) {
  const [header = "", ...lines] = (await fetchText(`${OPENNGC}/${file}`)).split("\n");
  const keys = header.split(";");
  for (const line of lines) {
    if (line.trim() === "") continue;
    const cells = line.split(";");
    const get = (key: string) => cells[keys.indexOf(key)] ?? "";
    const kind = NGC_KINDS[get("Type")];
    if (kind === undefined || get("RA") === "") continue;
    const major = num(get("MajAx")) ?? 0;
    const magnitude = num(get("V-Mag")) ?? num(get("B-Mag"));
    const messier = get("M") === "" ? undefined : `M ${Number(get("M"))}`;
    const names = get("Common names").split(",").filter(Boolean);
    // Thousands of faint, tiny galaxies would only bury the targets worth imaging.
    const notable = messier !== undefined || names.length > 0;
    if (
      kind === "galaxy" &&
      !notable &&
      !(major >= 4 || (major >= 1.5 && (magnitude ?? 99) <= 12.5))
    )
      continue;
    if (kind !== "galaxy" && !notable && major < 1 && (magnitude ?? 99) > 12) continue;
    const ngcId = canonical(get("Name"));
    const aliases = [
      ngcId,
      ...get("NGC")
        .split(",")
        .filter(Boolean)
        .map((n) => `NGC ${n}`),
      ...get("IC")
        .split(",")
        .filter(Boolean)
        .map((n) => `IC ${n}`),
      ...get("Identifiers").split(",").filter(Boolean),
    ];
    add(
      [
        messier ?? ngcId,
        names[0] ?? "",
        kind,
        round(sexagesimal(get("RA"), true), 4),
        round(sexagesimal(get("Dec"), false), 4),
        round(major, 1),
        round(num(get("MinAx")) ?? major, 1),
        magnitude === null ? null : round(magnitude, 1),
        "",
      ],
      [...aliases, ...names.slice(1)],
    );
  }
}

for (const row of parsePipes(await fetchText(xamin("hiiregion")))) {
  const diameter = num(row["diameter"]) ?? 0;
  if (diameter < 5) continue;
  add(
    [
      canonical(row["name"] ?? ""),
      "",
      "emission",
      round(sexagesimal(row["ra"] ?? "", true), 4),
      round(sexagesimal(row["dec"] ?? "", false), 4),
      diameter,
      diameter,
      null,
      "",
    ],
    [],
  );
}

for (const row of parsePipes(await fetchText(xamin("lbn")))) {
  const major = num(row["large_dimension"]) ?? 0;
  // Brightness runs from 1 (brightest) to 6.
  if (major < 10 || (num(row["brightness"]) ?? 6) > 4) continue;
  add(
    [
      canonical(row["name"] ?? ""),
      "",
      "nebula",
      round(sexagesimal(row["ra"] ?? "", true), 4),
      round(sexagesimal(row["dec"] ?? "", false), 4),
      major,
      num(row["small_dimension"]) ?? major,
      null,
      "",
    ],
    row["alt_name"] ? [row["alt_name"]] : [],
  );
}

for (const row of parsePipes(await fetchText(xamin("ldn")))) {
  // Opacity runs from 1 to 6 (darkest); only the darkest show against the Milky Way.
  if ((num(row["opacity"]) ?? 0) < 5) continue;
  const barnardNumber = (row["barnard_ids"] ?? "").split(/[,;]/)[0]?.trim();
  const barnard = barnardNumber ? `B ${barnardNumber}` : undefined;
  const sizeArcmin = round(Math.sqrt(num(row["cloud_area"]) ?? 0) * 60, 1);
  if (sizeArcmin < 5) continue;
  const ldn = canonical(row["name"] ?? "");
  add(
    [
      barnard ? canonical(barnard) : ldn,
      "",
      "dark",
      round(sexagesimal(row["ra"] ?? "", true), 4),
      round(sexagesimal(row["dec"] ?? "", false), 4),
      sizeArcmin,
      sizeArcmin,
      null,
      "",
    ],
    barnard ? [ldn] : [],
  );
}

for (const row of parsePipes(await fetchText(xamin("refnebulae")))) {
  if (!row["vdb_name"]) continue;
  add(
    [
      canonical(row["vdb_name"]),
      "",
      "reflection",
      round(sexagesimal(row["ra"] ?? "", true), 4),
      round(sexagesimal(row["dec"] ?? "", false), 4),
      5,
      5,
      null,
      "",
    ],
    (row["ngc_ic_names"] ?? "").split(/[,;]/).filter(Boolean),
  );
}

for (const row of parsePipes(await fetchText(xamin("plnebulae")))) {
  const diameterArcmin = (num(row["opt_diameter"]) ?? 0) / 60;
  if (diameterArcmin < 1) continue;
  add(
    [
      canonical(row["name"] ?? ""),
      "",
      "planetary",
      round(sexagesimal(row["ra"] ?? "", true), 4),
      round(sexagesimal(row["dec"] ?? "", false), 4),
      round(diameterArcmin, 1),
      round(diameterArcmin, 1),
      null,
      "",
    ],
    ["alt_name_1", "alt_name_2", "alt_name_3", "alt_name_4"]
      .map((key) => row[key] ?? "")
      .filter(Boolean),
  );
}

for (const row of parsePipes(await fetchText(xamin("snrgreen")))) {
  const major = num(row["major_diameter"]) ?? 0;
  if (major < 10) continue;
  const alias = (row["alt_names"] ?? "").split(",")[0]?.trim() ?? "";
  const named = /^[A-Za-z' ]+$/.test(alias) ? alias : "";
  // Most remnants are radio sources a camera never shows; the named ones are the optical ones.
  if (named === "") continue;
  add(
    [
      row["name"] ?? "",
      named,
      "snr",
      round(sexagesimal(row["ra"] ?? "", true), 4),
      round(sexagesimal(row["dec"] ?? "", false), 4),
      major,
      num(row["minor_diameter"]) ?? major,
      null,
      "",
    ],
    [],
  );
}

NodeFS.writeFileSync(OUT, `${JSON.stringify(rows)}\n`);
const counts = Object.entries(Object.groupBy(rows, (row) => row[2])).map(
  ([kind, list]) => `${kind} ${list?.length ?? 0}`,
);
console.log(`Wrote ${rows.length} objects to ${OUT}: ${counts.join(", ")}`);
