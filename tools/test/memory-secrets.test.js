// Tests for tools/memory/secrets.js (owner: Mnemos). Fake secrets are assembled at runtime so no
// token-shaped string is ever committed.
const test = require("node:test");
const assert = require("node:assert");
const { scanSecrets, guard } = require("../memory/secrets");

const rep = (c, n) => c.repeat(n);
const fakes = {
  "a private key": "-----BEGIN " + "PRIVATE KEY-----\nabc",
  "an AWS access key": "AKIA" + rep("Q", 16),
  "a GitHub token": "gh" + "p_" + rep("a", 36),
  "an Anthropic API key": "sk-" + "ant-" + rep("b", 30),
  "a Tandem Relay token": "tr" + "u_" + rep("c", 43),
  "something that looks like a password or key": "password = " + rep("d", 16),
};

test("flags each kind of secret and names it", () => {
  for (const [what, text] of Object.entries(fakes)) assert.equal(scanSecrets(`see ${text} here`), what, what);
});

test("scans objects as JSON and passes ordinary text", () => {
  assert.equal(scanSecrets({ refs: { note: fakes["a GitHub token"] } }), "a GitHub token");
  assert.equal(scanSecrets("Decided: one Durable Object per room. Token budget is 2k."), null);
  assert.equal(scanSecrets({ title: "rotate the token tomorrow" }), null);
});

test("guard throws without echoing the secret", () => {
  assert.throws(() => guard(fakes["an AWS access key"]), (e) => /Blocked/.test(e.message) && !e.message.includes("AKIA"));
  assert.doesNotThrow(() => guard("all clear"));
});
