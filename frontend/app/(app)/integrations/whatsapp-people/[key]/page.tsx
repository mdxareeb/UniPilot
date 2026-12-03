import { notFound } from "next/navigation";
import { PageHeader } from "@/components/app/PageHeader";
import { motionIndex } from "@/components/motion/stagger";
import { ButtonLink } from "@/components/ui/ButtonLink";
import { Card } from "@/components/ui/Card";
import { Container } from "@/components/ui/Container";
import { Divider } from "@/components/ui/Divider";
import { getDocumentPreview } from "@/lib/data/documents";
import { getPersonPage } from "@/lib/data/whatsappPeople";
import { isUuid } from "@/lib/data/whatsappPeopleValues";
import { getWorkspaceAccess } from "@/lib/onboarding/gate";

function decodeKey(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function dayLabel(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : new Intl.DateTimeFormat("en", {
        day: "numeric",
        month: "short",
        year: "numeric",
      }).format(date);
}

function timeLabel(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : new Intl.DateTimeFormat("en", {
        hour: "numeric",
        minute: "2-digit",
      }).format(date);
}

function sizeLabel(bytes: number | null): string {
  if (bytes === null || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The web's read-only dossier. The summary is whatever the mobile-generated
 * cache holds; no AI call is made here. Materials use the same 60-second
 * owner-scoped signed URLs as the Documents page.
 */
export default async function WhatsAppPersonPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ before?: string | string[]; beforeId?: string | string[] }>;
}) {
  const access = await getWorkspaceAccess();
  if (!access) {
    return (
      <Container className="flex min-w-0 flex-col gap-6 py-6 md:gap-8 md:py-8">
        <PageHeader
          eyebrow="WhatsApp"
          title="Person"
          description="Sign in to read the stored messages."
        />
        <Card variant="compact" className="bg-glass p-4 backdrop-blur-md">
          <ButtonLink href="/login" variant="outline" size="sm">
            Sign in
          </ButtonLink>
        </Card>
      </Container>
    );
  }

  const { key } = await params;
  const query = await searchParams;
  const before =
    typeof query.before === "string" ? query.before : (query.before?.[0] ?? null);
  const beforeId =
    typeof query.beforeId === "string"
      ? query.beforeId
      : (query.beforeId?.[0] ?? null);
  const cursor =
    before !== null &&
    beforeId !== null &&
    !Number.isNaN(Date.parse(before)) &&
    isUuid(beforeId)
      ? { sentAt: before, messageId: beforeId }
      : null;
  const page = await getPersonPage(access.id, decodeKey(key), cursor, 50);
  if (page === null) notFound();

  const previews = new Map<string, string | null>();
  await Promise.all(
    page.messages
      .flatMap((message) => message.media)
      .map(async (media) => {
        try {
          const preview = await getDocumentPreview(access.id, media.documentId);
          previews.set(media.documentId, preview?.url ?? null);
        } catch {
          previews.set(media.documentId, null);
        }
      }),
  );

  const summary = page.summary;
  const nextHref = page.nextCursor
    ? `/integrations/whatsapp-people/${encodeURIComponent(page.profile.key)}?before=${encodeURIComponent(page.nextCursor.sentAt)}&beforeId=${encodeURIComponent(page.nextCursor.messageId)}`
    : null;

  return (
    <Container className="flex min-w-0 flex-col gap-6 py-6 md:gap-8 md:py-8">
      <PageHeader
        eyebrow="Person"
        title={page.profile.name}
        description={`${page.profile.messageCount} messages · ${page.profile.materialCount} materials · ${
          page.profile.groups.join(" · ") || "No group yet"
        }`}
        secondaryAction={
          <ButtonLink
            href="/integrations/whatsapp-people"
            variant="outline"
            size="sm"
          >
            All people
          </ButtonLink>
        }
      />

      <Card
        variant="compact"
        data-enter="fade"
        style={motionIndex(1)}
        className="flex min-w-0 flex-col gap-3 bg-glass p-4 backdrop-blur-md"
      >
        <h2 className="font-mono text-label-caps uppercase text-muted-foreground">
          AI summary
        </h2>
        {summary?.status === "ready" && summary.text !== null ? (
          <>
            <p className="whitespace-pre-wrap text-body-md text-foreground">
              {summary?.text}
            </p>
            {(summary?.topics ?? []).length > 0 ? (
              <ul className="flex list-none flex-wrap gap-2">
                {(summary?.topics ?? []).map((topic) => (
                  <li
                    key={topic}
                    className="rounded-pill border border-border bg-glass-subtle px-2 py-0.5 font-mono text-label-caps text-muted-foreground"
                  >
                    {topic}
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="font-mono text-label-caps text-muted-foreground">
              {summary?.generatedAt
                ? `AI-generated · ${dayLabel(summary.generatedAt)}`
                : "AI-generated"}
              {summary?.stale ? " · based on earlier messages" : ""}
            </p>
          </>
        ) : summary?.status === "pending" ? (
          <p className="text-label-sm text-muted-foreground">
            The summary is being generated. Refresh in a moment.
          </p>
        ) : summary?.status === "unavailable" || summary?.status === "failed" ? (
          <p className="text-label-sm text-muted-foreground">
            {summary?.error ?? "The summary isn't available right now."}
          </p>
        ) : (
          <p className="text-label-sm text-muted-foreground">
            No AI summary yet. Open this person in the mobile app to generate
            one.
          </p>
        )}
      </Card>

      <section
        aria-label="Messages"
        data-enter="fade"
        style={motionIndex(2)}
        className="flex min-w-0 flex-col gap-3"
      >
        <div className="flex min-w-0 items-baseline justify-between gap-3">
          <h2 className="font-mono text-label-caps uppercase text-muted-foreground">
            Messages
          </h2>
          <span className="font-mono text-label-caps text-muted-foreground">
            {page.messages.length} on this page
          </span>
        </div>

        {page.messages.length === 0 ? (
          <Card variant="compact" className="bg-glass-subtle p-4">
            <p className="text-label-sm text-muted-foreground">
              No messages are stored for this person yet.
            </p>
          </Card>
        ) : (
          <ol className="flex min-w-0 list-none flex-col gap-3">
            {page.messages.map((message, index) => {
              const day = dayLabel(message.sentAt);
              const previous =
                index > 0 ? dayLabel(page.messages[index - 1].sentAt) : null;
              return (
                <li key={message.id} className="flex min-w-0 flex-col gap-2">
                  {day !== previous ? (
                    <h3 className="mt-1 font-mono text-label-caps uppercase text-muted-foreground">
                      {day}
                    </h3>
                  ) : null}
                  <Card variant="compact" className="flex min-w-0 flex-col gap-2 bg-glass-subtle p-3">
                    <p className="font-mono text-label-caps text-muted-foreground">
                      {timeLabel(message.sentAt)}
                      {message.groupName ? ` · ${message.groupName}` : ""}
                      {` · ${message.source === "live" ? "Live" : "Imported"}`}
                    </p>
                    {message.body.trim() !== "" ? (
                      <p className="whitespace-pre-wrap text-label-sm text-foreground">
                        {message.body}
                      </p>
                    ) : message.media.length > 0 ? (
                      <p className="text-label-sm text-muted-foreground">
                        Shared a file
                      </p>
                    ) : null}
                    {message.media.length > 0 ? (
                      <ul className="flex list-none flex-col gap-1.5">
                        {message.media.map((media) => {
                          const href = previews.get(media.documentId) ?? null;
                          const label = `${media.name}${sizeLabel(media.sizeBytes) ? ` · ${sizeLabel(media.sizeBytes)}` : ""}`;
                          return (
                            <li key={media.documentId}>
                              {href ? (
                                <a
                                  href={href}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex min-w-0 items-center gap-2 rounded-base border border-border bg-card px-2 py-1 text-label-sm text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                                >
                                  <span className="min-w-0 truncate">{label}</span>
                                </a>
                              ) : (
                                <span className="font-mono text-label-caps text-muted-foreground">
                                  {label}
                                </span>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                  </Card>
                </li>
              );
            })}
          </ol>
        )}

        {nextHref ? (
          <div>
            <ButtonLink href={nextHref} variant="outline" size="sm">
              Older messages
            </ButtonLink>
          </div>
        ) : null}
      </section>

      <Divider />
      <p className="font-mono text-label-caps leading-relaxed text-muted-foreground">
        Live capture keeps 30 days. Imported chats stay until you delete the
        import. Only messages from groups you switched on, and chats you
        imported, are shown.
      </p>
    </Container>
  );
}
