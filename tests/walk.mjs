export default async function walk({ page, check, shows, answer, seen }) {
  await check("Incident", { presses: 0 });
  await shows(".readout", ["Timeout", "$1,200 paid"]);
  await answer(".choices");
  await page.click("[data-action=refund]");
  await page.click("[data-action=refund]");
  await check("Retry twice");
  await shows(".status", ["Duplicate · $1,200 excess"]);
  await shows(".comparison", ["$2,400", "$1,200", "Timeout before payment"]);
  await seen(".status");
  await page.click("[data-action=status]");
  await check("Check status");
  await shows(".comparison", ["$1,200", "Pass"]);
  await page.click("[data-case=second]");
  await check("Find regression");
  await shows(".pair", ["Unpaid", "Pass", "Order blocked"]);
  await page.click("nav [data-tab=release]");
  await check("Hold order block");
  await shows("h1", ["Hold this policy"]);
  await page.click("[data-policy=guard]");
  await check("Pilot decision");
  await shows("h1", ["Shadow pilot only"]);
  await page.fill("#price", "10");
  await check("Cost");
  await shows("#cost", ["$30", "$160"]);
}
