import test from "node:test";
import assert from "node:assert/strict";

import { maskApiKey } from "../keyHint";

test("masks all but the last four characters", () => {
  assert.equal(maskApiKey("sk-test-a9f2"), "••••a9f2");
  assert.equal(maskApiKey("  sk-test-1234  "), "••••1234");
  assert.equal(maskApiKey("sk-test-a9f2").includes("sk-test"), false);
});
