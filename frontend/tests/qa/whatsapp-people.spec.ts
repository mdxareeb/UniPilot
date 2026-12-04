import { createHash, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { expect, test } from "@playwright/test";

/**
 * The web's read-only people dossier: a seeded live message, archive message
 * and an imported material, rendered through the real server page. The test
 * cleans every row and object it creates.
 */
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
const QA_EMAIL = "qa.unipilot@unipilot.test";

test.skip(!url || !serviceKey, "local Supabase env missing");

const service = createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

let userId = "";
let groupJid = "";
let rawId = "";
let runId = "";
let messageId = "";
let documentId = "";
let storagePath = "";
let createdGroup = false;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const users = await service.auth.admin.listUsers();
  const qa = users.data.users.find((user) => user.email === QA_EMAIL);
  if (!qa) throw new Error("QA1 is missing; run `npm run seed:qa` first.");
  userId = qa.id;

  const suffix = randomUUID().slice(0, 8);
  groupJid = `people-qa-${suffix}@g.us`;
  const existingGroup = await service
    .from("monitored_groups")
    .select("id")
    .eq("user_id", userId)
    .eq("group_jid", groupJid)
    .maybeSingle();
  if (existingGroup.data === null) {
    const group = await service.from("monitored_groups").insert({
      user_id: userId,
      group_jid: groupJid,
      group_name: "People QA Group",
      is_active: true,
    });
    expect(group.error).toBeNull();
    createdGroup = true;
  }

  const raw = await service
    .from("raw_messages")
    .insert({
      user_id: userId,
      group_jid: groupJid,
      whatsapp_msg_id: `people-qa-live-${suffix}`,
      fingerprint: randomUUID().replace(/-/g, "").padEnd(64, "0"),
      sender_name: "People QA",
      sender_key: "a".repeat(64),
      sent_at: new Date().toISOString(),
      raw_text: "Live message from the People QA fixture",
      media_type: "none",
      status: "processed",
    })
    .select("id")
    .single();
  expect(raw.error).toBeNull();
  rawId = raw.data!.id;

  runId = randomUUID();
  const run = await service.from("integration_runs").insert({
    id: runId,
    user_id: userId,
    mode: "archive",
    status: "succeeded",
    storage_path: `${userId}/${runId}/import.txt`,
    archive_label: "Imported QA",
    message_count: 1,
    media_count: 1,
  });
  expect(run.error).toBeNull();

  const message = await service
    .from("integration_messages")
    .insert({
      run_id: runId,
      user_id: userId,
      position: 0,
      sender: "People QA",
      sent_at: new Date(Date.now() - 86_400_000).toISOString(),
      body: "Imported note from the fixture",
      retention: "archive",
      media_type: "pdf",
      media_name: "qa-notes.pdf",
    })
    .select("id")
    .single();
  expect(message.error).toBeNull();
  messageId = message.data!.id;

  documentId = randomUUID();
  const bytes = Buffer.from("%PDF-1.7\npeople qa fixture\n%%EOF\n");
  storagePath = `${userId}/${documentId}/qa-notes.pdf`;
  const upload = await service.storage.from("documents").upload(storagePath, bytes, {
    contentType: "application/pdf",
    upsert: true,
  });
  expect(upload.error).toBeNull();
  const document = await service.from("documents").insert({
    id: documentId,
    user_id: userId,
    name: "qa-notes.pdf",
    storage_path: storagePath,
    mime_type: "application/pdf",
    size_bytes: bytes.byteLength,
    status: "uploaded",
    source: "whatsapp_import",
    source_import_message_id: messageId,
    source_import_run_id: runId,
    file_sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  expect(document.error).toBeNull();
  const linked = await service
    .from("integration_messages")
    .update({ media_document_id: documentId })
    .eq("id", messageId);
  expect(linked.error).toBeNull();
});

test.afterAll(async () => {
  if (storagePath !== "") {
    await service.storage.from("documents").remove([storagePath]);
  }
  if (documentId !== "") {
    await service.from("documents").delete().eq("id", documentId);
  }
  if (runId !== "") {
    await service.from("integration_runs").delete().eq("id", runId);
  }
  if (rawId !== "") {
    await service.from("raw_messages").delete().eq("id", rawId);
  }
  if (createdGroup && groupJid !== "") {
    await service
      .from("monitored_groups")
      .delete()
      .eq("user_id", userId)
      .eq("group_jid", groupJid);
  }
});

test("searches a person, opens the combined timeline and signs a material", async ({
  page,
}) => {
  await page.goto("/integrations/whatsapp-people?q=people");
  await expect(
    page.getByRole("heading", { name: "People", exact: true }),
  ).toBeVisible();

  const person = page.getByRole("link", { name: "Open People QA" });
  await expect(person).toBeVisible();
  await person.click();

  await expect(
    page.getByRole("heading", { name: "People QA", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Live message from the People QA fixture")).toBeVisible();
  await expect(page.getByText("Imported note from the fixture")).toBeVisible();
  await expect(page.getByText("No AI summary yet")).toBeVisible();

  const material = page.getByRole("link", { name: /qa-notes\.pdf/ });
  await expect(material).toBeVisible();
  await expect(material).toHaveAttribute(
    "href",
    /\/storage\/v1\/object\/sign\/documents/,
  );
});
