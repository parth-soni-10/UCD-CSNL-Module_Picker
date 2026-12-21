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
  const conc = Number(process.argv[4] || 6);
  let ok = 0;
  let firstBadAt = 0;
  let next = 0;
  let nextStart = 0;
  const t0 = Date.now();
  const worker = async () => {
    while (true) {
      const i = next++;
      if (i >= total || firstBadAt) return;
      const now = Date.now();
      const at = Math.max(now, nextStart);
      nextStart = at + gap;
      if (at > now) await sleep(at - now);
      if (firstBadAt) return;
      const s = await one();
      if (s === 200) {
        ok++;
        if (ok % 40 === 0) console.log(`  ${ok} ok at ${Date.now() - t0}ms`);
      } else if (!firstBadAt) {
        firstBadAt = ok + 1;
        console.log(`first non-200 (${s}) after ${ok} ok at ${Date.now() - t0}ms`);
      }
    }
  };
  await Promise.all(Array.from({ length: conc }, worker));
  console.log(`paced gap=${gap}ms conc=${conc} total=${total}: ok=${ok} firstBad=${firstBadAt || "none"} in ${Date.now() - t0}ms`);
})();
