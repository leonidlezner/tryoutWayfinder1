import { startFediverseServer, type FediverseServer } from "../harness/fediverse.js";
import { expect, MINUTE, OWNER, signIn, test, withSite } from "./helpers.js";

const holder = withSite();
let target: FediverseServer;
const OURS = "https://photos.test/users/ansel";
const key = async () =>
  ((await (await fetch(holder.site.baseUrl + "/users/ansel", { headers: { accept: "application/activity+json" } })).json()) as { publicKey: { publicKeyPem: string } }).publicKey.publicKeyPem;

test.beforeAll(async () => {
  target = await startFediverseServer("ansel2", key, { alsoKnownAs: [OURS] });
});
test.afterAll(async () => {
  await target.close();
});

test("the Account page leads to Identity, where aliases are saved and shown in the actor", async ({ page }) => {
  await signIn(page, holder.site);
  await page.goto(holder.site.baseUrl + "/admin/account");
  await page.getByRole("link", { name: "Identity and moving" }).click();
  await expect(page.getByRole("heading", { name: "Identity" })).toBeVisible();
  await page.getByLabel("Accounts that are also you").fill("https://old.example/users/ansel");
  await page.getByRole("button", { name: "Save aliases" }).click();
  await expect(page.getByRole("status")).toContainText("Aliases saved");
  await expect(page.getByLabel("Accounts that are also you")).toHaveValue("https://old.example/users/ansel");
  const actor = await (await page.request.get(holder.site.baseUrl + "/users/ansel", { headers: { accept: "application/activity+json" } })).json();
  expect([actor.alsoKnownAs].flat()).toEqual(["https://old.example/users/ansel"]);

  await page.getByLabel("Accounts that are also you").fill("javascript:alert(1)");
  await page.getByRole("button", { name: "Save aliases" }).click();
  await expect(page.getByRole("alert")).toContainText("https");
});

test("the follower list downloads as a CSV file", async ({ page }) => {
  await signIn(page, holder.site);
  await page.goto(holder.site.baseUrl + "/admin/identity");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download followers (CSV)" }).click()]);
  expect(download.suggestedFilename()).toMatch(/followers.*\.csv$/);
});

test("an old password confirmation sends the owner to the password prompt before moving", async ({ page }) => {
  await signIn(page, holder.site);
  await page.goto(holder.site.baseUrl + "/admin/identity");
  holder.site.clock.advance(6 * MINUTE);
  await page.getByLabel("Address of your new account").fill(target.actorId);
  await page.getByRole("button", { name: "Move to this account" }).click();
  await expect(page).toHaveURL(/\/admin\/reauth/);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/admin\/identity/);
});

test("moving to an account that does not list this one explains why, and a good one marks the profile as moved", async ({ page }) => {
  await signIn(page, holder.site);
  await page.goto(holder.site.baseUrl + "/admin/identity");
  await page.getByLabel("Address of your new account").fill("http://127.0.0.1:1/users/none");
  await page.getByRole("button", { name: "Move to this account" }).click();
  await expect(page.getByRole("alert")).toContainText(/could not|reach/i);

  await page.getByLabel("Address of your new account").fill(target.actorId);
  await page.getByRole("button", { name: "Move to this account" }).click();
  await expect(page.getByRole("status")).toContainText("moved");
  await expect(page.getByText(target.actorId).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Move to this account" })).toHaveCount(0);
});

test("retiring needs the typed Handle, then the profile is gone for visitors", async ({ page }) => {
  await signIn(page, holder.site);
  await page.goto(holder.site.baseUrl + "/admin/identity");
  await page.getByLabel("Type your Handle to confirm").fill("ansel");
  await page.getByRole("button", { name: "Retire this account" }).click();
  await expect(page.getByRole("alert")).toContainText("Handle");
  await page.getByLabel("Type your Handle to confirm").fill("@ansel@photos.test");
  await page.getByRole("button", { name: "Retire this account" }).click();
  await expect(page.getByRole("status")).toContainText("retired");
  const res = await page.goto(holder.site.baseUrl + "/users/ansel");
  expect(res!.status()).toBe(410);
  await expect(page.getByText("has been closed")).toBeVisible();
});
