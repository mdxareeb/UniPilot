import { test } from "node:test";
import assert from "node:assert/strict";

import { wslExecArgs } from "./wsl.mjs";

test("wslExecArgs targets the distro and runs as root by default", () => {
  assert.deepEqual(
    wslExecArgs({ distro: "kali-linux", command: ["docker", "info"] }),
    ["-d", "kali-linux", "-u", "root", "-e", "docker", "info"],
  );
});

test("wslExecArgs can run as the default user", () => {
  assert.deepEqual(
    wslExecArgs({ distro: "kali-linux", root: false, command: ["node", "-v"] }),
    ["-d", "kali-linux", "-e", "node", "-v"],
  );
});
