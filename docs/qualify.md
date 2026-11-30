# Qualification and ICPs

The Lead Qualifier scores each lead against the **active ICP**. Before a batch starts, RECON asks which ICP to use.

## Running a batch

- **From Maps:** *Qualify All* on a search.
- **From a list:** upload a CSV or Excel file (a name, ideally a website), or paste a list.

There is no limit on the number of leads. A batch can be stopped and retried, and resumes on its own after a restart. Past batches are listed under the form, on the same page: open one to review its leads and download them.

## How a lead is scored

1. RECON reads the website (home and the most useful pages) and the Maps info.
2. The AI (Claude Haiku) checks which ICP signals the lead meets, each backed by a quote from the site.
3. RECON computes the score from these facts: **QUALIFY** (60+), **BORDERLINE** (40–59), **DISQUALIFY** (under 40).

Verdicts are stable: each lead gets 2 opinions, plus a 3rd if they disagree. Only a lead that is clearly the ICP's kind of venue can reach QUALIFY.

For leads worth contacting, the AI also writes sales notes: pitch angle, opening hook, next action.

**To check (no website):** a place with no website whose type nothing could confirm (only its name and Google category) is marked **To check**, when one phone call can settle it: its Google category is a play venue (arcade, bowling, laser game, trampoline park, playground…) and Maps gave a phone number; an arcade, bowling, game center or laser game stays flagged even without a phone. Not flagged: hotels, shops, bars or B&Bs (they rarely run machines), betting and slot halls, public playgrounds, and other places with no phone. It is not flagged either when it was ruled out for a real reason (wrong kind of business, a disqualifying signal). In both Excel files it sits between Qualify and Borderline, in violet, with "check by phone or on Google Maps". The AI verdict itself is kept.

## Export

The Excel file holds score, verdict, venue type, estimated machines, payment system, competitor, contacts and sales notes.

Leads that are already Tigapo locations get the same **Tigapo** badge as on Maps Search, and the Excel has a Tigapo column. Leads from Maps are matched by position; leads from a list by city, name and street address. Sure, active Tigapo customers go to their own **Already client** tab, out of Qualify / Borderline / Disqualify and of CRM pushes.

## Dashboard

The **Dashboard** page (top right) shows every venue qualified so far, counted once: a venue qualified again, or found in two searches, shows only its latest result. Venues to check by hand carry a "To check · no website" tag.

- 4 tiles: Qualify (to contact), Borderline (to check), Tigapo client, Disqualify, each with the venues added this week. A click shows that list.
- The venue list, best score first: score, what the venue is, chain and what it offers (party rooms, food & drink, redemption). Click a venue for its next step, address and contacts. Above it: search box, **Country** and **Profile** filters, **All** and **Not scored** links, and an **Excel** button that downloads the rows shown. Venues scored with an ICP that was later deleted are counted under the closest current ICP.

The home page counts use the same venues.

## ICPs

An ICP describes the customers you want: who they are, what makes a good lead, what rules one out. One ICP is active at a time for the whole team. It is used by the Qualifier and suggests its search terms on the Maps page. Each ICP's search terms can be changed on the ICP page.

## Cost

About $3.60 per 1,000 leads (about 3 AI calls per lead: 2 opinions, a 3rd when they disagree). The Qualify page shows the AI cost of the batch and of the month.
