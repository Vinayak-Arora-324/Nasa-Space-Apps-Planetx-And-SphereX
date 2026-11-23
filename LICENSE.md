# Third-party notices

The MIT licence in `LICENSE` covers the code. The data folders each have their own `LICENSE.md`; this file covers what the 3D view loads at run time and does not store in the repository.

## DSS2 colour sky images

The 3D view draws real pictures of galaxies and nebulae (the Digitized Sky Survey) on a flat plane at each object. The tile proxy (`/api/hips`) fetches the tiles from the CDS HiPS `CDS/P/DSS2/color` (release 2019-05-07) and caches them unchanged on disk. Nothing is re-encoded.

- **Credit:** Digitized Sky Survey - STScI/NASA, Colored & Healpixed by CDS.
- **Pictures:** the plates keep the data rights of their owners (copyright 1976-2004; <https://archive.stsci.edu/dss/copyright.html>). MAST releases the DSS under the Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International licence (CC BY-NC-SA 4.0, <https://creativecommons.org/licenses/by-nc-sa/4.0/>), which forbids for-profit use.
- **HiPS database:** contains information from the DSS2 colour HiPS (CDS), made available under the ODbL (Open Database Licence 1.0, <https://opendatacommons.org/licenses/odbl/1-0/>).

### Share-alike

- A render of the 3D view with a DSS image in it (a frame, a screenshot) is Adapted Material under CC BY-NC-SA 4.0 section 1. If it is shared, for example in the README, a talk or a committed screenshot, it must be offered under CC BY-NC-SA 4.0 or a compatible licence, with the credit above (section 3(b)).
- The proxy's cache is an unchanged extract of the CDS database. If it is ever published, it is offered under the ODbL. A produced work (a render) carries the ODbL notice above.
- The MIT licence of the code is unchanged: the code that displays the images is not derived from them.

### Non-commercial rule

DSS2 is accepted under the single rule for sources whose terms forbid commercial use (NC), the same as Gaia DR3 (CC BY-NC 3.0 IGO): Space Maps is a non-commercial educational project; the source is credited wherever it is shown, labelled with its licence in the card and the credits, recorded here, and listed under "Before any commercial use" in `LICENSE`. Any commercial use first needs STScI's and the plate owners' permission or the removal of the images (`?images=0` turns them off).

### Acknowledgement (`obs_ack` of the DSS2 colour HiPS)

Taken from the `properties` file of the HiPS at <https://irsa.ipac.caltech.edu/data/hips/CDS/DSS2/color/properties>, checked 2026-11-23.

> The Digitized Sky Surveys were produced at the Space Telescope Science Institute under U.S. Government grant NAG W-2166. The images of these surveys are based on photographic data obtained using the Oschin Schmidt Telescope on Palomar Mountain and the UK Schmidt Telescope. The plates were processed into the present compressed digital form with the permission of these institutions. The National Geographic Society - Palomar Observatory Sky Atlas (POSS-I) was made by the California Institute of Technology with grants from the National Geographic Society. The Second Palomar Observatory Sky Survey (POSS-II) was made by the California Institute of Technology with funds from the National Science Foundation, the National Geographic Society, the Sloan Foundation, the Samuel Oschin Foundation, and the Eastman Kodak Corporation. The Oschin Schmidt Telescope is operated by the California Institute of Technology and Palomar Observatory. The UK Schmidt Telescope was operated by the Royal Observatory Edinburgh, with funding from the UK Science and Engineering Research Council (later the UK Particle Physics and Astronomy Research Council), until 1988 June, and thereafter by the Anglo-Australian Observatory. The blue plates of the southern Sky Atlas and its Equatorial Extension (together known as the SERC-J), as well as the Equatorial Red (ER), and the Second Epoch [red] Survey (SES) were all taken with the UK Schmidt. Supplemental funding for sky-survey work at the ST ScI is provided by the European Southern Observatory.
