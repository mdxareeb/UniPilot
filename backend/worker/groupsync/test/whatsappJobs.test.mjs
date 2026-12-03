import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { timeoutFor } from "../../whatsappJobs.mjs";

describe("whatsapp job timeouts", () => {
  it("gives archive imports their own bounded window", () => {
    assert.equal(timeoutFor("sync", "archive"), 600_000);
  });

  it("keeps the existing export and live windows", () => {
    assert.equal(timeoutFor("sync", "export"), 300_000);
    assert.ok(timeoutFor("sync", "live") >= 600_000);
  });
});
