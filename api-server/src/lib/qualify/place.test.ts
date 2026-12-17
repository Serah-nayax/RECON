import { test } from "node:test";
import assert from "node:assert/strict";
import { cityOf } from "./place.ts";

test("cityOf reads the town of Google Maps addresses", () => {
  const cases: [string | null, string][] = [
    ["36 Rue du Plat, 69002 Lyon, France", "Lyon"],
    ["117 Bd de Stalingrad, 69100 Villeurbanne, France", "Villeurbanne"],
    ["28 Rue Jean Jaurès, 92800 Puteaux", "Puteaux"],
    ["600 Santa Rosa Plaza, Santa Rosa, CA 95401, United States", "Santa Rosa"],
    ["65 Brookwood Ave suite 1 & 2, Santa Rosa, CA 95404, United States", "Santa Rosa"],
    ["10 Downing St, London SW1A 2AA, UK", "London"],
    ["Via Roma 1, 20121 Milano MI, Italy", "Milan"],
    ["20135 Milan, Metropolitan City of Milan, Italy", "Milan"],
    ["Enfield", "Enfield"],
    ["St Helens", "St Helens"],
    ["168 Bd du Montparnasse, 75014 Paris", "Paris"],
    ["10 Rue X, 75011 Paris, France", "Paris"],
    ["cardiff", "Cardiff"],
    ["Kiryat Ono, Israel", "Kiryat Ono"],
    ["Shlomo Zalman Shraga St 5, Jerusalem", "Jerusalem"],
    ["Santa Rosa, CA 95401, United States", "Santa Rosa"],
    ["Carlstadt, NJ, United States", "Carlstadt"],
    ["Ciudad de México", "Mexico City"],
    ["Israel", "Unknown"],
    ["Via Cadore, 54", "Unknown"],
    ["Via SS 35 dei Giovi", "Unknown"],
    ["Hauptstraße 5, 10115 Berlin", "Berlin"],
    ["Damrak 1, 1012 LG Amsterdam, Netherlands", "Amsterdam"],
    ["1-2-3 Jinnan, Shibuya City, Tokyo 150-0041, Japan", "Tokyo"],
    ["Rue des Estrées, 69005", "Unknown"],
    [null, "Unknown"],
  ];
  for (const [address, town] of cases) assert.equal(cityOf(address), town, String(address));
});
