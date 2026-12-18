# Object framework for the 3D view (Phase 0)

Status: **approved 2026-11-18** (with the decisions in §14). Phase 0 is implemented; see §15 for what changed during implementation. **Phase 1 (exoplanets, clusters) is designed in §16, approved and implemented 2026-11-18 (decisions in §16.18, implementation notes in §16.19). Phase 2 (nebulae, black holes) is designed in §17, approved and implemented 2026-11-19 (conditions in §17.16, implementation notes in §17.18). Phase 3 (the `cosmos` frame, galaxies, the Milky Way, supermassive black holes) is designed in §18, approved 2026-11-19 (decisions in §18.18) and implemented (§18.19). Phase 4 (fixes and data quality) is designed in §19, approved 2026-11-20 (decisions in §19.14) and implemented (§19.15). Phase 5 (time and behaviour: orbit animation, the general evidence rule for hosted kinds, the cluster member highlight) is designed in §20, approved 2026-11-20 (decisions in §20.17) and implemented (§20.18). Phase 6 ("Turn back the sky" on the shared catalogues, and star motion) is designed in §21, approved 2026-11-20 (decisions in §21.18) and implemented (§21.19). Phase 7 (true gravitational lensing, real image billboards, credits shown once) is designed in §22 and approved 2026-11-23 (decisions in §22.16). Object search (find any object by name and open it in 3D, selected) is in §24, first slice implemented 2026-12-13.**

This document defines how every kind of object gets into the 3D fly-through (`frontend/scene3d.html`): one record
schema shared by backend and frontend, one endpoint that merges live and prebuilt sources, a frontend registry that
decides how each kind is drawn, picked, labelled, carded and flown to, and a frame design that scales from AU to Mpc.

Phase 0 builds the framework and proves it by moving the existing solar-system data (planets, Moon, SkyBoT asteroids
and comets) onto it. It adds no catalogues. Phases 1–3 should each need only a data source plus a registry entry:

| Phase | Adds | Needs from the framework |
|---|---|---|
| 0 | framework; planets, Moon, asteroids, comets migrated; solar markers in the Stars scene; layer panel | — |
| 1 | exoplanets (NASA Exoplanet Archive → Gaia DR3 hosts), clusters (Hunt & Reffert 2023) | `orbit` position model, `billboard` renderer, chained autopilot via a host star |
| 2 | nebulae (OpenNGC, Sharpless), black holes (Sgr A*, Gaia BH1/2/3, X-ray binaries) | direction-only records (`dist: null`), illustrative appearance with measured placement |
| 3 | galaxies (OpenNGC, UNGC, Cosmicflows-4 distances; **Phase 3 change**: NED-D rejected, §18.4.1), the Milky Way, supermassive black holes | the `cosmos` (Mpc) frame |

## 1. Decisions at a glance

| Question | Decision | Why |
|---|---|---|
| Where do objects come from? | New `GET /api/objects`. `/api/scene3d` serves only stars and **drops the `solar` block** (no compatibility wrapper). | See §4.4. Objects arrive in about a second instead of waiting 30–90 s for a cold Gaia cone. A Gaia failure no longer hides the solar system. The only client ships in the same commit. |
| Stars as records? | No. Stars stay columnar (`fields` / `rows`, ~50k rows) with their own buffers, shaders and pick loop. They **do** get schema ids (`gdr3:…`, `hip:…`, `ss:sun`), and the renderer exposes them through the same kind interface. | Per-record JSON and per-object dispatch for tens of thousands of points would cost load time and frame time for no gain. Stable ids are what other records link to (`host`, `parent`). |
| Evidence | Each record has one `evidence` (`measured` \| `derived` \| `illustrative`), the evidence for **where it is drawn**. Each quantity also keeps its existing 4-tier `tier` (measured / catalogue / inferred / illustrative). A validator enforces that a record's evidence is never stronger than its position's tier. | The Evidence view hides or shows by placement. Cards keep the finer tiers they already show. Appearance (colour, rings, lensing) is always illustrative and is switched off in the Evidence view. |
| Frames | Table-driven frame levels, innermost first: `system` (AU) ⊂ `galaxy` (pc) ⊂ `cosmos` (Mpc, Phase 3). Phase 0 ships two levels through the generic code and a test that drives three. | §8 |
| Solar objects in the Stars scene | In the galaxy frame they are placed as seen from **Earth** (heliocentric position minus Earth's). They are drawn as constant-size markers with labels. The Sun, the Moon and all planets are shown across the whole sky. Asteroids, comets and dwarf planets are shown only inside the cone, which is all SkyBoT returns. Once the system is unresolved on screen, they collapse into one "Solar system" group marker on the Sun. | §9. At the start camera this gives the same directions as the 2D patch (and SkyBoT). From far away they correctly sit on the Sun. |
| Static data | Build script → `frontend/data/objects/<dataset>/manifest.json` + `tiles/*.json` (RA/Dec band tiling). Read by the backend loader. Also directly fetchable by static pages (the 2D rewind, later). | §6 |

## 2. Object record schema, version 1

Schema id: `"space-maps.objects/1"`. Records are plain JSON objects. Units are fixed per field and named in the field,
or carried inside a Quantity.

### 2.1 Fields

| Field | Type | Required | Meaning |
|---|---|---|---|
| `id` | string | yes | Stable id `<namespace>:<local>` (§2.4). Unique in a response. The frontend keys selection, labels and caches on it. |
| `kind` | string | yes | A registered kind (§2.5). Clients ignore kinds they do not know. |
| `name` | string | yes | Display name. |
| `designations` | string[] | yes (may be empty) | Other names and numbers, for search and cards. |
| `host` | id \| null | yes | The star whose **system frame** holds this object (`ss:sun` for the solar system). `null` for objects that live in the galaxy (or cosmos) frame. A `state` or `orbit` position is relative to `host`. |
| `parent` | id \| null | yes | Physical parent: Moon → `ss:earth`, exoplanet → host star, SMBH → its galaxy, BH1 → its companion star. May point at an id not in the response. |
| `position` | Position | yes | §2.2 |
| `in_cone` | bool | response only | Set by the endpoint: inside the query cone as seen from the geocentre, extent included. Never stored in tiles. |
| `size` | Size \| null | yes | `{ "radius": Quantity, "angular": { "major": Q, "minor": Q, "pa": Q } \| null }`. Either part may be null. |
| `props` | {key: Quantity} | yes (may be `{}`) | Kind-specific values for cards (class, magnitude, mass, period, …). Keys are stable per kind (§2.5). |
| `provenance` | Provenance | yes | §2.3 |
| `evidence` | `"measured"` \| `"derived"` \| `"illustrative"` | yes | Evidence for the drawn placement (§3). |
| `render` | object | yes (may be `{}`) | Hints only, never data: `mag` (apparent V from Earth, for label priority and point brightness), `color` (display sRGB, always illustrative), `style` (named style the registry may honour). |

**Quantity**: `{ "v": number | string, "lo"?: number, "hi"?: number, "unit"?: string, "src": string, "tier": Tier }`.
Here `Tier` is one of `measured`, `catalogue`, `inferred`, `illustrative`, the same tiers and glyphs as
`scene3d-physics.js` `TIER_INFO`. Allowed units: `km au pc Mpc deg arcmin arcsec mag K d yr Gyr Msun Mjup Mearth
Rsun Rjup Rearth arcsec/h` (**Phase 2/3 change:** plus `mas`, `km/s` and `mag/arcsec2`, §18.9). `lo`/`hi` are a 1σ or 16–84 % interval, as `src` says.

### 2.2 Position models

`position.model` names the model. Axes are always ICRS equatorial (x → RA 0 Dec 0, z → Dec +90), the same as
`scene3d.py`.

**`fixed`**: a catalogue position.
```json
{ "model": "fixed", "ra": 56.75, "dec": 24.12, "epoch": 2016.0,
  "dist": { "v": 135.0, "lo": 134.0, "hi": 136.0, "unit": "pc", "src": "…", "tier": "measured" },
  "method": "parallax" }
```
- `dist` may be `null`, which makes a direction-only object. It is drawn as a sky marker at infinity and never placed in 3D (Phase 2 nebulae without distances).
  **Phase 2 change (§17.5, §17.7):** a direction-only record must have `host: null`, `method: null` and no `size.radius` unless that radius is a `measured` or `catalogue` value of its own (§17.7). It is drawn at infinity in the galaxy frame, faded with the camera's distance from the Sun like the Milky Way glow.
- `dist.unit` is `pc` or `Mpc`.
- `method` is one of `parallax`, `bailer-jones`, `cluster-parallax`, `photometric`, `kinematic`, `cepheid`, `trgb`, `sbf`, `tully-fisher`, `redshift`, `orbit-fit`, `assumed`. It is shown on cards and drives the evidence rule.
  **Phase 3 change (§18.4.3, §18.9):** plus `maser`, `sn-ia`, `sn-ii`, `supernova`, `fundamental-plane`, `horizontal-branch`, `rr-lyrae`, `cmd`, `brightest-stars`, `pnlf` and `group-member`; a distance whose method is in `DERIVED_METHODS` may not be `measured` or `catalogue`. Records may carry `alt_distances`, the candidates not used.
- `pm` (`{pmra, pmdec}` in mas/yr) is optional and reserved. It is not applied in Phase 0.

**`state`**: a position evaluated by the server at the response's `mjd` (TDB).
```json
{ "model": "state", "mjd": 61000.0, "xyz_au": [1.21, -0.62, -0.31],
  "geo": { "ra": 152.3, "dec": 11.9, "dist_au": 1.93 },
  "method": "ephemeris", "src": "…", "tier": "measured" }
```
- `xyz_au` is relative to `host`.
- `geo` is the direction and distance seen from the geocentre (light-time ignored, as today). It gives `in_cone`, the card's RA/Dec, and the Stars-scene marker direction.
- `method` is `ephemeris` (built-in planetary theory) or `orbit-propagation` (SkyBoT).

**`orbit`**: Keplerian elements relative to `host`, for the client to evaluate. This is reserved for Phase 1 (exoplanets). Phase 0 validates the shape only.
```json
{ "model": "orbit", "elements": { "a_au": Q, "e": Q, "i_deg": Q|null, "period_d": Q, "t_peri_mjd": Q|null,
  "omega_deg": Q|null, "node_deg": Q|null }, "phase_known": false, "src": "…", "tier": "illustrative" }
```
If the phase or orientation is unknown (`phase_known: false`), the drawn point on the orbit is illustrative, and so is
the record's `evidence` (§3).

> **Phase 1 change (§16.3, §16.5, §16.6):** an `orbit` position may carry `host_radec` (the host's direction, used for
> tiling and the cone test) and the element `t_conj_mjd`. An orbit whose `i_deg` or `node_deg` is `null` is
> `illustrative` too, not only one with an unknown phase. The client evaluates it at the payload's `query.mjd`.

### 2.3 Provenance

```json
{ "source": "skybot", "catalogue": "IMCCE SkyBoT", "version": null, "citation": "Berthier et al. 2006, ASP Conf. Ser. 351, 367",
  "url": "https://ssp.imcce.fr/webservices/skybot/", "query": { "epoch_jd": 2461000.5, "observer": "500" } }
```
- `source` is the backend source id (§5).
- `version` is the catalogue release, or the pinned file hash for static data.
- `query` is free-form and optional.
- Static datasets add `"dataset"` and `"build"` (the script name and the manifest's build stamp).
- Per-quantity `src` strings give detail where one record mixes sources.

### 2.4 Ids

| Namespace | Local part | Phase | Example |
|---|---|---|---|
| `ss` | lower-case IAU name of a built-in major body | 0 | `ss:sun`, `ss:earth`, `ss:moon`, `ss:mars` |
| `mp` | MPC number if numbered, else provisional designation | 0 | `mp:1`, `mp:2019 YB21` |
| `comet` | MPC comet designation | 0 | `comet:29P`, `comet:C/2020 F3` |
| `gdr3` | Gaia DR3 `source_id` (EDR3 ids are identical) | 0 (stars) | `gdr3:4472832130942575872` |
| `hip` | Hipparcos number (XHIP context stars) | 0 (stars) | `hip:113357` |
| `nea` | NASA Exoplanet Archive `pl_name` | 1 | `nea:51 Peg b` |
| `hr23` | Hunt & Reffert 2023 cluster name | 1 | `hr23:Melotte_22` |
| `ongc` | OpenNGC name | 2–3 | `ongc:NGC0224` |
| `sh2` | Sharpless number | 2 | `sh2:155` |
| `ungc` | UNGC name | 3 | `ungc:…` |
| `bh` | project-curated black-hole list (each record cites its paper) | 2 | `bh:Sgr A*`, `bh:Gaia BH1` |
| `gal` | project-curated special galaxies with no catalogue id that fits (the Milky Way) | 2–3 | `gal:milky_way` |
| `test` | fixtures only | 0 | `test:a` |
| `neahost` | NASA Exoplanet Archive `hostname`, for hosts with no Gaia or Hipparcos id (**Phase 1 change**, §16.4) | 1 | `neahost:OGLE-2005-BLG-390L` |

Every object has exactly one `id`, chosen by the source in a fixed precedence. All other names go in
`designations`. For example, Pluto from SkyBoT is `mp:134340` with name `Pluto`. When two sources return the same
`id`, the higher-precedence source wins (§5.3).

The star renderer uses the same ids as frame-host keys. `_starKey` changes from `sun` / `g:<id>` / `c:<hip>` to
`ss:sun` / `gdr3:<id>` / `hip:<n>`. So an exoplanet's `host` is directly the key of the star system it lives in.

### 2.5 Kinds

| Kind | Phase | Source | `host` | `props` keys |
|---|---|---|---|---|
| `sun` | 0 | ephem (one record, `ss:sun`, `xyz_au` [0,0,0]) | `ss:sun` | `dist_earth` |
| `planet` | 0 | ephem | `ss:sun` | `dist_sun`, `dist_earth` |
| `moon` | 0 (Moon only) | ephem | `ss:sun` (parent `ss:earth`) | `dist_sun`, `dist_earth` |
| `dwarf_planet` | 0 | skybot, identified **only** by the fixed asteroid-number list 1, 134340, 136199, 136108, 136472 (never by SkyBoT `Class`) | `ss:sun` | as asteroid |
| `asteroid` | 0 | skybot | `ss:sun` | `class`, `vmag`, `dist_sun`, `dist_earth`, `pos_err` |
| `comet` | 0 | skybot | `ss:sun` | as asteroid |
| `exoplanet` | 1 | static `nea` | host star id | `mass`, `radius`, `period`, `a`, `disc_method`, `disc_year` |
| `cluster` | 1 | static `hr23` | null | `n_members`, `age`, `r50`, `extinction` |
| `nebula` | 2 | static `nebulae` (OpenNGC + Sharpless merged, §17.3) | null | `type`, `vmag`, `bmag`, `sh2_form`, `sh2_struct`, `sh2_bright`, `central_star` (**Phase 2 change**: no `surface_brightness`) |
| `black_hole` | 2 | static `bh-curated` | null, or the companion star (hosted `orbit`, §17.8) | `mass`, `type`, `state`, `companion_mass`, `companion` |
| `galaxy` | 3 | static `galaxies` (OpenNGC + UNGC merged, Cosmicflows-4 and UNGC distances; **Phase 3 change**, §18.3) | null | `type`, `hubble`, `mag_b`, `mag_v`, `surface_brightness`, `v_helio`, `redshift`, `v_cmb` (and the Milky Way's, §18.7) |

Stars are kind `star`. It is used for ids and dispatch, but never sent as an object record in Phase 0. Phase 1 may
send `star` records for exoplanet hosts missing from the star payload (§13).

> **Phase 1 change (§16.4, §16.7):** exoplanet `props` are `mass` | `msini`, `disc_method`, `disc_year`,
> `disc_facility` and `controversial`. Period and semi-major axis live in `position.elements` and the radius in
> `size.radius`. The server sends a `star` record for **every** host in the cone, because it cannot know what the star
> payload holds. The client uses one only when the star is missing, and matches through the new `same_as` field.

The Sun is both star 0 of the star pipeline and the `sun` object record, and the two roles never overlap:
- **Star 0** is the host sphere in the system frame and a star point seen from afar.
- **The `sun` record** is only the galaxy-frame direction marker, the Sun as seen from Earth (§9).

Both share the id `ss:sun`. Picking the marker opens the Sun's star card.

**Comet vs asteroid (SkyBoT).** A record is a comet if its `Class` starts with `Comet`, or if its name matches a comet
designation (`^\d+[PDI](/|$)` or `^[CPDXI]/`). Everything else is an asteroid, apart from the dwarf-planet numbers
above. This replaces the frontend regex `/^(C|P|D|I)/` on the class string, which also matched "Centaur". The exact
`Class` string SkyBoT uses for comets is checked against the live service during integration (the mock uses
`Comet`).

### 2.6 Versioning

- Responses and tile manifests carry `"schema": "space-maps.objects/1"`.
- Adding optional fields, kinds, namespaces, units or methods keeps the version at **1**. Clients must ignore what they do not know.
- Removing a field, changing a unit, or changing what a field means bumps the major version.
- The frontend accepts only the majors it knows. On a mismatch it shows a note ("Objects need a newer page; reload") and draws no objects. Stars are unaffected.

## 3. Evidence rules

The record's `evidence` describes **where the object is drawn**:

| `evidence` | Meaning | Examples |
|---|---|---|
| `measured` | Existence and 3D placement come from measurement, or from a catalogue model fitted to measurements. | planets (ephemeris), SkyBoT objects, Gaia-parallax clusters, Sgr A* (stellar orbits), Cepheid/TRGB galaxy distances |
| `derived` | The object is real, but its placement rests on a relation with real assumptions. | photometric or kinematic nebula distances, redshift (Hubble-flow) galaxy distances |
| `illustrative` | The drawn placement is a stand-in. | an exoplanet at an unknown orbital phase |

- **Validator rule.** The record's evidence may not be stronger than its position allows. A position tier of `measured` or `catalogue` allows at most `measured`, `inferred` allows at most `derived`, and `illustrative` allows only `illustrative`. For `fixed` positions the governing tier is `dist.tier`. For `orbit` positions with `phase_known: false` the record must be `illustrative`. **Phase 1 change (§16.5):** orbits with an unknown inclination or node, or with an `illustrative` element, must be `illustrative`, and `method: assumed` caps a `fixed` distance at `illustrative`. The backend rejects records that break the rule: the record is dropped, counted and logged, and the request does not fail. The rule is also tested. **Phase 2 change (§17.7):** an `orbit` position's tier may not be stronger than its weakest element; direction-only records may carry no host, method or physical radius; `render.style` is checked against `RENDER_STYLES`.
- **Evidence view.**
  - It hides records whose evidence is `illustrative`.
  - It draws every other record in its renderer's *evidence style*, with no illustrative appearance. Star glows already go today.
  - **Phase 0 makes no visible change here.** Planet bands, atmospheres and rings are tagged `illustrative` in the planet kind's sphere spec (`features: {band, atm, ring}`). Whether the Evidence view drops them is one constant in `scene3d-registry.js`, `EVIDENCE_HIDES_FEATURES = false`. Today the ring is clipped by the quad extent while bands and atmosphere still show, and that is kept. Hiding them all is a follow-up (§13). **Phase 4 change (§19.3.1):** `EVIDENCE_HIDES_FEATURES = true`; the Evidence view draws plain discs.
  - Card rows with tier `illustrative` are dropped, as now.
  - Derived records stay visible. Their markers get a hollow style hook, which Phase 0 has no records to use (§7.1).
- **Phase 3 change (§18.4.3):** the method → evidence table for galaxy distances; SN Ia, Tully–Fisher, fundamental-plane and Hubble-flow distances are `derived`, enforced by `DERIVED_METHODS`.
- **Group markers** (§9) count only records that pass the current evidence and layer filters. An exoplanet hidden in the Evidence view still shows as "3 planets" on its host's card, because its existence is measured. This is a Phase 1 card detail.

## 4. Endpoint contract

### 4.1 `GET /api/objects`

| Param | Default | Rule |
|---|---|---|
| `ra`, `dec` | required | as `/api/scene3d` |
| `radius` | 3.0 | 0.1–5.0 deg, as `/api/scene3d` |
| `mjd` | now (TDB, rounded to the hour) | 15020–88069 |
| `kinds` | all registered kinds | Comma list. An unknown kind gives 400 and the message lists the valid ones. |
| `limit` | 2000 | 1–10000, the cap **per kind**. Records are sorted by `render.mag` (brightest first, unknown last); `truncated` is reported per kind. |

Response (200 whenever the parameters are valid, whatever the sources do):
```json
{
  "schema": "space-maps.objects/1",
  "query": { "ra": 150.0, "dec": 2.0, "radius": 3.0, "mjd": 61000.0, "kinds": ["planet", "moon", "dwarf_planet", "asteroid", "comet"] },
  "objects": [ { "...": "records, §2" } ],
  "kinds": {
    "planet":   { "status": "ok", "source": "ephem", "count": 8, "truncated": false },
    "moon":     { "status": "ok", "source": "ephem", "count": 1, "truncated": false },
    "asteroid": { "status": "error", "source": "skybot", "count": 0, "truncated": false, "error": "SkyBoT down" },
    "comet":    { "status": "error", "source": "skybot", "count": 0, "truncated": false, "error": "SkyBoT down" },
    "cluster":  { "status": "unavailable", "source": null, "count": 0, "truncated": false }
  },
  "sources": [
    { "id": "ephem", "status": "ok", "ms": 41, "count": 9, "dropped": 0, "provenance": { "...": "" } },
    { "id": "skybot", "status": "error", "ms": 25000, "count": 0, "dropped": 0, "error": "timed out after 25 s" }
  ]
}
```
- `kinds` is what the page uses for notes. It replaces `bodies_error`, and every kind fed by a failed source carries that source's error.
- `unavailable` means no source serves that kind in this deployment, for example no dataset installed. It is not an error.
- `sources` is for diagnostics and provenance.

### 4.2 Failure and timing

- Sources run concurrently. Each is wrapped in `try/except Exception` and a deadline, `config.OBJECTS_SOURCE_TIMEOUT_S` (default 25 s, env `SPHEREX_OBJECTS_SOURCE_TIMEOUT`).
- The deadline wraps `asyncio.shield`, so a slow SkyBoT query keeps running in the background and fills its disk cache for the next request. Today one slow SkyBoT can hold the scene for the 300 s HTTP timeout.
- Only invalid parameters give 4xx. Nothing gives 5xx because of a source.
- Ephemeris and SkyBoT are independent. SkyBoT gets Earth's position from a shared, `lru_cache`d `earth_xyz(mjd)`, so a planet-list failure does not lose the small bodies (unless astropy itself fails).

### 4.3 Caching

- The response as a whole is not cached.
- Ephemeris is computed per request (milliseconds).
- SkyBoT keeps its 7-day disk cache, keyed with the epoch, which is why the default `mjd` is rounded to the hour.
- Static manifests and tiles are cached in memory and reloaded when the manifest's mtime changes.

### 4.4 `/api/scene3d` after Phase 0

It keeps `ra`, `radius` and `limit`, and returns `{ra, dec, radius, stars}`. The `solar` block and `mjd` go: stars are
epoch 2016 and do not depend on the date. Reasons not to keep a compatibility wrapper:

1. Its only client is this repo's frontend, which is served by the same backend and migrated in the same change.
2. A wrapper would either query SkyBoT twice per page (scene3d + objects, both cold together) or make the page wait for stars before it gets objects.
3. Splitting fixes two real bugs:
   - Today a Gaia failure on every source (502) also loses the planets.
   - An ephemeris exception (outside the `try` in `build_scene`) fails the whole scene.

A browser holding an old cached page against a new backend simply gets no solar system (`if (p.solar)` is already
optional), and FastAPI ignores the now-unknown `mjd` parameter.

## 5. Backend layout

| Module | Contents |
|---|---|
| `spherex_app/objects.py` | Schema constants (`SCHEMA`, `KINDS`, `TIERS`, `EVIDENCE`, units, methods, namespaces); `validate_record()` (returns a list of problems, does not raise); `quantity()` / `record()` helpers; the evidence rule; `cone_contains(record, ra, dec, radius)`; the source registry; `build_objects()` (merge, limits, per-kind status). |
| `spherex_app/objects_live.py` | `ephem` source: `solar_positions` moved here from `scene3d.py`, plus `earth_xyz(mjd)`, records for the 8 planets (Earth included) and the Moon, with IAU radii (moved from the frontend's `PLANET_KM`). `skybot` source: `bodies_xyz` moved here, plus classification into asteroid / comet / dwarf_planet and record building. |
| `spherex_app/objects_static.py` | Tiling maths, manifest and tile loading and validation, cone query, and `write_dataset()` for build scripts. |
| `spherex_app/scene3d.py` | Stars only; the solar code moves out. |
| `spherex_app/main.py` | `/api/objects` route; `/api/scene3d` loses `mjd`. |
| `spherex_app/config.py` | `OBJECTS_DIR` (env `SPHEREX_OBJECTS_DIR`, default `FRONTEND_DIR/data/objects`) and `OBJECTS_SOURCE_TIMEOUT_S`. |

### 5.1 Source interface

```python
@dataclass(frozen=True)
class Source:
    id: str                      # "ephem", "skybot", "static:<dataset>"
    kinds: tuple[str, ...]       # kinds it can return
    precedence: int              # lower wins on duplicate ids
    fetch: Callable[[Query], Awaitable[list[dict]]]   # raises on failure; returns schema records
    provenance: dict             # shown in `sources`
```
Live sources are registered in code. Every valid dataset found under `OBJECTS_DIR` registers one `static:<dataset>`
source at startup. A broken manifest registers a source that always reports an error, so the problem is visible in
`sources` instead of silently missing.

### 5.2 Query

`Query(ra, dec, radius, mjd, kinds, limit)`. Sources whose kinds do not meet `kinds` are not run.

### 5.3 Merge

1. Each source's records are validated. Invalid ones are dropped and counted in `dropped`.
2. Records are filtered to the requested kinds.
3. Duplicate ids are de-duplicated by `precedence`.
4. Records are cut per kind to `limit` by `render.mag`.
5. `in_cone` is set on every record. Records are cone-filtered when their source is a cone source (skybot, static). The Sun, planets and Moon are always all returned (the Stars scene shows them across the whole sky and the Solar system scene needs them all) and carry `in_cone` truthfully.
6. Output order is kind order (§2.5), then `render.mag`, then id, so tests are deterministic.

## 6. Static tile format (`space-maps.object-tiles/1`)

Location: `frontend/data/objects/<dataset>/`. It is served statically, so the 2D rewind can later read it without the
backend, and it is read from disk by the backend loader. Phase 0 ships no dataset there. The loader is exercised by
`backend/tests/fixtures/objects/fixture-clusters/`, which is built by `backend/scripts/build_objects_fixture.py` (the
template for Phase 1 build scripts).

```
<dataset>/manifest.json
<dataset>/tiles/<band>-<bin>.json
```

**Tiling `radec-bands`.**
- Declination bands of `band_deg` (default 10°), numbered from −90°. Band `b` covers `[-90 + b·w, -90 + (b+1)·w)`, and the last band includes +90.
- Band `b` has `n_b = max(1, round(360·cos(dec_mid)/w))` RA bins of `360/n_b` degrees each, with bin 0 starting at RA 0.
- A record goes in the tile that holds its `(ra, dec)`. Direction-only records (`dist: null`) are tiled the same way.
- Cone query: every tile whose bounding cap intersects the cone grown by `manifest.max_extent_deg` is read. The records are then filtered exactly with `cone_contains`, which includes the record's angular radius.
- The poles and the RA 0/360 wrap are covered in the tests.
- HEALPix was considered and not used: there is no pure-Python implementation without a new dependency (`astropy-healpix`/`healpy`), and the catalogue sizes in Phases 1–3 (≤ ~20k objects each) do not need it. The tiling is named in the manifest, so a later `healpix-nested` scheme can sit beside it.

**`manifest.json`**
```json
{
  "format": "space-maps.object-tiles/1",
  "schema": "space-maps.objects/1",
  "dataset": "hr23-clusters",
  "kinds": ["cluster"],
  "precedence": 50,
  "tiling": { "scheme": "radec-bands", "band_deg": 10 },
  "max_extent_deg": 4.2,
  "count": 7167,
  "provenance": {
    "catalogue": "Hunt & Reffert 2023 star clusters", "version": "J/A+A/673/A114",
    "citation": "Hunt & Reffert 2023, A&A 673, A114", "url": "https://cdsarc.cds.unistra.fr/…",
    "source_sha256": "<hash of the downloaded source file>"
  },
  "build": { "script": "backend/scripts/build_objects_hr23.py", "script_version": 1 },
  "tiles": { "11-14": { "count": 12, "sha256": "…" } }
}
```
**Tile** `tiles/11-14.json`: `{ "format": "space-maps.object-tiles/1", "tile": "11-14", "objects": [ records ] }`.

Tile records must use `fixed` positions and `host: null`, and must pass `validate_record`. **Phase 1 change (§16.3):** records of a hosted kind (`exoplanet`) may instead use an `orbit` position with a `host` and `position.host_radec`, and are tiled by that direction. **Phase 2 change (§17.7):** `black_hole` is a hosted kind too. **Phase 3 change (§18.9):** `manifest.sky_tiles` names tiles every query returns whatever the cone (the galaxy context set, the supermassive black holes). **Phase 4 change (§19.7):** format `space-maps.object-tiles/2` adds a manifest `quantity_table` and compact Quantities (`[v, q]`, `[v, q, lo, hi]`); readers accept /1 and /2, and every shipped dataset is /2.

**Reproducibility.**
- `write_dataset()` writes sorted keys, a stable record order (by id), `separators=(",", ":")` and no timestamps (the build stamp is the script version plus `source_sha256`, not the build time).
- The same input gives byte-identical output, and this is tested.
- Build scripts pin their source (a release, a VizieR table id, a git SHA or a file hash), follow the existing pattern (`ROOT/"frontend"/"data"/…`, `httpx` with timeouts, a `--local` file flag, usage in the docstring) and document themselves in `docs/technical-reference.md`.
- The loader verifies a tile's `sha256` only in tests and in `--check` mode of the build script. At runtime it trusts the repo.

## 7. Frontend

New pure modules (no DOM, no WebGL, testable in node):

- `js/blink/scene3d-registry.js` holds the kinds and layers registry, the built-in Phase 0 kind specs, and layer persistence.
- `js/blink/scene3d-objects.js` holds the object store. It ingests a payload and checks the schema major, computes per-frame positions, builds pick, label and group candidates from a projector function, and plans autopilot trips.

`scene3d.js` keeps everything GL and the star internals, and calls into the store and registry instead of branching on
`sel.t`. `scene3d-main.js` fetches stars and objects in parallel and owns the layer panel.

### 7.1 Kind spec (registry interface)

```js
registerKind({
  kind: 'asteroid',
  layer: 'asteroids',                       // toggle-panel layer this kind belongs to
  noun: ['small body', 'small bodies'],     // HUD counts
  // which frames show it, and how: 'point' | 'sphere' | 'marker' | 'billboard'
  // (billboard is reserved for Phase 1 clusters and not implemented in Phase 0)
  frames: { system: 'point', galaxy: 'marker' },
  pick: { priority: 30 },                   // lower is picked first: planets 10, stars 20, small bodies 30
  label: { key: (o) => 100 + (o.render.mag ?? 30), max: 12, hideOverDiscPx: 30 },
  card: (o, ctx) => ({ title, subtitle, rows: [[label, text, tier, src]], notes }),   // data only; DOM is built by scene3d-card.js
  go: 'host-frame',                         // autopilot: fly inside the host's system frame (§7.4)
  arriveAu: (o) => 0,                       // stop distance radius; spheres use their radius
  collide: false,                           // keepOutside sphere in the system frame (planets: true)
  color: (o) => [0.82, 0.78, 0.7],          // illustrative display colour
  sphere: null,                             // sphere kinds: (o, evidence) => { rgb, ring, band, atm, pole }
  visible: (o, { evidence }) => !(evidence && o.evidence === 'illustrative'),   // default
  markerStyle: (o) => (o.evidence === 'derived' ? 'hollow' : 'solid'),         // hook; no derived records in Phase 0
});
```
Phase 0 registers `planet`, `moon`, `dwarf_planet`, `asteroid` and `comet`.

> **Phase 1 change (§16.7, §16.10):** `frames[frame]` may be a function `(o) → renderer`. `billboard` is implemented
> for clusters. Galaxy-frame markers honour `markerStyle` (hollow for derived records). Specs gain `hosted`.
>
> **Phase 2 change (§17.5, §17.6, §17.9):** specs gain `billboard: 'cluster' | 'nebula'`, and there is a new renderer,
> `lensing`. Direction-only entries (`atInfinity`) are drawn by the galaxy-frame renderers at infinity, and `go` may plan `look`.
>
> **Phase 3 change (§18.5, §18.6):** `frames.cosmos`; `billboard` may be a function and gains `'galaxy'` and `'milky_way'`;
> per-kind `skyFadePc`; `galaxyScope: 'sky'` for galaxies; every record without a `cosmos` renderer fades with `galaxyFade`.

`star` is registered with the same fields, plus `builtin: true`. Its pick, position, card and go come from
`scene3d.js`'s columnar star code, not the store, which keeps the special case explicit. Kinds the server sends that
are not registered are counted and ignored.

**Renderers in `scene3d.js`.**

| Renderer | Behaviour |
|---|---|
| `point` | System-frame AU positions in one static buffer per layer state, drawn with the existing `point` program (as the solar `points` buffer is today). |
| `sphere` | Today's planet path: a point that cross-fades into a ray-traced impostor, with per-kind shading from `sphere()`. |
| `marker` | Constant-size GL points from camera-relative positions computed in doubles each frame (`_drawDynPoints`), plus overlay labels and the selection ring. |

### 7.2 Selection

`sel = { kind, id }` for objects and `{ kind: 'star', id, idx }` for stars. `this.sel.t` disappears. Because ids are
stable, a selection survives a refreshed objects payload, which fixes the stale `bodies[idx]` that a second
`setSolar` could leave. Every site in the inventory becomes registry dispatch:

| Site | Becomes |
|---|---|
| `_resolve`, `_go`, `_stepAutopilot` | `ops(kind).resolve`, `planGo` (§7.4) |
| `_valid` | the kind is registered, its layer is on, it is visible in the current frame and evidence, and the record exists |
| `_selKey` | `kind + ':' + id` |
| `_selPos` | the store's position in the camera's frame |
| `_renderCard` | `spec.card()` → `renderBodyCard`; the star path keeps `renderStarCard` |
| `_crosshairTarget` | `resolve` + `arriveAu` |
| `_labelCandidates` | per-kind `label` |
| `_pickAt` | candidates from every visible kind, sorted by (priority, then brightest for stars / nearest for the rest), matching today's behaviour |
| `_nearBody`, `_nearest` | kinds with `collide` |
| `_draw` | per-renderer |
| `_onFrameChange` | keeps `sel` if it is still valid in the new frame, instead of "clear anything not a star" |
| overlay ring | `this.dyn` keyed by selection key |

### 7.3 Layers and the panel

`registerLayer({ id, label, group, on })`:

| Group | Layers |
|---|---|
| Sky | `mw` Milky Way glow, `cone` Cone outline, `starNames` Star names |
| Solar system | `planets` Planets and the Moon, `orbits` Orbits, `dwarfPlanets` Dwarf planets, `asteroids` Asteroids, `comets` Comets |

- Defaults are all on, so nothing changes visually for existing users apart from the new markers.
- Choices are saved as `{id: bool}` JSON under `localStorage['blink.scene3d.layers']`, wrapped in try/catch as `rewind-sky.js` does. A blocked or corrupt store gives the defaults.
- The panel is a "Layers" button in the bottom nav, plus the L key. It opens a small panel of `aria-pressed` pills grouped as above, built from the registry. A layer with no data in this payload is shown disabled with its reason ("SkyBoT down").
- Turning a layer off hides its objects, labels and picks, and clears a selection in it.
- Phase 1 adds `exoplanets` and `clusters` just by registering them.

### 7.4 Autopilot ("Go there")

`planGo(target, cam)` is pure and tested. Its result depends on where the target lives:

| Target | Plan |
|---|---|
| Star | the existing star trip in galaxy parsecs |
| Object whose `host` is the camera's current system frame | fly in AU (today's planet and body trip, retargeted each frame) |
| Object hosted by `ss:sun`, camera not in the Sun's frame | `setScene('solar')` (camera near Earth, as the pill does), then fly. This is the Stars-scene path into the Solar system scene. |
| Object hosted by another star | star trip to the host with `then: target`. On arrival in the host's frame, `_arrived` starts the object trip. |

The last case is implemented and unit-tested in Phase 0, so Phase 1 exoplanets need no autopilot work. It has no real
data in Phase 0.

**Phase 3 change (§18.6.2, §18.7):** galaxies fly to 3 radii (`fly-galaxy`), the Milky Way to a face-on view 60 kpc above its centre.

**Phase 2 change (§17.5):** a direction-only target plans `{ type: 'look', dir }`. The camera turns to face it and does
not move ("Turn to it").

### 7.5 Data flow

`scene3d-main.js` calls `getScene3D` (stars) and `getObjects` (new in `api.js`) concurrently.

- Objects usually land first. Markers and the Solar system pill become available without waiting for Gaia.
- `scene.setObjects(payload)` replaces `setSolar`. `hasSolar` means the store has `ss:earth`.
- Notes come from `kinds[*].status === 'error'`, grouped by error: "Asteroids, comets and dwarf planets are missing: SkyBoT down".
- The HUD date comes from the objects payload's `query.mjd`.
- HUD counts use the registry nouns.

## 8. Frames and scales

Frames exist for three reasons:

1. GPU precision: static float32 buffers hold frame-unit coordinates.
2. Human units and speed ranges (HUD, wheel, auto-throttle bounds).
3. Which object populations are live.

CPU positions are float64 everywhere and are subtracted from the camera before reaching the GPU, so precision is not
the limit at any planned scale.

```js
// scene3d-frames.js: innermost first; a camera is { frame, host, pos, vel, … } as today
export const LEVELS = [
  { name: 'system', unit: 'AU',  perPc: AU_PER_PC, enterPc: 0.02, leavePc: 0.03,           // host: a star
    range: { min: 1e-6, max: 1e3, speed: 0.2 }, autoPc: { min: 1e-12, max: 100 }, fov: 60 },
  { name: 'galaxy', unit: 'pc',  perPc: 1,                                                 // host: none (origin = Sun)
    range: { min: 0.01, max: 1e4, speed: 2 },   autoPc: { min: 1e-12, max: 100 } },
  // Phase 3, not registered in Phase 0 (Phase 3 change: registered, with the values of section 18.5.1):
  // { name: 'cosmos', unit: 'Mpc', perPc: 1e-6, enterPc: 6e4, leavePc: 4e4 (from the Sun, i.e. leave the galaxy beyond 60 kpc),
  //   range: { min: 1e-6, max: 100, speed: 0.01 }, autoPc: { min: 1, max: 1e8 } },
];
export function makeFrames(levels) → { unitsPerPc, worldPc, relFromCam, toFrame, stepFrame, level(name) }
```
- **Hierarchy.** Each level's origin is a host in the next level out. A system host is a star at `host.pc`. The galaxy frame's origin is the Sun, which is at the origin of `cosmos` too, so galaxy ↔ cosmos is a pure scale (ICRS axes, Sun-centred, no Local-Group offset). All conversions go through parsecs in doubles: `worldPc(cam)` walks out to pc, and `toFrame(pc, level, host)` walks in.
- **Transitions.** Each level has `enterPc` and `leavePc` hysteresis. The ratio is 1.5 as today.
  - For `system`, the distance is to the nearest star candidate; that is today's `stepFrame`, unchanged.
  - For `cosmos`, it is the distance from the Sun. Leaving the galaxy beyond 60 kpc enters `cosmos`, and coming back inside 40 kpc returns.
  - There is no frame per external galaxy, because there are no resolved stars to show there. A per-galaxy `kpc` level can be added later as one more table row with a galaxy host.
- **`RANGE` and the auto-throttle bounds** move from `scene3d.js` constants into the table (`range`, `autoPc`). The values are the same for the existing two levels.
- **Rendering per level.**
  - Stars are drawn in `system` and `galaxy`.
  - In `cosmos` the Gaia points collapse into the Milky Way object. That is an illustrative billboard in Phase 3, and in the Evidence view only a marker.
  - Near and far clip planes come from the level (`near`/`far`, today 1e-9 and 1e12/1e9).
  - The HUD unit comes from `unit`.
- **Phase 3 change (§18.5):** `cosmos` is registered; the galaxy level's `range.max` and `autoPc.max` rise to 1e8 pc/s; what each level draws is §18.5.4.
- **Phase 0 deliverable.** The frame functions are table-driven and take the level list as data. The old exports (`ENTER_PC`, `LEAVE_PC`, `toSystemPos`, `stepFrame`, …) stay as the two-level instance, so the existing tests pass unchanged. A new test builds a three-level table (with a synthetic outer level) and checks the enter/leave round trips, hysteresis and `worldPc` precision across all three.

## 9. Solar-system objects in the Stars scene

At parsec scale the solar system is a point at the Sun. What the user clicked, though, is a patch of the **geocentric**
sky (the sphere, the frames and SkyBoT all use the geocentre), and the start camera at the origin stands in for that
observer: the intro hand-off already relies on this for stars, whose parallax between Sun and Earth is invisible.

**Placement (galaxy frame).** A solar-system object sits at `(xyz_au − earth_xyz_au) / AU_PER_PC` pc.
- At the start camera, its direction is exactly its geocentric `geo` direction, so Ceres sits where the 2D patch showed it.
- From anywhere else it is within ~30 AU of the Sun, which is what a pc-scale view should show.
- The 1 AU shift between this placement and the system frame's heliocentric one occurs at the frame switch (≥ 4,100 AU from the Sun). There it is under 0.015°, below a pixel at the system frame's 60° field.
- The rule generalises: objects of another host get no shift (there is no observer there).

**Which objects.** These are per-kind registry settings (`galaxyScope: 'sky' | 'cone'`), applied within the layers that are on:
- The Sun, the Moon and all seven other planets are `'sky'`: drawn across the whole sky, as the XHIP context stars are.
- Asteroids, comets and dwarf planets are `'cone'`: only `in_cone` records. SkyBoT returns only the cone anyway, and the filter keeps that true for any future source.
- Earth is not drawn in the galaxy frame, since it is the observer. Its marker would sit on the camera.

**Drawing.**
- `marker` renderer: a constant-size point in the kind's colour.
- Labels follow the kind's label rule (bright first, at most 12 small-body labels as today).
- Picking uses the kind priorities, so planets win over stars and stars win over small bodies.
- The card is the same one as in the Solar system scene, plus "Show in the Solar system", which runs the §7.4 plan.

**Group marker.** When the host system's spread on screen, `maxR_AU / dist_AU · pxPerRad`, falls below 8 px, its
markers and labels are replaced by one group marker at the host, "Solar system · 14 objects in the patch".
- The count includes only visible objects.
- Picking the group shows a card with counts per kind and a "Go there" that opens the Solar system scene.
- The group is generic over `host`. Phase 1 exoplanet systems get it for free ("Kepler-90 · 8 planets"). **Phase 1 change (§16.8):** a non-Sun host groups from one visible record, its label names the kind ("TRAPPIST-1 · 7 exoplanets"), and picking it selects the host star, whose card lists the planets.

**Evidence view.** Markers are annotations of measured placements, as star labels are, so they stay. Illustrative
records are hidden as everywhere else.

## 10. JSON examples

These examples are stored verbatim as `backend/tests/fixtures/objects/examples/*.json`, and the schema tests validate
every one of them, so this document cannot drift from the validator.

- The planet, asteroid and comet show the shape the live sources will produce. Their numbers are representative, not a stored ephemeris.
- **The Phase 1–3 values are approximate placeholders that illustrate the format. They are not curated data**, and real records will come from the pinned catalogues.

**Planet (ephem)**
```json
{
  "id": "ss:mars", "kind": "planet", "name": "Mars", "designations": ["NAIF 499"],
  "host": "ss:sun", "parent": "ss:sun",
  "position": { "model": "state", "mjd": 61000.0, "xyz_au": [1.234567, -0.512345, -0.268901],
    "geo": { "ra": 152.31, "dec": 11.92, "dist_au": 1.932 },
    "method": "ephemeris", "src": "astropy built-in ephemeris (ERFA plan94/epv00)", "tier": "measured" },
  "in_cone": false,
  "size": { "radius": { "v": 3396.2, "unit": "km", "src": "IAU WGCCRE 2015 equatorial radius", "tier": "measured" }, "angular": null },
  "props": {
    "dist_sun":   { "v": 1.3637, "unit": "au", "src": "astropy built-in ephemeris", "tier": "measured" },
    "dist_earth": { "v": 1.932,  "unit": "au", "src": "astropy built-in ephemeris", "tier": "measured" }
  },
  "provenance": { "source": "ephem", "catalogue": "astropy built-in solar-system ephemeris", "version": "astropy 6.1",
    "citation": "Astropy Collaboration 2022; ERFA", "url": "https://docs.astropy.org/en/stable/coordinates/solarsystem.html" },
  "evidence": "measured",
  "render": { "mag": 1.1 }
}
```

**Asteroid (SkyBoT)**
```json
{
  "id": "mp:2019 YB21", "kind": "asteroid", "name": "2019 YB21", "designations": [],
  "host": "ss:sun", "parent": "ss:sun",
  "position": { "model": "state", "mjd": 61000.0, "xyz_au": [-2.110482, 1.402931, 0.611207],
    "geo": { "ra": 149.98072, "dec": 2.00882, "dist_au": 2.40787 },
    "method": "orbit-propagation", "src": "IMCCE SkyBoT, geocentric RA/Dec and distance; heliocentric xyz = Earth + dg·û (light-time ignored)", "tier": "catalogue" },
  "in_cone": true,
  "size": null,
  "props": {
    "class":      { "v": "MB>Middle", "src": "IMCCE SkyBoT", "tier": "catalogue" },
    "vmag":       { "v": 22.5, "unit": "mag", "src": "IMCCE SkyBoT", "tier": "catalogue" },
    "dist_sun":   { "v": 2.6213, "unit": "au", "src": "IMCCE SkyBoT", "tier": "catalogue" },
    "dist_earth": { "v": 2.40787, "unit": "au", "src": "IMCCE SkyBoT", "tier": "catalogue" },
    "pos_err":    { "v": 0.11, "unit": "arcsec", "src": "IMCCE SkyBoT", "tier": "catalogue" }
  },
  "provenance": { "source": "skybot", "catalogue": "IMCCE SkyBoT", "version": null,
    "citation": "Berthier et al. 2006, ASP Conf. Ser. 351, 367", "url": "https://ssp.imcce.fr/webservices/skybot/",
    "query": { "epoch_jd": 2461000.5, "observer": "500" } },
  "evidence": "measured",
  "render": { "mag": 22.5 }
}
```

**Comet (SkyBoT)**
```json
{
  "id": "comet:29P", "kind": "comet", "name": "29P/Schwassmann-Wachmann", "designations": ["29P"],
  "host": "ss:sun", "parent": "ss:sun",
  "position": { "model": "state", "mjd": 61000.0, "xyz_au": [-5.902113, 1.331087, 1.120554],
    "geo": { "ra": 150.4, "dec": 1.7, "dist_au": 5.31 },
    "method": "orbit-propagation", "src": "IMCCE SkyBoT, geocentric RA/Dec and distance; heliocentric xyz = Earth + dg·û (light-time ignored)", "tier": "catalogue" },
  "in_cone": true,
  "size": null,
  "props": {
    "class":      { "v": "Comet", "src": "IMCCE SkyBoT", "tier": "catalogue" },
    "vmag":       { "v": 15.8, "unit": "mag", "src": "IMCCE SkyBoT (total magnitude)", "tier": "catalogue" },
    "dist_sun":   { "v": 6.15, "unit": "au", "src": "IMCCE SkyBoT", "tier": "catalogue" },
    "dist_earth": { "v": 5.31, "unit": "au", "src": "IMCCE SkyBoT", "tier": "catalogue" }
  },
  "provenance": { "source": "skybot", "catalogue": "IMCCE SkyBoT", "version": null,
    "citation": "Berthier et al. 2006, ASP Conf. Ser. 351, 367", "url": "https://ssp.imcce.fr/webservices/skybot/" },
  "evidence": "measured",
  "render": { "mag": 15.8 }
}
```

**Exoplanet (Phase 1, hypothetical)**: the orbit is known, the phase on it is not, so the placement is illustrative.
```json
{
  "id": "nea:51 Peg b", "kind": "exoplanet", "name": "51 Peg b", "designations": ["HD 217014 b", "Dimidium"],
  "host": "hip:113357", "parent": "hip:113357",
  "position": { "model": "orbit", "phase_known": false, "tier": "illustrative",
    "src": "NASA Exoplanet Archive pscomppars (placeholder values)",
    "elements": {
      "a_au":     { "v": 0.0527, "unit": "au", "src": "placeholder", "tier": "catalogue" },
      "e":        { "v": 0.0, "src": "placeholder", "tier": "catalogue" },
      "period_d": { "v": 4.2308, "unit": "d", "src": "placeholder", "tier": "measured" },
      "i_deg": null, "t_peri_mjd": null, "omega_deg": null, "node_deg": null } },
  "size": null,
  "props": {
    "mass":        { "v": 0.46, "unit": "Mjup", "src": "placeholder (M sin i)", "tier": "measured" },
    "disc_method": { "v": "Radial Velocity", "src": "placeholder", "tier": "catalogue" },
    "disc_year":   { "v": 1995, "src": "placeholder", "tier": "catalogue" }
  },
  "provenance": { "source": "static:nea-exoplanets", "dataset": "nea-exoplanets", "catalogue": "NASA Exoplanet Archive",
    "version": "pscomppars <pinned date>", "citation": "NASA Exoplanet Archive (Christiansen et al. 2025)", "url": "https://exoplanetarchive.ipac.caltech.edu/" },
  "evidence": "illustrative",
  "render": {}
}
```
Note: a static tile requires `fixed` positions and `host: null` (§6), but exoplanets are hosted orbits. Phase 1
therefore relaxes that rule for kinds whose registry says `hosted: true`. It tiles them by their host's RA/Dec, and
the record gains `position.host_radec` for that purpose. This is recorded in the Phase 1 checklist rather than built
now, because Phase 0 has no hosted static kind to test it with.

**Cluster (Phase 1, hypothetical)**
```json
{
  "id": "hr23:Melotte_22", "kind": "cluster", "name": "Pleiades", "designations": ["Melotte 22", "M45"],
  "host": null, "parent": null,
  "position": { "model": "fixed", "ra": 56.6, "dec": 24.1, "epoch": 2016.0, "method": "cluster-parallax",
    "dist": { "v": 135.0, "lo": 134.0, "hi": 136.0, "unit": "pc", "src": "placeholder", "tier": "measured" } },
  "size": { "radius": { "v": 3.0, "unit": "pc", "src": "placeholder (r50)", "tier": "catalogue" },
            "angular": { "major": { "v": 1.3, "unit": "deg", "src": "placeholder", "tier": "catalogue" }, "minor": null, "pa": null } },
  "props": { "n_members": { "v": 900, "src": "placeholder", "tier": "catalogue" }, "age": { "v": 0.1, "unit": "Gyr", "src": "placeholder", "tier": "inferred" } },
  "provenance": { "source": "static:hr23-clusters", "dataset": "hr23-clusters", "catalogue": "Hunt & Reffert 2023",
    "version": "J/A+A/673/A114", "citation": "Hunt & Reffert 2023, A&A 673, A114", "url": "https://cdsarc.cds.unistra.fr/" },
  "evidence": "measured",
  "render": { "mag": 1.6 }
}
```

**Black hole (Phase 2, hypothetical; superseded by the real records in §17.12)**: measured placement, illustrative appearance. The Evidence view shows the
marker but not the lensing disc.
```json
{
  "id": "bh:Sgr A*", "kind": "black_hole", "name": "Sagittarius A*", "designations": ["Sgr A*"],
  "host": null, "parent": "gal:milky_way",
  "position": { "model": "fixed", "ra": 266.41684, "dec": -29.00781, "epoch": 2000.0, "method": "orbit-fit",
    "dist": { "v": 8178, "lo": 8165, "hi": 8191, "unit": "pc", "src": "placeholder (GRAVITY 2019, S2 orbit)", "tier": "measured" } },
  "size": { "radius": { "v": 1.2e7, "unit": "km", "src": "placeholder (Schwarzschild radius from mass)", "tier": "inferred" }, "angular": null },
  "props": { "mass": { "v": 4.15e6, "unit": "Msun", "src": "placeholder (GRAVITY 2019)", "tier": "measured" },
             "type": { "v": "supermassive", "src": "curated", "tier": "catalogue" } },
  "provenance": { "source": "static:bh-curated", "dataset": "bh-curated", "catalogue": "Space Maps curated black holes",
    "version": "1", "citation": "GRAVITY Collaboration 2019, A&A 625, L10", "url": null },
  "evidence": "measured",
  "render": { "style": "lensing" }
}
```

**Galaxy (Phase 3, hypothetical)**
```json
{
  "id": "ongc:NGC0224", "kind": "galaxy", "name": "Andromeda Galaxy", "designations": ["M31", "NGC 224", "UGC 454"],
  "host": null, "parent": null,
  "position": { "model": "fixed", "ra": 10.6847, "dec": 41.2690, "epoch": 2000.0, "method": "cepheid",
    "dist": { "v": 0.765, "lo": 0.745, "hi": 0.785, "unit": "Mpc", "src": "placeholder (NED-D median)", "tier": "measured" } },
  "size": { "radius": null,
            "angular": { "major": { "v": 3.17, "unit": "deg", "src": "placeholder (OpenNGC)", "tier": "catalogue" },
                         "minor": { "v": 1.0, "unit": "deg", "src": "placeholder", "tier": "catalogue" },
                         "pa": { "v": 35, "unit": "deg", "src": "placeholder", "tier": "catalogue" } } },
  "props": { "type": { "v": "SA(s)b", "src": "placeholder (OpenNGC)", "tier": "catalogue" } },
  "provenance": { "source": "static:ongc-galaxies", "dataset": "ongc-galaxies", "catalogue": "OpenNGC + NED-D",
    "version": "<pinned>", "citation": "Mattiazzi 2023 (OpenNGC); Steer et al. 2017 (NED-D)", "url": "https://github.com/mattiaverga/OpenNGC" },
  "evidence": "measured",
  "render": { "mag": 3.4 }
}
```
A redshift-only galaxy would carry `method: "redshift"`, `dist.tier: "inferred"` and `evidence: "derived"`.

## 11. Migration plan

The work is in slices with one owner each. `scene3d.js` has exactly one owner, slice C, and that slice starts only
after B lands.

| Slice | Owner | Files (exclusive) | Depends on |
|---|---|---|---|
| A. Backend | Sonnet | `backend/spherex_app/{objects,objects_live,objects_static}.py` (new), `scene3d.py`, `main.py` (routes), `config.py`, `backend/scripts/build_objects_fixture.py` (new), `backend/tests/test_objects*.py` (new), `test_scene3d.py`, `backend/tests/fixtures/objects/**`, `frontend/dev/mock_server.py` | this doc |
| B. Frontend core | Sonnet, in parallel with A | `frontend/js/blink/{scene3d-registry,scene3d-objects}.js` (new), `scene3d-frames.js`, `frontend/js/api.js` (`getObjects` only), `frontend/tests/{scene3d-registry,scene3d-objects}.test.mjs` (new), `scene3d-frames.test.mjs` (additions) | this doc |
| C. Renderer integration | Sonnet, after B | `frontend/js/blink/scene3d.js`, `scene3d-main.js`, `scene3d-card.js`, `frontend/scene3d.html`, `frontend/css/scene3d.css` | A's response shape (from this doc and the mock), B |
| D. Docs and review | me | `docs/technical-reference.md` (API summary, data build), README notes, this doc's status | A, B, C |

Commits, in logical steps:
1. This doc.
2. Backend objects framework (A).
3. Frontend registry, store and frames (B).
4. Renderer onto the registry, with solar markers and the layer panel (C).
5. Docs.

## 12. Test plan

**Backend** (`uv run pytest`, offline; SkyBoT and the ephemeris stubbed with `monkeypatch`, as now):

- **`test_objects_schema.py`**
  - Every example in §10 validates.
  - Mutations are rejected:
    - a missing id;
    - a bad namespace format;
    - an unknown position model;
    - `state` without a host;
    - evidence stronger than the position tier allows (each row of the §3 rule);
    - an `orbit` with an unknown phase that is not illustrative;
    - a Quantity with an unknown tier or unit.
  - Unknown extra fields are allowed.
- **`test_objects_live.py`**
  - 8 planets (Earth included) plus the Moon, with correct ids, hosts and parents and radii present.
  - `geo` agrees with `xyz − earth`.
  - Classification: `MB>Middle` → asteroid; `Comet` → comet; `C/2020 F3 (NEOWISE)` and `29P/…` → comet; `Centaur` → asteroid; number 1 → dwarf planet.
  - Ids `mp:1`, `mp:2019 YB21`, `comet:C/2020 F3`.
  - `bodies_xyz` behaviour is kept (moved test).
- **`test_objects_static.py`**
  - Tile of a point; tiles for cones at a pole, across RA 0/360 and at a band edge.
  - Every record inside a cone is found, cone and extent margin included.
  - The fixture dataset loads, and `kinds` filters it.
  - A corrupt manifest gives a source error, not a crash.
  - Rebuilding the fixture is byte-identical, and the tile `sha256` matches.
- **`test_objects_api.py`**
  - Response shape and `schema`; the `kinds` filter; 400s; `limit` and `truncated`; deterministic order; dedupe by precedence.
  - SkyBoT failure → its kinds `error`, planets still there, 200.
  - Ephemeris failure → planets `error`, SkyBoT still there.
  - A slow source hits a small timeout → `timed out`, the response returns promptly, and the shielded task still caches.
  - An invalid record is dropped and counted.
  - The static fixture is merged through `SPHEREX_OBJECTS_DIR`.
- **`test_scene3d.py`**
  - The shape test is updated to `{ra, dec, radius, stars}`.
  - The solar tests move to `test_objects_live.py`.
  - The star tests are unchanged.

**Frontend** (`node --test frontend/tests/*.test.mjs`):

- **`scene3d-registry.test.mjs`**
  - The Phase 0 kinds and layers are registered.
  - Each kind's layer exists.
  - Load and save with a stub storage that throws, holds bad JSON, or holds a partial map.
  - Card rows for a planet, an asteroid and a comet, each with tiers.
  - Evidence filtering of rows and records.
  - Unknown kinds are ignored.
- **`scene3d-objects.test.mjs`**
  - Ingest, and refusing an unknown schema major.
  - Galaxy-frame placement: from the origin, the direction equals `geo` (to 1e-9), and the Sun marker points at −Earth. From 1 pc away, every object is within 50 AU of the Sun.
  - Scope: planets and the Sun outside the cone are still markers. A small body with `in_cone: false` is not. Earth is never a marker.
  - System-frame placement equals `xyz_au`.
  - The in-cone filter for markers.
  - Group collapse threshold, with counts that respect layers and evidence.
  - Pick candidates honour priority: a planet beats a star beats an asteroid at the same pixel.
  - The label limit.
  - Every `planGo` branch (in-frame, solar-scene, chained via a host, star).
- **`scene3d-frames.test.mjs`**
  - The existing tests are unchanged.
  - Three-level table: round trips, hysteresis at each level, and `worldPc` precision across levels.

**By hand** (the mock server, then the live backend if reachable):
- Open a patch near the ecliptic. Stars look unchanged.
- Solar markers appear in the Stars scene before the Gaia stars finish. Labels are sensible, and the group marker appears when flying away.
- Picking, the card and "Show in the Solar system" work for each kind, and so do G and the autopilot.
- Layer toggles hide things, persist across a reload, and survive blocked storage.
- The Evidence view hides illustrative rows and the planet bands and atmosphere.
- The Solar system scene (pill, Tab, flying in) still works.
- "Watch this patch change" and the intro hand-off still work.
- The HUD counts and notes are right, including a forced SkyBoT failure.
- Frame time is checked in DevTools before and after on the same patch.

## 13. What Phase 1 will plug in (checklist)

Phase 1's design and status are in §16; the boxes below are ticked when it lands.

- [x] `backend/scripts/build_objects_nea.py` and `build_objects_hr23.py` (pinned sources), producing `frontend/data/objects/{nea-exoplanets,hr23-clusters}/`.
- [x] Allow hosted static kinds in tiles (`position.host_radec`, §10 note).
- [x] Map Exoplanet Archive hosts to `gdr3:` ids from the archive's Gaia DR3 cross-id column. Fall back to `hip:`, and for hosts missing from the star payload, send `star` records.
- [x] `registerLayer` for `exoplanets` and `clusters`. `registerKind` for `exoplanet` (`frames: {system: 'sphere'|'point', galaxy: 'marker'}`, `go: 'host-frame'`) and `cluster` (`frames: {galaxy: 'billboard'}`).
- [x] Implement the `billboard` renderer (the first kind to need it), plus client-side `orbit` evaluation.
- [x] Derived-placement marker style (the hook already exists).
- [x] Cards: list a host star's planets in its star card (via `parent`).

Follow-ups outside Phase 1:
- [ ] Evidence view: set `EVIDENCE_HIDES_FEATURES = true`, which hides planet bands, atmospheres and rings (all tagged illustrative in Phase 0).
- [ ] The README's `online` pytest marker is not implemented (no marker or skip logic exists).

## 14. Decisions made at approval (2026-11-18)

1. **Stars scene.** It shows the Sun, the Moon and all planets across the whole sky, as the XHIP context stars are. Asteroids, comets and dwarf planets appear only inside the clicked cone.
2. **`solar` is dropped from `/api/scene3d` outright.** The backend and frontend change in the same commit, and every test asserting the old shape is updated.
3. **Dwarf planets are their own kind and layer.** They are identified from the fixed list of asteroid numbers 1, 134340, 136199, 136108 and 136472, never from SkyBoT's class. They are cone-only for now.
4. **No visible Evidence-view change in Phase 0.** Planet bands, atmospheres and rings are tagged illustrative in the registry, so hiding them later is one line. This is noted as a follow-up.

**Commit consequence of 2.** Slice A adds `/api/objects` next to the unchanged `/api/scene3d`; `scene3d.py` imports the moved solar helpers from `objects_live.py`. The `solar` removal (`scene3d.py`, `main.py`, `test_scene3d.py`, and the mock's `/api/scene3d`) lands in the same commit as slice C's frontend switch.

## 15. Implementation notes (Phase 0)

These were settled while building Phase 0. Where they differ from the sections above, they take precedence.

- **Pick priority of markers.** In the Stars scene every small-body marker sits among the cone's Gaia stars, so "stars beat small bodies" would make them unpickable. Kind specs therefore take `pick.marker`, the priority while drawn as a galaxy-frame marker. Small bodies use 15, ahead of stars at 20. In the Solar system scene their priority stays 30, as before.
- **The Sun's marker.** It is selected as kind `sun` and positioned where the marker is drawn (the Sun as seen from Earth). It shows the star-0 card, and its button is "Show in the Solar system". In the Solar system scene the Sun is star 0 and is picked as a star, as before.
- **Earth** has no `position.geo` and is never `in_cone`. Its geocentric direction is undefined.
- **Precision.** Heliocentric positions are served to 1e-9 AU (`objects_live.XYZ_DP`). At the old 1e-6 AU the Moon's direction from Earth was off by up to an arcminute, because the Moon is only 0.0026 AU away.
- **Partial failure of a kind.** If one of two sources serving a kind fails, the kind stays `ok` and carries an `error` string naming the failed source. `count` counts the records kept after dedupe and `limit`.
- **Frame levels** carry a `hosted` flag. `system` levels are entered by distance to a host star; unhosted outer levels by distance from the Sun.
- **Not yet verified live:** the exact SkyBoT `Class` string for comets. The classifier also accepts comet designations in the name, so either form works.

## 16. Phase 1: exoplanets and star clusters (design)

Status: **approved and implemented 2026-11-18**. The decisions in §16.18 and the implementation notes in §16.19 take precedence over the text above them. Phase 0 sections that Phase 1 changes carry a "Phase 1 change"
note pointing here. Where this section and an earlier one disagree, this one wins.

Facts below about the NASA Exoplanet Archive and Gaia were checked against the live services on 2026-11-18. **CDS
(VizieR, cdsarc, TAPVizieR and every mirror tried) was down all day** ("Page unavailable — CDS"; the CfA mirror
reports "database is not currently reachable"). The Hunt & Reffert column names, counts and sizes in §16.9 are
therefore **unverified, from the papers as I remember them**. They are marked ⚠ and get checked against the ReadMe
before the cluster build script is written. The build script also checks them itself and fails loudly on a mismatch.

### 16.1 Decisions at a glance

| Question | Decision |
|---|---|
| Exoplanet source | NASA Exoplanet Archive `pscomppars` (6,470 planets, 4,862 hosts on 2026-11-18). TAP has no dated snapshots, so the **committed, gzipped CSV snapshot is the pin** (§16.2). |
| Host ids | `gaia_dr3_id` (4,491 of 4,862 hosts, 92.4 %), then `gaia_dr2_id` → DR3 through `gaiadr3.dr2_neighbourhood` (26 of 28), then `hip:` (14), then a Gaia DR3 positional match (non-microlensing hosts only), then a new `neahost:<hostname>` id. Details and rates in §16.4. |
| Tiles | Hosted kinds (`exoplanet`) may be stored in tiles as `orbit` positions with `position.host_radec`. Tiling, cone filtering and `in_cone` use that direction (§16.3). |
| Positions | `orbit` model evaluated **once per payload, at the payload's `query.mjd` (TDB)**, the same instant as the solar system. No animation in Phase 1. The Kepler solver and sky-plane convention are in §16.6. |
| Unknown orientation | The archive has no node (Ω) column, so **every exoplanet's drawn placement is `illustrative`**. Unknown Ω, i, ω and phase come from a documented per-id hash, and the card labels them as assumed. |
| Mass and radius | `pl_bmassprov`: `Mass` → `mass` (measured); `Msini` → `msini`, **never `mass`**; `M-R relationship` → `mass` with tier `inferred`. A radius whose reflink is `Calculated Value` (1,544 rows) has tier `inferred`. |
| Host stars | The `nea-exoplanets` dataset also holds one `star` record per host. The client uses one only when the star payload lacks that star (or an alias of it), and then adds it as a real star, so it can be picked, used as a frame host and flown to. |
| Cluster source | Hunt & Reffert. Version: **HR24 (`J/A+A/686/A42`) if it re-releases all HR23 clusters with the same names plus masses, Jacobi radii and the bound/unbound `kind`; otherwise HR23 (`J/A+A/673/A114`)**. This depends on CDS (question Q1). Ids stay `hr23:<name>` either way. |
| Billboard | A camera-facing quad with a Plummer-profile glow sized by `r50` (illustrative look). In the Evidence view it becomes a centre marker plus an `r50` outline ring, both measured placement. |
| Member highlight (stretch) | **Deferred as a follow-up** (§16.12): the members table is about 1.3 M rows ⚠, far over the size budget. |
| Hollow (derived) marker | **Implemented.** Clusters whose parallax distance is prior-dominated (parallax S/N < 5) get `evidence: derived` and use it (§16.9). |
| Truncation UI | Per-kind `truncated` reaches the HUD counts and the warning line, e.g. "2,000 brightest small bodies (more in this cone)" (§16.11). |

### 16.2 Build scripts, pins and reproducibility

Both scripts follow `build_objects_fixture.py`: `ROOT/"frontend"/"data"/"objects"/<dataset>`, `httpx` with timeouts,
usage in the docstring, `objects_static.write_dataset()` for tiling, hashing and validation, and `--check`.

**Source snapshots are committed** under `backend/data/sources/<dataset>/` (§16.18 D3), written with `gzip -n` semantics
(no name or mtime, so the bytes are deterministic). A rebuild needs no network, and `--check` is a true byte-for-byte
test. This matters more than usual today, with both CDS and the ESA Gaia archive down.

| | `build_objects_nea.py` | `build_objects_hr23.py` |
|---|---|---|
| Source | `https://exoplanetarchive.ipac.caltech.edu/TAP/sync`, `select <fixed column list> from pscomppars order by pl_name`, CSV | the CDS clusters table of the pinned catalogue (`.dat` + ReadMe byte-by-byte) ⚠ |
| Pin | `pscomppars-2026-11-18.csv.gz` (expected ~1.3 MB; the 40-column raw CSV is 11.6 MB and 1.25 MB gzipped, the HTML reflinks being most of it). The query text, retrieval date and sha256 of the uncompressed CSV go in `manifest.provenance`. | VizieR id + sha256 of the `.dat` file. The ReadMe is checked by sha256 too, and the extracted columns are committed as `clusters.csv.gz` (expected < 1 MB ⚠). |
| Side inputs (also committed) | `gaia-dr2-dr3.csv` (DR2→DR3 for DR2-only hosts) and `gaia-positional.csv` (positional fallback), both from Gaia TAP. ESA `gea.esac.esa.int` is tried first, then ARI `gaia.ari.uni-heidelberg.de/tap` (the same mirror order the star pipeline uses). | none |
| Default run | builds from the committed snapshot | builds from the committed snapshot |
| `--refresh` | downloads a new snapshot (today's date in the file name) and the side inputs, then builds | downloads the pinned file, verifies its sha256, re-extracts, then builds |
| `--local FILE` | build from a given CSV | build from a given `.dat` |
| `--check` | rebuild into a temp dir and byte-compare with the committed dataset; exit 1 on a difference. It also runs `verify_dataset` (tile hashes, counts, validity, tile placement). | same |
| Report | prints and writes into `manifest.build.report`: rows read, records written, rows excluded by reason, host match rates per ladder step | rows read, written, excluded, and counts per type and per evidence |

Pins are refreshed only by an explicit `--refresh` run in a commit of its own, so data changes are reviewable.

### 16.3 Hosted records in tiles (changes §6)

- `objects.HOSTED_KINDS = ("exoplanet",)`. This is the backend mirror of the registry's `hosted: true`.
- An `orbit` position may carry `host_radec: [ra, dec]` (degrees, ICRS): the host's direction from the geocentre.
  - It is optional in the schema.
  - It is required for tile records.
  - The validator checks ranges as for `fixed`.
- `objects.sky_position()` returns `host_radec` for `orbit` positions. So `cone_contains`, the merge's cone filter and
  `in_cone` treat an exoplanet as sitting on its host: cone-only, like Gaia stars.
- `write_dataset()` accepts either kind of record:
  - a `fixed` position with `host: null` (as before); or
  - a kind in `HOSTED_KINDS` with an `orbit` position, a non-null `host` and `host_radec`.
- Tiles are chosen by `sky_position()`, and `verify_dataset()`'s wrong-tile check uses the same function.
- Hosted kinds have no angular extent, so `max_extent_deg` is unaffected.

### 16.4 Exoplanet records (`nea-exoplanets`, kinds `exoplanet` and `star`)

**Exclusions:**
- 7 planets with neither period nor semi-major axis.
- Planets of hosts with neither `ra`/`dec` (none today) nor any id.

Both are counted in the build report.

**Host id ladder** (one id per `hostname`; no host has inconsistent ids across its planets):

| Step | Rule | Hosts (2026-11-18) |
|---|---|---|
| 1 | `gaia_dr3_id` present (strip `"Gaia DR3 "`) → `gdr3:<id>` | 4,491 (92.4 %) |
| 2 | only `gaia_dr2_id` → `gaiadr3.dr2_neighbourhood`, the closest neighbour within 100 mas with \|ΔG\| ≤ 1 mag (Torra et al. 2021). Note: DR2 and DR3 ids differ for 13 of these 28, and also for Proxima Cen, so a DR2 id is never reused as DR3. | 26 of 28 (787 mas and 126 mas rejected; those go on down the ladder) |
| 3 | `hip_name` → `hip:<n>`. The scene's bright context stars are keyed `hip:`. | 14 (12 in the build: two are caught by step 2 or 4 first) |
| 4 | positional: a Gaia DR3 source within 1.5″ of the archive position, with \|G − `sy_gaiamag`\| ≤ 0.5 when known, unique within 1.5″. **Skipped for microlensing hosts**, whose lenses Gaia does not see (a match would be the blended source star). | ≤ 47 (the non-microlensing coordinate-only hosts) |
| 5 | `neahost:<hostname>` (new namespace) | ~282 microlensing + leftovers |

Steps 2–5 are expected to bring the share of hosts with a Gaia id to about 93 %. The real numbers come from the build
report.

**Exoplanet record fields:**

| Field | From | Tier / rule |
|---|---|---|
| `id`, `name` | `nea:<pl_name>`, `pl_name` | |
| `designations` | `<hd_name> <pl_letter>`, `<hip_name> <pl_letter>`, when they differ from the name | |
| `host`, `parent` | the host id from the ladder | |
| `position.model` | `orbit`, with `host_radec` = the archive `ra`, `dec` | |
| `elements.period_d` | `pl_orbper`, with `lo`/`hi` from err1/err2 | `measured`. If missing (356 rows), from `a` and `st_mass` by Kepler III (342 rows): `inferred`, src "derived from a and M★ (Kepler III)". |
| `elements.a_au` | `pl_orbsmax` (± errs) | `catalogue` (usually the authors' own Kepler III). If missing (498), from P and `st_mass` (490 rows): `inferred`. With no `st_mass` (1 row), M★ = 1 M☉ is assumed: `illustrative`. |
| `elements.e` | `pl_orbeccen` (± errs) | `measured`. If missing (1,070), `v: 0`, `illustrative`, src "assumed circular (no eccentricity in the archive)". |
| `elements.i_deg` | `pl_orbincl` (± errs) | `measured`; `null` when missing |
| `elements.omega_deg` | `pl_orblper` | `measured`; `null` when missing |
| `elements.t_peri_mjd` | `pl_orbtper − 2400000.5` | `measured`; `null` when missing |
| `elements.t_conj_mjd` (**new optional element**) | `pl_tranmid − 2400000.5`: the time of inferior conjunction, which is the transit mid-time for transiting planets (51 Peg b has one without transiting) | `measured` (± err) |
| `elements.node_deg` | always `null`: the archive has no Ω | |
| `phase_known` | `true` when `t_conj_mjd` or `t_peri_mjd` is present (5,884 of 6,470) | |
| `position.tier`, `evidence` | `illustrative` for every record, because Ω is unknown (validator rule, §16.5) | |
| `size.radius` | `pl_rade` (± errs), unit `Rearth` | `measured`. If `pl_rade_reflink` is `Calculated Value`, `inferred`, src "archive-calculated from mass (Chen & Kipping 2017)". Limits (`pl_radelim ≠ 0`, 5 rows) and missing values (50) → `null`. |
| `props.mass` | `pl_bmassj` (± errs), unit `Mjup`, when `pl_bmassprov` is `Mass` or `Msin(i)/sin(i)` | `measured` / `catalogue` |
| `props.mass` | the same, when `pl_bmassprov` is `M-R relationship` (calculated reflink) | `inferred`, src "archive-calculated from radius (Chen & Kipping 2017)" |
| `props.msini` | `pl_bmassj` when `pl_bmassprov` is `Msini` | `measured`; shown as "Minimum mass (M sin i)", never as mass |
| `props.disc_method`, `disc_year`, `disc_facility` | as named | `catalogue` |
| `props.controversial` | `pl_controv_flag = 1` (58 planets) → `v: "yes"` | `catalogue`. The card adds a note. |
| `render.mag` | `sy_vmag` of the host | used for the per-kind limit order ("brightest" = brightest hosts) |
| `provenance` | compact in tiles: `{source, dataset, catalogue, version}`. The full citation, acknowledgement and query are in the manifest and in `/api/objects` `sources[].provenance`. | |

Quantity `src` strings are `"NEA pscomppars: <reference>"`, where the reference is the reflink's link text with HTML
entities decoded (for example `NEA pscomppars: Agol et al. 2021`).

**Change to §2.5:** `period`, `a` and `radius` live only in `position.elements` and `size.radius`, never duplicated
in `props`. `msini`, `disc_facility` and `controversial` are added.

**Host `star` records** (one per host; `kind: "star"`):
- `fixed` at the archive `ra`/`dec`, with `dist` = `sy_dist` (± errs).
- The distance method and tier depend on where the distance came from:

  | Case | `method` | Tier |
  |---|---|---|
  | a parallax is given (`sy_plx`) | `parallax` | `measured` |
  | a microlensing host without a parallax | `lens-model` (**new method**) | `inferred` → evidence `derived` |
  | otherwise | `assumed` | `illustrative` |

- `props`: `teff`, `radius` (Rsun), `mass` (Msun), `spectral_type`, `vmag`, `gmag`, `n_planets` (`sy_pnum`), all with
  their reflinks as `src`.
- **`same_as`** (a **new optional record field**, a list of ids): the host's other ids, such as `hip:113357` for
  51 Peg.
- `render.mag` is `sy_vmag`.
- Star records are cone-filtered by their own position, like everything else.

**Size.** Estimated at ~8.5 MB for the exoplanet records plus ~1.5 MB for the stars, so **~10 MB on disk and ~0.8 MB
compressed in git**. That is at the ~10 MB line, so see question Q2. If it must be smaller, the levers are:
- drop the `lo`/`hi` intervals on `a`, `e` and `i` (about −15 %);
- shorten quantity `src` to the reference id (about −10 %).

### 16.5 Schema and validator changes (changes §2.2–§2.4, §3)

All of these are additive, so the schema stays at version 1.

**Additions:**
- `position.host_radec` (orbit positions).
- `elements.t_conj_mjd`.
- The record field `same_as` (a list of ids).
- The namespace `neahost`.
- The method `lens-model`.
- Validator: `star` records and `same_as` ids are validated like `host`.

**New evidence rules** (also tested):
1. An `orbit` position whose `i_deg` or `node_deg` is `null`, or whose `phase_known` is false, must have
   `position.tier: illustrative`. The record is then `illustrative` through the existing tier cap. An orbit is
   placed in 3D only when its orientation and phase are both known.
2. An `orbit` element with tier `illustrative` (assumed e, a from an assumed M★) forces `position.tier: illustrative`.
3. `method: assumed` on a `fixed` position forces `dist.tier: illustrative`.

The backend rejects records that break these rules, and the build scripts refuse to write them.

### 16.6 Client-side orbit evaluation (`frontend/js/blink/scene3d-orbits.js`, new, pure)

- **Time base.** `t` = the objects payload's `query.mjd` (TDB), the instant the solar system is drawn at.
  - The archive epochs are BJD_TDB; minutes of difference are irrelevant here.
  - Placement is computed once per ingest and again when host positions change (§16.7).
- **Kepler solver.**
  - Mean anomaly `M = n (t − t_peri)`, with `n = 2π / P`.
  - Solve `E − e sin E = M` by Newton's method, starting from `E₀ = M + e sin M` (or `π` when `e > 0.8`), until
    `|ΔE| < 1e-12`, at most 50 iterations.
  - `e` is clamped to [0, 0.99].
  - Then `ν = 2 atan2(√(1+e) sin(E/2), √(1−e) cos(E/2))` and `r = a (1 − e cos E)`.
- **Sky-plane basis at the host** (from `host_radec`):
  - `û` is the unit vector from Earth to the host.
  - `N̂` (north) = `(−sin δ cos α, −sin δ sin α, cos δ)`; `Ê` (east) = `(−sin α, cos α, 0)`; `Ẑ = −û` (toward the observer).
  - With `u = ω + ν`:
    - `X_N = r (cos Ω cos u − sin Ω sin u cos i)`
    - `Y_E = r (sin Ω cos u + cos Ω sin u cos i)`
    - `Z = r sin u sin i`
  - ICRS `xyz_au = X_N N̂ + Y_E Ê + Z Ẑ`.
  - With this convention inferior conjunction (transit) is at `u = 90°`. The planet is then between its star and Earth,
    which a test checks.
- **Phase.**
  - With `t_conj_mjd` (preferred: recent and precise), `ν_c = 90° − ω` → `E_c` → `M_c`, and `t_peri = t_conj − M_c / n`.
  - Otherwise `t_peri_mjd` is used directly.
  - Otherwise the mean anomaly at MJD 51544.5 (J2000) is assumed.
  - The phase uncertainty at `t`, `σ_M = 360° · |t − T₀| · σ_P / P²`, is reported. Above 90° the card says the phase is
    "effectively unknown at this date".
- **Assumed values (illustrative, deterministic per id).**
  - `h(id, salt)` is FNV-1a 32-bit over the UTF-8 bytes of `id + "#" + salt`, divided by 2³². It is documented with
    test vectors.
  - `Ω = 360° · h(id, "node")`, always (no archive value).
  - `i` when unknown: 90° if the planet transits (`disc_method` Transit or `t_conj_mjd` present); otherwise
    `acos(h(id, "incl"))`, an isotropic prograde draw.
  - `ω` when unknown and `e > 0`: `360° · h(id, "omega")`; with `e = 0`, 0.
  - `M₀` when the phase is unknown: `360° · h(id, "phase")` at J2000.
- **API.**
  - `orbitPlacement(rec, mjd) → { xyzAu, assumed: { node, incl, omega, phase, ecc }, phaseSigmaDeg }`
  - `orbitPath(rec, n = 180) → [[x, y, z]…]`, in AU relative to the host, with the same orientation.
  - Cards read `assumed` to label rows.
- **Why not store the assumed values in the tiles?** The tiles then hold only catalogue values, with `null` meaning
  unknown. The assumption is one documented client rule, and the 2D rewind (or any other client) can reproduce it from
  the test vectors.

### 16.7 Frontend: store, host resolution and kinds

**`scene3d-objects.js` (store):**
- `ingest` keeps `star` records in `store.stars` (id → record) instead of skipping them. They are not drawn by the store.
- `_placeRecord` gains an `orbit` branch: `sysAu = orbitPlacement(o, query.mjd).xyzAu`, and `galPc = hostPc + sysAu / AU_PER_PC`.
- `setHostResolver({ key(hostId) → starKey | null, pc(starKey) → [x, y, z] | null })` re-places hosted non-Sun
  records. Entries carry `host` = the **resolved star key**, so `inHost`, `groupState`, `planGo` and the frame host
  all compare against the key the star renderer uses.
- `childrenOf(starKey) → records` whose resolved `parent` is that star. This ignores layers and evidence, because
  existence is measured.

**`scene3d.js` `_rebuildStars`:**
- After the Gaia rows and context stars, it appends each `star` record whose id and `same_as` ids are all absent from
  the loaded keys. Each appended star gets:
  - `meta.kind: 'obj'` and key = its record id;
  - position `radecToXyz(ra, dec, dist)`;
  - absolute magnitude from `gmag` (else `vmag`) and the distance;
  - colour from `teff` (illustrative), defaulting to a Sun-like BP−RP.
- Star records without a distance are not appended. Their planets cannot be placed, but they still appear in cards.
- It then builds the alias map (record id or `same_as` → loaded key) and calls `store.setHostResolver`.
- `setObjects` reruns this when the set of star records changes.
- `_starIdx` becomes a `Map` lookup: it is now called per hosted record, which with ~20k stars would be a linear scan
  each time.
- Appended stars with a `gdr3:` id still fetch `/api/system/<id>` for their card.

**Registry:**
- `frames[frame]` may be a function `(o) → renderer` (**change to §7.1**), so that an exoplanet with a radius is a
  `sphere` and one without is a `point`. `rendererOf(spec, frame, o)` resolves it.
- `registerLayer({ id: 'exoplanets', label: 'Exoplanets', group: 'beyond' })` and
  `{ id: 'clusters', label: 'Star clusters', group: 'beyond' }`. The panel gains the group "Beyond the Solar system".
  Persistence is unchanged: the same `blink.scene3d.layers` map, defaults on.
- **`exoplanet`** spec:

  | Field | Value |
  |---|---|
  | `layer` | `exoplanets` |
  | `noun` | `exoplanet(s)` |
  | `hosted` | `true` |
  | `frames` | `{ system: (o) => (radius ? 'sphere' : 'point'), galaxy: 'marker' }` |
  | `galaxyScope` | `'cone'` |
  | `pick` | `{ priority: 10, marker: 15 }` |
  | `label` | `{ key: () => 20, max: 12, hideOverDiscPx: 30 }` |
  | `arriveAu` | the radius |
  | `collide` | `true` |
  | `sphere` | colour by radius class, no features, no pole (all illustrative) |
  | `card` | below |

- **`cluster`** spec:

  | Field | Value |
  |---|---|
  | `layer` | `clusters` |
  | `noun` | `star cluster(s)` |
  | `frames` | `{ galaxy: 'billboard' }` |
  | `galaxyScope` | `'cone'` (centre plus extent, via the server's `cone_contains`) |
  | `pick` | `{ priority: 25, marker: 16 }`, and only within `PICK_PX` of the centre: the glow never steals clicks from member stars |
  | `label` | key by member count, max 12 |
  | `go` | a galaxy-frame trip stopping at 2 × `r50` from the centre (`fly-galaxy`, already a `planGo` branch, now implemented) |

**Exoplanet card** (tiers on every row; illustrative rows drop in the Evidence view as now):
- Host.
- Orbital period.
- Semi-major axis.
- Eccentricity, or "0 (assumed)".
- Inclination, or "unknown · drawn at 63°".
- Mass, "Minimum mass (M sin i)", or "Mass (from radius, Chen & Kipping 2017)".
- Radius, or "Radius (from mass, …)".
- Discovered: method, year, facility.
- From its star now (illustrative).
- From you.
- Notes:
  - "Where it is drawn on its orbit is illustrative: the orbit's orientation on the sky is not known."
  - The phase source, for example "phase from the 2020 transit time, ±3° today".
  - The controversial flag, when set.

### 16.8 Frames, rendering and cards for non-Sun hosts

These are the fixes from the inventory (file:line as of `27a7518`):

| Site | Today | Phase 1 |
|---|---|---|
| `scene3d.js:965,995,998` `_draw` gates orbits, cone and points on `_inSun()` | non-Sun frames draw only the host and stars | points and orbit lines come from per-host buffers for the camera's current host; the cone lines stay Sun-only |
| `scene3d.js:245` `_rebuildPoints` uses `inHost: h === ss:sun` | | rebuilt for `cam.host.key`, and also on frame change |
| `scene3d.js:221-228` orbit circles from every `planet` | latent bug (any non-Sun `planet` would orbit the Sun) | Sun circles only from Sun-hosted planets. For another host, `lineSys` holds the exoplanet ellipses from `orbitPath`. These need both the `orbits` and `exoplanets` layers on, and they are hidden in the Evidence view, since the orientation is illustrative. |
| `scene3d.js:92` `new ObjectStore()` with no `hostPc` | non-Sun `galPc` is always null | `setHostResolver` (§16.7) |
| `objects.js` `groupState` needs ≥ 2 records | | for non-Sun hosts ≥ 1, so a one-planet system still gets "51 Peg · 1 exoplanet" |
| group pick for a non-Sun host | would open a group card | selects the **host star** instead, whose card lists the planets, so the star stays pickable under its own label |
| group label | "Name · 14" | "TRAPPIST-1 · 7 exoplanets" when all of a group's records are one kind; the Sun keeps "Solar system · 14" |
| `scene3d.js:642` via-host with an unloaded host | silently does nothing | resolved key; if still missing, the card's Go button is disabled with "host star not in this view" |
| `registry.js:123` `sunDistAu` | needs `host === ss:sun` | exoplanet cards use "From its star", computed from `sysAu` |
| HUD in a non-Sun system | Gaia counts | "Near TRAPPIST-1 · 7 exoplanets (positions illustrative)" via a `hostCountText` helper |
| `get scene` | `'solar'` only in the Sun's frame | unchanged (the Solar system pill stays Sun-only) |

**Host star card.** `renderStarCard` gains `children: { title: 'Exoplanets', items: [{ name, line, tier, onGo | null }], total, hiddenNote }`:
- The list shows every record from `store.childrenOf(starKey)`, whatever the evidence or layer state.
- Each line is short, for example "1.51 d · 1.12 R⊕ · 1.37 M⊕" or "4.23 d · 0.47 Mj min".
- Each item has "Go there", which runs the existing `via-host` plan.
- In the Evidence view, or with the layer off, the items stay listed with no Go button, and the note says why. For
  example: "Their positions on their orbits are illustrative, so the Evidence view hides them". This is the §3
  group-marker rule: "3 exoplanets" is still counted.
- The title of an unnamed Gaia star becomes the archive host name ("TRAPPIST-1"). For appended (`obj`) stars, the
  card's physical rows come from the star record's props (archive values, with their reflinks as `src`).
- Gaia stars keep their Gaia/Apsis rows. The two are not mixed.

**Autopilot.** From the Stars scene, Go on a planet is `via-host`:
1. a star trip to the resolved host;
2. arrival in the host's system frame;
3. `_arrived` starts the AU trip (implemented in Phase 0).

Planets are spheres when they have a radius, with the host as the light source (`_drawBody` already lights from the
frame origin).

### 16.9 Star clusters (`hr23-clusters`, kind `cluster`) ⚠

**Version.** HR24 (Hunt & Reffert 2024, A&A 686, A42, "Improving the open cluster census. III") re-analyses the HR23
clusters with Jacobi radii and masses and classifies each as a bound open cluster or a moving group. If its ReadMe
confirms all 7,167 objects with the same names and the HR23 positions, distances and ages, HR24 is the better pin:
- the bound/unbound `kind` is exactly what the card should say;
- the masses are worth showing.

Otherwise HR23 is pinned as the checklist says. **This is Q1, and it needs CDS to come back.**

**Fields** (column names to be verified ⚠):

| Field | From | Tier / rule |
|---|---|---|
| `id` / `name` | `hr23:<Name>` (e.g. `hr23:Melotte_22`). The name is shown with `_` → space. Famous clusters get a common name from a small curated map in the build script (Pleiades, Hyades, Praesepe, …; src "curated common name"). | |
| `designations` | the catalogue's cross-match names | |
| `position` | `fixed`, `RAdeg`/`DEdeg` (ICRS, epoch 2016), `epoch: 2016.0`, `method: "cluster-parallax"`, `dist` = `dist50` with `lo` `dist16`, `hi` `dist84` (pc) | `measured` when the cluster's mean parallax has S/N ≥ 5. Otherwise the distance is prior-dominated: `inferred` → **evidence `derived`, hollow marker**. |
| `size.radius` | `r50` in pc | `catalogue` |
| `size.angular.major` | 2 × the total radius in degrees, so that the cone query and `in_cone` include the cluster's extent (`max_extent_deg` follows) | `catalogue` |
| `props.n_members` | the number of members | `catalogue` |
| `props.age` | `10^logAge50` in Gyr (16/84 → lo/hi) | `inferred` (CMD neural-network fit) |
| `props.extinction` | `AV50` (16/84) | `inferred` |
| `props.type` | open / globular / moving group | `catalogue` |
| `props.reliable` | the paper's own quality cut (CST and CMD class) | `catalogue` |
| `props.mass`, `props.bound` | HR24 only | `inferred` / `catalogue` |
| `render` | `{}`. Clusters have no integrated magnitude, so labels rank by `n_members`. | |

All clusters are kept, candidates included. Unreliable ones are drawn at half glow and say so on their card.

### 16.10 The `billboard` renderer

- **Data.** `billboardItems(visible, cam, { evidence, pxPerRad }) → [{ rel, radiusUnits, rgb, alpha, mode, pxRadius }]`
  is pure and tested, and lives in `scene3d-objects.js`.
  - Positions are camera-relative in doubles, then cast to float32, as with markers.
  - The radius is `r50` converted to frame units.
- **GL** (`scene3d.js` + `scene3d-shaders.js`).
  - One new program. Each visible cluster is a camera-facing quad of half-size 4 × `r50`, built on the CPU each frame
    (a cone has tens of clusters, not thousands).
  - Additive blending, no depth write, drawn after the Milky Way and before stars.
- **Normal view** (`mode: glow`, illustrative look).
  - The surface brightness is a Plummer profile `(1 + (ρ/r50)²)⁻²` times `alpha`.
  - `alpha` comes from `log10(n_members)`, halved for unreliable clusters.
  - The colour comes from age: blue under 30 Myr, white around 300 Myr, warm over 1 Gyr. This is illustrative.
  - Fades:
    - `smoothstep(0.5, 2)` in camera distance / `r50`, so there is no pop entering a member star's system frame, where
      clusters are not drawn;
    - out when the projected `r50` is under 2 px, where only the marker shows.
  - A small centre marker is always drawn (pick and label anchor).
- **Evidence view** (`mode: outline`).
  - No glow.
  - A 1.5 px ring at `r50` (antialiased with `fwidth`), plus the centre marker.
  - Both are measured placement: catalogue centre, distance and `r50`.
  - Derived clusters draw a hollow centre marker and a dashed ring.
- **Hollow marker.** `_markerData` passes `markerStyle(o)` into the point shader's existing size/alpha attributes as a
  ring mask (`gl_PointCoord` radius test). That is the §7.1 hook, which galaxy-frame markers of any kind now honour.

### 16.11 Truncation UI (Phase 0 carry-over)

`scene3d-objects.js` gains pure helpers.

**`countPhrase(kinds, counts, kindStatus)`:**
- It gives "2,000 brightest small bodies (more in this cone)" when any of the kinds is `truncated`, and
  "23 small bodies" otherwise.
- `solarCountText` uses it for the small-body group. `hostCountText` and the galaxy-frame HUD use it for exoplanets
  and clusters.
- For exoplanets the wording is "2,000 exoplanets of the brightest hosts (more in this cone)".

**`capNotes(kindStatus)`:**
- One sentence per capped kind group, in the style of the Gaia sentence: "Showing the 2,000 brightest small bodies in
  the cone; fainter ones are left out."
- `#warn` moves out of the `data-only="stars"` wrapper. It joins the Gaia parts (Stars scene only) with these (both
  scenes).
- Both loaders refresh it.

Tests: helper unit tests, plus a backend test that `truncated` is set per kind (it exists already).

### 16.12 Stretch goal: member-star highlight → follow-up

- HR23's members table is about 1.3 M Gaia DR3 sources ⚠.
- Even reduced to `source_id` + cluster index, that is about 10–13 MB binary (more as JSON), over the size budget for
  one dataset.
- A per-cone live VizieR query would make the feature depend on CDS. That CDS was down all day while I wrote this is
  the argument against.
- The lookup itself is cheap: a `Set` of the cone's ~20k payload ids, checked against the cone's members.

Recorded as a follow-up with two viable designs:
- (a) a per-cluster member tile in the cluster dataset, only for clusters within ~500 pc (expected < 1 MB ⚠);
- (b) a backend `/api/objects` side table, queried only for clusters in the cone.

### 16.13 Example records (from real rows of the 2026-11-18 snapshot)

These replace `examples/exoplanet.json` and add `examples/star_host.json`. The build script's output for these ids
must equal them (a test), so the doc cannot drift from the data. The cluster example stays hypothetical until CDS is
reachable. It is then replaced by the real Melotte_22 row, and the same test covers it.

**TRAPPIST-1 b** (transiting; mass and radius measured; Ω unknown → illustrative):
```json
{
  "id": "nea:TRAPPIST-1 b", "kind": "exoplanet", "name": "TRAPPIST-1 b", "designations": [],
  "host": "gdr3:2635476908753563008", "parent": "gdr3:2635476908753563008",
  "position": { "model": "orbit", "host_radec": [346.6263919, -5.0434618], "phase_known": true, "tier": "illustrative",
    "src": "NASA Exoplanet Archive pscomppars; orientation on the sky (node) unknown",
    "elements": {
      "period_d":    { "v": 1.510826, "lo": 1.51082, "hi": 1.510832, "unit": "d", "src": "NEA pscomppars: Agol et al. 2021", "tier": "measured" },
      "a_au":        { "v": 0.01154, "lo": 0.01144, "hi": 0.01164, "unit": "au", "src": "NEA pscomppars: Agol et al. 2021", "tier": "catalogue" },
      "e":           { "v": 0.00622, "lo": 0.00318, "hi": 0.00926, "src": "NEA pscomppars: Grimm et al. 2018", "tier": "measured" },
      "i_deg":       { "v": 89.728, "lo": 89.563, "hi": 89.893, "unit": "deg", "src": "NEA pscomppars: Agol et al. 2021", "tier": "measured" },
      "omega_deg":   { "v": 336.86, "lo": 302.62, "hi": 371.1, "unit": "deg", "src": "NEA pscomppars: Grimm et al. 2018", "tier": "measured" },
      "t_conj_mjd":  { "v": 57322.014193, "lo": 57322.01419, "hi": 57322.014196, "src": "NEA pscomppars: Ducrot et al. 2020", "tier": "measured" },
      "t_peri_mjd": null, "node_deg": null } },
  "size": { "radius": { "v": 1.116, "lo": 1.104, "hi": 1.13, "unit": "Rearth", "src": "NEA pscomppars: Agol et al. 2021", "tier": "measured" }, "angular": null },
  "props": {
    "mass":          { "v": 0.00432309, "lo": 0.00410599, "hi": 0.00454019, "unit": "Mjup", "src": "NEA pscomppars: Agol et al. 2021", "tier": "measured" },
    "disc_method":   { "v": "Transit", "src": "NEA pscomppars", "tier": "catalogue" },
    "disc_year":     { "v": 2016, "src": "NEA pscomppars", "tier": "catalogue" },
    "disc_facility": { "v": "La Silla Observatory", "src": "NEA pscomppars", "tier": "catalogue" }
  },
  "provenance": { "source": "static:nea-exoplanets", "dataset": "nea-exoplanets", "catalogue": "NASA Exoplanet Archive pscomppars",
    "version": "snapshot 2026-11-18" },
  "evidence": "illustrative",
  "render": { "mag": 17.02 }
}
```

**51 Peg b** (radial velocity; inclination measured, Cont et al. 2026; **radius archive-calculated → `inferred`**; the archive flags its eccentricity as an upper limit, so it is drawn circular and `illustrative`, §16.19).
Only the parts that differ from the shape above are shown:
```json
{ "id": "nea:51 Peg b", "designations": ["HD 217014 b", "HIP 113357 b"],
  "host": "gdr3:2835207319109249920",
  "elements": { "period_d": { "v": 4.2307966, "…": "Cont et al. 2026" }, "a_au": { "v": 0.052 },
    "e": { "v": 0, "hi": 0.0063, "src": "NEA pscomppars: upper limit e < 0.0063 (Cont et al. 2026); drawn circular", "tier": "illustrative" },
    "i_deg": { "v": 49.8, "lo": 44.1, "hi": 55.6 }, "omega_deg": { "v": 0.0, "src": "NEA pscomppars: Naef et al. 2004" },
    "t_peri_mjd": { "v": 52496.5 }, "t_conj_mjd": { "v": 56326.4323 }, "node_deg": null },
  "size": { "radius": { "v": 14.1, "unit": "Rearth", "src": "NEA pscomppars: archive-calculated from mass (Chen & Kipping 2017)", "tier": "inferred" } },
  "props": { "mass": { "v": 0.61, "lo": 0.56, "hi": 0.67, "unit": "Mjup", "src": "NEA pscomppars: Cont et al. 2026", "tier": "measured" },
             "disc_method": { "v": "Radial Velocity" }, "disc_year": { "v": 1995 } },
  "render": { "mag": 5.45309 } }
```

**Host star TRAPPIST-1:**
```json
{
  "id": "gdr3:2635476908753563008", "kind": "star", "name": "TRAPPIST-1", "designations": ["TIC 278892590", "Gaia DR3 2635476908753563008"],
  "same_as": [], "host": null, "parent": null,
  "position": { "model": "fixed", "ra": 346.6263919, "dec": -5.0434618, "epoch": null, "method": "parallax",
    "dist": { "v": 12.42988881, "lo": 12.4111822, "hi": 12.44859542, "unit": "pc", "src": "NEA pscomppars: Gaia DR2", "tier": "measured" } },
  "size": { "radius": { "v": 0.1192, "lo": 0.1179, "hi": 0.1205, "unit": "Rsun", "src": "NEA pscomppars: Agol et al. 2021", "tier": "catalogue" }, "angular": null },
  "props": {
    "teff":          { "v": 2566, "lo": 2540, "hi": 2592, "unit": "K", "src": "NEA pscomppars: Agol et al. 2021", "tier": "catalogue" },
    "mass":          { "v": 0.0898, "lo": 0.0875, "hi": 0.0921, "unit": "Msun", "src": "NEA pscomppars: Agol et al. 2021", "tier": "catalogue" },
    "spectral_type": { "v": "M8.0 V", "src": "NEA pscomppars: Piaulet-Ghorayeb et al. 2025", "tier": "catalogue" },
    "vmag":          { "v": 17.02, "unit": "mag", "src": "NEA pscomppars: TICv8", "tier": "measured" },
    "n_planets":     { "v": 7, "src": "NEA pscomppars", "tier": "catalogue" }
  },
  "provenance": { "source": "static:nea-exoplanets", "dataset": "nea-exoplanets", "catalogue": "NASA Exoplanet Archive pscomppars", "version": "snapshot 2026-11-18" },
  "evidence": "measured",
  "render": { "mag": 17.02 }
}
```
51 Peg's star record has `"same_as": ["hip:113357"]`, so it also resolves when the star payload holds only the
`hip:` context star.

### 16.14 Test plan

**Backend** (`uv run pytest`, offline):
- **`test_objects_schema.py`**
  - The new examples validate.
  - `host_radec` ranges.
  - `same_as` ids.
  - `t_conj_mjd`.
  - `neahost`.
  - `lens-model`.
  - Each new evidence rule (§16.5) rejects its counter-example. For example:
    - an orbit with node null but tier `catalogue`;
    - an orbit with an assumed `e` that is not illustrative;
    - `method: assumed` with a measured distance.
- **`test_objects_static.py`**
  - A hosted record is tiled by `host_radec`.
  - A cone at the host finds it; a cone 1° away does not.
  - `write_dataset` refuses a hosted record without `host_radec`, and an `orbit` record of a kind not in `HOSTED_KINDS`.
  - `verify_dataset` catches a hosted record in the wrong tile.
- **`test_build_nea.py`** (new; synthetic CSV rows, no network):
  - `Msini` → `msini` and no `mass`; `M-R relationship` → `mass` with tier `inferred`.
  - A `Calculated Value` radius → `inferred`.
  - A missing e → 0, illustrative.
  - A missing a → Kepler III, inferred.
  - The host ladder: dr3 > dr2 crossmatch > hip > positional > neahost; microlensing skips the positional step.
  - The DR2 neighbour rule (100 mas, ΔG).
  - `same_as`.
  - Exclusions are counted.
  - Reflink text is extracted and its entities decoded.
  - Building twice gives byte-identical output.
  - The committed dataset passes `--check`.
  - The §16.13 examples equal the built records.
- **`test_build_hr23.py`** (new; synthetic rows):
  - The parallax S/N rule (measured vs derived).
  - The angular extent.
  - The age conversion and its tier.
  - Common names.
  - Byte-identical rebuild and `--check`.
- **`test_objects_api.py`**
  - Both datasets merge through `SPHEREX_OBJECTS_DIR` (with small fixtures built by the scripts from synthetic rows).
  - Exoplanets and stars are cone-only by host position, and `in_cone` is true.
  - `truncated` per kind.

**Frontend** (`node --test`):
- **`scene3d-orbits.test.mjs`** (new)
  - Kepler solver residual < 1e-12 at e = 0, 0.5, 0.95.
  - Periodicity (t and t + P give the same position).
  - `r` between `a(1 − e)` and `a(1 + e)`.
  - At `t_conj`, the planet lies toward Earth: `dot(xyz, −û) ≈ r sin i`.
  - FNV-1a test vectors.
  - Assumed values are stable per id and differ across ids.
  - A transiting planet with unknown i gets 90°.
  - `assumed` flags.
  - `phaseSigmaDeg`.
  - `orbitPath` closes and contains the placement.
- **`scene3d-objects.test.mjs`**
  - The orbit branch of placement.
  - Star records go to `store.stars`.
  - `setHostResolver`: aliases through `same_as`, and re-placement after hosts arrive.
  - `childrenOf` ignores evidence and layers.
  - A non-Sun group needs ≥ 1 record, its label carries the noun, and its pick resolves to the host star.
  - `billboardItems`: glow vs outline mode by evidence, the fades, derived → hollow.
  - `countPhrase` and `capNotes`.
  - `planGo` for an exoplanet from the galaxy frame → `via-host` with the resolved key.
  - `fly-galaxy` for a cluster.
- **`scene3d-registry.test.mjs`**
  - The `exoplanets` and `clusters` layers in group `beyond`, and persistence.
  - Exoplanet card rows:
    - M sin i shown as minimum mass;
    - an inferred radius labelled with its relation;
    - an assumed e and i labelled and dropped in the Evidence view.
  - Cluster card rows and tiers.
  - `rendererOf` per record.

**By hand** (the real app, backend restarted after every backend change, in a browser), at three patches:
1. **TRAPPIST-1** (RA 346.626, Dec −5.043), and 55 Cnc (RA 133.149, Dec 28.330) for a bright hip/Gaia host.
2. **The Pleiades** (RA 56.75, Dec 24.12), and the Hyades for a cluster bigger than the cone.
3. **A patch near the ecliptic** (e.g. RA 150, Dec 12) for the small-body cap.

In each, check:
- markers and the group label;
- the host card's planet list;
- autopilot into the host's frame and on to a planet;
- the orbits;
- the billboards;
- the layer toggles and their persistence;
- the Evidence view (planets hidden but counted; outline rings; hollow derived markers);
- stars and solar objects unchanged, and the frame time in DevTools unchanged.

### 16.15 Work split

`scene3d.js` has one owner at a time. Slices C1 and C2 run one after the other.

| Slice | Model | Files (exclusive) | Depends on |
|---|---|---|---|
| A. Backend schema, tiles, NEA build | Sonnet | `objects.py`, `objects_static.py`, `backend/scripts/build_objects_nea.py`, `backend/data/sources/nea-exoplanets/**`, `frontend/data/objects/nea-exoplanets/**`, `backend/tests/test_objects_schema.py`, `test_objects_static.py`, `test_build_nea.py`, `test_objects_api.py`, `backend/tests/fixtures/objects/**` | this section |
| B. Frontend pure modules | Sonnet, in parallel with A | `scene3d-orbits.js` (new), `scene3d-objects.js`, `scene3d-registry.js`, their tests, `scene3d-orbits.test.mjs` (new) | this section |
| H. Cluster build | Sonnet, once CDS is reachable (in parallel with anything) | `backend/scripts/build_objects_hr23.py`, `backend/data/sources/hr23-clusters/**`, `frontend/data/objects/hr23-clusters/**`, `test_build_hr23.py` | A's `write_dataset` (cluster records are plain `fixed`, so only the merged schema is needed) |
| C1. Renderer: hosts and exoplanets | Sonnet, after A and B | `scene3d.js`, `scene3d-card.js`, `scene3d-main.js`, `scene3d.html`, `scene3d.css` | A, B |
| C2. Renderer: billboard, hollow marker, truncation UI | Sonnet, after C1 | `scene3d.js`, `scene3d-shaders.js`, `scene3d-main.js`, `scene3d.html`, `scene3d.css` | C1, H's data (or a fixture) |
| D. Docs, integration, review | me | this doc's status, `docs/technical-reference.md`, `frontend/dev/mock_server.py` additions | all |

Haiku runs both suites after each slice and the byte-identical `--check` rebuilds.

Commits:
1. This design.
2. Schema and hosted tiles.
3. NEA build and data.
4. Frontend pure modules.
5. Renderer: exoplanets and hosts.
6. Clusters build and data.
7. Billboard, hollow marker, truncation UI.
8. Docs.

### 16.16 Phase 2 checklist (nebulae and black holes)

Phase 2 is designed in §17; the boxes below are ticked when it lands.

- [ ] `build_objects_ongc.py` (OpenNGC pinned by git SHA: emission/reflection/planetary nebulae, SNRs) and `build_objects_sh2.py` (Sharpless, VizieR `VII/20`). Distances are mostly absent: `dist: null` direction-only records, or photometric/kinematic distances → `evidence: derived` (hollow marker, now implemented).
- [ ] Direction-only rendering: a sky marker at infinity in the galaxy frame (the store already computes `dir`), never placed in 3D, and its card says "distance unknown".
- [ ] Nebula appearance: a `billboard` variant from the angular size and PA (`size.angular`), illustrative look; outline only in the Evidence view (reuses §16.10).
- [ ] `bh-curated` dataset: Sgr A*, Gaia BH1/2/3, a handful of X-ray binaries, each citing its paper. BH1–3 are hosted by their companion's system (`host` = the companion's `gdr3:` id), and the companion is a `star` record if missing (reuses §16.7).
- [ ] The `lensing` style: illustrative disc. The Evidence view shows the marker only.
- [ ] Decide whether Sgr A* gets `gal:milky_way` as its parent, and the Milky Way record itself (Phase 3 overlap).
- [ ] Follow-ups carried forward: `EVIDENCE_HIDES_FEATURES`; the README `online` marker; the member-star highlight (§16.12); orbit animation over time.

### 16.17 Open questions

- **Q1. Cluster catalogue version.** Pin HR24 if it re-releases every HR23 cluster under the same names (adding masses
  and the bound/moving-group `kind`), else HR23? It cannot be checked until CDS is back. Meanwhile I can start every
  slice except H.
- **Q2. Size.** `nea-exoplanets` is estimated at ~10 MB on disk (~0.8 MB in git) for 6,470 planets and 4,862 hosts,
  right at your ~10 MB line. Keep all planets with full intervals, or trim (no intervals on a/e/i, short `src`) to
  ~8 MB?
- **Q3. Committing source snapshots.** OK to commit the gzipped NEA snapshot (~1.3 MB), the two small Gaia crossmatch
  CSVs, and the extracted HR columns (< 1 MB), so that rebuilds and `--check` work offline and byte-identically?
- **Q4. Clusters to include.** All of them (about 7,167, candidates drawn fainter and labelled), or only the paper's
  "reliable" subset (about 4,105 ⚠)?

### 16.18 Decisions at approval (2026-11-18)

These answer Q1–Q4 and take precedence over §16.1–§16.17.

**D1. Cluster version.**
- Pin **HR24** (`J/A+A/686/A42`) if its ReadMe confirms the same 7,167 clusters under the same names.
- If HR24 only adds columns and does not repeat astrometry and distances, pin **HR23 as well** and join the two by
  cluster name. The manifest then records both pins (VizieR ids and sha256s).
- Ids stay `hr23:<name>`.
- If HR24 is pinned, the card shows its bound-cluster / moving-group class.
- Slice H waits for CDS; everything else proceeds.

**D2. Size.**
- Keep every planet and every uncertainty interval. About 10 MB is fine for this dataset: git stores it compressed
  (~0.8 MB), clients fetch only their cone's tiles, and the deployment's Caddy compresses JSON.
- Lossless savings are welcome. **String table:**
  - The manifest gains `src_table: [string…]`, the distinct quantity `src` strings sorted.
  - In tile files, a Quantity's or position's `src` may be an integer index into it.
  - The loader (`objects_static._read_tile`) and `verify_dataset` expand indices before validation and caching, so
    `/api/objects` and every record in memory always carry string `src`.
  - `write_dataset(..., src_table=True)` builds the table, and the output stays byte-deterministic.
  - This is a **change to §6**, kept within tile format 1, because no reader outside this repo exists yet. A tile
    reader must expand integer `src` values from `manifest.src_table`. A reader that does not would fail validation
    on an integer `src`; it can never mistake it for a source.
  - Expected saving: ~2 MB on `nea-exoplanets`.

**D3. Source snapshots.**
- Committed under `backend/data/sources/<dataset>/` (outside `frontend/`, so never served), gzipped
  deterministically.
- Each directory has a `SOURCE.json` with, per file:
  - `file`, `sha256` (of the uncompressed bytes);
  - `retrieved` (UTC date), the exact `query_url` (or download URL), the row count;
  - `citation`, and the licence or acknowledgement text.
- Build scripts read the committed snapshot by default and download only with `--refresh`.

**D4. Clusters to include.**
- All ~7,167 are in the dataset.
- Candidate status is separate from `evidence`: `props.quality` is `{ v: "reliable" | "candidate", tier: "catalogue",
  src: "<the paper's criterion>" }`.
- By default only reliable clusters are shown.
- The `clusters` layer has a persisted sub-switch, **"Include candidates"**. This is a layer
  `clusterCandidates`:
  - group `beyond`, `on: false`, `parent: 'clusters'`;
  - the panel shows it indented and disabled while `clusters` is off;
  - it is saved in the same `blink.scene3d.layers` map.
- Kind specs' `visible(o, { evidence, layers })` now also receives the layer map (**change to §7.1**).
- Shown candidates are drawn at half glow and half marker alpha, and labelled "candidate" on the card.

### 16.19 Implementation notes (Phase 1)

These were settled while building Phase 1. Where they differ from the sections above, they take precedence.

**Archive limit flags.** A value the archive flags as a limit (`*lim` = 1 upper, −1 lower) is never shown as a
measurement.
- An eccentricity limit becomes `v: 0`, `illustrative` (drawn circular), with the bound in `hi`.
- An inclination or ω limit leaves the element `null`, so the client assumes it.
- A period, semi-major axis or epoch limit counts as missing.
- Card-only values (mass, M sin i, radius, star props) keep the bound as a string `v` such as `"< 0.12"`, so a client
  that does arithmetic skips them.
- Counts in the 2026-11-18 build:
  - eccentricity: 288 upper, 11 lower;
  - mass: 225 upper, 13 lower;
  - inclination: 6 upper, 37 lower;
  - planet radius: 5 lower.
- 64 negative lower bounds on positive-only quantities are clamped to 0.

**Dataset size (D2).**
- `nea-exoplanets` is **11.6 MB in 404 tiles** (largest `13-20`, the Kepler field, 2.7 MB), with every interval kept.
- Lossless savings in the tile format:
  - the `src_table`;
  - **`record_defaults`**: top-level keys identical in every record (the compact `provenance`) are stored once in the
    manifest and restored by the loader, like the string table. This is a further change to §6 within tile format 1.
- The source snapshot is 1.2 MB.

**Numbers** are written from the archive's decimal strings: at most 12 significant digits, Kepler-III derived values
at 10.

**Hosts.** Two pairs of host names resolve to one Gaia source (HD 41004 A/B, TOI-2267 A/B) and share one star record.
28 hosts have no distance; they are direction-only `star` records and are not added to the star field.

**Orbit orientation** (changes §16.6). The assumed node Ω, and the assumed inclination of non-transiting planets, are
hashed per **host** (`hashUnit(host, …)`), so a system's unknown orientation is shared and a coplanar system such as
TRAPPIST-1 is drawn as one plane instead of a starburst. ω and the phase stay per planet. It is still illustrative and
labelled so.

**Host star card** (changes §16.8). Per row, the strongest tier wins between the Gaia/Apsis value (or the page's own
photometric estimate, tier `inferred`) and the archive star record. On a tie, Gaia wins. Example: TRAPPIST-1 showed
"○ 2,500 K, 0.056 R☉" (estimated from photometry), whereas the archive gives 2,566 K and 0.1192 R☉ (catalogue, Agol et
al. 2021).

**SkyBoT failures** (a Phase 0 bug found in the hand check). SkyBoT answers a failed computation with HTTP 200 and
`flag: -1`. That was parsed as an empty sky and cached for 7 days, so a patch near the ecliptic showed "0 small bodies".
It now raises, which reports the kinds as `error` and caches nothing. The cache key moved to `skybot-3` so that entries
cached that way are no longer read.

**Cluster catalogue (D1 resolved).** HR24 (`J/A+A/686/A42`) is **pinned alone**.
- It holds the same 7,167 clusters as HR23, matched by catalogue `ID`, with identical values in every shared column
  (RA, Dec, parallax, distances, ages, radii, N, CST).
- It adds masses (`MassTot`, `MassJ`), Jacobi radii and a `Type` of `o` bound open cluster (5,647), `m` moving group
  (1,309), `g` globular (132), `d` too distant, d ≥ 15 kpc (62; HR24 Table 3), and `r` rejected (17).
- **68 names differ from HR23.** They are corrections, such as a Dec sign in a Teutsch name and `FoF_2309` →
  `LP_2309`. Ids use the HR24 names (`hr23:<Name>`).
- Facts were checked through the CfA VizieR mirror on 2026-11-18, while CDS was down. The pinned file's sha256 (`#`
  lines stripped) is in `SOURCE.json`.

**Cluster quality (D4).** The HR23 cut (CST ≥ 5 and median CMD class ≥ 0.5) gives the paper's 4,105. Five of them
are HR24-rejected and are not counted as reliable, which leaves **4,100 reliable** and 3,067 candidates.

**Cluster distances.** The tier is `measured` when `Plx/e_Plx ≥ 5` (`e_Plx` is the standard error of the mean, not
the member spread `s_Plx`). Otherwise it is `inferred`, which makes the record `derived` with a hollow marker: 97
clusters, mostly distant globulars.

**Cluster extent** (changes §16.9). `size.angular.major` is 2 × r50, so the cone test and `max_extent_deg` (22.7°)
follow the half-member radius that the billboard draws. The total radius reaches 73° for nearby moving groups and
would have put them in almost every patch.

**Cluster glow** (§16.10, tuned in the hand check). The glow's peak is a distance-independent surface brightness
∝ N / r50², so a diffuse moving group is nearly invisible next to a compact cluster. The glow also fades out as the
camera comes within a few r50, where the member stars show the cluster. The Evidence-view r50 ring has no close fade.

## 17. Phase 2: nebulae and black holes (design)

Status: **approved 2026-11-18, with the conditions recorded in §17.16** (they are already folded into the sections below); **implemented 2026-11-19** (§17.18).
Sections of §1–§16 that Phase 2 changes carry a "Phase 2 change" note pointing here. Where this section and an earlier one
disagree, this one wins.

Every catalogue fact below was checked against the live source on 2026-11-18:
- OpenNGC on GitHub;
- VizieR through the CfA mirror (`vizier.cfa.harvard.edu`), because CDS (`cdsarc`, `vizier.cds`) timed out again;
- the Gaia archive (ESA TAP);
- arXiv full texts for every black-hole number.

SIMBAD's main site was unreachable, but its Harvard (`simbad.cfa.harvard.edu`) and South African (`simbad.idia.ac.za`)
mirrors answered. All seven black-hole companions were cross-checked there by their Gaia DR3 ids (§17.8).

### 17.1 Decisions at a glance

| Question | Decision |
|---|---|
| Nebula sources | **OpenNGC** at release `v20260501` (commit `36cb178a0f69dba8bfc03a99c10512831edf1c6b`) and **Sharpless** (VizieR `VII/20`), merged at build time into **one dataset, `nebulae`**, built by one script, `build_objects_nebulae.py`. A merge needs both inputs, so two datasets would draw M42 twice (§17.3). |
| Nebula types | OpenNGC `PN`, `HII`, `EmN`, `RfN`, `Neb`, `SNR`, `Cl+N` and `DrkN`, without `Dup` or `NonEx`: **433 rows**. Plus every Sharpless region not merged into one of them. |
| Cross-catalogue merge | Explicit identifier first, then a committed override table, then a scored positional rule with caps that stop huge regions claiming unrelated objects. The OpenNGC id wins, and `Sh2-n` goes into `designations` (§17.3). |
| Distance catalogues (at most two) | **Adopted.** (1) **Chornay & Walton 2021** (`J/A+A/656/A110`): Gaia EDR3 parallaxes of PN central stars, giving `measured` distances, **59 PNe**. (2) **Russeil 2003** (`J/A+A/397/133`) *stellar* (spectrophotometric) distances of star-forming complexes, giving `derived` distances, at most 155 Sharpless regions. **Rejected:** Russeil's kinematic distances, the WISE HII catalogue and González-Santamaría 2021 (§17.4). |
| Direction-only records | Unchanged schema (`fixed`, `dist: null`), plus validator guards. They are drawn **at infinity in the galaxy frame**, faded with the camera's distance from the Sun exactly like the Milky Way glow. They are never placed in 3D. Picking and labels work; the card says "distance unknown". "Go there" becomes **"Turn to it"**, which rotates the camera without moving it (§17.5). |
| Nebula look | A `billboard` variant (`nebula`): an ellipse on screen from `size.angular`, projected so that from the Sun it is exactly the catalogue's major, minor and PA. It has a **procedural illustrative look per type**: emission, reflection, planetary, SNR shell and dark. The Evidence view shows the catalogue outline only, reusing §16.10 (§17.6). |
| Real images | **Follow-up, not Phase 2.** ESA/Hubble and ESA/Webb (CC BY 4.0) clearly allow shipping cropped images with credit, commercial use included. The work needed is per-image curation, astrometric registration from the images' AVM/WCS, and a provenance record per image. **A later version should prefer images with proper sky alignment (tiled sky surveys, e.g. HiPS) over press images, licence permitting** (§17.6.4). |
| Data licence | The OpenNGC-derived `nebulae` data files are **CC BY-SA 4.0**; the code stays MIT. A licence notice sits in both nebula dataset folders, the main `LICENSE` says which data files are CC BY-SA 4.0, and the credit is shown **in the app** (nebula cards and a credits line in the 3D view), not only in the manifest. The same applies to the Phase 3 galaxy files (§17.2). |
| Black holes | `bh-curated`: a hand-curated, committed JSON source in which every number carries its paper and table location. Records: Sgr A*, Gaia BH1, BH2 and BH3, Cyg X-1, V404 Cyg, A0620-00, MAXI J1820+070 and GRS 1915+105, plus `star` records for the seven companions (§17.8). |
| Hosted black holes | `black_hole` joins `HOSTED_KINDS`. Each BH with a Gaia companion is an `orbit` record hosted by the companion's `gdr3:` id. **Gaia BH1 and BH2 are `measured`**: their astrometric orbits give P, e, i, Ω, ω and T_p. **BH3 is `derived`**, because its relative semi-major axis is scaled from a₁. **The X-ray binaries are `illustrative`**: Ω is unknown, so they are hidden in the Evidence view but still counted on the host card, with no special case (a general rule for all hosted kinds is a follow-up, §17.15). |
| Companion distances | A new optional star-record field, **`prefer_record: {replace: ["dist", …], reason}`**, allowed **only on the seven curated companions, listed by id in the validator** (not a general override). When the star payload holds that star, its **distance** comes from the record (orbit-corrected, VLBI or the cited parallax), and since 2026-11-19 also the mass, radius and Teff its paper prints; its sky position and Gaia identity stay Gaia's. The single-star Gaia values are shown on the card as "not used", with the reason (§17.8). |
| `lensing` style | A new renderer: a shadow disc, a photon ring and a soft lensed halo (Phase 7: the halo is removed, real bending replaces it, §22.5), plus an accretion disc for accreting systems. Its size comes from the real shadow radius (2.6 r_s, with r_s from the mass) when that exceeds a few pixels; otherwise it is drawn enlarged and the card says by how much. It is illustrative, and the Evidence view shows the marker only (§17.9). |
| Sgr A*'s parent | `null` in Phase 2. `gal:milky_way` arrives with Phase 3 galaxies (§17.8). |
| Layers | `nebulae` ("Nebulae") and `blackHoles` ("Black holes") in group `beyond`, default on, persisted in the existing map. **No sub-switches.** Planetary nebulae are small and drawn as markers anyway, and dark nebulae are two objects. |
| Scope | Both kinds are cone-only (`galaxyScope: 'cone'`). Nebulae use centre plus angular extent through the server's `cone_contains`, so a cone inside Barnard's Loop (20°) shows it. |

### 17.2 Build scripts, pins and reproducibility

Both scripts follow `build_objects_hr23.py`:
- the committed snapshot is read by default;
- `--refresh` downloads, re-verifies against the pins and rewrites the snapshots;
- `--local DIR` builds from given files;
- `--check` does a byte-identical rebuild plus `verify_dataset`, and exits 1 on any difference;
- `SOURCE.json` (§16.18 D3) lists every input file;
- a build report goes into `manifest.build.report`;
- `write_dataset(..., src_table=True)` is used.

| | `build_objects_nebulae.py` → `frontend/data/objects/nebulae/` | `build_objects_bh.py` → `frontend/data/objects/bh-curated/` |
|---|---|---|
| Inputs | `openngc-36cb178a-NGC.csv.gz` and `openngc-36cb178a-addendum.csv.gz`: raw files from `raw.githubusercontent.com/mattiaverga/OpenNGC/<sha>/database_files/…`, sha256 of the uncompressed bytes pinned in the script. `sharpless-vii20.tsv.gz`: VizieR ASU-TSV, `-source=VII/20/catalog&-out.all`, 313 rows. `chornay2021-tablea1.tsv.gz`: `J/A+A/656/A110/tablea1`, 2,117 rows. `russeil2003-table1.tsv.gz` and `-table3.tsv.gz`: 1,449 and 481 rows. | `black_holes.json`: **hand-curated and committed**; every number has `{v, lo, hi, unit, src, where}`, and `where` is the table, row or section. `gaia-dr3-companions.csv`: a Gaia DR3 TAP snapshot of the 7 companions (`source_id, ra, dec, ref_epoch, parallax, parallax_error, pmra, pmdec, phot_g_mean_mag, bp_rp, ruwe`), ESA first, then ARI. |
| Snapshots | `backend/data/sources/nebulae/` | `backend/data/sources/bh-curated/` |
| VizieR rows | VizieR TSV header and comment lines (`#…`) are stripped before hashing and parsing, so the pin is the data, not the server's timestamp line (as in Phase 1). The parser skips the units and dashes lines explicitly. | — |
| `--refresh` | OpenNGC by the pinned SHA; VizieR from the CfA mirror, then CDS. The new sha256 is written to `SOURCE.json`, and a changed VizieR table fails loudly. | Only the Gaia snapshot. `black_holes.json` is edited by hand in a reviewed commit and never downloaded. |
| Report | rows read; rows kept per type; excluded `Dup`/`NonEx`; Dup designations folded in; merges by rule (identifier / override / positional), with the **full list of merged pairs**; Sharpless-only regions; distances by method; PN distance cut counts; Russeil links rejected by the 1° filter | records per kind and evidence, and every `src`/`where` pair |

**VizieR mirrors** for `--refresh`, in order: CfA (`vizier.cfa.harvard.edu`), IDIA South Africa (`vizier.idia.ac.za`), then
CDS (`vizier.cds.unistra.fr`). The mirror actually used goes into `SOURCE.json`.

**Licences** go in `SOURCE.json` and `manifest.provenance`:
- **OpenNGC is CC BY-SA 4.0** (`.reuse/dep5`; there is no LICENSE file). The derived `nebulae` data files therefore carry CC BY-SA 4.0 and the OpenNGC credit line: "Credits: Mattia Verga https://github.com/mattiaverga/OpenNGC". They also carry OpenNGC's acknowledgements of NED, HyperLEDA, SIMBAD, HEASARC and Corwin.
- **Where the licence is stated** (approval condition 1; the Phase 3 galaxy files do the same):
  - `LICENSE.md` in **both** `backend/data/sources/nebulae/` and `frontend/data/objects/nebulae/`: what is covered (every file in that folder), CC BY-SA 4.0 with its URL, the verbatim OpenNGC credit and acknowledgements, the Sharpless/VizieR, Chornay & Walton and Russeil citations, and a statement that the build code is MIT.
  - The repository `LICENSE` gains a paragraph after the MIT text: the code is MIT; the data files in those two folders are derived from OpenNGC and licensed CC BY-SA 4.0 (see each folder's `LICENSE.md`).
  - `manifest.provenance` gains **`credit`** (the verbatim line), **`licence_name`** (`"CC BY-SA 4.0"`) and keeps **`licence`** (the URL). `/api/objects` already returns each dataset's provenance in `sources`, so the frontend needs no new endpoint.
  - **In the app:** every nebula card has a `Data` row, "OpenNGC (Mattia Verga), CC BY-SA 4.0" (plus "Sharpless 1959 via VizieR" when merged or Sharpless-only). The 3D view gets a **credits line** listing `credit · licence_name` for every dataset that returned records in the current cone and has a `credit`. It is generic, so the galaxy files need no new code.
- VizieR tables carry the VizieR terms URL and the catalogue citation, as in Phase 1.
- `bh-curated` cites each paper per record. Its seven companion rows hold **Gaia DR3 values, which ESA distributes under CC BY-NC 3.0 IGO** ("Credit: ESA, Gaia DPAC", which **Phase 3 changes** to "Credit: ESA/Gaia/DPAC" everywhere, §18.12; commercial use needs ESA's authorisation), as the build found on ESA's licence pages on 2026-11-19. The design had assumed no licence condition applied. So the manifest has `credit: "Credit: ESA, Gaia DPAC"` and `licence_name: "CC BY-NC 3.0 IGO (Gaia DR3 values)"`, which puts the credit on the credits line, and both `bh-curated` folders carry a `LICENSE.md` saying which values that covers.
  - The licence applies to Gaia data everywhere in the app, including the live star layer and Phase 1's Gaia-derived files. Settling that repository-wide is a follow-up (§17.15).

### 17.3 Nebula records and the cross-catalogue merge

**OpenNGC parsing.**
- Use `csv.reader(delimiter=';')`: 276 lines contain quoted fields with `;` inside.
- RA and Dec are sexagesimal J2000, converted to degrees at 7 decimals. `MajAx` and `MinAx` are in arcmin. `PosAng` is "North Eastwards", in degrees; the guide states no unit, but every value is in 0–180.
- **`Dup` rows** (651) point to their master through the `NGC` column, else the `IC` column; for the 3 rows that fill both, NGC wins. When the master is a kept nebula, the Dup's name joins its `designations`, so NGC 2244 → NGC 2239.
- **`NonEx` rows** (10) are dropped.

**Sharpless parsing.**
- B1900 FK4 → ICRS with astropy: `SkyCoord(…, frame=FK4(equinox='B1900', obstime='B1900')).icrs`, a build-time use of an existing dependency. The recomputed (l, b) agrees with the table's to a median of 0.02°.
- `Diam` is the maximum angular diameter in arcmin. `Form`, `Struct` and `Bright` are 1–3 codes.

**Merge rule** (Sharpless region S onto an OpenNGC row N). The steps run in order, and each N is claimed at most once:
1. **Identifier.** N's `Identifiers` contains `SH 2-<n>`. Only C009 = Sh2-155 has one today.
2. **Overrides.** `backend/data/sources/nebulae/sh2_ongc_overrides.json`, committed: `[{sh2, ongc | null, reason}]`. `null` forbids any merge for that region. Seeded with:
   - `Sh2-11` → `NGC6357` ("War and Peace Nebula; OpenNGC MajAx 3.9′ is the cluster's");
   - `Sh2-276` → `null` ("Barnard's Loop; nothing in OpenNGC is the same object");
   - `Sh2-109` → `null` ("Cygnus region, 18°").

   The build report lists every pair, so reviewers extend the table, not the code.
3. **Positional.** Candidates are N of types HII, EmN, Neb, Cl+N, RfN, SNR or DrkN (never PN) with separation `s ≤ min(40′, max(10′, Diam/3, 0.6·MajAx_N))`.
   - Drop a candidate when `Diam ≥ 10·max(MajAx_N, 1′)` and `s > 10′`: a small object far from the centre of a much larger region is a member, not the region.
   - Score = `s / max(MajAx_N, 1′)`, lowest wins. This picks the nebula NGC 2237 over the cluster NGC 2239 for the Rosette, and NGC 6523 over IC 1271 for M8.
   - When one N is claimed by several regions, the best score keeps it and the others fall back to their next candidate. So IC 410 goes to Sh2-236 (1.7′), not Sh2-230 (46′).

**Expected outcomes**, which are test assertions on the committed snapshot:

| Region | Merges with |
|---|---|
| Sh2-281 | NGC1976 (M42) |
| Sh2-275 | NGC2237 |
| Sh2-117 | NGC7000 |
| Sh2-131 | IC1396 |
| Sh2-25 | NGC6523 |
| Sh2-155 | C009 |
| Sh2-220 | NGC1499 |
| Sh2-236 | IC0410 |
| Sh2-276, Sh2-109 | none |

The research run of the plain nearest-centre rule merged 47 pairs, with the Rosette, M8, Barnard's Loop and Sh2-109 wrong. **The final count comes from the build report.**

**Merged record.**
- The id is OpenNGC's (`ongc:NGC1976`); its position and its V/B magnitudes are used; `Sh2-281` is added to `designations`.
- **Size:** OpenNGC `MajAx`/`MinAx`/`PosAng` when `MajAx ≥ Diam/3`; otherwise the Sharpless diameter as a circle (`major = Diam`, `minor`/`pa` null).
  - The OpenNGC size of a `Cl+N` row is often the cluster's: IC 1396 is 14′ against Sharpless's 170′.
  - The src says which catalogue the size came from.
- **Sharpless-only regions** get `sh2:<n>` (e.g. `sh2:276`), name `Sh2-276` (or a curated common name), type "HII region", and size `major = Diam`.

**Names.**
- A small curated map in the script gives common names, src "curated common name": Orion Nebula, Ring Nebula, Crab Nebula, Lagoon Nebula, North America Nebula, Rosette Nebula, Barnard's Loop, Horsehead Nebula, Helix Nebula, Dumbbell Nebula, …
- Otherwise the first OpenNGC common name; else `M 57`; else `NGC 6720` / `IC 1396` / `Sh2-155`.
- `designations` holds every M/NGC/IC/Sh2/LBN/PN G identifier and the common names.

**Record fields** (`kind: "nebula"`, `host: null`, `parent: null`):

| Field | From | Tier / rule |
|---|---|---|
| `position` | `fixed`, OpenNGC RA/Dec (J2000) or the precessed Sharpless centre, `epoch: 2000.0` | `position.tier: catalogue`. With a distance, the `dist` tier governs (§17.4). |
| `size.angular.major/minor/pa` | §17.3 size rule (arcmin, deg) | `catalogue` |
| `size.radius` | only with a distance: `dist · tan(major/2)` in pc | `inferred` (src "from angular size and distance"). **Always null for direction-only records** (validator, §17.7). |
| `props.type` | readable type: "Planetary nebula", "HII region", "Emission nebula", "Reflection nebula", "Nebula", "Supernova remnant", "Cluster with nebula", "Dark nebula" | `catalogue` |
| `props.vmag`, `props.bmag` | OpenNGC V-Mag, B-Mag | `catalogue` |
| `props.sh2_form`, `sh2_struct`, `sh2_bright` | Sharpless codes as words ("elliptical", "filamentary", "bright") | `catalogue` |
| `props.central_star` | PN with a Chornay distance: "Gaia EDR3 <id>" | `catalogue` |
| `render.mag` | V, else B, else none; ordering only | |
| `evidence` | `measured` for direction-only records and PN parallax distances; `derived` for Russeil distances (§17.4) | |

**Change to §2.5:** nebula `props` keys are `type`, `vmag`, `bmag`, `sh2_form`, `sh2_struct`, `sh2_bright` and `central_star`. `surface_brightness` is dropped: OpenNGC fills `SurfBr` only for galaxies.

**Overlap with clusters.** `Cl+N` rows (M42, NGC 2239, IC 1396) can also be HR24 clusters. They stay two records of two kinds: a cluster glow from member stars, and a nebula glow from the gas. This is intentional, and the cards say which is which.

### 17.4 Nebula distances (two catalogues, evaluated)

**(1) Planetary nebulae: Chornay & Walton 2021**, A&A 656, A110, "One star, two star, red star, blue star: an updated planetary nebula central star distance catalogue from Gaia EDR3", VizieR `J/A+A/656/A110/tablea1`, 2,117 rows.
- **Match:** OpenNGC PN rows to `PNG` through the `PN G<id>` in `Identifiers`. 127 of 130 have one, and 115 of those are in the table.
- **Cuts:** `Rel ≥ 0.9` (central-star identification reliability), `plx/e_plx ≥ 5`, and `RUWE < 1.4` (a blank RUWE fails). **59 PNe pass**, including Ring, Helix, Dumbbell, Owl, Eskimo, Cat's Eye and Bow-Tie.
- **Distance:** `1000/plx` pc, with `lo = 1000/(plx+e_plx)` and `hi = 1000/(plx−e_plx)`, `method: parallax`, tier `measured`, giving `evidence: measured`.
- **No parallax zero-point correction is applied** (Gaia EDR3 has a global offset of about −0.02 mas). At S/N ≥ 5 and these parallaxes, this is under 3 %, and the src says "Gaia EDR3 parallax, no zero-point correction".
- **Not used:** the catalogue's `rcomb`. It folds in a statistical (Hα surface-brightness) distance prior, so it is not a parallax measurement.
- **Rejected alternative:** González-Santamaría et al. 2021 (`J/A+A/656/A51`). It is a similar Gaia EDR3 PN catalogue, but its served `tablea2` holds 405 distances against an abstract that says 1,725, and its distance method could not be checked while CDS was down.

**(2) HII regions: Russeil 2003**, A&A 397, 133, `J/A+A/397/133`, stellar distances only.
- **Linking.**
  - `table1.HaName` names Sharpless regions as `S<n>` (`M8=S25`, `S275`); 270 distinct numbers across 173 complexes.
  - `table1.Name` (`l±b`) is joined to `table3` (`GLON`/`GLAT`, zero-padded) numerically, to within 0.05°. 476 of 481 rows are reached.
  - **The `S` prefix is not always a Sharpless number:** 98 of 289 links point more than 1° from the Sharpless position.
  - Links are therefore kept only when the precessed Sharpless centre lies **within 1° of the complex's (l, b)**. That leaves 191 regions, 155 of them with a stellar distance.
  - **Checked on known regions** (approval condition 5; test assertions on the committed snapshot):
    - Orion (Sh2-281 → M42) links to complex `208.0-19.0` at 400 pc (350–500 pc asserted). Its complex centre is 1.10° from the Sharpless centre, just outside the filter, so the link is an explicit `russeil_complex` entry in the override table.
    - M8 (`S25` → NGC 6523) links to `6.0-1.2` at 1.6 kpc (1.0–1.8 kpc asserted).
    - The Rosette (Sh2-275 → NGC 2237) links to `206.3-2.1`, which Russeil labels "Rosette = W16 = NGC 2237", at 1.9 ± 0.25 kpc. The design's 1.3–1.8 kpc range was too narrow: the link is right and 1.9 kpc is Russeil's own value. Gaia-era studies put the Rosette nearer 1.5 kpc, which is one more reason for the Gaia-based follow-up below.

    A wrong link fails the build test, and the fix goes in the override table or the filter, not the test.
  - **The build report states how many links the 1° filter drops, and lists them.** The build measures the separation along a great circle (the research run used max(|Δl|, |Δb|)): **106 of 289 links are dropped**. That leaves 183 linked regions, 150 of them with a stellar distance; **148 records get one**, because the rest are excluded types.
- **Distance:** `DistSt ± e_DistSt` (kpc → pc), `method: photometric`, tier `inferred`, so `evidence: derived` and a hollow marker. The src names the complex, e.g. "Russeil 2003 table3: stellar distance of complex 208.0-19.0". `n_DistSt = ')'` ("photometric data only") is kept and noted in the src.
- **Kinematic distances (`Dist`) are rejected.**
  - Their error columns `err+D`/`err-D` carry inconsistent signs, and the ReadMe that would explain them is unreachable.
  - Kinematic distances fail near the Sun: Russeil's own Orion complex has kinematic 1.0 kpc against stellar 0.4 kpc (the VLBI value is 0.41 kpc).
  - **This answers the brief's "kinematic distances for HII regions": evaluated and rejected in favour of the same catalogue's stellar distances.**
- **WISE HII catalogue** (Anderson et al. 2014, `J/ApJS/212/1`) is rejected: it gives no distance for the Rosette, IC 1396 or M8.
- **Where it applies:** to Sharpless-only regions, and to merged records of types HII, EmN, Neb and Cl+N. **Never** to SNR, PN, RfN or DrkN, which may sit in front of or behind the complex (the Crab = Sh2-244 stays direction-only).
- **Precedence:** a PN parallax distance beats a Russeil distance; nothing else conflicts.

Built counts (2026-11-18): **697 nebulae.** Of these, 59 have measured PN parallax distances and 148 derived Russeil distances; the other 490 are direction-only. 433 are OpenNGC rows (49 of them merged with Sharpless: 1 by identifier, 2 by override, 46 by position) and 264 are Sharpless-only regions. The positional rule picked NGC 6526 for Sh2-25, so M8 = Sh2-25 = NGC 6523 is an override.

**Follow-up:** look for HII-region distance catalogues based on Gaia parallaxes of the ionising stars (for example
Méndez-Delgado et al. 2020 and later work), which would replace the photometric Russeil distances where they overlap
(§17.15). **Phase 4 change (§19.4):** done with Shen et al. 2025; Russeil's distances are kept as "not used" where
Shen's win.

### 17.5 Direction-only records end to end

**Schema.** No change: `position.model: fixed` and `dist: null`, with `position.tier` governing evidence (already in the validator). A direction is measured, so a direction-only nebula is `measured`: what is drawn is only its direction. New validator guards (§17.7):
- `host` must be null;
- `method` must be null;
- `size.radius` must be null unless its tier is `measured` or `catalogue` (an independent measurement, such as a star's radius), because a physical size derived without a distance would be made up.

**Store** (`scene3d-objects.js`). `rec.dir` is already computed. New behaviour:
- `visibleObjects` (galaxy frame) accepts an entry with `dir` and no `galPc`, and marks it `atInfinity: true`.
- System frames never draw them, because their kinds have no `system` renderer.
- **`framePos(entry, cam)`** for `atInfinity` returns `dir × INF_PC × unitsPerPc(cam)`.
  - `INF_PC = 1e7` pc: far outside anything placed (≤ 1e4 pc), inside the galaxy far plane (1e9).
  - It is the same for every camera position, so the object stays fixed on the sky as you fly.
- **`skyFade(cam) = 1 / (1 + (dSun_pc / SKY_FADE_PC)²)`**, with `SKY_FADE_PC = 800`.
  - This is the Milky Way glow's rule. `MW_FADE_PC` moves to `scene3d-objects.js` as the one shared constant, and `scene3d.js` imports it.
  - Direction-only objects are "the sky as seen from the Sun", like the glow, so they fade out together when you fly far away.
  - Their billboard alpha, marker alpha and labels are multiplied by it. Below `skyFade < 0.25` they are not labelled or picked.
- **`planGo`** returns `{ type: 'look', dir }` for an `atInfinity` target.
- **`fromYou`** is `null` for them. This fixes the crash at `scene3d.js:1405`: `_fromYou(null)`.
- Group markers ignore them (no host).

**Renderer** (`scene3d.js`).
- Markers and billboards use `framePos`, so no new draw path is needed.
- **"Turn to it":** a new autopilot mode, `ap.type = 'look'`. It slerps the camera orientation to face `dir` over 0.8 s (instant with reduced motion) and leaves the position and speed unchanged. The card button and G both use it.
- The crosshair shows no distance for an `atInfinity` target.

**Card.**
- Rows:
  - `Distance`: "unknown · drawn on the sky as seen from the Sun", tier `catalogue`, src "no distance in the adopted catalogues".
  - The angular-size row.
- No "From you" row.
- Note: "No distance is known, so it is drawn at infinity in its catalogue direction. It fades when you fly far from the Sun."

**Evidence view.** Direction-only records are `measured`, so they stay: the catalogue outline at infinity, with a solid marker.

### 17.6 The nebula billboard variant

#### 17.6.1 Data: `billboardItems` (`scene3d-objects.js`)

- **Generalisation.** The registry spec gains **`billboard: 'cluster' | 'nebula'`**. Clusters keep today's code path unchanged: `r50`, the Plummer profile, and the fades of §16.10 and §16.19. Nebula items come from `nebulaItem(e, cam, ctx)`.
- **Inputs.** `project` is required for nebulae. The renderer always passes it today.

**Shape, a "projected ellipsoid" (pure, tested).** At the nebula's centre, build the sky-plane unit vectors at its direction `û`:
- north `N̂ = (−sinδ cosα, −sinδ sinα, cosδ)` and east `Ê = (−sinα, cosα, 0)`, the same basis as §16.6;
- the major-axis direction `M̂ = cos(PA) N̂ + sin(PA) Ê` and the minor-axis direction `m̂ = −sin(PA) N̂ + cos(PA) Ê`.

The semi-axes are vectors in frame units:
- **Placed:** `A = M̂ · D·tan(major/2)`, `B = m̂ · D·tan(minor/2)`, and the depth axis `C = û · |B|`. **The depth is illustrative: assumed equal to the minor semi-axis.**
- **At infinity:** the same with `D = INF_PC`, and `C = 0`.
- Each is projected through the end points, `a = (P(c+A) − P(c−A))/2` and likewise `b` and `c`, giving the screen covariance `Σ = aaᵀ + bbᵀ + ccᵀ`.
- Its eigen-decomposition gives the on-screen ellipse: semi-axes in px and an angle.
- Seen from the Sun, `C` points at the camera and projects to ~0, so **the ellipse is exactly the catalogue's major, minor and PA**. From elsewhere it is a plausible ellipsoid silhouette; this is the 2-D covariance of Gaussian splatting.
- If an end point does not project (it is behind the camera), the item is `inside: true`. Its glow fades out, and the outline is not drawn.

**Unknown parts.**
- `minor` null → `minor = major`: a circle, which is how the Evidence outline draws it.
- `pa` null → the glow uses `PA = 180°·hashUnit(id, 'pa')` (the FNV-1a of §16.6), and the Evidence outline is a **dashed circle of radius major/2**, because the orientation is unknown.
- `major` null → a marker only.

**Brightness, all illustrative.**
- With a magnitude: `SB = mag + 2.5·log10(π·a′·b′)` (mag/arcmin², with a′ and b′ the semi-axes in arcmin), and `alpha = clamp(0.5·10^(−0.4(SB − 20)), 0.06, 0.5)`.
- With no magnitude: Sharpless `Bright` 1/2/3 → 0.08/0.14/0.22, else 0.10.
- Multiplied by `skyFade` for direction-only records.
- For placed records, multiplied by `fade = smoothstep(1, 3, dist / semi-major)`, so you see the stars, not a fog, once inside. `nearFade` is as for clusters.

**Other item fields.**
- `look` comes from the type:
  - `emission`: HII, EmN, Neb, Cl+N and Sharpless-only regions;
  - `reflection`: RfN;
  - `planetary`: PN;
  - `snr`: SNR;
  - `dark`: DrkN.
- `seed = hashUnit(id, 'look')`.
- `mode`: `glow` or `outline`.
- `markerOnly`: the major semi-axis is under 3 px. Most PNe are arcsec-sized, so they are markers until you get close.
- `hollow`, `dashed`, `atInfinity`.

#### 17.6.2 GL (`scene3d.js`, `scene3d-shaders.js`)

- **Program.** One new program, `nebula`. Each item is a screen-aligned quad covering 1.3× its ellipse, built on the CPU each frame from the item's screen centre and axes (tens per cone).
- **Fragment.** It computes the elliptical radius `ρ` from the quad's local coordinates.
- **Looks** (illustrative), with `fbm` = 3 octaves of value noise seeded by `seed`:

  | Look | Profile | Colour |
  |---|---|---|
  | `emission` | `smoothstep(1, 0.55, ρ)` × (0.55 + 0.45·fbm) | Hα rose |
  | `reflection` | the same, softer | blue |
  | `planetary` | annulus peaking at `ρ ≈ 0.7`, faint centre | teal core to red rim |
  | `snr` | thin shell at `ρ ≈ 0.9`, strongly noise-modulated (filaments) | orange, teal |
  | `dark` | the emission profile | none: drawn with **`blendFunc(ZERO, ONE_MINUS_SRC_ALPHA)` right after the Milky Way glow and before every glow and star**, so it darkens only the glow behind it |

- **Order and blending.** Emission, reflection, planetary and SNR are additive, with no depth write, drawn after the dark pass and the cluster glows and before the stars.
- **Evidence view** (`mode: outline`): a 1.5 px ellipse outline at `ρ = 1`, using the §16.10 ring code with an elliptical `ρ`. It is dashed for derived records and when the PA is unknown, plus the centre marker.
- **Outline mode is pure data.** No noise or colour other than the kind's marker colour.

#### 17.6.3 Registry spec `nebula`

| Field | Value |
|---|---|
| `layer`, `noun` | `nebulae`, `['nebula', 'nebulae']` |
| `frames` | `{ galaxy: 'billboard' }`, `billboard: 'nebula'` |
| `galaxyScope` | `'cone'` |
| `pick` | `{ priority: 26, marker: 17 }`, centre only (`PICK_PX`), like clusters |
| `label` | `key: (o) => (curated or common name ? 0 : 1000) − majorArcmin`, max 12 |
| `go` | `'fly-galaxy'`, `arrivePc = 3 ×` physical semi-major (placed); `'look'` for direction-only (§17.5) |
| `color` | per look (marker colour) |
| `card` | type; distance (method, range), or "unknown · drawn on the sky as seen from the Sun"; angular size "90′ × 60′, PA 30°" (or "PA unknown"); physical size (inferred, placed only); V/B magnitude; Sharpless morphology; central star (PNe); "From you" (placed only); "Look: illustrative, generated from its type and size" (`illustrative`, dropped in the Evidence view). Notes: derived distance ("Distance from the stars of its star-forming complex (Russeil 2003)…"), direction-only, PA unknown. |

#### 17.6.4 Real image billboards: follow-up

**Preference for later work (approval condition 4):** images with proper sky alignment, i.e. tiled sky surveys (HiPS)
with a licence that allows redistribution, come before press images, which need hand registration.

Research findings (licence pages read 2026-11-18):
- **ESA/Hubble and ESA/Webb** are CC BY 4.0: reproduction without fee, cropping is "not a significant change", commercial use allowed, unaltered credit ("ESA/Hubble") required, no logos.
- **SDSS** is CC BY 4.0, "any purpose".
- **NASA** material is not copyrighted in the US, except third-party items.
- **DSS / DSS2** is CC BY-NC-SA 4.0 (MAST): **excluded**, as NC blocks any later commercial use. This also rules out DSS-based HiPS cut-outs via hips2fits.
- **Mellinger** is all rights reserved; **Pan-STARRS** terms are unclear.

So a source exists, and Phase 2 still ships procedural looks. Real images need:
- per-object curation;
- registration on the sky from each image's AVM/WCS metadata (Hubble press images are arcminutes across and rotated);
- a per-image provenance record: source URL, archive, licence and URL, retrieval date, verbatim credit, modifications, a no-logo check, third-party items.

That is a feature of its own, recorded in §17.15.

**Phase 7 change (§22.7.2–§22.7.3):** DSS is no longer excluded. One rule now covers every non-commercial term: an NC
source (Gaia DR3, EDD, DSS) is accepted while Space Maps is non-commercial education, if it is credited and labelled
wherever it is shown, recorded in `LICENSE.md`, and listed under LICENSE's "Before any commercial use". For DSS this
includes the CC BY-NC-SA 4.0 share-alike duty for renders we share, and the ODbL notice for the CDS HiPS. Phase 7
uses the DSS2 colour HiPS (pending Q3); press images stay a possible later item.

### 17.7 Schema and validator changes (changes §2, §3, §6)

All additive; the schema stays at version 1.

1. **`HOSTED_KINDS = ("exoplanet", "black_hole")`**. A `black_hole` tile record is either `fixed` with `host: null` (Sgr A*, GRS 1915+105) or a hosted `orbit` with `host_radec` (§16.3 rules).
2. **Direction-only guards** (`fixed`, `dist: null`): `host` must be null, `method` must be null, and `size.radius` must be null **unless its tier is `measured` or `catalogue`**. A radius at those tiers is an independent measurement of the object's own size; an inferred or illustrative one could only be made up without a distance. The design first said `size.radius` must always be null, but 19 of the 28 direction-only NEA host stars carry a catalogue stellar radius, so the rule was narrowed at implementation. `--check` on every existing dataset proves the narrowed rule holds.
3. **Orbit tier floor:** an `orbit` position's `tier` may not be stronger than its weakest element tier (measured = catalogue > inferred > illustrative). BH3's inferred `a_au` therefore makes it `derived`. NEA orbits are all `illustrative` already.
4. **`render.style`**, when present, must be in `RENDER_STYLES = ("lensing",)`, and `lensing` only on `black_hole`. It stays a hint, never data.
5. **`prefer_record`** (star records, optional): exactly `{"replace": [<field>, ...], "reason": <non-empty string>}`. Allowed only
   - on `kind: star`;
   - on an id in **`PREFER_RECORD_IDS`**, a tuple in `objects.py` listing the seven companions of §17.8 explicitly. Any other id is rejected, so this cannot grow into a general override mechanism without a reviewed code change;
   - with a `dist` of tier `measured` or `catalogue`.

   `replace` lists exactly the fields replaced, from **`PREFER_RECORD_FIELDS = ("dist", "mass", "radius", "teff")`**, distinct and in that order, always including `"dist"`. Each named stellar parameter must be in the record (`props.mass`, `size.radius`, `props.teff`) with a `src`. Nothing else (sky position, epoch, Gaia identity, photometry) may be named. **Changed 2026-11-19:** `replace` was the string `"dist"`; it became a field list so the companions also take their papers' stellar parameters instead of Gaia's single-star ones (§17.18).
6. **Props tiers.** No new rule. Each build test asserts its own: a nebula's `size.radius` is `inferred`, and a black hole's event-horizon `size.radius` is `inferred`, never `measured`.

### 17.8 Black holes: `bh-curated`

**Curated source** `backend/data/sources/bh-curated/black_holes.json`. I write it from the research notes. The build script refuses any number without `src` (author, year, journal, arXiv id) and `where`, and copies `src + where` into each Quantity's `src` ("El-Badry et al. 2023, MNRAS 518, 1057 (arXiv:2209.06833), Table 1").

| Record | Position | Distance (method → evidence) | Mass | Placement |
|---|---|---|---|---|
| `bh:Sgr A*` | VLBI J2000 17 45 40.0409 −29 00 28.118 (Reid & Brunthaler 2004/2020) | GRAVITY 2022 (A&A 657, L12): R₀ = 8277 ± 9 pc (stat; "≈30 pc" sys in src), `orbit-fit` → measured | 4.297 ± 0.012 × 10⁶ M☉ (same) | `fixed`, `host: null`, `parent: null` |
| `bh:Gaia BH1` | host Gaia DR3 4373465352415301632 | companion: paper parallax 2.09 ± 0.02 mas → 478.5 (473.9–483.1) pc, `parallax` | 9.62 ± 0.18 (Table 1, joint fit) | hosted `orbit`, **measured** |
| `bh:Gaia BH2` | host Gaia DR3 5870569352746779008 | 0.859 ± 0.018 mas → 1164 pc | 8.94 ± 0.34 (Table 2) | hosted `orbit`, **measured** |
| `bh:Gaia BH3` | host Gaia DR3 4318465066420528000 | 590.6 ± 5.8 pc (Panuzzo et al. 2024, text) | 32.70 ± 0.82 | hosted `orbit`, **derived** (a scaled from a₁; preliminary NSS solution, noted) |
| `bh:Cyg X-1` | host Gaia DR3 2059383668236814720 | VLBA 2.22 (+0.18/−0.17) kpc (Miller-Jones et al. 2021) | 21.2 ± 2.2 | hosted `orbit`, **illustrative** (Ω only a jet-alignment prior; phase epoch not printed) |
| `bh:V404 Cyg` | host Gaia DR3 2056188624872569088 | VLBA 2.39 ± 0.14 kpc (Miller-Jones et al. 2009) | 9.0 (+0.2/−0.6) (Khargharia et al. 2010) | hosted `orbit`, illustrative |
| `bh:A0620-00` | host Gaia DR3 3118721026600835328 (Gandhi et al. 2019's DR2 source, same id in DR3, 0.13 mas) | Gaia DR3 parallax 0.697 ± 0.117 mas (S/N 6) → `parallax`, measured. **Not** Cantrell's 1.06 kpc, which is modelled. | 6.61 ± 0.25 (Cantrell et al. 2010) | hosted `orbit`, illustrative |
| `bh:MAXI J1820+070` | host Gaia DR3 4477902563164690816 | VLBA 2.96 ± 0.33 kpc (Atri et al. 2020) | 8.48 (+0.79/−0.72) (Torres et al. 2020, jet inclination) | hosted `orbit`, illustrative |
| `bh:GRS 1915+105` | VLBA J2000 19 15 11.5473 +10 56 44.704 (Reid et al. 2014) | 8.6 (+2.0/−1.6) kpc, `parallax` → measured | 12.4 (+2.0/−1.8) (same) | `fixed`, `host: null`: no Gaia counterpart within 2″ |

**Orbit elements of hosted black holes.**
- **Gaia BH1–3: the black hole relative to its companion.**
  - The papers give the luminous star's orbit in the Gaia/Halbwachs Thiele–Innes convention. BH2 prints it: `A = a₀(cosω cosΩ − sinω sinΩ cos i)` and so on, with north offset `AX + FY`, east offset `BX + GY`, and z positive away from the observer (RV positive receding).
  - That is exactly the §16.6 sky-plane formula with `u = ω + ν` for the star relative to the barycentre. The black hole relative to the star is the negative of the star relative to the black hole.
  - In the §16.6 evaluator (Z toward the observer) that is the same orbit with **`node_deg = Ω + 180°`**, the same `omega_deg` and `i_deg`, and the relative semi-major axis. The evaluator's Z sign absorbs the line-of-sight flip.
  - **This derivation is written into the record's `src`**, and a test checks it numerically against the Thiele–Innes formulas.
- **Elements:**

  | | P (d) | e | i (°) | Ω (°) | ω (°) | T_p | a_rel (AU) |
  |---|---|---|---|---|---|---|---|
  | BH1 | 185.59 ± 0.05 | 0.451 ± 0.005 | 126.6 ± 0.4 | 97.8 ± 1.0 | 12.8 ± 1.1 | −1.1 ± 0.7, JD−2457389 → MJD 57387.4 | 1.40 ± 0.01 |
  | BH2 | 1276.7 ± 0.6 | 0.5176 ± 0.0009 | 34.87 ± 0.34 | 266.9 ± 0.5 | 130.9 ± 0.4 | 49.3 ± 1.4, JD−2457389 | 4.96 ± 0.08 |
  | BH3 | 4253.1 ± 98.5 | 0.7291 ± 0.0048 | 110.580 ± 0.095 | 136.236 ± 0.128 | 77.34 ± 0.76 | JD 2458177.39 ± 0.88 (TCB) | a₁ = 16.17 ± 0.27 → `a₁(M_BH + M★)/M_BH`, `inferred` |

  - BH1 and BH2 come from the joint (astrometry + RV) fit in Table 1 / Table 2.
  - BH3 comes from Table 2, "Combined solution".
  - Gaia times are TCB; the difference from TDB (about 20 s) is irrelevant here.
- **X-ray binaries.**
  - `period_d` is measured: Cyg X-1 5.599829 ± 0.000016 (Brocksopp et al. 1999); V404 Cyg 6.471170 ± 0.000002 (Casares et al. 2019, Table 3); A0620-00 0.3230160 (held fixed by Cantrell et al. 2010, from Johannsen et al. 2009; no error, tier `catalogue`); MAXI J1820+070 0.68549 ± 0.00001 (Torres et al. 2019).
  - `i_deg`: Cyg X-1 27.51 (Miller-Jones et al. 2021, Table 1); V404 Cyg 67 (+3/−1); A0620-00 50.98 ± 0.87; MAXI J1820+070 63 ± 3 (jet; Atri et al. 2020).
  - `e`: Cyg X-1 0.0189 (68 %: 0.0163–0.0217; Miller-Jones et al. 2021, Table 1, the same fit as its i); A0620-00 0, illustrative ("assumed circular", Cantrell et al. 2010); V404 Cyg and MAXI J1820+070 0, illustrative (none published). An assumed value carries `tier: illustrative` and an `assumed` reason in the curated file, never a paper citation it does not have.
  - `a_au`: Kepler III from P and the summed masses, `inferred`. Companion masses: Cyg X-1 40.6 (+7.7/−7.1); A0620-00 0.40 ± 0.045; MAXI J1820+070 0.61 (+0.13/−0.12); V404 Cyg `q·M_BH` with q = 0.06, `inferred`.
  - `node_deg`: null. `phase_known: false`. Position tier `illustrative`.

**Companion `star` records** (seven; `kind: star`):
- Id `gdr3:<id>`.
- **SIMBAD cross-check** (Harvard mirror, 2026-11-18): each Gaia DR3 id resolves to the expected object.

  | Black hole | Companion Gaia DR3 | SIMBAD main id (type) | Name used |
  |---|---|---|---|
  | Gaia BH1 | 4373465352415301632 | GALEX J172841.0-003451 (SB*) | "Gaia BH1 companion" |
  | Gaia BH2 | 5870569352746779008 | UCAC4 154-126202 (SB*) | "Gaia BH2 companion" |
  | Gaia BH3 | 4318465066420528000 | LS II +14 13 (SB?) | "LS II +14 13" |
  | Cyg X-1 | 2059383668236814720 | HD 226868 (HXB) | "HD 226868" |
  | V404 Cyg | 2056188624872569088 | V* V404 Cyg (HXB) | "V404 Cyg" |
  | A0620-00 | 3118721026600835328 | 1A 0620-00 = V* V616 Mon (HXB) | "V616 Mon" |
  | MAXI J1820+070 | 4477902563164690816 | MAXI J1820+070 (LXB) | "MAXI J1820+070 companion" |

  The name's src is "SIMBAD (simbad.cfa.harvard.edu mirror), 2026-11-18". GRS 1915+105 has no Gaia DR3 entry in SIMBAD either.
- Position from the committed Gaia DR3 snapshot, epoch 2016.
- `dist` as in the table above, `method: parallax`. **The distance of a system is stored once, on the companion.** The hosted black hole has no distance of its own and is placed from its host, so the two cannot differ (approval condition 3).
- **`prefer_record: {"replace": ["dist", …], "reason": …}`**, with a reason per star, e.g. "The single-star Gaia solution ignores the 1,277-day orbit (RUWE 8.0), which biases its parallax; El-Badry et al. 2023 fit the parallax and the orbit together". For A0620-00 the curated value is the inverse of the same Gaia DR3 parallax, as cited; the reason says that the star layer's Bailer-Jones distance adds a Galactic prior.
- **`props.gaia_parallax`**: the single-star Gaia DR3 parallax from the snapshot, `{v, lo, hi, unit: "mas", src: "Gaia DR3 single-star solution (RUWE r)", tier: "measured"}`. The card shows it, with its inverse in pc, as "not used".
- `props`: `teff`, `radius`, `mass` and `spectral_type`/description as printed (e.g. BH1 5850 ± 50 K, 0.99 ± 0.05 R☉, 0.93 ± 0.05 M☉), and `gmag` from Gaia.
- **`replace` lists `dist` plus each of `mass`, `radius`, `teff` the paper prints** (the curated file carries exactly those): Gaia BH1, BH2 and LS II +14 13 replace all four; HD 226868, V616 Mon and the MAXI J1820+070 companion `dist` and `mass`; V404 Cyg `dist` only. `build_objects_bh.py` derives the list from the curated file, and a test checks it against the file.
- `render.mag` = G.

**How `prefer_record` is applied (frontend).** A pure function, `preferredStarDistance(rec)`, returns
`{ pc, lo, hi, src, tier, notUsed: { plxMas, pc, reason } }` or null.
- When the star payload holds the star (`gdr3:<id>` is loaded), `_rebuildStars` keeps the Gaia row's sky position and apparent G and replaces only its distance (and the absolute magnitude derived from it) with the record's. The meta keeps the Gaia (Bailer-Jones) distance as `gaiaPc` for the card.
- When the payload lacks the star (outside the star cone, or below the payload's parallax S/N cut, as for V404 Cyg and MAXI J1820+070), the record is appended as today, at the same position and distance.
- **The star card** shows `Distance` = the curated value with its paper (its own tier), and a row **"Gaia single-star distance · not used"**: the parallax and its inverse (and the Bailer-Jones value when the payload has one), followed by the reason.
- **Stellar parameters** (`mergeStarSystem`): each parameter in `replace` is the record's value whatever the tiers (the general rule keeps Gaia's on a tie), and Gaia's GSP-Phot/FLAME value is listed under it as **"Gaia single-star \<temperature | radius | mass\> · not used"**, with a note saying why. A Gaia value the paper does not replace (luminosity, age, spectral type, or Teff and radius for the X-ray binaries) stays, with the note "\<Params\>: Gaia single-star model; may be biased for this binary." The renderer draws the star (size, colour, surface) from the same star model as the card, so the picture and the card agree.
- Hosted black holes resolve through the same key, so the black hole sits at its companion's curated distance in both cases.

**Black hole `props`:**
- `mass` (Msun, with interval);
- `type` ("supermassive" | "stellar-mass");
- `state` ("dormant: no accretion detected" for Gaia BH1–3; "X-ray binary (accreting)"; "low-luminosity accretion" for Sgr A*);
- `companion_mass`;
- `companion` (text).

**`size.radius`:** the Schwarzschild radius `r_s = 2GM/c² = 2.953250 km · M/M☉`, `inferred`, src "Schwarzschild radius from the mass (non-rotating)". Sgr A*: 1.269 × 10⁷ km. BH1: 28.4 km.

**Sgr A\*'s parent and the Milky Way record.** (**Phase 3 change, §18.7:** the parent is `gal:milky_way`; eight supermassive black holes join, §18.8.) Sgr A*'s `parent` is `null` in Phase 2. Phase 3 adds `gal:milky_way` (the cosmos frame needs it as the collapsed-galaxy billboard, §8) and sets Sgr A*'s parent to it in `bh-curated`. That is a one-line data change.

### 17.9 The `lensing` renderer

**Frames.**
- Sgr A* and GRS 1915+105: `{ galaxy: 'lensing' }`.
- Hosted black holes: `{ system: 'lensing', galaxy: 'marker' }`. In the galaxy frame they group with their host like exoplanets: "Gaia BH1 companion · 1 black hole".

**Data** (`lensingItems(visible, cam, { evidence, pxPerRad, project })`, pure):
- `rShadow = 2.598 · r_s`, the photon-capture radius √27·GM/c², from `size.radius`.
- `truePx = atan(rShadow / dist) · pxPerRad` and `px = max(truePx, LENS_MIN_PX = 9)`.
- `enlarged = truePx < LENS_MIN_PX`, with `factor = LENS_MIN_PX / truePx` for the card.
- `disc = state is accreting`, and `incl` from `i_deg` when known, else 60° (illustrative).

**GL.** A screen-space quad of radius `4·px`, drawn after the stars with normal "over" blending:
- a black disc at `ρ < 1`, which hides the stars behind it;
- a thin photon ring at `ρ ≈ 1`;
- a soft halo out to `ρ ≈ 2.5` (**Phase 7 change:** removed; real bending replaces it, and it returns only in the weak-GPU fallback, §22.5–§22.6);
- for `disc`, an inclined annulus from `ρ = 1.5` to `4`, brighter on one side (illustrative Doppler beaming).

True gravitational lensing of the background (sampling the framebuffer) is a follow-up. **Phase 7:** done per layer, without sampling the framebuffer (§22.4–§22.6, §22.17).

**Phase 3 change (§18.8.3):** reused at Mpc for supermassive black holes, always enlarged there; the radius goes through `unitsPerPc(cam)`.

**Size honesty.**
- Inside Gaia BH1's system frame (AU units, camera range down to 1e-6 AU = 150 km), its 28 km horizon reaches true size at about 1,000 km.
- Everywhere else the look is enlarged, and the card says so: "Drawn enlarged ×3e9: its shadow would be 3e-9 px from here."
- All rows about the look are `illustrative`.

**Evidence view.** The marker only (solid for measured, hollow for derived). No disc, ring or halo.

**Card.** Type, state, mass, distance (method), event horizon (r_s, inferred), orbit (period, e, i, from its companion now), companion, the look row and "From you". Notes: enlargement, "the disc and ring are illustrative", and the orbit's evidence.

**Host card.** The child list is generalised from "Exoplanets · N" to per-kind headings from the registry nouns ("Black holes · 1"). `hostCountText` already uses nouns.

### 17.10 Evidence and tiers of every new field

| Field | Tier | Record evidence |
|---|---|---|
| nebula position (direction) | `catalogue` | `measured` (direction-only) |
| PN distance (Chornay & Walton 2021 parallax, S/N ≥ 5) | `measured` | `measured` |
| HII-complex stellar distance (Russeil 2003) | `inferred` | `derived` (hollow marker, dashed outline) |
| `size.angular` (OpenNGC / Sharpless) | `catalogue` | — |
| nebula `size.radius` (angular × distance) | `inferred` | — |
| nebula look (colour, noise, depth axis, assumed PA) | illustrative, by renderer; card row `illustrative` | hidden in the Evidence view |
| Sgr A* position, R₀, mass | `measured` | `measured` |
| Gaia BH1–2 orbit elements | `measured` (joint fit) | `measured` |
| Gaia BH3 `a_au` | `inferred` | `derived` |
| XRB period / i / e | `measured` / `measured` / `measured` or `illustrative` (assumed 0) | `illustrative` (Ω unknown) |
| XRB `a_au` (Kepler III) | `inferred` | — |
| companion distances | `measured` (parallax) | star records `measured` |
| event horizon `size.radius` | `inferred` | — |
| lensing look | illustrative; Evidence view marker only | — |

### 17.11 Layers and HUD

```js
registerLayer({ id: 'nebulae', label: 'Nebulae', group: 'beyond' });
registerLayer({ id: 'blackHoles', label: 'Black holes', group: 'beyond' });
```

- Persisted in `blink.scene3d.layers` like the rest; defaults on. A layer with no data says why.
- **HUD (`scene3d-main.js:120`).** The hard-coded `['exoplanet', 'cluster']` becomes "every registered kind whose layer is in group `beyond`", so later kinds need no edit here.
- **Direction-only counts:** "12 nebulae (8 direction only)".

### 17.12 Example records

These are stored as `backend/tests/fixtures/objects/examples/*.json` and validated by the schema tests. The build tests assert that the built records for these ids equal them, so the doc cannot drift. Numbers are from the snapshot rows quoted in §17.3–§17.8, with the precision the build writes. Where the build's rounding differs in the last digit, the fixture follows the build and this section is updated in the same commit.

**M57, the Ring Nebula** (OpenNGC + Chornay & Walton 2021: measured):
```json
{
  "id": "ongc:NGC6720", "kind": "nebula", "name": "Ring Nebula",
  "designations": ["M 57", "NGC 6720", "PN G063.1+13.9", "IRAS 18517+3257"],
  "host": null, "parent": null,
  "position": { "model": "fixed", "ra": 283.395875, "dec": 33.0285833, "epoch": 2000.0, "method": "parallax", "tier": "catalogue",
    "dist": { "v": 787.65, "lo": 761.41, "hi": 815.77, "unit": "pc", "src": "Chornay & Walton 2021, A&A 656, A110, tablea1: central star Gaia EDR3 2090486618786534784, plx 1.2696 ± 0.04376 mas (no zero-point correction)", "tier": "measured" } },
  "size": { "radius": { "v": 0.1455, "unit": "pc", "src": "from angular size and distance", "tier": "inferred" },
            "angular": { "major": { "v": 1.27, "unit": "arcmin", "src": "OpenNGC v20260501", "tier": "catalogue" }, "minor": null, "pa": null } },
  "props": {
    "type": { "v": "Planetary nebula", "src": "OpenNGC v20260501 (PN)", "tier": "catalogue" },
    "vmag": { "v": 8.8, "unit": "mag", "src": "OpenNGC v20260501", "tier": "catalogue" },
    "bmag": { "v": 9.7, "unit": "mag", "src": "OpenNGC v20260501", "tier": "catalogue" },
    "central_star": { "v": "Gaia EDR3 2090486618786534784", "src": "Chornay & Walton 2021 (Rel 0.99997, RUWE 1.07)", "tier": "catalogue" }
  },
  "provenance": { "source": "static:nebulae", "dataset": "nebulae", "catalogue": "OpenNGC + Sharpless (VII/20)", "version": "OpenNGC v20260501 (36cb178a)" },
  "evidence": "measured",
  "render": { "mag": 8.8 }
}
```

**M42, the Orion Nebula** (OpenNGC NGC1976 merged with Sh2-281; Russeil 2003 stellar distance: derived). Only the parts that differ in shape:
```json
{ "id": "ongc:NGC1976", "name": "Orion Nebula",
  "designations": ["M 42", "NGC 1976", "Sh2-281", "LBN 974", "MWSC 0582", "Great Orion Nebula"],
  "position": { "model": "fixed", "ra": 83.8186667, "dec": -5.3896667, "epoch": 2000.0, "method": "photometric", "tier": "catalogue",
    "dist": { "v": 400, "lo": 360, "hi": 440, "unit": "pc", "src": "Russeil 2003, A&A 397, 133, table3: stellar distance of complex 208.0-19.0 (Sh2-281)", "tier": "inferred" } },
  "size": { "angular": { "major": { "v": 90, "unit": "arcmin", "src": "OpenNGC v20260501", "tier": "catalogue" },
                         "minor": { "v": 60, "unit": "arcmin", "src": "OpenNGC v20260501", "tier": "catalogue" }, "pa": null } },
  "props": { "type": { "v": "Cluster with nebula", "src": "OpenNGC v20260501 (Cl+N)", "tier": "catalogue" },
             "sh2_form": { "v": "irregular", "src": "Sharpless 1959 (VII/20) Form 3", "tier": "catalogue" } },
  "evidence": "derived", "render": { "mag": 4.0 } }
```

**M1, the Crab Nebula** (SNR; merged with Sh2-244; no adopted distance, so direction-only):
```json
{ "id": "ongc:NGC1952", "name": "Crab Nebula", "designations": ["M 1", "NGC 1952", "Sh2-244", "LBN 833", "IRAS 05315+2158"],
  "position": { "model": "fixed", "ra": 83.6332083, "dec": 22.0144722, "epoch": 2000.0, "tier": "catalogue", "dist": null },
  "size": { "radius": null, "angular": { "major": { "v": 8, "unit": "arcmin", "src": "OpenNGC v20260501", "tier": "catalogue" },
                                         "minor": { "v": 4, "unit": "arcmin", "src": "OpenNGC v20260501", "tier": "catalogue" }, "pa": null } },
  "props": { "type": { "v": "Supernova remnant", "src": "OpenNGC v20260501 (SNR)", "tier": "catalogue" } },
  "evidence": "measured", "render": { "mag": 8.4 } }
```
(OpenNGC notes "Position is for the Crab pulsar"; the card shows it.)

**Sagittarius A\*:**
```json
{
  "id": "bh:Sgr A*", "kind": "black_hole", "name": "Sagittarius A*", "designations": ["Sgr A*"],
  "host": null, "parent": null,
  "position": { "model": "fixed", "ra": 266.4168371, "dec": -29.0078106, "epoch": 2000.0, "method": "orbit-fit",
    "dist": { "v": 8277, "lo": 8268, "hi": 8286, "unit": "pc", "src": "GRAVITY Collaboration 2022, A&A 657, L12 (arXiv:2112.07478), Sec. 4: R0 = 8277 ± 9 pc (statistical; systematic ≈ 30 pc)", "tier": "measured" } },
  "size": { "radius": { "v": 12690000, "lo": 12655000, "hi": 12726000, "unit": "km", "src": "Schwarzschild radius from the mass (non-rotating)", "tier": "inferred" }, "angular": null },
  "props": {
    "mass": { "v": 4297000, "lo": 4285000, "hi": 4309000, "unit": "Msun", "src": "GRAVITY Collaboration 2022, A&A 657, L12 (arXiv:2112.07478), Sec. 4 (statistical; systematic ≈ 40,000 Msun)", "tier": "measured" },
    "type": { "v": "supermassive", "src": "curated", "tier": "catalogue" },
    "state": { "v": "low-luminosity accretion", "src": "curated", "tier": "catalogue" }
  },
  "provenance": { "source": "static:bh-curated", "dataset": "bh-curated", "catalogue": "Space Maps curated black holes", "version": "1" },
  "evidence": "measured",
  "render": { "style": "lensing" }
}
```
The position src is "Reid & Brunthaler 2004, ApJ 616, 872 / 2020, ApJ 892, 39: J2000 17 45 40.0409 −29 00 28.118".

**Gaia BH1** (hosted, measured orbit):
```json
{
  "id": "bh:Gaia BH1", "kind": "black_hole", "name": "Gaia BH1", "designations": [],
  "host": "gdr3:4373465352415301632", "parent": "gdr3:4373465352415301632",
  "position": { "model": "orbit", "host_radec": [262.1712073, -0.581092], "phase_known": true, "tier": "measured",
    "src": "El-Badry et al. 2023, MNRAS 518, 1057 (arXiv:2209.06833), Table 1, astrometry + RVs; black hole relative to its star: node = Ω + 180°",
    "elements": {
      "period_d":   { "v": 185.59, "lo": 185.54, "hi": 185.64, "unit": "d", "src": "El-Badry et al. 2023, Table 1", "tier": "measured" },
      "a_au":       { "v": 1.40, "lo": 1.39, "hi": 1.41, "unit": "au", "src": "El-Badry et al. 2023, Table 1 (relative orbit)", "tier": "measured" },
      "e":          { "v": 0.451, "lo": 0.446, "hi": 0.456, "src": "El-Badry et al. 2023, Table 1", "tier": "measured" },
      "i_deg":      { "v": 126.6, "lo": 126.2, "hi": 127.0, "unit": "deg", "src": "El-Badry et al. 2023, Table 1", "tier": "measured" },
      "node_deg":   { "v": 277.8, "lo": 276.8, "hi": 278.8, "unit": "deg", "src": "El-Badry et al. 2023, Table 1: Ω = 97.8 ± 1.0 (luminous star) + 180°", "tier": "measured" },
      "omega_deg":  { "v": 12.8, "lo": 11.7, "hi": 13.9, "unit": "deg", "src": "El-Badry et al. 2023, Table 1", "tier": "measured" },
      "t_peri_mjd": { "v": 57387.4, "lo": 57386.7, "hi": 57388.1, "src": "El-Badry et al. 2023, Table 1: T_p = −1.1 ± 0.7 (JD − 2457389, TCB)", "tier": "measured" },
      "t_conj_mjd": null } },
  "size": { "radius": { "v": 28.41, "lo": 27.88, "hi": 28.94, "unit": "km", "src": "Schwarzschild radius from the mass (non-rotating)", "tier": "inferred" }, "angular": null },
  "props": {
    "mass": { "v": 9.62, "lo": 9.44, "hi": 9.8, "unit": "Msun", "src": "El-Badry et al. 2023, Table 1 (black hole mass M2)", "tier": "measured" },
    "companion_mass": { "v": 0.93, "lo": 0.88, "hi": 0.98, "unit": "Msun", "src": "El-Badry et al. 2023, Table 1", "tier": "measured" },
    "type": { "v": "stellar-mass", "src": "curated", "tier": "catalogue" },
    "state": { "v": "dormant: no accretion detected", "src": "El-Badry et al. 2023", "tier": "catalogue" }
  },
  "provenance": { "source": "static:bh-curated", "dataset": "bh-curated", "catalogue": "Space Maps curated black holes", "version": "1" },
  "evidence": "measured",
  "render": { "style": "lensing" }
}
```

**Its companion:**
```json
{ "id": "gdr3:4373465352415301632", "kind": "star", "name": "Gaia BH1 companion",
  "designations": ["Gaia DR3 4373465352415301632", "GALEX J172841.0-003451", "2MASS J17284110-0034514"],
  "same_as": [], "host": null, "parent": null,
  "prefer_record": { "replace": ["dist", "mass", "radius", "teff"], "reason": "The single-star Gaia solution ignores the 186-day orbit, which biases its parallax; El-Badry et al. 2023 fit the parallax and the orbit together." },
  "position": { "model": "fixed", "ra": 262.1712073, "dec": -0.581092, "epoch": 2016.0, "method": "parallax",
    "dist": { "v": 478.47, "lo": 473.93, "hi": 483.09, "unit": "pc", "src": "El-Badry et al. 2023, Table 1: parallax 2.09 ± 0.02 mas (orbit-corrected)", "tier": "measured" } },
  "size": { "radius": { "v": 0.99, "lo": 0.94, "hi": 1.04, "unit": "Rsun", "src": "El-Badry et al. 2023, Table 1", "tier": "catalogue" }, "angular": null },
  "props": { "teff": { "v": 5850, "lo": 5800, "hi": 5900, "unit": "K", "src": "El-Badry et al. 2023, Table 1", "tier": "catalogue" },
             "mass": { "v": 0.93, "lo": 0.88, "hi": 0.98, "unit": "Msun", "src": "El-Badry et al. 2023, Table 1", "tier": "catalogue" },
             "gmag": { "v": 13.772, "unit": "mag", "src": "Gaia DR3", "tier": "measured" },
             "gaia_parallax": { "v": 2.07, "lo": 1.9533, "hi": 2.1867, "unit": "mas", "src": "Gaia DR3 single-star solution (RUWE from the snapshot)", "tier": "measured" } },
  "provenance": { "source": "static:bh-curated", "dataset": "bh-curated", "catalogue": "Space Maps curated black holes", "version": "1" },
  "evidence": "measured", "render": { "mag": 13.772 } }
```

The companion's `gaia_parallax`, `gmag` and position come from the committed Gaia snapshot. Where they differ in the last
digit, the fixture follows the build (§17.12 preamble).

These replace the hypothetical black-hole example in §10.

### 17.13 Test plan

**Backend** (`uv run pytest`, offline):
- **`test_objects_schema.py`**
  - The §17.12 examples validate.
  - Each new rule rejects its counter-example:
    - a direction-only record with a host, a method or a `size.radius`;
    - an orbit whose tier is stronger than an inferred element;
    - `render.style: 'lensing'` on a nebula, and an unknown style;
    - `prefer_record` that is not exactly `{replace: [fields], reason}` (a field outside `PREFER_RECORD_FIELDS`, no `dist`, a repeat, the wrong order, or a named field the record lacks), on an id not in `PREFER_RECORD_IDS`, on a non-star, or with an inferred distance.
  - A hosted `black_hole` orbit is accepted.
- **`test_objects_static.py`**
  - A hosted `black_hole` is tiled by `host_radec`.
  - Direction-only records are found by cone and extent.
  - A cone inside a 20° record's disc but 9° from its centre finds it (`max_extent_deg`).
- **`test_build_nebulae.py`** (synthetic rows plus the committed snapshot):
  - CSV quoting with `;`;
  - Dup folding (NGC 2244 → NGC 2239);
  - NonEx dropped;
  - type mapping;
  - B1900 → ICRS precession against a known row;
  - every merge-rule step (identifier, override, positional, cap, size guard, conflict fallback), with the §17.3 expected pairs asserted on the snapshot;
  - the size rule (IC 1396 takes Sharpless's 170′);
  - the PN cuts (each cut drops its row);
  - Russeil linking (numeric join, 1° filter, stellar only, never on SNR/PN/RfN/DrkN; the Crab stays direction-only);
  - the 1° filter on known regions: Orion 350–500 pc, M8 (`S25`) 1.0–1.8 kpc, the Rosette (Sh2-275) 1.3–1.8 kpc, and the report's count of dropped links;
  - the licence: `LICENSE.md` exists in both nebula folders, and `manifest.provenance` has `credit`, `licence_name: "CC BY-SA 4.0"` and the licence URL;
  - the §17.12 records equal the built ones;
  - byte-identical rebuild and `--check`;
  - the build report counts.
- **`test_build_bh.py`**
  - Every curated number has `src` and `where`, and a missing one fails the build.
  - r_s from the mass.
  - The Ω + 180° conversion: the BH's sky offset from the §16.6 formula equals minus the star's offset from the Thiele–Innes formulas (BH2's eqs. 3–6) at 5 epochs.
  - BH3 is `derived`; the X-ray binaries are `illustrative`.
  - Exactly the seven companions carry `prefer_record`, all in `PREFER_RECORD_IDS`; each has `gaia_parallax` and a reason.
  - No hosted black hole has a distance of its own (one stored distance per system).
  - BH2's companion: curated distance ≈ 1,164 pc, and `1000 / gaia_parallax` ≈ 1.49 kpc (not used).
  - Gaia BH1 and Sgr A* equal §17.12.
  - `--check`.
- **`test_objects_api.py`**
  - Both datasets merge through `SPHEREX_OBJECTS_DIR` (fixtures built from synthetic rows).
  - The Orion cone returns M42 with `in_cone: true`.
  - A cone 9° from Barnard's Loop's centre returns it.
  - The Cyg X-1 cone returns the BH and its star record.
  - `--check` on **every** dataset (`nea-exoplanets`, `hr23-clusters`, `nebulae`, `bh-curated`) under the new validator.

**Frontend** (`node --test`):
- **`scene3d-objects.test.mjs`**
  - Direction-only entries are visible in the galaxy frame with `atInfinity`, never in a system frame.
  - `framePos` is independent of the camera position.
  - `skyFade` at 0, 800 and 5,000 pc.
  - No labels or picks below 0.25.
  - `planGo` → `look`; `fromYou` null.
  - `nebulaItem`:
    - from the Sun, the screen ellipse equals major, minor and PA to 1e-6 (several PAs, near the pole);
    - a placed nebula seen side-on shows the depth axis;
    - unknown minor → circle;
    - unknown PA → hashed glow PA and a dashed outline;
    - the brightness mapping;
    - `markerOnly` under 3 px;
    - the `inside` fade;
    - `look` per type.
  - `lensingItems`: true size against `LENS_MIN_PX`, the `enlarged` factor, `disc` by state, and marker-only in the Evidence view.
  - Hosted BH placement through the orbit branch, grouping with its host ("Gaia BH1 companion · 1 black hole"), and `childrenOf`.
  - `preferredStarDistance`: BH2's companion gives ≈ 1,164 pc and `notUsed.pc` ≈ 1.49 kpc; a record without `prefer_record` gives null; only the distance changes (the Gaia row's direction is kept).
  - The hosted black hole and its companion are at the same distance from the Sun (within the orbit offset), whether or not the Gaia star is loaded.
  - The credits line: datasets with a `credit` that returned records are listed; datasets without one, or with no records in the cone, are not.
  - HUD kind list from group `beyond`.
- **`scene3d-registry.test.mjs`**
  - The `nebulae` and `blackHoles` layers in group `beyond`, and persistence.
  - Nebula card rows for placed, derived and direction-only records, with tiers, and the illustrative look row dropped in the Evidence view.
  - Black-hole card rows: mass, r_s inferred, the enlargement note, and the orbit rows with their evidence.
  - Nebula card `Data` row (credit and licence).
  - The star card for a `prefer_record` star: the curated distance with its paper, and the "not used" Gaia row with the reason.
  - The host card's generic child headings.

**By hand** (the real app, backend restarted, headless Chromium as in Step 0). Patches:
- Orion (83.82, −5.39);
- M57 (283.396, 33.029);
- Crab (83.633, 22.015);
- Galactic Centre (266.417, −29.008);
- Cyg X-1 (299.590, 35.202);
- Gaia BH1 (262.171, −0.581);
- a cone inside Barnard's Loop.

In each, check:
- markers and labels, cards, billboards and the lensing look;
- direction-only behaviour: fixed on the sky while flying, fading with distance from the Sun, "Turn to it";
- layer toggles and their persistence;
- the Evidence view: outlines, markers only, hollow derived markers, X-ray binaries hidden but counted;
- that stars, solar objects, exoplanets and clusters are unchanged;
- frame time (as far as software rendering allows).

### 17.14 Work split

`scene3d.js` has one owner at a time; C1 and C2 run one after the other.

| Slice | Model | Files (exclusive) | Depends on |
|---|---|---|---|
| A. Schema and nebula build | Sonnet | `objects.py`, `objects_static.py`, `backend/scripts/build_objects_nebulae.py`, `backend/data/sources/nebulae/**` and `frontend/data/objects/nebulae/**` (both with `LICENSE.md`), `test_objects_schema.py`, `test_objects_static.py`, `test_build_nebulae.py`, `backend/tests/fixtures/objects/**` (nebula examples) | this section |
| H. Black-hole build | Sonnet, after A's schema commit (in parallel with A's build work) | `backend/scripts/build_objects_bh.py`, `backend/data/sources/bh-curated/**` (I write `black_holes.json`), `frontend/data/objects/bh-curated/**`, `test_build_bh.py`, BH example fixtures | A's `objects.py` |
| B. Frontend pure modules | Sonnet, in parallel with A and H | `scene3d-objects.js`, `scene3d-registry.js`, `scene3d-orbits.js` (export `hashUnit` if not already), their tests | this section |
| C1. Renderer: direction-only, nebula billboards, "Turn to it", card fixes, HUD | Sonnet, after B | `scene3d.js`, `scene3d-shaders.js`, `scene3d-main.js`, `scene3d-card.js`, `scene3d.html`, `scene3d.css` | B, A's data |
| C2. Renderer: lensing, hosted black holes, `prefer_record` | Sonnet, after C1 | the same files | C1, H's data |
| D. Docs, mock server, Sesame mirrors, integration, review | me | this doc, `docs/technical-reference.md`, `frontend/dev/mock_server.py`, `test_objects_api.py`, the repository `LICENSE` paragraph, `config.py` and `catalogs.py` (§17.17) with their tests | all |

Haiku runs both suites after each slice, and `--check` on all four datasets.

Commits:
1. This design.
2. Schema changes.
3. Nebula build and data.
4. Black-hole build and data.
5. Frontend pure modules.
6. Renderer: direction-only and nebulae.
7. Renderer: lensing and hosted black holes.
8. Docs.

### 17.15 Phase 3 checklist (megaparsec frame, galaxies, the Milky Way, supermassive black holes)

**Phase 3 change:** designed in §18; the follow-ups carried forward are in §18.16. The OpenNGC `G` count is 10,481 + 40 (§18.2), and NED-D is replaced by Cosmicflows-4 (§18.4.1).

- [ ] Register the `cosmos` level (§8: `enterPc` 6e4, `leavePc` 4e4 from the Sun, unit Mpc), proved already by the three-level frames test.
- [ ] `build_objects_galaxies.py`: OpenNGC galaxies (types `G`, `GPair`, `GTrpl`, `GGroup`; 10,482 + 40 `G` rows at the Phase 2 pin) from the same pinned SHA, plus UNGC (Karachentsev et al. 2013, VizieR), plus NED-D redshift-independent distances. Method → evidence: Cepheid/TRGB/SBF/maser → `measured`; Tully–Fisher, redshift (Hubble flow) → `derived`. Licence: CC BY-SA 4.0 again for the OpenNGC part.
- [ ] Galaxy billboards: reuse the §17.6 projected-ellipse code with a galaxy look (bulge plus disc by Hubble type, illustrative), and surface brightness from OpenNGC `SurfBr` (galaxies only).
- [ ] `gal:milky_way`: a curated record in the galaxy frame's cosmos-level billboard (§8: the Gaia points collapse into it). Set Sgr A*'s `parent` to it (§17.8).
- [ ] Supermassive black holes in `bh-curated`: M87* (EHT 2019 mass and distance) and others with direct (stellar or gas dynamics, maser) masses, hosted by their galaxy record (`parent: ongc:…`, `host: null`). The `lensing` renderer is reused at Mpc scale (always enlarged).
- [ ] Direction-only galaxies (no distance) reuse §17.5 unchanged.
- [ ] Follow-ups carried forward:
  - [ ] real image billboards (§17.6.4);
  - [ ] true gravitational lensing of the background (§17.9);
  - [ ] `EVIDENCE_HIDES_FEATURES`;
  - [ ] the README `online` marker;
  - [ ] the cluster member-star highlight (§16.12);
  - [ ] orbit animation over time;
  - [ ] migrating "Turn back the sky" onto the shared catalogues;
  - [ ] **a general evidence rule for all hosted kinds**, exoplanets included (approval condition 2): at galaxy scale, a marker on the host star takes the host's evidence level; inside the system view, the orbit placement keeps its own level. Phase 2 keeps today's rule with no special case;
  - [ ] **Gaia-parallax-based HII-region distances**, to replace Russeil 2003's photometric ones where they overlap (§17.4);
  - [ ] real images: prefer tiled sky surveys with proper sky alignment over press images, licence permitting (§17.6.4).
  - [ ] **Gaia data licence across the repository**: Gaia DR3 is CC BY-NC 3.0 IGO ("Credit: ESA, Gaia DPAC"). Show the credit wherever Gaia values are shown (star layer, Phase 1 datasets), and decide how the NC term sits with the project's licensing.

### 17.16 Decisions at approval (2026-11-18)

The open questions Q1–Q5 were answered as follows, and each condition is folded into the section named.

1. **Data licence: yes, CC BY-SA 4.0** for the OpenNGC-derived data files; the code stays MIT. Conditions: a licence notice in the nebula dataset folder, a line in the main `LICENSE`, and the OpenNGC credit and licence **where users see the data** (nebula cards and a credits line in the 3D view), not only in the manifest. The Phase 3 galaxy files do the same (§17.2).
2. **X-ray binaries in the Evidence view: keep the rule.** Illustrative placements are hidden there and counted on the host card, with no special case. A general rule for all hosted kinds is a follow-up (§17.15).
3. **`prefer_record`: yes, with conditions** (§17.7 item 5, §17.8):
   - only the seven curated companions, listed explicitly, not a general override mechanism;
   - it replaces the distance only, never the sky position or the Gaia identity (amended 2026-11-19: also the mass, radius and Teff a star's paper prints, never the sky position or the Gaia identity; §17.7 item 5, §17.18);
   - the star card shows the curated distance and its paper, and lists the Gaia single-star value as "not used", with the reason;
   - the black hole and its companion use the same distance;
   - tests cover BH2 (≈ 1.16 kpc, not ≈ 1.5).
4. **Real images: a follow-up.** A later version prefers images with proper sky alignment (tiled sky surveys) over press images, licence permitting (§17.6.4).
5. **HII distances: Russeil 2003 stellar distances (derived), kinematic ones rejected.** The 1° link filter is tested on Orion, M8 = S25 and the Rosette = Sh2-275; the build report states how many links it drops; Gaia-parallax-based HII catalogues are a follow-up (§17.4).
6. **SIMBAD mirrors.** The name resolver (`/api/resolve`) falls back to SIMBAD's Harvard and South African mirrors when CDS is down (§17.17). Those mirrors were used for the companion cross-check in §17.8.

### 17.17 Name resolution: SIMBAD/Sesame mirrors

`catalogs.resolve` asks Sesame for a name. Today that is CDS only (`config.SESAME_URL`). Phase 2 tries, in order:

| Order | Host | URL |
|---|---|---|
| 1 | CDS Strasbourg | `https://cds.unistra.fr/cgi-bin/nph-sesame/-oxp/S` |
| 2 | Harvard (CfA) | `https://vizier.cfa.harvard.edu/viz-bin/nph-sesame/-oxp/S` |
| 3 | IDIA, South Africa | `https://vizier.idia.ac.za/viz-bin/nph-sesame/-oxp/S` |

- All three were checked live on 2026-11-18 and return the same Sesame XML (`parse_sesame` reads it unchanged). The SIMBAD mirrors' own hosts (`simbad.cfa.harvard.edu`, `simbad.idia.ac.za`) serve SIMBAD queries but not the Sesame CGI, so the Sesame URLs above are the VizieR hosts at the same sites.
- `config.SESAME_URLS` holds the list. `SPHEREX_SESAME_URL` still overrides the first entry, and `SPHEREX_SESAME_MIRRORS` (comma-separated) replaces the fallbacks; an empty value disables them.
- A mirror is tried only after an **upstream** failure of the one before (timeout, connection error or 5xx). "Not found" from a working Sesame is an answer, not a failure, so it is not retried elsewhere.
- The response's `source` stays `"sesame"`; a new optional `mirror` field names the host that answered.
- Tests (offline, with stubbed `get_text`): CDS down → CfA answers; CDS and CfA down → IDIA answers; "not found" from CDS → no further requests; all down → the same upstream error as today.

### 17.18 Implementation notes (2026-11-19)

**What changed from the design during implementation:**
- **Direction-only radius guard.** It now allows a `measured` or `catalogue` radius (§17.7 item 2), because 19 NEA host stars carry one.
- **Rosette distance.** It is Russeil's 1.9 kpc, not the 1.3–1.8 kpc the design expected. The link is right; see §17.4.
- **Two extra overrides:** `Sh2-25 → NGC6523`, and Sh2-281's `russeil_complex` link (§17.4).
- **Russeil 1° filter.** It measures great-circle separation, and drops 106 of 289 links.
- **Black-hole values from the papers.** Every number in `black_holes.json` was re-read in the paper text. Cyg X-1's e is now Miller-Jones et al. 2021's 0.0189 (it was Orosz et al. 2011), and A0620-00's i is 50.98 ± 0.87 (it was rounded; §17.8).
- **Gaia licence.** Gaia DR3 is CC BY-NC 3.0 IGO, so `bh-curated` carries a `credit` (§17.2).
- **New unit `mas`.** Added to `UNITS` for `gaia_parallax`.
- **Nebula quads.** They are drawn as their screen bounding box cut to the viewport, with each corner's ellipse coordinates mapped back from its pixel. Up close, clipped triangles showed a seam along the quad's diagonal.
- **Fixtures follow the build** (§17.12 preamble):
  - M57 `lo` is 761.4, from the unrounded e_plx;
  - M42 and the Crab carry more props than §17.12 shows;
  - Sgr A*'s r_s interval is 12,650,000–12,730,000 km (4 significant digits);
  - the Gaia BH1 companion's `companion_mass` tier is `catalogue`;
  - BH3's position tier is `inferred`;
  - `src` strings are the long "cite (arXiv), where" form.

**Open points found in the browser checks:** none left.

**Resolved (2026-11-19):**
- **Stellar parameters of the companions.** `prefer_record.replace` is now a field list (§17.7 item 5); the seven companions take the mass, radius and Teff their papers print, and Gaia's single-star values are listed as not used (BH2: 1.07 ± 0.19 M☉ shown, FLAME's 2.60 not used) (§17.8).
- **Credits line.** The hint, the credits line and the nav are stacked in one bottom dock, so the CC BY-SA credit sits above the nav however it wraps; checked at 375, 768 and 1280 px.
- **Card rounding.** Every card uses one formatter (`scene3d-format.js`, rule below); Sgr A*'s mass reads 4.297 ± 0.012 × 10⁶ M☉.

**Card numbers** (`frontend/js/blink/scene3d-format.js`, `fmtQuantity`; the star card's `fmtValue` and every registry card use it, with no per-kind cases):
- **With an uncertainty** (finite `lo ≤ v ≤ hi`, not all equal): the larger of the two errors is rounded by the Particle Data Group rule (first three digits 100–354 keep 2 significant figures, 355–949 keep 1, 950–999 round up to 1000 and keep 2), and the other error and the value are rounded to the same decimal place. Equal errors read `8.94 ± 0.34 M☉`, unequal ones `2,220 +180/−170 pc`. The larger error sets the precision so an asymmetric interval never claims more digits than its wider side supports. A nonzero error never rounds to 0.
- **Scientific notation** for such values when **|v| ≥ 10⁵ or 0 < |v| < 10⁻³**: `4.297 ± 0.012 × 10⁶ M☉`.
- **Without an uncertainty:** unchanged, 3 significant figures (`12,700,000 km`).
- An interval that does not bracket its value is shown as before (`v unit (lo–hi)`). A string bound such as `"< 0.12"` passes through untouched.

## 18. Phase 3: megaparsec frame, galaxies, the Milky Way and supermassive black holes (design)

Status: **approved 2026-11-19 with the decisions in §18.18**, which override anything in §18.1–§18.17 they contradict. Sections of §1–§17 that Phase 3 changes carry a
"Phase 3 change" note pointing here. Where this section and an earlier one disagree, this one wins.

Every catalogue fact below was checked against the live source on **2026-11-19**:
- OpenNGC on GitHub (raw files at the pinned commit, re-hashed; the releases API);
- VizieR through the CfA mirror (`vizier.cfa.harvard.edu`); CDS (`cdsarc`, `cds.unistra.fr`) answered 404 for the
  ReadMe and licence pages again, and so did the CfA and IDIA copies of the licence page;
- NED's NED-D page and the NED-D CSV itself (downloaded and hashed);
- EDD's home, about and terms pages (`edd.ifa.hawaii.edu`, terms version 2026-10-29);
- ESA's Gaia licence and DR3 credit pages;
- arXiv full texts for every physical number (the papers are listed per value; the quotes and their locations are in
  the research notes and go into each `src`/`where`, as `bh-curated` already does).

### 18.1 Decisions at a glance

| Question | Decision |
|---|---|
| `cosmos` level | Registered as the third row of `LEVELS`: unit Mpc, `enterPc` 6e4 and `leavePc` 4e4 from the Sun, as §8 planned. The galaxy level's speed bounds rise so the camera can leave the Galaxy (§18.5). |
| What is drawn in `cosmos` | Galaxies, the Milky Way billboard and supermassive black holes (Sgr A* included). Stars, clusters, nebulae, exoplanets, stellar-mass black holes and solar markers are **hidden**, and they do not disappear at the frame switch: they fade out with the camera's distance from the Sun between 20 and 40 kpc (`galaxyFade`), so they are already gone when the frame changes (§18.5.4). |
| Magellanic Clouds | LMC at 49.4 kpc (inside the 40–60 kpc hysteresis band), SMC at 63.9 kpc (beyond it), both Cosmicflows-4 Cepheid distances. Every galaxy is drawn by the same frame-independent code in both frames, so crossing the boundary changes nothing on screen (§18.5.5). |
| Galaxy sources | **OpenNGC** types `G`, `GPair`, `GTrpl`, `GGroup` at the Phase 2 pin (10,791 rows) and **UNGC** (Karachentsev et al. 2013, VizieR `J/AJ/145/101`, 869 rows), merged at build time into one dataset, **`galaxies`**, by one script, `build_objects_galaxies.py`. Merge ladder as in §17.3: explicit id, committed overrides, positional score (§18.3). |
| Distance catalogues (at most two) | **Adopted:** (1) **Cosmicflows-4** (Tully et al. 2023, VizieR `J/ApJ/944/94/table2`, 55,877 galaxies, one zero point, per-method moduli with errors, joined by PGC); (2) **UNGC**'s own distances, for Local Volume galaxies Cosmicflows-4 lacks. **Rejected: NED-D** (the file says "All Rights Reserved", last updated 2020, no PGC ids, mixed zero points; §18.4.1). |
| Choosing a distance | Evidence class first (measured methods, then derived catalogue methods, then the Hubble flow), then "has a published uncertainty", then the smallest fractional uncertainty, then catalogue order (CF4, then UNGC). Never an average. The other candidates go on the card as "not used", with the reason (§18.4.2). |
| Method → evidence | Measured: maser, Cepheid, TRGB, SBF, horizontal branch, RR Lyrae, CMD fitting. Derived: SN Ia, SN II, Tully–Fisher, fundamental plane, brightest stars, PNLF, group membership, redshift. SN Ia is derived because it is a secondary indicator: an empirical light-curve standardisation calibrated on Cepheid/TRGB hosts (§18.4.3). |
| Hubble flow | From the OpenNGC (or UNGC) heliocentric velocity, moved to the CMB frame with the Planck 2018 dipole, with **H0 = 74.6** (Cosmicflows-4's own zero point), a **300 km/s** peculiar-velocity floor, and **no distance below v_CMB = 1000 km/s** (direction-only). About 5,930 OpenNGC galaxies are placed this way (§18.4.4). Q2, Q3. |
| Scope | **Cone plus a sky-wide context set**: the Local Group and neighbours (adopted distance ≤ 3 Mpc), every galaxy brighter than B = 10, the hosts of the curated SMBHs and the Milky Way. About 150 records, sent with every response from a `sky` tile (§18.11). Q4. |
| Galaxy look | The §17.6 projected-ellipse billboard, with a third axis that tilts the disc to its catalogue inclination. An illustrative bulge-plus-disc look by Hubble type, brightness from OpenNGC `SurfBr`. The Evidence view shows the catalogue outline only (§16.10); galaxies under 3 px are markers (§18.6). |
| `gal:milky_way` | A curated record in the `galaxies` dataset. Its centre is **Sgr A*'s position and distance, copied by the build from `bh-curated`'s source file**, so R0 = 8277 ± 9 pc exists once. The plane comes from the ICRS definition of Galactic coordinates (Hipparcos Vol. 1 §1.5.3); disc and bar sizes from Bland-Hawthorn & Gerhard 2016. An illustrative billboard; a marker in the Evidence view (§18.7). |
| Supermassive black holes | Eight in `bh-curated`: **M87\***, NGC 4258\*, M31\*, M32\*, Cen A\*, M81\*, M104\* and NGC 4889\*, each with a direct dynamical (or maser, or EHT) mass. Each has `parent: <galaxy id>`, `host: null`, and its galaxy's position **and distance, copied by the build from the built galaxy record**. The paper's distance is shown as "not used"; dynamical masses are rescaled to the adopted distance, the published value shown beside it (§18.8). Q5. |
| `lensing` at Mpc | Reused unchanged; always enlarged at Mpc distances, and the card says by how much. |
| Gaia credit | "Credit: ESA/Gaia/DPAC" on the credits line whenever Gaia stars or Gaia-derived values are on screen, in a `Data` row on every Gaia star card, and in the manifests of `nea-exoplanets`, `hr23-clusters` and `bh-curated`. How the NC term fits the project is **not decided here** (Q1). |
| Licence | The `galaxies` data files are CC BY-SA 4.0 (OpenNGC-derived), handled exactly as the nebulae (§17.16 item 1); UNGC and CF4 via VizieR, with their citations; EDD's terms followed for CF4 (Q1). |

### 18.2 Builds, pins and licences

`build_objects_galaxies.py` follows `build_objects_nebulae.py` (§17.2): the committed snapshot by default, `--refresh`
re-downloads and re-verifies against the pins, `--local DIR`, `--check` (byte-identical rebuild plus `verify_dataset`,
exit 1 on any difference), `SOURCE.json`, `manifest.build.report`, `write_dataset(..., src_table=True,
record_defaults=...)`.

| Input (in `backend/data/sources/galaxies/`) | Pin (checked 2026-11-19) | Rows |
|---|---|---|
| `openngc-36cb178a-NGC.csv.gz`, `openngc-36cb178a-addendum.csv.gz` | The same release (`v20260501`, still the latest release) and commit `36cb178a0f69dba8bfc03a99c10512831edf1c6b` as Phase 2. The raw files re-hash to the pinned `840fe0c9…aa9e` and `1d8f0914…1983`. A copy, not a link to the nebula folder, so each folder's `LICENSE.md` covers its own files (+0.89 MB). | 10,791 galaxy rows: `G` 10,521 (10,481 in `NGC.csv` + 40 in the addendum), `GPair` 231, `GTrpl` 26, `GGroup` 13 (11 + 2). **§17.15 said 10,482 + 40 `G`; the parsed count is 10,481 + 40.** |
| `ungc-catalog.tsv.gz` | VizieR `J/AJ/145/101/catalog`, `-out.all`, "Updated nearby galaxy catalog (Karachentsev+, 2013)", AJ 145, 101 (arXiv:1303.5328), doi:10.26093/cds/vizier.51450101. | 869 |
| `cf4-table2.tsv.gz` | VizieR `J/ApJ/944/94/table2` (Tully et al. 2023, ApJ 944, 94, arXiv:2209.11238), columns `PGC, Vcmb, DM…e_DMmas, RAJ2000, DEJ2000` only (1.28 MB gzipped against 3+ MB for every column). | 55,877 |
| `ungc_ongc_overrides.json` | Hand-written, committed: `[{ungc, ongc \| "gal:milky_way" \| null, reason}]`. | seeded with 3 (§18.3) |
| `galaxy_names.json` | Curated common names (Andromeda Galaxy, Triangulum Galaxy, Large and Small Magellanic Cloud, Whirlpool, Sombrero, Pinwheel, Bode's Galaxy, Cigar Galaxy, Centaurus A, Messier 87, …), src "curated common name". | — |
| `milky_way.json` | Hand-written, committed; every number with `{v, lo, hi, unit, src, where}`, refused without them (§18.7). The centre is **not** in it: it names `"centre_from": "bh:Sgr A*"`, and the build copies that record's position and `dist` out of `backend/data/sources/bh-curated/black_holes.json`. | — |

- VizieR TSV header and comment lines are stripped before hashing, as in Phases 1 and 2; mirrors CfA, IDIA, CDS in that order; the mirror used goes into `SOURCE.json`.
- **Build order.** `galaxies` reads `bh-curated`'s *source* file (Sgr A*); `bh-curated` reads `galaxies`' *built* tiles (the SMBH hosts' distances). There is no cycle: curated source → galaxies → black holes. `build_objects_bh.py --check` fails if the galaxy distance it copied no longer matches the built galaxy record.
- **Report:** rows read and kept per type; Dup designations folded in; UNGC merges by rule with the **full list of pairs**; UNGC-only records; CF4 joins (PGC and positional) and conflicts; distances **per method and per evidence**; Hubble-flow and direction-only counts (with the reason: no velocity, or below 1000 km/s); the context set's members and count; per-file and total bytes.

**Licences** (`SOURCE.json`, `manifest.provenance`, `LICENSE.md` in both `backend/data/sources/galaxies/` and
`frontend/data/objects/galaxies/`, a sentence added to the repository `LICENSE` paragraph that names the nebula folders):
- **OpenNGC**: CC BY-SA 4.0 (`.reuse/dep5`), credit "Credits: Mattia Verga https://github.com/mattiaverga/OpenNGC" plus OpenNGC's acknowledgements, as in §17.2. The derived `galaxies` data files are CC BY-SA 4.0; `manifest.provenance.credit` and `licence_name: "CC BY-SA 4.0"` put it on the credits line with no new code, and every galaxy card has a `Data` row.
- **UNGC and CF4** are VizieR tables, redistributed with their citations and the VizieR terms URL (unreachable today; the earlier phases cite it).
- **Cosmicflows-4** also lives in EDD. The paper's Data Availability says its tables are "available within the public domain of the Extragalactic Distance Database". EDD's terms (2026-10-29) say: "You may use, analyze and share EDD data for research and education, provided you cite it", ask for the EDD citation (Tully et al. 2009, AJ 138, 323), and say that changed, filtered, converted or combined data must say so and must not be presented as EDD data. We take the table from VizieR but follow those terms anyway: the citations go in `LICENSE.md`, the manifest and the card's `Data` row, and the `src` of every CF4 distance says "converted from the Cosmicflows-4 modulus by Space Maps". Whether "research and education" fits the project is Q1.
- **NED-D** is not used (§18.4.1), so NED's terms do not apply beyond OpenNGC's own acknowledgement.

### 18.3 Galaxy records and the OpenNGC–UNGC merge

**OpenNGC parsing** reuses the nebula parser (§17.3): `;` CSV with quoted fields, sexagesimal J2000 to 7 decimals,
`MajAx`/`MinAx` in arcmin, `PosAng` in degrees. `Dup` rows whose master is a kept galaxy add their name to its
`designations`; `NonEx` rows are dropped. `GPair`, `GTrpl` and `GGroup` rows (268) are ordinary records whose size is
the group's extent; none of them has a `RadVel`, and only 29 carry a PGC id, so most are direction-only.

**UNGC parsing.** `RAJ2000`/`DEJ2000` sexagesimal; `a26` (arcmin) and `b/a` give `major` and `minor`; there is no PA,
so `pa` is null (§17.6.1 unknown-PA rule); `Bmag`, `HRV` (km/s), `TT` (T-type), `Dist` (Mpc, 2 decimals) and `f_Dist`
(method code, §18.4.3).

**Merge rule** (a UNGC row U onto an OpenNGC galaxy N; each N is claimed at most once):
1. **Identifier.** U's `Name` is an OpenNGC `Name` (both write `NGC0205`, `IC0010`), or `MESSIERnnn` matches N's `M`
   column. The 2026-11-19 snapshot gives **193** such pairs.
2. **Overrides** (`ungc_ongc_overrides.json`), seeded with:
   - `LMC` → `ESO056-115` ("OpenNGC lists the LMC under its ESO number; addendum row");
   - `SMC` → `NGC0292`;
   - `Milky Way` → `gal:milky_way` ("the curated record; UNGC's `geom` row at 0.01 Mpc is not used").
3. **Positional.** N within `s ≤ max(1′, 0.25·MajAx_N)` and, when both have velocities, `|HRV − RadVel| ≤ 150 km/s`;
   score `s / max(MajAx_N, 1′)`, lowest wins, with the same conflict fallback as §17.3. A research run of a looser rule
   (`0.5·MajAx`, no velocity test) paired 24 more; the report lists every pair, and reviewers extend the override table,
   not the code.

**Merged record:** OpenNGC's id, position, size and magnitudes; the UNGC name joins `designations`; UNGC's distance
becomes a candidate (§18.4). **UNGC-only rows** (652 before overrides, 651 after) become `ungc:<Name>` records with
UNGC's position and size, for example `ungc:And XVIII`.

**CF4 joins.** OpenNGC rows join CF4 by the `PGC nnnnnn` in `Identifiers` (10,104 rows carry one; **3,946** are in CF4).
UNGC-only rows have no PGC; they join CF4 positionally within 0.5′ (CF4 positions are given to 1e-4°), only when the
match is unique; the report lists every pair.

**Names.** The curated map; else OpenNGC's first common name; else `M 31`; else `NGC 4258` / `IC 10` / the UNGC name.
`designations` keeps M, NGC/IC, UGC, PGC, ESO, the UNGC name and common names, at most 8 (the size budget).

**Record fields** (`kind: "galaxy"`, `host: null`, `parent: null`):

| Field | From | Tier / rule |
|---|---|---|
| `position` | `fixed`, OpenNGC or UNGC J2000, `epoch: 2000.0`; `dist` and `method` from §18.4 | `position.tier: catalogue`; the `dist` tier governs |
| `size.angular` | OpenNGC `MajAx`/`MinAx`/`PosAng`, or UNGC `a26`, `a26·b/a`, `pa: null` | `catalogue` |
| `size.radius` | placed only: `D·tan(major/2)` in pc, src "half the catalogue major axis at the adopted distance" | `inferred`; always null when direction-only |
| `props.type` | "Galaxy", "Galaxy pair", "Galaxy triplet", "Group of galaxies" | `catalogue` |
| `props.hubble` | OpenNGC `Hubble` (string), else UNGC `TT` as "T = 9" | `catalogue` |
| `props.mag_b`, `props.mag_v` | OpenNGC `B-Mag`, `V-Mag`; UNGC `Bmag` | `catalogue` |
| `props.surface_brightness` | OpenNGC `SurfBr`: "Mean surface brightness within 25 mag isophot (B-band), expressed in mag/arcsec2" (`NGC_guide.txt`) | `catalogue` |
| `props.v_helio`, `props.redshift` | OpenNGC `RadVel` (heliocentric, km/s), `Redshift`; UNGC `HRV` | `catalogue` |
| `props.v_cmb` | Hubble-flow records only: §18.4.4 | `inferred` |
| `alt_distances` | the candidates not used, at most 4 (new field, §18.9) | each its own tier |
| `render.mag` | B, else V; ordering and labels only | |
| `evidence` | from the `dist` tier (§3); `measured` for direction-only records (only the direction is drawn, §17.5) | |

**Change to §2.5:** galaxy `props` keys are `type`, `hubble`, `mag_b`, `mag_v`, `surface_brightness`, `v_helio`,
`redshift`, `v_cmb`, plus the Milky Way's keys of §18.7.

### 18.4 Distances

#### 18.4.1 Catalogues evaluated

| | **Cosmicflows-4** (adopted) | **NED-D 17.1.0** (rejected) | **UNGC** (adopted, second) |
|---|---|---|---|
| Content | 55,877 galaxies; per-method moduli (SN Ia, TF, FP, SBF, SN II, TRGB, Cepheid, maser) and a weighted mean, "all on the absolute scaling established by the combined TRGB, CPLR, and MASER calibrators" (paper §12); `Vcmb`. | 272,573 distances for 147,363 galaxies, "Version 17.1.0 (May 2020)", page last revised 28 May 2020. | 869 Local Volume galaxies; one distance each, `Dist` in Mpc to 0.01, with a method code; **no per-galaxy error**. |
| Terms | VizieR terms; EDD terms (research and education, cite, say what you changed); the paper calls EDD's tables "public domain". | The CSV's own header: "Copyright (C) 2012-2020 California Institute of Techology - All Rights Reserved". NED's acknowledgement page asks for an acknowledgement in articles and grants no redistribution. **No basis to ship a derived file.** | VizieR terms, citation. |
| Access / pin | VizieR table id + sha256 of the stripped TSV. | One 41 MB CSV (`NED30.5.1-D-17.1.2-20200415.csv`, sha256 `fe818b6d…1f55`), stable URL. | VizieR table id + sha256. |
| Identity | PGC number (OpenNGC carries PGC for 10,104 of 10,791). | NED "preferred names" only; matching needs name normalisation. | Names in OpenNGC's own format (`NGC0205`) or `MESSIERnnn`. |
| Zero point | one, stated | mixed: a "default value of H = 70" and a "fiduciary" LMC modulus of 18.50, with per-row exceptions | TRGB/Cepheid; `h` distances at H0 = 73 |
| Coverage of the 10,791 OpenNGC galaxies | **3,946** (by PGC): maser 4, Cepheid 66, TRGB 126, SBF 430, SN Ia 258, TF 2,251, FP 1,230, SN II 52 (a galaxy can have several). | **≥ 5,360** by an NGC/IC/Messier name match (a lower bound), 527 with a Cepheid, TRGB, maser, SBF, RR Lyrae, eclipsing-binary or horizontal-branch distance. | 217 merged (193 by name, ~24 by position), plus 651 UNGC-only records. |

NED-D covers more galaxies, but its terms, its age and its mixed zero points rule it out. Two catalogues are adopted:
CF4 for most placed galaxies and UNGC for Local Volume dwarfs CF4 lacks. A third distance source is not a catalogue:
the Hubble flow from each galaxy's own velocity (§18.4.4).

**Distances from moduli.** `D = 10^((μ + 5)/5)` pc, `lo`/`hi` from `μ ∓ σ_μ`. CF4's moduli are luminosity-distance
moduli (its Table 3 calls `Dist` the "Luminosity distance corresponding to DMzp"), so the placed distance is
`D / (1 + z)` with `z = Vcmb / c`, the same comoving distance the Hubble-flow formula gives. It is under 3 % even at
Coma, and the src says so. UNGC distances are used as printed; their src says "UNGC gives no per-galaxy error; values
are rounded to 0.01 Mpc; Sec. 2 quotes 5–10 % for its TRGB, Cepheid and SN distances", and the card shows no interval.

#### 18.4.2 Choosing among a galaxy's distances

Candidates: every CF4 per-method modulus of the galaxy, and its UNGC distance. CF4's combined `DM` ("all
methodologies") is **not** a candidate: it averages measured and derived methods, so its evidence cannot be stated.
1. **Evidence class:** measured methods, then derived catalogue methods, then the Hubble flow (§18.4.4), then none.
2. **Within the class, a candidate with a published uncertainty beats one without** (so UNGC only fills gaps).
3. **The smallest fractional uncertainty** (`σ_D/D = 0.4605·σ_μ`).
4. **Catalogue order:** CF4, then UNGC.
5. A fixed method order for exact ties: maser, Cepheid, TRGB, SBF, horizontal branch, RR Lyrae, CMD, then SN Ia, TF, FP, SN II, the rest.

The others (at most 4) go to `alt_distances`, each with its reason ("not used: larger uncertainty than the Cepheid
distance", "not used: a derived method; a measured distance exists"). Example, M31: Cepheid 24.397 ± 0.066 is used;
TRGB 24.53 ± 0.10 and SBF 24.214 ± 0.080 are shown as not used.

#### 18.4.3 Method → evidence

| Method | Codes | `method` | `dist.tier` | Evidence |
|---|---|---|---|---|
| Maser | CF4 `DMmas` | `maser` (new) | `measured` | measured |
| Cepheid | CF4 `DMceph`, UNGC `Cep` | `cepheid` | `measured` | measured |
| TRGB | CF4 `DMtrgb`, UNGC `TRGB` | `trgb` | `measured` | measured |
| SBF | CF4 `DMsbf`, UNGC `SBF` | `sbf` | `measured` | measured |
| Horizontal branch, RR Lyrae, CMD fitting | UNGC `HB`, `RR`, `CMD` | `horizontal-branch`, `rr-lyrae`, `cmd` (new) | `measured` | measured |
| SN Ia | CF4 `DMsnIa` | `sn-ia` (new) | `inferred` | **derived** |
| Supernova (type not given) | UNGC `SN` (3 rows) | `supernova` (new) | `inferred` | derived |
| SN II, Tully–Fisher, fundamental plane | CF4 `DMsnII`, `DMtf`, `DMfp`; UNGC `TF`, `FP` | `sn-ii` (new), `tully-fisher`, `fundamental-plane` (new) | `inferred` | derived |
| Brightest stars, PNLF, group membership | UNGC `BS`, `PNLF`, `mem` | `brightest-stars`, `pnlf`, `group-member` (new) | `inferred` | derived |
| Hubble flow | §18.4.4 | `redshift` | `inferred` | derived |
| UNGC `h`, `h′` (Hubble law at H0 = 73), `txt` ("texture of objects indicating their likely proximity") | — | not used | — | our own Hubble flow, else direction-only |
| UNGC `geom` | the Milky Way row only | not used (override) | — | — |

**Where SN Ia sits, and why.** A type Ia supernova is a standardisable candle: its peak brightness is corrected by an
empirical light-curve relation, and the scale is tied to Cepheid and TRGB hosts (CF4 takes "the grouped SN Ia sample"
as the reference of its method merge, §10.1, and puts the ensemble on an absolute scale through TRGB and Cepheid
galaxies, §10.2). Its per-galaxy precision can match TRGB, but its placement rests on a relation with real assumptions,
which is §3's definition of `derived`. SBF is also calibrated on Cepheid/TRGB galaxies; it stays `measured` as the
Phase 3 checklist says (its calibration is a colour-dependent zero point rather than a standardisation of an event).

**Validator:** a `fixed` distance whose method is in `DERIVED_METHODS` (`redshift`, `tully-fisher`,
`fundamental-plane`, `sn-ia`, `sn-ii`, `supernova`, `brightest-stars`, `pnlf`, `group-member`) may not carry tier
`measured` or `catalogue`, so a Hubble-flow or TF distance can never be shown as measured (§18.9).

#### 18.4.4 Hubble-flow distances

For a galaxy with no catalogue distance and a velocity (OpenNGC `RadVel`, or UNGC `HRV`):
1. **CMB frame.** `v_CMB = v_helio + 369.82 km/s · cos θ`, θ the angle to the solar dipole apex `(l, b) = (264.021°,
   48.253°)` (Planck 2018 I, A&A 641, A1, Table 2 "Planck 2018" row and §2.1: "v = (369.82 ± 0.11) km/s"). In ICRS
   the apex is (167.94°, −6.94°). Stored as `props.v_cmb` (`inferred`).
2. **Threshold.** `v_CMB < 1000 km/s` → no distance: direction-only (§17.5). This covers every blueshifted Local
   Group member without a catalogue distance. (Q3.)
3. **Distance.** `z = v_CMB / c`; `D = (c z / H0)·(1 − (1 + q0) z / 2)`, the comoving distance to second order, with
   `q0 = Ωm/2 − ΩΛ = −0.595` from the `Ωm = 0.27`, `ΩΛ = 0.73` Cosmicflows-4 assumes (its Appendix, Table 4 notes).
   The correction is 3.4 % at the catalogue's highest redshift (z ≈ 0.17).
4. **H0 = 74.6 km/s/Mpc**, Cosmicflows-4's own value: "compatible with a value of the Hubble constant of H0 = 74.6
   km/s/Mpc with the small statistical error of ±0.8 km/s/Mpc but a large potential systematic error of ~3
   km/s/Mpc" (Tully et al. 2023, abstract). Same scale as the catalogue distances shown beside them. Riess et al.
   2022's 73.04 ± 1.04 is 2 % lower; Planck 2018 VI's 67.36 ± 0.54 (Table 2, TT,TE,EE+lowE+lensing) would put every
   Hubble-flow galaxy about 11 % farther, and the card says so. (Q2.)
5. **Interval** (changed at approval, §18.18 item 2). `σ_D/D = σ_v / v_CMB` with `σ_v = 300 km/s` ("The distribution of
   peculiar velocities with well-constrained distances is approximated by a Gaussian distribution with standard
   deviation 300 km/s", CF4 §13), or a cluster's dispersion inside the rich clusters of §18.4.6. H0 adds nothing: the
   CF4 distances beside them do not include it either. That is 30 % at the threshold and 8.5 % at 3,500 km/s.
6. `method: redshift`, `dist.tier: inferred`, `evidence: derived` (hollow marker, dashed outline). The src names the
   velocity, the frame, H0 and σ_v.

**Changed at approval (§18.18 items 3 and 6):** galaxies in rich nearby clusters take the cluster's CF4 group distance
(§18.4.6), and Local Group galaxies have two more distance sources: the curated Magellanic Clouds and McConnachie 2012
(§18.4.7).

#### 18.4.6 Rich nearby clusters (added at approval, §18.18 item 3)

Inside a rich cluster a galaxy's velocity is mostly its motion within the cluster, so a Hubble-flow distance would
smear the cluster into a streak along the line of sight with an interval that understates the error. The research
run counted Hubble-flow candidates (no catalogue distance, v_CMB ≥ 1000 km/s): **147 within 8° of M87 below 3000 km/s**,
41 within 3° of Coma, 19 within 2° of Perseus, 13 near Centaurus, 13 near Abell 1367 and Hercules each, 9 within 4° of
Fornax, 6 near Hydra.

**Rule** (`backend/data/sources/galaxies/clusters.json`, every number with `src`/`where`): a galaxy that would get a
Hubble-flow distance is a **member** when it lies within the cluster's cited radius of the centre galaxy on the sky
and its heliocentric velocity is within 3σ of the CF4 group's heliocentric velocity `Vh` (3σ as Colless & Dunn 1996
clipped Coma). A member is placed at the **CF4 group distance** (the `groups` table's `DMzp ± e_DMzp`, converted as in
§18.4.1), `method: group-member`, tier `inferred`, `evidence: derived`, with the interval widened in quadrature by the
cluster's radius along the line of sight. The card says: "Placed at the distance of the Virgo cluster (Cosmicflows-4
group 41220), because its velocity mostly reflects its motion inside the cluster."

| Cluster | Centre | CF4 group (1PGC, DMzp, D) | σ (km/s) | Radius |
|---|---|---|---|---|
| Virgo | M87 | 41220, 31.048 ± 0.008, 16.2 Mpc | 638 ± 35 (Kashibadze et al. 2020, A&A 635, A135, cluster-parameter table) | 6° = 1.7 Mpc, the virial radius (same, Sect. 1) |
| Fornax | NGC 1399 | 13418, 31.468 ± 0.013, 19.7 Mpc | 374 ± 26 (Drinkwater et al. 2001, ApJ 548, L139, Sect. 3) | 0.7 Mpc virial radius at their 20 Mpc → 2.005° |
| Coma | NGC 4874 | 44715, 34.891 ± 0.025, 95.1 Mpc | 1038 ± 60 (Colless & Dunn 1996, ApJ 458, 435, Sect. 3.1) | 97′ = 2.9 Mpc (Łokas & Mamon 2003, MNRAS 343, 401, Sect. 5) |
| Perseus | NGC 1275 | 12429, 34.185 ± 0.036, 68.7 Mpc | 1163 ± 49 (Meusinger et al. 2020, A&A 640, A30, Table 2) | R_vir,200 2.8 Mpc at their 74 Mpc → 2.168° |

The CF4 `groups` table (`J/ApJ/944/94/groups`, 38,053 rows; columns `1PGC, Ngal, DMzp, e_DMzp, Vh, V3k`) joins the
snapshot: the same catalogue, so still two distance catalogues. Centaurus, Abell 1367, Hercules and Hydra are left
out: no cited radius was found for Centaurus, and the others were not researched; their candidates keep the 300 km/s
floor. **Phase 4 change (§19.5, §19.6):** the four join with cited radii, and galaxies with only a TF/FP distance take
their CF4 group's distance when it is more precise. Galaxies with their own catalogue distance are never moved. The build report counts and lists the members.

#### 18.4.7 The Local Group (added at approval, §18.18 item 6)

UNGC's 0.01 Mpc rounding is too coarse for Milky Way satellites (the SMC at 0.06 Mpc, Sgr dSph at 0.02 Mpc instead
of about 26 kpc), so two more sources join, **for the Local Group only** (an approved exception to "at most two"):
- **The curated Magellanic Clouds** (`local_group_curated.json`): the LMC at 49.59 ± 0.09 (stat) ± 0.54 (sys) kpc
  (Pietrzyński et al. 2019, Nature 567, 200, abstract) and the SMC at 62.44 ± 0.47 ± 0.81 kpc (Graczyk et al. 2020,
  ApJ 904, 13, abstract), errors in quadrature, `method: eclipsing-binary` (new, measured). They win over every
  catalogue value, which go to `alt_distances`.
- **McConnachie 2012** (AJ 144, 4; arXiv:1204.1562; VizieR `J/AJ/144/4/catalog`, 102 rows, checked 2026-11-19 on the
  CfA mirror; VizieR terms). "All distance moduli are based on resolved stellar population analysis (generally
  Cepheid, RR Lyrae or TRGB measurements, but also horizontal branch level and main-sequence fitting)" (the column notes of its position-and-distance table), so
  `method: resolved-stars` (new, measured), with its asymmetric modulus errors. Only rows associated with the Milky
  Way, M31 or the Local Group (`n_Name` containing G, A or L: 75 rows, 70 usable) are used, not the nearby neighbours (N), and not
  rows whose modulus is flagged (`u_(m-M)` non-blank: Canis Major, Pisces II, Triangulum, Andromeda XXII) or the
  Milky Way row. Rows are matched to
  OpenNGC/UNGC records by name (also `OName`) and then position (≤ 3′); the report lists every pair. A McConnachie
  distance is an ordinary candidate in §18.4.2 (catalogue order CF4, McConnachie, UNGC), so it wins wherever it has
  the smaller fractional error and always over UNGC's error-less values. Expected: Sgr dSph at 26 kpc, Draco and Ursa
  Minor at 76 kpc.

#### 18.4.5 Expected counts (research run on the 2026-11-19 snapshot; the build report gives the final ones)

| | OpenNGC galaxies (10,791) | UNGC-only (651) |
|---|---|---|
| measured | ~592 (CF4 ~575: by first-ranked method maser 4, Cepheid 65, TRGB 105, SBF 401; UNGC ~17) | ~224 (TRGB 197, HB 14, SBF 5, CMD 5, RR 3) before CF4 positional joins |
| derived, catalogue | ~3,400 (CF4 ~3,369: SN Ia 195, TF 2,107, FP 1,053, SN II 16; UNGC ~33) | ~325 (group membership 149, TF 146, brightest stars 29, FP 1) |
| derived, Hubble flow | ~5,930 | a few (UNGC requires V_LG < 600 km/s) |
| direction-only | ~864 (752 without a velocity, 112 below 1000 km/s) | up to ~102 (`h` 80, `h′` 4, `txt` 18) |

At a 3000 km/s threshold the Hubble-flow count drops to ~4,984 and direction-only rises to ~1,810.

### 18.5 The `cosmos` level

#### 18.5.1 The table

```js
{ name: 'galaxy', unit: 'pc',  perPc: 1,    enterPc: 0,   leavePc: 0,   hosted: false,
  range: { min: 0.01, max: 1e8, speed: 2 },    autoPc: { min: 1e-12, max: 1e8 }, fov: null, near: 1e-9, far: 1e9 },
{ name: 'cosmos', unit: 'Mpc', perPc: 1e-6, enterPc: 6e4, leavePc: 4e4, hosted: false,
  range: { min: 1e-6, max: 100, speed: 0.01 }, autoPc: { min: 1e-12, max: 1e8 }, fov: null, near: 1e-9, far: 1e5 },
```
- **Why the galaxy row changes.** `range.max` (1e4 pc/s manual) and `autoPc.max` (100 pc/s auto) are speed caps. At
  100 pc/s the auto-throttle needs ten minutes to reach 60 kpc once it has left the stars. Both rise to 1e8 pc/s (100
  Mpc/s), the same as `cosmos`, so the speed is **the same function of the scene on both sides of the switch**. Inside
  the star field nothing changes: there the throttle × distance to the nearest star (about 1 pc/s) is far below either cap.
- **Auto-throttle surfaces.** `_nearBody` gains galaxies (centre distance minus `size.radius`, heading-weighted as
  stars are) and the Milky Way (its illustrative disc extent), in both unhosted frames. Stars count only while
  `galaxyFade > 0`. Targets, checked in the browser: with throttle 1/s, free flight from the Sun passes 60 kpc within
  about 10 s, and reaches Virgo within about 20 s (`ln(16.9 Mpc / 50 kpc)` ≈ 6 e-folds of approach).
- **Autopilot.** Unchanged: trips already run in world parsecs, and `Autopilot.start` lasts `2.5 + 0.6·log10(D/stop)`
  s, clamped to 8 s. Sun → M87, stopping 3 radii out (52 kpc), is 2.5 + 0.6·log10(16.9e6/5.2e4) ≈ 4.0 s plus the
  0.8 s turn. `suggestSpeed`'s hard-coded `hi = 100·unitsPerPc` becomes the level's `autoPc.max`, so arriving at a
  galaxy gives a speed that suits it.
- **The renderer's frame switch** (`_onFrameChange`) becomes generic: the manual speed scales by `to.perPc/from.perPc`
  and is clamped to the new range; `_system()` runs only when the new level is hosted (today a cosmos → galaxy
  'enter' would call it with no host).

#### 18.5.2 HUD units

One formatter in `scene3d-format.js`, chosen by value, not by frame, so nothing jumps at the switch:
`fmtDistPc(pc)` → AU below 0.02 pc (as now), "350 pc · 1,140 ly", "49.4 kpc · 161,000 ly", "16.9 Mpc · 55.0 million
ly"; `fmtSpeedPc(pcPerS)` likewise (pc/s, kpc/s, Mpc/s, plus the ×c figure). The where-line reads "In TRAPPIST-1's
system" / "Interstellar · 8.3 kpc from the Sun" / "Intergalactic · 16.9 Mpc from the Sun".

#### 18.5.3 Renderer audit

`scene3d.js` has about 25 `frame === 'galaxy'` / `!== 'galaxy'` tests. Each becomes one of:
- **stars and the Gaia patch** (star buffer, star picking and labels, cone outline, intro / reveal / snapshot /
  flatten, `_brightest`'s star scan): `galaxy` only;
- **objects** (billboards, markers, groups, lensing, picking, labels, credits, "Go there"): every unhosted level,
  through a new `F.isHosted(frame)`.

This is a mechanical audit of conditions, not a restructure. If it turns out to need one, I stop and ask.

#### 18.5.4 What is drawn where

`galaxyFade(cam) = 1 − smoothstep(2e4, 4e4, dSun_pc)`, pure, in `scene3d-objects.js`.

| Population | System | Galaxy | Cosmos |
|---|---|---|---|
| Gaia and XHIP stars, the Milky Way glow, the cone outline | as now | brightness × `galaxyFade` (the glow is already ≈ 0 there) | not drawn |
| Clusters, nebulae, exoplanets, stellar-mass black holes, solar markers | as now | alpha × `galaxyFade`; not labelled or picked below 0.25 | not drawn |
| Galaxies (placed and direction-only) | — | drawn | drawn, identically |
| `gal:milky_way` billboard | — | alpha × (1 − `galaxyFade`) | drawn |
| Supermassive black holes (Sgr A* included) | — | drawn (rule §18.8.3) | drawn |

The rule is general: **every record without a `cosmos` renderer fades with `galaxyFade`**, so nothing is drawn in the
galaxy frame beyond 40 kpc that `cosmos` would not draw. The exposure target multiplies the star intensities it scans by
`galaxyFade`, so it reaches `cosmos`'s value (no stars in view: `exposureFor(0) = 1`) before the switch.

Direction-only galaxies get their own fade scale: `skyFade` becomes per kind (`spec.skyFadePc`, nebulae 800 pc as now,
galaxies 1e5 pc). A galaxy without a distance is still roughly where the Sun sees it until the camera has moved a
good fraction of a megaparsec; 100 kpc from the Sun such a galaxy is at half strength and stops being pickable at
about 170 kpc.

#### 18.5.5 The Magellanic Clouds at the boundary

**Changed at approval (§18.18 item 6): the Clouds take their curated eclipsing-binary distances.**
- **LMC** (`ongc:ESO056-115`, UNGC `LMC` merged by override): Pietrzyński et al. 2019, 49.59 ± 0.09 (stat) ± 0.54
  (sys) kpc → **49.59 ± 0.55 kpc** (49.04–50.14). Its 646′ major axis makes its disc radius 4.7 kpc, so it spans about
  44.9–54.3 kpc from the Sun: **entirely inside the 40–60 kpc hysteresis band**. A camera near it can be in either
  frame, depending on where it came from. CF4's Cepheid 49.4 kpc is shown as not used.
- **SMC** (`ongc:NGC0292`): Graczyk et al. 2020, 62.44 ± 0.47 ± 0.81 kpc → **62.44 ± 0.94 kpc** (61.50–63.38); its
  300′ major axis gives a radius of 2.7 kpc, so it spans about 59.7–65.2 kpc. Its centre is beyond the 60 kpc entry
  line and its near edge just inside it: the cloud straddles the line where the camera enters `cosmos`. CF4's Cepheid
  63.9 kpc is shown as not used.
- UNGC's rounded 0.05 and 0.06 Mpc are never used for them.

Why crossing the boundary cannot make them flicker or jump:
1. Their placement is `galPc` in doubles, and both frames reach the screen through `relFromCam` (pc × `perPc` minus
   the camera position); the projected position differs only by rounding (< 1e-9 px).
2. `galaxyItem` and `lensingItems` take frame units and divide by `unitsPerPc(cam)` wherever a physical scale enters,
   so every size, alpha and fade is frame-independent. No term reads `cam.frame`.
3. Everything that differs between the frames is gone before the switch: `galaxyFade` is 0 beyond 40 kpc, and the
   Milky Way billboard is at full strength there in both.
4. Speed, exposure and HUD text are continuous (§18.5.1, §18.5.2, §18.5.4).
5. `stepFrame`'s hysteresis is unchanged: out at 60 kpc, back at 40, never flapping.

A test drives the camera along a path through both Clouds and back across the band, in both frames, and asserts
identical item lists, screen positions, alphas, labels and pick results (§18.14).

#### 18.5.6 The frames test and float32

- The existing three-level test now runs on the **real** `LEVELS` too: enter at 60 kpc, leave at 40, no flapping at 59
  or 50 kpc, velocity scaled by 1e-6, and `worldPc` preserved to 1e-9 relative across system → galaxy → cosmos →
  galaxy. Old exports (`ENTER_PC`, `rangeOf`, …) keep their names; the asserted galaxy `range`/`autoPc` values change.
- **No static float32 buffer holds Mpc coordinates.** Galaxies, the Milky Way, SMBH markers and their billboards are
  camera-relative doubles cast to float32 per frame, so the error is relative to the distance from the camera
  (6e-8 · 16.9 Mpc ≈ 1 pc at Virgo seen from the Sun, far below a pixel). The galaxy-frame star buffer (pc) is drawn
  only while `galaxyFade > 0`, at most 40 kpc out, where float32 gives 2.4e-3 pc, or 2.4e-7 rad for stars ≥ 10 kpc
  away. A test checks `relFromCam` at 16.9 Mpc for a body 1 kpc from the camera: the float32 cast keeps it to 1e-6.

### 18.6 Renderers

#### 18.6.1 Galaxy billboard (`billboard: 'galaxy'`, new pure module `scene3d-galaxy.js`)

**Geometry (reusing §17.6.1).** The projected-ellipsoid core of `scene3d-nebula.js` is exported as
`projectAxes(c, [A, B, C], project)` → screen covariance, semi-axes, angle, `inside`. Galaxies call it with:
- `A = M̂ · r`, the major axis, `r = D·tan(major/2)` (or `INF_PC·tan(major/2)` at infinity);
- **`B = r·(cos i · m̂ + s·sin i · û)`**, the disc's second axis tilted to the inclination `cos i = minor/major`;
  `s = ±1` from `hashUnit(id, 'tilt')`, because which side is nearer is not known;
- `C = n̂ · 0.1 r`, a disc thickness along the disc normal `n̂ = A × B / |A × B|` (spirals, S0, irregulars);
  ellipticals (`hubble` starting with `E`) use `B = m̂·r·minor/major` and `C = û·|B|`, the nebula depth rule.

Seen from the Sun, `û` projects to ~0, so **the ellipse is exactly the catalogue's major, minor and PA** (to 1e-6 in
the tests, as for nebulae). From elsewhere you see the disc at a plausible 3D tilt. The tilt sign, the thickness and
the elliptical depth are illustrative. The item also carries the **disc affine map** `(a, b)` (the screen images of
`A` and `B`), so the fragment shader can work in disc coordinates for arms and bars.

**Item** `{ id, look, hubble, seed, rel, screen, semiMajorPx, semiMinorPx, angle, affine, inside, alpha, fade,
skyFade, lineAlpha, markerAlpha, markerOnly, hollow, dashed, atInfinity, mode }`:
- `markerOnly`: semi-major under 3 px. Seen from the Sun in a 900 px tall view at a 60° field, M87's semi-major
  axis is 0.8 px (a marker) and M31's about 20 px.
- `fade = smoothstep(1, 3, dist / r)`, as for nebulae: the glow is full at 3 radii (where "Go there" stops) and gone
  inside.
- `hollow`/`dashed`: derived distance, or PA unknown (dashed circle of radius major/2, §17.6.1).

**Brightness (illustrative):** `alpha = clamp(0.35·10^(−0.4(SB − 22.5)), 0.04, 0.6)` with `SB` = `SurfBr`. Without
`SurfBr`, SB comes from B and the ellipse as for nebulae, converted to mag/arcsec² (+8.89); else 0.1. Surface
brightness does not depend on distance, so neither does the glow. Times `skyFade` at infinity, `fade` when placed.

**Look** (fragment shader `galaxy`, additive, drawn after the dark-nebula pass and before stars; colours and profiles
are illustrative, not data):

| Hubble type (first letters) | Bulge share | Disc | Extras | Colour |
|---|---|---|---|---|
| `E` | 1 | — | — | warm |
| `S0`, `SA0`, `SB0` | 0.6 | smooth exponential | — | warm |
| `Sa` … `Sd`, `SA*`, `SAB*` | 0.45 / 0.3 / 0.15 / 0.05 | exponential | 2-arm log spiral in disc coordinates, pitch 10° (Sa) to 25° (Sd), noise | warm bulge, blue-white disc |
| `SB*` | as the letter after `SB` | as above | a bar along disc azimuth `hashUnit(id, 'bar')·180°` | as above |
| `I`, `IB`, `Sm`, `Im`, unknown | 0 | clumpy exponential | fbm clumps | blue |
| `GPair`, `GTrpl`, `GGroup` | — | 2 or 3 soft blobs inside the ellipse | — | white |

Edge-on (`|det(a, b)|` small against the thickness) falls back to the covariance profile with a dark mid-plane lane.

**Evidence view** (`mode: outline`): the §16.10 / §17.6.2 ring at ρ = 1 of the projected ellipse, solid for a
measured distance, dashed for a derived one or an unknown PA, plus the centre marker. No glow, no colour.

#### 18.6.2 Registry spec `galaxy`

| Field | Value |
|---|---|
| `layer`, `noun` | `galaxies` ("Galaxies", group `beyond`), `['galaxy', 'galaxies']` |
| `frames` | `{ galaxy: 'billboard', cosmos: 'billboard' }`; `billboard: (o) => o.render.style === 'milky_way' ? 'milky_way' : 'galaxy'` |
| `galaxyScope` | `'sky'`: the server sends the cone plus the context set (§18.11) |
| `skyFadePc` | 1e5 |
| `pick` | `{ priority: 27, marker: 18 }`, centre only, like nebulae |
| `label` | `key: (o) => (curated or common name ? 0 : 1000) + (render.mag ?? 30)`, max 12 |
| `go` | `'fly-galaxy'`, `arrivePc = 3 × size.radius`; `'look'` when direction-only |
| `card` | Type; Morphology; Distance (value, method in words with its catalogue, tier) or "unknown · drawn on the sky as seen from the Sun"; **Other distances · not used** (one row each from `alt_distances`, with the reason); Velocity (heliocentric, redshift; CMB-frame for Hubble-flow ones); Angular size ("178′ × 70′, PA 35°"); Diameter (inferred, placed only); B magnitude; Surface brightness; **Black holes · 1** (child list from `parent`, §18.8.3); From you (placed only); Look ("illustrative, generated from its type and brightness"; dropped in the Evidence view); Data ("OpenNGC (Mattia Verga), CC BY-SA 4.0", plus "Cosmicflows-4 (Tully et al. 2023)" or "UNGC (Karachentsev et al. 2013)" when its distance came from one). Notes: a Hubble-flow note ("From its velocity with H0 = 74.6 km/s/Mpc and a 300 km/s allowance for its own motion; Planck's H0 would put it 11 % farther."), direction-only, PA unknown, a missing UNGC uncertainty. |

#### 18.6.3 Picking, labels and the HUD

Galaxy entries feed `pickObjects` and `labelCandidates` like nebulae (direction-only ones skipped below
`SKY_PICK_MIN`). The HUD's `beyond` count picks the new kind up with no edit: "463 galaxies (12 direction only)".

### 18.7 The Milky Way (`gal:milky_way`)

A curated record in the `galaxies` dataset, built from `milky_way.json`, always in the `sky` tile.

| Field | Value | Source (`src`, `where`) | Tier |
|---|---|---|---|
| `position` | `fixed`, ra 266.4168371, dec −29.0078106, epoch 2000, `method: orbit-fit`, `dist` 8277 (8268–8286) pc | **copied by the build from `bh:Sgr A*`** in `black_holes.json` (GRAVITY 2022, A&A 657, L12, Sec. 4; Reid & Brunthaler 2004/2020); never typed twice | `measured` |
| `props.ngp_ra`, `props.ngp_dec` | 192.85948°, +27.12825° | Hipparcos and Tycho Catalogues, ESA SP-1200 Vol. 1 §1.5.3, eq. 1.5.9 ("to be regarded as exact quantities") | `catalogue` |
| `props.l_node` | 32.93192° | same, eq. 1.5.10 | `catalogue` |
| `props.thin_disc_scale_length` | 2600 ± 500 pc | Bland-Hawthorn & Gerhard 2016, ARA&A 54, 529 (arXiv:1602.07702), §5.1 margin box "Rt" | `measured` |
| `props.thin_disc_scale_height` | 300 ± 50 pc | same, "zt" at R0 | `measured` |
| `props.thick_disc_scale_length`, `props.thick_disc_scale_height` | 2000 ± 200 pc, 900 ± 180 pc | same, "RT", "zT" | `measured` |
| `props.bar_half_length` | 5000 ± 200 pc | same, §4.3 "Rlb" | `measured` |
| `props.bar_angle` | 27 ± 2° | same, §4.2: "The near side of the b/p bulge has its major axis in the first Galactic quadrant (0° < l < 90°). The bar angle between major axis and the Sun-Galactic center line … is φbp = 27° ± 2°" (the long bar: 28°–33°, §4.3) | `measured` |
| `props.stellar_mass` | 5 ± 1 × 10¹⁰ M☉ | same, §6.4 | `measured` |
| `props.sun_height` | 25 ± 5 pc | same, §3.3 (z0, Jurić et al. 2008) | `measured` |
| `size` | `radius: null`, `angular: null` | BHG16 §5.5: "there is no strong evidence for a truncation to date" | — |
| `render.style` | `milky_way` | | |
| `evidence` | `measured` (the centre) | | |

- **Disc plane.** The normal is the north Galactic pole of the ICRS definition, through Sgr A*. That convention puts
  Sgr A* at b = −0.046°, so the drawn plane passes about 7 pc below the Sun; the card gives the measured z0 = 25 ± 5 pc
  beside it and calls the plane a convention.
- **Look** (`billboard: 'milky_way'`, illustrative): the same `projectAxes` with the true axes `A` = disc radius along
  the GC → (l = 90°) direction, `B` = disc radius along the GC → Sun direction, `C` = 300 pc along the pole. The
  profile is the thin-disc exponential to 6 scale lengths (15.6 kpc), with a 5.0 kpc bar at φ = 27° (its near end at
  positive l), a bulge, and illustrative arms; all of it is illustrative, the sizes are measured. Alpha × (1 −
  `galaxyFade`), so it appears between 20 and 40 kpc as the stars fade.
- **Evidence view:** a solid marker at the centre, nothing else.
- **Card:** "Milky Way · our Galaxy". Rows: centre distance R0 (with GRAVITY's citation and "the same value Sgr A*'s
  card shows"), plane (the NGP and node, "IAU convention"), Sun's height, disc and thick-disc scale lengths and
  heights, bar, stellar mass, Black holes · 1 (Sgr A*), From you, Look ("illustrative: a generic barred spiral drawn
  to the measured sizes"), Data. The measured rows and the look row are visibly separate (the look row is the one the
  Evidence view drops).
- **"Go there":** a flight to a point 60 kpc from the centre along the north pole: a face-on view, ending in `cosmos`.
- **Sgr A\*:** its `parent` becomes `gal:milky_way` in `black_holes.json` (§17.8's one-line change). A test asserts
  the Milky Way's `position.dist` and Sgr A*'s are equal, field for field.

### 18.8 Supermassive black holes (`smbh-curated`; changed at approval, §18.18 item 1)

#### 18.8.1 The list

Chosen for a direct mass (stellar or gas dynamics, a maser disc, or the EHT shadow), a host in OpenNGC with a
catalogue distance, and a spread of types and distances. Every number below was re-read in the paper on 2026-11-19.

| Id (name) | Host | Mass as published (assumed D) | Method, paper and location | Why |
|---|---|---|---|---|
| `bh:M87*` | `ongc:NGC4486` | 6.5 ± 0.2 (stat) ± 0.7 (sys) × 10⁹ M☉ (D = 16.8 +0.8/−0.7 Mpc) | EHT shadow; EHT Collaboration 2019, ApJL 875, L6 (Paper VI, arXiv:1906.11243), abstract, §9.2 and Table 7; distance §8.1 / Table 9 (TRGB + 2 SBF) | the first imaged black hole |
| `bh:NGC 4258*` | `ongc:NGC4258` | 3.98 ± 0.04 × 10⁷ M☉ (D = 7.576 ± 0.082 ± 0.076 Mpc) | maser disc; Reid, Pesce & Riess 2019, ApJL 886, L27 (arXiv:1908.05625), Table 2 and abstract | the geometric anchor of the distance ladder |
| `bh:M31*` | `ongc:NGC0224` | 1.4 × 10⁸ M☉, 1σ range 1.1–2.3 × 10⁸ (D not stated) | stellar dynamics (P3 disc); Bender et al. 2005, ApJ 631, 280 (astro-ph/0509839), abstract and §5 | the nearest large galaxy |
| `bh:M32*` | `ongc:NGC0221` | 2.4 ± 1.0 × 10⁶ M☉ (D = 0.79 Mpc) | stellar dynamics; van den Bosch & de Zeeuw 2010, MNRAS 401, 1770 (arXiv:0910.0844), §3.1.2 and §3.1 | a small one, next to M31 |
| `bh:Cen A*` | `ongc:NGC5128` | 5.5 ± 3.0 × 10⁷ M☉, **3σ** (D = 3.5 Mpc) | stellar dynamics; Cappellari et al. 2009, MNRAS 394, 660 (arXiv:0812.1000), abstract and §2 | the nearest radio galaxy |
| `bh:M81*` | `ongc:NGC3031` | 7.0 +2/−1 × 10⁷ M☉ (D = 3.63 Mpc) | gas dynamics; Devereux et al. 2003, AJ 125, 1226 (doi:10.1086/367595; no arXiv version), abstract and §4, distance §3 | a nearby spiral, low-luminosity AGN |
| `bh:M104*` | `ongc:NGC4594` | 6.6 ± 0.4 × 10⁸ M☉ (D = 9.8 Mpc) | stellar dynamics; Jardel et al. 2011, ApJ 739, 21 (arXiv:1107.1238), abstract and §1 | the Sombrero |
| `bh:NGC 4889*` | `ongc:NGC4889` | 2.1 × 10¹⁰ M☉, 68 % 0.55–3.7 × 10¹⁰ (D = 103.2 Mpc, H0 = 70) | stellar dynamics; McConnell et al. 2011, Nature 480, 215 (arXiv:1112.1078), Supplementary Table 4 | one of the most massive known; a **derived** host distance (FP) |

Left out: NGC 1068 (its maser disc is sub-Keplerian, the two papers give 8.0 ± 0.3 × 10⁶ and ~1 × 10⁷ M☉, and it has
no catalogue distance: it would be direction-only); Circinus, UGC 3789 and other maser hosts, which are not in OpenNGC.

Two paper details are kept in the curated file and the card: Cappellari's interval is 3σ (stored as 1σ = 1.0 × 10⁷,
src "the paper's 3σ ± 3.0, divided by 3"); McConnell's main text gives 0.6–3.7 × 10¹⁰ and the supplementary table
0.55–3.7 × 10¹⁰ (the table is used, with the difference noted).

#### 18.8.2 One distance per system (Q5)

- **The galaxy's adopted distance wins**, for the black hole too. The build copies the host galaxy's `ra`, `dec`,
  `dist`, `method` and evidence into the black-hole record (src "the distance of its host galaxy ongc:NGC4486
  (Cosmicflows-4 SBF)"), and `--check` fails when they drift apart. A frontend test asserts the two are placed at the
  same point.
- **The paper's distance is shown as "not used"**, as `props.dist_published` with the reason: "the mass paper assumed
  16.8 Mpc; the galaxy's catalogue distance is used so the black hole sits at its galaxy's centre". For the two
  papers that *measured* their distance (NGC 4258's maser, and EHT's adopted TRGB + SBF), the agreement is shown too:
  7.586 against 7.576 Mpc, 16.86 against 16.8 Mpc.
- **Dynamical masses scale with the assumed distance** (each paper says so: "The value of the black-hole mass scales
  linearly with assumed distance", Gebhardt et al. 2011 §2; "Black hole mass scales as M• ∝ D", Jardel et al. 2011
  §1; "lengths and masses scale as D", Cappellari et al. 2009 fn. 2; EHT's θg = GM/Dc² is a mass-to-distance ratio).
  So `props.mass` is the published mass × `D_adopted / D_assumed`, and `props.mass_published` keeps the paper's value.
  The tier stays `measured` when the adopted distance is measured, and becomes `inferred` when it is derived (NGC
  4889*).
- **M31\***: Bender et al. 2005 state no assumed distance (a scale of 3.8 pc per arcsec can be worked out, but it is
  not a quote), so its mass is **not rescaled**, and the card says why.

Resulting placements (CF4 moduli, research run): M87 16.86 (16.55–17.17) Mpc, SBF; NGC 4258 7.586 (7.482–7.691) Mpc,
maser; M31 757.5 (734.9–780.9) kpc, Cepheid; M32 776.3 (772.7–779.8) kpc, TRGB; Cen A 3.597 (3.532–3.664) Mpc, TRGB;
M104 9.120 (8.790–9.462) Mpc, TRGB; NGC 4889 106.0 (85.7–131.0) Mpc before the 1/(1+z) step, FP (derived); M81 is not in
CF4, so UNGC's Cepheid 3.63 Mpc (no uncertainty given). M87*'s mass becomes 6.5 ± 0.7 × 10⁹ M☉ (×1.003).

#### 18.8.3 Records, frames and visibility

- `kind: black_hole`, `host: null`, `parent: <galaxy id>`, `position: fixed` (copied, above), `size.radius` = r_s
  (inferred, §17.8), `props`: `mass`, `mass_published`, `dist_published`, `type: "supermassive"`, `state` (e.g.
  "low-luminosity accretion" for M87*, "active nucleus" only where the paper says so), `render.style: "lensing"`.
  M87* also gets `props.ring_diameter`: 42 ± 3 μas, written as 4.2 ± 0.3 × 10⁻⁵ arcsec (EHT Paper I, arXiv:1906.11238,
  abstract), tier `measured`: the one black hole whose size on the sky is itself measured.
- **The SMBHs and Sgr A\* go in a `sky` tile of `bh-curated`**, so a galaxy of the context set always arrives with its
  black hole. Stellar-mass black holes stay cone-only.
- **Frames:** `black_hole` gains `cosmos: (o) => supermassive(o) ? 'lensing' : null`; stellar-mass ones fade with
  `galaxyFade` like every other population without a cosmos renderer.
- **Visibility rule** (pure, `smbhVisible(entry, items)`): an SMBH is drawn and pickable when it is `in_cone`
  (Phase 2's behaviour, so Sgr A* in its cone looks exactly as today), **or** its parent galaxy's billboard item is
  `inside` or at least 40 px in semi-major axis, **or** it is selected. Otherwise it is listed on its galaxy's card
  ("Black holes · 1 · M87* · 6.5 × 10⁹ M☉"), from where it can be selected. So M87 from the Sun outside the M87 cone is
  one marker, and close up the black hole appears at its centre. For the Milky Way, "resolved" also needs the camera
  40 kpc or more from the Sun, so Sgr A* near the Sun keeps its Phase 2 cone rule.
- **Lensing at Mpc:** `lensingItems` already scales through frame units; the radius conversion goes through
  `unitsPerPc(cam)` so the Mpc frame needs no special case. From the Sun M87*'s shadow is about 1e-7 px, so it is always
  enlarged, and the card's existing note says by how much ("Drawn enlarged ×9e7: its shadow would be 1e-7 px from
  here.").
- **"Go there":** `fly-galaxy` to 2 pc, as Sgr A* does today.
- **Unchanged:** Sgr A*'s record except `parent`, and all stellar-mass records and companions byte for byte; the tests
  compare them with the Phase 2 fixtures.

### 18.9 Schema and validator changes

All additive; the schema stays at version 1.
1. `METHODS` += `maser`, `sn-ia`, `sn-ii`, `supernova`, `fundamental-plane`, `horizontal-branch`, `rr-lyrae`, `cmd`,
   `brightest-stars`, `pnlf`, `group-member`.
2. `DERIVED_METHODS` (§18.4.3): a `fixed` `dist` with such a method may not have tier `measured` or `catalogue`.
   `--check` on every existing dataset proves nothing already shipped breaks it.
3. `UNITS` += `km/s`, `mag/arcsec2`.
4. `RENDER_STYLES` += `milky_way`, allowed only on `kind: galaxy` and id `gal:milky_way`.
5. **`alt_distances`** (optional, records with a `fixed` position): a list of at most 4 `{method, dist, reason}`,
   `method` in `METHODS`, `dist` a numeric Quantity in pc or Mpc with `src`, `reason` a non-empty string; rule 2
   applies to each.
6. **Sky tiles** (`objects_static.py`, §6): `manifest.sky_tiles: ["sky"]` names tiles that every query returns
   whatever the cone, with `in_cone` set truthfully; their records are in no other tile; `verify_dataset` checks the
   hashes and that no id is in two tiles; `max_extent_deg` ignores them.
7. `/api/objects` gets Starlette's `GZipMiddleware` (part of FastAPI already; **no new dependency**) for responses over
   1 KB: a Virgo cone is about 0.6 MB of JSON and about a tenth of that compressed.
8. No change to `prefer_record` or `PREFER_RECORD_IDS`.

### 18.10 Evidence and tiers of every new field

| Field | Tier | Record evidence |
|---|---|---|
| galaxy direction | `catalogue` | `measured` when direction-only |
| CF4 / UNGC maser, Cepheid, TRGB, SBF, HB, RR Lyrae, CMD distance | `measured` | `measured` |
| CF4 / UNGC SN Ia, SN II, TF, FP; UNGC BS, PNLF, group membership | `inferred` | `derived` |
| Hubble-flow distance, `v_cmb` | `inferred` | `derived` |
| `alt_distances` entries | their own | — |
| `size.angular`, type, Hubble type, magnitudes, surface brightness, velocity, redshift | `catalogue` | — |
| galaxy `size.radius` | `inferred` | — |
| galaxy look, tilt sign, thickness, arms, bar azimuth | illustrative; card row `illustrative` | hidden in the Evidence view |
| Milky Way centre (= Sgr A*) | `measured` | `measured` |
| Milky Way plane (NGP, node) | `catalogue` (a definition) | — |
| Milky Way scale lengths, heights, bar, mass, z0 | `measured` | — |
| Milky Way look | illustrative; a marker in the Evidence view | — |
| SMBH placement | the host's | the host's |
| SMBH mass | `measured`, `inferred` when rescaled by a derived distance | — |
| `mass_published`, `dist_published` | `measured` (shown as not used) | — |
| M87* ring diameter | `measured` | — |

### 18.11 Layers, scope and the data budget

```js
registerLayer({ id: 'galaxies', label: 'Galaxies', group: 'beyond' });   // default on; the Milky Way and SMBHs follow their own layers
```
The Milky Way billboard belongs to `galaxies`; SMBHs to `blackHoles`. No sub-switches.

**Scope (Q4).** Three options:

| | What the client gets | Per request |
|---|---|---|
| Cone only (as nebulae) | the galaxies in the cone; flying out into `cosmos` from a cone that is not on a cluster shows nearly nothing | 3° cone: median under 10 records; Virgo 5°: 465 |
| Sky-wide | all ~11,440 records, every time | ~7 MB of JSON: no |
| **Cone + context set (recommended)** | the cone, plus every record with an adopted distance ≤ 3 Mpc (~118 from UNGC), B ≤ 10 (50), each SMBH host (8) and the Milky Way: ~150 after overlaps, in `tiles/sky.json` | ~150 KB of JSON, ~25 KB compressed, on top of the cone |

**Data budget.** The `galaxies` dataset is at most **7 MB** on disk (about 600 B a record with `src_table`,
`record_defaults` and at most 8 designations; for comparison `hr23-clusters` is 9.3 MB and `nea-exoplanets` 12 MB).
Its source snapshot is about 2.3 MB (OpenNGC copies 0.89 MB, CF4 1.28 MB, UNGC 0.07 MB). Tiles are `radec-bands` 10°
(§6); the Virgo tile is the largest at roughly 0.5 MB, read once and cached in memory. The build report prints the
real sizes. Over 8 MB, I trim the designation list first.

### 18.12 Gaia credit

The credit text is **"Credit: ESA/Gaia/DPAC"** everywhere (Phase 2's `bh-curated` manifest wrote "Credit: ESA, Gaia
DPAC"; it changes to the same string). ESA's licence page (checked 2026-11-19): "Gaia data are distributed under the CC
BY-NC 3.0 IGO license"; the DR3 credit page gives the acknowledgement for publications.
- **Credits line:** an entry "Stars: Gaia DR3 · Credit: ESA/Gaia/DPAC · CC BY-NC 3.0 IGO" whenever the star payload
  holds Gaia rows. It is a client-side item, since stars come from `/api/scene3d`, not `/api/objects`. Datasets
  carrying Gaia values add theirs through the existing generic path.
- **Star cards:** a `Data` row on every Gaia star ("Gaia DR3 · Credit: ESA/Gaia/DPAC · CC BY-NC 3.0 IGO"), and on
  star records holding Gaia values (the seven companions, NEA hosts with Gaia photometry).
- **Phase 1 data:** `nea-exoplanets`' manifest gains `credit: "NASA Exoplanet Archive; Gaia DR3 values: Credit:
  ESA/Gaia/DPAC"` and `licence_name: "CC BY-NC 3.0 IGO (Gaia DR3 values)"`, because its star records carry Gaia DR3
  ids, positions and G magnitudes from its Gaia side inputs. `hr23-clusters` gains `credit: "Hunt & Reffert 2024, from
  Gaia DR3 (Credit: ESA/Gaia/DPAC)"` with no licence name, because its values are the authors' derived ones. Both
  rebuilds change only the manifest; `--check` is re-baselined in the same commit.
- **`LICENSE`:** one factual sentence naming the folders whose Gaia DR3 values are CC BY-NC 3.0 IGO. What that means
  for the project's licence is Q1, not decided here.

### 18.13 Example records

Stored as `backend/tests/fixtures/objects/examples/*.json`; the build tests assert the built records equal them. The
numbers come from the snapshot rows quoted above; where the build's rounding differs in the last digit the fixture
follows the build and this section is updated in the same commit (§17.12 preamble).

**M31, the Andromeda Galaxy** (OpenNGC + UNGC; CF4 Cepheid: measured):
```json
{ "id": "ongc:NGC0224", "kind": "galaxy", "name": "Andromeda Galaxy",
  "designations": ["M 31", "NGC 224", "UGC 454", "PGC 2557", "MESSIER031"],
  "host": null, "parent": null,
  "position": { "model": "fixed", "ra": 10.6847917, "dec": 41.2690556, "epoch": 2000.0, "method": "cepheid", "tier": "catalogue",
    "dist": { "v": 0.75753, "lo": 0.73485, "hi": 0.78091, "unit": "Mpc", "src": "Cosmicflows-4 (Tully et al. 2023, ApJ 944, 94), table2 PGC 2557: DMceph 24.397 ± 0.066, converted by Space Maps", "tier": "measured" } },
  "alt_distances": [
    { "method": "trgb", "dist": { "v": 0.80538, "lo": 0.76913, "hi": 0.84333, "unit": "Mpc", "src": "Cosmicflows-4 table2: DMtrgb 24.53 ± 0.10", "tier": "measured" }, "reason": "not used: larger uncertainty than the Cepheid distance" },
    { "method": "sbf", "dist": { "v": 0.69631, "lo": 0.67112, "hi": 0.72244, "unit": "Mpc", "src": "Cosmicflows-4 table2: DMsbf 24.214 ± 0.080", "tier": "measured" }, "reason": "not used: larger uncertainty than the Cepheid distance" } ],
  "size": { "radius": { "v": 19597, "unit": "pc", "src": "half the catalogue major axis at the adopted distance", "tier": "inferred" },
    "angular": { "major": { "v": 177.83, "unit": "arcmin", "src": "OpenNGC v20260501", "tier": "catalogue" },
                 "minor": { "v": 69.66, "unit": "arcmin", "src": "OpenNGC v20260501", "tier": "catalogue" },
                 "pa": { "v": 35, "unit": "deg", "src": "OpenNGC v20260501", "tier": "catalogue" } } },
  "props": { "type": { "v": "Galaxy", "src": "OpenNGC v20260501 (G)", "tier": "catalogue" },
             "hubble": { "v": "Sb", "src": "OpenNGC v20260501", "tier": "catalogue" },
             "mag_b": { "v": 4.29, "unit": "mag", "src": "OpenNGC v20260501", "tier": "catalogue" },
             "mag_v": { "v": 3.44, "unit": "mag", "src": "OpenNGC v20260501", "tier": "catalogue" },
             "surface_brightness": { "v": 23.63, "unit": "mag/arcsec2", "src": "OpenNGC v20260501", "tier": "catalogue" },
             "v_helio": { "v": -300, "unit": "km/s", "src": "OpenNGC v20260501", "tier": "catalogue" },
             "redshift": { "v": -0.001, "src": "OpenNGC v20260501", "tier": "catalogue" } },
  "provenance": { "source": "static:galaxies", "dataset": "galaxies", "catalogue": "OpenNGC + UNGC (J/AJ/145/101) + Cosmicflows-4 (J/ApJ/944/94)", "version": "OpenNGC v20260501 (36cb178a)" },
  "evidence": "measured", "render": { "mag": 4.29 } }
```
(M31's distance is 757.5 kpc before the 1/(1+z) step; for a blueshifted galaxy the step uses `Vcmb` of the CF4 row and
is below 0.1 %, and the build's value goes into the fixture.)

**M87** (CF4 SBF: measured), only what differs in shape:
```json
{ "id": "ongc:NGC4486", "name": "Messier 87", "designations": ["M 87", "NGC 4486", "Virgo Galaxy", "UGC 7654", "PGC 41361"],
  "position": { "model": "fixed", "ra": 187.7059167, "dec": 12.3911111, "epoch": 2000.0, "method": "sbf", "tier": "catalogue",
    "dist": { "v": 16.858, "lo": 16.550, "hi": 17.171, "unit": "Mpc", "src": "Cosmicflows-4 table2 PGC 41361: DMsbf 31.134 ± 0.040, converted by Space Maps", "tier": "measured" } },
  "props": { "hubble": { "v": "E", "src": "OpenNGC v20260501", "tier": "catalogue" }, "v_helio": { "v": 1256, "unit": "km/s", "src": "OpenNGC v20260501", "tier": "catalogue" } },
  "evidence": "measured", "render": { "mag": 9.65 } }
```

**M87\*** (the host's distance, the EHT mass rescaled ×1.003):
```json
{ "id": "bh:M87*", "kind": "black_hole", "name": "M87*", "designations": ["M87*"],
  "host": null, "parent": "ongc:NGC4486",
  "position": { "model": "fixed", "ra": 187.7059167, "dec": 12.3911111, "epoch": 2000.0, "method": "sbf", "tier": "catalogue",
    "dist": { "v": 16.858, "lo": 16.550, "hi": 17.171, "unit": "Mpc", "src": "the distance of its host galaxy ongc:NGC4486 (Cosmicflows-4 SBF)", "tier": "measured" } },
  "size": { "radius": { "v": 1.926e10, "unit": "km", "src": "Schwarzschild radius from the mass (non-rotating)", "tier": "inferred" }, "angular": null },
  "props": {
    "mass": { "v": 6.52e9, "lo": 5.79e9, "hi": 7.25e9, "unit": "Msun", "src": "EHT Collaboration 2019, ApJL 875, L6 (arXiv:1906.11243), abstract: 6.5 ± 0.2 (stat) ± 0.7 (sys) × 10^9 at 16.8 Mpc, errors in quadrature, rescaled to 16.858 Mpc (M ∝ D)", "tier": "measured" },
    "mass_published": { "v": 6.5e9, "lo": 5.77e9, "hi": 7.23e9, "unit": "Msun", "src": "EHT 2019 Paper VI, at D = 16.8 Mpc", "tier": "measured" },
    "dist_published": { "v": 16.8, "lo": 16.1, "hi": 17.6, "unit": "Mpc", "src": "EHT 2019 Paper VI, §8.1 (TRGB + two SBF): not used, the galaxy's catalogue distance is used", "tier": "measured" },
    "ring_diameter": { "v": 4.2e-5, "lo": 3.9e-5, "hi": 4.5e-5, "unit": "arcsec", "src": "EHT Collaboration 2019, ApJL 875, L1 (arXiv:1906.11238), abstract: 42 ± 3 μas", "tier": "measured" },
    "type": { "v": "supermassive", "src": "curated", "tier": "catalogue" } },
  "provenance": { "source": "static:bh-curated", "dataset": "bh-curated", "catalogue": "Space Maps curated black holes", "version": "2" },
  "evidence": "measured", "render": { "style": "lensing" } }
```

**NGC 12** (no catalogue distance; Hubble flow: derived):
```json
{ "id": "ongc:NGC0012", "name": "NGC 12",
  "position": { "model": "fixed", "ra": 2.1864583, "dec": 4.6125278, "epoch": 2000.0, "method": "redshift", "tier": "catalogue",
    "dist": { "v": 47.18, "lo": 42.71, "hi": 51.64, "unit": "Mpc", "src": "Hubble flow: v_helio 3886 km/s (OpenNGC) → v_CMB 3527.7 km/s (Planck 2018 dipole), H0 = 74.6 ± 3.1 (Cosmicflows-4), q0 = −0.595, peculiar velocity 300 km/s (Cosmicflows-4 §13)", "tier": "inferred" } },
  "props": { "v_cmb": { "v": 3527.7, "unit": "km/s", "src": "v_helio + Planck 2018 solar dipole (369.82 km/s toward l 264.021°, b 48.253°)", "tier": "inferred" } },
  "evidence": "derived" }
```

**IC 47** (no velocity: direction-only), `"position": {"model": "fixed", "ra": 10.7292083, "dec": -13.7407222, "epoch":
2000.0, "tier": "catalogue", "dist": null}`, `"size": {"radius": null, …}`, `"evidence": "measured"`.

**And XVIII** (UNGC-only, TRGB with no published uncertainty):
`"id": "ungc:And XVIII"`, `"position": {"ra": 0.5604167, "dec": 45.0888889, "method": "trgb", "dist": {"v": 1.36,
"unit": "Mpc", "src": "UNGC (Karachentsev et al. 2013, J/AJ/145/101): Dist 1.36 Mpc, TRGB; no per-galaxy error given,
values rounded to 0.01 Mpc", "tier": "measured"}}`, size `major` 1.40′, `minor` 1.39′, `pa` null.

**The Milky Way:**
```json
{ "id": "gal:milky_way", "kind": "galaxy", "name": "Milky Way", "designations": ["Galaxy", "Milky Way (UNGC)"],
  "host": null, "parent": null,
  "position": { "model": "fixed", "ra": 266.4168371, "dec": -29.0078106, "epoch": 2000.0, "method": "orbit-fit",
    "dist": { "v": 8277, "lo": 8268, "hi": 8286, "unit": "pc", "src": "GRAVITY Collaboration 2022, A&A 657, L12 (arXiv:2112.07478), Sec. 4: R0 = 8277 ± 9 pc (statistical; systematic ≈ 30 pc)", "tier": "measured" } },
  "size": { "radius": null, "angular": null },
  "props": {
    "ngp_ra": { "v": 192.85948, "unit": "deg", "src": "Hipparcos and Tycho Catalogues (ESA 1997, SP-1200) Vol. 1 §1.5.3, eq. 1.5.9 (exact by definition)", "tier": "catalogue" },
    "ngp_dec": { "v": 27.12825, "unit": "deg", "src": "same, eq. 1.5.9", "tier": "catalogue" },
    "l_node": { "v": 32.93192, "unit": "deg", "src": "same, eq. 1.5.10", "tier": "catalogue" },
    "thin_disc_scale_length": { "v": 2600, "lo": 2100, "hi": 3100, "unit": "pc", "src": "Bland-Hawthorn & Gerhard 2016, ARA&A 54, 529 (arXiv:1602.07702), §5.1: Rt = 2.6 ± 0.5 kpc", "tier": "measured" },
    "bar_half_length": { "v": 5000, "lo": 4800, "hi": 5200, "unit": "pc", "src": "same, §4.3: Rlb = 5.0 ± 0.2 kpc", "tier": "measured" },
    "bar_angle": { "v": 27, "lo": 25, "hi": 29, "unit": "deg", "src": "same, §4.2: φbp = 27° ± 2°, near side in the first quadrant", "tier": "measured" } },
  "provenance": { "source": "static:galaxies", "dataset": "galaxies", "catalogue": "Space Maps curated (Milky Way)", "version": "1" },
  "evidence": "measured", "render": { "style": "milky_way" } }
```
(and the other `props` of §18.7). **Sgr A\*:** §17.12 with `"parent": "gal:milky_way"`, nothing else changed.

### 18.14 Test plan

**Backend** (`uv run pytest`, offline):
- `test_objects_schema.py`: the §18.13 examples validate; counter-examples fail: a TF or `redshift` distance with tier
  `measured`; a malformed `alt_distances` (5 entries, unknown method, no reason, a derived method marked measured);
  `render.style: milky_way` on any other id or kind; unknown units.
- `test_objects_static.py`: a sky tile is returned for a cone on the far side of the sky, with `in_cone: false`; an id
  in a sky tile and a cone tile fails `verify_dataset`; `max_extent_deg` ignores sky tiles.
- `test_build_galaxies.py` (synthetic rows plus the snapshot):
  - parsing (types, Dup folding, NonEx, UNGC sexagesimal, `a26`·`b/a`);
  - every merge step (identifier with `NGC0205` and `MESSIER031`, the three overrides, positional with the velocity
    test, conflict fallback), with the pairs asserted on the snapshot: M31, M32, NGC 205, M81, NGC 4258 and Cen A by
    name, the LMC and SMC by override, and the UNGC Milky Way row never becoming a record;
  - CF4 by PGC; the UNGC-only positional join;
  - the distance ladder: class, has-uncertainty, smallest error, catalogue order, ties; M31 picks Cepheid with TRGB
    and SBF in `alt_distances`; NGC 4258 picks the maser; M81 falls back to UNGC Cepheid with no interval;
  - the method → tier table (each row), and UNGC `h`/`h′`/`txt` never used;
  - modulus → distance and the 1/(1+z) step; the Hubble flow (CMB dipole against a hand-computed direction, the
    q0 term, the interval, below 1000 km/s → direction-only, a blueshifted galaxy → direction-only);
  - the LMC at 49.4 kpc and the SMC at 63.9 kpc (±0.1);
  - the Milky Way's position and `dist` equal Sgr A*'s in `black_holes.json`, field for field; the build fails when
    `centre_from` names a missing record, or `milky_way.json` has a number without `src`/`where`;
  - the context set: membership rules, about 150 records, the Milky Way and the 8 hosts in it;
  - licence: `LICENSE.md` in both folders, `credit`, `licence_name: "CC BY-SA 4.0"`, the CF4/UNGC/EDD citations;
  - §18.13 records equal the built ones; byte-identical rebuild and `--check`; the report's counts per method and
    evidence; the size budget (dataset ≤ 7 MB).
- `test_build_bh.py`: each SMBH's position and distance equal its host's built record; `--check` fails after a
  galaxy distance is changed; rescaled masses (M87* ×1.0034, M104* ×0.9306), M31* not rescaled; NGC 4889*'s mass
  `inferred` and placement `derived`; Cen A*'s 3σ → 1σ; every SMBH has `src` and `where` on every number; the SMBHs
  and Sgr A* are in the sky tile; **Sgr A* differs from Phase 2 only in `parent`, and every stellar-mass record and
  companion is byte-identical to Phase 2's**; the Gaia credit string.
- `test_build_nea.py`, `test_build_hr23.py`: the new `credit` (and `licence_name` for NEA); `--check`.
- `test_objects_api.py`: the M31 cone returns M31 (measured, Cepheid), M32, NGC 205, the context set and M31*; the
  M87 cone returns M87 and M87* at the same distance; a cone with no galaxies still returns the context set; gzip
  when asked; `--check` on all **six** datasets.

**Frontend** (`node --test`):
- `scene3d-frames.test.mjs`: the real three-level `LEVELS`; 60/40 kpc round trips; no flapping; speed and velocity
  scaling; `worldPc` precision; float32 `relFromCam` at 16.9 Mpc; the new `range`/`autoPc` values.
- `scene3d-galaxy.test.mjs` (new): from the Sun the screen ellipse equals major, minor and PA to 1e-6 (several PAs,
  near the pole, an elliptical, a disc); seen from the side, a disc galaxy shows its tilt and thickness; `minor` or
  `pa` missing; `markerOnly` under 3 px; brightness from `SurfBr` and the fallbacks; `fade` at 1 and 3 radii; looks by
  Hubble type; outline solid / dashed; the Milky Way item's axes from the NGP and node (the Sun 8,277 pc from the
  centre, b of Sgr A* = −0.046°), its alpha against `galaxyFade`, a marker only in the Evidence view.
- `scene3d-objects.test.mjs`: `galaxyFade` at 0, 20, 30, 40, 60 kpc; populations without a cosmos renderer are not
  drawn in `cosmos` and fade in the galaxy frame; per-kind `skyFade`; **the boundary test of §18.5.5** (a path in and
  out of the 40–60 kpc band past both Clouds, run in both frames: the same items, screen positions to 1e-6 px, alphas,
  labels and picks); `smbhVisible` (in cone, resolved parent, selected, the Milky Way's 40 kpc condition);
  `childrenOf` a galaxy id; the credits line with the Gaia star item; `planGo` for a placed galaxy, a direction-only
  one ('look') and the Milky Way.
- `scene3d-registry.test.mjs`: the `galaxies` layer; galaxy cards for measured, derived catalogue, Hubble-flow,
  direction-only and UNGC-without-error records, with tiers; "not used" rows; the look row dropped in the Evidence
  view; the Data row; the Milky Way card's measured / illustrative split; the SMBH card (published mass and distance
  not used, the rescaling factor, the enlargement note, the ring diameter); the Gaia `Data` row on star cards.
- `scene3d-format.test.mjs`: `fmtDistPc` and `fmtSpeedPc` across AU, pc, kpc and Mpc.
- `scene3d-nav.test.mjs`: `suggestSpeed` with the level's cap.

**By hand** (the real app, backend started fresh): the list in the brief's "Verify before pushing" (M31, M87 and
Virgo from `cosmos`, NGC 4258, the LMC boundary, the Galactic Centre, an all-direction-only cone, TRAPPIST-1 / Pleiades /
Orion regression, the credits line at 375, 768 and 1280 px), plus frame time in the Virgo cone.

### 18.15 Work split

`scene3d.js` has one owner at a time: C1, then C2.

| Slice | Model | Files (exclusive) | Depends on |
|---|---|---|---|
| A. Schema, static tiles, gzip | Sonnet | `objects.py`, `objects_static.py`, `main.py` (middleware only), `test_objects_schema.py`, `test_objects_static.py`, schema-level fixtures | this section |
| G. Galaxy build | Sonnet, after A's commit | `backend/scripts/build_objects_galaxies.py`, `backend/data/sources/galaxies/**` (I write `milky_way.json`, the overrides and the names), `frontend/data/objects/galaxies/**` (both with `LICENSE.md`), `test_build_galaxies.py`, galaxy fixtures | A |
| H. Black holes | Sonnet, after G's data | `build_objects_bh.py`, `backend/data/sources/bh-curated/**` (I write the SMBH entries), `frontend/data/objects/bh-curated/**`, `test_build_bh.py`, BH fixtures | G |
| E. Gaia credit in Phase 1 builds | Sonnet, in parallel with G | `build_objects_nea.py`, `build_objects_hr23.py`, their `frontend/data/objects/*/manifest.json`, their tests | A |
| B. Frontend pure modules | Sonnet, in parallel with A, G, E | `scene3d-frames.js`, `scene3d-objects.js`, `scene3d-nebula.js` (export `projectAxes`), `scene3d-galaxy.js` (new), `scene3d-registry.js`, `scene3d-format.js`, `scene3d-nav.js`, their tests | this section |
| C1. Renderer: cosmos frame, fades, galaxy billboards, HUD, credits line | Sonnet, after B | `scene3d.js`, `scene3d-shaders.js`, `scene3d-main.js`, `scene3d-card.js`, `scene3d.html`, `scene3d.css` | B, G's data |
| C2. Renderer: the Milky Way, SMBHs at Mpc, galaxy "Go there", the Gaia star-card row | Sonnet, after C1 | the same files | C1, H's data |
| D. Docs, mock server, integration, review | me | this doc, `docs/technical-reference.md`, `frontend/dev/mock_server.py`, `test_objects_api.py`, `LICENSE` | all |

Haiku runs both suites after each slice, and `--check` on all six datasets.

Commits: (1) this design; (2) schema and static tiles; (3) galaxy build and data; (4) Gaia credit in Phase 1
manifests; (5) black holes; (6) frontend pure modules; (7) renderer: cosmos and galaxies; (8) renderer: the Milky Way
and SMBHs; (9) docs and mock server.

### 18.16 Phase 4 checklist

**Split into Phases 4–7 (2026-11-20, §19):** the follow-ups below are divided as
- **Phase 4, fixes and data (§19):** `EVIDENCE_HIDES_FEATURES`; the README `online` marker; the Gaia-parallax HII
  distances; Q1's licensing applied repository-wide; group-averaged CF4 distances; the "you came from here" marker in
  `cosmos`; the compact tile encoding; the cited radii of the four clusters; and §18.19's "Left rough" list;
- **Phase 5, time and behaviour:** orbit animation over time; the general evidence rule for hosted kinds; the cluster
  member-star highlight; a per-galaxy `kpc` frame, if resolved stars of other galaxies are ever shown;
- **Phase 6:** migrating "Turn back the sky" onto the shared catalogues;
- **Phase 7, lensing and real images:** true gravitational lensing of the background; real image billboards,
  preferring tiled sky surveys.

- [x] §18.19's "Left rough" list (Phase 4, §19.3.3–§19.3.8 and §19.15).
- [x] (Phase 7) Real image billboards (§17.6.4), preferring tiled sky surveys with proper sky alignment over press images, licence permitting (designed in §22.7–§22.10; built, §22.17).
- [x] (Phase 7) True gravitational lensing of the background (§17.9; designed in §22.4–§22.6; built, §22.17).
- [x] (Phase 7) Shared credits shown once in both views (§22.3; built, §22.17).
- [x] `EVIDENCE_HIDES_FEATURES` (Phase 4, §19.3.1).
- [x] The README `online` marker (Phase 4, §19.3.2).
- [x] The cluster member-star highlight (§16.12; Phase 5, §20.9 and §20.18).
- [x] Orbit animation over time (Phase 5, §20.3–§20.6 and §20.18).
- [x] (Phase 6) Migrating "Turn back the sky" onto the shared catalogues (§21.4–§21.5, §21.7–§21.9 and §21.19).
- [x] (Phase 6) Proper motion and space motion of the star layer (Gaia, XHIP context stars, curated star records), which Phase 5 leaves at the catalogue epoch (§20.7, §20.17 item 1; Phase 6, §21.6 and §21.19: Gaia and XHIP stars move; no curated star record carries a proper motion yet, so those stay fixed and say so).
- [ ] (Later) HR24 mean cluster motions: a re-snapshot of Hunt & Reffert 2024 with each cluster's mean proper motion and radial velocity, so clusters move by their own motion in both views instead of riding with a member star (§21.18 item 3).
- [ ] (Later) Turn back the sky: whirl frame time (45–55 ms rAF on both builds, the sphere's tile drawing; §21.19).
- [ ] (Later, possible; not designed) The five dwarf planets and the brightest asteroids in "Turn back the sky" near the present, from fixed osculating elements, greyed beyond a window (§21.17 Q6, §21.18 item 6).
- [x] A general evidence rule for all hosted kinds (§17.15, approval condition 2; Phase 5, §20.8 and §20.18).
- [x] Gaia-parallax-based HII-region distances (§17.4; Phase 4, §19.4: Shen et al. 2025).
- [x] Whatever Q1 decides about the Gaia NC term and EDD's terms, applied repository-wide (Phase 4, §19.8).
- [ ] (Phase 5, conditional, not built) A per-galaxy `kpc` frame (§8) if resolved stars of other galaxies are ever shown; nothing shows them yet (§20).
- [x] Group-averaged CF4 distances (its `groups` table) as a third option for galaxies with only a TF/FP distance (Phase 4, §19.5).
- [x] A Sun / "you came from here" marker in `cosmos` (Phase 4, §19.3.9).
- [x] A compact Quantity encoding (or a per-tile column layout) to bring `galaxies` from 12.5 MB towards the 7 MB budget (§18.19; Phase 4, §19.7: `space-maps.object-tiles/2`).
- [x] Cited radii for the Centaurus, Abell 1367, Hercules and Hydra clusters, so their members get the §18.4.6 rule (Phase 4, §19.6).

### 18.17 Open questions

1. **Non-commercial terms.** Gaia DR3 is CC BY-NC 3.0 IGO, and EDD's terms allow CF4 data to be used and shared "for
   research and education". Both are about to be on screen together with CC BY-SA and MIT material. How should the
   project treat them? *Recommendation:* keep both, label them (credits line, cards, `LICENSE.md`, one sentence in
   `LICENSE`), treat Space Maps as non-commercial education, and decide before any commercial use (ESA's
   authorisation, or swapping the Gaia layer). This design implements only the labelling.
2. **H0 for Hubble-flow distances.** *Recommendation:* CF4's 74.6 ± 0.8 (stat), ~3 (sys), the scale of the catalogue
   distances shown beside them. Alternatives: SH0ES 73.04 ± 1.04 (2 % farther) or Planck 67.36 ± 0.54 (11 % farther,
   and inconsistent with the Cepheid-scale neighbours).
3. **Hubble-flow threshold and frame.** *Recommendation:* the CMB frame and v_CMB ≥ 1000 km/s with a 300 km/s floor
   (~5,930 placed, ~864 direction-only, intervals ≥ 30 % at the threshold, all hollow/dashed). Alternative: 3000 km/s
   (~4,984 placed, ~1,810 direction-only), safer against the Local Group's own motion and Virgo infall.
4. **Scope in `cosmos`.** *Recommendation:* the cone plus the ~150-record context set (D ≤ 3 Mpc, B ≤ 10, SMBH hosts,
   the Milky Way), ~25 KB compressed per request. Cone-only leaves `cosmos` nearly empty; sky-wide is ~7 MB a request.
5. **SMBH list and the distance rule.** *Recommendation:* the eight of §18.8.1; the galaxy's catalogue distance wins
   and the paper's is shown as not used; dynamical masses are rescaled linearly to it, with the published value shown
   beside (M31* not rescaled, because its paper states no distance). The alternative is to show the paper's mass
   unscaled, at a distance that is not the one it is drawn at.
6. **UNGC distances without errors.** About 240 Local Volume dwarfs (most UNGC-only) would be placed from UNGC's
   TRGB/HB/CMD distances, which have no per-galaxy error and are rounded to 0.01 Mpc (±5 kpc, up to ~12 % for the
   Milky Way satellites near the 60 kpc boundary). *Recommendation:* keep them `measured`, with no interval on the card
   and the rounding stated in the src and a card note. The alternative is to mark them `derived` (hollow), which
   undersells a TRGB distance.

### 18.18 Decisions at approval (2026-11-19)

The open questions of §18.17 were answered as follows. Each decision is folded into the section named; where an
earlier part of §18 says otherwise, this section wins.

1. **Non-commercial terms: accepted.** Space Maps is treated as non-commercial education; everything is labelled, and
   the question is decided again before any commercial use. Conditions:
   - The repository `LICENSE` says which data files are **not** MIT: Gaia-derived values (CC BY-NC 3.0 IGO),
     Cosmicflows-4/EDD-derived values (EDD terms, with citations) and OpenNGC-derived files (CC BY-SA 4.0), plus a short
     **"Before any commercial use"** list of exactly which datasets would have to be removed, replaced or cleared.
   - **Files that mix terms** (checked file by file; nothing is relicensed, and each value keeps its source's terms,
     named per folder in `LICENSE.md` and per value in its `src`):
     - **`nebulae` mixes CC BY-SA 4.0 OpenNGC data with Gaia-derived values**: the 59 planetary-nebula distances and
       central-star ids come from Chornay & Walton 2021, which are Gaia EDR3 parallaxes (CC BY-NC 3.0 IGO). Handled by
       labelling: both nebula `LICENSE.md` files say so, the manifest's `credit` adds "PN distances from Gaia EDR3:
       Credit: ESA/Gaia/DPAC", and the dataset is on the "Before any commercial use" list (a commercial build would
       rebuild it without the Chornay & Walton distances, leaving those 59 nebulae direction-only).
     - **`galaxies` mixes CC BY-SA 4.0 OpenNGC data with Cosmicflows-4 distances** under EDD's "research and education"
       terms (and VizieR-served UNGC and McConnachie values). No Gaia values. Handled the same way.
     - **The supermassive black holes move to their own dataset, `smbh-curated`** (§18.8), instead of `bh-curated`,
       because they copy their galaxies' OpenNGC positions and CF4 distances; `bh-curated` holds Gaia values, and the two
       are kept out of one file. `smbh-curated` mixes OpenNGC, CF4 and the papers' values like `galaxies`; no Gaia.
     - `bh-curated` (Gaia + papers), `nea-exoplanets` (NEA + Gaia) and `hr23-clusters` (Hunt & Reffert's values derived
       from Gaia DR3) hold no OpenNGC data. The Milky Way record copies Sgr A*'s values, which come from GRAVITY and
       Reid & Brunthaler, not Gaia.
2. **H0 = 74.6 (Cosmicflows-4): accepted.** The Hubble-flow interval is **not** widened by H0's uncertainty (the CF4
   distances beside them do not include it either): `σ_D/D = σ_v / v_CMB` (§18.4.4). Every Hubble-flow `src` and card
   note states "H0 = 74.6 km/s/Mpc (Cosmicflows-4 scale); Planck's 67.4 would place it about 11 % farther".
3. **CMB frame, 1000 km/s threshold, 300 km/s floor: accepted, with the rich clusters handled separately.** 147
   Hubble-flow candidates lie within 8° of M87 below 3000 km/s, so the count is significant. Chosen: **members of Virgo,
   Fornax, Coma and Perseus take their CF4 group distance as `derived`** (`group-member`), with the cluster radius from
   a cited paper as extra line-of-sight depth, and membership by the cited radius and a 3σ velocity window around the
   CF4 group velocity using cited dispersions (§18.4.6). The build report gives how many galaxies this touches.
4. **Cone plus the context set: accepted.** Membership is computed by the build from the stated rule (adopted distance
   ≤ 3 Mpc, B < 10, the SMBH hosts, the Milky Way) and listed in the build report. A record in both the cone and the
   context set is sent once (the sky tile's records are in no cone tile, and the merge de-duplicates ids). **The
   context set stays per-request**, not a separate cached file: the store replaces its contents on every payload, so a
   second, once-fetched file would need a merge path in the store and the renderer, which is more than a small change.
   Compressed, it adds about 25 KB per request.
5. **The eight black holes and the distance rule: accepted as designed.** Also: a mass rescaled by a `derived` distance
   becomes `inferred` (NGC 4889*); NGC 4258's galaxy and black hole share the CF4 maser distance (7.586 Mpc), and the
   card shows Reid et al. 2019's 7.576 ± 0.082 ± 0.076 Mpc as not used, explaining that CF4's maser modulus is that
   measurement rounded to 0.01 mag; tests assert every rescaling factor. The SMBHs live in `smbh-curated` (item 1).
6. **UNGC distances without errors: kept `measured`, with no invented interval and the rounding stated on the card,
   but not for the Local Group.** The LMC and SMC get curated eclipsing-binary distances; other Local Group galaxies
   get McConnachie 2012's distances with errors (VizieR `J/AJ/144/4`, verified live), an approved exception to "at most
   two" (§18.4.7). The boundary is re-checked with the real distances: the LMC (49.59 kpc) lies wholly inside the
   40–60 kpc band, the SMC (62.44 kpc) straddles the 60 kpc entry line (§18.5.5).

Everything else in §18 is approved as written.

### 18.19 Implementation notes (stage 2, 2026-11-19)

What the build changed from the design above, and what the browser checks left open. The design text is not edited
to match; where the two differ, this section describes what ships.

**Data**
- **Size.** The `galaxies` dataset is **12.5 MB** on disk (11.6 MB of tiles, a 0.9 MB manifest), about 1.0 MB
  gzipped, against the 7 MB budget of §18.11. The budget assumed about 600 B a record; with every number a Quantity
  object (value, interval, unit, tier, `src` index) a record averages 1.06 KB. Trimming designations saves 0.2 MB, so
  they are kept. The build moved the Hubble-flow `src` to one constant string (the velocities are in `props.v_helio`
  and `props.v_cmb`), shortened the CF4 `src`, and put `kind`, `host` and `parent` in `record_defaults`, saving about
  2.6 MB. The build's size cap is 13 MB. It is in line with `nea-exoplanets` (12 MB) and `hr23-clusters` (9.3 MB), and
  only the tiles a cone touches are read. Getting under 7 MB would need a compact Quantity encoding (Phase 4 checklist).
- **Cosmicflows-4 distances are divided by 1 + Vcmb/c** (§18.4.1). The examples in §18.13 were written without that
  step, so the shipped values differ slightly: M31 0.759 Mpc (§18.13: 0.75753), M87 16.768 Mpc (16.858), NGC 4258
  7.569 Mpc (7.586). NGC 12's interval is 43.16–51.19 Mpc: it carries no H0 term (§18.18 item 2). The test fixtures
  follow the build.
- **Counts** (build report): 11,449 records (10,791 OpenNGC, 657 UNGC-only, the Milky Way); 1,850 `measured`, 9,599
  `derived`; 912 direction-only (762 without a velocity, 150 below v_CMB = 1000 km/s). By method: Hubble flow 5,763,
  Tully–Fisher 2,236, fundamental plane 1,050, SBF 413, TRGB 405, group member 308, SN Ia 192, Cepheid 59, McConnachie
  resolved stars 52, SN II 32, brightest stars 18, maser 4, eclipsing binary 2, CMD 1, horizontal branch 1, orbit fit 1.
- **Merge.** UNGC rows were merged into OpenNGC records 193 times by identifier, once by a Dup-row name, 4 times by
  override (LMC, SMC, Fornax; the Milky Way row is dropped) and 14 times by position (the research run expected about
  24). The Fornax dwarf's two catalogue centres are 4.7′ apart, beyond the positional cap, so it was drawn twice (once
  at McConnachie's 147 kpc, once direction-only) until the browser check added the override.
  3,945 OpenNGC galaxies join CF4 by PGC (research: 3,946; the missing one was not traced), and 295 UNGC-only records
  join it by position.
- **Rich clusters (§18.4.6).** 178 galaxies are placed at a CF4 group distance: Virgo 119, Coma 35, Perseus 21,
  Fornax 3. That is fewer than the 147 Virgo candidates the research counted inside 8°, because the rule uses the
  cited 6° radius and the 3σ velocity window. Only galaxies that would otherwise get a Hubble-flow distance (v_CMB ≥
  1000 km/s) can become members; lower-velocity galaxies in the Virgo window stay direction-only, and the build report
  counts them per cluster. The interval adds the cluster radius in quadrature to the group's modulus error. The other
  130 `group-member` records are UNGC's own `mem` distances.
- **Local Group (§18.4.7).** All 70 usable McConnachie rows matched a record. 52 are adopted; the other 18 lose on
  fractional error to a CF4 value (M31's CF4 Cepheid at ±0.066 mag beats McConnachie's ±0.07). Sgr dSph matched by name
  with an added alias (`Sagittarius` → `Sag`) and sits at 26.3 kpc, with UNGC's TRGB value in `alt_distances`. The
  curated LMC and SMC distances are stored in pc.
- **Context set.** 161 galaxy records in the sky tile (everything within 3 Mpc, B ≤ 10, the eight SMBH hosts, the Milky
  Way). It is served per request, not as a separate file, because the client's store replaces its contents with each
  payload (§18.18 item 4).
- **SMBHs (`smbh-curated`).** Factors adopted/published: M87\* 0.998095, NGC 4258\* 0.999116, M32\* 0.984190, Cen A\*
  1.025114, M81\* 1.000000, M104\* 0.926173, NGC 4889\* 1.004360 (mass `inferred`, record `derived`); M31\* is not
  rescaled. NGC 4258\*'s `assumed_dist_is_measurement` has no field of its own: it is stated in the `dist_published`
  `src` and in `mass_note`. M81\*'s host distance (UNGC, Cepheid) has no interval, so its mass interval is the paper's.
  An extra `props.mass_method` carries the paper's method in words. M87\*'s `state` is the curated text ("accreting: the
  EHT ring and a relativistic jet"), not §18.8.3's wording.
- **Mirrors.** CfA hung or reset connections during the refresh, so some snapshots came from IDIA. `SOURCE.json`
  records the mirror for each file, and the sha256 pins are in the script.
- **Coupling.** `build_objects_galaxies.py` imports `build_objects_nebulae` (OpenNGC parsing, licence text) and
  `build_objects_bh` (the Sgr A\* conversion). `build_objects_smbh.py` reads the built galaxy tiles, and its `--check`
  names the host whose distance drifted.

**Frontend**
- `galaxyItem` builds the disc axes with an analytic perspective and thickness correction, so that seen from the Sun
  the drawn ellipse is the catalogue ellipse to 1e-6. The literal B/C axes of §18.6.1 are not exact.
- The Milky Way card's title is "Milky Way" and its subtitle "our Galaxy" (§18.7 wrote them as one line).
- The SMBH card computes the rescale factor as adopted distance / `dist_published` and falls back to the mass ratio.
  The M31\* reason is `props.mass_note`.
- The galaxy card shows heliocentric velocity and redshift on one "Velocity" row, plus a "Velocity (CMB frame)" row for
  Hubble-flow records. The group-member note takes the cluster name and the CF4 group id from the distance `src`.
- A kind with a `cosmos` renderer (the SMBHs) is not held to the cone in the galaxy and cosmos frames.
  `smbhVisible`/`withSmbh` decide what is drawn.
- The renderer (C1/C2) adds the Milky Way and galaxies as auto-throttle surfaces only from outside their drawn disc, with
  a galaxy's surface distance floored at 5 % of its centre distance; otherwise starting inside the disc, or flying into
  M31, stalls the throttle. Speed across a frame switch goes through `carrySpeed` (the ratio of the levels' units).
- The credits line counts the sky-tile galaxies and SMBHs even outside the cone (`datasetCounts(..., { skyScope })`),
  except Sgr A\*: it carries no Gaia values, so `bh-curated`'s Gaia credit appears only when its cone is open.
- A galaxy card lists its black holes twice: the "Black holes · N" row and a list with a Go there each.

**Browser checks (2026-11-19, a fresh backend on the committed tree, 1280 × 800 plus 375/768/1280 for the credits)**

Passed: M31 (CF4 Cepheid 759 ± 23 kpc, four "not used" alternatives, solid outline in the Evidence view); M87 and M87\*
(the same 16.77 ± 0.31 Mpc, mass ×0.9981, "Drawn enlarged ×4e7"); the trip to M87 crosses into `cosmos` once and the
HUD reads Mpc; NGC 4258 and its black hole share the CF4 maser distance with Reid 2019's value listed as not used; the
LMC and SMC (below); the Galactic Centre (Sgr A\* names the Milky Way; both use R0 = 8277 ± 9 pc); the Milky Way's Go
there (60 kpc above the centre, face-on, one switch); a cone of direction-only galaxies (IC 3705, 0.5°): "Turn to it"
turns back to the galaxy and does not move the camera; TRAPPIST-1 (7 planets, the Gaia row), the Pleiades and Orion
unchanged.

The 60/40 kpc boundary, measured in world pc from the Sun on autopilot legs along the LMC and SMC directions: the
switch to `cosmos` fires at 60.02–60.06 kpc and back at 39.73–39.90 kpc, once per crossing, and legs that turn
inside the band (55, 58, 61 kpc) do not switch. The SMC, whose disc straddles the 60 kpc line, grows smoothly through
the switch frame (×1.23, ×1.28, ×1.38, ×1.58 at the switch, ×2.29): no jump, as the frame-independent sizes intend.

Fixed during the checks (each its own commit):
- Galaxy glows were too faint to see (M31 peaked near 5 %): the glow factor is now 3× the nebulae's (`GAL_K`), with the
  §18.6 alpha law unchanged.
- The SMBH card gave the distance in pc (1.677 × 10⁷ pc); it now uses kpc/Mpc as the galaxy card does, and names the
  galaxy ("Galaxy · Milky Way" for Sgr A\*).
- The credits line now names Cosmicflows-4 and EDD beside OpenNGC (manifest `credit`/`licence_name` of `galaxies` and
  `smbh-curated`; tiles unchanged), and drops `bh-curated`'s Gaia credit when only Sgr A\* is in the sky tile.
- At 375 px the credits ran to ~11 lines and pushed the bottom dock over the HUD: under 600 px they are capped at three
  lines and scroll.
- The Fornax duplicate (above).

Left rough:
- The source provenance (`credit`, `licence_name`) is read once when the server starts, so a rebuilt manifest's credit
  needs a restart; the records themselves reload by mtime.
- In-cone SMBHs are drawn with the enlarged lensing look (Phase 2's rule), so from the Sun M31\* and M32\* sit as two
  rings on M31's centre. It is honest (the card gives the enlargement) but dominates the view.
- Group members placed at one CF4 group distance form a thin sheet in front of M87 when seen from close by.
- The glow of a large elliptical close up shows faint 8-bit banding; spiral arms and bars are subtle at a distance.
- The HUD speed can show a tiny value mid-trip ("0.0000000068 AU/s") for a frame or two after a switch.
- `smbhVisible` counts an SMBH whose galaxy is behind the camera as visible (harmless on screen).
- These checks drove frames by hand in a background tab (no real-time rAF), so timings and smoothness by eye still
  need a pass on a real display.

## 19. Phase 4: fixes and data quality (design)

Status: **approved 2026-11-20 with the decisions in §19.14**, which override anything in §19.1–§19.13 they contradict; **implemented 2026-11-20** (§19.15). Sections of §1–§18 that Phase 4 changes carry a
"Phase 4 change" note pointing here. Where this section and an earlier one disagree, this one
wins.

Phase 4 is the first of the four follow-up phases recorded in §18.16: fixes and data (this section), then time and
behaviour (5), the "Turn back the sky" migration (6), and lensing and real images (7). Nothing of Phases 5–7 is in
scope here.

Every external fact below was checked live on **2026-11-20**:
- VizieR through the CfA mirror (`vizier.cfa.harvard.edu`), with IDIA (`vizier.idia.ac.za`) answering the same
  metadata; CDS (`vizier.cds.unistra.fr`) served a "Page unavailable" page, and the VizieR licence page
  (`cds.unistra.fr/vizier-org/licences_vizier.html`) answered 404 again, as in earlier phases;
- arXiv full texts (Shen et al. 2025, Reiprich & Böhringer 2002, Fadda et al. 1996) and the arXiv API for journal
  references;
- ESA's Gaia licence page ("Gaia data are distributed under the CC BY-NC 3.0 IGO license");
- NASA SVS item 4851 (the Deep Star Maps behind the Milky Way glow) and its credit line;
- EDD's terms page did **not** answer (connection failed); the terms quoted in §18.2 (version 2026-10-29, read
  2026-11-19) stand, and nothing here changes how CF4 is used.

Research numbers below come from scripts run on the committed snapshots plus the live tables; the build reports give
the final ones.

### 19.1 Decisions at a glance

| Question | Decision |
|---|---|
| `EVIDENCE_HIDES_FEATURES` | **`true`.** In the Evidence view Jupiter and Saturn lose their bands, Saturn its ring, Earth and Venus their atmosphere halo. Discs keep their shading and display colour (§19.3.1). |
| README `online` marker | Never implemented (§13, §16.16, §17.15). **Implement it**: a registered `online` marker, skipped unless `--online` (or `SPHEREX_ONLINE=1`), plus a few live smoke tests of the upstreams the builds pin. The README also gets the right frontend test command (§19.3.2). Q6. |
| M31\*/M32\* rings from the Sun | An SMBH's lensing look is capped to a twentieth of its galaxy's drawn semi-major axis (the look's outer radius to a fifth); below 1.5 px it is drawn as a marker only. The card still gives the enlargement, now of what is drawn (§19.3.3). |
| The Virgo sheet | Records placed at a group or cluster distance get an **illustrative line-of-sight spread** within their group's radius in the normal view, and sit at the exact group distance in the Evidence view; the card says so (§19.3.4). Q4. |
| Elliptical banding | Dither the additive glow shaders by ±½ of an 8-bit step (§19.3.5). |
| HUD speed blip | Reproduce it on scripted trips, fix the cause; acceptance in §19.3.6. |
| Credits read at start | A static source's provenance reloads with its manifest's mtime, like its records (§19.3.7). |
| `smbhVisible` behind the camera | A parent galaxy's item counts only when it is in front of the camera (or `inside`) (§19.3.8). |
| Smoothness | Foreground-tab, real-time rAF frame times before and after, on a real display (§19.12). |
| "You came from here" | Two markers in `cosmos` (and in the galaxy frame beyond 20 kpc): **the Sun** and **the Milky Way's centre**, labelled, merged into one label when closer than 30 px (§19.3.9). |
| Licensing, repository-wide | Every card whose record carries Gaia, CF4/EDD or OpenNGC values ends in a `Data` row derived from the record; the credits line adds the Milky Way glow (NASA SVS, from Gaia DR2); the 2D Space Maps page and the analysis page show the Gaia credit and licence; the README states the non-commercial stance and points to `LICENSE` (§19.8). |
| HII distances | **Shen et al. 2025** (A&A 696, A67; VizieR `J/A+A/696/A67`): Gaia DR3 (Bailer-Jones) distances of the exciting stars of 459 HII regions; 55 of its 459 rows take a literature value (33 Méndez-Delgado et al. 2022, 22 maser parallaxes). Evaluated against Méndez-Delgado et al. 2022 and the Villafranca catalogue (§19.4.1). Adopted through the §18.4.2 ladder; Russeil moves to "not used". Research run: **76 Russeil distances replaced** (median change −14 %, median \|change\| 23 %; 45 by more than 20 %, 13 by more than 50 %) and **70 direction-only nebulae placed**. Q1, Q2. |
| CF4 group distances | A galaxy whose only distances are CF4 Tully–Fisher or fundamental plane gets its CF4 group's distance as a candidate (`group-member`, `derived`), widened by the group's projected radius; **the group wins when its fractional error is smaller** (the ladder). Research run: **1,655 galaxies** move, median \|change\| 12 % (§19.5). Q3. |
| Four more clusters | Centaurus, Abell 1367, Hercules and Hydra join `clusters.json`: radii from Reiprich & Böhringer 2002 (Table 4, r200), dispersions from Fadda et al. 1996 (Tables 2, 4, 5) (§19.6). |
| Tile encoding | **`space-maps.object-tiles/2`**: a manifest `quantity_table` of `[src, tier, unit]` and Quantities stored as `[v, q]` or `[v, q, lo, hi]`. Lossless, with object-form fallback. Readers accept /1 and /2. `galaxies` goes from **12.47 MB to about 7.0 MB** (tiles 11.57 → 5.82 MB; gzipped tiles 1.21 → 1.05 MB). Applied to all six datasets, since it is one flag on `write_dataset` (§19.7). Q5. |

### 19.2 Sources, pins and licences (checked 2026-11-20)

| Input | Where | Pin | Licence and credit |
|---|---|---|---|
| `shen2025-table2.tsv.gz` | `backend/data/sources/nebulae/` | VizieR `J/A+A/696/A67/table2`, "HII regions with parallax distances based on Gaia DR3", **459 rows**, one per region (`Remarks`: 407 blank, 30 `M22`, 19 `maser`, 3 `maser,M22`). sha256 of the stripped TSV, as in Phases 1–3. | VizieR terms with the citation "Shen, Hou, Liu & Gao 2025, A&A 696, A67 (arXiv:2503.01551), doi:10.1051/0004-6361/202452712". The Gaia-derived rows are CC BY-NC 3.0 IGO, "Credit: ESA/Gaia/DPAC" (§19.8). |
| `shen2025-tablea1.tsv.gz` | same | `J/A+A/696/A67/tablea1`, "Information of exciting stars", **1,382 rows** (Gaia DR3 ids, parallaxes and Bailer-Jones distances per star). Not used for values; the build reads it only to name the exciting stars on the card and in the report. | as above |
| `shen_overrides.json` | same | hand-written: `[{nebula, wise \| null, reason}]`, seeded empty; the report lists every pair so reviewers extend the table, not the code (as §17.3). | — |
| `cf4-table2.tsv.gz` | `backend/data/sources/galaxies/` | **Re-snapshot** of `J/ApJ/944/94/table2` with the column `1PGC` ("PGC ID, dominant galaxy in the group") added to the Phase 3 columns. New sha256 in the script and `SOURCE.json`. 55,877 rows as before. | as §18.2 |
| `cf4-groups.tsv.gz` | same | **Re-snapshot** of `J/ApJ/944/94/groups` with `RAJ2000`, `DEJ2000` added (the group position). 38,053 rows as before. | as §18.2 |
| `clusters.json` | same | four entries added (§19.6), every number with `src`/`where`. | — |

`--refresh` follows the Phase 2/3 mirrors (CfA, IDIA, CDS). Build reports, `SOURCE.json`, `--local` and byte-identical
`--check` are unchanged in kind.

### 19.3 Fixes

#### 19.3.1 `EVIDENCE_HIDES_FEATURES = true`

Bands, atmospheres and rings are drawn from no data: the registry tags them `illustrative` (§3, `FEATURE_TIER`). The
Evidence view hides every other illustrative appearance (galaxy and nebula glows, the lensing look, the Milky Way
billboard), so the planets are the one exception left. With the constant on, `sphereOf(o, { evidence: true })`
returns `features: { ring: 0, band: 0, atm: 0 }`:

| Body | Normal view | Evidence view today | Evidence view after |
|---|---|---|---|
| Jupiter | bands | bands | plain shaded disc |
| Saturn | bands, ring (quad 2.4×) | bands, ring clipped by the 1.1× quad | plain shaded disc |
| Earth, Venus | atmosphere halo | halo | plain shaded disc |
| Others | plain | plain | unchanged |

The disc's display colour (`PLANET_RGB`) stays: a disc must be drawn in some colour, and markers keep theirs too. The
§3 sentence "Today the ring is clipped by the quad extent while bands and atmosphere still show" becomes history, and
the Phase 0 registry test that pins `false` is changed.

#### 19.3.2 The `online` pytest marker

The README has said since 2026-11-15 that "live-network integration tests marked `online` are skipped by default"; no
such marker exists and every test is offline. Implemented as:
- `pyproject.toml`: `markers = ["online: needs the network; run with --online"]`;
- `backend/tests/conftest.py` (new): an `--online` option; without it (and without `SPHEREX_ONLINE=1`) every `online`
  test is skipped with that reason;
- `backend/tests/test_online.py` (new), each test with a 60 s budget and a clear failure message naming the host:
  1. every VizieR table a build pins returns its pinned row count from at least one mirror (Phases 1–4, read from the
     scripts' pin tables, not a copy);
  2. Sesame resolves "M31" through at least one of the three hosts of §17.17;
  3. SkyBoT answers a small cone at a fixed epoch;
  4. the pinned OpenNGC commit's two raw files hash to the pins.
- README "Running Tests": `uv run pytest` (offline), `uv run pytest --online` (live), and the frontend command
  `node --test frontend/tests/*.test.mjs` (the listed three files are out of date).

#### 19.3.3 Enlarged SMBH rings on their galaxies

From the Sun, M31\* and M32\* are in the M31 cone, so Phase 2's rule draws them with the enlarged lensing look: a
9 px shadow in a 36 px quad on a galaxy whose drawn semi-major axis is about 20 px. `lensingItems` gains the
billboard items of the frame (`{ items }`) and, for a supermassive black hole whose parent galaxy has an item that is
**not** `inside` (the camera is outside that galaxy):
- `capPx = 0.05 × parent.semiMajorPx`, and `px = min(max(truePx, LENS_MIN_PX), capPx)`, so the whole look (radius
  `4·px`) stays within a fifth of the galaxy's drawn radius;
- when `px < LENS_FLOOR_PX = 1.5`, no lensing item is made; the black hole is a marker (the in-cone rule still makes
  it pickable);
- `factor` becomes `px / truePx` of what is drawn (or `null` when only a marker is drawn), and the card says
  "Drawn enlarged ×N" or "Too small to draw against M31 from here: shown as a marker; its shadow would be 1e-7 px".

Seen from the Sun M31\* and M32\* become two markers; the look appears once M31 is about 180 px in semi-major axis
(`9 / 0.05`), well before "Go there" arrives at 3 radii. Sgr A\* near the Sun is unchanged: the camera is inside the
Milky Way, so its parent item is `inside` and no cap applies. Stellar-mass black holes have no galaxy parent and are
unchanged.

#### 19.3.4 The sheet of group members

178 galaxies sit at one of four CF4 cluster distances, and §19.5 adds about 1,655 at group distances. Seen from
inside or beside a cluster, each group is a flat sheet facing the Sun, which reads as structure that is not there.
The data cannot say where along the line of sight a member is; the record's interval already includes the group's
depth. So:
- each record placed at a group distance carries **`props.group_radius`** (Mpc, `inferred` for the computed ones of
  §19.5, `catalogue` for the cited cluster radii of §18.4.6 and §19.6), with its `src`;
- the renderer places such a record at `D + δ` along its direction, with `δ = group_radius × t`, `t` from
  `hashUnit(id, 'los')` mapped to a triangular distribution on (−1, 1), so members crowd the centre the way a
  cluster does;
- **in the Evidence view `δ = 0`**: the drawn point is the catalogue group distance, nothing else;
- the card's distance row is unchanged (the group distance with its interval) and a note says "Drawn at an
  illustrative depth within its group (±1.3 Mpc), because its own distance along the line of sight is unknown; the
  Evidence view draws it at the group's distance". "From you" uses the drawn position.

The offset is inside the stated interval, so the placement claims nothing the record does not. Records with UNGC's own
`mem` distances have no `group_radius` and are not spread.

#### 19.3.5 Banding in elliptical glows

The galaxy and nebula fragment shaders add `(h(gl_FragCoord.xy) − 0.5) / 255` to the colour they write, with `h` a
cheap interleaved-gradient hash, before the additive blend into the 8-bit target. One line per shader, no new pass.
Checked on a large elliptical (M87 at 3 radii, NGC 4472) with and without.

#### 19.3.6 The HUD speed blip

§18.19 saw "0.0000000068 AU/s" for a frame or two mid-trip. `_trackSpeed` smooths the world-pc speed with a 0.1 s time
constant, so a reading that small means the camera held still for about 3 s, or a frame read a stale world position.
The fix starts from a reproduction: a scripted trip harness (node, using the pure `Autopilot`, `stepFrame` and
`worldPc`) over Sun → M87, Sun → TRAPPIST-1 e and LMC → SMC, recording `speedPc` per frame. Acceptance: on those trips
the HUD never shows a moving speed below 1e-6 of the trip's peak, except at rest or in the turn phase, where it reads
"turning". If the cause is in `scene3d.js` and not in a pure module, the harness becomes a browser check.

#### 19.3.7 Credits reload by mtime

`_static_source` copies the manifest provenance into `Source.provenance` once at start-up; records already reload by
mtime. The source keeps a reference to one dict, and `fetch` refreshes it in place (`clear()` + `update()`) whenever
`load_dataset` returns a new manifest. `build_objects` reads `source.provenance` after the fetch, so the same response
carries the new credit. A dataset that appears or disappears still needs a restart (stated in `technical-reference.md`).

#### 19.3.8 `smbhVisible` and the camera's back

The parent galaxy's item counts only when `it.inside`, or when its centre projects in front of the camera
(`it.screen` set and the centre's view-space depth positive). Today an item behind the camera can still report a large
`semiMajorPx`. Harmless on screen (nothing behind is drawn), but it made the SMBH count and picks wrong.

#### 19.3.9 "You came from here"

`homeMarkers(cam, { project, galaxyFade, store })`, pure, in `scene3d-objects.js`:
- **the Sun** at the galaxy-frame origin, label "Sun · you started here", picking opens the Sun's card;
- **the Milky Way's centre** at `gal:milky_way`'s placed position (Sgr A\*'s, §18.7), label "Milky Way centre ·
  Sgr A\*", picking opens the Milky Way card;
- shown in `cosmos`, and in the galaxy frame with alpha `1 − galaxyFade` (so they appear between 20 and 40 kpc, as the
  stars fade);
- closer than 30 px on screen, the two merge into one marker, "Milky Way · the Sun is here"; from Virgo the Sun and the
  Galactic Centre are 8.3 kpc apart at 16.8 Mpc, about 0.4 px;
- label priority ahead of galaxies; kept in the Evidence view (both placements are measured: the Sun by definition,
  the centre from GRAVITY 2022 via Sgr A\*).

### 19.4 HII-region distances from Gaia

#### 19.4.1 Candidates evaluated (2026-11-20)

| | **Shen et al. 2025** (adopted) | Méndez-Delgado et al. 2022 | Villafranca II (Maíz Apellániz et al. 2022) |
|---|---|---|---|
| Paper | A&A 696, A67, arXiv:2503.01551, "Parallax-based Distances to Galactic HII Regions: Nearby Spiral Structure" | MNRAS 510, 4436, arXiv:2112.12600 | A&A 657, A131, arXiv:2110.01464 |
| Content | 459 HII regions (WISE catalogue ids, Anderson et al. 2014) with Gaia DR3 distances of their O–B2 exciting stars; 55 rows carry a literature value (`Remarks`); per-region distance with asymmetric errors (kpc, 2 decimals), a robustness `Group`, and a `tablea1` of 1,382 exciting-star rows with Gaia DR3 ids. | 42 HII regions, Gaia EDR3 parallaxes of ionising stars. | 26 OB groups (16 + 10) with Gaia EDR3 distances. |
| VizieR | `J/A+A/696/A67` (`table2`, `tablea1`) | no table found | `J/A+A/657/A131` exists, but its metadata did not return today |
| Overlap with our 697 nebulae (research run) | **146 nebulae** under the rule of §19.4.2 | its distances are already in Shen's table (`Remarks: M22`, 33 rows) | a few groups; no table to pin |
| Verdict | adopted | superseded by Shen, which reuses it | rejected: small, not pinnable today |

**How Shen et al. derive a distance** (§3.2 of the paper): "If an H ii region has at least two associated stars, we
calculated the mean value of stellar distances, which is taken as the H ii region distance." The stellar distances are
Bailer-Jones et al. 2021's geometric or photogeometric posteriors (the `tablea1` note: `rgeo` when marked, else the
photogeometric median), which include "a zero-point offset for the parallaxes" (Shen §2). Groups: "(1) Group I: the H
ii region has more than one associated star and all the stars present consistent distances. Therefore, the estimated
distances of these 160 H ii regions in Group I ought to be reliable. (2) Group II: the H ii region originally has two
or more associated stars, but only one is left after the above criteria. (3) Group III: the H ii region has only one
associated star." The `Remarks` column marks rows whose distance is not their own Gaia value: "maser = the distance is
determined from the associated HMSFR maser", "M22 = the distance was given by Méndez-Delgado et al., 2022, based on
Gaia DR3" (VizieR notes).

#### 19.4.2 Linking a Shen region to a nebula record

- **Eligible records:** the types Russeil applies to (§17.4): Sharpless-only regions and merged records of types HII,
  EmN, Neb and Cl+N. Never SNR, PN, RfN or DrkN. Records with `major ≥ 120′` are excluded (40 in the research run:
  Barnard's Loop, the Cygnus region and similar complexes that hold many WISE regions at different distances).
- **Candidates:** Shen regions W whose centre lies within `s ≤ max(r_N, R_W)`, with `r_N` half the record's major axis
  and `R_W` Shen's (WISE) radius.
- **Best:** the lowest `s / max(r_N, R_W)`; one Shen region may serve several records (the Rosette's NGC 2237, 2238,
  2239 and 2246 all take G206.316−02.103), since it gives a distance, not an identity.
- **Overrides** (`shen_overrides.json`) win over the rule; `wise: null` forbids a link.
- **Report:** every link with its score, the other candidates and their distances, the old and new distance, and a list
  of the changes beyond 50 %, for review.

#### 19.4.3 The Shen distance as a candidate

| Shen row | `method` | `dist.tier` | Evidence | Licence |
|---|---|---|---|---|
| Group I, Gaia (blank or `M22` remark) | `bailer-jones` | `measured` | measured | Gaia (CC BY-NC 3.0 IGO) |
| Group II or III, Gaia | `bailer-jones` | `inferred` | derived | Gaia |
| `maser` remark (22 rows) | `parallax` | `measured` | measured | VizieR terms (not Gaia) |

(Q2 for the Group rule, Q1 for the maser rows.) `Dist − e_Dist` and `Dist + E_Dist` (kpc → pc) give `lo`/`hi`; where
the table prints an error of 0.00 kpc (Orion), the Quantity carries no interval and its `src` says "uncertainty below
the table's 0.01 kpc precision". The src names the region and the group: "Shen et al. 2025, A&A 696, A67, table2:
G209.037−19.377 (Group I), maser parallax of the associated HMSFR (as adopted there)" or "… G005.987−01.191
(Group I): mean Gaia DR3 (Bailer-Jones et al. 2021) distance of its exciting stars".

**Choosing** uses the §18.4.2 ladder unchanged: evidence class (a measured Shen distance beats Russeil's derived one),
then "has an uncertainty", then the smaller fractional uncertainty (a Group II/III Shen distance and Russeil's are both
derived; the more precise wins), then catalogue order (Shen, then Russeil). The loser goes to `alt_distances` with its
reason, and the nebula card gains the "Other distances · not used" rows the galaxy card already has. A PN parallax
(Chornay & Walton) still wins over both, and the types never overlap.

**Expected** (research run, with the maser rows):

| Nebula | Today (Russeil) | Shen region | After |
|---|---|---|---|
| Orion Nebula (M42) | 400 (360–440) pc, derived | G209.037−19.377, Group I, maser | **390 pc**, measured (`parallax`) |
| Lagoon Nebula (M8) | 1,600 pc, derived | G005.987−01.191, Group I, M22 | **1,220 ± 20 pc**, measured |
| Rosette Nebula (NGC 2237) | 1,900 pc, derived | G206.316−02.103, Group I | **1,360 −20/+40 pc**, measured |
| Trifid Nebula (M20) | 2,700 pc | G007.015−00.271, Group I, M22 | 1,240 −30/+40 pc |
| Eagle Nebula (NGC 6611) | 2,000 pc | G016.993+00.873, Group I, M22 | 1,720 ± 10 pc |
| Sh2-289 | 8,500 pc | G218.808−04.558, Group III | 450 ± 40 pc, derived (listed for review) |

Counts: 146 nebulae take a Shen distance (Group I 76, II 10, III 60); 76 of them replace a Russeil distance, 70 were
direction-only. Of the 76: median change −14 %, median |change| 23 %, 45 change by more than 20 % and 13 by more than
50 %. Without the maser rows (Q1), Orion would take the 360 pc Group III region G208.367−19.124 next door, which is
why the maser rows are recommended.

**Licence** (as §18.18 item 1): the Gaia-derived Shen values are CC BY-NC 3.0 IGO inside the CC BY-SA `nebulae`
files. Both nebula `LICENSE.md` files say which values that covers; the manifest `credit` becomes "… ; PN distances
(Chornay & Walton 2021, Gaia EDR3) and HII-region distances (Shen et al. 2025, Gaia DR3): Credit: ESA/Gaia/DPAC";
`LICENSE` item 2 and "Before any commercial use" name them (a commercial build drops the Gaia rows, leaving Russeil's
or no distance). The maser rows are not Gaia values.

### 19.5 Group-averaged CF4 distances

**Who:** a galaxy whose distance candidates are only CF4 `DMtf` and/or `DMfp` (and the Hubble flow), with a CF4 group
(`1PGC` from table2) of `Ngal ≥ 2` in the groups table. Galaxies with any measured distance, SN Ia, SN II, UNGC or
McConnachie candidate are never touched.

**The candidate:** `method: group-member`, tier `inferred`, evidence `derived`; `D` from the group's `DMzp ± e_DMzp`
("Group, weighted average distance modulus, TRGB, cepheid and maser calibrators") with the §18.4.1 conversion, using
the group's `V3k` for the `1/(1+z)` step; the interval widened in quadrature by the group radius:
- for the eight rich clusters (§18.4.6, §19.6), the cited radius;
- otherwise **`group_radius` = the rms angular distance of the group's CF4 members from the group position (groups
  table `RAJ2000`, `DEJ2000`), times `D`**, `inferred`, src "rms projected distance of the N Cosmicflows-4 members from
  the group centre, at the group distance (Space Maps)". For a pair it is half the separation.

**When it wins:** the §18.4.2 ladder. Both are derived and have uncertainties, so the smaller fractional uncertainty
wins: the group when `√((0.4605·e_DMzp)² + (group_radius/D)²) < σ_own/D`. The galaxy's own TF/FP distance goes to
`alt_distances` ("not used: larger uncertainty than its group's distance"). The card note: "Placed at the distance of
its group (Cosmicflows-4 group 1PGC 36487, 121 galaxies), whose average is more precise than its own Tully–Fisher
distance."

**Expected** (research run): of the TF/FP-only OpenNGC galaxies, 1,655 are in CF4 groups with `Ngal ≥ 2` (406 pairs,
366 of 3–4, 302 of 5–9, 581 of 10 or more) and the group wins for every one of them, even with the widening (median own
fractional error 20 %, median group error 8 %). Median change +1.9 %, median |change| 12 %; 422 change by more than
20 % and 42 by more than 50 %. 1,476 TF/FP galaxies are alone in their CF4 "group" and keep their own distance.

**Knock-on:** NGC 4889 has only an FP distance and is in Coma (group 44715), so it and NGC 4889\* move to the Coma group
distance; `build_objects_smbh.py` is rebuilt and its rescale factor changes (still `inferred`, `derived`). The galaxy
manifest's report counts every move by group size and lists the >50 % ones.

### 19.6 Cited radii for Centaurus, Abell 1367, Hercules and Hydra

Radii from **Reiprich & Böhringer 2002** (ApJ 567, 716, astro-ph/0111285; HIFLUGCS), Table 4 column (8), r200 "the
radius within which the mean gravitational mass density ⟨ρtot⟩ = 200 ρc" (§4), in h50⁻¹ Mpc with "H0 = 50 h50
km s⁻¹ Mpc⁻¹, h50 = 1, Ωm = 1" (§1). Velocity dispersions from **Fadda et al. 1996** (ApJ 473, 670,
astro-ph/9606098). CF4 groups from the committed groups snapshot.

| Cluster | Centre | CF4 group (1PGC, Ngal, DMzp) | σ (km/s) | r200 (h50⁻¹ Mpc) | Radius on the sky |
|---|---|---|---|---|---|
| Hydra (A1060) | NGC 3311 | 31478, 67, 33.673 ± 0.046 | 610 +52/−43 (Table 2) | 1.95 +0.08/−0.08 | 1.667° |
| Abell 1367 | NGC 3842 | 36487, 121, 34.796 ± 0.036 | 798 +75/−68 (Table 4, multipeaked, whole cluster) | 2.14 +0.08/−0.07 | 0.983° |
| Centaurus (A3526) | NGC 4696 | 43296, 49, 33.027 ± 0.048 | 447 +56/−36 (Table 5, the A3526a peak = Cen 30) | 1.87 +0.04/−0.03 | 1.766° |
| Hercules (A2151) | NGC 6041 | 56962, 278, 36.004 ± 0.028 | 751 +91/−69 (Table 2) | 1.61 +0.03/−0.04 (`A2151w`) | 0.444° |

- **Radius on the sky** is r200 over the angular-diameter distance of the cluster's Table 3 redshift in the paper's own
  cosmology (z = 0.0114, 0.0216, 0.0103, 0.0369): `D_A = (2c/H0)(1 − 1/√(1+z))/(1+z)` with H0 = 50, Ωm = 1, which
  does not depend on H0. The `where` says "Space Maps arithmetic", as for Fornax and Perseus.
- **`radius_mpc`** (the line-of-sight term) is r200 × 50/74.6 (r200 ∝ h⁻¹, moved to the CF4 scale): 1.31, 1.43, 1.25
  and 1.08 Mpc.
- **Centaurus is two groups in CF4**: Cen 30 (NGC 4696, group 43296) and Cen 45 (NGC 4709, group 43423, Vh 4058). The
  CF4 group used is Cen 30's, so its σ is the Cen 30 peak's (Fadda Table 5, A3526a), not the whole bimodal cluster's
  791. Cen 45 galaxies inside 1.766° and within 3σ of Cen 30's Vh = 3602 km/s would join it; the report lists them.
- **Hercules:** HIFLUGCS's `A2151w` is centred at (241.1465°, 17.7252°), on NGC 6041 (OpenNGC `GPair`, PGC 56962,
  whose CF4 group has 278 galaxies).
- The rule of §18.4.6 is unchanged; existing clusters are byte-identical. The research run counted 13 Hubble-flow
  candidates near Centaurus, 13 near Abell 1367 and Hercules each and 6 near Hydra; the build report gives the members.

### 19.7 Compact tile encoding (`space-maps.object-tiles/2`)

**What makes `galaxies` large** (2026-11-20 snapshot): of 11.57 MB of tiles, `props` is 4.63 MB, `size` 2.98 MB and
`position` 2.20 MB, almost all of it the keys of Quantity objects: `{"src":4291,"tier":"catalogue","unit":"mag","v":14.1}`
is 52 bytes for one number.

**Format /2** (only additive to /1):
- manifest `format: "space-maps.object-tiles/2"` and a **`quantity_table`**: a list of `[src, tier, unit]`, where `src`
  is an index into `src_table` (or the string itself when the dataset has no `src_table`) and `unit` is a string or
  `null` for "no unit";
- a **compact Quantity** is a JSON array: `[v, q]` or `[v, q, lo, hi]`, `q` an index into `quantity_table`;
- a Quantity is compacted only when its keys are a subset of `v, lo, hi, unit, src, tier`, `lo` and `hi` are both
  present or both absent, and `unit` is absent or a string. Anything else (nea's 288 one-sided limits, any extra key)
  stays an object, so the encoding is lossless by construction;
- where: `position.dist`, `position.elements.*`, `alt_distances[].dist`, `size.radius`, `size.angular.*`, `props.*`;
- tiles carry `format: "space-maps.object-tiles/2"`; records are otherwise unchanged (sorted keys, id order).

**Readers.** `_read_tile` and `verify_dataset` expand arrays back to objects (keys in sorted order, the integers and
floats exactly as stored) before `record_defaults`, the `src_table` and validation, so records in memory and in
`/api/objects` are identical to /1's. `load_dataset` accepts /1 and /2; an unknown format is a `DatasetError`. Readers
of /1 are migrated in the same change: `objects_static.py`, `frontend/dev/mock_server.py` (which expands tiles
itself), `build_objects_smbh.py` (reads the galaxy tiles through `load_dataset`) and the tests that read tile JSON
directly. Nothing in the browser reads tiles.

**Writer.** `write_dataset(..., compact=True)` writes /2; the default stays /1, so the Phase 0 fixture keeps exercising
the /1 path. All six build scripts pass `compact=True`: the same code, one argument each.

**Migration proof.** A test loads every dataset from the last /1 commit (`git show`) and from the /2 rebuild and asserts
equal record lists, and equal `/api/objects` JSON for the seven regression cones.

**Sizes** (prototype on the committed data; the build reports print the real ones):

| Dataset | Manifest | Tiles before → after | Tiles gzipped before → after |
|---|---|---|---|
| `galaxies` | 0.90 MB (+ 0.27 MB `quantity_table`) | 11.57 → 5.82 MB | 1.21 → 1.05 MB |
| `nea-exoplanets` | 0.14 MB (+ 0.27 MB) | 11.50 → 7.37 MB | 1.64 → 1.48 MB |
| `hr23-clusters` | 0.03 MB | 9.00 → 5.29 MB | 1.34 → 1.24 MB |
| `nebulae` | 0.05 MB | 0.45 → 0.31 MB | 0.097 → 0.088 MB |
| `bh-curated`, `smbh-curated` | 0.02 MB each | 0.019 → 0.013, 0.008 → 0.006 MB | small |

`galaxies` lands at about **7.0 MB** (12.47 before). §19.5 and §19.6 add a few hundred `group_radius` and alternative
distances; the build's size cap drops from 13 MB to 8 MB. The served JSON (and its gzip) is unchanged.

### 19.8 Licensing, applied repository-wide (§18.18 item 1)

**Where users see the values, and what each place shows:**

| Place | Gaia | CF4/EDD | OpenNGC | Change |
|---|---|---|---|---|
| 3D credits line | star layer, `nea`, `bh-curated`, `hr23`, nebula PN/HII distances | `galaxies`, `smbh-curated` | `nebulae`, `galaxies`, `smbh-curated` | adds the Milky Way glow: "Milky Way glow: NASA/GSFC Scientific Visualization Studio · Gaia DR2: ESA/Gaia/DPAC" (SVS's own credit line), while the `mw` layer is on and the glow visible |
| 3D cards | star cards (Gaia row) | galaxy cards | nebula and galaxy cards | **one `dataRow(o)`** in the registry, built from `o.provenance.dataset` and the `src` of the values the card shows, appended by every card: cluster ("Hunt & Reffert 2024, from Gaia DR3 · Credit: ESA/Gaia/DPAC"), exoplanet (NASA Exoplanet Archive; the host's Gaia row stays on the host card), nebula (adds the Gaia credit when its distance is Chornay & Walton's or a Gaia Shen row), SMBH ("Placed at its galaxy: OpenNGC (CC BY-SA 4.0); Cosmicflows-4 (EDD terms)"), stellar black hole (its companion's paper; Gaia when a Gaia value is shown) |
| 2D Space Maps page (`index.html`) | the fitted sources' Gaia DR3 priors and the hover card's "Catalogue: Gaia DR3" | — | — | a small credits footer: "Gaia DR3 · Credit: ESA/Gaia/DPAC · CC BY-NC 3.0 IGO" with a link to `LICENSE` |
| Analysis page | Gaia DR3 overlay | — | — | the footer's "Gaia DR3 (ESA)" becomes "Gaia DR3 (Credit: ESA/Gaia/DPAC, CC BY-NC 3.0 IGO)" |
| "Turn back the sky" | — (XHIP, d3-celestial) | — | — | none |

A registry test walks every kind's card over the example fixtures and asserts a `Data` row naming each credit whose
values the card shows.

**README:** a "Data and licences" section above "License": the code is MIT; Gaia values are CC BY-NC 3.0 IGO, CF4
values follow EDD's research-and-education terms, OpenNGC-derived files are CC BY-SA 4.0; Space Maps is run as a
non-commercial, educational project; see `LICENSE` for exactly which files, and its "Before any commercial use" list.

**`LICENSE`:** item 2 adds the Shen HII distances and the Milky Way glow image (`frontend/data/milkyway.webp`, NASA SVS
from Gaia DR2); "Before any commercial use" adds both.

### 19.9 Evidence and tiers of every new field

| Field | Tier | Record evidence |
|---|---|---|
| Shen distance, Group I (Gaia or M22) | `measured` | `measured` |
| Shen distance, Group II or III | `inferred` | `derived` |
| Shen distance, maser row | `measured` | `measured` |
| Russeil distance when not used | `inferred` (in `alt_distances`) | — |
| CF4 group distance (`group-member`) | `inferred` | `derived` |
| `props.group_radius`, computed | `inferred` | — |
| `props.group_radius`, cited cluster radius | `catalogue` | — |
| the line-of-sight spread `δ` | illustrative; zero in the Evidence view; a card note | unchanged |
| the four clusters' σ and radii | `catalogue` (in `clusters.json`, with `src`/`where`) | — |
| home markers | — (the Sun by definition; the centre from Sgr A\*'s `measured` record) | shown in the Evidence view |
| the capped lensing look | illustrative | unchanged |
| planet bands, atmospheres, rings | illustrative | hidden in the Evidence view |

### 19.10 Test plan

**Backend** (`uv run pytest`, offline):
- `test_objects_static.py`: /2 round trip (every Quantity shape: with and without interval, string `v`, int and float,
  no unit, one-sided interval stays an object, an extra key stays an object); a /1 dataset still loads; an unknown
  format fails; `verify_dataset` on /2; the `quantity_table` index out of range fails; `compact=False` output is
  byte-identical to today's; the provenance of a static source changes after its manifest changes (mtime), in the same
  response.
- `test_objects_migration.py` (new): every dataset, /1 (`git show` of the last /1 commit) against /2: equal records and
  equal `/api/objects` JSON for the seven regression cones.
- `test_build_nebulae.py`: Shen parsing (kpc → pc, asymmetric errors, 0.00 errors → no interval, `Remarks`, `Group`);
  the link rule (eligible types, the 120′ guard, score, one region serving the four Rosette records, overrides);
  evidence per group and remark; the ladder against Russeil (class, then fractional error) with Russeil in
  `alt_distances`; the expected table of §19.4.3 (Orion 390 pc measured `parallax`, M8 1,220 pc, the Rosette 1,360 pc);
  the Crab and PNe unchanged; the licence text and `credit`; the report's counts; `--check`.
- `test_build_galaxies.py`: the `1PGC` join; `group_radius` (rms, pairs, the cited radii for the eight clusters); the
  candidate only for TF/FP-only galaxies; the win condition both ways; measured or SN Ia galaxies untouched; the four new
  clusters (σ, radius, membership on synthetic rows and counts on the snapshot); the size budget (≤ 8 MB); `--check`.
- `test_build_smbh.py`: NGC 4889\* follows its host's new distance; the rescale factor; `--check`.
- `test_online.py` (marked `online`, skipped here); `conftest.py`: skipped without `--online`, run with it.
- `test_objects_api.py`: `--check` on all six datasets; the Orion and M8 cones return the new distances; a Coma cone
  returns NGC 4889 at the group distance.

**Frontend** (`node --test frontend/tests/*.test.mjs`):
- `scene3d-registry.test.mjs`: `EVIDENCE_HIDES_FEATURES` true and the sphere features per planet in both views;
  `dataRow` for every kind over the fixtures; the nebula card's "not used" rows and Shen notes; the group-member note
  with the depth sentence; the SMBH card's "too small to draw" text.
- `scene3d-objects.test.mjs`: `lensingItems` cap (M31\* from the Sun: marker only; at 200 px semi-major: drawn, factor
  of the drawn size; Sgr A\* inside the Milky Way: uncapped); `smbhVisible` with the parent behind the camera;
  the line-of-sight spread (deterministic, within ±`group_radius`, zero in the Evidence view, no spread without
  `group_radius`); `homeMarkers` (cosmos, the galaxy-frame fade, the 30 px merge, the Evidence view).
- `scene3d-speed.test.mjs` (new): the scripted trips of §19.3.6.

### 19.11 Work split

`scene3d.js` has one owner: slice R.

| Slice | Model | Files (exclusive) | Depends on |
|---|---|---|---|
| A. Tile format /2, provenance reload | Sonnet | `objects.py` (format constants), `objects_static.py`, `frontend/dev/mock_server.py` (tile expansion), the one `compact=True` argument in all six build scripts, all six `frontend/data/objects/*/` rebuilds, `test_objects_static.py`, `test_objects_migration.py` (new), tests that read tile JSON | this section |
| O. `online` marker | Sonnet, in parallel with A | `pyproject.toml` (markers), `backend/tests/conftest.py`, `backend/tests/test_online.py` | — |
| N. HII distances | Sonnet, after A | `build_objects_nebulae.py`, `backend/data/sources/nebulae/**`, `frontend/data/objects/nebulae/**`, `test_build_nebulae.py`, nebula fixtures | A |
| G. Group distances, four clusters, SMBH rebuild | Sonnet, after A, in parallel with N | `build_objects_galaxies.py`, `backend/data/sources/galaxies/**` (I write the four `clusters.json` entries), `frontend/data/objects/galaxies/**`, `build_objects_smbh.py`, `frontend/data/objects/smbh-curated/**`, `test_build_galaxies.py`, `test_build_smbh.py`, galaxy fixtures | A |
| F. Frontend pure modules | Sonnet, in parallel with A, N, G | `scene3d-registry.js`, `scene3d-objects.js`, `scene3d-nav.js` (if the speed fix lands there), their tests, `scene3d-speed.test.mjs` | this section |
| R. Renderer and pages | Sonnet, after F | `scene3d.js`, `scene3d-shaders.js`, `scene3d-main.js`, `scene3d-card.js`, `scene3d.html`, `scene3d.css`, `index.html`, `analysis.html` and their CSS | F; N's and G's data for the checks |
| D. Docs, licences, integration, review | me | this doc, `docs/technical-reference.md`, `README.md`, `LICENSE`, `test_objects_api.py` | all |

Haiku runs both suites and `--check` on all six datasets after each slice.

Commits: (1) this design; (2) tile format /2 and the six rebuilds; (3) the `online` marker; (4) HII distances;
(5) group distances, the four clusters and the SMBH rebuild; (6) frontend pure modules; (7) renderer and pages;
(8) docs, README and `LICENSE`.

### 19.12 Browser checks

On a fresh backend (or `--reload`), the real app in a foreground tab with real-time rAF; frame times before (the
current `main`) and after, on the same patches:
- **M31 rings from the Sun** (10.6847, 41.2690): two markers on M31, no rings; flying in, the look appears at about
  180 px semi-major; the M31\* card's text.
- **Virgo up close** (M87, then 2 Mpc out sideways): group members spread in depth, not a sheet; the Evidence view
  shows the sheet at the group distance; a member's card note.
- **An elliptical glow close up** (M87 at 3 radii): no visible banding.
- **The frame switch HUD** (Sun → M87, Sun → TRAPPIST-1 e): no tiny speed values mid-trip.
- **The Sun marker in `cosmos`**: from Virgo one "Milky Way · the Sun is here" marker; at 100 kpc the two markers and
  labels; picking each.
- **The Evidence view on Jupiter and Saturn**: plain discs, no ring.
- **Orion (83.82, −5.39) and M8 (270.9, −24.38)**: the new distances, measured, with Russeil as not used; the Data row
  with the Gaia credit (M8).
- **One Centaurus-cluster galaxy**: at the Cen 30 group distance with the cited radius, derived, with the note.
- **Regression:** TRAPPIST-1, the Pleiades, Orion, the Galactic Centre, M31, M87 (including the flight into
  `cosmos`), the LMC across the 60/40 kpc boundary; the Evidence view at each; the credits line at 375, 768 and 1280
  px, and the 2D page's and analysis page's credits.

### 19.13 Open questions

1. **Shen's maser rows.** 22 of Shen's 459 rows take their distance from a VLBI maser parallax "as adopted there", not
   from Gaia. *Recommendation:* use them (`parallax`, `measured`, not Gaia-licensed), because they are the
   catalogue's own adopted value and the better measurement; without them Orion would take a single-star region next
   door at 360 pc. The alternative is Gaia rows only, with Orion staying at Russeil's 400 pc.
2. **Evidence of a Shen distance.** *Recommendation:* Group I (several exciting stars with consistent distances, "ought
   to be reliable") `measured`; Groups II and III (one star carries the placement) `derived`, which also lets the
   ladder compare them with Russeil on precision. Alternatives: all `measured` (as the PN central stars), or all
   `derived`.
3. **The CF4 group rule.** *Recommendation:* as §19.5: TF/FP-only galaxies, groups of `Ngal ≥ 2`, interval widened by
   the rms projected member radius, the group wins on fractional error (1,655 galaxies). Alternatives: `Ngal ≥ 5`
   (about 880), or no widening (understates the error).
4. **The sheet fix.** *Recommendation:* the illustrative line-of-sight spread within `group_radius` in the normal view,
   exact group distance in the Evidence view, a card note (§19.3.4). The alternative is to keep the sheet and add only
   the note, which leaves 1,800 records drawn as flat planes.
5. **Encoding scope.** *Recommendation:* `compact=True` on all six datasets (one argument each; about 15 MB saved in
   the repository; the migration test covers each). The alternative is `galaxies` only.
6. **The `online` marker.** *Recommendation:* implement it with the four live smoke tests of §19.3.2, which catch an
   upstream changing a pinned table. The alternative is to delete the README sentence.

### 19.14 Decisions at approval (2026-11-20)

The open questions of §19.13 were answered as follows. Where an earlier part of §19 says otherwise, this section wins.

1. **Shen's maser rows: used**, `method: parallax`, `measured`, not Gaia-licensed; a VLBI maser parallax is the
   better measurement, and it keeps Orion from taking the neighbouring single-star region.
   - The `src` names the original maser-parallax paper when Shen's table or text gives one. **Shen's table gives no
     per-row reference** (its `r_Line` column is the reference of the velocity line, not the distance), and its §3.2
     says only that the maser parallaxes were "collected from the literature (e.g., Reid et al. 2019; VERA
     Collaboration et al. 2020; Xu et al. 2023; Bian et al. 2024, and references therein)", Fig. 3 "primarily from
     Reid et al. (2019)". So each maser `src` says: "VLBI maser parallax of the associated HMSFR, as adopted by Shen
     et al. 2025 (table2 gives no per-row reference; §3.2: primarily Reid et al. 2019)".
   - Licence labelling per row: Gaia-derived rows carry the Gaia credit (and count for the credits line and the
     `Data` row); maser rows do not.
2. **Evidence of a Shen distance: accepted.** Group I `measured`; Groups II and III `derived` (tier `inferred`),
   compared with Russeil on precision through the ladder. **Why** (recorded in §19.4.3): the parallaxes are measured,
   but tying a region to a single star is an inference; a Group I region has several stars with consistent
   distances, and a planetary nebula's central star is unambiguous, which is why PNe stay `measured`. The build
   report lists every nebula whose distance changes by more than 50 %, with its Shen group, for review.
3. **The CF4 group rule: accepted as §19.5** (TF/FP-only galaxies, groups of 2 or more, the interval widened by the
   rms projected radius, half the separation for pairs, the group winning on fractional error). The card note names
   the group id and its size; the galaxy's own TF/FP distance is listed as "not used". The report counts the moves
   from pairs and from groups of 3–4 separately. `smbh-curated` is rebuilt for NGC 4889\* and its test updated.
4. **The sheet fix: accepted**, with conditions:
   - **deterministic**: each offset comes from `hashUnit(id, 'los')`, so a galaxy sits in the same place on every load;
   - **bounded**: a drawn position never leaves the record's own distance interval or the group radius, whichever is
     smaller; the distribution (a smooth bell, the sum of two hashed uniforms, scaled to that bound) shows no shell
     or edge;
   - **Evidence view**: the exact group distance (the sheet);
   - **card**: the adopted group distance and interval as today, plus the note "Drawn depth within its group is
     illustrative; the distance above is its group's.";
   - **hosted black holes follow their galaxy's drawn centre** (NGC 4889\* with NGC 4889); "Go there" and picking use
     the drawn position;
   - **tests**: determinism, the bounds, and the Evidence view at the exact distance.
5. **Encoding on all six datasets: accepted.** Conditions:
   - the server reads both `/1` and `/2` throughout;
   - each dataset has a migration test: decoding its `/2` tiles gives exactly the records its `/1` tiles gave,
     **before any data change of this phase**, so the format change and the data changes land in separate commits;
   - `/api/objects` returns identical records for every regression patch before and after the format commit;
   - every `--check` stays byte-identical;
   - the sizes per dataset, raw and gzipped, before and after, are reported.
6. **The `online` marker: implemented** with the four live smoke tests. They never run in the default `uv run pytest`,
   in the autodeploy or in any deploy path; they are informational. Each names the host and the pinned table or hash
   it checked and fails with a message saying what changed upstream. They stay small: no full re-downloads of large
   files.

Everything else in §19 is approved as written.

### 19.15 Implementation notes (stage 2, 2026-11-20)

What the build changed from the design above, the browser checks, and what is left rough. The design text is not
edited to match; where the two differ, this section describes what ships.

**Tile format /2 (§19.7)**
- `objects.TILE_FORMAT` stays `space-maps.object-tiles/1` (the schema test pins it); `TILE_FORMAT_2` and
  `TILE_FORMATS` are new. The writer compacts only Quantities whose `src` and `tier` are strings (all of them in
  practice) and refuses a list where a Quantity belongs. `alt_distances` sources are not in `src_table` (they never
  were), so their `quantity_table` entries hold the string.
- The format commit changed no data: `/api/objects` returned byte-identical records for the seven regression patches
  before and after it, every `--check` was byte-identical, and `test_objects_migration.py` decodes each dataset to the
  records its `/1` tiles held at `3d12c9c` (via `git archive`). `nebulae`, `galaxies` and `smbh-curated` left that
  baseline list in the commits that changed their data, as §19.14 item 5 asks; a permanent round-trip test covers all
  six.

| Dataset | Manifest before → after | Tiles before → after | Tiles gzipped before → after (gzip -9 per file, summed) |
|---|---|---|---|
| `galaxies` (format only) | 0.90 → 1.16 MB | 11.57 → 6.18 MB | 1.21 → 1.06 MB |
| `galaxies` (after §19.5, §19.6) | 1.50 MB | 6.47 MB | 1.11 MB |
| `nea-exoplanets` | 0.14 → 0.41 MB | 11.50 → 7.44 MB | 1.64 → 1.49 MB |
| `hr23-clusters` | 0.032 → 0.032 MB | 9.00 → 5.31 MB | 1.34 → 1.24 MB |
| `nebulae` (format only; after §19.4) | 0.055 → 0.061; 0.124 MB | 0.449 → 0.319; 0.333 MB | 0.097 → 0.089; 0.096 MB |
| `bh-curated` | 22 → 24 KB | 18.7 → 12.8 KB | 7.2 → 6.4 KB |
| `smbh-curated` | 16 → 17 KB | 8.1 → 5.5 KB | 1.8 → 1.7 KB |

  `galaxies` is 12.47 MB before and **7.97 MB** after, under the build's new 8 MB cap with about 25 KB to spare (the
  1,650 group-distance `src` strings and the build report grew the manifest). The repository's six dataset folders went from
  33.7 MB to 21.7 MB.

**HII distances (§19.4)**
- **Eligibility** is every OpenNGC record of type HII, EmN, Neb or Cl+N plus the Sharpless-only regions, not only the
  Sharpless-merged records (§19.4.2's wording). The research counts of §19.4.1 used this set, and the narrow reading
  gave 108 links instead of 146.
- 146 links, **141 adopted**: Group I 76, Group II 10, Group III 55; by remark 97 blank, 26 `M22`, 13 `maser`, 5
  `maser,M22` (18 maser rows, `measured`, `parallax`, no Gaia credit). **71 Russeil distances replaced, 70
  direction-only regions placed**; 77 keep Russeil (5 because a Group II/III Shen distance was less precise, 54 with no
  Shen region in range, 18 excluded as ≥ 120′). Of the 71: median change −14.4 %, median |change| 22.2 %, 40 change by
  more than 20 % and **9 by more than 50 %**, listed in the report for review: IC 1470 4,200 → 2,050 pc (II), NGC 1931
  5,200 → 2,150 (I, M22), the Trifid 2,700 → 1,240 (I, M22), Sh2-135 1,200 → 2,130 (II), Sh2-168 2,500 → 4,960 (I),
  Sh2-207 7,500 → 3,410 (I, M22), Sh2-209 10,100 → 2,840 (I), Sh2-266 2,000 → 4,280 (I, M22), Sh2-305 4,300 → 2,130 (I).
- Final nebula distances: 59 PN parallaxes, 141 Shen, 77 Russeil, 420 direction-only; 560 `measured`, 137 `derived`.
- Sh2-289 (§19.4.3's review case) keeps Russeil's 8,500 pc: Shen's Group III 450 pc is derived too and less precise
  on the ladder. NGC 6611 is excluded by the 120′ guard and keeps Russeil's 2,000 pc; IC 4703 (the Eagle's nebula
  record) is placed at Shen's 1,720 pc.
- Shen's table gives no per-row reference for its maser distances, so each maser `src` says so (§19.14 item 1).
- The nebula `licence_name` became "CC BY-SA 4.0 (OpenNGC data); Gaia-based PN and HII-region distances CC BY-NC 3.0
  IGO", and the credit names both Gaia sources.

**Group distances and the four clusters (§19.5, §19.6)**
- **The CF4 groups table's positions are wrong for some rows.** Group 43296 (Cen 30, around NGC 4696 at 192.2°,
  −41.3°) is listed at (235.1487°, −71.6948°), and its `GLON`/`GLAT` are wrong too; 195 of 38,023 groups lie more than
  1° from their members' mean and 156 more than 10°. So the group centre is always the **spherical mean of its CF4
  members**, and `group_radius` is the rms about it (a pair gets exactly half its separation). The snapshot keeps the
  groups' `RAJ2000`/`DEJ2000` only for the report's upstream note.
- **1,652 galaxies moved** to a group distance: 405 from pairs, 366 from groups of 3–4, 301 of 5–9, 384 of 10 or more,
  196 in the rich clusters; the group won every time it was a candidate. 1,469 TF/FP-only galaxies keep their own
  distance (alone in CF4, or in a group the groups table lacks). Median change −0.1 %, median |change| 11.7 %, 416
  over 20 %, 37 over 50 % (listed in the report). NGC 1058 moved from its own TF 2.34 Mpc to its pair's 8.39 Mpc and
  left the context set (161 → 160).
- **Clusters:** Centaurus 10, Abell 1367 10, Hercules 6, Hydra 5 Hubble-flow members (Virgo 119, Fornax 3, Coma 35,
  Perseus 21 unchanged). No Cen 45 galaxy joined Centaurus. `clusters.json`'s four new `radius_mpc` entries carry
  `"tier": "inferred"` (converted from h50 units); the four old ones are `catalogue`.
- **NGC 4889** moved from its FP 103.65 Mpc to the Coma distance, 92.876 (89.78–95.97) Mpc; NGC 4889\* follows, its
  mass factor 1.00436 → 0.899961 (1.89 × 10¹⁰ M☉, still `inferred`).
- `build_objects_galaxies.py --refresh --only ROLE,…` refreshes named inputs only; the CF4 re-snapshots came from
  CfA (IDIA served `groups` bytes that hash differently).

**Frontend**
- The lensing cap returns marker-only black holes on a `.markerOnly` list beside the drawn items; `lensVisible` keeps
  their markers. `projectAxes` reports `inside` for an item behind the camera, so `smbhVisible` also requires the
  camera to be within the galaxy, or the item to be in front (`forward`).
- **HUD speed.** The cause was not the frame switch: during an autopilot turn the camera does not move, the smoothed
  speed decays, and the HUD's 1e-15 pc/s threshold printed the tail (6.8e-9 AU/s is 3.3e-14 pc/s); the same tail
  followed every arrival. `SpeedTracker` and `hudSpeed` (`scene3d-nav.js`) now show "turning", then the speed, then
  "0 · cruise …". The browser check found one more source: a camera at rest has no trip peak to compare with, so
  float-level drift showed as 7.6e-9 AU/s; `hudSpeed` also treats anything below 1e-6 of the cruise speed as rest. The
  literal acceptance of §19.3.6 cannot hold at the end of a log-distance trip (the real final approach is slower than
  1e-6 of the peak), so there the HUD reads "0 · cruise".
- **Dither.** Applied over the whole glow quad, it lit the quad's empty corners by up to half an 8-bit step, which
  showed as a straight edge under a contrast boost. It now fades in over the glow's own first step.
- The galaxy depth spread uses `hashUnit(id, 'los') + hashUnit(id, 'los2') − 1` (a triangular bell), bounded by the
  smaller of `group_radius` and the record's own interval; the store re-points positions when the Evidence view
  toggles, and supermassive black holes follow their galaxy's drawn centre.
- `dataRow(o)` puts a Data row on every card; a stellar-mass black hole's card carries the Gaia credit when its host is
  a `gdr3:` star. The Milky Way glow's credit text and link are in `scene3d-main.js`, not read from `milkyway.json`.
  The 2D page's footer is hidden in "Turn back the sky" mode, which shows no Gaia values.

**Browser checks (2026-11-20, fresh backends: this tree on :8011 and `origin/main` before Phase 4 on :8012; a headed
Chromium on a real Wayland display with real-time rAF; 1280 × 800 unless stated)**
- **M31 from the Sun:** at the start view M31's semi-major axis is 58.7 px; M31\* is drawn with a 2.9 px shadow (its
  look a fifth of the galaxy's radius, "Drawn enlarged ×3e7"), M32\* is a marker (cap 0.13 px). Before: two 9 px
  shadows in 36 px quads. The M31\* card has its Data row.
- **Virgo up close:** seen edge-on from 7 Mpc to the side, the Evidence view shows the Virgo members as a flat sheet and
  the normal view as a cloud. Over the 149 group-placed galaxies in the cone the offsets fill the bound as a bell (no
  shell, max |t| 0.89), and all are zero in the Evidence view. M 100's card: "16.1 ± 1.7 Mpc", "Group radius 1.7 Mpc",
  the cluster note and "Drawn depth within its group is illustrative; the distance above is its group's."
- **Elliptical glow close up** (M87 at 3 radii, brightness ×4): concentric banding before, smooth after, no quad edge.
- **Frame-switch HUD** (Sun → M87, 240 samples): before, the speed counted down to 5.4e-9 AU/s after arriving; after,
  "turning", then Mpc/s through the switch into `cosmos`, then "0 · cruise 34.7 kpc/s", with no speed below 1e-6 pc/s.
- **Home markers:** from Virgo one merged "Milky Way · the Sun is here"; at 104 kpc "Sun · you started here" and
  "Milky Way centre · Sgr A\*" on the Milky Way billboard; picking the Sun there opens its card.
- **Evidence view on Jupiter and Saturn:** plain discs; Saturn's ring and both planets' bands are gone.
- **Orion:** 390 pc, measured, "VLBI maser parallax", Russeil's 400 ± 40 pc "not used", Data row without the Gaia credit.
  **M8:** 1,220 ± 20 pc, measured, Russeil's 1,600 "not used", Data row with the Gaia credit; the Trifid 1,240 +40/−30 pc.
- **A Centaurus galaxy** (NGC 4603): 39.8 ± 1.5 Mpc at the Cen 30 group distance, its own TF 32 Mpc "not used", group
  radius 1.25 Mpc (inferred), both notes.
- **Regression:** TRAPPIST-1, the Pleiades, Orion, the Galactic Centre, M31, M87 (the flight into `cosmos` above) and the
  LMC look as before, apart from fewer counted black holes (SMBHs whose galaxy is behind the camera are no longer
  counted) and the new credits. The LMC path switches to `cosmos` once past 60 kpc and back once below 40 kpc, with
  no switch at 55 or 45 kpc. The Evidence view at each patch draws outlines and markers only.
- **Credits:** at 375 px the 3D credits line is three lines and scrolls; at 768 and 1280 px it is 127 px tall; no
  horizontal overflow. The 2D page shows "Gaia DR3 · Credit: ESA/Gaia/DPAC · CC BY-NC 3.0 IGO" at all three widths
  without overlap; the analysis footer reads "Gaia DR3 (Credit: ESA/Gaia/DPAC, CC BY-NC 3.0 IGO)".
- **Frame times** (rAF deltas over 3–4 s, interleaving the old and new builds per patch): M87, M31 and TRAPPIST-1 all
  16.67 ms mean, p95 16.8 ms, before and after; Virgo from the side, M87 at 3 radii and the Sun → M87 trip 16.7 ms
  mean after. The display is 60 Hz, so the measure is capped by vsync: Phase 4 adds no dropped frames, but a cost
  under one refresh interval would not show. In one long run every patch, old build included, dropped to about 17.8
  ms from the same moment on, an environmental change, so that run's numbers are not compared.

**Left rough**
- The credits line lists what the payload holds, not what is drawn: at 100 kpc it still names the Gaia star layer and
  the exoplanet archive (behaviour since Phase 3).
- Star labels (Neptune, Regulus) can sit on a planet's disc in the Solar system scene (since Phase 0).
- `galaxies` is 25 KB under its 8 MB cap; the next data change there may need a smaller build report.
- Nine HII distances change by more than 50 % and are listed in the report for review; Shen's Group III regions that
  disagree with Russeil are decided by precision alone.
- The home ring and the old galaxy-frame Sun marker were not looked at together between 20 and 40 kpc, where both can
  show.
- The Galactic Centre's Gaia cone took 176 s to load cold (the upstream archive, the same before and after).

## 20. Phase 5: time and behaviour (design)

Status: **designed and approved 2026-11-20** (decisions at approval in §20.17), **implemented 2026-11-20** (implementation notes in §20.18). Sections of §1–§19 that Phase 5 changes
will carry a "Phase 5 change" note pointing here. Where this section and an earlier one disagree, this one wins.

Phase 5 is the second of the follow-up phases of §18.16: orbit animation over time, the general evidence rule for
hosted kinds (§17.15, approval condition 2), and the cluster member-star highlight (§16.12). "Turn back the sky"
(Phase 6) and lensing and real images (Phase 7) are out of scope; Phase 5 only builds the time model Phase 6 will reuse.
The fourth Phase 5 item of §18.16, a per-galaxy `kpc` frame, is conditional on showing resolved stars of other
galaxies, which nothing does yet, so it stays open and unbuilt.

Every external fact below was checked live on **2026-11-20**:
- IMCCE SkyBoT (`ssp.imcce.fr/webservices/skybot/api/conesearch.php` and `resolver.php`): the output fields, the frame
  and epoch of its state vectors, and the range of epochs it serves (§20.2);
- the two-body drift of SkyBoT states, measured against SkyBoT itself for nine bodies (§20.5);
- ERFA's `plan94.c` and `moon98.c` (github.com/liberfa/erfa, `master`), for the accuracy statements the client
  ephemeris inherits;
- the JPL DE440 header (`ssd.jpl.nasa.gov/ftp/eph/planets/ascii/de440/header.440`), for the Earth–Moon mass ratio;
- the Gaia archive (ESA TAP), for the largest proper motion in Gaia DR3;
- VizieR through the CfA mirror, with IDIA answering the same metadata, for the HR24 members table; CDS
  (`vizier.cds.unistra.fr`) did not answer, and no mirror served the catalogue's `ReadMe` file.

Numbers measured here come from scripts run against those services and the committed data; the build reports and the
tests give the final ones.

### 20.1 Decisions at a glance

| Question | Decision |
|---|---|
| The time model | A pure, DOM-free module, **`frontend/js/blink/skyclock.js`**: one `SkyClock` per page holding the sky time (a TT Julian Day), the rate (sky days per wall second, signed), play/pause, a range, "now", and a `tweenTo` for scripted trips. The 3D view uses it now; Phase 6's "Turn back the sky" replaces its own `jd0 → jd1` tween with it. The time bar (DOM) is a separate file (§20.3). |
| The 3D view's range | **1900-01-01 to 2100-01-01 TT**, the range `/api/objects` accepts (`mjd` 15020–88069, §4.1). Q1. |
| Planets and the Moon | Evaluated in the browser from `ephem.js` (ERFA plan94 and moon98, already shipped for the 2D rewind), the same algorithms the server's astropy built-in ephemeris uses. Earth comes from the Earth–Moon barycentre and the Moon. A constant per-body **anchor** makes the drawn position equal to the server's at the payload's epoch, so starting the clock never makes anything jump (§20.4.1). |
| Dwarf planets | Not from the ephemeris: they come from SkyBoT, so they move like asteroids and comets (§20.4.2). The checklist grouped them with the planets. |
| Asteroids and comets | SkyBoT returns a heliocentric **state vector** (position and velocity, equatorial, at a reference epoch on a 10-day grid) that the backend throws away today. The backend keeps it in the record (`position.osc`, §20.11), and the client propagates it as a two-body orbit around the Sun (universal variables, so hyperbolic comets work), anchored like the planets (§20.4.2). |
| Exoplanets and binary black holes | `orbitPlacement` at the clock's date, precompiled per record so that a frame does no hashing or allocation (§20.4.3). |
| Valid ranges | Per source, stated on cards and in the time bar (§20.5). Beyond its range a record is drawn **greyed** in the normal view and is **hidden in the Evidence view**, because its placement is then an extrapolation (illustrative). Q2. |
| Re-querying `/api/objects` | Only small bodies need it (the planets are computed in the browser, static datasets do not depend on the date). The page re-queries with the new `mjd` when the clock **settles** (paused for 1.5 s) more than one day from the payload's epoch and inside SkyBoT's range. While the clock plays it never re-queries (§20.6). Q3. |
| Stars | Stay fixed at their catalogue epoch (2016.0 for Gaia). Proper motion is **not** applied in Phase 5: within 1900–2100 the worst case is Barnard's star, 20′ off at 1900. Phase 6 brings space motion to the shared catalogues (§20.7). Q1. |
| Illustrative motion | May animate, and stays visibly illustrative: orbit lines are styled by their evidence (solid measured, dashed derived, dotted illustrative), the label of an illustrative moving body carries ◌, and the time bar lists what is moving and on what evidence (§20.4.4). Q5. |
| General rule for hosted kinds | **A system drawn as one group marker takes its host's evidence; a resolved system draws each record with its own.** No special case for any kind: in the Evidence view TRAPPIST-1's seven planets and Cyg X-1's black hole appear as their host's group marker in the galaxy frame, and stay hidden inside their system. Grouping uses each orbit's size, not where the body is on it (§20.8). |
| Cluster member highlight | §16.12 design (a), using **HR24's members table**: one static member file per cluster within 500 pc (695 clusters, 89,738 members), fetched when the cluster is selected, and drawn as rings on the payload stars that are members (§20.9). Q4. |
| A selected small body's orbit | Its osculating orbit is drawn while it is selected, dotted beyond its valid range. This is new scope, so it is asked as Q6 (§20.10). |

### 20.2 Sources, facts and dates (checked 2026-11-20)

| Fact | Checked how | Used for |
|---|---|---|
| SkyBoT `-output=all` (cone search and resolver) returns, per object, `"position (au)": {x, y, z}`, `"velocity (au/d)": {x, y, z}` and `ref_epoch` (a JD), besides the fields `movers.parse_skybot` reads today. | Live JSON for a cone at (150°, +10°), JD 2461000.5, and for Ceres by name. | §20.4.2, §20.11 |
| The vectors are **heliocentric, equatorial (ICRF axes)** and refer to `ref_epoch`, not to the requested epoch. With Earth from astropy, `Earth(t) + dg · û(RA, Dec)` equals `position + velocity · (t − ref_epoch)` to about 1e-4 AU for Ceres at two epochs; the rest is light time (0.013 d × 0.0094 AU/d). Rotated as if ecliptic, the residual is 0.4–0.7 AU. | Script against the live resolver and `objects_live.earth_xyz`. | the frame and epoch of `position.osc` |
| `ref_epoch` is a whole Julian Day divisible by 10 at or before the requested epoch in every probe: 2461000.5 → 2461000; 2461001.2 → 2461000; 2461100.5 → 2461100; 2461364.5 (today) → 2461360; 2415020.5 → 2415020. So the state can be up to about 10 days older than the query. | Live probes. | the anchor (§20.4.2) |
| SkyBoT serves epochs from between **1890-02-08 and 1890-02-12** (JD 2411406.5 refused, 2411410.5 served) to between **2060-03-21 and 2060-03-26** (2473539.5 served, 2473544.5 refused: "The requested time span does not exist, or is temporarily unavailable"). | Bisection on the live resolver (Ceres). | §20.5, §20.6 |
| ERFA `plan94`: "From comparisons with JPL ephemeris DE102, they quote the following maximum errors over the interval 1800-2050" (L, B in arcsec; R in km): Mercury 4, 1, 300; Venus 5, 1, 800; EMB 6, 1, 1000; Mars 17, 1, 7700; Jupiter 71, 5, 76000; Saturn 81, 13, 267000; Uranus 86, 7, 712000; Neptune 11, 1, 253000. "Over the interval 1000-3000, they report that the accuracy is no worse than 1.5 times that over 1800-2050." For np = 3 it returns the Earth–Moon barycentre. | `plan94.c` notes 3 and 5. | §20.5 |
| ERFA `moon98`: "Comparisons with ELP/MPP02 over the interval 1950-2100 gave RMS errors of 2.9 arcsec in geocentric direction, 6.1 km in position … The worst case errors were 18.3 arcsec in geocentric direction, 31.7 km in position". | `moon98.c` note 3. | §20.5 |
| astropy 8.0.2's built-in ephemeris (the server's `ephem` source) uses `erfa.epv00` for the Earth and the Sun, `erfa.moon98` for the Moon and `erfa.plan94` for the planets. | The installed `astropy/coordinates/solar_system.py`. | the anchor (§20.4.1) |
| DE440's Earth–Moon mass ratio `EMRAT` = 81.30056822149722. | DE440 header, group 1041. | Earth from the barycentre |
| Earth computed as `plan94(EMB) − Moon / (1 + EMRAT)` differs from `epv00` by **2,081 km rms and 6,496 km at most** over 1900–2100 (23,565 dates, every 3.1 d). | pyerfa script. | the anchor (§20.4.1) |
| Gaia DR3's largest proper motion is Barnard's star, `gdr3:4472832130942575872`: pmRA −801.55, pmDec 10,362.39 mas/yr (pm 10,393.349 mas/yr), parallax 546.98 mas, RV −110.47 km/s. | ESA TAP, `gaiadr3.gaia_source`, `ORDER BY pm DESC`. | §20.7 |
| HR24 has a members table, `J/A+A/686/A42/members` ("Member stars of clusters (table 2)"), with `Name`, `ID`, `GaiaDR3`, `inrt` (within the King tidal radius), `Prob` (membership probability), positions at 2016.0, mean proper motions, parallax and photometry. Rights URI: the VizieR licence page, as for the pinned clusters table. A list constraint (`ID==2,=3`) works on the CfA ASU interface. | ASU `-meta.all` on CfA and IDIA; a live query. | §20.9 |
| The Pleiades (`Melotte_22`, ID 4423) has **1,721** member rows, the clusters table's `N`; 1,014 have `Prob ≥ 0.5`, and they are exactly the 1,014 with `inrt = 1`; 1,484 have G < 18. | Live query of the members table. | §20.9 |
| The pinned clusters snapshot sums `N` to **1,291,929** members. Within a `dist50` of 250 / 500 / 1,000 / 2,000 pc there are 234 / **695** / 1,669 / 3,455 clusters with 24,373 / **89,738** / 193,208 / 407,651 members. | The committed `clusters-hr24-2026-11-18.csv.gz`. | §20.9, Q4 |

### 20.3 The shared clock (`skyclock.js`) and the time bar (`timebar.js`)

**`skyclock.js`** (new, pure, imports `skytime.js` only):

```js
export const RATES = [1/24, 0.25, 1, 7, 30.436875, 365.25, 3652.5];   // sky days per wall second: 1 h, 6 h, 1 d, 1 wk, 1 mo, 1 yr, 10 yr
export class SkyClock {
  constructor({ jd, minJd, maxJd, rate = 1, nowMs = () => Date.now() })
  jd; minJd; maxJd; rate; playing;          // jd is TT; rate is signed (negative runs backwards)
  get mjd()                                  // jd - 2400000.5 (TT; TDB - TT is under 2 ms and ignored, as in section 16.6)
  tick(wallMs) -> { jd, changed, limit }     // advances by rate * wallMs / 1000 days while playing; a tween overrides it
  play(); pause(); toggle();
  setRate(r); faster(); slower(); reverse(); // faster/slower step through RATES, keeping the sign; reverse flips it
  setJd(jd, { source })                      // clamps to the range; source is 'user' | 'now' | 'tween' | 'query'
  jumpToNow()                                // jdNow(nowMs()), clamped
  tweenTo(jd, { durationMs, ease })          // a scripted trip (Phase 6); tick() follows it and ends paused at jd
  settled(wallMs, quietMs = 1500) -> bool    // paused (or a tween ended) and jd unchanged for quietMs: the re-query trigger
  on(event, fn)                              // 'change' | 'limit' | 'settle' | 'rate'
}
export function jdNow(ms)                    // UTC from the wall clock, then TT = UT + deltaT(year) (skytime.deltaT)
export function clockText(clock) -> { date: '20 Nov 2026', time: '14:00 UT', rate: '1 day/s', dir: 1 | -1 | 0, julian: bool }
```

- Reaching either end of the range pauses the clock there and emits `limit`; the time bar says why ("The 3D view
  covers 1900–2100").
- Dates are formatted with `skytime.calendarFromJd` (Julian calendar before 1582, astronomical year numbering, BCE),
  so Phase 6's range of ±15,000 years needs no new formatting. The time shown is UT, TT − ΔT, labelled "UT" (UTC did
  not exist before 1960).
- Phase 6 constructs its own clock with its own range; nothing in `skyclock.js` knows about the 3D view.

**`timebar.js`** (new, DOM, owned by the renderer slice): a row in the bottom dock, above the credits line.
- Controls: **Now**, **slower** (◀◀), **play/pause**, **faster** (▶▶), the rate ("1 day/s", "−1 yr/s"), and the date and
  time readout, which is also a button that opens a date field (`<input type="date">` plus hours).
- Keys: **P** play/pause, **,** slower, **.** faster, **N** now (all unbound today). Shift+, reverses.
- Below the controls, one line of status from the renderer (§20.4.4): what is moving and on what evidence, and any
  range warning ("Small bodies beyond ±1 yr of their SkyBoT epoch are greyed").
- At 375 px: Now, play/pause, the rate and the date (no time); slower and faster go under a "⋯" button.
- The HUD's date row (§7.5) reads the clock instead of `query.mjd`.

The clock starts **paused at the payload's epoch** (today, rounded to the hour), so the page looks as it does now until
someone presses play. Play starts at 1 day/s.

### 20.4 What moves

The store (`scene3d-objects.js`) gains a motion layer in a new pure module, **`scene3d-motion.js`**.

- At ingest each record is compiled into a mover, or none:
  - `{ model: 'ephem', np | 'moon' | 'earth', anchor }` for Sun-hosted `state` records from `ephem`;
  - `{ model: 'kepler', plan, anchor, epochJd }` for `state` records with `position.osc`;
  - `{ model: 'orbit', plan }` for `orbit` records.
- `store.setTime(mjd, { hosts })` re-evaluates movers in place (no allocation; each writes into its record's `sysAu`
  and `galPc`) and returns whether anything moved.
  - It evaluates only records whose host is in `hosts`: the Sun always (its markers show from Earth in the galaxy frame)
    and the camera's system host.
  - Other hosts are evaluated when the camera enters their frame. In the galaxy frame they are grouped on their star
    anyway (§20.8), so their offsets are not drawn.
- `store.validity(id, mjd) -> { ok, reason, lo, hi }` (§20.5).
- At the payload's epoch every mover reproduces the server's position exactly (the anchor), and
  `setTime(query.mjd)` leaves every record where `ingest` put it. That is a test.

#### 20.4.1 Planets, the Moon and the Sun

- `ephem.js` gains two exports:
  - `heliocentric(jd) -> { earth, moon, planets: { mercury: [x, y, z], … } }` (AU, ICRS axes). The planets come from
    `plan94`, and Earth = `plan94(EMB) − moonGeocentric / (1 + EMRAT)` with DE440's `EMRAT`. The Moon is Earth plus
    `moonGeocentric`, so the Moon relative to Earth is exactly the moon98 vector.
  - `planetElements(jd, np)`: plan94's mean elements, for the orbit lines.
- **Anchor.** At ingest, `anchor = xyz_server(t₀) − xyz_client(t₀)` per body, with t₀ the payload's epoch. The drawn
  position is `xyz_client(t) + anchor`.
  - For the planets the anchor is the rounding of the server's coordinates (both sides run plan94; a test bounds it at
    1e-8 AU).
  - For Earth and the Moon it is the epv00 difference, at most 6,496 km (§20.2). Without it, starting the clock would
    move Earth by up to one Earth radius, which shows from the default Solar-system camera.
- The Sun stays at the origin of its system frame. Its galaxy-frame marker is at −Earth, as now.
- **Orbit lines.** Today they are circles of radius |r| (§16.8), which a moving planet would leave (Mercury's e is
  about 0.2). They become plan94's ellipses at the clock's date, rebuilt when the date has moved more than 30 days
  since the last rebuild. They are measured placements and stay in the Evidence view, as the circles do now.
- Tier and evidence are unchanged (`measured`, ephemeris). The card's position `src` reads "ERFA plan94/moon98 in the
  browser (ephem.js), anchored to the server ephemeris at \<payload date\>" whenever the clock is not at the payload's
  epoch.

#### 20.4.2 Asteroids, comets and dwarf planets

- **Backend:**
  - `parse_skybot` keeps `position (au)`, `velocity (au/d)` and `ref_epoch`; the cache key moves to `skybot-4`.
  - `skybot_record` writes them as `position.osc` (§20.11) with tier `catalogue` (SkyBoT's computed state, like its
    positions).
  - The record's own `xyz_au` and `geo` are unchanged, so the server's placement at the query epoch is what it was.
- **Client propagation** (`scene3d-motion.js`):
  - two-body motion about the Sun with μ = k², the Gaussian constant `ephem.js` already uses (`GK`; the body's mass is
    ignored);
  - the universal-variable Kepler equation with Stumpff functions, solved by Newton's method and warm-started from the
    previous frame's value, so elliptic, parabolic and hyperbolic orbits (interstellar `I/` objects, many `C/` comets)
    share one code path;
  - the anchor is the server's `xyz_au` minus the propagated position at the payload's epoch. It absorbs the light
    time in SkyBoT's astrometric direction and the up to 10 days between `ref_epoch` and the query.
- **Osculating elements** (a, e, i, Ω, ω, q, the period when e < 1) are derived once at ingest. They are shown on the
  card as "Osculating elements from SkyBoT's state at JD 2461360.0 (catalogue)" and drawn for a selected body (Q6).
- The `state` model's `mjd` keeps meaning the epoch of `xyz_au`; the drawn date is the clock's.

#### 20.4.3 Exoplanets and binary black holes

- `scene3d-orbits.js` gains `compileOrbit(rec) -> plan | null` and `evalOrbit(plan, mjd, out) -> out`.
  - `compileOrbit` does everything `orbitPlacement` does except the Kepler solve: the hashed node, inclination, ω and
    phase; the sky basis; and the two 3-vectors that map (r cos u, r sin u) to ICRS.
  - `evalOrbit` solves Kepler (warm-started) and writes `xyzAu` into `out`.
  - `orbitPlacement(rec, mjd)` keeps its API and results and is rewritten over the two, which a test checks to 1e-12 AU.
- **The phase source drives what the card says** (the §16.6 rules, unchanged):

  | Phase source | Animation | Card text (example) |
  |---|---|---|
  | `t_conj_mjd` (transit or conjunction time) | measured period from the measured epoch | "Phase from the 2017 transit time, ±3.5° at this date" |
  | `t_peri_mjd` (periastron time) | the same | "Phase from the periastron time (2015), ±1.9° at this date" (Gaia BH1) |
  | neither (**T_p missing**) | the measured period from an **assumed** starting phase (the hash at J2000) | "No published phase epoch: the motion runs at the measured 5.6-day period from an assumed starting point; where it is on its orbit is illustrative" (Cyg X-1) |
  | period without an interval | as its source; σ is unknown | "…; the phase uncertainty at this date is not known (no period error published)" |

- **Light time.** Archive epochs are times seen from the Solar System. The phase drawn at date t is therefore the phase
  observed from here at t (the system's own state about d/c earlier). A transit drawn at t is a transit seen at t. The
  card says so once, in its notes.
- A hosted black hole moves relative to its companion, which stays at the origin of the system frame (the relative
  orbit of §17.8). The card says "relative orbit; the star is held still".

#### 20.4.4 Keeping illustrative motion visibly illustrative

In the normal view (the Evidence view hides illustrative placements anyway, §3):
- **Orbit lines by evidence.** Solid for measured (planets, Gaia BH1 and BH2), dashed for derived (Gaia BH3), dotted
  for illustrative (exoplanets with an unknown node, the X-ray binaries). A line beyond its source's valid range is
  drawn greyed.
  - **Change to §16.8:** a non-Sun host's measured and derived orbits stay in the Evidence view, solid and dashed; only
    illustrative ones are hidden there. Today all of them are hidden.
  - The line styles reuse the dashed pattern of the Evidence ring (§16.10), keyed by line distance in the line shader.
- **Labels.** The label of a moving record whose drawn placement is illustrative ends in ◌, the illustrative tier
  glyph (TRAPPIST-1 e ◌).
- **The time bar's status line** names what is moving: "Moving: 8 planets and the Moon (ephemeris) · 214 small bodies
  (SkyBoT orbits, ±1 yr) · 7 exoplanets ◌ (orbit orientation unknown)". This is built by a pure
  `motionSummary(visible, validity)` helper.

### 20.5 Accuracy and valid ranges

| Source | Valid range in the 3D view | Accuracy inside it | Beyond it |
|---|---|---|---|
| Planets (plan94) | the whole clock range (1900–2100 lies inside plan94's 1000–3000) | plan94's quoted maximum errors over 1800–2050 (§20.2), for example Jupiter 71″ and 76,000 km, Saturn 81″ and 267,000 km | — |
| Earth | the same | plan94's EMB errors plus up to 13,000 km from the anchored epv00 difference (2 × 6,496 km) | — |
| Moon (moon98) | the same | moon98's worst case over 1950–2100: 18.3″, 31.7 km (relative to Earth) | — |
| Asteroids, comets, dwarf planets (SkyBoT state + two-body) | **±1 year of the record's `osc` epoch**, and inside SkyBoT's served range for re-queries (1890-02 to 2060-03) | measured drift below, ≤ 0.04° within ±1 yr for every body tested | greyed; hidden in the Evidence view; card warning; a re-query on settle (§20.6) |
| Exoplanets, black holes with a phase epoch | while the phase σ at the date (§16.6: 360° · \|t − T₀\| · σ_P / P²) is ≤ 90° | the card's ± phase | the phase is "effectively unknown at this date": the placement counts as illustrative (it already is for every exoplanet; for a measured or derived orbit it is demoted) |
| Orbits with an assumed phase | none claimed (always illustrative) | — | — |

**Two-body drift of SkyBoT states, measured 2026-11-20.**
- Method: the state at t₀ = JD 2461360 (SkyBoT's epoch for today) is propagated two-body and compared with SkyBoT's
  own state at t₀ + Δt, which comes from SkyBoT's integrated orbit.
- What it measures: drift relative to SkyBoT, not against truth.
- Units: |Δr| / geocentric distance, in degrees, an upper bound on the direction error seen from Earth.
- The ±1 yr columns are −370 and +360 days, because of the 10-day grid.

| Body (class) | −10 yr | −1,000 d | −1 yr | +1 yr | +1,000 d | +10 yr |
|---|---|---|---|---|---|---|
| Ceres (main belt) | 1.07 | 0.106 | 0.018 | 0.024 | 0.27 | 0.77 |
| Eros (NEA, Amor) | 0.37 | 0.036 | 0.040 | 0.027 | 0.0046 | 0.013 |
| Apophis (NEA, Aten) | 0.64 | 0.048 | 0.0094 | 0.0086 | **52** | **33** |
| Hektor (Jupiter Trojan) | 1.12 | 0.068 | 0.0055 | 0.0051 | 0.050 | 0.26 |
| Chiron (Centaur) | 0.14 | 0.015 | 0.0021 | 0.0021 | 0.013 | 0.071 |
| Pluto (KBO, 3:2) | 0.053 | 0.0074 | 0.0010 | 0.0010 | 0.0069 | 0.036 |
| 2P/Encke (Jupiter family) | 2.51 | 0.063 | 0.0046 | 0.0018 | 0.056 | n/a |
| 29P/Schwassmann–Wachmann 1 | 1.12 | 0.062 | 0.0064 | 0.0067 | 0.074 | n/a |
| 1P/Halley | 0.054 | 0.0082 | 0.0011 | 0.0011 | 0.0073 | n/a |

- Apophis passes Earth in April 2029. Two-body motion cannot follow that, which is the 52°.
- "n/a": SkyBoT serves no epoch 10 years ahead of today for these comets.
- The 1P run hit two solver failures in the measuring script (e = 0.968 with a starting guess of π), which are left out.
  The client uses universal variables, which a test drives at e = 0.968 and e = 1.2.
- **The window.** At ±1 yr every body is within 0.04°, about one pixel at the default field. At ±1,000 days Ceres is
  0.27° off, and a close approach can break it completely. One window for every class keeps the rule explainable;
  per-class windows would let TNOs run ±10 yr. That is Q3.

**Greyed, concretely.** Markers and points at 35 % alpha, desaturated; orbit lines greyed; the label without ◌ but
with "(extrapolated)"; the card's first row "Drawn \<Δt\> beyond its valid range (\<reason\>)". The Evidence view hides
the record, because its placement is then an extrapolation beyond what the source supports, which is illustrative by
§3. Greyed records still count in the HUD and on host cards, because they exist.

### 20.6 Re-querying `/api/objects`

| What | Needs the server at a new date? |
|---|---|
| Planets, the Moon, the Sun | No: computed in the browser. |
| Static datasets (exoplanets, clusters, nebulae, black holes, galaxies) | No: they do not depend on `mjd`. |
| Asteroids, comets, dwarf planets | **Yes**, for two reasons: SkyBoT's set is the bodies **in the cone at the query epoch** (main-belt asteroids cross a 3° cone in days to weeks, so the population changes), and the states drift (§20.5). |

**Rule.**
- When the clock **settles** (paused, or a tween ended, with the date unchanged for 1.5 s) at a date more than one day
  from the payload's `query.mjd`, the page fetches `/api/objects` with `mjd` set to the settled date rounded to the
  hour (the server's cache rounding, §4.3).
- It does not re-query while playing, beyond SkyBoT's served range (§20.2, a constant in `skyclock.js` with its check
  date), or when the last re-query for the same rounded hour failed.
- While a re-query is in flight the time bar says "Fetching the small bodies for \<date\>…". The store keeps drawing
  the propagated set.
- On arrival, `ingest` replaces the store (ids are stable, so a selection survives, §7.2). New anchors are taken at the
  new epoch. Bodies that left the cone disappear, which is right: the patch is the cone at that date.
- Cost: a warm SkyBoT cache answers in well under a second; a cold SkyBoT cone can take up to the 25 s source deadline (§4.2), and keeps filling the cache after it. Static tiles are
  cached in memory on the server.
- A full payload is fetched, not `kinds=asteroid,comet,dwarf_planet`, because the store replaces its contents on every
  payload (§18.18 item 4) and a merge path is more than this needs.

While playing far from the payload's epoch, the time bar's status line says "Small bodies: the 214 in the cone on 20
Nov 2026, moved along their orbits; pause to fetch the ones there on \<date\>".

### 20.7 Stars and proper motion

**Recommendation: stars stay fixed in Phase 5.**
- The Gaia stars are at epoch 2016.0. Over 1900–2100 the largest displacement in Gaia DR3 is Barnard's star at
  10,393 mas/yr: 116 years × 10.39″ = **20.1′** at 1900, and 14.5′ at 2100.
- Its distance changes by 110.5 km/s × 116 yr ≈ 0.013 pc, under 1 % of 1.83 pc.
- Stars with proper motions under 100 mas/yr, the great majority, move less than 12″.
- Applying motion would mean:
  - adding `pmra`, `pmdec` and `radial_velocity` to the Gaia star payload, with the cache key bumped and every cold
    cone re-queried (the Galactic Centre took 176 s cold, §19.15);
  - a velocity attribute in the star shader;
  - the same for the XHIP context stars and the curated star records.
- That is Phase 6's work in any case, because "Turn back the sky" needs space motion over millennia (it does it today
  with `skytime.js` on its own catalogue).
- Phase 5 says it instead. The time bar's status line adds "Stars at their 2016 positions" when |t − 2016| > 10 yr,
  and the star card adds the epoch.
- Q1 asks whether to bring proper motion forward.

### 20.8 The general evidence rule for hosted kinds (§17.15, approval condition 2)

**Rule.** *A system drawn as one group marker takes its host's evidence. A resolved system draws each of its records
with its own evidence.* The host's evidence is:
- its star record's `evidence` when there is one (NEA hosts, the curated companions);
- `measured` for a payload Gaia star (Bailer-Jones geometric distance, tier `measured`, `system3d.py`) or an XHIP
  context star (Hipparcos parallax);
- `measured` for the Sun.

The rule applies to every hosted kind (exoplanets, black holes, the Sun's planets and small bodies), with no special
case.

**Mechanics** (`groupState`, `visibleObjects`):
1. A host's group is built from **every** record of that host whose layer is on, whatever its evidence or validity
   (existence is measured, §3). Today it is built from the visible entries only.
2. The spread that decides grouping is each record's **orbit size**: `a (1 + e)` for `orbit` records and the drawn
   |r| for `state` records. Today it is the drawn position.
   - So a system groups and ungroups at the same camera distance whatever the date, the phase or the view.
   - An eccentric wide orbit would otherwise group and ungroup as its planet moved.
3. A grouped system draws one marker at the host. In the Evidence view it is hidden only when the host's evidence is
   illustrative. In both views it is hollow when the host's evidence is derived (today every group marker is solid).
4. A resolved system draws its records individually, each with its own evidence. In the Evidence view, illustrative
   ones are hidden and derived ones hollow, as today.
5. Picking a non-Sun group selects the host star, whose card lists every child (unchanged, §16.8).

**Every visible change:**
- **Galaxy frame, Evidence view:** hosts whose records are all illustrative now show their group marker and label.
  - Examples: "TRAPPIST-1 · 7 exoplanets", "HD 226868 · 1 black hole" (Cyg X-1), "V616 Mon · 1 black hole".
  - That is every NEA host whose own evidence is measured: 4,504 of 4,852 star records in the snapshot.
  - Today these markers vanish in the Evidence view.
- **Group markers become hollow for derived hosts:** 275 NEA star records. They are solid today, whatever the host.
- **Group markers of illustrative hosts are hidden in the Evidence view:** 73 NEA star records, all of them hosts whose
  distance is assumed (`method: assumed`). Today they are hidden because their planets are.
- **Wide orbits group by orbit size.** At 1280 × 800 (`pxPerRad` ≈ 693), 8 px at the frame-switch distance (0.02 pc)
  is about 48 AU, so 66 exoplanets with a ≥ 48 AU can today ungroup in the galaxy frame depending on where they are on
  their orbits. Each now groups and ungroups at a fixed camera distance from its star, whatever its phase.
- **HUD counts in the galaxy frame** include grouped hosted records in the Evidence view ("7 exoplanets, on their
  stars").
- **Unchanged:**
  - inside a system frame, illustrative placements are hidden in the Evidence view and listed on the host card;
  - `hostCountText` still reads "(positions illustrative)";
  - the Sun's group is unchanged in either view (the Sun is measured);
  - in the Stars scene at the start camera the solar system is resolved, so each planet and small body keeps its own
    evidence, and greyed extrapolated small bodies are hidden in the Evidence view.

### 20.9 The cluster member-star highlight (§16.12)

**Design (a)**, now possible because HR24 publishes a members table (§20.2):

- **Build** (`build_objects_hr23.py`, `script_version` 2):
  - It fetches `J/A+A/686/A42/members` for every cluster with `dist50 ≤ 500 pc` (695 clusters; ID-list constraints in
    batches) through the existing mirrors.
  - It commits the snapshot `members-hr24-<date>.csv.gz` (`ID`, `GaiaDR3`, `Prob`, `inrt`; rows sorted) with
    `SOURCE.json` entries.
  - It writes one file per cluster, `frontend/data/objects/hr23-clusters/members/<ID>.json`:
    `{ "format": "space-maps.cluster-members/1", "cluster": "hr23:Melotte_22", "src": "Hunt & Reffert 2024, table 2 (J/A+A/686/A42/members)", "members": [["45000919277665536", 192, 0], …] }`.
    Ids are strings (they exceed 2⁵³), probabilities are integers in thousandths, sorted by id.
  - The manifest gains `members: { max_dist_pc: 500, count, files: { "<ID>": { n, sha256 } } }`.
  - The cluster records gain `assets.members = "members/<ID>.json"` (§20.11).
  - `--check` covers the member files byte for byte. The build report gives the clusters, members, bytes, and how many
    members have Prob ≥ 0.5.
  - Expected size: about 2.5–3 MB on disk for ~90k members (~28 B per member), about 1 MB gzipped (an estimate; the
    report gives the real number).
- **Client:**
  - Selecting a cluster with `assets.members` fetches the file once (cached per id) from
    `/data/objects/<dataset>/<path>`.
  - The renderer intersects the members with its loaded star keys (`gdr3:<id>` through the existing `_starIdx` map)
    and draws a ring on each member star: solid for Prob ≥ 0.5, faint for the rest.
  - The rings are drawn in the galaxy frame and in a member's system frame, while the cluster stays selected.
  - The rings are catalogue data (membership from Gaia astrometry), so they stay in the Evidence view.
- **Card rows:**
  - "Members (HR24): 1,721 · 1,014 with probability ≥ 0.5";
  - "In this view: N highlighted";
  - the note "Members outside the star layer (beyond the cone, or fainter than its limit) are not drawn".
  - Clusters beyond 500 pc instead say "Member list shipped for clusters within 500 pc".
- **Licence:** the same as the clusters table (VizieR terms; HR24 values derived from Gaia DR3, so "Credit:
  ESA/Gaia/DPAC" and CC BY-NC 3.0 IGO, already on the dataset's credit line). Both `LICENSE.md` files name the
  members folder.

### 20.10 Renderer and pages

- **Frame loop** (`scene3d.js`):
  1. `clock.tick(dt)`;
  2. if the date changed, `store.setTime(mjd, { hosts: [ss:sun, camera host] })`;
  3. if anything moved, refill the point buffer in place (`bufferSubData` on a reused `Float32Array`) and mark
     markers, labels and the pick cache dirty;
  4. orbit lines rebuild only on the 30-day rule (planets) or a selection change (a small body's orbit).
- **Time scale.** One clock drives both scenes, and switching scenes keeps the date.
- **Small body orbit (Q6).** While a small body is selected, its osculating ellipse (or the hyperbola within 50 AU) is
  drawn dotted from `osc`, greyed beyond its valid range.
- **Frame-time budget.** Animation may add at most 2 ms of CPU a frame at the worst patch (the inner solar system with
  the full SkyBoT cone, 3 × 2,000 bodies). It is measured with `performance.now()` around `setTime` and the buffer
  refill (`scene.perf`), as well as by rAF frame times, because Phase 4's 60 Hz display hid any cost below one vsync
  (§19.15).
- **Card rows**, per kind as §20.4–§20.5 give them: the drawn date, the source, the validity and the phase text.

### 20.11 Schema and validator changes (`objects.py`; schema stays `space-maps.objects/1`)

1. `state` positions may carry **`osc`**:
   `{ "epoch_jd": 2461360.0, "xyz_au": [x, y, z], "vxyz_au_d": [vx, vy, vz], "frame": "icrf-heliocentric", "src": "IMCCE SkyBoT state vector at its reference epoch", "tier": "catalogue" }`.
   - The validator requires finite numbers, a speed below 0.2 AU/d, `epoch_jd` within 60 days of the position's `mjd`,
     a known `frame`, and a tier no stronger than the position's.
   - It is allowed only with `method: "orbit-propagation"`.
2. Records may carry **`assets`**, a map from a known key (`members`) to a path relative to the record's dataset
   folder.
   - Paths match `^[A-Za-z0-9_+\-]+(/[A-Za-z0-9_+.\-]+)*$`, with no `..` and no leading `/`.
   - Static sources only.
3. Validity is a client rule (§20.5) and is not stored. A record's `evidence` keeps describing its placement at its
   own epoch.

### 20.12 Evidence and tiers of every new field

| Field or value | Tier | Evidence of the drawn placement |
|---|---|---|
| `position.osc` (SkyBoT state) | `catalogue` | the record's (`measured`) within ±1 yr of `epoch_jd`; illustrative beyond (§20.5) |
| osculating elements on a small-body card | `catalogue` (derived from `osc` with μ = k²) | — |
| planets and the Moon at the clock's date (plan94, moon98, anchored) | `measured` (ephemeris, §3) | `measured` over the whole clock range |
| exoplanet and black-hole placement at the clock's date | unchanged (§16.6, §17.8) | unchanged, demoted to illustrative where the phase σ exceeds 90° |
| the assumed starting phase (T_p missing) | `illustrative` | `illustrative` |
| a grouped system's marker | — | the host's evidence (§20.8) |
| cluster membership (`members` files) | `catalogue` | rings stay in the Evidence view |
| greyed (extrapolated) look, the ◌ on labels, orbit line styles | display only | — |

### 20.13 Test plan

**Backend** (`uv run pytest`, offline):
- `test_movers.py`: `parse_skybot` keeps `position (au)`, `velocity (au/d)` and `ref_epoch` (fixture from the live
  JSON of 2026-11-20); missing vectors give `None`, not a failure; the cache key is `skybot-4`.
- `test_objects_live.py`: `skybot_record` writes `osc` with the right frame, epoch and tier; a record without vectors
  has no `osc`; `xyz_au` and `geo` are unchanged.
- `test_objects_schema.py`: `osc` accepted on a SkyBoT state, and rejected with a non-finite number, a speed of 1 AU/d,
  an epoch 100 days from `mjd`, an unknown frame, a tier stronger than the position's, or `method: "ephemeris"`.
  `assets` accepted, and rejected with `..`, a leading `/` or an unknown key.
- `test_build_hr23.py`: member files from a synthetic members snapshot (sorting, thousandths, the 500 pc cut, `assets`
  on exactly the clusters within 500 pc, the manifest's `members` map); the snapshot's counts; byte-identical rebuild
  and `--check` over tiles and member files; the licence text names the members folder.
- `test_objects_api.py`: a SkyBoT-mocked cone returns `osc`; the Pleiades cone's cluster has `assets.members`;
  `--check` on all six datasets.

**Frontend** (`node --test frontend/tests/*.test.mjs`):
- `skyclock.test.mjs` (new):
  - `tick` at each rate, both directions;
  - clamping and `limit` at both ends;
  - `faster`/`slower`/`reverse` through `RATES`;
  - `jumpToNow` with a fixed `nowMs` (TT = UT + ΔT);
  - `tweenTo` with easing, ending paused;
  - `settled` after 1.5 s quiet and not while playing;
  - `clockText` for 1900, 2100 and a BCE date in the Julian calendar (Phase 6's range).
- `ephem.test.mjs`:
  - `heliocentric(jd)` against pyerfa fixtures at five dates in 1900–2100: planets equal plan94 to 1e-12 AU; Earth
    within 6,500 km of epv00 (bound 7,000 km); the Moon minus Earth equals moon98 to the existing tolerance;
  - `planetElements` reproduces `plan94`'s position from its own elements.
- `scene3d-motion.test.mjs` (new):
  - universal-variable propagation matches the closed-form ellipse at e = 0.08 and 0.968 (1P) to 1e-10 AU over ±1 yr,
    and a hyperbola at e = 1.2 against a closed-form hyperbolic solution;
  - Ceres from the 2026-11-20 fixture state reproduces SkyBoT's +360 d state within the measured 0.0014 AU;
  - the anchor makes `setTime(query.mjd)` return the server's `xyz_au` exactly;
  - validity: `ok` inside ±1 yr, `reason: 'osc-epoch'` beyond;
  - no allocation in `setTime` (the record arrays are the same objects before and after).
- `scene3d-orbits.test.mjs`: `orbitPlacement` equals the compiled path to 1e-12 AU at many dates for TRAPPIST-1 b,
  Gaia BH1 and Cyg X-1; the hash test vectors are unchanged; the phase-σ demotion for a measured orbit beyond 90°.
- `scene3d-objects.test.mjs`:
  - `groupState`: groups from every layer-on record in the Evidence view; spread from `a(1+e)`; group evidence from
    the host (measured, derived → hollow, illustrative → hidden); "TRAPPIST-1 · 7 exoplanets" in the Evidence view;
    the Sun's group unchanged;
  - a resolved system's illustrative records hidden in the Evidence view;
  - `motionSummary` text;
  - greyed records: hidden in the Evidence view, counted in the HUD and on host cards.
- `scene3d-registry.test.mjs`:
  - card rows: the drawn date, the ephemeris `src` when the clock is off the payload epoch, the small-body osculating
    elements and the out-of-range warning, each phase-source text of §20.4.3 (including "No published phase epoch");
  - cluster member rows, in range and beyond 500 pc.

### 20.14 Work split

`scene3d.js` has one owner: slice R.

| Slice | Model | Files (exclusive) | Depends on |
|---|---|---|---|
| S. SkyBoT state vectors | Sonnet | `movers.py` (parse, cache key), `objects_live.py`, `objects.py` (the `osc` and `assets` rules), `frontend/dev/mock_server.py` (`osc` in mocked small bodies), `test_movers.py`, `test_objects_live.py`, `test_objects_schema.py`, their fixtures | this section |
| M. Cluster members | Sonnet, after S's `objects.py` commit | `build_objects_hr23.py`, `backend/data/sources/hr23-clusters/**`, `frontend/data/objects/hr23-clusters/**` (both `LICENSE.md`), `test_build_hr23.py`, cluster fixtures | S (`assets`) |
| T1. Clock, ephemeris, motion, orbits | Sonnet, in parallel with S and M | `skyclock.js` (new), `scene3d-motion.js` (new), `ephem.js`, `scene3d-orbits.js`, `skyclock.test.mjs`, `scene3d-motion.test.mjs`, `ephem.test.mjs`, `scene3d-orbits.test.mjs`, pyerfa and SkyBoT fixtures under `frontend/tests/fixtures/` | this section |
| T2. Store and registry | Sonnet, after T1 | `scene3d-objects.js`, `scene3d-registry.js`, `scene3d-format.js` (date and Δt text), their tests | T1 |
| R. Renderer, time bar and pages | Sonnet, after T2 (and S, M for the checks) | `scene3d.js`, `scene3d-shaders.js`, `scene3d-main.js`, `scene3d-card.js`, `timebar.js` (new), `scene3d.html`, `scene3d.css`, `api.js` (the re-query) | T2, S, M |
| D. Docs, integration, review | me | this doc, `docs/technical-reference.md`, `test_objects_api.py`, `README.md` if keys are listed there | all |

Haiku runs both suites, and `--check` on all six datasets, after each slice.

Commits: (1) this design; (2) SkyBoT state vectors and the schema; (3) cluster members; (4) clock, ephemeris, motion
and orbits; (5) store and registry; (6) renderer, time bar and pages; (7) docs.

### 20.15 Browser checks

On a fresh backend (or `--reload`), in a headed Chromium in a **foreground tab with real-time rAF**, at 1280 × 800
unless stated. Each check records frame times before (`main` before Phase 5) and after, and `scene.perf` for the
motion cost.
- **TRAPPIST-1** (346.626, −5.043):
  - in its system frame at 1 h/s, the seven planets move at their periods on dotted orbits, with ◌ labels;
  - the card gives the transit-time phase and its ± at the date;
  - Evidence view: the planets and orbits are hidden in the system frame, the host card lists seven;
  - back in the galaxy frame, "TRAPPIST-1 · 7 exoplanets" shows in the Evidence view, solid;
  - set 1900: the card's ± grows to the §20.4.3 values (b: about 40°).
- **The inner solar system over a year:**
  - the Solar system scene at 1 mo/s from today for 12 months;
  - Mercury to Mars move on plan94 ellipses, and the Moon circles Earth at 1 d/s;
  - starting the clock makes nothing jump (the anchor);
  - "Now" returns to today;
  - reverse runs back.
- **An asteroid or comet far from its epoch:**
  - select Ceres (or the brightest small body of an ecliptic patch);
  - play 2 years ahead: after one year it greys, its card warns, the Evidence view hides it and its orbit line greys;
  - pause: within about 1.5 s a re-query fetches the bodies for that date, the selection survives, and the body is no
    longer greyed;
  - try 2065 (beyond SkyBoT): no re-query, and the time bar says why.
- **Gaia BH1 next to Cyg X-1:**
  - Gaia BH1 (262.171, −0.581) moves on a solid orbit at its 185.6-day period, its card citing the periastron time;
    the orbit stays in the Evidence view;
  - Cyg X-1 (299.590, 35.202) moves on a dotted orbit, its card saying no phase epoch is published, and is hidden in
    the Evidence view, where "HD 226868 · 1 black hole" shows from the galaxy frame.
- **The Pleiades** (56.75, 24.12):
  - select the cluster: rings on its member stars, solid ones for Prob ≥ 0.5;
  - the card's counts (1,721 members, N highlighted);
  - the rings stay in the Evidence view and clear when the selection is cleared.
- **Frame time with animation on:** TRAPPIST-1's system at 1 h/s, the inner solar system at 1 mo/s with the full
  SkyBoT cone, and a galaxy-frame view with the clock running. rAF mean and p95, and `scene.perf` ≤ 2 ms.
- **Regression:**
  - TRAPPIST-1, the Pleiades, Orion (83.82, −5.39), the Galactic Centre (266.417, −29.008), M31 (10.6847, 41.2690),
    M87 (187.7059, 12.3911) with the flight into `cosmos`, and the LMC (80.894, −69.756) across 60/40 kpc;
  - the Evidence view at each;
  - the credits line and the time bar at 375, 768 and 1280 px (no overlap, no horizontal overflow).

### 20.16 Open questions

1. **The clock's range and the stars.**
   - *Recommendation:* 1900–2100 (the server's `mjd` range), with stars fixed at their catalogue epoch. Barnard's star
     is 20′ off at 1900; stars under 100 mas/yr are under 12″ off.
   - Proper motion waits for Phase 6, which needs space motion anyway.
   - Alternative: add pm and RV to the Gaia payload and move the stars in the shader now (a cache bump, cold cones
     re-queried, a widening of this phase).
2. **Beyond a source's valid range.**
   - *Recommendation:* greyed in the normal view and hidden in the Evidence view (the placement is then an
     extrapolation, illustrative by §3), counted as existing.
   - Alternative: greyed with a warning in both views.
3. **The small-body window and the re-query.**
   - *Recommendation:* one window of ±1 yr of the SkyBoT epoch for every class (≤ 0.04° for all nine bodies measured),
     and a re-query when the clock settles more than a day from the payload's epoch, inside SkyBoT's 1890–2060 range.
   - Alternatives: per-class windows (TNOs and Centaurs ±10 yr, where the measured drift is ≤ 0.14°); or re-query only
     when a body leaves its window (fewer SkyBoT calls, but the cone's population goes stale within days).
4. **Member highlight scope.**
   - *Recommendation:* clusters within 500 pc (695 clusters, 89,738 members, an estimated 2.5–3 MB on disk), every
     member with its probability, drawn solid at Prob ≥ 0.5.
   - Alternatives:
     - 1 kpc (1,669 clusters, 193,208 members, about 6 MB);
     - only Prob ≥ 0.5 members (for the Pleiades, 1,014 of 1,721);
     - design (b), a backend side table for all 1.29 M (no static file, but the 2D page could not use it).
5. **How illustrative motion stays visible.**
   - *Recommendation:* orbit lines styled by evidence (solid, dashed, dotted), ◌ on the labels of illustrative moving
     bodies, and the time bar's "Moving: …" line.
   - Alternative: also draw illustrative bodies dimmer while the clock runs.
6. **A selected small body's orbit (new scope).**
   - *Recommendation:* yes: draw the osculating orbit of the selected asteroid or comet, dotted beyond its valid range.
     It is cheap (one path from `osc`), and it shows the drift the check above looks for.
   - Alternative: no small-body orbits in Phase 5.

### 20.17 Decisions at approval (2026-11-20)

The open questions of §20.16 were answered as follows; everything else in §20 was approved as written. Where an
earlier part of §20 says otherwise, this section wins.

1. **Clock range and stars: accepted.** 1900–2100; stars stay at their catalogue epoch; proper motion is Phase 6.
   - Whenever the clock is **more than one year from 2016.0**, the time bar's status line says "Stars shown at their
     Gaia DR3 epoch (2016.0); proper motion not applied." (replacing §20.7's "> 10 yr" rule and its wording).
   - Star cards state the epoch.
   - §18.16 gains an explicit Phase 6 item: proper motion and space motion of the star layer.
2. **Beyond a source's valid range: accepted.** Greyed in the normal view, hidden in the Evidence view, still counted
   as existing (HUD, host cards).
   - The card says "Position extrapolated beyond its valid range (\<reason\>), illustrative." (replacing §20.5's
     "Drawn \<Δt\> beyond its valid range"). Reasons: "more than 1 year from its SkyBoT state of \<date\>" for small
     bodies, "phase uncertainty \<σ\>° at this date" for orbits whose phase σ exceeds 90°.
   - The time bar's "Moving: …" line counts the bodies beyond their range.
   - **Greyed means only "beyond its valid range".** The greyed style is used for nothing else, in markers, points,
     labels or lines.
   - The rule is the same for every source: an orbit whose phase σ passes 90° is greyed like a small body past its
     window.
3. **Small-body window and re-query: accepted** (one ±1 yr window for every class; a re-query on settle more than a
   day from the payload's epoch, inside SkyBoT's 1890–2060 range), with these conditions:
   - **Settles** means paused (or rate 0, or a tween ended) with the date unchanged for **1.5 s**, the debounce
     `SETTLE_MS` in `skyclock.js`. Nothing re-queries while the clock plays, while the date field or a scrub is being
     edited, or while a tween runs.
   - **Re-query date:** the settled date rounded to the nearest whole day (`mjd` integral, 0 h TT), and only when that
     day differs from the payload's day. The propagated bodies cover the up to 12 h between the clock and that day.
   - **Cache** in the page: payloads are kept by (cone, day) in a small LRU (8 entries), so scrubbing back and forth
     re-ingests a cached payload without a request.
   - **Cancel** an in-flight re-query (an `AbortController`) when a newer one starts.
   - **Cap:** at most one re-query start per **5 s**; a settle inside the cap is deferred to the end of it, and only
     the latest settle survives.
   - **Outside 1890-02-12 to 2060-03-21 (SkyBoT's served range), or when SkyBoT fails** (its `sources` row is not
     `ok`, or the request fails): keep the current payload, not the new one, so no body vanishes. Bodies grey out
     beyond their window as in item 2, and the time bar says why ("SkyBoT serves 1890–2060; small bodies are the ones
     from \<date\>, moved along their orbits" or "SkyBoT did not answer; …").
   - **Population changes are announced.** When a re-queried payload adds or removes small bodies from the cone, the
     time bar says so for a few seconds ("27 small bodies entered the cone and 31 left on \<date\>"), from the id sets
     before and after.
4. **Member highlight scope: accepted.** Clusters within 500 pc, every member with its probability, drawn solid at
   Prob ≥ 0.5 and faint below it. Conditions:
   - **Lazy:** the member file is fetched only when a cluster is selected, never on page load (one file per cluster,
     cached in the page).
   - **Size:** the build report gives the real size on disk and gzipped; the build **fails above 4 MB** on disk for the
     member files, and in that case the work stops and asks.
   - **Credit:** the members are Gaia-derived (Hunt & Reffert 2024), so the card's Data row carries "Credit:
     ESA/Gaia/DPAC" and CC BY-NC 3.0 IGO, and the "Before any commercial use" list names the `hr23-clusters` members
     folder along with the dataset.
   - **Card** beyond 500 pc: "Member stars shown for clusters within 500 pc" (replacing §20.9's wording).
   - **Checks:** the Pleiades (1,721 members, 1,014 at Prob ≥ 0.5) and one cluster near 500 pc.
5. **Keeping illustrative motion visible: the recommendation, without dimming.** Orbit line styles (solid measured,
   dashed derived, dotted illustrative), ◌ on the labels of illustrative moving bodies, and the "Moving: …" line.
   - The time bar carries a small legend of the three line styles.
   - Illustrative bodies are **not** dimmed: greyed already means "beyond valid range" (item 2).
6. **A selected small body's orbit: accepted as new scope.**
   - Only the selected asteroid, comet or dwarf planet gets its osculating orbit; deselecting removes it.
   - While the clock is within the body's valid range, the line takes the record's evidence and its style (a SkyBoT
     body is `measured`, so solid). Beyond it, the line is dotted, illustrative and greyed, and so hidden in the
     Evidence view (replacing §20.10's "drawn dotted").
   - The browser checks include one comet with a high eccentricity.

### 20.18 Implementation notes (2026-11-20)

Built in the slices of §20.14 (S, T1, M, T2, R, then fixes from the browser checks); after each slice both suites and
`--check` on all six datasets were run. Final state: `uv run pytest` 1,064 passed, 20 skipped; `node --test` 385
passed; every dataset's `--check` byte-identical.

**What changed from the design**
- **Member probabilities are truncated to thousandths**, not rounded, so a stored value ≥ 500 is exactly Prob ≥ 0.5 and
  the drawn solid rings match the card's count (rounding put 56 members, 3 of them in the Pleiades, across the line).
  Each member file also carries `n` and `n_p50`. The build gained `--refresh-members`; `--refresh` refreshes the clusters
  and then the members; a refresh is refused unless every cluster's member count equals its `N`. Real sizes: 695
  files, 89,738 members (71,237 at Prob ≥ 0.5), **2,836,324 bytes on disk, 1,123,645 bytes gzipped** (each file
  `gzip -9`), the largest `members/4585.json` at 113,743 bytes; the snapshot `members-hr24-2026-11-20.csv.gz` is
  1.43 MB. CDS answered 404 for the members query; CfA and IDIA served it (13 batches, about 68 s).
- **Re-query day.** Re-queries use the settled date rounded to the nearest whole day (§20.17 item 3), not the hour.
  The status line names the payload's calendar day.
- **The Evidence-view HUD count** adds the records of grouped systems (`visibleCounts(visible, groups)`) as plain
  counts; the "…, on their stars" wording of §20.8 was not added. Groups that the rule hides (hosts with an assumed
  distance) add nothing: at the Galactic Centre the count goes from 112 exoplanets to 110 in the Evidence view.
- **The host card's Evidence note** ("Their positions on their orbits are illustrative, so the Evidence view hides
  them") was shown for every hosted child, Gaia BH1 included, since Phase 2. It now appears only for illustrative or
  greyed children ("N of them …" when mixed), and "Go there" stays enabled for the measured and derived ones.
- **The cluster card's catalogue "Members" row** is now the exact count (it showed 1,721 as "1,720" through the
  three-significant-digit rule, next to the member file's 1,721).
- **Greyed from ingest:** an orbit whose phase σ already exceeds 90° at the payload's date is greyed from the start.
- **Star epoch row** only for payload Gaia stars ("Position epoch 2016.0 (Gaia DR3)"). XHIP context stars and archive
  hosts get none, because no epoch for them is pinned in the code or data.
- **The stars note shows today too:** the clock's 2026 is already more than a year from 2016.0, so "Stars shown at their
  Gaia DR3 epoch (2016.0); proper motion not applied." is always in the time bar at present (§20.17 item 1 as written).
- **The "Moving: …" line counts visible moving records**, so the Stars scene says "7 planets and the Moon" (Earth, the
  viewpoint, is not drawn there) and the Solar system scene "8 planets".
- **Line styles** dash by the fraction along each path (56 dashes or 120 dots per orbit), a 9-float line vertex
  (`t`, `mode`), rather than by screen distance.
- **The frame loop** feeds the clock a virtual wall clock that advances at most 100 ms a frame, so a background tab
  does not jump on return. The selected small body's orbit is drawn with `oscPath` (256 segments, clipped at 50 AU).
- **Tests and fixtures:** `phase5-erfa.json` (pyerfa 2.0.1.5; Earth from plan94(EMB) and moon98 is within **6,136 km**
  of epv00 over the five dates and a 600-date scan, bound 7,000 km), `phase5-skybot-ceres.json` (Ceres's two-body
  drift against SkyBoT's +360 d state: **1.380e-3 AU**, 0.0236°), `skybot_all_2026-11-20.json` (backend). The
  migration test drops `hr23-clusters` from its format-1 baseline (its data changed in this phase) and ignores
  `members/`; a Phase 4 test that popped a field from a cached tile record now copies it.

**Browser checks (2026-11-20; this tree on :8011 and `41b78cf`, `main` before Phase 5, on :8012, sharing one cache;
a headed Chromium on the real Wayland display, foreground tab, real-time rAF; 1280 × 800 unless stated)**
- **TRAPPIST-1:** in its system at 1 h/s the seven planets move on dotted orbits with ◌ labels (b moved 0.0115 AU in
  3 s); the time bar reads "Moving: 7 exoplanets ◌ (orbit orientation unknown)". b's card: "Phase from the 2016
  transit time, ±3.8° at this date"; at 1900, ±40°. Evidence view: the planets and their orbits hidden in the system,
  the host card lists 7; from the galaxy frame "TRAPPIST-1 · 7 exoplanets" shows, solid.
- **Inner solar system** (cone 60°, +20°: 8 planets, the Moon, 2,000 asteroids and 2 comets): moving the clock 0.001 d
  off the payload's epoch moves Earth 1.74e-5 AU (its orbital speed: no jump from the anchor); at 1 mo/s, 370 days in
  12 s, the orbit lines rebuilt as plan94 ellipses, and every small body counted beyond its range after a year; at
  1 d/s the Moon turns about Earth at 0.0026 AU; reverse runs back at −1 day/s; N returns to now.
- **Small body far from its epoch:** 1167 Dubiago (V 14.9, SkyBoT state JD 2461360.0) greys 367 days later; its card
  then begins "Position: extrapolated beyond its valid range (more than 1 year from its SkyBoT state of 15 Nov 2026
  11:59 UT), illustrative", its label reads "(extrapolated)", and the Evidence view hides it. No request while playing.
  Paused on 25 Jan 2029: the first re-query hit a cold SkyBoT cone, timed out at the server's 25 s, and the page kept
  its payload and said "SkyBoT did not answer; …". Once the server's cache had filled, a settle on the same day
  re-queried 1.5 s after the pause, ingested 0.5 s later, kept the selection (48639 1995 TL8, in both payloads) and
  ungreyed it, and the time bar said "2,000 small bodies entered the cone and 2,001 left on 25 Jan 2029" for 5 s.
  Scrubbing back to today and forward again made no request (the page cache). 2064: no request, "SkyBoT serves
  1890–2060; …".
- **High-eccentricity comet:** C/2014 OE4 (e 0.9995, q 6.27 AU, i 81.3°, from SkyBoT's state) draws its osculating
  orbit while selected (the arc within 50 AU), and the orbit goes with the selection. 376P (e 0.514) is the other comet
  in the cone.
- **Gaia BH1 next to Cyg X-1:** BH1 moves (0.6 AU in 21 days) on a solid orbit that stays in the Evidence view; card
  "Phase from the periastron time (2016), ±2.1° at this date" and "Relative orbit; the star is held still."; the time
  bar "1 black hole (measured orbits)". Cyg X-1 moves on a dotted orbit; card "No published phase epoch: the motion runs
  at the measured 5.6-day period from an assumed starting point; …"; hidden in the Evidence view inside its system,
  and "HD 226868 · 1 black hole" shows, solid, from the galaxy frame.
- **The Pleiades:** no member file is fetched on page load; selecting Melotte 22 fetches `members/4423.json` once; 580
  member stars of the payload are ringed, solid at Prob ≥ 0.5; the card reads "Members (HR24): 1,721 · 1,014 with
  probability ≥ 0.5", "580 highlighted", the Gaia credit on its Data row and the note on members outside the star
  layer; the rings stay in the Evidence view and clear on deselection.
- **Near 500 pc:** Theia 38 (498.9 pc, 1,108 members) fetched its file and showed "1,108 · 790 with probability ≥ 0.5",
  but its Gaia cone failed at the archive ("Gaia TAP (ESA) tile … failed recently"), so nothing could be ringed.
  NGC 1039 (M34, 489.7 pc; a cold Gaia cone, 9,615 stars once loaded): "1,095 · 589
  with probability ≥ 0.5", 365 member stars ringed, 302 of them solid.
- **Beyond 500 pc:** Theia 78 at Orion reads "Member stars: shown for clusters within 500 pc" and fetches nothing.
- **Frame times** (rAF over 3 s; mean / p95 in ms; the display runs at 60 Hz, so any cost below a vsync is hidden, as
  in Phase 4, and `scene.perf.motionMs` gives the motion cost itself):

  | Patch | Before | After, paused | After, clock at 1 d/s | Motion (setTime + buffer refill), mean / p95 |
  |---|---|---|---|---|
  | TRAPPIST-1 | 16.67 / 16.8 | 16.67 / 16.8 | 16.67 / 16.7 | 1.04 / 1.4 |
  | TRAPPIST-1 system at 1 h/s | — | — | 16.67 / 16.7 | 1.29 / 1.5 |
  | Pleiades | 16.67 / 16.8 | 16.67 / 16.7 | 16.67 / 16.7 | 1.14 / 1.4 |
  | Orion | 16.67 / 16.8 | 16.67 / 16.8 | 16.67 / 16.7 | 0.21 / 0.3 |
  | Galactic Centre | 16.67 / 16.7 | 16.67 / 16.8 | 16.67 / 16.7 | 1.12 / 1.5 |
  | M31 | 16.67 / 16.7 | 16.67 / 16.8 | 16.67 / 16.7 | 0.20 / 0.3 |
  | M87 | 16.67 / 16.7 | 16.67 / 16.7 | 16.67 / 16.8 | 0.59 / 0.8 |
  | M87 in `cosmos`, 1 yr/s | — | — | 16.67 / 16.8 | 0.99 / 1.5 |
  | LMC | 16.67 / 16.8 | 16.67 / 16.7 | 16.67 / 16.8 | 0.13 / 0.2 |
  | Inner solar system, 2,026 movers, 1 mo/s | — | 16.67 / 16.7 | 16.67 / 16.8 | 1.37 / 1.7 (max 4.0) |

  The worst patch stays within the 2 ms budget on average; single frames reach 4 ms when many bodies cross their
  window at once (each greyed flip rebuilds the buffers).
- **Regression:** TRAPPIST-1, the Pleiades, Orion, the Galactic Centre, M31, M87 (the flight into `cosmos` ends there,
  16.7 Mpc from the Sun) and the LMC (galaxy → `cosmos` at 62 kpc, back at 38 kpc, as in Phase 4), each in the Evidence
  view as well; no page errors. The time bar and credits at 375, 768 and 1280 px: no overlap, no horizontal overflow; at
  375 px the bar is compact (Now, play, rate, date, "⋯") and the credits scroll inside their box, as before.

**Left rough**
- The first re-query to a new day often meets a cold SkyBoT cone and times out at 25 s; the page keeps its payload and
  says so, and only a later settle on that day (once the server's cache has filled) brings the new bodies. There is no
  automatic retry.
- At 1 yr/s many small bodies leave their window in the same frames; each greyed flip rebuilds the point and line
  buffers (up to 4 ms a frame). A full 3 × 2,000-body cone was not seen (only asteroids reach the cap); by the measured
  split (`setTime` 0.60 ms and refill 0.43 ms per 2,000 bodies) it would be about 2.7 ms, over budget. Culling
  off-screen Kepler movers or a narrower position buffer would fix it.
- SkyBoT's total magnitude for some comets is 0.0 (C/2014 OE4), shown as-is on the card since Phase 0. Since
  2026-11-26 a comet's 0.0 is read as "no magnitude" (`skybot_record`): the card has no magnitude row and the comet is
  drawn at the default size (§22.18).
- The time bar's status line is long; at 375 px it is capped at three lines and scrolls.
- `scene3d.js` and the time bar's DOM have no unit tests in node; their pure parts (`scene3d-requery.js`, the line
  buffers, the time bar's text) do.
- The dash counts (56 dashes, 120 dots per orbit) were chosen by eye.

## 21. Phase 6: "Turn back the sky" on the shared catalogues, and star motion (design)

Status: **designed and approved 2026-11-20** (decisions at approval in §21.18). Sections of §1–§20 that Phase 6 changes
will carry a "Phase 6 change" note pointing here. Where this section and an earlier one disagree, this one wins.

Phase 6 is the third follow-up phase of §18.16. It has two checklist items:
- migrating "Turn back the sky" (the 2D page's whole-sky rewind, `rewind.js`) onto the shared catalogues;
- proper motion and space motion of the 3D star layer (§20.7, §20.17 item 1).

"Turn back the sky" is a whole-sky view over millennia, so it **does not move to cone queries**. The migration is of
**records, modules and policy**: both views show the same object with the same id, values, evidence, provenance and
card, move stars with one module, and follow one ephemeris rule. Constellations, figures, boundaries and sky brightness
stay specific to the rewind (§21.8). New rewind features, small bodies in the rewind (§21.11), the Kepler-mover culling
of §20.18 and Phase 7 (lensing, real images) are out of scope.

Every external fact below was checked live on **2026-11-20**:
- the JPL DE441 header (`ssd.jpl.nasa.gov/ftp/eph/planets/ascii/de441/header.441`), for the span of DE441;
- the JPL Horizons API (`ssd.jpl.nasa.gov/api/horizons.api`), for the dates it serves from DE441, and for the error
  envelope of `ephem.js` (§21.7.3, 199 dates per body);
- the size of `de441.bsp` (`ssd.jpl.nasa.gov/ftp/eph/planets/bsp/`);
- the three Gaia TAP services the 3D star layer uses (GAVO, ARI, ESA), for proper-motion and radial-velocity columns,
  the value for Barnard's star, and the share of stars with a radial velocity in two regression cones;
- the built object datasets in this repository, for the records the 32 hand-listed deep-sky objects map to (§21.5.2).

### 21.1 Decisions at a glance

| Question | Decision |
|---|---|
| The rewind's clock | Its own `SkyClock` (§20.3) with a range of 15,000 BCE to 15,000 CE. `tweenTo` replaces the `jd0 → jd1` lerp of the whirl; the look, timings and reduce-motion behaviour are unchanged (§21.4). |
| Deep-sky objects | A committed **id table** maps the 32 hand-listed objects to shared records: 31 to records (one of them to two clusters), and 47 Tucanae, which no dataset holds, to a label with an OpenNGC position (§21.5.2). The records are served as one static whole-sky subset, `frontend/data/rewind-dso.json`, about 67 KB raw and 9.5 KB gzipped, built from the dataset tiles with `--check` (§21.5.3). Names shown stay the hand list's. Q3. |
| Cards in the rewind | The rewind has no cards or tooltips today. A click or tap on a deep-sky object, the Sun, the Moon or a planet opens a small card built from the registry's card model (`kindSpec(kind).card`, `dataRow`), with evidence glyphs and the Data row (§21.5.4). Q4. |
| Credit footer in the rewind | Hidden today ("it shows no Gaia values"). HR24 cluster positions are Gaia-derived, so the footer shows the Gaia credit whenever a Gaia-derived record is drawn (§21.5.5). Q4. |
| Star motion | One pure module, **`starmotion.js`**, holds the space-motion propagation that `skytime.js` has today (`makeStar`, `starAt`), unchanged, plus a 3D entry point from a position in parsecs. Tested against the current outputs (§21.6.1). |
| The 3D star layer | Gains proper motion and, where measured, radial velocity: Gaia rows carry `pmra`, `pmdec`, `rv`; the XHIP context stars use the motions `rewind-stars.json` already has. Stars are moved in the vertex shader from a per-star velocity. The star cache key moves to `scene3d-cone-3`, so every cone is cold once (§21.6.2). |
| Stars without a radial velocity | Proper motion only (the radial velocity taken as 0), as the rewind does today. The card says so; the placement stays `measured` (§21.6.3). |
| The 3D clock range | **Stays 1900–2100** (§21.6.4). Q2. |
| The ephemeris | `ephem.js` (ERFA plan94 and moon98) in both views; the server's astropy (epv00, plan94, moon98) gives the 3D view's payload epoch. One definition of Earth in both views (§21.7.2). Measured agreement in the overlap, 1900–2100: rewind against server ≤ 59.3″ (light time, which only the rewind applies), 3D client against server ≤ 15.1″ (§21.7.1). Q5. |
| The valid range of the ephemeris | **Where `ephem.js` has been measured against DE441**, in both views. Inside it the placement is `measured`, and the card states the error envelope for that date; outside it the placement is an extrapolation: greyed, "(extrapolated)", illustrative. Horizons serves DE441 for 9999 BCE–9999 CE; DE441 itself spans 13,201 BCE to 17,191 CE. Measuring the rest needs the 3.3 GB DE441 kernel once (§21.7.3). Q1. |
| Constellations, figures, boundaries, sky colour | Stay rewind-specific data, not object records (§21.8). |
| Parity | An automated harness records the rewind's output at 8 dates × 4 places (and 2 extra times at Giza), before any behaviour changes, and every later commit is compared with it. Intended differences are listed with their size and reason (§21.9). |
| Small bodies in the rewind | Not built; recommended against (§21.11). Q6. |

### 21.2 Sources, facts and dates (checked 2026-11-20)

| Fact | Checked how | Used for |
|---|---|---|
| DE441 spans **JED −3100015.5 (−13200-08-15) to 8000016.5 (17191-03-15)**, that is 13,201 BCE to 17,191 CE. | `header.441`, group 1010 and 1030. | §21.7.3 |
| Horizons serves DE441 (Sun, Moon, planet barycentres) only from **B.C. 9999-MAR-21** to **A.D. 9999-DEC-30** TDB ("No ephemeris for target … prior to B.C. 9999-MAR-21"). Planet body centres are narrower (Jupiter 599: 1600–2600), so barycentres are used. | Live API probes at JD −3100015.5, −2100000.5, 7200000.5, 7930000.5. | §21.7.3 |
| `de441.bsp` is **3,307,878,400 bytes**, last modified 2020-12-22. | HTTP HEAD. | Q1 |
| GAVO `gedr3dist.litewithdist` ("joins the DR3 lite table … with the estimated geometric and photogeometric distances") has `pmra`, `pmdec`, `radial_velocity` ("Spectroscopic radial velocity in the solar barycentric reference frame"). Barnard's star: pmra −801.55096, pmdec 10362.395 mas/yr, RV −110.46822 km/s. | TAP_SCHEMA and a query by `source_id` 4472832130942575872. | §21.6.2 |
| ESA `gaiadr3.gaia_source`: the same star with RV −110.46822. ARI `gaiaedr3.gaia_source` has only `dr2_radial_velocity`, empty for this star; ARI also serves `gaiadr3.gaia_source`, with RV −110.46822. | Live queries. | §21.6.2 (the ARI query joins `gaiadr3`) |
| Share of stars with an RV in the 3D query (parallax/error > 5, 3° cones, GAVO): **12,569 of 50,000** at Orion (83.82, −5.39), **5,660 of 31,436** at TRAPPIST-1 (346.63, −5.04). | Live cone queries. | §21.6.3 |
| Adding the three columns grows the GAVO CSV by about 20 % (TRAPPIST-1: 3.67 → 4.40 MB; Orion, 50,000 rows: 5.71 → 6.91 MB). GAVO timings were too noisy to compare (1.7–20.8 s, some attempts timed out on both column sets). | The same queries. | §21.6.2 |
| `ephem.js` against DE441 over 9999 BCE–9999 CE: the envelope of §21.7.3. | Script against Horizons (geocentric astrometric ICRF vectors with light time, `VEC_CORR='LT'`; heliocentric geometric vectors), 199 dates per body. | §21.7.3 |
| `ephem.js` against the server's ephemeris (pyerfa 2.0.1.5 `epv00`, `plan94`, `moon98`) over 1900–2100: §21.7.1. | Script, 401 dates. | §21.7.1 |
| The 32 hand-listed objects and the records near them: §21.5.2. | Script over every built tile of `galaxies`, `nebulae`, `hr23-clusters`, `bh-curated`, `smbh-curated`. | §21.5 |
| OpenNGC v20260501 (the pinned `openngc-36cb178a-NGC.csv.gz`) lists NGC0104 as `GCl` at 00:24:05.36 −72:04:53.2; HR24's pinned clusters table (7,167 rows) has no row for NGC 104. | The committed snapshots. | §21.5.2 (47 Tucanae) |

### 21.3 "Turn back the sky" today (inventory)

Read from `rewind.js`, `rewind-sky.js`, `skytime.js`, `ephem.js`, `app.js`, `index.html`, `blink.css`, the two build
scripts and the two data files at `e4b6943`.

**What it draws**, in order (`Rewind._draw`):
1. During the whirl, a dark veil over the map (alpha by spin speed), so the trails carry the motion.
2. The sky colour (`S.drawWash`): a vertical gradient from `skyLight(sunAlt, moonAlt, moonK)` (twilight stops by the
   Sun's geometric altitude, moonlight), and a warm glow at the Sun's azimuth near the horizon.
3. Star trails while spinning: every XHIP star with V < 3.6, on an offscreen canvas that fades each frame.
4. IAU boundaries (dashed; off by default) and constellation figures (stars moved by their space motion).
5. The precession circle (the pole's path, −13,000 to +13,000 in 200-year steps), millennium ticks, "pole today" and
   the pole of the shown date.
6. Deep-sky objects: 32 hand-listed markers and italic labels, shown by priority (1 always, 2 below 110° field, 3
   below 70°), coloured and shaped by a type code (`g s e i` galaxies, `oc gc` clusters, `sfr pn snr dn` nebulae,
   `gc0` the Galactic centre's cross). The Pleiades and the Hyades ride with a member star (`hip` 17702 Alcyone, 20894
   θ² Tau); the others are fixed.
7. Fast stars ("movers"): up to 140 stars that moved at least 0.25° between the map's epoch (`MAP_EPOCH` 2025.5,
   SPHEREx) and the shown date: gold where they are, a ring and a line to where the map shows them.
8. Sun, Moon and planets (Mercury to Uranus; Neptune is not drawn): planet dots sized by magnitude, the Moon's phase
   disc turned towards the Sun, the Moon's ΔT-uncertainty arc (dotted, when σ > 1°), eclipses (total, annular,
   partial).
9. Star names (by magnitude and field; Polaris, Thuban, Kochab and Barnard's star always) and constellation names (by
   rank and field), placed greedily without overlaps (`S.Labeler`).
10. The ground, the horizon line and the compass points.

**Data.**
- `rewind-stars.json` (198,272 bytes): 3,114 XHIP stars (V < 5 or pm ≥ 400 mas/yr, plus the always-labelled ones),
  epoch 1991.25, with pm, parallax (one star without), RV (221 without), V and B−V; 28 names. **The 3D view also
  reads this file** for its bright context stars (`contextStars`, positions only, at 1991.25).
- `rewind-sky.json` (97,613 bytes): 31 extra figure stars (same fields), 66 more names, 89 constellation label points
  (Serpens twice), 88 figures, 257 boundary polylines, 32 deep-sky objects.
- Neither build (`build_rewind_stars.py`, `build_rewind_sky.py`) follows the snapshot/`SOURCE.json`/`--check` pattern:
  they download XHIP and d3-celestial (pinned commit) on every run.

**Astronomy.** Precession and Earth rotation (Vondrák 2011 with frame bias; CIO locator integrated from the same pole),
ΔT and its σ, calendar (Julian before 1582-10-15) in `skytime.js`; space motion of stars in `skytime.makeStar` and
`starAt` (ERFA `starpv`/`starpm` light-time terms); Sun, Moon and planets in `ephem.solarSystem` (plan94 with one
light-time iteration, planets seen from the **Earth–Moon barycentre**, the Sun as −EMB, the Moon from moon98 carried
through the Vondrák ecliptic of date, topocentric parallax for the Moon).

**The whirl.** `start()`: `jd0` is tonight (this year, same month and day, same local solar time) or the last landed date
when chained at the same place; `jd1` the requested date. Enter 2.0 s (camera slerp to the horizon view), spin
2.2 s below 3 days, else 4–9.5 s growing with log years, with the sidereal angle turned by K = 2–5 whole turns plus
the exact change (`dTheta`), and the date lerped linearly in UT with `easeInOutCubic`; land 1.6 s (labels fade in,
trails fade out); leave 1.4 s back to north-up. **Reduce motion**: lands at once, and leaving exits at once.

**UI.**
- Panel `#panel-rewind`: place (75 places in 11 regions plus "Somewhere else…" with latitude, longitude and "Use my
  location"), year and era, month, day, local solar time; three presets ("2,000 years ago", "Great Pyramid · 2560 BCE",
  "Vega near the pole · 13,600 CE"); seven layer chips; the "How accurate is this?" notes.
- Dock bar while active: "Change date or place", "Back to tonight", "Back to the whole sky"; the header read-outs
  (facing direction, cursor altitude and azimuth, "SPHEREx all-sky map, turned to \<year\>").
- HUD: year, date and place line, the sky line (daylight, Moon, season, planets up), the legend notes, and an
  aria-live summary on landing.
- Look-around: drag, wheel (field 25–150°), arrow keys and ±.

**Persisted settings.** Only the layer map, `localStorage['blink.rewind.layers']` (defaults: boundaries off, the rest
on). The rewind writes no URL state.

**Error paths.**
- Sky map not loaded: "The sky map has not loaded yet. Try again in a moment."
- Bad place or date: the panel's messages (latitude/longitude range, year range, days in the month, the skipped days
  of October 1582, the time format). Geolocation: unavailable or refused.
- `rewind-stars.json` fails: the sky still turns; "The star list could not be loaded, so star motions, names and
  trails are not shown."
- `rewind-sky.json` fails: five fallback asterisms, **no deep-sky objects**, no constellation names or boundaries;
  "The constellations could not be loaded, so only a few star patterns are drawn."

**Credit footer.** `.root.rewinding .dock-credit { display: none }` (`blink.css`), because the rewound sky showed no
Gaia values (§19.15). The d3-celestial and XHIP credits are in the accuracy notes.

**Elsewhere** (as the task states, confirmed): the 3D view's planets come from the server's astropy `ephem` source at
the payload epoch and are moved with `ephem.js` plan94/moon98 plus a constant anchor (§20.4.1); the 3D star layer
(Gaia at 2016.0, XHIP context stars at 1991.25) is fixed.

### 21.4 The clock

- The rewind constructs `new SkyClock({ jd, minJd, maxJd, rate: 0 })` with `minJd` = 1 January 15,000 BCE (astronomical
  year −14999) and `maxJd` = 31 December 15,000 CE, in TT, the clock's time scale.
- **The tween.** `start()` converts `jd0` and `jd1` (UT, from local solar time) to TT with `skytime.deltaT`, and the
  spin phase calls `clock.tweenTo(jd1Tt, { durationMs: spinDur × 1000, ease: easeInOutCubic })`. Each frame,
  `rewind.frame(dt)` feeds `clock.tick` a virtual wall clock (the sum of its `dt`, as the 3D page does), reads
  `clock.jd`, takes the progress `e = (jd − jd0Tt) / (jd1Tt − jd0Tt)` for the sidereal turn (`s0.theta + dTheta · e`,
  unchanged), and converts `jd` back to UT for `skyState`.
- **What this changes.** Today the date is lerped in UT; now in TT. The endpoints are exact (`s0`, `s1` are computed
  as today). Mid-whirl the two differ by the curvature of ΔT across the tween, at most the ΔT of the far date
  (`skytime.deltaT(−15000)` is 905,300 s, 10.5 days; `deltaT(15000)` 6.4 days), about 0.03 yr of precession epoch.
  The harness gives the size per frame (§21.9.3); it is far below a pixel.
- The enter, land and leave phases, `spinDur`, K, the speed veil, trails and reduce-motion are unchanged. With reduce
  motion the clock is `setJd(jd1Tt)` and the rewind lands at once.
- The rewind's own `jd0`, `jd1`, `jd`, `jdShown` fields stay as read-outs; the lerp is removed in the cleanup commit
  (§21.9.5).

### 21.5 Deep-sky objects from shared records

#### 21.5.1 The id table

`backend/data/sources/rewind-dso/ids.json` (committed, hand-curated, reviewed in this design). One entry per drawn
object, in today's order and with today's display fields:

```json
{ "key": "M45", "label": "Pleiades", "type": "oc", "prio": 1, "ids": ["hr23:Melotte_22"], "anchor_hip": 17702 }
```

- `label`, `type` and `prio` are the rewind's display data (the name drawn, the marker shape and colour, the zoom
  priority), copied from today's file. They are not record values.
- `ids`: the shared record(s). The first is the primary (the marker and the card); a second is named on the card.
- `anchor_hip`: the member star whose space motion carries the marker (today's `hip`), kept for the two clusters that
  have one (§21.5.2, the drift).
- An entry with `ids: []` carries `direction: { ra, dec, src, tier }` and a `note`; it is drawn as a label with no
  record.

#### 21.5.2 The mapping

Offsets are between today's hand-listed position and the record's position (arcmin); every record below exists in the
built datasets at `e4b6943`. The positions are the **intended differences** of the parity harness (§21.9.4).

| Hand list (key: label) | Record | Dataset | Record name | Offset | Notes |
|---|---|---|---|---|---|
| lmc: Large Magellanic Cloud | `ongc:ESO056-115` | galaxies | Large Magellanic Cloud | 0.01′ | |
| smc: Small Magellanic Cloud | `ongc:NGC0292` | galaxies | Small Magellanic Cloud | 0.02′ | |
| gc: Galactic centre | `bh:Sgr A*` | bh-curated | Sagittarius A* | 0.00′ | label stays "Galactic centre" |
| M31: Andromeda Galaxy | `ongc:NGC0224` | galaxies | Andromeda Galaxy | 0.46′ | |
| M33: Triangulum Galaxy | `ongc:NGC0598` | galaxies | Triangulum Galaxy | 0.91′ | |
| M51: Whirlpool Galaxy | `ongc:NGC5194` | galaxies | Whirlpool Galaxy | 0.36′ | |
| M81: Bode's Galaxy | `ongc:NGC3031` | galaxies | Bode's Galaxy | 0.26′ | |
| M82: Cigar Galaxy | `ongc:NGC3034` | galaxies | Cigar Galaxy | 0.48′ | |
| M83: Southern Pinwheel | `ongc:NGC5236` | galaxies | Southern Pinwheel Galaxy | 0.22′ | |
| M87: Virgo A | `ongc:NGC4486` | galaxies | Messier 87 | 0.64′ | |
| M101: Pinwheel Galaxy | `ongc:NGC5457` | galaxies | Pinwheel Galaxy | 0.10′ | |
| M104: Sombrero Galaxy | `ongc:NGC4594` | galaxies | Sombrero Galaxy | 0.41′ | |
| M42: Orion Nebula | `ongc:NGC1976` | nebulae | Orion Nebula | 4.08′ | |
| carina: Carina Nebula | `ongc:NGC3372` | nebulae | Carina Nebula | 0.62′ | |
| M8: Lagoon Nebula | `ongc:NGC6523` | nebulae | Lagoon Nebula | 1.54′ | |
| M16: Eagle Nebula | `ongc:IC4703` | nebulae | Eagle Nebula | 4.23′ | the nebula, not the NGC 6611 cluster (1.44′, `derived`) |
| M17: Omega Nebula | `ongc:NGC6618` | nebulae | Omega Nebula | 0.74′ | |
| M20: Trifid Nebula | `ongc:NGC6514` | nebulae | Trifid Nebula | 3.95′ | |
| M27: Dumbbell Nebula | `ongc:NGC6853` | nebulae | Dumbbell Nebula | 0.28′ | |
| M57: Ring Nebula | `ongc:NGC6720` | nebulae | Ring Nebula | 0.35′ | |
| M1: Crab Nebula | `ongc:NGC1952` | nebulae | Crab Nebula | 0.48′ | |
| coalsack: Coalsack | `ongc:C099` | nebulae | Coalsack Nebula | **67.7′** | OpenNGC's addendum centre; a dark cloud some degrees across, whose centre catalogues place differently |
| M45: Pleiades | `hr23:Melotte_22` | hr23-clusters | Pleiades | 3.88′ | anchored to HIP 17702 |
| hyades: Hyades | `hr23:Melotte_25` | hr23-clusters | Hyades | **12.87′** | anchored to HIP 20894 |
| M44: Beehive Cluster | `hr23:NGC_2632` | hr23-clusters | Praesepe | **19.38′** | HR24's member centroid; the d3-celestial Messier point is north of it |
| M7: Ptolemy's Cluster | `hr23:NGC_6475` | hr23-clusters | Ptolemy Cluster | 0.70′ | |
| M6: Butterfly Cluster | `hr23:NGC_6405` | hr23-clusters | Butterfly Cluster | 2.26′ | |
| M11: Wild Duck Cluster | `hr23:NGC_6705` | hr23-clusters | Wild Duck Cluster | 0.74′ | |
| omegacen: Omega Centauri | `hr23:NGC_5139` | hr23-clusters | NGC 5139 | **10.49′** | HR24 type `g`; a centroid of its Gaia members in a crowded globular cluster, checked against the map's core in the browser (§21.16) |
| M13: Hercules Cluster | `hr23:NGC_6205` | hr23-clusters | NGC 6205 | 3.53′ | HR24 type `g` |
| doublecl: Double Cluster | `hr23:NGC_869`, `hr23:NGC_884` | hr23-clusters | NGC 869, NGC 884 | 0.79′ (NGC 869) | the hand point is h Persei (NGC 869); NGC 884 lies 25.1′ east and is named on the card |
| 47tuc: 47 Tucanae | none | — | — | 0.02′ | **no record**: HR24 has no row for NGC 104, and OpenNGC's globular clusters are in no dataset. Drawn as a label at OpenNGC's NGC0104 position (`src` "OpenNGC v20260501 (NGC 104)", tier `catalogue`) with a card that says so |

- **Names.** The labels stay the hand list's (Q3): "Beehive Cluster" rather than "Praesepe", "Virgo A" rather than
  "Messier 87", "Omega Centauri" rather than "NGC 5139", "Galactic centre" rather than "Sagittarius A*". The card's
  title is the label and its subtitle the record's name when they differ ("Praesepe · NGC 2632 · open cluster").
- **Colour and shape** stay keyed by the table's `type`.
- **The drift of the two anchored clusters.** HR24's pinned table has no mean proper motion or radial velocity
  (§20.9's snapshot columns), so a cluster record does not move. Today the Pleiades and the Hyades ride with one member
  star; the table keeps that: the drawn direction is the record's direction plus the anchor star's space motion since
  the record's epoch (2016.0), from `starmotion.js`. The card says "Drawn moved with its member star Alcyone (HIP
  17702, XHIP space motion)", tier `inferred` (one member's motion stands for the cluster's). The other records are
  fixed, as today. The alternative, a re-snapshot of HR24 with its mean motions, is Q3.

#### 21.5.3 The subset file

`frontend/data/rewind-dso.json`, built by a new **`backend/scripts/build_rewind_dso.py`**:

```json
{ "format": "space-maps.rewind-dso/1", "schema": "space-maps.objects/1",
  "build": { "script": "build_rewind_dso.py", "script_version": 1, "stamp": "…" },
  "inputs": { "galaxies": "<manifest sha256>", "nebulae": "…", "hr23-clusters": "…", "bh-curated": "…", "openngc": "<snapshot sha256>" },
  "credit": { "<dataset>": "<manifest credit>" },
  "entries": [ { "key": "M45", "label": "Pleiades", "type": "oc", "prio": 1, "ids": ["hr23:Melotte_22"], "anchor_hip": 17702 }, … ],
  "records": [ { …the full format-1 record, as /api/objects would return it, without in_cone… }, … ] }
```

- Records are decoded from the built tiles with `objects_static` (so `/2` compact tiles expand to exactly what the
  server sends) and written sorted by id. Every id in the table must exist, or the build fails naming it.
- **Size:** the 32 records are **63,586 bytes** of JSON and **8,467 bytes** gzipped (measured); with the table and
  header about 67 KB and 9.5 KB. The build report gives the real numbers and fails above 150 KB.
- **Reproducibility:** `--check` rebuilds in memory and compares byte for byte, naming the record that changed (as
  `build_objects_smbh.py` names a drifted host). `backend/data/sources/rewind-dso/SOURCE.json` records the input
  manifests' sha256 and the OpenNGC snapshot used for 47 Tucanae. The inputs are in the repository, so `--refresh`
  re-reads them and rewrites `SOURCE.json`; it fetches nothing. A rebuilt dataset that changes one of these records
  makes `--check` fail until the subset is rebuilt, which is the point: both views then show the same values.
- `--check` joins the dataset list the test suite and the slice checks run (§21.14).
- The licence: each record keeps its dataset's terms; `frontend/data/rewind-dso.LICENSE.md` names them per dataset,
  and the repository `LICENSE` lists the file (Gaia-derived cluster values, OpenNGC CC BY-SA 4.0, CF4/EDD terms). The
  "Before any commercial use" list gains it.

#### 21.5.4 Cards in the rewind

- **Opening.** A click or tap that does not drag (under 4 px of pointer movement) on a drawn deep-sky marker, the Sun,
  the Moon or a planet opens a card in the bottom left of the sky; a click elsewhere or Esc closes it. Drag still
  looks around. The marker under the pointer is found from the positions drawn in the last frame (the `Labeler`'s
  boxes already hold them). Keyboard: Tab is not added in Phase 6 (the sky is one `role="application"` element);
  the aria-live summary is unchanged.
- **Content (shared).** A deep-sky card is `kindSpec(rec.kind).card(rec, ctx)` from `scene3d-registry.js` (pure),
  with `ctx = { evidence: false, fmtNum, fromYou: null }`, and its `dataRow(rec)`, so the rows, values, tiers and
  credits are exactly the 3D card's. Rows that only make sense in 3D (`From you`, `Look`) are dropped by a list in the
  rewind renderer. The rewind adds its own first rows: the title (the label) and subtitle (above), "Seen from
  \<place\> at \<altitude\>° in the \<direction\>", and for the two anchored clusters the drift row (§21.5.2).
- **Evidence.** The record's evidence is shown as the 3D card shows it (the evidence word with its glyph in the
  subtitle; each row's tier glyph). The rewind has no Evidence view; nothing is hidden.
- **Bodies.** The Sun, the Moon and the planets have no records in the rewind. Their card is built by a new pure
  registry helper, `ephemerisRows({ body, jd, validity })` (§21.7.4), which the 3D planet card also uses: the
  ephemeris, the DE441 envelope for the date, the valid-range row when outside it, and the rewind's own rows (altitude
  and azimuth, magnitude, phase for the Moon, the ΔT note when σ > 1°).
- **Renderer.** A small DOM renderer in the 2D page (`rewind-card.js`, new), styled with the 2D page's card CSS. The
  row model is the shared one; only the markup is local, because the 3D page's card CSS is not loaded on the 2D page.

#### 21.5.5 The credit footer

- The footer's rule becomes: **in rewind mode the Gaia credit line ("Gaia DR3 · Credit: ESA/Gaia/DPAC · CC BY-NC 3.0
  IGO") shows while any drawn record's Data row carries the Gaia credit.** That is any HR24 cluster on screen (their
  positions are means of Gaia DR3 members) and the nebulae whose distances are Gaia-derived (M8, M27, M57, …; the
  distance only shows on the card, but the card's Data row says so).
- Computed by a pure `rewindCredits(drawn)` from the entries drawn in the last frame, recomputed when that set changes
  (at most every 250 ms). With the deep-sky layer off, or only galaxies and non-Gaia nebulae up, the footer hides as
  today.
- `.root.rewinding .dock-credit { display: none }` is replaced by a class the rewind sets.
- The accuracy notes gain one sentence: the deep-sky objects are Space Maps' catalogue records (OpenNGC, Hunt &
  Reffert 2024 from Gaia DR3, Cosmicflows-4, the curated black holes), the same as the 3D view's.

### 21.6 One star-motion module

#### 21.6.1 `starmotion.js` (new, pure)

```js
export function makeStar(ra, dec, pmra, pmdec, plx, rv, epoch)       // moved from skytime.js unchanged: { epoch, r, pos, vel } (pc, pc/yr)
export function makeStarAt(xyzPc, pmra, pmdec, rv, epoch)            // the same state from a 3D position (r = |xyz|; plx = 1000 / r): the 3D view's entry
export function starAt(st, epj)                                       // moved unchanged: { v (ICRS unit vector), dmag }, with the light-time term of eraStarpm
export function starPosAt(st, epj, out)                               // geometric position in pc at epj (pos + vel · dt): what the 3D view draws
export const hasMotion = (st) => …                                    // false for a star without pm (or without a parallax: sky motion only)
```

- `skytime.js` keeps calendar, ΔT, precession and Earth rotation. Its `makeStar` and `starAt` become re-exports of
  `starmotion.js` until the cleanup commit removes them (§21.9.5); `rewind.js` and `contextStars` import
  `starmotion.js` directly.
- **Tests against the current outputs:** `starmotion.test.mjs` compares the new functions with outputs of today's
  `skytime.makeStar`/`starAt` recorded at `e4b6943` into a fixture (all 3,145 rewind stars at the 8 parity dates,
  §21.9), to 1e-12 rad; the existing ERFA comparisons in `skytime.test.mjs` move with the functions.
- `starPosAt` against `starAt`: the direction differs only by the light-time term. For Barnard's star from 2016 to 1900 the
  distance changes by 0.0131 pc (110.47 km/s × 116 yr, §21.2), 0.043 light-years, so the term is 0.043 yr of its
  10.39″/yr motion, 0.44″; a test bounds it at 1″ over 1900–2100.

#### 21.6.2 The 3D star layer moves

**Backend** (`scene3d.py`, `config.py`):
- The three star queries gain `pmra`, `pmdec` and the radial velocity: GAVO `radial_velocity`; ESA `g.radial_velocity`;
  ARI joins `gaiadr3.gaia_source` instead of `gaiaedr3.gaia_source` (same ids, §21.2), for DR3's RV.
- `STAR_FIELDS` becomes `["id", "x", "y", "z", "abs_g", "bp_rp", "d_lo", "d_hi", "pmra", "pmdec", "rv"]` (mas/yr, km/s;
  `null` where missing). `stars.epoch` stays 2016.0.
- The cone cache key moves from `scene3d-cone-2` to **`scene3d-cone-3`**: every cone is cold once. §20.17 item 1 named
  the cost: the Galactic Centre's cold load took 176 s through ESA tiles (§19.15). Stage 2 measures cold and warm
  loads at the regression patches against Phase 5 (§21.16) and reports them; the columns add about 20 % to the bytes
  (§21.2). The old `scene3d-cone-2` entries expire by the cache TTL.
- `frontend/dev/mock_server.py` serves the three new columns.

**Client** (`scene3d.js`, `scene3d-shaders.js`, `scene3d-math.js`):
- At ingest each Gaia row becomes `makeStarAt([x, y, z], pmra, pmdec, rv, 2016.0)`; each context star
  `makeStar(ra, dec, pmra, pmdec, plx, rv, 1991.25)` from `rewind-stars.json`'s own fields, then is carried to 2016.0
  once, so every star's buffer position is at one reference epoch. (Today the context stars are drawn at their 1991.25
  positions next to Gaia's 2016.0: a 25-year mismatch the change removes.)
- The star vertex gains a velocity (3 floats; 10 floats per star instead of 7), in pc/yr for the galaxy buffer and AU/yr
  for a system frame's buffer. The vertex shader draws `pos + vel · uDtYears`, with `uDtYears = clock year − 2016.0`.
  A clock change costs one uniform; no buffer is refilled while the clock plays.
- CPU positions (picking, labels, the autopilot, `_starPc`, the host resolver of hosted records, the member rings) are
  `pos + vel · dt` computed on demand. Hosted records follow their moving host: the store's host offsets are refreshed
  when the clock has moved more than 1 sky-year since the last refresh, and when it settles.
- The Gaia/context de-duplication (2′ and 1.5 mag, §16) still runs at the catalogue positions.
- Archive and curated star records (`obj` stars: hosts with no Gaia or HIP star loaded) carry no `position.pm` in any
  dataset today (§2.2 reserves it). They stay fixed, and their card says so; a record that gains `pm` later moves.
- The time bar's status line: "Stars moved by their measured motions (radial velocities for N of M)" replaces "Stars
  shown at their Gaia DR3 epoch (2016.0); proper motion not applied." (§20.17 item 1), shown while the clock is more
  than one year from 2016.0.

#### 21.6.3 Stars without a radial velocity, and evidence

- About a fifth to a quarter of the 3D stars have a Gaia RV (§21.2); 221 of the 3,114 rewind stars have none in XHIP.
  Without one, `makeStar` takes RV = 0: the star moves across the sky by its proper motion at a constant distance.
  This is today's rewind behaviour.
- Over 1900–2100 a missing RV changes nothing visible: the direction's perspective term is second order in time, and
  the distance error it leaves is |v_r| × 116 yr, under 0.01 pc for |v_r| < 80 km/s, far inside a Bailer-Jones
  interval.
- **Evidence.** A moved star's placement stays `measured` (catalogue motions, a straight-line model, valid over the
  whole 3D range). Nothing is greyed, and the Evidence view is unchanged.
- **Card rows** (3D star card, `starMotionRow(meta, clock)` in the registry):
  - "Position epoch 2016.0 (Gaia DR3)" (§20.18), and now "1991.25 (Hipparcos, XHIP)" for context stars;
  - "Motion · proper motion and radial velocity applied (drawn at 20 Nov 2100)", tier `catalogue`; or "proper motion
    applied; no radial velocity measured (taken as 0)", tier `catalogue` with that note; or for an `obj` star "not
    applied: the record has no proper motion".

#### 21.6.4 The 3D clock range: stays 1900–2100 (Q2)

Recommended: keep the 3D view's 1900–2100, now with moving stars. Reasons:
- `/api/objects` accepts `mjd` 1900–2100 and SkyBoT serves 1890–2060, so nothing on the server reaches further.
- Clusters, nebulae and galaxies have no motion in their records (§21.5.2), so over millennia moving stars would leave
  their clusters (the member rings would detach from the cluster's marker), and cone-selected Gaia stars would leave the
  cone (a 1,000 mas/yr star crosses a 3° cone in about 11,000 years), unlike the rewind, which is whole-sky.
- Long spans are what "Turn back the sky" is for.

Widening (to ±15,000 years) would also need faster rates in the time bar, BCE date entry, HR24's mean motions (a new
snapshot) and a stated star valid range. Every other source would keep its own valid range (SkyBoT bodies beyond
their window and exoplanet phases beyond σ = 90° grey out, §20.17), and the planets would follow §21.7.

### 21.7 One ephemeris policy

#### 21.7.1 Who uses what, and where they overlap

| View | Dates | Ephemeris | Convention |
|---|---|---|---|
| 3D, at the payload's epoch | the payload's `mjd` (1900–2100) | the server's astropy 8.0.2 built-in: `erfa.epv00` (Earth, Sun), `plan94`, `moon98` (§20.2) | geometric heliocentric positions; `geo` without light time |
| 3D, any other clock date | 1900–2100 | `ephem.js` plan94/moon98, plus the constant anchor (§20.4.1) | the same (geometric) |
| "Turn back the sky" | 15,000 BCE – 15,000 CE | `ephem.js` plan94/moon98, no anchor | astrometric: geocentric directions with one light-time iteration (planets), the Moon topocentric |

Measured over 1900–2100 (401 dates, against pyerfa's `epv00 + plan94` and `moon98`, i.e. the server's ephemeris):

| Body | Rewind (`solarSystem`) against the server | 3D client (`heliocentric`, unanchored) against the server |
|---|---|---|
| Sun | 12.6″ | 7.6″ |
| Mercury | 54.5″ | 11.3″ |
| Venus | 59.3″ | 15.1″ |
| Mars | 38.5″ | 12.0″ |
| Jupiter | 11.3″ | 1.2″ |
| Saturn | 8.0″ | 0.7″ |
| Uranus | 5.3″ | 0.4″ |
| Moon | 0.0″ | 0.0″ |

- The 3D column is Earth's definition only (`plan94(EMB) − Moon / (1 + EMRAT)` against `epv00`); the anchor removes it
  at the payload's epoch (§20.4.1).
- The rewind column is dominated by light time, which the rewind applies and the server does not, and by the
  rewind's planets being seen from the EMB (§21.3).

**Tolerances for the overlap test** (`ephem.test.mjs`, pyerfa fixtures):
- 3D client against the server: ≤ **16″** unanchored, and exact at the anchor epoch (existing test);
- rewind against the server: ≤ **60″**, and ≤ **1″** after removing light time from both;
- both views at one date in the browser check (§21.16): the planet's direction in the rewind and in the 3D view's Stars
  scene agree to ≤ 60″, minus the light-time term the card names.

#### 21.7.2 One Earth (Q5)

The rewind's Sun and planets are seen from the Earth–Moon barycentre; the 3D view's from Earth. Phase 6 makes the
rewind use `bodyHeliocentric(jd, 'earth')` (EMB − Moon / (1 + EMRAT)) too, so both views mean the same point. Measured
change of the rewind's directions over 15,000 BCE – 13,000 CE (every 3.7 years): Sun ≤ 6.9″, Mercury 12.0″, Venus
25.0″, Mars 17.3″, Jupiter 1.7″, Saturn 0.9″, Uranus 0.4″; the Moon is unchanged (it is geocentric). An intended
difference of the harness (§21.9.4). The conventions stay different on purpose: the rewind shows where a body is
seen (light time), the 3D view where it is (geometric). Each card states its convention.

#### 21.7.3 The valid range, from the measured DE441 errors (Q1)

**Measured envelope** (2026-11-20; `ephem.js` at `e4b6943` against DE441 through Horizons; 5 dates in each 500-year step
from 9500 BCE to 9500 CE plus 4 near 9999 BCE and 9999 CE, 199 dates per body; the largest error in each bin; bins
are in Julian years from J2000, so their edges are within a year of the calendar years named):

Geocentric direction (degrees), what the rewind draws:

| Body | 9999–8000 BCE | 8000–6000 | 6000–4000 | 4000–2000 | 2000 BCE–1 CE | 1–1000 CE | 1000–3000 | 3000–4000 | 4000–6000 | 6000–8000 | 8000–9999 CE |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Sun | 0.070 | 0.041 | 0.019 | 0.009 | 0.006 | 0.003 | 0.003 | 0.003 | 0.004 | 0.007 | 0.019 |
| Moon | 1.953 | 1.319 | 0.751 | 0.303 | 0.087 | 0.016 | 0.007 | 0.007 | 0.027 | 0.106 | 0.327 |
| Mercury | 0.075 | 0.055 | 0.024 | 0.011 | 0.007 | 0.002 | 0.003 | 0.004 | 0.005 | 0.007 | 0.026 |
| Venus | 0.235 | 0.093 | 0.045 | 0.018 | 0.005 | 0.003 | 0.006 | 0.004 | 0.008 | 0.011 | 0.044 |
| Mars | 0.297 | 0.123 | 0.212 | 0.032 | 0.008 | 0.006 | 0.010 | 0.011 | 0.014 | 0.028 | 0.163 |
| Jupiter | 0.913 | 0.776 | 0.505 | 0.212 | 0.071 | 0.018 | 0.014 | 0.005 | 0.039 | 0.095 | 0.255 |
| Saturn | 1.235 | 0.886 | 0.789 | 0.388 | 0.108 | 0.056 | 0.018 | 0.029 | 0.052 | 0.166 | 0.243 |
| Uranus | 0.125 | 0.127 | 0.240 | 0.073 | 0.033 | 0.011 | 0.006 | 0.009 | 0.052 | 0.065 | 0.042 |

Heliocentric position (thousands of km), what the 3D view draws (Neptune and Earth included):

| Body | 9999–8000 BCE | 8000–6000 | 6000–4000 | 4000–2000 | 2000 BCE–1 CE | 1–1000 CE | 1000–3000 | 3000–4000 | 4000–6000 | 6000–8000 | 8000–9999 CE |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Earth | 187 | 108 | 51 | 22 | 11 | 3 | 3 | 4 | 7 | 16 | 48 |
| Moon | 190 | 109 | 53 | 23 | 11 | 3 | 3 | 4 | 7 | 15 | 49 |
| Mercury | 109 | 71 | 36 | 15 | 5 | 2 | 1 | 1 | 3 | 9 | 22 |
| Venus | 379 | 191 | 108 | 54 | 18 | 5 | 2 | 2 | 6 | 25 | 70 |
| Mars | 829 | 393 | 335 | 124 | 50 | 13 | 15 | 14 | 30 | 86 | 327 |
| Jupiter | 10,735 | 8,981 | 6,116 | 2,715 | 763 | 241 | 152 | 64 | 424 | 1,117 | 2,635 |
| Saturn | 31,163 | 22,445 | 19,351 | 8,951 | 2,295 | 1,179 | 416 | 705 | 1,357 | 4,312 | 5,662 |
| Uranus | 7,013 | 6,136 | 11,309 | 3,502 | 1,678 | 626 | 332 | 584 | 2,602 | 3,039 | 2,425 |
| Neptune | 8,458 | 6,744 | 4,889 | 2,005 | 1,564 | 737 | 548 | 660 | 1,427 | 3,025 | 3,089 |

- These agree with `ephem.js`'s header (Sun ≤ 0.07°, Jupiter and Saturn about 1°, the Moon about 2° at 9900 BCE), now
  as a reproducible measurement. They do not include ΔT, which the rewind already shows as the Moon's arc.
- Stage 2 repeats the measurement denser (10 dates per 100-year step) with a committed script,
  `backend/scripts/measure_ephem_de441.py`. It keeps the snapshot pattern: the Horizons responses are committed
  gzipped under `backend/data/sources/ephem-de441/` with `SOURCE.json`; `--refresh` re-queries Horizons; `--check`
  recomputes the envelope from the snapshot and the current `ephem.js` (through node) byte for byte. Its output is a
  generated module, `frontend/js/blink/ephem-envelope.js` (bins, per-body maxima, the measured span, the check date).
  A change to `ephem.js` (such as §21.7.2) fails `--check` until the envelope is re-measured.

**The rule**, the same in both views (`ephem.js` gains `ephemValidity(jd, body) -> { ok, lo, hi, errDeg, errKm, bin }`):
- **Valid range = the span where `ephem.js` has been measured against DE441.** Inside it the drawn body is `measured`
  (ephemeris), and its card states the envelope for the date: "Within 0.91° of JPL DE441 for dates in 9999–8000 BCE
  (measured 2026-11-20)".
- **Outside it** the placement is an extrapolation of the theories beyond any comparison: illustrative. As in §20.17
  item 2: drawn greyed (35 % alpha, desaturated), the label ends in "(extrapolated)", the card's first row is
  "Position extrapolated beyond its valid range (no comparison with JPL DE441 before \<date\>), illustrative.", and
  the 3D view's Evidence view hides it. The rewind has no Evidence view.
- **The span.** Horizons gives 9999 BCE – 9999 CE. DE441 itself runs from 13,201 BCE to 17,191 CE (§21.2), which would
  cover all of the rewind's future and all but its first 1,800 years. Reading DE441 there needs the 3.3 GB kernel
  (`de441.bsp`) once, with `jplephem` through `uv run --with jplephem` (a measurement-time tool, not a runtime or
  project dependency); only the envelope and a small snapshot of the sampled vectors would be committed. That is Q1.
  - With the kernel: valid 13,201 BCE – 15,000 CE; greyed only before 13,201 BCE.
  - Without it: valid 9999 BCE – 9999 CE; greyed before 9999 BCE and after 9999 CE (the Vega preset at 13,600 CE
    would grey the planets).
- **In the 3D view** the clock's 1900–2100 lies inside either span, so nothing greys; the planet card gains the
  envelope row (1000–3000 bin), and the Phase 5 text (plan94's 1800–2050 maxima) moves to the card's notes.
- **The Sun's daylight.** The sky colour and the sky line are computed from the Sun even when it is extrapolated
  (the Sun's measured envelope is 0.07° at 9999 BCE); the HUD's legend says "Beyond \<date\> the Sun, Moon and planets
  are extrapolated (greyed)" when it applies.
- **No demotion inside the range.** A Moon 2° off at 9999 BCE is still drawn as `measured` with that envelope on its
  card, as asked. The alternative (a `derived`, hollow look where the envelope passes 1°) is listed in Q1.

#### 21.7.4 Cards

- `ephemerisRows({ body, jd, validity })` (pure, registry) returns the shared rows: "Ephemeris · ERFA plan94 (or
  moon98) in the browser (ephem.js)", the envelope row, and the out-of-range row. The 3D planet card adds them after
  its Phase 5 position rows; the rewind body card (§21.5.4) starts with them.
- The convention row: "Seen with light time (where it appears)" in the rewind, "Geometric position (where it is)" in
  the 3D view.

### 21.8 Constellations, figures, boundaries and sky brightness stay rewind-specific

They are not objects: figures are drawings between stars, boundaries are lines fixed by the IAU, the label points are
placements, and the sky colour is a model of a view, not a measured thing. Making them object records would add kinds
with no 3D meaning. They stay in `rewind-sky.json`, which loses only its `dsos` array (§21.9.5). The figure stars keep
moving through `starmotion.js`.

`build_rewind_sky.py` and `build_rewind_stars.py` change (the `dsos` removal; `rewind-stars.json` unchanged), so both
adopt the build pattern now:
- the XHIP rows they read (filtered to V < 7.5, or pm ≥ 400 mas/yr, or any HIP a figure, name or anchor uses) and the four
  d3-celestial files are snapshotted under `backend/data/sources/rewind-sky/` with `SOURCE.json` (sha256, mirror,
  retrieval date);
- `--refresh` re-downloads; a default run builds from the snapshot; `--check` compares both output files byte for byte;
- the build report prints the counts of §21.3 and the sizes;
- the first commit of the pattern must reproduce today's two files exactly (apart from nothing): if a fresh XHIP
  download differs from what built them, the commit stops and reports.

### 21.9 Parity before removal

#### 21.9.1 The harness

Built **first**, against today's code, before any behaviour change (slice P, §21.15):
- `frontend/dev/rewind-parity.mjs` drives the real `Rewind` class in node with deterministic stubs:
  - a **recording 2D context** (records `fillText` with text, position, font and colour after the `Labeler`; arcs,
    ellipses and paths with their points and styles at each `fill`/`stroke`; gradient colour stops), used for the
    overlay and the trail canvas;
  - a **sphere stub** with a zenithal equidistant projection, camera and rotation (`setCamera`, `readCamera`,
    `setRotation`, `world2screen`, `screen2world`, `ok: true`); it needs only to be the same for both builds;
  - a fixed `Date` (2026-11-20 12:00 UTC), `matchMedia` for reduce motion, text widths of 0.55 × font size per character,
    and `fetch` from `frontend/data/`.
- `--record <out>` writes a baseline; `--compare <baseline>` prints differences grouped by item and exits non-zero on
  any difference that is not in the intended list.
- `frontend/tests/rewind-parity.test.mjs` runs the comparison under `node --test` against
  `frontend/tests/fixtures/rewind-parity/baseline-e4b6943.json.gz` and `intended.json`.

#### 21.9.2 Cases

- **Dates:** 15,000 BCE, 10,000 BCE, 3000 BCE, 1 CE, 1900, now (2026-11-20), 2100, 15,000 CE; 20 November (in each
  era's calendar) at 22:00 local solar time.
- **Places:** Giza (29.9792° N, 31.1342° E); Sydney (33.8568° S, southern); Fairbanks (64.8378° N, high latitude);
  McMurdo (77.8463° S, polar south). All four are in `PLACES`.
- **Two more times** at Giza for every date: 05:30 and 17:30, for twilight and day colours.
- **Reduce motion:** every case lands at once (the recorded state is the landed sky). **The whirl:** three cases with
  motion on (Giza: now → 3000 BCE, now → 15,000 BCE, now → 15,000 CE), every 10th frame at 60 Hz from start to landing.
- **What each case records:**
  - star directions: every star at the case's epoch (ICRS unit vectors, per date, since they do not depend on the
    place), and the drawn screen points of the movers and named stars;
  - the Sun, Moon and planet directions, altitudes and azimuths, the Moon's phase, σ and arc, any eclipse, and the
    sky line text;
  - the deep-sky objects: their drawn directions (`_drift`) and screen points;
  - the labels shown: text, position, font, colour and alpha;
  - the sky colour: `skyLight` (wash, zenith, horizon, mlim, lineA, dsoA, glow) and the recorded gradient stops;
  - the HUD (year, line, sky line, legend) and the aria-live summary;
  - whirl frames: clock JD, epoch, sidereal angle, speed, overlay and trail alphas, trail segment count, HUD year.
- Size: about 1 MB of JSON, 0.4 MB gzipped (estimated; stage 2 reports it).

#### 21.9.3 Tolerances

| Item | Refactor commits (harness, build pattern, `starmotion.js`, the clock) | After the data and policy commits |
|---|---|---|
| Star directions | ≤ 1e-12 rad (expected bit-identical) | the same |
| Sun, Moon, planet directions | ≤ 1e-12 rad | the one-Earth change (§21.7.2): ≤ 7″ Sun, ≤ 25″ planets, 0 Moon |
| Altitudes, azimuths, Moon phase | follow from the directions: ≤ 1e-9° | ≤ 0.01°, phase ≤ 1e-4 |
| Deep-sky directions | ≤ 1e-12 rad | the per-object offsets of §21.5.2, each ± 0.01′ |
| Labels shown | the same set, positions ≤ 0.5 px, colours exact | listed changes only: the moved deep-sky labels and any label the greedy placement drops or gains because of them (each listed with its cause), "(extrapolated)" suffixes (§21.7.3) |
| Sky colour | exact (1e-9) | ≤ 1/255 per channel (the Sun moved ≤ 7″) |
| HUD and aria text | identical | the listed new notes (the extrapolation note, the deep-sky load note) |
| Whirl frames | start and end exact; mid-whirl epoch ≤ 0.03 yr (TT against UT, §21.4) and the drawn points it moves ≤ 0.5 px | the same |

There are **no unexplained differences**: the comparison fails on anything not in `intended.json`, and every entry
there names the item, the key (object, label, case), the largest size allowed and the reason.

#### 21.9.4 Intended differences

1. Deep-sky positions from the records (§21.5.2): the table's offsets, largest the Coalsack 67.7′, the Beehive 19.4′,
   the Hyades 12.9′ and ω Centauri 10.5′; with the label knock-on effects listed per case.
2. The Double Cluster's marker moves 0.8′ to NGC 869's HR24 centre.
3. The one Earth (§21.7.2).
4. Greyed bodies and "(extrapolated)" labels outside the valid range: before 13,201 BCE (or before 9999 BCE and after
   9999 CE, by Q1), so the 15,000 BCE cases (and, by Q1, the 15,000 CE ones and the 10,000 BCE ones, which lie before
   9999 BCE).
5. The footer's Gaia credit in rewind mode (DOM, outside the canvas; checked in the browser).
6. The mid-whirl TT/UT epoch difference (§21.4).

#### 21.9.5 Removal, in a separate commit, after parity passes

- `rewind-sky.json`'s `dsos` array, and `MESSIER`, `ANCHOR` (to the id table), `EXTRA_DSO` in `build_rewind_sky.py`;
  the anchor stars stay in `rewind-stars.json` (both have V < 5), so `extraStars` is unchanged.
- `skytime.makeStar`/`starAt` (now in `starmotion.js`) and the `skytime.js` header's star notes; `contextStars`'s own
  distance code.
- The rewind's UT lerp and its now-unused fields; `rewind.js`'s private deep-sky parsing (`_ingestSky`'s `dsos`).
- Each removal is a pure deletion with both suites, the harness and every `--check` green before and after.

#### 21.9.6 Visual check

Side by side, the old build (`e4b6943` in a git worktree on its own port) and the new, in a headed Chromium at
1280 × 800: Giza 3000 BCE 22:00, Sydney 1 CE 22:00, Fairbanks 15,000 CE 22:00, Giza 2026 17:30 (twilight), and the
whirl Giza now → 3000 BCE at 25 %, 50 % and 75 % of the spin. Screenshots go in the implementation notes.

### 21.10 Failures

| What fails | Today | After Phase 6 |
|---|---|---|
| `rewind-stars.json` | the sky turns; no star motion, names or trails; one note | the same |
| `rewind-sky.json` (constellations) | five asterisms; **no deep-sky objects**; note | five asterisms; **deep-sky objects still drawn** (they come from their own file); the same note |
| `rewind-dso.json` (new) | — | no deep-sky objects or their cards; note "The galaxies and nebulae could not be loaded."; the footer stays hidden |
| A record id in the table missing from the subset (cannot happen after `--check`; defended anyway) | — | that entry is skipped and counted in the console, not drawn from stale data |
| `ephem-envelope.js` | — | a module import: if it fails the page fails as for any module (it is code, not data) |
| The 3D Gaia payload without the new columns (an old cache or a mirror missing a column) | — | stars drawn fixed, as in Phase 5; the card says "motion not available"; no error |

### 21.11 Small bodies in "Turn back the sky" (Q6)

Recommended: **not shown**. SkyBoT is a cone search (the 3D view's cones are a few degrees across), serves 1890–2060
only, and its states stay valid for about a year (§20.5), so a whole-sky horizon view near the present would need many
cone queries per date for a few bodies bright enough to see by eye. Nothing is built for this in Phase 6.

### 21.12 Data and schema changes

- No change to `space-maps.objects/1` or to any dataset. `position.pm` stays reserved (§2.2); Phase 6 only reads it if
  present.
- New file formats: `space-maps.rewind-dso/1` (§21.5.3), `frontend/js/blink/ephem-envelope.js` (generated).
- `/api/scene3d`'s `stars.fields` gains `pmra`, `pmdec`, `rv` (a field list, so old clients ignore them); cache key
  `scene3d-cone-3`.
- `rewind-sky.json` loses `dsos`.

### 21.13 Evidence and tiers of every new field

| Field or value | Tier | Evidence of the drawn placement |
|---|---|---|
| Gaia `pmra`, `pmdec`, `rv`; XHIP pm, RV | `catalogue` | the star's (`measured`) over 1900–2100 |
| a moved star's position at the clock's date | `catalogue` (straight-line space motion) | `measured` |
| RV taken as 0 | `inferred` (stated on the card) | unchanged |
| the anchored drift of the Pleiades and the Hyades in the rewind | `inferred` | the cluster record's (`measured`) |
| 47 Tucanae's label position (OpenNGC) | `catalogue` | no record; the card says so |
| the DE441 envelope on a card | `measured` (a comparison with DE441) | — |
| a body inside the valid range | — | `measured` (ephemeris) |
| a body outside the valid range | — | `illustrative`: greyed, "(extrapolated)", hidden in the 3D Evidence view |
| deep-sky records in the rewind | their own tiers | their own evidence, shown on the card |

### 21.14 Test plan

**Backend** (`uv run pytest`, offline):
- `test_scene3d.py`: `_record` keeps pmra, pmdec and RV (null when missing); `STAR_FIELDS` order; cache key
  `scene3d-cone-3`; the three ADQL strings select the columns (ARI from `gaiadr3`).
- `test_build_rewind_dso.py` (new): the table's 32 entries; every id resolves; the 47 Tucanae entry's OpenNGC position;
  byte-identical rebuild and `--check`; a changed input record makes `--check` fail naming it; size under 150 KB.
- `test_build_rewind_sky.py` (new): the snapshot pattern; `--check` on both rewind files; no `dsos` after the cleanup.
- `test_measure_ephem_de441.py` (new): the envelope from the committed snapshot; `--check` byte-identical.
- `test_objects_api.py`: `--check` on all datasets (now 11: the 7, `rewind-dso`, `rewind-stars`, `rewind-sky`,
  `ephem-de441`).

**Frontend** (`node --test frontend/tests/*.test.mjs`):
- `rewind-parity.test.mjs` (new, §21.9).
- `starmotion.test.mjs` (new): the baseline fixture to 1e-12; `makeStarAt` equals `makeStar` with plx = 1000/r;
  `starPosAt` against `starAt` within 1″ over 1900–2100; Barnard's star moves 20.1′ from 2016 to 1900 (116 yr ×
  10.39″/yr, §20.7) and 14.5′ to 2100; a star without RV keeps its distance.
- `ephem.test.mjs`: the overlap tolerances of §21.7.1; `ephemValidity` inside and outside the span; the one-Earth
  bounds of §21.7.2; the envelope module's bins cover the span without gaps.
- `rewind.test.mjs` (new, pure parts): the clock tween's progress and UT conversion; `rewindCredits`; the click
  hit test; the id table's ingest (anchored drift, the two-record entry, the record-less entry).
- `scene3d-registry.test.mjs`: `starMotionRow` (all three texts), `ephemerisRows` (inside, outside, both conventions),
  the rewind's row filter.
- `scene3d-objects.test.mjs` / `scene3d-renderer.test.mjs`: moved star positions for picking; the host offsets
  refreshed after one sky-year; the vertex layout with velocity.
- `timebar.test.mjs`: the new stars status text.

### 21.15 Work split

One owner of `rewind.js` (slice R1) and one of `scene3d.js` (slice R3) at a time.

| Slice | Model | Files (exclusive) | Depends on |
|---|---|---|---|
| P. Parity harness | Sonnet | `frontend/dev/rewind-parity.mjs`, `frontend/dev/stubs/*`, `frontend/tests/rewind-parity.test.mjs`, `frontend/tests/fixtures/rewind-parity/**` | this design |
| X1. Rewind builds onto the pattern | Sonnet, after P | `build_rewind_stars.py`, `build_rewind_sky.py`, `backend/data/sources/rewind-sky/**`, `test_build_rewind_sky.py` | P |
| M. `starmotion.js` | Sonnet, after P | `starmotion.js` (new), `skytime.js` (re-exports), `scene3d-math.js` (`contextStars`), `starmotion.test.mjs`, `skytime.test.mjs`, the baseline fixture | P |
| E. Ephemeris policy | Sonnet, after P | `ephem.js`, `ephem-envelope.js` (generated), `backend/scripts/measure_ephem_de441.py`, `backend/data/sources/ephem-de441/**`, `ephem.test.mjs`, `test_measure_ephem_de441.py` | P, Q1 |
| D. Deep-sky subset | Sonnet, after P | `build_rewind_dso.py`, `backend/data/sources/rewind-dso/**`, `frontend/data/rewind-dso.json`, its `LICENSE.md`, `test_build_rewind_dso.py`, `LICENSE` | P |
| B. Gaia motion payload | Sonnet, in parallel with D, E | `scene3d.py`, `config.py`, `frontend/dev/mock_server.py`, `test_scene3d.py` | this design |
| G. Shared rows | Sonnet, after M, E | `scene3d-registry.js` (`starMotionRow`, `ephemerisRows`, the rewind filter), `scene3d-registry.test.mjs` | M, E |
| R1. The rewind | Sonnet, after M, E, D, G | `rewind.js`, `rewind-sky.js`, `rewind-card.js` (new), `app.js` (footer), `index.html`, `blink.css`, `rewind.test.mjs`, the harness's `intended.json` | M, E, D, G |
| R3. The 3D view | Sonnet, after M, B, G (in parallel with R1) | `scene3d.js`, `scene3d-shaders.js`, `scene3d-main.js`, `scene3d-objects.js` (host offsets), `timebar.js`, their tests | M, B, G |
| X2. Cleanup | Sonnet, after R1, R3 and parity | `rewind-sky.json`, `build_rewind_sky.py`, `skytime.js`, `rewind.js` (deletions only) | all |
| D0. Docs, integration, review | me | this doc, `docs/technical-reference.md`, `README.md`, `test_objects_api.py` | all |

After each slice Haiku runs both suites, the parity harness, and `--check` on every dataset.

Commits: (1) this design; (2) the harness and baseline; (3) the rewind builds on the pattern; (4) `starmotion.js`;
(5) the ephemeris envelope, validity and one Earth; (6) the deep-sky subset; (7) the Gaia motion payload; (8) the shared
rows; (9) the rewind on the shared records and clock; (10) the 3D star motion; (11) the cleanup; (12) docs.

### 21.16 Browser checks

On a fresh backend (or `--reload`), in a headed Chromium on the real display, foreground tab, real-time rAF, 1280 × 800
unless stated; the old build is `e4b6943` on its own port, sharing the cache only where stated.
- **"Turn back the sky" at the parity dates and places,** old against new (the screenshots of §21.9.6), including the
  whirl, and reduce motion (instant landing, instant exit).
- **A deep-sky object's card:** the Pleiades (Data row with the Gaia credit, the drift row, "Members (HR24) 1,721"),
  M31 (CF4 Cepheid distance, OpenNGC and EDD on the Data row), 47 Tucanae (no record); the footer's Gaia credit
  appears with the Pleiades up and hides with only galaxies up; at 375, 768 and 1280 px.
- **ω Centauri and the Beehive:** the record markers on the SPHEREx map's visible clusters (the two largest offsets
  among clusters).
- **The 3D view with moving stars:**
  - Barnard's star (269.4485, 4.7394) at 1900, 2016 and 2100: about 20′ from 2016 to 1900 and 14.5′ to 2100 (§20.7),
    measured on screen against its neighbours;
  - its card's epoch and motion rows (pm and RV applied), and a star without an RV ("taken as 0");
  - the Evidence view (stars unchanged in style, still moving);
  - a **cold-cone load** at the Pleiades and the Galactic Centre after the cache bump, against Phase 5's warm and cold
    times; and the warm load after.
- **A planet where the ephemerides overlap:** Jupiter on a 2026 date, its direction in the rewind (Giza) and in the 3D
  Stars scene, within the 60″ of §21.7.1 (the card names the light-time part).
- **The valid range at 12,000 BCE** in the rewind: with Q1's kernel measurement, the bodies are drawn normally with
  envelopes on their cards (Moon, Saturn in degrees); without it, greyed and "(extrapolated)", with the HUD note; and
  15,000 BCE greyed either way.
- **The home sky view** after the change: the place markers, the drift and the click-to-fly, unchanged.
- **Frame time:** the rewind's whirl (Giza now → 3000 BCE) and landed view, before and after; the 3D view with the clock
  at 10 yr/s at the Pleiades and the Galactic Centre, before (Phase 5, fixed stars) and after; rAF mean and p95, and
  `scene.perf` for the 3D motion cost.
- **Regression:** TRAPPIST-1 with the clock playing; the Pleiades with its member highlight (rings on moving stars);
  Orion; the Galactic Centre; M31; M87 with the flight into `cosmos`; the LMC across 60/40 kpc; the home sky view; the
  rewind to 3000 BCE and back; the Evidence view at each 3D patch; the credits lines at 375, 768 and 1280 px.

### 21.17 Open questions

1. **The ephemeris's valid range.**
   - *Recommendation:* measure the rest of DE441's span once with the 3.3 GB `de441.bsp` (`uv run --with jplephem`,
     downloaded to a scratch directory, nothing committed but the sampled vectors and the envelope), so the valid range
     is **13,201 BCE – 15,000 CE** in both views. Inside it bodies are `measured` with the envelope on the card; only
     the first 1,800 years of the rewind's range grey out.
   - Alternatives: the Horizons span only (9999 BCE – 9999 CE; 12,000 BCE and 10,000–15,000 CE grey out); or, inside
     the range, a `derived` (hollow, dashed) look where the envelope passes 1° (the Moon somewhere in 8000–6000 BCE,
     Saturn and the planets' worst case before 8000 BCE).
2. **The 3D clock range.**
   - *Recommendation:* stays 1900–2100, now with moving stars (§21.6.4).
   - Alternative: ±15,000 years, which also needs faster rates, BCE dates in the time bar, HR24's mean motions (a new
     snapshot), and accepts stars leaving their cones.
3. **The deep-sky mapping** (§21.5.2).
   - *Recommendation:* the table as written: hand-list names kept; 47 Tucanae as a record-less label at OpenNGC's
     position; the Double Cluster on NGC 869 with NGC 884 on its card; the Coalsack on OpenNGC's C099 (67.7′ away); the
     Eagle Nebula on IC 4703; the Galactic centre on Sgr A*; HR24's centroids accepted (Beehive 19.4′, Hyades 12.9′, ω
     Cen 10.5′, each checked on the map); the Pleiades and the Hyades keep riding with their member stars.
   - Alternatives: the records' own names; a re-snapshot of HR24 with mean proper motions and RVs so every cluster
     moves by its own motion in both views (an `hr23-clusters` data change).
4. **Cards and the footer in the rewind** (new UI).
   - *Recommendation:* a click-or-tap card for deep-sky objects, the Sun, the Moon and the planets, built from the
     registry's card model; the footer shows the Gaia credit while a Gaia-derived record is drawn.
   - Alternatives: hover tooltips (name, evidence and the Data row only; no touch support); or credits always shown in
     rewind mode.
5. **One Earth, and the two conventions.**
   - *Recommendation:* the rewind sees from Earth, not the EMB (≤ 25″), and keeps light time; the 3D view stays
     geometric; the overlap test holds them to 60″ and 16″ against the server (§21.7.1).
   - Alternative: keep the EMB in the rewind (no change there; the views then differ by up to 25″ more).
6. **Small bodies in the rewind.**
   - *Recommendation:* none (§21.11).
   - Alternative: the five dwarf planets and the brightest asteroids from fixed osculating elements near the present,
     greyed beyond a window: new scope, not designed here.

### 21.18 Decisions at approval (2026-11-20)

The open questions of §21.17 were answered as follows; everything else in §21 was approved as written. Where an
earlier part of §21 says otherwise, this section wins.

1. **The ephemeris's valid range: approved, measured from the kernel.** The valid range is **13,201 BCE – 15,000 CE**
   in both views. Inside it bodies stay `measured`, with the envelope on the card; there is no hollow `derived` look.
   - The kernel stays out of the repository: `de441.bsp` is downloaded to a scratch directory outside the repository
     (after checking the free space), its URL, size, SHA-256 and the date are recorded in `SOURCE.json`, and it is
     deleted afterwards. Only the sampled vectors (gzipped) and the envelope are committed.
   - `jplephem` is a measurement-time tool, run with `uv run --with jplephem`; it is not added to `pyproject.toml` or
     the lock file.
   - Horizons is used for 9999 BCE – 9999 CE as designed, and the kernel only for the tails (13,201–9999 BCE and
     9999–15,000 CE). At about 5 dates where both exist, the kernel and Horizons are compared; the kernel tails' light
     time is computed by the script; the size of any disagreement is reported. A disagreement larger than the rounding
     of the envelope bins stops the work.
   - `--check` reproduces the envelope from the committed snapshot alone. `--refresh` of the tails takes the kernel's
     path as an argument and fails with a clear message when it is missing.
   - The Moon's envelope row also gives the error in Moon widths wherever the envelope passes 0.5° ("about 4 Moon
     widths").
   - Fallback: if the download or the kernel read fails and cannot be fixed quickly, the Horizons span (9999 BCE –
     9999 CE) ships, the notes say so, and the kernel step goes on §18.16. The phase is not blocked on it.
2. **The 3D clock range: approved.** It stays 1900–2100, with moving stars.
3. **The deep-sky mapping: approved as written** (hand-list names; 47 Tucanae as a label without a record at OpenNGC's
   position; the Double Cluster on NGC 869 with NGC 884 on its card; the Eagle on IC 4703; the Galactic centre on
   Sgr A*; the HR24 centroids; the Pleiades and the Hyades riding with their member stars).
   - The Coalsack moves 67.7′: the browser checks confirm on the map that its label sits on the dark patch at several
     dates. If it clearly does not, the label keeps the hand-list position (label only), and its card says so.
   - No re-snapshot of HR24 in this phase; "HR24 mean cluster motions" goes on §18.16 as a later item.
4. **Cards and the footer in the rewind: approved.** A click-or-tap card for deep-sky objects, the Sun, the Moon and
   the planets, built from the registry's card model.
   - The card closes when a whirl starts; Esc closes it; at 375 px it does not cover the rewind's controls.
   - The footer uses **the same credit function as the 3D view**, fed with what the rewind draws: the Gaia credit while
     a Gaia-derived record is drawn, plus whatever the XHIP and OpenNGC records need. The 3D view's "payload, not
     drawn" credits issue (§19.15) is not fixed here.
5. **One Earth and the two conventions: approved.** The rewind sees from Earth rather than the Earth–Moon barycentre
   and keeps light time; the 3D view stays geometric; each card names its convention.
   - **Order:** this change is made, and recorded as an intended parity difference, **before** the dense DE441
     measurement, so the envelope is measured once, on the final `ephem.js`.
6. **Small bodies in the rewind: approved, not shown.** The dwarf-planet alternative goes on §18.16 as a possible later
   item, not designed.

### 21.19 Implementation notes (2026-11-22)

Built in the slices of §21.15, in this order: B (pm and RV in the 3D star payload), P (the parity harness and its
baseline at `e4b6943`), D (the deep-sky id table and `rewind-dso.json`), X1 (the rewind builds on the snapshot
pattern), M (`starmotion.js`), E1 (one Earth), E2 (the DE441 measurement), G (the shared registry rows and credits), R3
(moving 3D stars), R1 (the rewind on the clock, records, cards, valid range and footer) and X2 (removal after parity),
plus one fix from the browser checks. After each slice both suites, the parity harness and `--check` on every dataset
were run. Final state: backend `uv run pytest` 1091 passed, 20 skipped; `node --test frontend/tests/*.test.mjs` 434 of 434; `--check` byte-identical on all 11 datasets with one (`build_objects_bh`, `_fixture`, `_galaxies`, `_hr23`, `_nea`, `_nebulae`, `_smbh`, `build_rewind_dso`, `build_rewind_sky`, `build_rewind_stars`, and `measure_ephem_de441`: "ephem-envelope.js matches (1414 dates)"); `build_milkyway.py` has no `--check`.

**What changed from the design**
- **Overlap bounds** (§21.7.1). The 3D client against the server holds to **25″**, not 16″: a dense scan of 600 dates
  over 1900–2100 gives Venus 21.9″ (Mercury 12.5″, Mars 11.3″), all of it Earth's definition (`plan94(EMB) −
  Moon/(1+EMRAT)` against `epv00`) while Venus is within 0.27 au. The "≤ 1″ after removing light time" bound became an
  identity: with one Earth, the rewind's geometric directions and the 3D view's are the same vectors (difference
  < 1e-6″). Rewind against the server: at most **43.1″** over the 20 fixture dates (bound 60″).
- **One Earth** (§21.7.2) moved the rewind's Sun by up to 6.9″, Venus 24.8″ and Mars 17.6″ at the parity cases. These
  are 25 of the harness's intended entries. The change landed before the dense DE441 measurement (§21.18 item 5).
- **Barnard's star.** XHIP's proper motion (about 10.31″/yr) takes it **19.85′** from 2016 to 1900, against the
  design's 20.1′ from Gaia's 10.39″/yr; the `starmotion.js` test allows ±0.3′. In the 3D view the Gaia star measured
  **19.94′** at 1900 and **14.62′** at 2100 on screen against its neighbours (which also move), against the design's
  20.1′ and 14.5′.
- **The Double Cluster's card** says "With NGC 884, 24.5′ east": that is the distance between the two HR24 centres.
  The design's 25.1′ was measured from the hand-listed point.
- **`ids.json` keeps each entry's old hand-listed position** (`hand`, RA and Dec at J2000) for the build report's offsets
  and the harness's intended differences. 47 Tucanae's label direction is built from OpenNGC with `direction_from:
  NGC0104`. Neither is drawn.
- **The Coalsack stays on OpenNGC's C099** (§21.18 item 3). At Sydney in mid-May at 21:00, in 1 CE, 2026, 3000 BCE and
  10,000 BCE, zoomed to 25°, its label and ring sit in the darker, mottled part of the SPHEREx map just east of Acrux,
  about 1° from the star. The old hand-placed label sat 68′ further into the same region. In the 1–5 µm map the cloud
  is a faint mottling, not the sharp hole it is in visible light; it does not clearly miss the patch, so the hand
  position was not brought back and the card says nothing about it.
- **3D star positions on the CPU** (§21.6.2). The shader moves the stars (`a_pos + a_vel·u_dtYears`, a 10-float vertex,
  stride 40 bytes). The CPU copy used for picking, labels and hosted records is refilled once per date change
  (`perf.starPosMs`, about 0.3 ms for 20,000 stars), not per pick. Hosted records (planets around a Gaia star) re-read
  their host every time the sky date moves more than a year, and when the clock settles.
- **Rewind cards** use the registry's card model without its "From you" and "Look" rows (`REWIND_DROP_ROWS`), which
  only make sense in 3D. The Pleiades card keeps the catalogue's "Members 1,721", but the 3D-only member highlight is
  not offered.
- **The footer** in rewind mode is `creditsText(creditsFor(drawn records + XHIP))`, the same function as the 3D view
  (§21.18 item 4). It is long: at 1280 px with the Pleiades or Crux up it runs to three lines (HR24, OpenNGC with the PN
  and HII-region distance credits, XHIP, Gaia), and the Gaia credit repeats once per Gaia-derived dataset, as it does in
  the 3D view.
- **Valid-range labels** name calendar years: the DE441 boundary JDs (−3,100,015.5 and 8,000,016.5) are converted with
  `calendarFromJd` rather than `jyear`, so the card reads "before 13,201 BCE" rather than "13,200 BCE" (fixed after the
  first browser check, `a4a8c38`).

**The DE441 measurement** (`measure_ephem_de441.py`, §21.7.3, §21.18 item 1)
- Horizons (DE441 through `horizons.api`, `REF_PLANE=FRAME`, `VEC_CORR=LT` geocentric) serves 9999-03-21 BCE to
  9999-12-30 CE only: 1,000 dates. The kernel covers the tails, 13,201–9999 BCE and 9999–15,000 CE: 414 dates. The
  envelope is built from **1,414 dates** per body.
- The kernel: `de441.bsp`, **3,307,878,400 bytes**, SHA-256
  `9a824e6a8ce3d39f8a513b17278ff7b7ad226f964c76d2019b0a51d8808d6ff5`, downloaded 2026-11-20 to a scratch directory
  outside the repository after checking the free space, read with `uv run --with jplephem`, and deleted afterwards.
  URL, size, hash and date are in `backend/data/sources/ephem-de441/SOURCE.json`. Committed: `horizons-vectors.json.gz`
  (480 KB) and `kernel-tails.json.gz` (208 KB), and the generated `frontend/js/blink/ephem-envelope.js`. `--check`
  rebuilds the envelope from these alone; `--refresh --kernel PATH` refuses to run without the kernel.
- **Cross-check**, at 5 dates both cover: the kernel and Horizons agree to **≤ 0.0005″ and < 1 m**, far inside the
  envelope's rounding, so the work went on.
- Results: the Moon reaches **3.574° at 12,000 BCE**, and the oldest bin has Moon 3.954° and Saturn 3.579°. Between 1000
  and 3000 CE every body is within 0.025°. At 8000 BCE the Moon's card reads "Within 1.24° (about 2.4 Moon widths) of
  JPL DE441 for dates in 8,001–7,501 BCE (measured 2026-11-20)".
- The valid range is 13,201 BCE – 15,000 CE in both views. Only 15,000–13,201 BCE is greyed in the rewind.

**Parity** (§21.9). The harness runs the real `Rewind` in node against a recording canvas and a sphere stub. It has 48
landed cases (8 dates × 6 places at 22:00, plus Giza at 05:30 and 17:30) and 3 whirls; the baseline is
`baseline-e4b6943.json.gz` (846 KiB). **106 intended entries** in `intended.json`, each with its reason and section:

| Count | Intended difference |
|---|---|
| 56 | deep-sky positions from shared records |
| 25 | one Earth |
| 16 | greyed bodies before 13,201 BCE |
| 6 | the legend's extrapolation note |
| 1 | the Double Cluster's marker |
| 1 | 47 Tucanae |
| 1 | the whirl in TT: one HUD year frame changes |

- No label is dropped or gained, and nothing outside these entries changes. The deep-sky offsets match the design: for
  example the Hyades 12.9′ (including the anchor star's motion from 2000 to 2016) and the Coalsack 67.7′ (19.5 px).
- The harness draws only priority-1 labels at its field of view, so the Coalsack, ω Centauri and the Beehive were
  checked in the browser instead (below).
- X2 removed the old list only after this passed: `rewind-sky.json`'s `dsos`, `MESSIER`, `ANCHOR`, `EXTRA_DSO`, the
  Messier snapshot, and the duplicate star-motion functions in `skytime.js`. `rewind-sky.json` went from 97,613 to
  94,560 bytes.

**Browser checks** (2026-11-20 to 2026-11-22). Setup:
- this tree on :8011, and `e4b6943` (`main` before Phase 6) on :8012 in its own worktree, sharing the cache;
- a headed Chromium on the real Wayland display, foreground tab, real-time rAF;
- 1280 × 800 unless stated.

Results:
- **Parity screenshots,** old against new (Giza 3000 BCE 22:00, Sydney 1 CE, Fairbanks 15,000 CE, Giza 2026 17:30, and
  the whirl at 25/50/75 %): the same sky. The new build differs only in the footer credits (which lift the bar by 55–95
  px, depending on how many lines they take), the small deep-sky shifts above (the Beehive's label moves 19′), and greyed bodies at 15,000 BCE. At mid-whirl
  both read 1247 BCE with the same trails.
- **Cards.**
  - Pleiades: the drift row "Drawn moved with its member star Alcyone (HIP 17702, XHIP space motion)", Members 1,721,
    and a Data row with the Gaia credit.
  - M31: CF4 759 ± 23 kpc, with the distances not used.
  - 47 Tucanae: no record, with its note.
  - ω Centauri: Sydney in May, 73° up.
  - Beehive: Giza in March.
  - Mars at 12,000 BCE: measured, "Within 0.67° of JPL DE441 for dates in 12,001–11,501 BCE".
  - Mars at 15,000 BCE: "extrapolated beyond its valid range (no comparison with JPL DE441 before 13,201 BCE)",
    illustrative, with the HUD note.
  - Behaviour: Esc closes the card, and so does the start of a whirl.
  - Layout: at 375 px the card is a sheet (top 351, bottom 676) above the bar (top 686), below the HUD year (bottom 134);
    at 768 px it ends at 608 against the bar's 618.
- **The footer:** the Gaia credit with the Pleiades up; OpenNGC, EDD and XHIP only at Giza at 3000 BCE (M31 and Uranus
  drawn). The home view's line comes back on exit.
- **3000 BCE and back** through the real buttons (Turn back the sky, then Back to the whole sky): the input layer, HUD
  and card hide on exit. The home sky view's footer, place markers and drift are as before.
- **Jupiter where the ephemerides overlap:** its direction in `solarSystem` (rewind, light time) against the 3D Stars
  scene's placement (server-anchored, geometric) on four 2026 dates (the payload's and three others): **8.6–8.7″**
  (bound 60″).
- **3D moving stars:**
  - Barnard's star, as above, from a 0.5° cone (cold load 14 s). Its card: "Position epoch 2016.0 (Gaia DR3)" and
    "Motion: proper motion and radial velocity applied (drawn at 31 Dec 2099)".
  - The time bar reads "Stars moved by their measured motions (radial velocities for 3911 of 9793)".
  - The exoplanet group follows its host.
- **Frame time:**
  - The 3D view at the Pleiades (20,000 Gaia stars), mean and p95:

    | Build | Paused | Clock at 10 yr/s | Motion cost |
    |---|---|---|---|
    | New | 16.67 / 16.7 ms | 16.81 / 16.7 ms | `motionMs` 0.263, `starPosMs` 0.295 |
    | Old (`e4b6943`) | 16.67 / 16.7 ms | 17.02 / 16.8 ms | `motionMs` 2.924 |

    The cold load was 40.4 s against the old build's 5.8 s warm, because the cache bump makes every cone cold once.
  - "Turn back the sky", Giza tonight to 3000 BCE, then 3 s landed: headed Chromium, real-time rAF, the new and old
    builds alternated twice. The rAF interval swings between runs on both builds alike (whirl mean 45–55 ms, landed
    29–39 ms on a laptop whose load was still falling), so the rewind's own cost was timed inside `rewind.frame`:

    | Build | Whirl, `rewind.frame` mean / p95 | Landed, mean / p95 |
    |---|---|---|
    | New | 2.63 / 4.1 ms, 2.50 / 3.9 ms | 1.87 / 2.7 ms, 1.86 / 2.4 ms |
    | Old (`e4b6943`) | 2.49 / 3.6 ms, 2.77 / 4.1 ms | 1.89 / 2.8 ms, 1.89 / 2.3 ms |

    The clock, cards, hit list and credit footer add nothing measurable. The rest of the interval is the sphere's
    tile drawing, the same on both builds.
  - The Galactic Centre's 3D frame time was not measured: its cone did not load (see Left rough).
- **Regression:**
  - TRAPPIST-1 with the clock playing: "Moving: 7 planets and the Moon · 2,003 small bodies · 9 exoplanets ◌ · Stars
    moved by their measured motions (radial velocities for 8536 of 23094)".
  - The Pleiades member highlight: 580 highlighted.
  - Orion: no errors.
  - M31: the Andromeda Galaxy's card; 20,000 stars; no errors.
  - M87: its card; the flight to it passes into `cosmos` and ends there.
  - The LMC: its card; the flight ends in the `galaxy` frame, as it should at about 50 kpc (inside the 40–60 kpc
    band, entered from the galaxy side).
  - The Galactic Centre: the Sgr A* card, 2,361 records, no page errors, but 0 Gaia stars. GAVO answered HTTP 500 and
    every ESA tile failed, so `/api/scene3d` returned 502 after about 10 minutes; the old build gave the same 502 for
    the same cone (10 m 49 s). The LMC's cone failed the same way in this session (0 stars after 600 s), and the old build's GAVO query for it got the same HTTP 500. The page
    stays usable with "Gaia stars loading…".
  - These four ran in headless Chromium (SwiftShader): the headed windows were closed under the runs (no crash and no
    OOM in the logs), so the functional checks moved off the desktop. Frame times stayed headed.
- **The Evidence view** at each patch: at all seven (TRAPPIST-1, the Pleiades, Orion, the Galactic Centre, M31, M87, the LMC)
  the evidence chip shows, there are no page errors, and the stars keep moving with Evidence on (the clock at 10 yr/s
  for 2 s moved `_dtYears` by 8.8–20 years, the spread being SwiftShader's frame rate). At the Galactic Centre the
  count of exoplanets drawn drops from 112 to 110 with Evidence on, the illustrative ones leaving; the other counts are
  unchanged, as the rule says.
- **Credits line** at 375, 768 and 1280 px on both pages: no horizontal scroll at any width (`scrollWidth` equals
  the window); nothing overlaps the bar or the time bar.
  - Home view: one line.
  - Rewind at Giza, 2026, Pleiades up: 713 characters. Three lines at 1280 px (718–776, bar bottom 708); at 768 px
    682–785 (bar bottom 672). At 375 px it is a 48 px scroll box under the bar (750–798, bar bottom 740), the same
    behaviour as the 3D view's credits line there (560–610 under the time bar's 554).
  - The home view's click-to-fly still opens `scene3d.html` at the clicked point.

**Left rough**
- **Gaia upstreams.** GAVO's TAP answered HTTP 500 to the Galactic Centre cone (old and new column sets alike, about a
  20 s upstream timeout) and sometimes to Barnard's 3° cone. The ESA tile fallback is slow or incomplete there: 18 tiles
  failed for the Barnard cone, and the old build had 0 stars at the Galactic Centre after 406 s. This is not a Phase 6
  regression, but the cache bump means every cone is cold once after deploy. In this session the Galactic Centre and the LMC cones failed outright on both builds (502), so on the deployed site those patches may load without Gaia stars until the upstreams recover. Only cones that succeed are stored, so a later visit retries (a failed ESA tile after 10 minutes, `GAIA3D_TILE_FAIL_TTL_S`).
- **The footer is verbose** (three lines at 1280 px), with the Gaia credit repeated per dataset. This is the same
  function as the 3D view, and its §19.15 "payload, not drawn" issue is left alone (§21.18 item 4).
- **The harness covers only priority-1 labels**; priority-2 and -3 labels rely on the browser checks.
- **The greyed Moon** before 13,201 BCE uses the same grey palette as the planets. It reads, but it is plain.
- **`starPosMs`** refills 20,000 positions on every date change, so a playing clock pays it every frame (0.3 ms here).
  A lazy refill on pick would remove that.
- **The rewind's whirl frame time** on this machine was not a clean 16.7 ms on either build: the rAF interval during the whirl is 45–55 ms, with the rewind's own work
  at 2.5–2.8 ms. The remainder is the sphere's tile drawing, which Phase 6 did not touch.
- **At 375 px the rewind footer** is a 48 px scroll box under the bar, as the 3D view's is. It works, but three lines
  of credits in a scroll box are easy to miss..

## 22. Phase 7: lensing and real images (design)

Status: **designed and approved 2026-11-23** (decisions at approval in §22.16). Sections of §1–§21 that Phase 7
changes will carry a "Phase 7 change" note pointing here. Where this section and an earlier one disagree, this one wins.

Phase 7 is the last follow-up phase of §18.16. It has two checklist items and one fix:
- **slice 0, credits:** the 3D view and "Turn back the sky" repeat the Gaia credit once per dataset, so the 3D footer
  runs to three lines at 1280 px. Each shared credit is shown once (§22.3);
- **true gravitational lensing** of what lies behind a black hole: stars, the Milky Way glow, and the cluster, nebula
  and galaxy billboards, from the point-lens deflection (§22.4–§22.6);
- **real image billboards** from tiled sky surveys (HiPS), placed on the catalogue ellipse as seen from the Sun (§22.7–§22.10).

Out of scope:
- the whirl frame time of "Turn back the sky" (a later item in §18.16);
- HR24 mean cluster motions;
- small bodies in the rewind;
- images or lensing in "Turn back the sky": nothing new there this phase.

§19.15's "payload, not drawn" issue in the 3D credits stays as it is (§22.3.3, Q6).

Every external fact below was checked live on **2026-11-23, 12:13–12:35 UTC**. The CDS HiPS servers were down for the
whole window (§22.2), so facts that only CDS serves are marked unchecked.

### 22.1 Decisions at a glance

| Question | Decision |
|---|---|
| Repeated credits | A client table splits each dataset's credit into its own part and named **shared parts** (Gaia, OpenNGC, Cosmicflows-4). Each shared part is shown once, in both views. A test reads every manifest and fails if a name in its credit is covered by neither part (§22.3). |
| Where lensing is computed | **In each layer's own shader, not in a post-process pass.** Stars use a forward map in `STAR_VS`, with each star's own distance. The Milky Way glow uses an inverse map in `SKY_FS`, with sources at infinity. Billboards use an inverse map in their fragment shaders, with each item's own distance. No new render target (§22.4). Q1. |
| The deflection | Point lens. The Schwarzschild weak-field series runs to third order for impact parameters ≥ 2 b_crit. Inside that, the existing illustrative shadow and photon ring remain. The halo goes; the real bending replaces it (§22.5). |
| Sources: at infinity or at their own distance | At their own distance (D_ds/D_s per source) for stars and billboards; at infinity for the Milky Way glow. A source in the lens's own system (D_ds ≈ 0: its host galaxy, its companion star) is not bent (§22.4.2). |
| Moving stars | Bent in the vertex shader after the §21.6.2 motion, so they need no CPU pass. Each frame uploads only the lens uniforms (≤ 4 × 2 vec4) (§22.4.3). |
| True scale or enlarged | Lensing is **real** exactly when the look is at true size (factor 1, shadow ≥ 9 px, not capped). When **enlarged ×N**, it is drawn "as seen from N times closer": θ_E,drawn = √N · θ_E,true. It is tapered to zero between 3 and 6 θ_E,drawn, and it is illustrative. When **capped**, the bending is confined to the look's 4·px quad. A **marker-only** black hole gets none (§22.5.3). Q2. |
| Evidence view | Only true-scale bending is shown (tier `inferred`: catalogue mass and GR), with the marker. The shadow, ring, disc and any enlarged bending are off (§22.11). |
| Cost and fallback | Lensing needs no float or render-target support, so it also runs on the LDR path. Budget: +1 ms mean and +2 ms p95 at 1280 × 800. An automatic fallback to the §17.9 look (no bending) applies on slow GPUs, with `?lens=0` to force it (§22.6). |
| Image survey | **DSS2 colour** (the CDS HiPS: optical, whole sky, 0.8″ at order 9), served by 6 hosts: IRSA, ESA, MAST S3, CASDA, CDS and CDS-bis. 2MASS colour and SPHEREx DR1 were considered (§22.7). Q3. |
| Licence rule | A single rule covers NC terms: **non-commercial and share-alike terms are accepted, labelled everywhere, and listed in LICENSE's "Before any commercial use" list**. This is the same rule as for Gaia DR3 (§18.18 item 1), and it revises §17.6.4's DSS exclusion. What share-alike and ODbL oblige is in §22.7.3. |
| Delivery | A **runtime backend proxy**, `/api/hips/…`. It passes the tile bytes through (no decoding, no new dependency), tries the hosts in order, keeps a size-capped disk cache and prewarms the showcase objects. If every host fails it never returns a 5xx, and the procedural look stays. Shipped cutouts were rejected (about 47 MB) (§22.8). Q4. |
| Projection | HEALPix tiles are drawn natively as 8 × 8 meshes. Each vertex is put where its sky direction, seen from the Sun, meets the object's plane: through its centre, facing the Sun. The image is therefore exact from the Sun at every depth, and clipped to the catalogue ellipse (§22.9). |
| Off-axis | The image is full strength up to ψ = 10° (ψ is the angle at the object between the Sun and the camera) and gone at 30°. It fades out as the camera comes inside 3 semi-major axes (gone at 2) and is hidden behind the plane. The procedural look shows through as the image fades (§22.9.3). |
| Foreground stars | The image is masked to the ellipse. The drawn star layer's bright foreground stars inside the footprint are removed by sampling a coarse mip (≤ 64 stars per image). A card note covers the faint ones that remain (§22.9.4). Q5. |
| Scope | Eligible: nebulae with a major axis ≥ 10′ (250) and galaxies ≥ 5′ with a mean surface brightness ≤ 24 mag/arcsec² (219). At most 12 images are resident on desktop and 4 on a phone, ranked by on-screen size, each needing ≥ 24 px semi-major axis on screen. The tile order is chosen so the major axis is 362–724 texture px (181–362 on a phone) (§22.10). Q5. |
| Cards | New rows: *Image* (`measured`), *Image placement* (`illustrative`), and *Lensing* (`inferred`, true scale only). The enlargement note now covers the bending too (§22.11). |
| Credits for images | Through `creditsFor`'s `extra`, only while an image is drawn: the survey, its licences, the host and the HiPS release date (§22.11.2). |

### 22.2 Sources, facts and dates (checked 2026-11-23)

**Lensing**

| Fact | Checked how | Used for |
|---|---|---|
| Point-lens deflection α̂ = 4GM/(c²ξ) (eq. 11, 7). Reduced deflection α = (D_ds/D_s)·α̂ (eq. 13). Lens equation β = θ − α(θ) (eq. 14). "eqs. (13), (14) are valid only when [angular-diameter] distances are used. Note that in general D_ds ≠ D_s − D_d." Einstein radius θ_E = (4GM/c² · D_ds/(D_d D_s))^½ (eq. 21; eq. 22 gives 0.9 mas for 1 M☉ at D = 10 kpc). β = θ − θ_E²/θ (eq. 23). Images θ± = ½(β ± √(β² + 4θ_E²)) (eq. 24). μ = (θ/β)(dθ/dβ) (eq. 26). μ± = [u² + 2]/[2u√(u² + 4)] ± ½ (eq. 27), with u = β/θ_E. μ = 1.34 at u = 1 (eq. 29). "Gravitational light deflection preserves surface brightness (because of Liouville's theorem)". | Narayan & Bartelmann, *Lectures on Gravitational Lensing*, arXiv:astro-ph/9606001v2, §2.1.2–2.1.5, read in full. | §22.5 |
| Schwarzschild deflection series α̂(b) = A1(m/b) + A2(m/b)² + A3(m/b)³ + …, m = GM/c². A1 = 4, A2 = 15π/4, A3 = 128/3, A4 = 3465π/64, A5 = 3584/5. Valid for m/b ≪ 1. | Keeton & Petters 2005, arXiv:gr-qc/0511019, eqs. 24–25. | §22.5.2 |
| G, c, M☉ | astropy 8.0.2 `constants` (CODATA 2022; IAU 2015 Resolution B3). | every number in §22.5 |
| Shadow radius √27 GM/c² = 2.598 r_s; `LENS_MIN_PX` 9, `LENS_FLOOR_PX` 1.5, `LENS_CAP` 0.05 | `scene3d-objects.js` (§17.9, §19.3.3). | §22.5.3 |
| Masses and distances of the black holes | the committed `bh-curated` and `smbh-curated` tiles: M87\* 6.4876 × 10⁹ M☉ at 16.768 Mpc; Sgr A\* 4.297 × 10⁶ M☉ at 8277 pc; Gaia BH1 9.62 M☉; M31\* 1.4 × 10⁸ M☉ at 0.759 Mpc. | §22.5 |

**Images**

| Fact | Checked how | Used for |
|---|---|---|
| **DSS2 colour** (`CDS/P/DSS2/color`): order 9, JPEG. `hips_license = ODbL-1.0`, release 2019-05-07. "`obs_copyright` = Digitized Sky Survey - STScI/NASA, Colored & Healpixed by CDS". Built from DSS2-red (POSS-II F, AAO-SES, SR, SERC-ER) and DSS2-blue (POSS-II J, SERC-J, EJ); "The 11 missing blue plates (mainly in galactic plane) have not been replaced (only red component)". The `hips_pixel_scale` it gives (0.229) is wrong for order 9; the formula gives 0.805″. | MocServer record (CDS's MocServer answered record queries); the `properties` file of every host. | §22.7 |
| DSS2 colour hosts: IRSA `irsa.ipac.caltech.edu/data/hips/CDS/DSS2/color` (200, 0.45 s), ESA `skies.esac.esa.int/DSSColor` (200, 0.18 s), MAST `stpubdata.s3.us-east-1.amazonaws.com/mast/skybackgrounds/DSSColor` (200, 0.52 s), CASDA `casda.csiro.au/hips/DSS2/color` (200, 0.73 s), CDS `alasky.cds.unistra.fr/DSS/DSSColor` (**404 "Page unavailable"**), `alaskybis` (**timed out**, 20 s). All five that answered send `Access-Control-Allow-Origin: *`. | `curl` of `properties` from each host, 12:31 UTC. | §22.8 |
| DSS2 colour tiles: Norder6/Npix1000 79,564 B in 1.09 s; Norder9/Npix5000 49,221 B in 0.89 s (IRSA). Coverage at order 6 of M42, M31, M51, the Crab, the LMC and the SMC on IRSA, ESA, CASDA and MAST: all present. | Tile probes (`tools/cover.py`, astropy-healpix `lonlat_to_healpix`). | §22.8, §22.10 |
| MAST: DSS "may be used freely for all scientific, educational, and non-profit purposes including publication of scientific articles, textbooks, software applications, and websites. The use of these images and catalogs are covered under the Creative Commons Attribution-NonCommercial-ShareAlike license (CC BY-NC-SA 4.0); note that this license (among other stipulations) forbids the for-profit use of this data." "These derived images retain the data rights of all the original plates used to create them." "Most data hosted at MAST are in the public domain. Per NASA policy, they are licensed under CC0". | `archive.stsci.edu/dss/copyright.html` (the `obs_copyright_url`). | §22.7.3 |
| CC BY-NC-SA 4.0 §1: "Adapted Material means material … derived from or based upon the Licensed Material and in which the Licensed Material is translated, altered, arranged, transformed, or otherwise modified …"; §3(b): "if You Share Adapted Material You produce … The Adapter's License You apply must be a Creative Commons license with the same License Elements, this version or later, or a BY-NC-SA Compatible License." "NonCommercial means not primarily intended for or directed towards commercial advantage or monetary compensation." | `creativecommons.org/licenses/by-nc-sa/4.0/legalcode.en`. | §22.7.3 |
| ODbL 1.0 summary: "Attribute: You must attribute any public use of the database, or works produced from the database …"; "Share-Alike: If you publicly use any adapted version of this database, or works produced from an adapted database, you must also offer that adapted database under the ODbL." | `opendatacommons.org/licenses/odbl/summary/`. | §22.7.3 |
| **2MASS colour** (`CDS/P/2MASS/color`): order 9 (0.805″), JPEG, `hips_license = ODbL-1.0`, release 2024-10-09, whole sky. Hosts: CDS, CDS-bis, IRSA `irsa.ipac.caltech.edu/data/hips/CDS/2MASS/Color`. `obs_copyright` UMass & IPAC/Caltech. IRSA: "Most data served by IRSA is public, with no usage restrictions". | MocServer record; `irsa.ipac.caltech.edu/data_use_terms.html`; tile probes (all six objects present). | §22.7 |
| **SPHEREx DR1 cube** (`irsa.ipac.caltech.edu/data/hips/SPHEREx/spherex_allsky_cube`): order 5 (12.88″), 512 px PNG tiles, 102 frames (0.753–4.988 µm; frames 50–51 blank), release 2026-11-01, `hips_copyright` Caltech/IPAC, `obs_copyright` NASA/SPHEREx, no `hips_license`, IRSA only. SPHEREx image policy: images on its public web sites "may be used for any purpose without prior permission", "Courtesy NASA/JPL-Caltech". | `properties` (200); `spherex.caltech.edu/page/image-use-policy`; tile probes (all six present). | §22.7 |
| **SPHEREx QR2 colour** (`CDS/P/SPHEREx/QR2/color`): order 7 (3.22″), PNG, release 2026-06-12, "Courtesy NASA/JPL-Caltech", CDS only. | MocServer record. **Coverage and tiles unchecked: CDS down.** | §22.7 |
| **SDSS9 colour**: order 10, ODbL-1.0, sky fraction 0.356; hosts CDS, CDS-bis, IRSA, ESA. SDSS: "may be downloaded, linked to, or otherwise used for any purpose, provided that you maintain the image credits … We provide all images on a Creative Commons Attribution license (CC-BY)". Covers M42, M31 and M51, but not the Crab, the LMC or the SMC. | MocServer record; the SDSS image-use page; tile probes on IRSA and ESA. | §22.7 |
| **Pan-STARRS DR1 colour**: order 11, ODbL, sky fraction 0.781, CDS only. MAST: "Sky coverage North of declination -30 degree", "Saturation 12-14 mag". | MocServer record; the MAST PS1 page. **Tiles unchecked: CDS down.** | §22.7 |
| **DESI Legacy Surveys DR10 / DR11 colour**: order 11, PNG, ODbL, sky fraction 0.673 and 0.760, released 2026-07-19 and 2026-10-16, CDS only. legacysurvey.org: "Images are licensed under a Creative Commons Attribution 4.0 International License"; the credit is to stay "unaltered as 'Legacy Surveys / D. Lang (Perimeter Institute)'". | MocServer records; legacysurvey.org acknowledgment page. **Tiles unchecked: CDS down.** | §22.7 |
| Mellinger colour: "All rights reserved". DECaPS DR2: sky fraction 0.066. HST PHAT: M31 only, order 14. Spitzer colour: sky fraction 0.012. AllWISE and unWISE colour: order 8. | MocServer records. | §22.7 (excluded) |
| HiPS pixel scale s_k = √(4π / (12 · 4^(k+9))) rad for 512-px tiles (HEALPix has 12 N_side² equal-area pixels; a tile at order k holds 2⁹ × 2⁹ pixels at N_side = 2^(k+9)). It matches the published scales of SPHEREx at order 5 (0.0035786°) and 2MASS at order 9 (2.236 × 10⁻⁴°). | Computed; compared with both `properties` files. | §22.10 |
| Object sizes and magnitudes | the committed `nebulae` (697 records) and `galaxies` (11,449) tiles: M42 90′ × 60′, the Crab 8′ × 4′, M31 177.8′ × 69.7′ (PA 35°), M51 13.7′ × 11.7′, the LMC 646′ × 550′, the SMC 299.9′ × 179.9′. | §22.10 |

### 22.3 Slice 0: credits shown once

#### 22.3.1 What repeats today

Credit strings of the manifests, as they reach `creditItems` (which de-duplicates only identical strings):

| Dataset | Credit | Shared parts inside it |
|---|---|---|
| `bh-curated` | "Credit: ESA/Gaia/DPAC" | Gaia |
| `galaxies`, `smbh-curated` | "Credits: Mattia Verga … OpenNGC; distances: Cosmicflows-4 (Tully et al. 2023), Extragalactic Distance Database" (identical, so already shown once) | OpenNGC, CF4 |
| `hr23-clusters` | "Hunt & Reffert 2024, from Gaia DR3 (Credit: ESA/Gaia/DPAC)" | Gaia |
| `nea-exoplanets` | "NASA Exoplanet Archive; Gaia DR3 values: Credit: ESA/Gaia/DPAC" | Gaia |
| `nebulae` | "Credits: Mattia Verga …; PN distances (Chornay & Walton 2021, Gaia EDR3) and HII-region distances (Shen et al. 2025, Gaia DR3): Credit: ESA/Gaia/DPAC" | OpenNGC, Gaia |
| star layer (`starCreditItem`) | "Stars: Gaia DR3 · Credit: ESA/Gaia/DPAC · CC BY-NC 3.0 IGO" | Gaia |
| `MW_CREDIT` | "Milky Way glow: NASA/GSFC Scientific Visualization Studio · Gaia DR2: ESA/Gaia/DPAC" | Gaia |

With everything on screen, "ESA/Gaia/DPAC" appears up to five times and OpenNGC twice. The rewind's `rewindCreditItems` has the
same repeats for the Pleiades, the clusters and the galaxies.

#### 22.3.2 The change

- `scene3d-registry.js` gains `CREDIT_PARTS`: `{ [dataset]: { own: '<text without the shared part>', shared: ['gaia', 'openngc', 'cf4'] } }`,
  and `SHARED_CREDITS`, with one text and licence for each shared part:
  - Gaia: "Gaia: Credit: ESA/Gaia/DPAC (CC BY-NC 3.0 IGO)";
  - OpenNGC: "OpenNGC (Mattia Verga), CC BY-SA 4.0";
  - CF4: "Cosmicflows-4 (Tully et al. 2023), EDD terms".
  The exact wording is settled in the slice and kept verbatim where a licence requires it. "Credit: ESA/Gaia/DPAC" is ESA's form.
- `creditItems` (3D) and `creditsFor` (rewind) emit each dataset's own part, then each shared part once, in a fixed
  order. The star layer and the Milky Way glow name their own part ("Stars: Gaia DR3"; "Milky Way glow: NASA/GSFC SVS,
  from Gaia DR2") and add `gaia` to the shared set. A licence that differs between datasets stays in the dataset's own
  part. For example, the nebulae's Gaia-based distances keep their CC BY-NC 3.0 IGO note: the shared Gaia part carries
  the same licence, so nothing is lost.
- A dataset missing from `CREDIT_PARTS` falls back to its manifest text unchanged, so a new dataset is never uncredited.
- `credits.test.mjs` (new) reads every `frontend/data/objects/*/manifest.json` and `rewind-dso.json`'s `credit` map. For
  each, every name of the form `Name et al. YYYY`, every `X/Y/Z` organisation and every survey name in the manifest
  credit must be covered by its `own` part or one of its shared parts. Otherwise the test fails, naming the dataset, so
  an edited manifest cannot silently lose a credit.
- Target: one line at 1280 px with the usual Orion set (stars, clusters, nebulae), and at most two lines with every
  dataset on screen. Measured at 375, 768 and 1280 px before and after (§22.14).

#### 22.3.3 §19.15's "payload, not drawn" issue

The 3D view counts the payload (`datasetCounts(scene.store, { skyScope: true })`), so a dataset that is loaded but
not drawn is still credited. The rewind already counts drawn records. Removing the repeats does not make this trivial.
"Drawn" changes every frame during a flight, so the footer would flicker unless it were debounced and held for a
minimum time, and that is a feature of its own. Recommendation: leave it (Q6).

### 22.4 Lensing: where it is computed

#### 22.4.1 Why not a post-process pass

A screen-space pass would copy the finished scene into a texture and resample it around each lens. It was rejected
because:
- it has **no per-source distance**: the pass has no depth buffer for points, billboards or the sky, so it would have to
  treat everything behind one depth cut as being at one distance. A star 10 pc behind Gaia BH1 and a galaxy 10 Mpc behind
  it need different D_ds/D_s;
- it **cannot see off-screen sources**: an image of a source just outside the viewport would be a hole;
- it needs a **render target** the LDR path does not have (`supportsHdr` false), so weak GPUs would lose it first;
- it would bend the lens's own host and companion (D_ds ≈ 0), which must not bend.

Each layer instead applies the same lens model in its own shader, with the distances it knows.

#### 22.4.2 One lens model, three uses

Each frame, the CPU sends up to `MAX_LENSES = 4` active lenses as uniforms: the direction l̂ from the eye, D_d, the
drawn θ_E at infinity (θ_E∞ = √(2 r_s,drawn/D_d), in radians), the strong-field radius θ_c = 2·b_crit/D_d, the taper
(inner and outer radius, or none) and a mode (real, illustrative or capped).

For a source at distance D_s along a direction near l̂:

- **ratio** ρ_s = D_ds/D_s, where D_ds = |r_s − r_l| if the source is behind the lens plane (dot(r_s − r_l, l̂) > 0), and
  ρ_s = 0 otherwise. In the scene's flat space, the angular-diameter distances of N&B eq. 13 are the Euclidean
  distances between the placed positions. For extragalactic sources these are the catalogue distances the galaxies
  are drawn at (§18.4). This is the same approximation the placement makes, not a new one;
- **Einstein radius for that source** θ_E = θ_E∞ · √ρ_s (N&B eq. 21 with D_ds/D_s = ρ_s);
- the deflection rotates the direction on the unit sphere, about the axis l̂ × n, so it stays correct at the
  tens-of-degrees θ_E that Gaia BH1 reaches close in (§22.5.4). There is no flat-screen small-angle step.

The layers:

| Layer | Map | Distance of the sources | Notes |
|---|---|---|---|
| Stars (`STAR_VS`, also `_drawDynStars`) | **forward**: β (the star's true offset from l̂) → the two image angles θ±, each with its flux × \|μ±\| | each star's own (`rel` after §21.6.2 motion) | A second draw of the same buffer, made only while a lens is active, places the θ− images. Images with θ < θ_c are dropped, because the illustrative ring covers them. Each star uses the lens with the largest θ_E/\|β\|. |
| Milky Way glow (`SKY_FS`) | **inverse**: pixel direction θ → source direction β = θ − α(θ) | infinity (ρ = 1) | Only black holes inside the Milky Way bend it (bh-curated, and Sgr A\*). For an extragalactic black hole the glow is foreground. |
| Cluster, nebula and galaxy billboards (`BB_FS`, `NEBULA_FS`, `GALAXY_FS`), and image billboards (§22.9) | **inverse**: the fragment samples its own pattern or texture at uv' = v_uv + J·(p_β − p_θ) | each item's own: a per-vertex ρ attribute | J = ∂uv/∂(screen) comes from `dFdx`/`dFdy`, which is exact for the affine NDC quads of nebulae and galaxies. For camera-facing cluster quads it is first order; a test bounds the error (§22.12). The quad grows by θ_E on every side, and a second quad covers the inner-image disc of radius θ_E around the lens, whenever the lens lies within its grown bounds. |

Several lenses: the inverse maps sum the deflections of the active lenses (the single-plane approximation of N&B
eq. 10). The forward star map uses one lens per star. These agree when the lenses are more than about 6 θ_E apart; no
two catalogued black holes are ever that close on screen with a sizeable θ_E. A test still checks the sum, and the card
says nothing about multiple lenses.

#### 22.4.3 Moving stars

`STAR_VS` already computes `rel = a_pos + a_vel·u_dtYears − u_eye` (§21.6.2). The lens step uses that `rel`, so every
moving star is bent at its position on the clock's date with no CPU work. The lens uniforms come from the same
`framePos` the marker uses. A hosted black hole on an animated orbit (§20.3) therefore moves its lens with its marker.
The CPU updates ≤ 4 × 2 vec4 per frame.

### 22.5 Lensing: the physics drawn

#### 22.5.1 The formulas

With r_s = 2GM/c² (N&B eq. 8) and m = GM/c² = r_s/2:

- **Einstein radius** (N&B eq. 21): θ_E = √(2 r_s · D_ds/(D_d D_s)). For a source at infinity, θ_E∞ = √(2 r_s/D_d).
- **Point-lens images and magnifications** (N&B eqs. 23, 24, 27): θ± = ½(β ± √(β² + 4θ_E²)), and
  μ± = [u² + 2]/[2u√(u² + 4)] ± ½, with u = β/θ_E. A star's drawn flux is multiplied by |μ±|. This is the point-source
  limit, clamped at μ = 10⁴ only for numerical safety: the tonemap saturates long before that, so the clamp never shows.
- **Extended sources (the glow, the billboards):** brightness is conserved (N&B §2.1.5, Liouville), so the inverse map
  only resamples. Magnification shows up as stretched area, with no brightness change.
- **Unit test of the scale:** 1 M☉ at D = 10 kpc gives 0.90 mas, as in N&B eq. 22.

#### 22.5.2 Beyond first order

The first-order deflection 4m/b becomes less accurate as the ray passes closer. Keeton & Petters (eqs. 24–25) give
α̂(b) = 4(m/b) + (15π/4)(m/b)² + (128/3)(m/b)³ + …, so the second-order term is (15π/16)(m/b) of the first.

- The renderer uses the series **through A3**, for **b ≥ 2 b_crit**, where b_crit = 3√3 m = 2.598 r_s, the shadow
  radius.
- At b = 2 b_crit, m/b = 0.0962. The terms are 0.385, 0.109, 0.038; the dropped A4 and A5 terms are 0.0146 and 0.0059.
  Truncating after A3 therefore errs by 3.7 % of the sum through A5, at the inner limit, and less further out.
- Inside 2 b_crit, the bending is held at its value at 2 b_crit, scaled by (2 b_crit/b), and covered by the
  illustrative shadow and photon ring of §17.9 (`LENS_FS`, unchanged apart from removing the halo).
- The images then come from solving β = θ − α(θ) for the series α (N&B eq. 14):
  - **forward (stars):** start from the point-lens θ± and take two Newton steps. dβ/dθ = 1 − α′(θ) gives μ = (θ/β)/(dβ/dθ) (N&B eq. 26);
  - **inverse:** direct.

Where it matters:

| Where | b_E / b_crit | Second-order term |
|---|---|---|
| Gaia BH1 at 5,680 km (shadow 9 px) | 20 | 7.4 % |
| Gaia BH1 at 1,000 km | 8.4 | 17.5 % |
| Gaia BH1 at 383 km (the weak-field limit) | 2.0 | 28 % |

So the higher orders are visible, and kept.

#### 22.5.3 True scale against enlarged

`lensingItems` already gives each black hole truePx (its shadow at true size), px (drawn) and factor N = px/truePx
(§17.9, §19.3.3). Phase 7 adds `thetaE` (drawn θ_E∞ in px), `taper` and `mode`:

| Mode | When | Bending |
|---|---|---|
| **real** | N = 1: truePx ≥ 9 and not capped | θ_E from the true mass and distances, **no taper**: the whole screen bends, as it would. Tier `inferred`. |
| **enlarged** | N > 1, not capped | **As seen from N times closer**, which is the same as scaling the mass by N: θ_E,drawn = √N · θ_E,true (θ_E ∝ D_d^(−½) at a fixed mass; eq. 21). Equivalently θ_E,px = √(2 · px · P / 2.598), with P = pxPerRad. This is continuous at N = 1. Tapered by 1 − smoothstep(3 θ_E, 6 θ_E, θ). Illustrative. |
| **capped** | an SMBH against its galaxy, px = capPx ≥ 1.5 | As enlarged, but the taper ends at min(6 θ_E, 4·px), so the bending stays inside the look's own quad, which §19.3.3 already keeps within a fifth of the galaxy. Illustrative. |
| **marker-only** | capped below 1.5 px | **None.** The marker is unchanged (`lensVisible`). |

With P = 1000 (an 800 px tall canvas at about a 44° field), a 9 px shadow always has θ_E = √(2 · 9 · 1000/2.598) = 83 px,
whatever the mass. In the system frame (60° field, P = 400/tan 30° = 693) it is 69 px.

| Black hole, place | truePx | Mode | θ_E drawn |
|---|---|---|---|
| Sgr A\* from the Sun (8277 pc, P = 1000) | θ_E,true = 9.97 × 10⁻⁶ rad = 2.06″ = 0.010 px; shadow 1.3 × 10⁻⁷ px | enlarged (×7 × 10⁷), never capped (§19.3.3) | 83 px, fading out to 500 px. **This changes the Galactic Centre view**: intended, listed in §22.14 |
| Sgr A\* within 24.5 AU (P = 1000) | ≥ 9 px | real | ≥ 83 px; b_E/b_crit = 9.3 |
| M87\* from afar (16.77 Mpc, outside M87) | θ_E,true = 1.78″; shadow 9.6 × 10⁻¹¹ rad | capped (×N, ≤ 5 % of M87's drawn semi-major axis) or marker-only | inside the look's quad |
| M87\* within 0.179 pc (P = 1000) | ≥ 9 px | real | ≥ 83 px. At 0.01 pc (the galaxy frame's range minimum): shadow 161 px, θ_E = 0.352 rad = 352 px, b_E/b_crit = 2.18 |
| M31\*, M32\* from the Sun | — | marker-only (§19.3.3: M31's drawn semi-major axis is about 20 px, so capPx ≈ 1) | none |
| Gaia BH1, approaching in its `system` frame | < 9 px beyond 5,680 km | enlarged | 69 px (fixed by the 9 px floor), fading out to 6 θ_E |
| Gaia BH1 within 5,680 km (P = 693) | ≥ 9 px | real | 69 px at 5,680 km; 165 px (0.238 rad) at 1,000 km; 267 px (0.385 rad) at 383 km |

**What the user sees at Gaia BH1.** On the approach, the 9 px enlarged look has a 69 px illustrative Einstein zone
fading out by about 420 px. The card says "Drawn enlarged ×N". At 5,680 km the factor reaches 1, and the bending
switches from tapered to untapered, with the same θ_E.

From there in, the lensing is real:
- the star field forms an Einstein ring;
- stars within about θ_E of the line of sight show two images, each brightened;
- the Milky Way glow is stretched into arcs;
- the companion star (0.93 M☉, catalogue orbit) is bent only when it is behind, and then with its own ρ_s ≈ 1 (D_d ≪ D_s).

The card gains a *Lensing* row. Inside 383 km (13.5 r_s, where b_E = 2 b_crit), the Einstein zone lies within the
strong-field radius θ_c and the illustrative ring covers it. The system frame allows 150 km, where the shadow is
341 px.

#### 22.5.4 What the pass cannot do

- **No strong-field images.** Higher-order images near the photon ring (b < 2 b_crit) are not traced; the illustrative
  ring stands in for them.
- **No finite-source caustics.** Stars are points with a clamped μ.
- **No time delay, no microlensing light curves.**
- **No bending of foreground objects.** This is correct physics, not a limitation: ρ_s = 0 in front of the lens.
- **Opaque things in the shader only:** the 3D spheres (bodies) and markers are drawn after the lens and are not bent.
  Inside the system frame, a planet behind a stellar black hole is not bent. The card says nothing about this: no
  catalogued black hole has a planet.
- The glow has **no depth**: it is bent as if at infinity. That is exact for the real modes, where D_d ≪ D_s. For the
  illustrative enlarged Sgr A\* seen from the Sun, it treats bulge light in front of Sgr A\* as behind it, which the
  enlargement already makes illustrative.

### 22.6 Lensing: cost and fallback

Per-frame work:
- **Stars:** about 40 extra ALU operations per vertex. The second draw happens only while some lens has θ_E ≥ 0.5 px.
  A 50,000-star cone is a second 50,000-point draw;
- **Sky glow and billboards:** about 30 operations per fragment, plus one texture fetch at the deflected uv, only
  where a lens is within reach (a uniform early-out against the taper radius, or nothing in the real mode);
- **CPU:** ≤ 4 lens structs.

Budget, at 1280 × 800, headed, in a foreground tab, with real-time rAF on the development machine:
- lensing on adds at most **+1.0 ms to the mean** and **+2.0 ms to the p95**, compared with off;
- it adds no frame over 33 ms that was not there before.

These are measured at Sgr A\* (enlarged) and Gaia BH1 (real), with the clock at 10 yr/s.

Fallback:
- **No new GPU feature.** Lensing needs WebGL2's `dFdx`/`dFdy` (core) and uniforms only. It runs on the LDR path
  (no `EXT_color_buffer_float`) unchanged.
- **Weak GPU.** If the mean frame time with a lens active is above 20 ms, and above 1.5 × its value just before the lens
  became active, over 3 s, lensing switches to the **§17.9 look without bending**, halo included, and says so once in
  the HUD ("lensing simplified for this device"). It does not switch back during the session.
- `?lens=0` forces the fallback, for the checks and for users.
- Software rendering (Chromium `--disable-gpu`, SwiftShader) is the forced weak-GPU check (§22.14).

### 22.7 Real images: the survey and the licence rule

#### 22.7.1 Candidates

| Survey | Band | Order (scale) | Sky | Hosts | Licence of the HiPS / of the data | Fit |
|---|---|---|---|---|---|---|
| **DSS2 colour** | optical (B, R; G their mean) | 9 (0.805″) | 1.0 (11 Galactic-plane fields red only) | IRSA, ESA, MAST S3, CASDA, CDS, CDS-bis (4 up today) | ODbL-1.0 / **CC BY-NC-SA 4.0** (MAST) | Optical, like the procedural looks; resolves the Crab (8′ → 596 px) and M51; the most hosts. |
| 2MASS colour | near-IR J, H, Ks | 9 (0.805″) | 1.0 | CDS, CDS-bis, IRSA | ODbL-1.0 / public (IRSA) | No NC. Emission nebulae are faint in the near-IR, and galaxies show mostly their bulge. |
| SPHEREx DR1 cube | 0.75–5.0 µm, 102 frames | 5 (12.88″) | 1.0 | IRSA only | none stated / NASA public, "any purpose" for the web images | The project's own mission, the cleanest licence, already shown in the 2D view. But it is greyscale per frame (a three-frame composite needs three fetches per tile), too coarse below about 20′ (M51 is 64 px across), and served by one host. |
| SPHEREx QR2 colour | 6 bands composited by CDS | 7 (3.22″) | — (unchecked) | CDS only | none stated / "Courtesy NASA/JPL-Caltech" | Down today; one host. |
| SDSS9 colour | g, r, i | 10 (0.403″) | 0.356 | CDS, CDS-bis, IRSA, ESA | ODbL / CC BY | No Crab, LMC or SMC. |
| Pan-STARRS DR1 colour | g, z | 11 (0.201″) | 0.781 (Dec > −30°) | CDS only | ODbL / not stated on the PS1 page | No LMC or SMC; saturates at 12–14 mag; one host, down today. |
| DESI Legacy DR10/DR11 | g, r, z | 11 | 0.673 / 0.760 | CDS only | ODbL / CC BY 4.0 | Avoids the Galactic plane (no M42, no Crab); one host, down today. |
| Mellinger, DECaPS, PHAT, Spitzer, WISE | — | — | — | — | — | Excluded: all rights reserved, or small coverage, or too coarse. |

**Recommendation (Q3): DSS2 colour** for every image this phase. It is the only candidate that is optical, whole-sky,
fine enough for the small showcase objects, and served by more than two hosts. Its NC-SA terms fall under the licence
rule below. If the rule is rejected, the fallback is **2MASS colour** (same order, ODbL, no NC), at the cost of weaker
nebulae. SPHEREx, as an infrared alternative image, is a later item.

#### 22.7.2 One licence rule for NC terms (revises §17.6.4)

§17.6.4 excluded DSS because "NC blocks any later commercial use", and §18.18 item 1 then accepted Gaia DR3's
CC BY-NC 3.0 IGO by treating Space Maps as non-commercial education, labelling everything and listing Gaia under
LICENSE's "Before any commercial use". Those are two rules for the same situation. The single rule:

> A source whose terms forbid commercial use (NC) is accepted while Space Maps is non-commercial education, if it is
> credited wherever it is shown, labelled in the card or credits with its licence, recorded in `LICENSE.md`, and listed
> under LICENSE's "Before any commercial use". Any commercial use first needs either the rights-holder's permission or
> the removal of every source on that list.

Under this rule DSS2 is accepted, Gaia stays accepted, and EDD's "research and education" terms (§18.18) are in the same
list.

#### 22.7.3 What share-alike and ODbL oblige here

**CC BY-NC-SA 4.0 (DSS):**
- **Tiles the proxy caches and serves unchanged** are copies, not Adapted Material (§1 of the licence). The obligation
  is attribution plus the licence notice, which the credit item (§22.11.2) and `LICENSE.md` give.
- **A render of the 3D view with a DSS image in it** (a frame, a screenshot) combines and transforms the image. It is
  Adapted Material, so if Space Maps shares one, for example in the README or a talk, §3(b) applies: it must be offered
  under CC BY-NC-SA 4.0 or a compatible licence, with the credit. `LICENSE.md` says so for any committed screenshot.
- **The code that displays the image** is not derived from the image. Share-alike does not reach it, and the MIT
  licence of the code is unchanged.

**ODbL 1.0 (the CDS HiPS database):**
- Showing tiles is a public use of the database. It needs **attribution**: "contains information from the DSS2 colour
  HiPS (CDS), made available under the ODbL".
- The proxy's cache is an **extract**, not an adapted database: the tiles are unchanged. If that cache is ever
  published, it is offered under the ODbL. A **produced work** (a render) needs the same notice.
- If we ever adapt the database (for example, store re-encoded tiles), that adaptation must be offered under the ODbL.
  This design re-encodes nothing.

§17.6.4 gets a "Phase 7 change" note: DSS is accepted under this rule, with its notice text. The press-image route
(ESA/Hubble, CC BY 4.0, per-image registration) stays a possible later item.

### 22.8 Real images: delivery

#### 22.8.1 Options weighed

| | Runtime proxy (recommended) | Direct browser fetch | Shipped cutouts |
|---|---|---|---|
| Licence | serves unchanged tiles; notice in credits | the same | NC-SA files committed to a public repository; allowed, but every file is a redistributed copy |
| Reliability | 6 hosts tried in order; cache survives an outage | 6 hosts tried by the client (all send `ACAO: *`), with no cache across users | none needed at runtime |
| Privacy | users' browsers talk only to Space Maps | every user's IP goes to IRSA, ESA, AWS, CSIRO and CDS | none |
| Repository size | 0 | 0 | 469 objects × 5 tiles × ~65 KB ≈ 150 MB as tiles, or ≈ 47 MB as one 512 px JPEG each: against "never commit large downloads" |
| Cold cost | ≈ 1 s per tile from IRSA today (0.89–1.09 s), 4 in parallel, so 1–3 s per object with the procedural look meanwhile | the same, with no shared warm cache | none |
| Warm cost | a disk read | the browser cache only | none |

The proxy is the §17.17 pattern, with a host list tried in order, applied to tiles. **Recommendation (Q4): proxy.**

#### 22.8.2 The proxy

- **Route:** `GET /api/hips/{survey}/Norder{k}/Dir{d}/Npix{n}.{ext}`. It mirrors the HiPS path, so any HiPS client logic
  can point at it.
- **Allowlist:** `survey` comes from `config.HIPS_SURVEYS` (this phase: `dss2-color`), each with its host list, maximum
  order, tile format and release date. It is not an open proxy.
- **Validation:** k ≤ the survey's maximum order, 0 ≤ n < 12·4^k, d = 10000·⌊n/10000⌋, and ext is the survey's format.
  Anything else returns a 4xx; these are the only 4xx.
- **Hosts, in order:** IRSA, ESA, MAST S3, CASDA, CDS, CDS-bis. A host is skipped for 5 minutes after an upstream
  failure: a timeout of 8 s, a connection error, a 5xx, or a 404 or HTML body from a survey whose coverage is the whole
  sky. Today's CDS fails exactly this way, with a 404 "Page unavailable".
  `SPHEREX_HIPS_HOSTS_<SURVEY>` overrides the list; the environment override follows §17.17.
- **Response:** the upstream bytes unchanged, with the format's `Content-Type`, `Cache-Control: public, max-age=31536000,
  immutable` (the release date is part of the key), and `X-Hips-Host` naming the host.
  - **Every host failed:** `204 No Content` with `X-Upstream: unavailable`. Never a 5xx (§4.2); the client keeps the procedural look.
  - **Body checks:** a body that is not a JPEG/PNG (by magic bytes) counts as a failure.
- **Cache:**
  - `cache.put_bytes('hips', key_hash(survey, release, k, n), body)`, with no TTL: tiles are immutable per release.
  - A new `cache.prune(kind, max_bytes)` keeps the `hips` kind under `SPHEREX_HIPS_CACHE_MB` (default 256 MB), least
    recently used. A hit sets the file's atime and keeps its mtime; pruning orders by max(atime, mtime), so it works on
    `noatime` mounts too. Pruning runs at most once a minute, after a write. (As built: a small sidecar `.meta` beside each tile
    keeps the host and the fetch date, §22.17.)
  - Single-flight per key (the existing helper), so a burst of the same tile makes one upstream request.
- **Concurrency:** at most 6 upstream requests at a time per host.
- **Prewarm:** `prewarm.py` gains the tiles of the showcase objects (M42, M31, M51, the Crab, the LMC, the SMC, M33, M8,
  Centaurus A and NGC 253) at the desktop and phone orders. That is an estimated 70 tiles, about 4.5 MB at the measured 50–80 KB per tile.
- **No new dependency:** the proxy passes bytes through with `httpx` and never decodes. No Pillow.

### 22.9 Real images: projection

#### 22.9.1 Tiles as meshes

A HiPS tile at order k, index n (NESTED) is a curvilinear HEALPix quad holding 512 × 512 pixels.

- `hips-tiles.js` (new, pure) gives the sky direction of any point (x, y) ∈ [0, 1]² of a tile, from the HEALPix
  nested-to-(x, y, face) map and the face projection. It follows the tile pixel order of the HiPS standard.
- A fixture of directions for ~200 (k, n, x, y) samples, made once with the `hips` package's tile WCS
  (`uv run --with hips`, kept out of `pyproject.toml`), checks it to 0.05 tile pixels. The slice also checks the result
  visually against Aladin Lite on the 2D page.
- Each tile is drawn as an 8 × 8 grid of vertices, with texture coordinates linear in (x, y), plus a margin of 4 cells
  (half a tile) past every edge (the face formulas continued, uv from −0.5 to 1.5). The margin is drawn only for an image
  with a lens in reach; otherwise the same vertices are drawn through an index buffer of the inner 8 × 8 cells. A pixel is
  drawn by the tile whose texture holds its lensed source, handed over across a band of max(2 texels, 1.5 screen px) whose
  weights sum to 1 (§22.18). The direction of each
  vertex is exact; between vertices, the texture is interpolated over 64 tile pixels. A test bounds the error at cell
  centres against the exact direction: ≤ 0.5 tile px at the orders used.

#### 22.9.2 On the catalogue ellipse, exact from the Sun

The image is a photograph taken from the Earth, so it is placed where it is exact from there, and from the Sun: the
offset between them is nothing at these distances.

- Each vertex direction **n̂** (ICRS, unit) is extended from the Sun until it meets the object's **image plane**. That
  plane passes through the object's centre **C** (its placed position, heliocentric, in pc) with normal **Ĉ** (facing the Sun).
  The vertex is P = n̂ · |C| / (n̂ · Ĉ).
- From the Sun, the image therefore lies exactly on its sky position at any depth: this is a gnomonic projection onto
  the plane. Its outline seen from the Sun is the catalogue ellipse, because the clip below is the catalogue ellipse
  drawn in that plane. From the Sun it covers the same footprint as the procedural billboard.
- **Clip:** the fragment shader gets each vertex's coordinates in the plane (along the position angle's major and minor
  axes, in units of the semi-axes). It draws inside the ellipse, with a soft edge over the outer 10 %, so the image's
  footprint is the catalogue ellipse. Records without a PA are clipped by a circle of the major axis.
- The image billboard is drawn in the same pass slot as its kind's procedural billboard (§22.4.2, so it is lensed
  too), additively over a darkened procedural look. As the image fades, the procedural look comes back.

#### 22.9.3 Off-axis: the fade and when it is hidden

The plane is a guess about depth: the image is measured light, its depth placement is not. Seen from elsewhere, the
plane is foreshortened by cos ψ, where ψ is the angle at C between the directions to the Sun and to the camera. A flat
picture of a 3D object then looks increasingly wrong.

- **Normal view:** image alpha = 1 − smoothstep(10°, 30°, ψ). Foreshortening is 1.5 % at 10° and 13 % at 30°.
- **Hidden** when:
  - the camera is within 2 semi-major axes of C (inside or close, the plane is meaningless). Between 3 and 2 axes the
    alpha is multiplied by smoothstep(2, 3, distance / a), so an object the camera arrives at (3 a, `arrivePc`) shows its image;
  - the camera is behind the plane (n̂_camera · Ĉ < 0);
  - the object's on-screen semi-major axis is below 24 px.
- **Evidence view:** the image is shown only while the depth it lacks cannot show. An object of linear semi-major axis a
  seen at ψ moves its parts by up to a·sin ψ, which on screen is θ_a·sin ψ·P px, with θ_a its angular semi-major axis
  from the camera. The image is shown at full strength while that is ≤ 1 px and faded out by 2 px.
  - For M31 at P = 1000: θ_a = 0.026 rad, so the image stays up to ψ = 2.2°.
  - Within the Milky Way, at the Sun's neighbourhood, ψ is zero to the precision shown.

#### 22.9.4 Foreground stars

DSS images contain the Milky Way's foreground stars. From the Sun, each lies on top of the same star in the drawn layer.
Off-axis, the layer's stars move with their own parallax while the image's stay in the plane, so they double.

| Option | Effect | Cost |
|---|---|---|
| Mask by the ellipse | removes the field outside the object (most stars) | free; needed anyway |
| **Remove the drawn layer's foreground stars** | inside the footprint, the fragment samples a coarse mip (level 4, a 16 px blur) over a disc at each of the ≤ 64 brightest drawn stars, placed by their Sun-view direction and sized by magnitude. The drawn star layer is already foreground: its Gaia query keeps `parallax_over_error > 5` (`config.py`, §21.2), so the LMC's and M31's own stars (parallax ≈ 0) are never removed. | 64 uniforms, a loop on image fragments only |
| Brightness cut | DSS saturates both stars and galaxy cores, so a cut removes the cores too | rejected |
| Accept, with a card note | doubling once off-axis | free |

**Recommendation (Q5):** mask by the ellipse, remove the drawn layer's bright foreground stars, and add a card note for
the rest: "Contains foreground Milky Way stars; the brightest are removed".

As built (and revised on 2026-11-26, §22.18):
- disc radius 4 px × 10^(−0.2 (m − 8)) at order 5, clamped to 2–24 px;
- no disc for a star within 5 % of a semi-major axis of the centre: a Gaia source there is usually the object's own
  nucleus (M110's), and removing it left a blue dot;
- inside a disc the texture is min(level 0, mip 4 + 0.06). The blur can only take light out, and the 0.06 allowance
  keeps the plate's grain: a plain min clipped every grain above the local mean and left dark holes across M31.

Limits, which the browser check shows at M31 and the LMC:
- the drawn layer is a 3° cone, so the LMC (10.8°) is cleaned only near the cone's centre;
- faint stars remain as specks.

### 22.10 Real images: scope and cost

**Eligible** (a pure `imageEligible(rec)` in `hips-tiles.js`, from the record's own fields):
- nebulae with a major axis ≥ 10′: **250**. 175 of them are HII regions, most with no magnitude, so no
  surface-brightness cut is applied;
- galaxies with a major axis ≥ 5′ and a mean surface brightness ≤ 24 mag/arcsec²: **219** of 266. The surface
  brightness is m + 2.5 log₁₀(π a b), with a and b the semi-axes in arcseconds, computed from the record's magnitude (`render.mag`) and
  size. The cut drops the ultra-faint dwarfs (UMa II 29.7, Boötes III 29.5, Draco 26.9, the Sag dSph 25.6), whose DSS
  images are only foreground stars;
- clusters and black holes get no image.

**Order:** k = min(k_max, round(log₂(T · s₀ / A))). Here A is the major axis in arcseconds and s₀ = 412.2″ is the order-0
pixel scale, so the major axis spans T/√2 to T·√2 texture pixels. T = 512 on desktop and 256 on a phone (a viewport
≤ 768 css px wide or `navigator.deviceMemory` < 4).

| Object | Major axis | k (desktop) | Pixel | Major in px | Tile width |
|---|---|---|---|---|---|
| the Crab | 8′ | 9 (k_max) | 0.805″ | 596 | 6.9′ |
| M51 | 13.7′ | 8 | 1.61″ | 511 | 13.7′ |
| M42 | 90′ | 5 | 12.9″ | 419 | 110′ |
| M31 | 177.8′ | 4 | 25.8″ | 414 | 220′ |
| the SMC | 299.9′ | 4 | 25.8″ | 698 | 220′ |
| the LMC | 646′ | 2 | 103″ | 376 | 880′ |

- **Tiles per object:** those whose quad meets the ellipse. These are found by sampling the ellipse at the tile scale
  and collecting nested indices; this is exact for convex footprints, and a test compares it with astropy-healpix
  `cone_search_lonlat` on the bounding circle.
- **Limits:** at most **12 tiles**, otherwise one order lower. The cap applies only to objects larger than a cone
  (the LMC, SMC and M31 are handled by their order, not by the cone: the tile list comes from the ellipse, not from
  the 3D view's star cone).
- **Texture memory:** a tile is one 512² RGBA8 texture with mipmaps, 1.33 MiB, so a typical object (≤ 4–6 tiles) takes
  5–8 MiB.
  - **Desktop** budget: 96 MiB and **12 images**.
  - **Phone** budget: 24 MiB and **4 images**, at T = 256, so one order lower and about ¼ the tiles.
  - At 375 css px and a device pixel ratio of 3, a phone-order image that fills the screen is soft. This is accepted,
    and recorded in "Left rough" if it shows.
- **Which images are resident:** the eligible objects on screen with ≥ 24 px semi-major axis, ranked by on-screen size.
- **Loads:** at most 4 tile requests in flight from the client. Each is decoded with `createImageBitmap`, off the main
  thread, and uploaded at one `texImage2D` per frame.
  - An image appears only when **all** its tiles have loaded (no patchwork), and fades in over 400 ms.
  - A 204 or failed tile leaves the procedural look, and is retried after 60 s, at most 3 times per session.
- **Eviction:** least recently drawn, once over budget, with a 30 s grace period. An evicted image falls back to the
  procedural look.
- **Budget:** 12 resident images add at most **+2 ms to the mean and +3 ms to the p95**, compared with images off, at
  1280 × 800. Uploads cause no long task over 50 ms. `?images=0` turns images off.

### 22.11 Evidence and tiers of every new card row

#### 22.11.1 Rows

| Row | Shown when | Value | Tier | Evidence of the drawn thing |
|---|---|---|---|---|
| *Lensing* | a black hole in **real** mode | "Einstein radius X px (Y°) for sources far behind; bending drawn from the mass (GR, weak field to third order)" | `inferred` (catalogue mass + GR) | the bending is shown in the Evidence view |
| enlargement note (changed) | enlarged or capped | "Drawn enlarged ×N: its shadow would be X px and its Einstein ring Y px from here; the bending is drawn as seen from N times closer." | — (illustrative note) | the bending is hidden in the Evidence view |
| marker-only note | unchanged | §19.3.3 text | — | no bending |
| *Look* (changed) | every black hole | "illustrative: a shadow and a photon ring[, and an accretion disc]" (the halo is gone) | `illustrative` | hidden in the Evidence view |
| *Image* | an image is drawn | "DSS2 colour (B, R plates), order 9, 0.8″/px, via IRSA" | `measured` (light from the plates) | shown (Evidence: only within the 1 px rule of §22.9.3) |
| *Image placement* | an image is drawn | "a flat picture on a plane through the object facing the Sun: exact from the Sun, depth not measured" | `illustrative` | — |
| *Image date* | an image is drawn | "DSS plates (copyright 1976–2004, MAST); HiPS 2019-05-07; tiles fetched YYYY-MM-DD" | `catalogue` | — |
| foreground note | an image is drawn | "Contains foreground Milky Way stars; the brightest are removed." | — | — |

The years are the copyright years MAST lists for the DSS plates (1976–2004), not the plate epochs, which the HiPS does
not carry per tile. The fetch date is kept in the tile's sidecar meta (the mtime before that), sent in `X-Hips-Fetched`.

#### 22.11.2 Credits for images

While at least one image is drawn, `creditsFor`'s `extra` gets an item:
"Images: Digitized Sky Survey – STScI/NASA, colored & HEALPixed by CDS (HiPS 2019-05-07, via IRSA) · CC BY-NC-SA 4.0 ·
HiPS ODbL".

- The host shown is the one that answered most often.
- The full `obs_ack` of the DSS plates goes into `LICENSE.md` and the technical reference, not the footer.
- The item leaves with the last image.

### 22.12 Test plan

**Backend** (`uv run pytest`, offline):
- `test_hips.py` (new), with a stubbed client:
  - path validation (the order, n and Dir rules, an unknown survey, a bad extension);
  - host order;
  - CDS's 404 HTML counted as a failure;
  - skip for 5 minutes after a failure;
  - every host down → 204 with `X-Upstream`, never 5xx;
  - a non-image body rejected;
  - a cache hit makes no upstream request;
  - `prune` keeps the kind under its cap and removes the least recently used first;
  - single-flight;
  - the immutable `Cache-Control`.
- `test_prewarm.py` (extended): the showcase tile list for both orders.
- `test_objects_api.py`: `--check` on all eleven datasets, unchanged. No dataset changes this phase.

**Frontend** (`node --test frontend/tests/*.test.mjs`, which includes the rewind parity harness, unchanged):
- `credits.test.mjs` (new, §22.3.2):
  - every manifest's names are covered;
  - each shared part appears once with every dataset on;
  - an unknown dataset falls back;
  - the rewind's items for the Pleiades plus M31 show Gaia once.
- `lensing.test.mjs` (new, `lensing.js`, the JS reference of the shader maths):
  - 1 M☉ at 10 kpc gives 0.90 mas (N&B eq. 22);
  - μ(u = 1) = 1.34 (eq. 29), and |μ+| − |μ−| = 1 (from eq. 27);
  - forward then inverse returns β to 10⁻⁹;
  - series against first order at b = 2 b_crit, with the A2 and A3 terms as in §22.5.2;
  - Newton convergence;
  - ρ_s = 0 in front;
  - the enlargement rule's continuity at N = 1 and θ_E,px = √(2 · px · P/2.598);
  - the taper, and the capped taper ≤ 4·px;
  - rotation on the sphere against the flat formula for θ ≤ 1°;
  - perspective error of the cluster-quad J ≤ 0.5 px for a 20° quad.
- `scene3d-objects.test.mjs`:
  - `lensingItems` modes: real, enlarged, capped, marker-only;
  - Evidence returns only real lenses;
  - `thetaE` for the §22.5.3 rows (Sgr A\* from the Sun, Gaia BH1 at 5,680 and 1,000 km, M31\* marker-only).
- `hips-tiles.test.mjs` (new):
  - the direction fixture to 0.05 tile px;
  - the mesh error ≤ 0.5 tile px;
  - the order table of §22.10;
  - the tile cover against the fixture;
  - the image plane is exact from the Sun (a vertex projects back to its direction to 10⁻¹²);
  - the fade, hide and Evidence 1 px rules;
  - `imageEligible` counts of 250 and 219 over the committed tiles.
- `scene3d-images.test.mjs` (new): the resident set, the budget and eviction, all-tiles-before-show, retry limits, and the phone T.
- `scene3d-registry.test.mjs`: the new and changed rows and notes; the image credit item.
- `scene3d-renderer.test.mjs`:
  - the shader sources compile-check (existing harness);
  - the uniform layout of `MAX_LENSES`;
  - the second star draw only while a lens has θ_E ≥ 0.5 px;
  - `?lens=0` and `?images=0`.

**Browser-only check:** `frontend/dev/lens-check.html` (new) renders a synthetic star grid and a checker billboard
behind a lens with known θ_E. `readPixels` must agree with `lensing.js` to 1 px for the images and the checker edges,
on both the HDR and LDR paths.

### 22.13 Work split

One owner of `scene3d.js` and `scene3d-shaders.js` at a time: L2, then I3. No slice touches `rewind.js`; C0 touches only
`rewind-card.js` on the rewind side.

| Slice | Model | Files (exclusive) | Depends on |
|---|---|---|---|
| C0. Credits once | Sonnet | `scene3d-registry.js` (credit functions only), `rewind-card.js` (`rewindCreditItems`), `scene3d-main.js` (`refreshCredits`), `credits.test.mjs`, `scene3d-registry.test.mjs` (credit cases) | this design |
| L1. Lens maths and items | Sonnet, after C0 | `lensing.js` (new), `scene3d-objects.js` (`lensingItems` modes, `thetaE`, taper), `scene3d-registry.js` (Lensing row, notes, Look row), `lensing.test.mjs`, `scene3d-objects.test.mjs`, `scene3d-registry.test.mjs` (lens cases) | C0 |
| L2. Lens rendering | Sonnet, after L1 | `scene3d.js`, `scene3d-shaders.js` (STAR, SKY, BB, NEBULA, GALAXY, LENS), `scene3d-renderer.test.mjs`, `frontend/dev/lens-check.html` | L1 |
| H. HiPS proxy | Sonnet, in parallel with L1 and L2 | `backend/spherex_app/hips.py` (new), `main.py` (route), `config.py` (`HIPS_SURVEYS`), `cache.py` (`prune`), `backend/scripts/prewarm.py`, `frontend/dev/mock_server.py`, `test_hips.py`, `test_prewarm.py` | this design, Q3, Q4 |
| T. Tile maths | Sonnet, in parallel with L1 and L2 | `hips-tiles.js` (new), `frontend/dev/make_hips_fixture.py` (one-off, `uv run --with hips`), `frontend/tests/fixtures/hips/**`, `hips-tiles.test.mjs` | this design |
| I3. Image rendering | Sonnet, after L2, H and T | `scene3d-images.js` (new: loader, budget, eviction), `scene3d.js`, `scene3d-shaders.js` (IMAGE program, star mask), `scene3d-images.test.mjs`, `scene3d-renderer.test.mjs` (image cases) | L2, H, T |
| I4. Image cards and credits | Sonnet, after I3 | `scene3d-registry.js` (image rows, credit item), `scene3d-main.js` (image credit `extra`), `LICENSE`, `LICENSE.md` (new notice for DSS2 and ODbL), `scene3d-registry.test.mjs` (image cases) | I3, C0 |
| D. Docs, integration, review | me | this doc (§17.6.4 note, §18.16, implementation notes), `docs/technical-reference.md`, `README.md` | all |

Slices that share `scene3d-registry.js` (C0, L1, I4) run strictly one after the other.

After each slice, Haiku runs:
- `uv run pytest` (in `backend/`);
- `node --test frontend/tests/*.test.mjs`, which includes the rewind parity harness;
- `--check` on all eleven datasets (the seven `build_objects_*`, `build_rewind_dso`, `build_rewind_sky`,
  `build_rewind_stars`, `measure_ephem_de441`).

No build script changes this phase. The only new committed data is the HEALPix direction fixture (a few KB, with a
`SOURCE.json` naming the `hips` package version and the date).

Commits:
1. this design;
2. credits shown once;
3. lens maths and items;
4. lens rendering;
5. the HiPS proxy;
6. tile maths;
7. image rendering;
8. image cards, credits and licence files;
9. docs.

### 22.14 Browser checks

All checks are made on a fresh backend, in a headed Chromium on the real display, in a foreground tab with real-time
rAF, at 1280 × 800 unless stated. "Before" is `deb3dc2` on its own port. Frame times are given as mean and p95 over
10 s.

- **Credits:** the line at 375, 768 and 1280 px, before and after slice 0, at Orion (stars, clusters, nebulae) and at M31
  with every dataset on. In "Turn back the sky": the Pleiades card with M31 up.
- **M87\*:**
  - from afar: capped look, and the bending inside the look's quad;
  - close up, as near as the frames allow: real mode, θ_E and a stretched background of galaxies;
  - each with the clock at 10 yr/s, and the card in each mode.
- **Sgr A\*:**
  - from the Sun: enlarged, the 83 px illustrative zone and the bent glow. **This is an intended change of the Galactic
    Centre regression view**, recorded with screenshots before and after;
  - within 24 AU: real;
  - with the clock at 10 yr/s: the star field moves and stays bent, with no CPU spike in `scene.perf`.
- **Gaia BH1, down to true size:**
  - the approach in its `system` frame: enlarged, then at 5,680 km the switch to real with the same θ_E;
  - at 1,000 km (165 px θ_E, double star images);
  - at 383 km (the strong-field ring takes over), and at 150 km;
  - the card's rows throughout.
- **M31\* and M32\* from the Sun:** still markers, with no bending (and the marker-only note).
- **Images:** for M42, M31, M51, the Crab and the LMC:
  - from the Sun: registration against the drawn stars to ≤ 1 px at the image's centre and edge;
  - off-axis at ψ = 5°, 15°, 25° and 35°: through the fade to hidden;
  - with the camera inside 3 semi-major axes: hidden;
  - each also in the Evidence view (shown at the Sun, gone by the 2 px rule).
  - At M31 and the LMC, the foreground-star removal: before and after screenshots at the Sun, and off-axis at 15°.
- **Phone:** 375 × 812 with a device pixel ratio of 3 (emulated): the order drop, at most 4 images, and the M31 image
  softness.
- **Frame time,** images and lensing on against off:
  - at Sgr A\*, Gaia BH1 (real), and at M31 and Orion with images;
  - with the clock at 10 yr/s;
  - on the GPU and with `--disable-gpu` (SwiftShader, the forced weak GPU): the automatic lensing fallback and its HUD
    note;
  - with `?lens=0` and `?images=0`.
- **Image server down:**
  - IRSA, ESA, MAST, CASDA and CDS blocked (DevTools request blocking on the backend's hosts, via the env override in
    `mock_server.py`): 204s and the procedural look, with no console errors and no retry storm;
  - IRSA alone blocked: the next host answers, and `X-Hips-Host` shows it;
  - **a slow tile** (8 s delay on one host): no patchwork, then a fade-in, or the next host after the timeout.
- **Regression** (from the standing list):
  - TRAPPIST-1 with the clock playing;
  - Barnard's star at 1900 and 2100;
  - the Pleiades with its member highlight;
  - Orion;
  - the Galactic Centre (the intended change above);
  - M31;
  - M87 with the flight out into `cosmos`;
  - the LMC across 60/40 kpc;
  - the home view;
  - the rewind to 3000 BCE and back with one card opened;
  - the Evidence view at each patch;
  - the credits at 375, 768 and 1280 px.

  A Gaia upstream failure on both builds is reported as upstream, not as a regression.

### 22.15 Open questions

1. **Where lensing is computed.**
   - *Recommendation:* in each layer's own shader (§22.4):
     - a forward map for stars, at their own distances, moving for free;
     - an inverse map for the glow (at infinity) and the billboards (at their own distances);
     - no new render target, so it also works on the LDR path.
   - *Alternative:* one post-process pass over the finished frame. It is simpler to write, but it has one depth cut for
     everything, holes at the screen edge, and needs a float render target.
2. **Lensing of an enlarged black hole.**
   - *Recommendation:* draw it "as seen from N times closer" (θ_E ∝ √N), continuous with the real lensing at N = 1,
     tapered out by 6 θ_E, illustrative, and hidden in the Evidence view; confined to the look's quad when capped
     (§22.5.3).
   - This **changes the Galactic Centre view from the Sun**: Sgr A\* gets an 83 px illustrative Einstein zone that bends
     the glow out to about 500 px.
   - *Alternative:* no bending unless at true scale (the §17.9 look as today when enlarged). Lensing then appears only
     close in: within 24 AU of Sgr A\*, 0.18 pc of M87\* or 5,700 km of Gaia BH1.
3. **The image survey and the NC rule.**
   - *Recommendation:* DSS2 colour for every image, accepted under one NC rule shared with Gaia: non-commercial
     education, labelled, and listed under "Before any commercial use" (§22.7). This revises §17.6.4.
   - *Alternatives:*
     - 2MASS colour (ODbL, no NC, near-IR: weak nebulae);
     - SPHEREx DR1 (the project's mission, cleanest terms, but 12.9″, greyscale frames and one host), which could
       later become a second, infrared image.
4. **Delivery.**
   - *Recommendation:* a runtime proxy that passes tiles through, with 6 hosts, a 256 MB disk cache and a prewarmed
     showcase (§22.8).
   - *Alternatives:*
     - direct browser fetch (all hosts allow CORS, but it shares users' IPs and has no shared cache);
     - shipped cutouts (≈ 47 MB committed).
5. **Image scope and foreground stars.**
   - *Recommendation:*
     - nebulae ≥ 10′ and galaxies ≥ 5′ with a mean surface brightness ≤ 24 mag/arcsec² (469 objects);
     - 12 resident images on desktop and 4 on a phone;
     - a mask by the ellipse, removal of the drawn layer's ≤ 64 brightest foreground stars, and a card note
       (§22.9.4, §22.10).
   - *Alternatives:*
     - a hand-picked showcase list only (about 10 objects);
     - accepting the foreground stars with only a note.
6. **§19.15's "payload, not drawn" credits.**
   - *Recommendation:* leave it. Removing the repeats does not make it trivial, and counting what is drawn needs a
     debounced footer to avoid flicker during flights (§22.3.3).
   - *Alternative:* fix it in slice 0 with a 2 s hold.

### 22.16 Decisions at approval (2026-11-23)

The open questions of §22.15 were answered "continue with the recommendations". Each decision is folded into the
section named; where an earlier part of §22 says otherwise, this section wins.

1. **Lensing in each layer's own shader** (§22.4): a forward map for stars at their own distances, inverse maps for the
   glow (at infinity) and the billboards (at their own distances); no post-process pass, no new render target.
2. **Enlarged black holes bend "as seen from N times closer"** (§22.5.3): θ_E,drawn = √N · θ_E,true, tapered out between
   3 and 6 θ_E, illustrative, hidden in the Evidence view, confined to the look's 4·px quad when capped, none when
   marker-only. The Galactic Centre view from the Sun changes (an 83 px illustrative Einstein zone at P = 1000); this is
   an intended difference, recorded with screenshots.
3. **DSS2 colour** is the image survey, under the single NC rule of §22.7.2; §17.6.4's exclusion is revised. 2MASS colour
   stays the documented fallback if the rule is ever withdrawn; SPHEREx as a second, infrared image is a later item.
4. **Runtime proxy** `/api/hips/…` (§22.8): bytes passed through, six hosts in order, 256 MB disk cache, prewarmed
   showcase, never a 5xx.
5. **Image scope and foreground stars** (§22.9.4, §22.10): nebulae ≥ 10′ and galaxies ≥ 5′ with mean surface brightness
   ≤ 24 mag/arcsec² (469 objects); 12 resident images on desktop, 4 on a phone; the ellipse mask, removal of the drawn
   layer's ≤ 64 brightest foreground stars by a coarse-mip sample, and a card note.
6. **§19.15's "payload, not drawn" credits stay as they are** (§22.3.3).

### 22.17 Implementation notes (2026-11-23)

Built in the slices of §22.13, in this order:
- `0df6824`, slice 0: credits shown once (§22.3);
- `cc01541`: HiPS tile maths (`hips-tiles.js`);
- `72609ee`: the `/api/hips` proxy, its cache and prewarm;
- `57ec882`: the lens maths (`lensing.js`) and `lensingItems`;
- `05666f0`: lens rendering in every layer and the weak-GPU fallback;
- `a6e6d6c`: image billboards (`scene3d-images.js`);
- `bd845d0`: image cards, the credit and the licence files;
- a last commit with the enlargement-note fix from the browser checks, the documentation and these notes.

After each slice, both suites, the rewind parity harness and `--check` on every dataset were run. Final state:
- backend `uv run pytest`: 1128 passed, 20 skipped;
- `node --test frontend/tests/*.test.mjs`: 515 of 515, parity harness included (no new intended entries: the rewind
  draws neither images nor lensing);
- `--check` byte-identical on all 11 datasets. No dataset changed in this phase.

**What changed from the design**
- **The fetch date is in a sidecar** (§22.8.2, §22.11.1). Each cached tile has a small `.meta` file beside it with the
  host that served it and the fetch date. `X-Hips-Host` and `X-Hips-Fetched` come from it, and a tile cached without one
  answers `X-Hips-Host: cache`. LRU pruning orders by max(atime, mtime). A hit sets atime and keeps mtime, so a hit does
  not change the date shown.
- **Prewarm is 82 tiles**, not the estimated 70. That is the ten showcase objects at the desktop and phone orders
  (`prewarm.py --hips-list`).
- **Archive names in the credit and the Image row.** The text says "via IRSA" (also ESA, MAST, CASDA, CDS), not the
  hostname. The credit names the archive that served most of the drawn tiles.
- **The foreground-star mask is sized as an angle.** It is set at order 5 (`IMG_MASK_REF_ORDER`), not in pixels of the
  image's own order. The shader takes `min(level 0, mip 4)`, so removing a star can only darken. The first build sized
  the discs in pixels. On the order-2 Barnard's Loop image that made discs a degree across, inside which the blur lifted
  the sky to grey and stopped at the tile edge. In the Orion view this showed as a diagonal seam through M42. A test now
  checks that adjacent tiles agree along their shared edge.
- **The enlargement note** prints plain numbers between 0.1 and 1000 ("Drawn enlarged ×53: its shadow would be 0.17 px
  and its Einstein ring 13 px"), and powers of ten only outside that range ("×3e7"). Before, every factor was rounded to
  one significant figure ("×5e1").
- **Card image info** reaches the registry through the card context (`ctx.image`, only while the image's alpha > 0), not
  a module global.
- **Billboard growth for lensing** (L2) uses `lensGrowRect` on the existing quad. There is no separate lensed quad.
- **Phones** fetch the same 512 px tiles one order lower and upload them as 256 px textures (`IMG_PHONE.T`).

**Browser checks** (2026-11-23). Setup:
- this tree on :8021, and `deb3dc2` (before Phase 7) on :8022 in its own worktree, sharing the cache;
- a headed Chromium on the real Wayland display, AMD Radeon 780M through ANGLE;
- 1280 × 800 unless stated;
- frame times over 10 s, rAF mean / p95, with CPU and GPU (timer query) per frame.

- **Gaia BH1** (system frame):
  - enlarged down to about 6,000 km, real from 5,680 km;
  - θ_E 69 px at 5,680 km, 165 px at 1,000 km, 267 px at 383 km, 426 px at 150 km;
  - the Lensing and enlargement rows correct at each step.
- **M31\* and M32\*** from the Sun: marker-only, with nothing bent.
- **Sgr A\*:**
  - from the Sun, enlarged: θ_E 125 px at a field of view of 20°, and 83.2 px at 43.6° (the design's "83 px at
    P = 1000" holds at that field of view);
  - at 20 AU, real: θ_E 209 px (5.3°).
- **M87\*:**
  - from the Sun, marker-only at a field of view of 20°, and capped at 1° (θ_E 289 px);
  - flown in to 2 pc, real: θ_E 1142 px (1.4°).
- **Evidence view:** only real lenses bend; enlarged and capped ones show the marker.
- **SwiftShader** (software GL, about 110 ms frames): the fallback fired after 7.4 s headed, and after about 33 s in a
  headless run. In both, `#note` read "lensing simplified for this device" once, and the unbent §17.9 look with its halo
  came back.
- **Images:**
  - drawn from the Sun for M42 (with IC 434 and Barnard's Loop), M31, M51, the Crab and the LMC; no seam after the mask
    fix;
  - off-axis alpha 1 / 0.844 / 0.156 / 0 at ψ = 5 / 15 / 25 / 35°, matching the smoothstep to 1e-15;
  - hidden with the camera inside 3 semi-major axes, drawn at 3.1;
  - in the Evidence view, kept while the offset from the Sun's view is under about 1 px.
- **Phone** (375 × 812, dpr 3): `device` = {phone, T 256, 24 MiB, 4 images}; M31 at order 3 (desktop order 4),
  4 tiles, 5.59 MB.
- **Image server down** (fresh cache, dead host):
  - every `/api/hips` answer was 204 with `X-Upstream: unavailable`;
  - each tile was retried after 60 s, 8 requests in 70 s, with no storm;
  - the procedural galaxy stayed; no console errors.
  With a dead first host and IRSA second, the tiles came from IRSA and the credit said "via IRSA".
- **Credits:** each shared credit appears once; the image credit is last while an image is drawn. At Orion the footer is
  3.3 / 5.3 / 5.3 lines at 375 / 768 / 1280 px, against 8.3 before (OpenNGC repeated), with no overflow at any width.
- **Regression pass**, both builds at the coordinates of §22.14:
  - unchanged: TRAPPIST-1 (7 planets, uniform steps), Barnard's star (19.84′ at 1900, 14.55′ at 2100; the XHIP star,
    since Gaia's archive was down), the Pleiades (580 members highlighted), M87 to the cosmos frame, the LMC
    (galaxy → cosmos at 61 kpc, back at 39 kpc), the home views, the rewind (1 CE → 3000 BCE → today);
  - intended: Orion's images, Sgr A\*'s enlarged lens from the Sun, M31's image rows, the credits shown once.

**Frame times** (rAF mean / p95 ms, GPU ms):

| View | This tree | Before |
|---|---|---|
| Orion, 3 images, lensing on | 16.7 / 16.8, GPU 2.9 | 16.7 / 16.7, GPU 1.2 |
| Orion, `?lens=0` / `?images=0` / both off | 16.7, GPU 2.2 / 1.6 / 1.3 | — |
| Sgr A\* from the Sun, at 20 AU; Gaia BH1; M31 and M31 zoomed (on, off, `lens=0`, `images=0`) | all 16.7, GPU ≤ 2.3 | Sgr A\* 16.7, GPU 1.2; M31 16.8 / 18.7, GPU 0.8 |
| TRAPPIST-1 system | 18.0 / 19.3 | — |
| The Pleiades with members | 17.2 / 20.5 (CPU 8.8) | — |
| `index.html` (the sky map), two runs of 2 × 5 s | 64.0 / 500, 44.8 / 250; 53.6 / 367, 22.4 / 21 | 66.5 / 500, 64.2 / 500; 68.3 / 500, 61.3 / 500 |

`index.html` is dominated by its own loading in the first seconds on both builds; it is no slower in this tree.

**Left rough**
- **The fallback** needs a baseline of frames without a lens, so it fires after 7–33 s, not "about 3 s", on a device
  that is slow from the start.
- **Sgr A\*'s Einstein zone** scales with pixels per radian: 125 px at a field of view of 20° (83 px only at 43.6°).
- **M87\*** is marker-only from the Sun at ordinary fields of view, and shows its capped look only when zoomed to about 1°.
- **Image meshes are not grown for lensing.** A billboard image near a lens is bent inside its own rectangle, and its
  outer images can be clipped at the rectangle's edge.
- **No images in a system frame** (black-hole and exoplanet systems).
- **DSS2 cores saturate:** M42's Trapezium region is flat orange, and M31's bulge is white. Faint foreground stars stay.
- **The M31 card** may lag an image's fade-in by up to 1 s (the credits poll on the HUD tick).
- **The Python `hips` package** does not install on this Python. The tile layout is checked against real DSS2 stars
  instead (`cc01541`).
- **Not run:** the slow-host proxy check (§22.14, image server slow). The 3-attempt retry cap was not reached in
  the 70 s server-down run.
- **Gaia's ESA archive was intermittently down** ("ESDC Archives downtime") during the checks. This was upstream, not a
  regression. Star registration against Gaia stars, as opposed to XHIP, was seen only in some views.

### 22.18 Fixes after the browser tour (2026-11-26)

A headless tour of one object of every kind found six problems. Five are fixed; one is a data gap.

- **Orion's images became flat salmon discs once flown in** (M43 and the Running Man; M42 itself was hidden).
  - The discs are real: DSS2's tiles there are saturated, flat peach (checked by fetching the tiles).
  - The salmon was ours. The HDR path inverted the tonemap per channel (`invT3`), which stretched a saturated colour's
    red. The tonemap is a luminance curve, so the image is now inverted the same way: the luminance goes through `invT`
    and the hue is kept. Saturated cores now read as the plate's own peach (M42) and white (M31's bulge).
  - M42 was hidden because the camera arrives at 3 semi-major axes (`arrivePc`) and the image was hidden inside 3. It
    now fades out between 3 and 2 (§22.9.3).
- **M110's image was cut into a diamond when M31\* bent it.** The lens moved each pixel's source outside its tile, and
  clamp-to-edge sampling repeated the edge texel. Tile meshes now run half a tile past their edges under a lens, and a
  pixel is drawn by the tile holding its source, with a soft hand-off between tiles (§22.9.1). A first try with a quarter
  tile left an uncovered line along one edge: M31\*'s shift there is about a quarter of a tile. A shift larger than half a
  tile (an image right beside a lens) still leaves a gap. (Seen only with full lensing; the
  SwiftShader fallback hides it.) This also removes the "image meshes are not grown" item of §22.17 within a tile's
  own neighbours, but not past the image's outermost tiles.
- **Dark holes and a salmon fringe over M31; a blue dot on M110's nucleus.** The mask's discs were up to 40 px at
  order 5 (c Ori's covered 0.8 of the Running Man), and `min(t, blur)` darkened the sky's grain. Now: a 24 px cap, the
  0.06 grain allowance, and no disc on the nucleus (§22.9.4).
- **A raw HTML error page in the Gaia banner.** `archive.plain_snippet` turns an upstream error body into its
  `<title>` or its visible text, and the page strips any markup it is still given.
- **Stale help text:** "Stars stay at their catalogue epoch" (Phase 5) is now the Phase 6 behaviour.
- **A comet with "Visual mag 0.0":** SkyBoT's placeholder, now no magnitude (§21.19).
- **Not fixed: the Crab has no distance.** OpenNGC and Sharpless carry no distances for supernova remnants. A pinned
  SNR distance catalogue (for example Ranasinghe & Leahy 2023) would be a new dataset and needs its own design.

## 23. Spacetime curvature grid (2026-12-13, branch worktree-spacetime-curvature)

A checkbox on a pinned card, **Show spacetime curvature**, draws an illustrative grid around the selected compact body:
a star (or the Sun), planet, moon, dwarf planet, asteroid, comet, exoplanet or black hole. Clusters, nebulae and galaxies
get no checkbox, because they are not compact masses. The on/off state is saved in localStorage (`blink.scene3d.curvature`)
and follows the selection, so ticking it once shows the grid for whatever is selected next.

**What is drawn.** An embedding diagram: the equatorial slice of the curved space around a uniform sphere, lifted so that
distances along the sheet are the true radial distances. Outside the body it is Flamm's paraboloid,
z = z(R) + 2√r_s (√(r − r_s) − √(R − r_s)). Inside it is the interior Schwarzschild solution,
z = √(R³/r_s) (1 − √(1 − r_s r²/R³)). A black hole's sheet starts at its horizon. The shape is exact. The depth is
exaggerated so that the well is `depthTarget(r_s/R)` of the grid's radius: a log scale from 0.08 (r_s/R = 10⁻¹²) to 0.38,
so a white dwarf's well still looks deeper than the Sun's, and the Sun's deeper than Earth's. A well already that deep is
drawn at its true depth (a black hole: factor 1). The body rests in the bottom of the well (the bottom ring is R below its
centre). The sheet lies in the frame's x–y plane, so it looks level with the camera's up.

**Size.** The grid's radius is 20 R, or 0.35 × the camera's distance when that is larger. From far away (a Gaia star
kiloparsecs off) the grid is about 40° wide and its depth factor is very large; the card gives the factor.

**Masses (`massOf`).**

| Kind | Mass | Tier |
|---|---|---|
| Sun | 1 M☉ | measured |
| Star | the model's `massMsun` (FLAME, the archive record) | as given |
| Star without one | M ∝ L^(1/3.5), halved for a giant; 0.6 M☉ for a white dwarf | inferred |
| Planets, Moon, Pluto, Ceres, Eris, Haumea | JPL GM | measured |
| Other small bodies | from the radius and an assumed density (2000 kg/m³, comets 600) | illustrative |
| Exoplanet | `props.mass`, else `props.msini` (labelled minimum, with a note) | as given |
| Black hole | `props.mass` | as given |

**Card rows** (tier of the mass, except the depth): mass used, Schwarzschild radius, r_s/R, light bent at the edge
(2 r_s/R; none at a horizon), how much slower a surface clock runs (1 − √(1 − r_s/R), and seconds a year), and the
drawn depth factor (illustrative). The checkbox is disabled in the Evidence view, and the grid is not drawn there.

**Limits.** The grid is not lensed, and it has no depth test: a body's sphere hides the grid lines in front of it too.
Lines are 1 px GL_LINES, additive, like the orbits.

**Code.** `frontend/js/blink/spacetime.js` (pure maths, tested in `frontend/tests/spacetime.test.mjs`).
Renderer: `Scene3D._curveBody`, `_drawCurve` and `_curveCard`, and `setCurvature`. Card: `curvatureBlock` in
`scene3d-card.js`. Styles in `css/scene3d.css`. Help text in `scene3d.html`.

## 24. Object search

Status: **first slice implemented 2026-12-13.** Asked for on 2026-12-13: search for any object by name, rather than
the preset list, and go straight to it. Decided with the user: a picked result opens the **3D view with the object
selected**; planets, the Moon and named asteroids and comets are searchable; Sesame is asked **automatically as you
type**.

### 24.1 What answers

| Source | When | What it finds | Cost |
|---|---|---|---|
| Local index (`search.py`, `GET /api/search`) | 120 ms after a keystroke | every name and designation in `frontend/data/objects/*` (about 30,700 records, 143,000 keys), the 28 named XHIP stars, the Sun, Moon and planets | ~25 ms; built once in the background at startup (~1.6 s) |
| CDS Sesame with SIMBAD aliases (`catalogs.lookup_name`) | 450 ms, 3 or more characters | the exact name of any object SIMBAD knows | ~0.6 s; answers cached a day, misses an hour |
| IMCCE SsODNet quaero (`GET /api/search/remote`, with Sesame) | as Sesame | asteroids, comets, dwarf planets by name or designation (`q=<text>*`) | ~0.6 s; cached a day |
| SkyBoT resolver (`GET /api/search/place`) | when a small body is picked | where it is now, seen from the geocentre | 1–3 s; cached an hour |

Sesame answers one object, not a list, so it cannot suggest while a word is half typed: the local index does that.
Asked with the `I` option, Sesame lists every SIMBAD identifier. They are used three ways: an identifier that is
the exact key of a bundled record **within 3′ (stars) or 0.5° (others) of Sesame's position** returns that record
(`M 4` → `hr23:Collinder_302`, `eps Indi` → the NEA host `gdr3:6412…`); `Gaia DR3 n` and `HIP n` become star keys;
`NAME x` is the display name. The position check stops a catalogue's generic id from matching another object.

SsODNet's search also returns loose matches (`NGC 6543*` gives `2002 TK180`), spacecraft and exoplanets. A hit is
kept only if it is an asteroid, comet or dwarf planet of the Sun's system whose name, title or an alias (or a later
word of one) starts with what was typed. SsODNet lists a numbered asteroid also as 2×10⁷ + its number
(`20082332` for 82332 Las Vegas): the number is the smallest all-digit alias, less 2×10⁷ when above it.

### 24.2 Ranking

`norm` drops case, accents, spaces and punctuation and spells Greek letters and SIMBAD's abbreviations out
(`ε Indi`, `eps Indi`, `epsilon indi` are one key). Each record is indexed by its name, its designations and every
later word of them ("nebula" finds the Orion Nebula). Tiers: whole name or designation, start of the name, start of a
designation, start of a later word, then a substring (only when the others found too few). The first two tiers rank
as one, inside which **famous** objects lead: the Sun, Moon and planets, the named bright stars, every Messier object
and the 32 deep-sky objects the sky page labels (`rewind-dso.json`, whose labels are also added as names, so
"Galactic centre" finds Sgr A\*). So "orion" gives the Orion Nebula before UNGC's dwarf galaxy named Orion. Ties go
by kind, then magnitude.

In the box, local rows show first and remote rows join without repeating an id. A Sesame row whose name is exactly
what was typed moves to the top.

### 24.3 Rows

Each row: `id`, `kind`, `name`, `ra`, `dec` (degrees; a planet's geocentric place at the date, a small body's only
after `place`), `dist_pc`, `mag`, `source` (`catalogue`, `bright-stars`, `ephemeris`, `sesame`, `catalogue+sesame`,
`ssodnet`, `skybot`), `matched` (the name that matched when it is not the record's name), `host` (exoplanets) and
`select`: the ids the 3D view tries, in order. A Sesame star that is not a bundled record carries `pmra`, `pmdec`,
`epoch` and `plx`: the sky page carries it to the 2026.0 reference epoch, as `goName` already did. An exoplanet, or a
black hole in a binary, is placed at its host star.

### 24.4 Small bodies

A SsODNet row has no position. Picking it asks `/api/search/place?name=<number, or the comet's designation>`, which
asks SkyBoT's resolver for the geocentre at now (the 3D view's default date), and makes the id the way
`objects_live.skybot_record` does (`mp:<number>`, `comet:<designation>`, `mp:<name>` unnumbered). The 3D view's own
SkyBoT cone then contains the same record under the same id.

### 24.5 Opening the 3D view on it

The sky page opens `scene3d.html?ra&dec&name&sel=<id>&sel=<id>…`. The 3D page:

- passes `keep=<ids>` to `/api/objects` (and to its time re-queries), so the per-kind brightness cap (2,000) never
  drops the target: 1P/Halley at V 28 in a crowded ecliptic cone is still there;
- calls `Scene3D.selectTarget(ids)` after each load (bright stars, objects, Gaia stars). The first id it has is
  selected with its card pinned, and autopilot flies straight to it (unless the user already took control). A star key
  (or an archive alias of one) selects and flies to the star. A body whose Go there plan is `solar-scene` (planets,
  Moon, small bodies — and the Sun once the Solar system loads) first switches to the Solar system scene and flies
  there. A hosted record (an exoplanet, a black hole in a binary) flies via its host star into the system frame and
  then to the body (or selects and flies to its host star when not drawn in the galaxy frame);
- when both loads are over and none of the ids came, notes that the object is at the centre of the view but is not
  one of the objects drawn there.

A star selection and an active star autopilot both follow their key (including `hip:` → `gdr3:` deduplication) whenever
the star list is rebuilt, so a target selected or flown to from the objects or bright-star list survives the Gaia stars
arriving later.

### 24.6 Checks (2026-12-13, headless Chrome, warm cache)

| Typed | Row picked | 3D view |
|---|---|---|
| orion | Orion Nebula (`ongc:NGC1976`) | Stars scene, card pinned within 5 s, kept when the Gaia stars came |
| mars | Mars | Solar system scene, Mars's card |
| ceres | (1) Ceres (SsODNet; placed by SkyBoT) | Solar system scene, "1 Ceres" card with its osculating elements |
| trappist-1 e | TRAPPIST-1 e | the exoplanet's own card |
| Proxima Cen | Proxima Cen (NEA host) | selected, through its alias, as the XHIP star HIP 70890 |

### 24.7 Not done yet

- **A Sesame object the 3D view does not draw** (a star missing from the Gaia cone, a galaxy outside the bundled
  catalogues) gets only the centred view and the note; a labelled marker for it, selectable, is the next step.
- **A star known by an alias** is carded under the name of the star list's entry: Proxima Cen shows as "HIP 70890".
  The search's name could be passed through.
- **The Gaia cone keeps the brightest 20,000 stars**: a faint star searched by name can be cut. `/api/scene3d` has no
  `keep` yet.
- **Comets' common names** come from SsODNet's title ("1P/Halley", "C/1995 O1 (Hale-Bopp)"); a comet whose title has
  no nickname is listed by its designation only.
