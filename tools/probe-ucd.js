"use strict";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36";
const H = { "User-Agent": UA, Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-GB,en;q=0.9" };
const URLC = "https://hub.ucd.ie/usis/W_HU_REPORTING.P_LAUNCH_REPORT?p_report=CM802&p_filter1=ACM40290&p_BUTTON=Search";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function one() {
  try {
    const res = await fetch(URLC, { headers: H, redirect: "manual" });
    await res.arrayBuffer();
    return res.status;
  } catch (e) {
    return "ERR:" + e.message;
  }
}

async function burst(label, total, conc, gapMs) {
  const t0 = Date.now();
  const counts = {};
  let next = 0;
  let nextStart = 0;
  const worker = async () => {
    while (true) {
      const i = next++;
      if (i >= total) return;
      if (gapMs) {
        const now = Date.now();
        const at = Math.max(now, nextStart);
        nextStart = at + gapMs;
        if (at > now) await sleep(at - now);
      }
      const s = await one();
      counts[s] = (counts[s] || 0) + 1;
    }
  };
  await Promise.all(Array.from({ length: conc }, worker));
  console.log(`${label}: ${JSON.stringify(counts)} in ${Date.now() - t0}ms`);
}

(async () => {
  try {
    const ip = await fetch("https://api.ipify.org?format=json").then((r) => r.json());
    console.log("runner egress IP:", ip.ip);
  } catch (e) {}
  await burst("A conc6 total24 no-gap", 24, 6, 0);
  await sleep(3000);
  await burst("B conc6 total24 gap150", 24, 6, 150);
  await sleep(3000);
  await burst("C conc3 total12 gap150", 12, 3, 150);
  await sleep(3000);
  await burst("D conc1 total12 gap500", 12, 1, 500);
})();
