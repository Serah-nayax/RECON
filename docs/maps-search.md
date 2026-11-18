# Maps search

Lists every place of a kind in an area, from Google Maps.

## Running a search

1. **What:** type one or more search terms (the active ICP suggests some).
2. **Where:** type a country, region, city or district, or **Draw area** on the map.
3. **Start search.** Places appear as they are found. A search can be paused, and resumes on its own after a restart.

## How it works: 2 steps

RECON cuts the area into squares and searches each one on Google Maps. Google shows at most about 120 results per search, so a busy square can hide places.

- **Step 1, quick list:** every square is searched once. The list is ready in a few minutes (Paris: about 2 minutes, around 60% of the final places) and can already be exported or sent to qualification.
- **Step 2, details:** in busy squares, Google cuts results off. RECON searches these squares again in smaller pieces, and again while they are still full. This takes longer, but finds the places step 1 could not see, including good prospects. It only adds places to the list.

Each term is also searched in the country's language (e.g. "salle d'arcade" in France). Only places inside the area are kept.

Total time depends on the size of the area and the number of search terms (Paris: about 7 minutes in total).

## Results

Every place found is stored. The list hides only places clearly unrelated to the search (a lawyer named "Arcade", for example). Sorting the rest is the qualification's job.

- **Excel / CSV:** download the list.
- **Qualify All:** asks which ICP to use, then sends the list to the Lead Qualifier.
- **Tigapo** badge: the place is already a Tigapo location (close by and same name). **Tigapo?** means same name but up to 1.5 km away: worth a check. A place at the same address with another name is not flagged (every shop of a mall shares the address). Nothing is hidden, and the Excel has a Tigapo column.
- Past searches stay on the page, with how long they took.
