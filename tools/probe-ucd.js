"use strict";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36";
const H = { "User-Agent": UA, Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-GB,en;q=0.9" };
const URLC = "https://hub.ucd.ie/usis/W_HU_REPORTING.P_LAUNCH_REPORT?p_report=CM802&p_filter1=ACM40290&p_BUTTON=Search";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function one() {
  try {
    const res = await fetch(URLC, { headers: H, redirect: "manual" });
    const b = await res.text();
    return res.status;
  } catch (e) {
    return "ERR " + e.message;
  }
}

(async () => {
  try {
    const ip = await fetch("https://api.ipify.org?format=json").then((r) => r.json());
    console.log("runner egress IP:", ip.ip);
  } catch (e) {}
  const gap = Number(process.argv[2] || 250);
  const total = Number(process.argv[3] || 240);
  let ok = 0;
  let firstBadAt = 0;
  const t0 = Date.now();
  for (let i = 1; i <= total; i++) {
    const s = await one();
    if (s === 200) ok++;
    else if (!firstBadAt) {
      firstBadAt = i;
      console.log(`first non-200 (${s}) at request ${i}, ${Date.now() - t0}ms`);
      break;
    }
    if (i % 40 === 0) console.log(`  ${i} ok at ${Date.now() - t0}ms`);
    await sleep(gap);
  }
  console.log(`paced gap=${gap}ms: ok=${ok}/${total} firstBad=${firstBadAt || "none"} in ${Date.now() - t0}ms`);
})();
