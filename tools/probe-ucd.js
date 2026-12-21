"use strict";
const UA126 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const UA125 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function tryFetch(label, url, headers, redirect = "manual") {
  try {
    const res = await fetch(url, { headers, redirect });
    const body = await res.text();
    console.log(`${label}: ${res.status} len=${body.length} server=${res.headers.get("server") || ""} retry-after=${res.headers.get("retry-after") || ""} loc=${res.headers.get("location") || ""}`);
    if (res.status !== 200) console.log(`  body: ${body.replace(/\s+/g, " ").slice(0, 240)}`);
    return { res, body };
  } catch (e) {
    console.log(`${label}: ERROR ${e.message} cause=${e.cause && e.cause.message}`);
    return null;
  }
}

(async () => {
  try {
    const ip = await fetch("https://api.ipify.org?format=json").then((r) => r.json());
    console.log("runner egress IP:", ip.ip);
  } catch (e) {
    console.log("ip lookup failed:", e.message);
  }
  const search = "https://hub.ucd.ie/usis/W_HU_REPORTING.P_LAUNCH_REPORT?p_report=CM802&p_filter1=ACM40290&p_BUTTON=Search";
  const plainH = { "User-Agent": UA126, Accept: "text/html,application/xhtml+xml" };
  const richH = {
    "User-Agent": UA125,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-GB,en;q=0.9",
    "Cache-Control": "no-cache",
  };
  await tryFetch("hub CM802 plain", search, plainH);
  await tryFetch("hub CM802 rich", search, richH);
  await tryFetch("www module follow", "https://www.ucd.ie/modules/ACM40290", plainH, "follow");
  await tryFetch("www module rich follow", "https://www.ucd.ie/modules/ACM40290", richH, "follow");
  await tryFetch("www nlstreams", "https://www.ucd.ie/cs/study/postgraduate/nlstreams/", plainH);

  for (const wait of [1000, 3000, 6000, 12000]) {
    await sleep(wait);
    console.log(`after waiting ${wait}ms`);
    const r = await tryFetch("  hub retry", search, plainH);
    if (r && r.res.status === 200) break;
  }
  for (const wait of [2000, 5000]) {
    await sleep(wait);
    console.log(`after waiting ${wait}ms (www module)`);
    const r = await tryFetch("  www retry", "https://www.ucd.ie/modules/COMP41760", plainH, "follow");
    if (r && r.res.status === 200 && r.body.includes("CB100-30Q")) break;
  }
  console.log("key test done; trying 5 sequential with 1s gaps:");
  for (let i = 0; i < 5; i++) {
    await sleep(1000);
    await tryFetch("  seq " + (i + 1), search, plainH);
  }
})();
