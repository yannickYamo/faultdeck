import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import walk from "./walk.mjs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || undefined,
});
try {
  await mkdir("browser-report", { recursive: true });
  for (const width of [390, 1280]) {
    const page = await browser.newPage({
      viewport: { width, height: 844 },
      reducedMotion: "reduce",
      recordVideo: { dir: "browser-report", size: { width, height: 844 } },
    });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(pathToFileURL(resolve("Faultdeck.html")).href);
    await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
    const check = async (name) => {
      await page.screenshot({
        path: "browser-report/" + width + "-" + name + ".png",
        fullPage: true,
      });
      if (
        !(await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ))
      )
        errors.push(name + " overflows");
      const issues = await page.evaluate(async () =>
        (await window.axe.run()).violations
          .filter((x) => ["serious", "critical"].includes(x.impact))
          .map((x) => [x.id, x.nodes.map((n) => n.target)]),
      );
      if (issues.length) errors.push([name, issues]);
    };
    const shows = async (s, words) => {
      for (const word of words)
        assert.ok(
          (await page.locator(s).first().innerText()).includes(word),
          s + " missing " + word,
        );
    };
    const visible = async (s) =>
      assert.ok(await page.locator(s).first().isVisible());
    await walk({ page, check, shows, seen: visible, answer: visible });
    await page.click("nav [data-tab=models]");
    await check("Models");
    await page.selectOption("#model", "1");
    await page.selectOption("#case", "duplicate");
    await page.reload();
    await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
    assert.equal(await page.inputValue("#model"), "1");
    assert.equal(await page.inputValue("#case"), "duplicate");
    await check("Second model");
    await page.click("nav [data-tab=workspace]");
    await page.click("#sample");
    await page.click("#sample-fix");
    await page.getByText("Checks clear", { exact: false }).first().waitFor();
    await check("Workspace");
    await page.click("#provider");
    await page
      .getByText("12 blind retries · 0 confirmed duplicate runs")
      .waitFor();
    await check("SDK only");
    await page.focus("#joined-proof");
    await page.keyboard.press("Enter");
    await page
      .getByText("12 blind retries · 6 confirmed duplicate runs")
      .waitFor();
    assert.equal(
      await page.evaluate(() => document.activeElement.id),
      "joined-proof",
    );
    await check("Ledger joined");
    await page.click("#trial");
    await page.click("#original-trial");
    await check("Original trial");
    await page.click("#recovered-trial");
    await check("Recovery trial");
    assert.deepEqual(errors, []);
    console.log("Browser pass", width);
    await page.close();
  }
} finally {
  await browser.close();
}
