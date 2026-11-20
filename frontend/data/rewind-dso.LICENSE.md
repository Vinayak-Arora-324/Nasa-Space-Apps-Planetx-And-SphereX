# Licence and credits: rewind-dso.json

Applies to **`frontend/data/rewind-dso.json`**: the 32 deep-sky objects that "Turn back the sky" draws, each a full
record copied unchanged from one of Space Maps' built datasets (docs/object-framework.md, section 21.5), plus the
rewind's own display fields (label, marker type, zoom priority). Nothing is relicensed: every record keeps the terms
of the dataset it was copied from, named per dataset below and in the file's `credit` block. The full credits and
citations are in each dataset's own `LICENSE.md` under `frontend/data/objects/`.

## Terms, by dataset

- **galaxies** (11 records: the Magellanic Clouds, M31, M33, M51, M81, M82, M83, M87, M101, M104): OpenNGC-derived
  data under **CC BY-SA 4.0** (https://creativecommons.org/licenses/by-sa/4.0/), "Credits: Mattia Verga
  https://github.com/mattiaverga/OpenNGC" (release v20260501, commit `36cb178a`). The adopted distances of some records
  are Cosmicflows-4 (Tully et al. 2023, ApJ 944, 94), converted from distance moduli by Space Maps, used under the
  Extragalactic Distance Database's terms (https://edd.ifa.hawaii.edu/terms.php: use and sharing for research and
  education, with citation of Tully et al. 2009, AJ 138, 323 and of the catalogue; changed values must say so).
  Other values come from UNGC (Karachentsev et al. 2013) and McConnachie 2012 through VizieR, under VizieR's terms of
  use (https://cds.unistra.fr/vizier-org/licences_vizier.html).
- **nebulae** (10 records: M1, M8, M16, M17, M20, M27, M42, M57, the Carina Nebula and the Coalsack): OpenNGC-derived
  data under **CC BY-SA 4.0**, as above. The planetary-nebula distances (Chornay & Walton 2021, from Gaia EDR3
  parallaxes) and the HII-region distances that Shen et al. 2025 derive from Gaia DR3 are Gaia-derived values under
  **CC BY-NC 3.0 IGO** (https://creativecommons.org/licenses/by-nc/3.0/igo/), "Credit: ESA/Gaia/DPAC". They are not
  relicensed by CC BY-SA 4.0. Sharpless, Russeil and Shen et al. rows are used under VizieR's terms of use.
- **hr23-clusters** (10 records: M6, M7, M11, M13, M44, M45, the Hyades, the Double Cluster's two clusters and Omega
  Centauri): Hunt & Reffert 2024 (A&A 686, A42) as served by VizieR, under VizieR's terms of use. The values are
  derived from Gaia DR3 (Credit: ESA/Gaia/DPAC), whose data are under CC BY-NC 3.0 IGO (non-commercial use). Please
  cite Hunt & Reffert 2024, A&A 686, A42 (doi:10.26093/cds/vizier.36860042).
- **bh-curated** (1 record: Sagittarius A*, the Galactic centre): the values were read by hand from the papers named in
  the record's `src` fields (GRAVITY Collaboration 2022, Reid & Brunthaler 2020 and others, cited in the record); the
  seven black-hole companions' Gaia DR3 values elsewhere in that dataset are not in this file, but the dataset's terms
  are CC BY-NC 3.0 IGO, "Credit: ESA/Gaia/DPAC".
- **47 Tucanae**: its entry holds no record, only a direction read from the pinned OpenNGC snapshot (row NGC 104),
  under **CC BY-SA 4.0**, "Credits: Mattia Verga https://github.com/mattiaverga/OpenNGC".

The Gaia data are available under CC BY-NC 3.0 IGO (non-commercial use); ESA's terms ask for authorisation
(data.licences@esa.int) before commercial use. Space Maps is run as a non-commercial, educational project; see
"Before any commercial use" in the repository `LICENSE`.

## Code

The code that builds this file (`backend/scripts/build_rewind_dso.py`) and the rest of the repository are under the MIT
licence (see the repository `LICENSE`).
