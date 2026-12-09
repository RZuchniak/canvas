import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const headers = (actor) => ({ Authorization: `Bearer ${actor.token}` });
export async function prepareSecurityReports({
  assetsEndpoint,
  owner,
  outsider,
}) {
  const form = await fetch(`${assetsEndpoint}/security/report`);
  assert.ok(form.ok);
  const html = await form.text(),
    id = /name="submission_id" value="([a-f0-9-]+)"/.exec(html)?.[1];
  assert.ok(id, "private form contains a fresh confirmation nonce");
  assert.ok(
    form.headers
      .get("content-security-policy")
      ?.includes("frame-ancestors 'none'"),
  );
  const body = new URLSearchParams({
    submission_id: id,
    title: "Synthetic private recovery report",
    details: "Recovery fixture only; this is not a real vulnerability.",
    contact: "",
  });
  const submit = (value) =>
    fetch(`${assetsEndpoint}/security/report`, { method: "POST", body: value });
  const created = await submit(body);
  assert.equal(created.status, 201);
  assert.ok((await created.text()).includes(id));
  assert.equal(
    (await submit(body)).status,
    200,
    "exact form retry does not duplicate the report",
  );
  assert.equal(
    (
      await submit(
        new URLSearchParams({
          ...Object.fromEntries(body),
          details: "different payload",
        }),
      )
    ).status,
    409,
  );
  assert.equal(
    (await fetch(`${assetsEndpoint}/api/operator/security-reports`)).status,
    401,
  );
  assert.equal(
    (
      await fetch(`${assetsEndpoint}/api/operator/security-reports`, {
        headers: headers(outsider),
      })
    ).status,
    403,
  );
  const listed = await fetch(
    `${assetsEndpoint}/api/operator/security-reports`,
    { headers: headers(owner) },
  );
  assert.ok(listed.ok);
  assert.equal(listed.headers.get("cache-control"), "private, no-store");
  assert.equal((await listed.json()).length, 1);
  const path = `${assetsEndpoint}/api/operator/security-reports/${id}`;
  assert.equal(
    (await fetch(path, { method: "DELETE", headers: headers(owner) })).status,
    409,
  );
  const closed = await fetch(path, {
    method: "POST",
    headers: { ...headers(owner), "Content-Type": "application/json" },
    body: JSON.stringify({ closed: true }),
  });
  assert.ok(closed.ok);
  const cross = await fetch(`${assetsEndpoint}/security/report`, {
    method: "POST",
    headers: { Origin: "https://other.invalid" },
    body: new URLSearchParams({
      submission_id: randomUUID(),
      title: "Not accepted",
      details: "Cross-origin",
      contact: "",
    }),
  });
  assert.equal(cross.status, 403);
  return {
    id,
    title: "Synthetic private recovery report",
    details: "Recovery fixture only; this is not a real vulnerability.",
  };
}
export async function verifySecurityReports({
  record,
  assetsEndpoint,
  owner,
  outsider,
  publisher,
  call,
}) {
  const response = await fetch(
    `${assetsEndpoint}/api/operator/security-reports`,
    { headers: headers(owner) },
  );
  assert.ok(response.ok);
  const reports = await response.json();
  assert.equal(reports.length, 1);
  assert.equal(reports[0].id, record.id);
  assert.equal(reports[0].title, record.title);
  assert.equal(reports[0].details, record.details);
  assert.equal(reports[0].closed, true);
  assert.equal(
    (
      await fetch(`${assetsEndpoint}/api/operator/security-reports`, {
        headers: headers(outsider),
      })
    ).status,
    403,
  );
  await call(publisher, "set_instance_account", [
    ["0x" + owner.identity],
    "member",
  ]);
  assert.equal(
    (
      await fetch(`${assetsEndpoint}/api/operator/security-reports`, {
        headers: headers(owner),
      })
    ).status,
    403,
    "administrator revocation is checked for every private request",
  );
  await call(publisher, "set_instance_account", [
    ["0x" + owner.identity],
    "admin",
  ]);
  console.log(
    "PASS: private form receipt/retry, administrator-only access, role revocation, cross-origin rejection and closed report persistence through stopped-copy recovery.",
  );
}
